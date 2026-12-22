import crypto from 'node:crypto'
import { Inject, Injectable, Logger, Optional } from '@nestjs/common'
import type { OnModuleInit } from '@nestjs/common'
import { asc, eq } from 'drizzle-orm'
import type { ToolSpec } from 'agent-comfyui-workbench-core'
import type {
  AtelierSseEvent,
  ChatRequestInput,
  LlmProviderId,
} from '@atelier/shared'
import { AssetsService } from '../assets/assets.service.js'
import { DRIZZLE } from '../database/database.module.js'
import type { AtelierDb } from '../database/database.module.js'
import { conversations, messages } from '../database/schema.js'
import type { ConversationModeSnapshot } from '../database/schema.js'
import { ConversationEventBus } from '../events/conversation-event-bus.service.js'
import { resolveSamplingForStep } from '../llm/llm-sampling.js'
import { parseThinkingLevel } from '../llm/llm-thinking.js'
import { LlmRouterService } from '../llm/llm-router.service.js'
import { MaterialsService } from '../materials/materials.service.js'
import { MemoryService } from '../memory/memory.service.js'
import { PipelinesService } from '../pipelines/pipelines.service.js'
import { PromptsService } from '../prompts/prompts.service.js'
import { RagIngestionService } from '../rag/rag-ingestion.service.js'
import { RagSearchService } from '../rag/rag-search.service.js'
import { SettingsService } from '../settings/settings.service.js'
import { VlmCritiqueService } from '../vision/vlm-critique.service.js'
import { RunSyncService } from '../workbench/run-sync.service.js'
import { WorkbenchService } from '../workbench/workbench.service.js'
import { buildAssistantMessageParts, deriveTitle, sanitizeHistoryMedia, stampTurnId, toMessageDto } from './agent-prompts.js'
import { computeNextCompactWatermark, projectHistoryForLlm } from './context-compactor.js'
import type { SequencedMessage } from './context-compactor.js'
import { ConversationTurnLock } from './conversation-turn-lock.service.js'
import { FollowupQueueService } from './followup-queue.service.js'
import { runPipelineRefineTurn } from './pipeline-refine-turn.js'
import { buildReactiveToolResolver, formatReactiveNoticeText, REACTIVE_RETRY_MAX_STEPS, ReactiveRetryTracker } from './reactive-retry.js'
import { createSessionToolLoader, detectRequiredGroupsFromHistory, parseStoredToolGroups } from './tool-loader.js'
import type { SessionToolGroup } from './tool-loader.js'
import { executeToolBatchStep } from './tool-step-runner.js'
import type { PendingToolCall } from './tool-step-runner.js'
import { assembleAgentTools, persistConversationStatePatch, prepareTurnPromptContext } from './turn-context.js'
import type { ExecuteModelLoopOpts } from './turn-context.js'
import { prepareHistoryMaterialRefs, resolveTurnInputParts } from './turn-input-resolver.js'
import { prepareHistoryInlineImages } from './turn-media-prep.js'

const MAX_TOOL_STEPS = 10
const REACTIVE_MAX_TOOL_STEPS = 2

@Injectable()
export class AgentLoopService implements OnModuleInit {
  private readonly logger = new Logger('AgentLoopService')
  private readonly retryTracker = new ReactiveRetryTracker()

  constructor(
    @Inject(DRIZZLE) private readonly db: AtelierDb,
    @Inject(LlmRouterService) private readonly llm: LlmRouterService,
    @Inject(SettingsService) private readonly settings: SettingsService,
    @Inject(WorkbenchService) private readonly workbench: WorkbenchService,
    @Inject(ConversationTurnLock) private readonly turnLock: ConversationTurnLock,
    @Optional() @Inject(ConversationEventBus) private readonly eventBus?: ConversationEventBus,
    @Optional() @Inject(RunSyncService) private readonly runSync?: RunSyncService,
    @Optional() @Inject(FollowupQueueService) private readonly followupQueue?: FollowupQueueService,
    @Optional() @Inject(AssetsService) private readonly assets?: AssetsService,
    @Optional() @Inject(MaterialsService) private readonly materials?: MaterialsService,
    @Optional() @Inject(RagSearchService) private readonly ragSearch?: RagSearchService,
    @Optional() @Inject(RagIngestionService) private readonly ragIngestion?: RagIngestionService,
    @Optional() @Inject(VlmCritiqueService) private readonly vision?: VlmCritiqueService,
    @Optional() @Inject(PromptsService) private readonly prompts?: PromptsService,
    @Optional() @Inject(PipelinesService) private readonly pipelines?: PipelinesService,
    @Optional() @Inject(MemoryService) private readonly memory?: MemoryService,
  ) {}

  private getAllTools(
    allowMaterialize = true,
    preferredVisionTarget?: { provider: LlmProviderId; model: string },
    activeModeSnapshot?: ConversationModeSnapshot | null,
  ): ToolSpec[] {
    return assembleAgentTools({
      workbench: this.workbench,
      assets: this.assets,
      materials: this.materials,
      ragSearch: this.ragSearch,
      vision: this.vision,
      prompts: this.prompts,
      pipelines: this.pipelines,
      memory: this.memory,
      activeModeSnapshot,
      allowMaterialize,
      preferredVisionTarget,
    })
  }

  private async loadRawHistory(conversationId: string) {
    const rows = await this.db
      .select()
      .from(messages)
      .where(eq(messages.conversationId, conversationId))
      .orderBy(asc(messages.seq))
    return rows.map(row => ({ ...toMessageDto(row), seq: Number(row.seq) }))
  }

  private persistConversationPatch(
    conversationId: string,
    patch: { enabledToolGroups?: SessionToolGroup[]; compactBeforeSeq?: number; contextEpoch?: number },
  ): Promise<void> {
    return persistConversationStatePatch(this.db, conversationId, patch)
  }

  onModuleInit(): void {
    this.followupQueue?.registerRunner((conversationId, mergedNotice) =>
      this.runReactiveTurn(conversationId, mergedNotice))
    this.pipelines?.registerAgentBridge({
      isLocked: cid => this.turnLock.isLocked(cid),
      tryAcquire: (cid, turnId, abortController) => this.turnLock.tryAcquire(cid, { turnId, source: 'pipeline', abortController }),
      onLockRelease: listener => this.turnLock.onRelease(listener),
      runRefineTurn: req => {
        void runPipelineRefineTurn({
          db: this.db,
          settings: this.settings,
          prompts: this.prompts,
          eventBus: this.eventBus,
          getAllTools: (a, p, m) => this.getAllTools(a, p, m),
          loadRawHistory: cid => this.loadRawHistory(cid),
          executeModelLoop: opts => this.executeModelLoop(opts),
        }, req).catch(err => this.logger.error(`Pipeline refine turn crashed (${req.pipelineId}): ${err instanceof Error ? err.message : String(err)}`))
      },
    })
  }

  async runTurn(
    conversationId: string,
    input: ChatRequestInput,
    emit: (event: AtelierSseEvent) => void,
    signal: AbortSignal,
    abortController?: AbortController,
  ): Promise<void> {
    const turnId = input.clientTurnId?.trim() || crypto.randomUUID()
    const send = (event: AtelierSseEvent): void => {
      const stamped = stampTurnId(event, turnId)
      emit(stamped)
      this.eventBus?.publish(conversationId, stamped)
    }

    let terminalSent = false
    const emitTerminal = (aborted?: boolean): void => {
      if (terminalSent) return
      terminalSent = true
      send({ type: 'turn_end', conversationId, ...(aborted ? { aborted: true } : {}) })
    }

    const releaseLock = this.turnLock.tryAcquire(conversationId, { turnId, source: 'user', ...(abortController ? { abortController } : {}) })
    if (!releaseLock) {
      emit({ type: 'turn_error', turnId, code: 'turn_in_progress', message: '当前会话已有进行中的对话回合，请等待完成或先停止后再发送。' })
      emit({ type: 'turn_end', conversationId, turnId })
      return
    }

    try {
      const [conv] = await this.db.select().from(conversations).where(eq(conversations.id, conversationId))
      if (!conv) {
        send({ type: 'turn_error', message: `找不到会话：${conversationId}`, code: 'conversation_not_found' })
        emitTerminal()
        return
      }
      const cfg = await this.settings.resolve()
      const provider: LlmProviderId = input.provider ?? conv.provider ?? cfg.defaultProvider
      const model: string = input.model?.trim() || conv.model || cfg.defaultModel
      const thinkingLevel = input.thinkingLevel ?? parseThinkingLevel(conv.thinkingLevel ?? cfg.defaultThinkingLevel)
      const resolvedInput = await resolveTurnInputParts(input, {
        workbench: this.workbench,
        ...(this.assets ? { assets: this.assets } : {}),
        ...(this.materials ? { materials: this.materials } : {}),
        ...(this.prompts ? { prompts: this.prompts } : {}),
      })
      if (!resolvedInput.ok) {
        send({ type: 'turn_error', message: resolvedInput.message, code: resolvedInput.code })
        emitTerminal()
        return
      }
      this.retryTracker.reset(conversationId)
      const promptCtx = await prepareTurnPromptContext({
        prompts: this.prompts,
        pipelines: this.pipelines,
        memory: this.memory,
        conversationId,
        modeId: conv.modeId,
        existingSnapshot: conv.modeSnapshot,
        freezeSnapshot: true,
      })
      const shouldAutoTitle = conv.title === '新画室对话' && input.text.trim() !== ''
      const nextTitle = shouldAutoTitle ? deriveTitle(input.text) : conv.title
      await this.db.update(conversations).set({
        provider,
        model,
        thinkingLevel,
        title: nextTitle,
        ...(conv.modeSnapshot === null && promptCtx.frozenModeSnapshot ? { modeSnapshot: promptCtx.frozenModeSnapshot } : {}),
        updatedAt: new Date(),
      }).where(eq(conversations.id, conversationId))
      if (shouldAutoTitle) send({ type: 'conversation_updated', conversationId, title: nextTitle })
      const [userRow] = await this.db.insert(messages).values({ conversationId, role: 'user', parts: resolvedInput.parts }).returning()
      const placeholderAssistantId = crypto.randomUUID()
      send({ type: 'turn_start', conversationId, source: 'user', userMessage: toMessageDto(userRow!), assistantMessageId: placeholderAssistantId })

      const rawHistory = await this.loadRawHistory(conversationId)
      const toolSession = createSessionToolLoader(
        this.getAllTools(true, { provider, model }, promptCtx.frozenModeSnapshot),
        parseStoredToolGroups(conv.enabledToolGroups),
      )
      toolSession.enableGroups([...detectRequiredGroupsFromHistory(rawHistory), ...promptCtx.extraGroups])
      const currentCompactSeq = Number(conv.compactBeforeSeq ?? 0)
      const nextCompactSeq = computeNextCompactWatermark(rawHistory, currentCompactSeq)
      const compacted = nextCompactSeq > currentCompactSeq
      const nextContextEpoch = compacted ? conv.contextEpoch + 1 : conv.contextEpoch
      const dirtyGroupsBefore = toolSession.drainDirtyGroups()
      if (dirtyGroupsBefore || compacted) {
        await this.persistConversationPatch(conversationId, {
          ...(dirtyGroupsBefore ? { enabledToolGroups: dirtyGroupsBefore } : {}),
          ...(compacted ? { compactBeforeSeq: nextCompactSeq, contextEpoch: nextContextEpoch } : {}),
        })
      }

      const completedNaturally = await this.executeModelLoop({
        conversationId,
        contextEpoch: nextContextEpoch,
        turnKind: 'user',
        provider,
        model,
        thinkingLevel,
        systemPrompt: promptCtx.systemPrompt,
        rawHistory,
        compactBeforeSeq: nextCompactSeq,
        placeholderAssistantId,
        maxSteps: MAX_TOOL_STEPS,
        toolResolver: {
          getActiveToolDefs: () => toolSession.getActiveToolDefs(),
          resolveTool: name => toolSession.resolveToolForExecution(name),
          allowDeliverNotice: true,
          onStepComplete: async () => {
            const dirty = toolSession.drainDirtyGroups()
            if (dirty) await this.persistConversationPatch(conversationId, { enabledToolGroups: dirty })
          },
        },
        emit: send,
        signal,
      })

      if (!signal.aborted && !completedNaturally) {
        send({
          type: 'turn_error',
          code: 'max_tool_steps',
          message: `本回合已达到最大工具调用步数上限（${MAX_TOOL_STEPS} 步），已停止继续执行。`,
        })
      }
      emitTerminal(signal.aborted)
    } catch (err) {
      if (signal.aborted) {
        emitTerminal(true)
        return
      }
      const message = err instanceof Error ? err.message : String(err)
      this.logger.error(`Turn failed (${conversationId}): ${message}`)
      send({ type: 'turn_error', message })
      emitTerminal(false)
    } finally {
      emitTerminal(signal.aborted)
      releaseLock()
    }
  }

  async runReactiveTurn(conversationId: string, noticeText: string): Promise<void> {
    const turnId = crypto.randomUUID()
    const abortController = new AbortController()
    const signal = abortController.signal
    const send = (event: AtelierSseEvent): void => {
      this.eventBus?.publish(conversationId, stampTurnId(event, turnId))
    }

    let terminalSent = false
    const emitTerminal = (aborted?: boolean): void => {
      if (terminalSent) return
      terminalSent = true
      send({ type: 'turn_end', conversationId, ...(aborted ? { aborted: true } : {}) })
    }

    const releaseLock = this.turnLock.tryAcquire(conversationId, { turnId, source: 'reactive', abortController })
    if (!releaseLock) {
      this.followupQueue?.enqueue(conversationId, noticeText)
      return
    }

    try {
      const [conv] = await this.db.select().from(conversations).where(eq(conversations.id, conversationId))
      if (!conv) return
      const cfg = await this.settings.resolve()
      const provider: LlmProviderId = conv.provider ?? cfg.defaultProvider
      const model: string = conv.model || cfg.defaultModel
      const thinkingLevel = parseThinkingLevel(conv.thinkingLevel ?? cfg.defaultThinkingLevel)
      const remainingRetries = cfg.reactiveFollowup !== 'off' && cfg.autoCritiqueRetry
        ? this.retryTracker.remaining(conversationId)
        : 0
      const allowAutoRetry = remainingRetries > 0
      const storedNoticeText = await formatReactiveNoticeText(this.db, conversationId, noticeText, remainingRetries)

      const [noticeRow] = await this.db
        .insert(messages)
        .values({ conversationId, role: 'user', parts: [{ type: 'notice', text: storedNoticeText }] })
        .returning()
      const noticeMessage = toMessageDto(noticeRow!)

      const placeholderAssistantId = crypto.randomUUID()
      send({ type: 'turn_start', conversationId, source: 'reactive', userMessage: noticeMessage, assistantMessageId: placeholderAssistantId })

      const rawHistory = await this.loadRawHistory(conversationId)
      const reactivePromptCtx = await prepareTurnPromptContext({
        prompts: this.prompts,
        modeId: conv.modeId,
        existingSnapshot: conv.modeSnapshot,
        freezeSnapshot: false,
      })
      const reactiveAllTools = this.getAllTools(false, { provider, model }, reactivePromptCtx.frozenModeSnapshot)
      // Prefix-aligned tool list (never mutates enabled_tool_groups or watermark).
      const reactiveToolSession = createSessionToolLoader(
        reactiveAllTools,
        parseStoredToolGroups(conv.enabledToolGroups),
      )
      reactiveToolSession.enableGroups([...detectRequiredGroupsFromHistory(rawHistory), ...reactivePromptCtx.extraGroups])
      const reactiveResolver = buildReactiveToolResolver({
        reactiveAllTools,
        reactiveToolSession,
        allowAutoRetry,
        onGenerationCommitted: () => { this.retryTracker.consume(conversationId) },
      })

      await this.executeModelLoop({
        conversationId,
        contextEpoch: conv.contextEpoch,
        turnKind: 'reactive',
        provider,
        model,
        thinkingLevel,
        systemPrompt: reactivePromptCtx.systemPrompt,
        rawHistory,
        compactBeforeSeq: Number(conv.compactBeforeSeq ?? 0),
        placeholderAssistantId,
        maxSteps: allowAutoRetry ? REACTIVE_RETRY_MAX_STEPS : REACTIVE_MAX_TOOL_STEPS,
        toolResolver: reactiveResolver,
        emit: send,
        signal,
      })

      emitTerminal(signal.aborted)
    } catch (err) {
      if (signal.aborted) {
        emitTerminal(true)
        return
      }
      const message = err instanceof Error ? err.message : String(err)
      this.logger.warn(`Reactive turn failed (${conversationId}): ${message}`)
      send({ type: 'turn_error', message })
      emitTerminal(false)
    } finally {
      emitTerminal(signal.aborted)
      releaseLock()
    }
  }

  private async executeModelLoop(opts: ExecuteModelLoopOpts): Promise<boolean> {
    const { conversationId, provider, model, systemPrompt, maxSteps, toolResolver, emit, signal } = opts

    const { history: projected, compactedMessageIds } = projectHistoryForLlm(opts.rawHistory, opts.compactBeforeSeq)
    const mediaSafeHistory = sanitizeHistoryMedia(
      projected,
      filePath => this.workbench.isAuthorizedPath(filePath),
    )
    const { history, resolvedMaterialImages } = prepareHistoryMaterialRefs(
      mediaSafeHistory,
      this.materials,
      compactedMessageIds,
    )
    const inlineImageMap = await prepareHistoryInlineImages(history, compactedMessageIds)

    for (let step = 0; step < maxSteps; step += 1) {
      if (signal.aborted) break

      const assistantId = step === 0 ? opts.placeholderAssistantId : crypto.randomUUID()
      let textAcc = ''
      const reasoningSegments: Array<{ text: string; thoughtSignature?: string }> = []
      const pendingCalls: PendingToolCall[] = []
      let usage: { promptTokens?: number; completionTokens?: number; totalTokens?: number } | undefined

      const { params: sampling } = resolveSamplingForStep({
        preset: this.settings.getSamplingPresetSync?.() ?? 'auto',
        provider,
        model,
        turnKind: opts.turnKind,
        step,
        history,
        thinkingLevel: opts.thinkingLevel,
      })

      for await (const chunk of this.llm.streamTurn(provider, {
        model,
        systemPrompt,
        history,
        tools: toolResolver.getActiveToolDefs(),
        signal,
        ...(sampling ? { sampling } : {}),
        ...(opts.thinkingLevel ? { thinkingLevel: opts.thinkingLevel } : {}),
        ...(resolvedMaterialImages.size > 0 ? { resolvedMaterialImages } : {}),
        inlineImageMap,
        ...(compactedMessageIds.size > 0 ? { compactedMessageIds } : {}),
      })) {
        if (signal.aborted) break
        if (chunk.type === 'reasoning_delta') {
          const last = reasoningSegments[reasoningSegments.length - 1]
          if (last && last.thoughtSignature === undefined) last.text += chunk.delta
          else reasoningSegments.push({ text: chunk.delta })
          emit({ type: 'reasoning_delta', messageId: assistantId, delta: chunk.delta })
        } else if (chunk.type === 'reasoning_signature') {
          const last = reasoningSegments[reasoningSegments.length - 1]
          if (last && last.thoughtSignature === undefined) last.thoughtSignature = chunk.thoughtSignature
          else reasoningSegments.push({ text: '', thoughtSignature: chunk.thoughtSignature })
        } else if (chunk.type === 'text_delta') {
          textAcc += chunk.delta
          emit({ type: 'text_delta', messageId: assistantId, delta: chunk.delta })
        } else if (chunk.type === 'tool_call') {
          pendingCalls.push({
            callId: chunk.callId,
            name: chunk.name,
            args: chunk.args,
            ...(chunk.thoughtSignature ? { thoughtSignature: chunk.thoughtSignature } : {}),
            ...(chunk.parseError ? { parseError: chunk.parseError, rawArguments: chunk.rawArguments } : {}),
          })
        } else if (chunk.type === 'usage') {
          usage = { promptTokens: chunk.promptTokens, completionTokens: chunk.completionTokens, totalTokens: chunk.totalTokens }
        }
      }

      const assistantParts = buildAssistantMessageParts(reasoningSegments, textAcc, pendingCalls)

      if (assistantParts.length > 0) {
        const [aRow] = await this.db
          .insert(messages)
          .values({
            id: assistantId,
            conversationId,
            role: 'assistant',
            parts: assistantParts,
            tokenUsage: usage ?? null,
          })
          .returning()
        const aDto = toMessageDto(aRow!)
        history.push(aDto)
        emit({ type: 'message_committed', message: aDto })
      }

      if (pendingCalls.length === 0) {
        return !signal.aborted
      }

      const toolResultParts = await executeToolBatchStep({
        db: this.db,
        workbench: this.workbench,
        ...(this.runSync ? { runSync: this.runSync } : {}),
        ...(this.followupQueue ? { followupQueue: this.followupQueue } : {}),
        conversationId,
        assistantId,
        contextEpoch: opts.contextEpoch,
        pendingCalls,
        resolveTool: toolResolver.resolveTool,
        allowDeliverNotice: toolResolver.allowDeliverNotice,
        emit,
        onWorkflowMutated: () => this.ragIngestion?.schedulePersonalSync(),
        ...(toolResolver.onRunRegistered ? { onRunRegistered: toolResolver.onRunRegistered } : {}),
        signal,
      })

      if (toolResultParts.length > 0) {
        const [tRow] = await this.db.insert(messages).values({ conversationId, role: 'tool', parts: toolResultParts }).returning()
        const tDto = toMessageDto(tRow!)
        history.push(tDto)
        emit({ type: 'message_committed', message: tDto })
      }
      await toolResolver.onStepComplete?.()

      if (signal.aborted) break
    }

    return false
  }
}
