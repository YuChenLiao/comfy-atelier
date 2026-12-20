import {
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
} from '@nestjs/common'
import { asc, desc, eq } from 'drizzle-orm'
import type {
  ActiveTurnInfo,
  ConversationDto,
  CreateConversationInput,
  GenerationRunDto,
  MessageDto,
  UpdateConversationInput,
} from '@atelier/shared'
import { DRIZZLE } from '../database/database.module.js'
import type { AtelierDb } from '../database/database.module.js'
import { conversations, generationRuns, messages } from '../database/schema.js'
import { SettingsService } from '../settings/settings.service.js'
import { ConversationTurnLock } from '../agent/conversation-turn-lock.service.js'
import { FollowupQueueService } from '../agent/followup-queue.service.js'
import { AssetsService } from '../assets/assets.service.js'
import { WorkbenchService } from '../workbench/workbench.service.js'

function toConversationDto(row: typeof conversations.$inferSelect): ConversationDto {
  return {
    id: row.id,
    title: row.title,
    provider: row.provider,
    model: row.model,
    toolset: row.toolset,
    contextEpoch: row.contextEpoch,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
  }
}

function toRunDto(row: typeof generationRuns.$inferSelect): GenerationRunDto {
  return {
    promptId: row.promptId,
    conversationId: row.conversationId,
    messageId: row.messageId,
    toolCallId: row.toolCallId,
    workflowId: row.workflowId,
    workflowHash: row.workflowHash,
    state: row.state,
    vars: row.vars,
    artifacts: row.artifacts,
    starred: row.starred,
    error: row.error ?? null,
    submittedAt: row.submittedAt.toISOString(),
    finishedAt: row.finishedAt ? row.finishedAt.toISOString() : null,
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
  ) {}

  @Get('conversations')
  async list(): Promise<{ conversations: ConversationDto[] }> {
    const rows = await this.db
      .select()
      .from(conversations)
      .orderBy(desc(conversations.updatedAt))
    return { conversations: rows.map(toConversationDto) }
  }

  @Post('conversations')
  async create(@Body() body: CreateConversationInput): Promise<ConversationDto> {
    const cfg = await this.settings.resolve()
    const [row] = await this.db
      .insert(conversations)
      .values({
        title: body?.title?.trim() || '新画室对话',
        provider: body?.provider ?? cfg.defaultProvider,
        model: body?.model?.trim() || cfg.defaultModel,
        toolset: body?.toolset ?? cfg.defaultToolset,
      })
      .returning()
    return toConversationDto(row!)
  }

  @Get('conversations/:id')
  async detail(@Param('id') id: string): Promise<{
    conversation: ConversationDto
    messages: MessageDto[]
    runs: GenerationRunDto[]
    activeTurn: ActiveTurnInfo | null
  }> {
    const [conv] = await this.db
      .select()
      .from(conversations)
      .where(eq(conversations.id, id))
    if (!conv) throw new NotFoundException(`找不到会话：${id}`)

    const msgRows = await this.db
      .select()
      .from(messages)
      .where(eq(messages.conversationId, id))
      .orderBy(asc(messages.seq))

    const runRows = await this.db
      .select()
      .from(generationRuns)
      .where(eq(generationRuns.conversationId, id))
      .orderBy(desc(generationRuns.submittedAt))

    const runsOps = this.workbench.runtime?.driver?.runs
    const runs: GenerationRunDto[] = runRows.map(row => {
      const dto = toRunDto(row)
      if (row.state === 'queued' || row.state === 'running') {
        const mem = runsOps?.get(row.promptId)
        const preview = runsOps?.preview?.(row.promptId)
        if (mem?.queuePosition !== undefined) dto.queuePosition = mem.queuePosition
        if (mem?.progress !== undefined) dto.progress = mem.progress
        if (preview?.seq !== undefined) dto.previewSeq = preview.seq
      }
      return dto
    })

    return {
      conversation: toConversationDto(conv),
      messages: msgRows.map(r => ({
        id: r.id,
        conversationId: r.conversationId,
        role: r.role,
        parts: r.parts,
        tokenUsage: r.tokenUsage ?? null,
        createdAt: r.createdAt.toISOString(),
      })),
      runs,
      activeTurn: this.turnLock.getActiveTurn(id),
    }
  }

  @Patch('conversations/:id')
  async update(@Param('id') id: string, @Body() body: UpdateConversationInput): Promise<ConversationDto> {
    const [existing] = await this.db.select().from(conversations).where(eq(conversations.id, id))
    if (!existing) throw new NotFoundException(`找不到会话：${id}`)
    const [row] = await this.db
      .update(conversations)
      .set({
        ...(body.title !== undefined ? { title: body.title.trim() || existing.title } : {}),
        ...(body.provider !== undefined ? { provider: body.provider } : {}),
        ...(body.model !== undefined ? { model: body.model } : {}),
        ...(body.toolset !== undefined ? { toolset: body.toolset } : {}),
        updatedAt: new Date(),
      })
      .where(eq(conversations.id, id))
      .returning()
    return toConversationDto(row!)
  }

  @Delete('conversations/:id')
  async remove(@Param('id') id: string): Promise<{ ok: boolean }> {
    const release = this.turnLock.tryAcquire(id)
    if (!release) {
      throw new ConflictException('当前会话正在进行对话，请先停止后再删除')
    }
    try {
      this.followupQueue.discard(id)
      await this.db.delete(conversations).where(eq(conversations.id, id))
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
    return toRunDto(row!)
  }
}
