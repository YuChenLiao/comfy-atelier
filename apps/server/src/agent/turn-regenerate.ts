import crypto from 'node:crypto'
import { BadRequestException } from '@nestjs/common'
import { and, eq, gt } from 'drizzle-orm'
import type { ToolSpec } from 'agent-comfyui-workbench-core'
import type {
  AtelierSseEvent,
  ContextCompactionSummary,
  LlmProviderId,
  LlmThinkingLevel,
  MessageDto,
  MessagePart,
  RegenerateTurnInput,
} from '@atelier/shared'
import type { AtelierDb } from '../database/database.module.js'
import { conversations, messages } from '../database/schema.js'
import type { ConversationModeSnapshot } from '../database/schema.js'
import type { ConversationEventBus } from '../events/conversation-event-bus.service.js'
import { UUID_RE } from '../http-security.js'
import { ALLOWED_THINKING_LEVELS, parseThinkingLevel } from '../llm/llm-thinking.js'
import type { MemoryService } from '../memory/memory.service.js'
import type { PipelinesService } from '../pipelines/pipelines.service.js'
import type { PromptsService } from '../prompts/prompts.service.js'
import type { SettingsService } from '../settings/settings.service.js'
import { stampTurnId, toMessageDto } from './agent-prompts.js'
import type { SequencedMessage } from './context-compactor.js'
import type { ConversationTurnLock } from './conversation-turn-lock.service.js'
import { createSessionToolLoader, detectRequiredGroupsFromHistory, parseStoredToolGroups } from './tool-loader.js'
import type { SessionToolGroup } from './tool-loader.js'
import { prepareTurnPromptContext } from './turn-context.js'
import type { ExecuteModelLoopOpts } from './turn-context.js'

const ALLOWED_PROVIDERS = new Set<LlmProviderId>(['deepseek', 'gemini'])

function isRealUserMessage(msg: { role: string; parts: MessagePart[] }): boolean {
  return msg.role === 'user' && msg.parts.some(p => p.type !== 'notice')
}

export function parseRegenerateRequest(body: unknown): RegenerateTurnInput {
  if (body === undefined || body === null) return {}
  if (typeof body !== 'object' || Array.isArray(body)) {
    throw new BadRequestException('请求体必须是 JSON 对象')
  }
  const raw = body as Record<string, unknown>
  const out: RegenerateTurnInput = {}

  if (raw.messageId !== undefined && raw.messageId !== '') {
    if (typeof raw.messageId !== 'string' || !UUID_RE.test(raw.messageId.trim())) {
      throw new BadRequestException('字段 messageId 必须是合法 UUID')
    }
    out.messageId = raw.messageId.trim()
  }

  if (raw.editedText !== undefined) {
    if (typeof raw.editedText !== 'string') {
      throw new BadRequestException('字段 editedText 必须是字符串')
    }
    out.editedText = raw.editedText
  }

  if (raw.provider !== undefined) {
    if (typeof raw.provider !== 'string' || !ALLOWED_PROVIDERS.has(raw.provider as LlmProviderId)) {
      throw new BadRequestException('字段 provider 无效，仅支持 deepseek 或 gemini')
    }
    out.provider = raw.provider as LlmProviderId
  }

  if (raw.model !== undefined) {
    if (typeof raw.model !== 'string') {
      throw new BadRequestException('字段 model 必须是字符串')
    }
    const trimmed = raw.model.trim()
    if (trimmed !== '') out.model = trimmed
  }

  if (raw.thinkingLevel !== undefined) {
    if (typeof raw.thinkingLevel !== 'string' || !ALLOWED_THINKING_LEVELS.has(raw.thinkingLevel as LlmThinkingLevel)) {
      throw new BadRequestException('字段 thinkingLevel 无效，仅支持 auto/off/low/medium/high/max')
    }
    out.thinkingLevel = raw.thinkingLevel as LlmThinkingLevel
  }

  if (raw.clientTurnId !== undefined) {
    if (typeof raw.clientTurnId !== 'string' || raw.clientTurnId.trim().length > 128) {
      throw new BadRequestException('字段 clientTurnId 格式无效')
    }
    const trimmed = raw.clientTurnId.trim()
    if (trimmed !== '') out.clientTurnId = trimmed
  }

  return out
}

export async function prepareRegenerateTarget(opts: {
  db: AtelierDb
  prompts?: PromptsService
  conversationId: string
  rawHistory: readonly SequencedMessage[]
  input: RegenerateTurnInput
  currentCompactBeforeSeq: number
  currentCompactSummary: ContextCompactionSummary | null
}): Promise<{
  ok: true
  userMessage: MessageDto
  targetSeq: number
  nextCompactBeforeSeq: number
  nextCompactSummary: ContextCompactionSummary | null
  clearSummary: boolean
} | {
  ok: false
  code: string
  message: string
}> {
  let target: SequencedMessage | undefined
  if (opts.input.messageId) {
    target = opts.rawHistory.find(m => m.id === opts.input.messageId)
    if (!target) {
      return { ok: false, code: 'message_not_found', message: '找不到指定的消息，无法重试或编辑' }
    }
    if (!isRealUserMessage(target)) {
      return { ok: false, code: 'invalid_target_message', message: '仅支持对用户消息执行编辑或重试' }
    }
  } else {
    for (let i = opts.rawHistory.length - 1; i >= 0; i -= 1) {
      if (isRealUserMessage(opts.rawHistory[i]!)) {
        target = opts.rawHistory[i]
        break
      }
    }
    if (!target) {
      return { ok: false, code: 'no_user_message', message: '当前会话尚无用户消息，无法重试' }
    }
  }

  const { seq: _dropSeq, ...targetDto } = target
  let updatedUserDto: MessageDto = targetDto
  if (opts.input.editedText !== undefined) {
    const trimmedText = opts.input.editedText.trim()
    const preserved = target.parts.filter(p => p.type !== 'text' && p.type !== 'skill_invoke')
    if (trimmedText === '' && preserved.length === 0) {
      return { ok: false, code: 'empty_message', message: '编辑后的消息内容不能为空' }
    }
    const nextParts: MessagePart[] = [...preserved]
    if (trimmedText !== '') {
      const slashSkills = opts.prompts ? await opts.prompts.resolveSlashSkills(trimmedText) : []
      nextParts.push(...slashSkills)
      nextParts.push({ type: 'text', text: trimmedText })
    }
    const [updatedRow] = await opts.db
      .update(messages)
      .set({ parts: nextParts })
      .where(and(eq(messages.id, target.id), eq(messages.conversationId, opts.conversationId)))
      .returning()
    if (updatedRow) updatedUserDto = toMessageDto(updatedRow)
  }

  // Delete ONLY subsequent messages in this conversation; never touch generation_runs or assets.
  await opts.db
    .delete(messages)
    .where(and(eq(messages.conversationId, opts.conversationId), gt(messages.seq, target.seq)))

  const targetSeq = Number(target.seq)
  const shouldClearSummary = Boolean(opts.currentCompactSummary && opts.currentCompactSummary.upToSeq >= targetSeq)
  const nextCompactSummary = shouldClearSummary ? null : opts.currentCompactSummary
  const nextCompactBeforeSeq = opts.currentCompactBeforeSeq >= targetSeq
    ? Math.max(0, targetSeq - 1)
    : opts.currentCompactBeforeSeq

  return {
    ok: true,
    userMessage: updatedUserDto,
    targetSeq,
    nextCompactBeforeSeq,
    nextCompactSummary,
    clearSummary: shouldClearSummary,
  }
}

export interface RegenerateTurnDeps {
  db: AtelierDb
  settings: SettingsService
  turnLock: ConversationTurnLock
  eventBus?: ConversationEventBus
  prompts?: PromptsService
  pipelines?: PipelinesService
  memory?: MemoryService
  maxSteps: number
  resetRetryTracker: (conversationId: string) => void
  discardFollowup?: (conversationId: string) => void
  getAllTools: (
    allowMaterialize: boolean,
    preferredVisionTarget?: { provider: LlmProviderId; model: string },
    activeModeSnapshot?: ConversationModeSnapshot | null,
    askUserEmit?: (event: AtelierSseEvent) => void,
  ) => ToolSpec[]
  loadRawHistory: (conversationId: string) => Promise<SequencedMessage[]>
  persistPatch: (conversationId: string, patch: { enabledToolGroups?: SessionToolGroup[] }) => Promise<void>
  executeModelLoop: (opts: ExecuteModelLoopOpts) => Promise<boolean>
  onErrorLog: (message: string) => void
}

export async function executeRegenerateTurn(
  deps: RegenerateTurnDeps,
  conversationId: string,
  input: RegenerateTurnInput,
  emit: (event: AtelierSseEvent) => void,
  signal: AbortSignal,
  abortController?: AbortController,
): Promise<void> {
  const turnId = input.clientTurnId?.trim() || crypto.randomUUID()
  const send = (event: AtelierSseEvent): void => {
    const stamped = stampTurnId(event, turnId)
    emit(stamped)
    deps.eventBus?.publish(conversationId, stamped)
  }
  let terminalSent = false
  const emitTerminal = (aborted?: boolean): void => {
    if (terminalSent) return
    terminalSent = true
    send({ type: 'turn_end', conversationId, ...(aborted ? { aborted: true } : {}) })
  }
  const releaseLock = deps.turnLock.tryAcquire(conversationId, {
    turnId,
    source: 'user',
    ...(abortController ? { abortController } : {}),
  })
  if (!releaseLock) {
    emit({ type: 'turn_error', turnId, code: 'turn_in_progress', message: '当前会话已有进行中的对话回合，请等待完成或先停止后再操作。' })
    emit({ type: 'turn_end', conversationId, turnId })
    return
  }

  try {
    const [conv] = await deps.db.select().from(conversations).where(eq(conversations.id, conversationId))
    if (!conv) {
      send({ type: 'turn_error', message: `找不到会话：${conversationId}`, code: 'conversation_not_found' })
      emitTerminal()
      return
    }
    const cfg = await deps.settings.resolve()
    const effectiveMaxSteps = cfg.permissions?.guardrails.maxToolStepsPerTurn ?? deps.maxSteps
    const provider: LlmProviderId = input.provider ?? conv.provider ?? cfg.defaultProvider
    const model: string = input.model?.trim() || conv.model || cfg.defaultModel
    const thinkingLevel = input.thinkingLevel ?? parseThinkingLevel(conv.thinkingLevel ?? cfg.defaultThinkingLevel)
    // Prepare prompt context BEFORE mutating DB so failures never leave half-truncated history.
    const promptCtx = await prepareTurnPromptContext({
      prompts: deps.prompts,
      pipelines: deps.pipelines,
      memory: deps.memory,
      conversationId,
      modeId: conv.modeId,
      existingSnapshot: conv.modeSnapshot,
      freezeSnapshot: true,
    })
    const initialHistory = await deps.loadRawHistory(conversationId)
    const nextContextEpoch = conv.contextEpoch + 1
    const prep = await deps.db.transaction(async tx => {
      const res = await prepareRegenerateTarget({
        db: tx as unknown as AtelierDb,
        prompts: deps.prompts,
        conversationId,
        rawHistory: initialHistory,
        input,
        currentCompactBeforeSeq: Number(conv.compactBeforeSeq ?? 0),
        currentCompactSummary: conv.compactSummary ?? null,
      })
      if (!res.ok) return res
      await tx.update(conversations).set({
        provider,
        model,
        thinkingLevel,
        compactBeforeSeq: res.nextCompactBeforeSeq,
        contextEpoch: nextContextEpoch,
        ...(res.clearSummary ? { compactSummary: null } : {}),
        ...(conv.modeSnapshot === null && promptCtx.frozenModeSnapshot ? { modeSnapshot: promptCtx.frozenModeSnapshot } : {}),
        updatedAt: new Date(),
      }).where(eq(conversations.id, conversationId))
      return res
    })
    if (!prep.ok) {
      send({ type: 'turn_error', message: prep.message, code: prep.code })
      emitTerminal()
      return
    }
    deps.resetRetryTracker(conversationId)
    deps.discardFollowup?.(conversationId)
    if (prep.clearSummary) {
      send({ type: 'conversation_updated', conversationId, title: conv.title })
    }

    const placeholderAssistantId = crypto.randomUUID()
    send({ type: 'turn_start', conversationId, source: 'user', userMessage: prep.userMessage, assistantMessageId: placeholderAssistantId })
    const rawHistory = await deps.loadRawHistory(conversationId)
    const toolSession = createSessionToolLoader(
      deps.getAllTools(true, { provider, model }, promptCtx.frozenModeSnapshot, send),
      parseStoredToolGroups(conv.enabledToolGroups),
    )
    toolSession.enableGroups([...detectRequiredGroupsFromHistory(rawHistory), ...promptCtx.extraGroups])
    const dirtyBefore = toolSession.drainDirtyGroups()
    if (dirtyBefore) await deps.persistPatch(conversationId, { enabledToolGroups: dirtyBefore })

    const completedNaturally = await deps.executeModelLoop({
      conversationId,
      contextEpoch: nextContextEpoch,
      turnKind: 'user',
      provider,
      model,
      thinkingLevel,
      systemPrompt: promptCtx.systemPrompt,
      rawHistory,
      compactBeforeSeq: prep.nextCompactBeforeSeq,
      compactSummary: prep.nextCompactSummary,
      placeholderAssistantId,
      maxSteps: effectiveMaxSteps,
      toolResolver: {
        getActiveToolDefs: () => toolSession.getActiveToolDefs(),
        resolveTool: name => toolSession.resolveToolForExecution(name),
        allowDeliverNotice: true,
        onStepComplete: async () => {
          const dirty = toolSession.drainDirtyGroups()
          if (dirty) await deps.persistPatch(conversationId, { enabledToolGroups: dirty })
        },
      },
      emit: send,
      signal,
    })
    if (!signal.aborted && !completedNaturally) {
      send({ type: 'turn_error', code: 'max_tool_steps', message: `本回合已达到最大工具调用步数上限（${effectiveMaxSteps} 步），已停止继续执行。` })
    }
    emitTerminal(signal.aborted)
  } catch (err) {
    if (signal.aborted) { emitTerminal(true); return }
    const message = err instanceof Error ? err.message : String(err)
    deps.onErrorLog(`Regenerate turn failed (${conversationId}): ${message}`)
    send({ type: 'turn_error', message })
    emitTerminal(false)
  } finally {
    emitTerminal(signal.aborted)
    releaseLock()
  }
}
