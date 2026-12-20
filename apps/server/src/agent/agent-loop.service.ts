import crypto from 'node:crypto'
import { Inject, Injectable, Logger, Optional } from '@nestjs/common'
import type { OnModuleInit } from '@nestjs/common'
import { asc, eq } from 'drizzle-orm'
import type { ToolSpec } from 'agent-comfyui-workbench-core'
import type {
  AssetRefPart,
  AtelierSseEvent,
  ChatRequestInput,
  ImageRefPart,
  LlmProviderId,
  MessagePart,
  ToolsetMode,
} from '@atelier/shared'
import { AssetsService } from '../assets/assets.service.js'
import { DRIZZLE } from '../database/database.module.js'
import type { AtelierDb } from '../database/database.module.js'
import { conversations, messages } from '../database/schema.js'
import { ConversationEventBus } from '../events/conversation-event-bus.service.js'
import { LlmRouterService } from '../llm/llm-router.service.js'
import type { LlmToolDef } from '../llm/llm.types.js'
import { SettingsService } from '../settings/settings.service.js'
import { RunSyncService } from '../workbench/run-sync.service.js'
import { WorkbenchService } from '../workbench/workbench.service.js'
import {
  buildReactiveSystemPrompt,
  buildSystemPrompt,
  deriveTitle,
  REACTIVE_ALLOWED_TOOLS,
  sanitizeHistoryMedia,
  stampTurnId,
  toMessageDto,
} from './agent-prompts.js'
import { createAtelierNativeTools } from './atelier-tools.js'
import { ConversationTurnLock } from './conversation-turn-lock.service.js'
import { FollowupQueueService } from './followup-queue.service.js'
import { createTurnToolSession } from './tool-loader.js'
import { executeToolBatchStep } from './tool-step-runner.js'
import type { PendingToolCall } from './tool-step-runner.js'

const MAX_TOOL_STEPS = 10
const REACTIVE_MAX_TOOL_STEPS = 2

interface StepToolResolver {
  getActiveToolDefs: () => LlmToolDef[]
  resolveTool: (name: string) => ToolSpec | undefined
  allowDeliverNotice: boolean
}

@Injectable()
export class AgentLoopService implements OnModuleInit {
  private readonly logger = new Logger('AgentLoopService')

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
  ) {}

  private getAllTools(): ToolSpec[] {
    return [...this.workbench.getTools('full'), ...createAtelierNativeTools(this.assets)]
  }

  onModuleInit(): void {
    this.followupQueue?.registerRunner((conversationId, mergedNotice) =>
      this.runReactiveTurn(conversationId, mergedNotice))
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

    const releaseLock = this.turnLock.tryAcquire(conversationId, {
      turnId,
      source: 'user',
      ...(abortController ? { abortController } : {}),
    })
    if (!releaseLock) {
      emit({
        type: 'turn_error',
        turnId,
        code: 'turn_in_progress',
        message: '当前会话已有进行中的对话回合，请等待完成或先停止后再发送。',
      })
      emit({ type: 'turn_end', conversationId, turnId })
      return
    }

    try {
      const [conv] = await this.db
        .select()
        .from(conversations)
        .where(eq(conversations.id, conversationId))
      if (!conv) {
        send({ type: 'turn_error', message: `找不到会话：${conversationId}`, code: 'conversation_not_found' })
        emitTerminal()
        return
      }

      const cfg = await this.settings.resolve()
      const provider: LlmProviderId = input.provider ?? conv.provider ?? cfg.defaultProvider
      const model: string = input.model?.trim() || conv.model || cfg.defaultModel
      const toolset: ToolsetMode = input.toolset ?? conv.toolset ?? cfg.defaultToolset

      const resolvedImages: ImageRefPart[] = []
      if (input.images !== undefined) {
        if (!Array.isArray(input.images)) {
          send({ type: 'turn_error', message: '参考图参数格式无效，请重新上传。', code: 'invalid_upload' })
          emitTerminal()
          return
        }
        for (const image of input.images) {
          const uploadId = image && typeof image === 'object' ? (image as { uploadId?: unknown }).uploadId : undefined
          const upload = typeof uploadId === 'string' ? this.workbench.resolveUpload(uploadId) : undefined
          if (!upload) {
            send({ type: 'turn_error', message: '参考图上传凭证无效或已过期，请重新上传。', code: 'invalid_upload' })
            emitTerminal()
            return
          }
          resolvedImages.push({ type: 'image', path: upload.path, name: upload.name, mime: upload.mime })
        }
      }

      const resolvedAssets: AssetRefPart[] = []
      if (input.assetIds && input.assetIds.length > 0) {
        if (!this.assets) {
          send({ type: 'turn_error', message: '当前服务未启用资产库模块，无法解析资产引用。', code: 'invalid_asset_reference' })
          emitTerminal()
          return
        }
        try {
          const items = await this.assets.resolveActiveByIds(input.assetIds)
          for (const item of items) {
            const summary = item.positivePrompt.replace(/\s+/g, ' ').trim()
            resolvedAssets.push({
              type: 'asset_ref', assetId: item.id, path: item.filePath, name: item.fileName,
              mime: item.mime, kind: item.kind, width: item.width, height: item.height,
              ...(item.workflowId ? { workflowId: item.workflowId } : {}),
              ...(item.seed ? { seed: item.seed } : {}),
              ...(summary ? { promptSummary: summary.slice(0, 80) } : {}),
            })
          }
        } catch (err) {
          send({ type: 'turn_error', message: err instanceof Error ? err.message : '引用的资产无效或不可访问', code: 'invalid_asset_reference' })
          emitTerminal()
          return
        }
      }

      const shouldAutoTitle = conv.title === '新画室对话' && input.text.trim() !== ''
      const nextTitle = shouldAutoTitle ? deriveTitle(input.text) : conv.title
      await this.db
        .update(conversations)
        .set({ provider, model, toolset, title: nextTitle, updatedAt: new Date() })
        .where(eq(conversations.id, conversationId))
      if (shouldAutoTitle) {
        send({ type: 'conversation_updated', conversationId, title: nextTitle })
      }

      const userParts: MessagePart[] = []
      if (input.text.trim() !== '') userParts.push({ type: 'text', text: input.text.trim() })
      for (const image of resolvedImages) userParts.push(image)
      for (const assetRef of resolvedAssets) userParts.push(assetRef)
      const [userRow] = await this.db
        .insert(messages)
        .values({ conversationId, role: 'user', parts: userParts })
        .returning()
      const userMessage = toMessageDto(userRow!)

      const placeholderAssistantId = crypto.randomUUID()
      send({
        type: 'turn_start',
        conversationId,
        source: 'user',
        userMessage,
        assistantMessageId: placeholderAssistantId,
      })

      const allTools = this.getAllTools()
      const toolSession = createTurnToolSession(allTools, toolset)
      const completedNaturally = await this.executeModelLoop({
        conversationId,
        contextEpoch: conv.contextEpoch,
        provider,
        model,
        systemPrompt: buildSystemPrompt(toolset),
        placeholderAssistantId,
        maxSteps: MAX_TOOL_STEPS,
        toolResolver: {
          getActiveToolDefs: () => toolSession.getActiveToolDefs(),
          resolveTool: name => toolSession.resolveToolForExecution(name),
          allowDeliverNotice: true,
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

    const releaseLock = this.turnLock.tryAcquire(conversationId, {
      turnId,
      source: 'reactive',
      abortController,
    })
    if (!releaseLock) {
      this.followupQueue?.enqueue(conversationId, noticeText)
      return
    }

    try {
      const [conv] = await this.db
        .select()
        .from(conversations)
        .where(eq(conversations.id, conversationId))
      if (!conv) return

      const cfg = await this.settings.resolve()
      const provider: LlmProviderId = conv.provider ?? cfg.defaultProvider
      const model: string = conv.model || cfg.defaultModel

      const [noticeRow] = await this.db
        .insert(messages)
        .values({
          conversationId,
          role: 'user',
          parts: [{ type: 'notice', text: noticeText }],
        })
        .returning()
      const noticeMessage = toMessageDto(noticeRow!)

      const placeholderAssistantId = crypto.randomUUID()
      send({
        type: 'turn_start',
        conversationId,
        source: 'reactive',
        userMessage: noticeMessage,
        assistantMessageId: placeholderAssistantId,
      })

      const readOnlyTools = this.getAllTools().filter(t => REACTIVE_ALLOWED_TOOLS.has(t.name))
      const readOnlyByName = new Map(readOnlyTools.map(t => [t.name, t]))
      const readOnlyDefs: LlmToolDef[] = readOnlyTools.map(t => ({
        name: t.name,
        description: t.description,
        parameters: t.parameters,
      }))

      await this.executeModelLoop({
        conversationId,
        contextEpoch: conv.contextEpoch,
        provider,
        model,
        systemPrompt: buildReactiveSystemPrompt(),
        placeholderAssistantId,
        maxSteps: REACTIVE_MAX_TOOL_STEPS,
        toolResolver: {
          getActiveToolDefs: () => readOnlyDefs,
          resolveTool: name => (REACTIVE_ALLOWED_TOOLS.has(name) ? readOnlyByName.get(name) : undefined),
          allowDeliverNotice: false,
        },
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

  private async executeModelLoop(opts: {
    conversationId: string
    contextEpoch: number
    provider: LlmProviderId
    model: string
    systemPrompt: string
    placeholderAssistantId: string
    maxSteps: number
    toolResolver: StepToolResolver
    emit: (event: AtelierSseEvent) => void
    signal: AbortSignal
  }): Promise<boolean> {
    const { conversationId, provider, model, systemPrompt, maxSteps, toolResolver, emit, signal } = opts

    const historyRows = await this.db
      .select()
      .from(messages)
      .where(eq(messages.conversationId, conversationId))
      .orderBy(asc(messages.seq))
    const history = sanitizeHistoryMedia(
      historyRows.map(toMessageDto),
      filePath => this.workbench.isAuthorizedPath(filePath),
    )

    for (let step = 0; step < maxSteps; step += 1) {
      if (signal.aborted) break

      const assistantId = step === 0 ? opts.placeholderAssistantId : crypto.randomUUID()
      let textAcc = ''
      const reasoningSegments: Array<{ text: string; thoughtSignature?: string }> = []
      const pendingCalls: PendingToolCall[] = []
      let usage: { promptTokens?: number; completionTokens?: number; totalTokens?: number } | undefined

      for await (const chunk of this.llm.streamTurn(provider, {
        model,
        systemPrompt,
        history,
        tools: toolResolver.getActiveToolDefs(),
        signal,
      })) {
        if (signal.aborted) break
        if (chunk.type === 'reasoning_delta') {
          const last = reasoningSegments[reasoningSegments.length - 1]
          if (last && last.thoughtSignature === undefined) {
            last.text += chunk.delta
          } else {
            reasoningSegments.push({ text: chunk.delta })
          }
          emit({ type: 'reasoning_delta', messageId: assistantId, delta: chunk.delta })
        } else if (chunk.type === 'reasoning_signature') {
          const last = reasoningSegments[reasoningSegments.length - 1]
          if (last && last.thoughtSignature === undefined) {
            last.thoughtSignature = chunk.thoughtSignature
          } else {
            reasoningSegments.push({ text: '', thoughtSignature: chunk.thoughtSignature })
          }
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
          usage = {
            promptTokens: chunk.promptTokens,
            completionTokens: chunk.completionTokens,
            totalTokens: chunk.totalTokens,
          }
        }
      }

      const assistantParts: MessagePart[] = []
      for (const seg of reasoningSegments) {
        if (seg.text !== '' || seg.thoughtSignature) {
          assistantParts.push({
            type: 'reasoning',
            text: seg.text,
            ...(seg.thoughtSignature ? { thoughtSignature: seg.thoughtSignature } : {}),
          })
        }
      }
      if (textAcc !== '') assistantParts.push({ type: 'text', text: textAcc })
      for (const call of pendingCalls) {
        assistantParts.push({
          type: 'tool_call',
          callId: call.callId,
          name: call.name,
          args: call.args,
          ...(call.thoughtSignature ? { thoughtSignature: call.thoughtSignature } : {}),
        })
      }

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
        signal,
      })

      if (toolResultParts.length > 0) {
        const [tRow] = await this.db
          .insert(messages)
          .values({
            conversationId,
            role: 'tool',
            parts: toolResultParts,
          })
          .returning()
        const tDto = toMessageDto(tRow!)
        history.push(tDto)
        emit({ type: 'message_committed', message: tDto })
      }

      if (signal.aborted) break
    }

    return false
  }
}
