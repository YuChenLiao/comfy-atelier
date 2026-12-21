import crypto from 'node:crypto'
import path from 'node:path'
import { eq } from 'drizzle-orm'
import type { ToolSpec } from 'agent-comfyui-workbench-core'
import type { AtelierSseEvent, LlmProviderId, MessagePart } from '@atelier/shared'
import type { AtelierDb } from '../database/database.module.js'
import { conversations, messages } from '../database/schema.js'
import type { ConversationModeSnapshot } from '../database/schema.js'
import type { ConversationEventBus } from '../events/conversation-event-bus.service.js'
import type { LlmToolDef } from '../llm/llm.types.js'
import type { PipelineAgentRefineRequest } from '../pipelines/pipelines.service.js'
import type { PromptsService } from '../prompts/prompts.service.js'
import type { SettingsService } from '../settings/settings.service.js'
import { stampTurnId, toMessageDto } from './agent-prompts.js'
import type { SequencedMessage } from './context-compactor.js'
import { PROPOSE_MEMORY_TOOL_NAME } from './memory-tools.js'
import { CANCEL_PIPELINE_TOOL_NAME, START_PIPELINE_TOOL_NAME } from './pipeline-tools.js'
import { createSessionToolLoader, detectRequiredGroupsFromHistory, parseStoredToolGroups } from './tool-loader.js'
import type { SessionToolGroup } from './tool-loader.js'
import { persistConversationStatePatch, prepareTurnPromptContext } from './turn-context.js'

const BLOCKED_REFINE_TOOLS = new Set<string>([
  START_PIPELINE_TOOL_NAME,
  CANCEL_PIPELINE_TOOL_NAME,
  PROPOSE_MEMORY_TOOL_NAME,
  'comfyui_run_batch',
])

export interface PipelineRefineTurnDeps {
  db: AtelierDb
  settings: SettingsService
  prompts?: PromptsService
  eventBus?: ConversationEventBus
  getAllTools: (
    allowMaterialize: boolean,
    preferredVisionTarget?: { provider: LlmProviderId; model: string },
    activeModeSnapshot?: ConversationModeSnapshot | null,
  ) => ToolSpec[]
  loadRawHistory: (conversationId: string) => Promise<SequencedMessage[]>
  executeModelLoop: (opts: {
    conversationId: string
    contextEpoch: number
    provider: LlmProviderId
    model: string
    systemPrompt: string
    rawHistory: SequencedMessage[]
    compactBeforeSeq: number
    placeholderAssistantId: string
    maxSteps: number
    toolResolver: {
      getActiveToolDefs: () => LlmToolDef[]
      resolveTool: (name: string) => ToolSpec | undefined
      allowDeliverNotice: boolean
      onStepComplete?: () => Promise<void>
      onRunRegistered?: (promptId: string) => void
    }
    emit: (event: AtelierSseEvent) => void
    signal: AbortSignal
  }) => Promise<boolean>
}

export async function runPipelineRefineTurn(
  deps: PipelineRefineTurnDeps,
  req: PipelineAgentRefineRequest,
): Promise<void> {
  const { turnId, signal } = req
  const send = (event: AtelierSseEvent): void => {
    deps.eventBus?.publish(req.conversationId, stampTurnId(event, turnId))
  }

  let submittedPromptId: string | undefined
  let errorMsg: string | undefined

  try {
    if (signal.aborted) return
    const [conv] = await deps.db
      .select()
      .from(conversations)
      .where(eq(conversations.id, req.conversationId))
    if (!conv) {
      errorMsg = `找不到会话：${req.conversationId}`
      return
    }

    const cfg = await deps.settings.resolve()
    const provider: LlmProviderId = conv.provider ?? cfg.defaultProvider
    const model: string = conv.model || cfg.defaultModel
    const promptCtx = await prepareTurnPromptContext({
      prompts: deps.prompts,
      modeId: conv.modeId,
      existingSnapshot: conv.modeSnapshot,
      freezeSnapshot: true,
    })

    if (conv.modeSnapshot === null && promptCtx.frozenModeSnapshot) {
      await deps.db
        .update(conversations)
        .set({ modeSnapshot: promptCtx.frozenModeSnapshot, updatedAt: new Date() })
        .where(eq(conversations.id, req.conversationId))
    }

    const parts: MessagePart[] = []
    if (req.pickedAsset) {
      parts.push({
        type: 'asset_ref',
        assetId: req.pickedAsset.id,
        path: req.pickedAsset.filePath,
        name: req.pickedAsset.fileName,
        mime: req.pickedAsset.mime,
        kind: req.pickedAsset.kind,
        ...(req.pickedAsset.workflowId ? { workflowId: req.pickedAsset.workflowId } : {}),
        width: req.pickedAsset.width,
        height: req.pickedAsset.height,
        ...(req.pickedAsset.seed ? { seed: req.pickedAsset.seed } : {}),
        ...(req.pickedAsset.positivePrompt
          ? { promptSummary: req.pickedAsset.positivePrompt.slice(0, 120) }
          : {}),
      })
    } else {
      parts.push({
        type: 'image',
        path: req.pickedPath,
        name: path.basename(req.pickedPath),
      })
    }

    const textLines = [
      `[流水线精修接力 · pipelineId=${req.pipelineId}]`,
      `用户已在「${req.pipeline.title}」的草图阶段选中了上方参考图，现进入「交由 Agent 决策精修」阶段。`,
      req.instruction ? `用户精修要求：${req.instruction}` : '请结合画面与可用工作流，自主选择合适的高清修复 / 超分 / 精修工作流，调整参数后提交 1 次 `comfyui_run` 执行精修。',
      '注意：请勿调用 `atelier_start_pipeline` 开启新流水线，提交精修任务后简短说明所用工作流与参数即可结束本回合。',
    ]
    parts.push({ type: 'text', text: textLines.join('\n') })

    const [userRow] = await deps.db
      .insert(messages)
      .values({ conversationId: req.conversationId, role: 'user', parts })
      .returning()

    const placeholderAssistantId = crypto.randomUUID()
    send({
      type: 'turn_start',
      conversationId: req.conversationId,
      source: 'pipeline',
      userMessage: toMessageDto(userRow!),
      assistantMessageId: placeholderAssistantId,
    })

    const rawHistory = await deps.loadRawHistory(req.conversationId)
    const toolSession = createSessionToolLoader(
      deps.getAllTools(true, { provider, model }, promptCtx.frozenModeSnapshot),
      parseStoredToolGroups(conv.enabledToolGroups),
    )
    toolSession.enableGroups([
      ...detectRequiredGroupsFromHistory(rawHistory),
      ...promptCtx.extraGroups,
      ...(req.pickedAsset ? (['asset_inspect'] as SessionToolGroup[]) : []),
    ])
    const dirtyBefore = toolSession.drainDirtyGroups()
    if (dirtyBefore) {
      await persistConversationStatePatch(deps.db, req.conversationId, { enabledToolGroups: dirtyBefore })
    }

    await deps.executeModelLoop({
      conversationId: req.conversationId,
      contextEpoch: conv.contextEpoch,
      provider,
      model,
      systemPrompt: promptCtx.systemPrompt,
      rawHistory,
      compactBeforeSeq: Number(conv.compactBeforeSeq ?? 0),
      placeholderAssistantId,
      maxSteps: 6,
      toolResolver: {
        getActiveToolDefs: () => toolSession.getActiveToolDefs().filter(t => !BLOCKED_REFINE_TOOLS.has(t.name)),
        resolveTool: name => (BLOCKED_REFINE_TOOLS.has(name) ? undefined : toolSession.resolveToolForExecution(name)),
        allowDeliverNotice: false,
        onStepComplete: async () => {
          const dirty = toolSession.drainDirtyGroups()
          if (dirty) await persistConversationStatePatch(deps.db, req.conversationId, { enabledToolGroups: dirty })
        },
        onRunRegistered: pid => {
          submittedPromptId = pid
          void req.onRefineRunSubmitted(pid)
        },
      },
      emit: send,
      signal,
    })

    send({ type: 'turn_end', conversationId: req.conversationId, ...(signal.aborted ? { aborted: true } : {}) })
  } catch (err) {
    if (signal.aborted) {
      send({ type: 'turn_end', conversationId: req.conversationId, aborted: true })
    } else {
      errorMsg = err instanceof Error ? err.message : String(err)
      send({ type: 'turn_error', message: errorMsg })
      send({ type: 'turn_end', conversationId: req.conversationId })
    }
  } finally {
    try {
      await req.onFinished({
        ...(submittedPromptId ? { submittedPromptId } : {}),
        ...(signal.aborted ? { aborted: true } : {}),
        ...(errorMsg ? { error: errorMsg } : {}),
      })
    } finally {
      req.releaseLock()
    }
  }
}
