import {
  BadRequestException,
  Body,
  ConflictException,
  Controller,
  Delete,
  Get,
  Inject,
  NotFoundException,
  Optional,
  Param,
  Patch,
  Post,
  Query,
} from '@nestjs/common'
import { asc, desc, eq, inArray, or } from 'drizzle-orm'
import type {
  ActiveTurnInfo,
  ConversationDto,
  CreateConversationInput,
  GenerationRunDto,
  LlmThinkingLevel,
  MemoryProposalDto,
  MessageDto,
  PendingInteractionDto,
  PipelineRunDto,
  UpdateConversationInput,
} from '@atelier/shared'
import { DRIZZLE } from '../database/database.module.js'
import type { AtelierDb } from '../database/database.module.js'
import { conversations, generationRuns, messages } from '../database/schema.js'
import { SettingsService } from '../settings/settings.service.js'
import { toMessageDto } from '../agent/agent-prompts.js'
import { ConversationTurnLock } from '../agent/conversation-turn-lock.service.js'
import { FollowupQueueService } from '../agent/followup-queue.service.js'
import { InteractionGateService } from '../agent/interaction-gate.service.js'
import { AssetsService } from '../assets/assets.service.js'
import { assertUuid } from '../http-security.js'
import { ALLOWED_THINKING_LEVELS, parseThinkingLevel } from '../llm/llm-thinking.js'
import { DEFAULT_MODE_ID } from '../prompts/builtin-catalog.js'
import { MemoryService } from '../memory/memory.service.js'
import { PipelinesService } from '../pipelines/pipelines.service.js'
import { PromptsService } from '../prompts/prompts.service.js'
import { toGenerationRunDto } from '../workbench/run-persistence.js'
import { WorkbenchService } from '../workbench/workbench.service.js'
import { executeForkConversation } from './conversation-fork.js'

function toConversationDto(
  row: typeof conversations.$inferSelect,
  modeNameById?: ReadonlyMap<string, string>,
): ConversationDto {
  const modeId = row.modeId || DEFAULT_MODE_ID
  const modeName = row.modeSnapshot?.name ?? modeNameById?.get(modeId) ?? modeId
  return {
    id: row.id,
    title: row.title,
    provider: row.provider,
    model: row.model,
    thinkingLevel: parseThinkingLevel(row.thinkingLevel),
    modeId,
    modeName,
    contextEpoch: row.contextEpoch,
    compactSummary: row.compactSummary ?? null,
    pinned: Boolean(row.pinned),
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
  }
}

@Controller('api')
export class ConversationsController {
  constructor(
    @Inject(DRIZZLE) private readonly db: AtelierDb,
    @Inject(SettingsService) private readonly settings: SettingsService,
    @Inject(ConversationTurnLock) private readonly turnLock: ConversationTurnLock,
    @Inject(WorkbenchService) private readonly workbench: WorkbenchService,
    @Inject(FollowupQueueService) private readonly followupQueue: FollowupQueueService,
    @Optional() @Inject(AssetsService) private readonly assets?: AssetsService,
    @Optional() @Inject(PromptsService) private readonly prompts?: PromptsService,
    @Optional() @Inject(PipelinesService) private readonly pipelines?: PipelinesService,
    @Optional() @Inject(MemoryService) private readonly memory?: MemoryService,
    @Optional() @Inject(InteractionGateService) private readonly interactions?: InteractionGateService,
  ) {}

  private async buildModeNameMap(): Promise<Map<string, string>> {
    if (!this.prompts) return new Map()
    const modes = await this.prompts.listSkills('mode')
    return new Map(modes.map(m => [m.id, m.name]))
  }

  @Get('conversations')
  async list(@Query('q') q?: string | string[]): Promise<{ conversations: ConversationDto[] }> {
    const [rows, modeMap] = await Promise.all([
      this.db
        .select()
        .from(conversations)
        .orderBy(desc(conversations.pinned), desc(conversations.updatedAt)),
      this.buildModeNameMap(),
    ])
    const all = rows.map(row => toConversationDto(row, modeMap))
    const rawQ = Array.isArray(q) ? q[0] : q
    const needle = typeof rawQ === 'string' ? rawQ.trim().toLowerCase() : ''
    if (!needle) return { conversations: all }
    return {
      conversations: all.filter(
        c => c.title.toLowerCase().includes(needle)
          || (c.modeName?.toLowerCase().includes(needle) ?? false),
      ),
    }
  }

  @Post('conversations')
  async create(@Body() body: CreateConversationInput): Promise<ConversationDto> {
    const cfg = await this.settings.resolve()
    let modeId = DEFAULT_MODE_ID
    if (body?.modeId !== undefined && body.modeId.trim() !== '') {
      const requested = body.modeId.trim()
      if (this.prompts && !(await this.prompts.isValidModeId(requested))) {
        throw new BadRequestException(`无效的创作模式：${requested}`)
      }
      modeId = requested
    } else if (this.prompts) {
      modeId = await this.prompts.getEffectiveDefaultModeId()
    }
    let thinkingLevel: LlmThinkingLevel = cfg.defaultThinkingLevel
    if (body?.thinkingLevel !== undefined) {
      if (typeof body.thinkingLevel !== 'string' || !ALLOWED_THINKING_LEVELS.has(body.thinkingLevel)) {
        throw new BadRequestException(`无效的思考等级：${String(body.thinkingLevel)}`)
      }
      thinkingLevel = body.thinkingLevel
    }
    const [row] = await this.db
      .insert(conversations)
      .values({
        title: body?.title?.trim() || '新画室对话',
        provider: body?.provider ?? cfg.defaultProvider,
        model: body?.model?.trim() || cfg.defaultModel,
        thinkingLevel,
        modeId,
      })
      .returning()
    const modeMap = await this.buildModeNameMap()
    return toConversationDto(row!, modeMap)
  }

  @Get('conversations/:id')
  async detail(@Param('id') id: string): Promise<{
    conversation: ConversationDto
    messages: MessageDto[]
    runs: GenerationRunDto[]
    pipelines: PipelineRunDto[]
    memoryProposals: MemoryProposalDto[]
    activeTurn: ActiveTurnInfo | null
    pendingInteraction: PendingInteractionDto | null
  }> {
    const cleanId = assertUuid(id)
    const [conv] = await this.db
      .select()
      .from(conversations)
      .where(eq(conversations.id, cleanId))
    if (!conv) throw new NotFoundException(`找不到会话：${cleanId}`)

    const msgRows = await this.db
      .select()
      .from(messages)
      .where(eq(messages.conversationId, cleanId))
      .orderBy(asc(messages.seq))

    const referencedPromptIds = new Set<string>()
    for (const msg of msgRows) {
      if (msg.role !== 'tool') continue
      for (const p of msg.parts) {
        if (p.type === 'tool_result' && Array.isArray(p.promptIds)) {
          for (const pid of p.promptIds) {
            if (typeof pid === 'string' && pid !== '') referencedPromptIds.add(pid)
          }
        }
      }
    }
    const runWhere = referencedPromptIds.size > 0
      ? or(eq(generationRuns.conversationId, cleanId), inArray(generationRuns.promptId, [...referencedPromptIds]))
      : eq(generationRuns.conversationId, cleanId)
    const runRows = await this.db
      .select()
      .from(generationRuns)
      .where(runWhere)
      .orderBy(desc(generationRuns.submittedAt))

    const runsOps = this.workbench.runtime?.driver?.runs
    const runs: GenerationRunDto[] = runRows.map(row => {
      const dto = toGenerationRunDto(row)
      if (row.state === 'queued' || row.state === 'running') {
        const mem = runsOps?.get(row.promptId)
        const preview = runsOps?.preview?.(row.promptId)
        if (mem?.queuePosition !== undefined) dto.queuePosition = mem.queuePosition
        if (mem?.progress !== undefined) dto.progress = mem.progress
        if (preview?.seq !== undefined) dto.previewSeq = preview.seq
      }
      return dto
    })

    const [modeMap, pipelineList, proposalList] = await Promise.all([
      this.buildModeNameMap(),
      this.pipelines ? this.pipelines.listByConversation(cleanId) : Promise.resolve([]),
      this.memory ? this.memory.listByConversation(cleanId) : Promise.resolve([]),
    ])
    return {
      conversation: toConversationDto(conv, modeMap),
      messages: msgRows.map(toMessageDto),
      runs,
      pipelines: pipelineList,
      memoryProposals: proposalList,
      activeTurn: this.turnLock.getActiveTurn(cleanId),
      pendingInteraction: this.interactions?.getPendingForConversation(cleanId) ?? null,
    }
  }

  @Patch('conversations/:id')
  async update(@Param('id') id: string, @Body() body: UpdateConversationInput): Promise<ConversationDto> {
    const cleanId = assertUuid(id)
    if (!body || typeof body !== 'object' || Array.isArray(body)) {
      throw new BadRequestException('请求体必须是 JSON 对象')
    }
    const changingMode = body.modeId !== undefined
    let releaseLock: (() => void) | null = null
    if (changingMode) {
      releaseLock = this.turnLock.tryAcquire(cleanId)
      if (!releaseLock) {
        throw new ConflictException('当前会话正在进行对话，无法切换创作模式')
      }
    }

    try {
      const [existing] = await this.db.select().from(conversations).where(eq(conversations.id, cleanId))
      if (!existing) throw new NotFoundException(`找不到会话：${cleanId}`)

      let nextModeId: string | undefined
      if (changingMode) {
        const candidate = typeof body.modeId === 'string' ? body.modeId.trim() : ''
        if (!candidate || (this.prompts && !(await this.prompts.isValidModeId(candidate)))) {
          throw new BadRequestException(`无效的创作模式：${candidate || '(空)'}`)
        }
        if (candidate !== existing.modeId) {
          const [anyMsg] = await this.db
            .select({ id: messages.id })
            .from(messages)
            .where(eq(messages.conversationId, cleanId))
            .limit(1)
          if (anyMsg || existing.modeSnapshot !== null) {
            throw new ConflictException('对话已开始，无法切换创作模式，请新建空白会话切换')
          }
          nextModeId = candidate
        }
      }

      if (body.thinkingLevel !== undefined) {
        if (typeof body.thinkingLevel !== 'string' || !ALLOWED_THINKING_LEVELS.has(body.thinkingLevel)) {
          throw new BadRequestException(`无效的思考等级：${String(body.thinkingLevel)}`)
        }
      }

      let nextTitle: string | undefined
      if (body.title !== undefined) {
        if (typeof body.title !== 'string') {
          throw new BadRequestException('会话标题必须是字符串')
        }
        const trimmed = Array.from(body.title.trim()).slice(0, 120).join('')
        if (!trimmed) {
          throw new BadRequestException('会话标题不能为空')
        }
        nextTitle = trimmed
      }

      if (body.pinned !== undefined && typeof body.pinned !== 'boolean') {
        throw new BadRequestException('字段 pinned 必须是布尔值')
      }

      const touchUpdatedAt = body.provider !== undefined
        || body.model !== undefined
        || body.thinkingLevel !== undefined
        || nextModeId !== undefined

      const patch = {
        ...(nextTitle !== undefined ? { title: nextTitle } : {}),
        ...(body.pinned !== undefined ? { pinned: body.pinned } : {}),
        ...(body.provider !== undefined ? { provider: body.provider } : {}),
        ...(body.model !== undefined ? { model: body.model } : {}),
        ...(body.thinkingLevel !== undefined ? { thinkingLevel: body.thinkingLevel } : {}),
        ...(nextModeId !== undefined ? { modeId: nextModeId } : {}),
        ...(touchUpdatedAt ? { updatedAt: new Date() } : {}),
      }

      if (Object.keys(patch).length === 0) {
        const modeMap = await this.buildModeNameMap()
        return toConversationDto(existing, modeMap)
      }

      const [row] = await this.db
        .update(conversations)
        .set(patch)
        .where(eq(conversations.id, cleanId))
        .returning()
      const modeMap = await this.buildModeNameMap()
      return toConversationDto(row!, modeMap)
    } finally {
      releaseLock?.()
    }
  }

  @Post('conversations/:id/fork')
  async fork(@Param('id') id: string, @Body() body: unknown): Promise<ConversationDto> {
    return executeForkConversation(
      {
        db: this.db,
        turnLock: this.turnLock,
        toDto: async row => toConversationDto(row, await this.buildModeNameMap()),
      },
      id,
      body,
    )
  }

  @Delete('conversations/:id')
  async remove(@Param('id') id: string): Promise<{ ok: boolean }> {
    const cleanId = assertUuid(id)
    const release = this.turnLock.tryAcquire(cleanId)
    if (!release) {
      throw new ConflictException('当前会话正在进行对话，请先停止后再删除')
    }
    try {
      this.followupQueue.discard(cleanId)
      this.pipelines?.discardConversation(cleanId)
      this.interactions?.clearSessionScopes(cleanId)
      await this.db.delete(conversations).where(eq(conversations.id, cleanId))
      return { ok: true }
    } finally {
      release()
    }
  }

  @Post('runs/:promptId/star')
  async toggleStar(
    @Param('promptId') promptId: string,
    @Body() body: { starred?: boolean },
  ): Promise<GenerationRunDto> {
    const [existing] = await this.db
      .select()
      .from(generationRuns)
      .where(eq(generationRuns.promptId, promptId))
    if (!existing) throw new NotFoundException(`找不到运行记录：${promptId}`)
    const nextStarred = typeof body?.starred === 'boolean' ? body.starred : !existing.starred
    const [row] = await this.db
      .update(generationRuns)
      .set({ starred: nextStarred })
      .where(eq(generationRuns.promptId, promptId))
      .returning()
    await this.assets?.syncFavoriteFromRun(promptId, nextStarred)
    return toGenerationRunDto(row!)
  }
}
