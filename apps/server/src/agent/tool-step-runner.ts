import { eq } from 'drizzle-orm'
import type { ToolSpec } from 'agent-comfyui-workbench-core'
import type { AtelierSseEvent, GenerationRunDto, MessagePart, RunState } from '@atelier/shared'
import type { AtelierDb } from '../database/database.module.js'
import { generationRuns } from '../database/schema.js'
import { extractSubmittedRuns } from '../workbench/run-state.js'
import type { RunSyncService } from '../workbench/run-sync.service.js'
import type { WorkbenchService } from '../workbench/workbench.service.js'
import type { FollowupQueueService } from './followup-queue.service.js'
import { buildCancelledToolResults } from './tool-batch.js'

export interface PendingToolCall {
  callId: string
  name: string
  args: Record<string, unknown>
  thoughtSignature?: string
  parseError?: string
  rawArguments?: string
}

export interface StepToolExecutionDeps {
  db: AtelierDb
  workbench: WorkbenchService
  runSync?: RunSyncService
  followupQueue?: FollowupQueueService
  conversationId: string
  assistantId: string
  contextEpoch: number
  pendingCalls: PendingToolCall[]
  resolveTool: (name: string) => ToolSpec | undefined
  allowDeliverNotice: boolean
  emit: (event: AtelierSseEvent) => void
  onWorkflowMutated?: () => void
  signal: AbortSignal
}

const WORKFLOW_MUTATING_ACTIONS = new Set([
  'describe',
  'preset',
  'skill',
  'enable',
  'disable',
  'delete',
  'remove',
  'import',
])

export async function executeToolBatchStep(deps: StepToolExecutionDeps): Promise<MessagePart[]> {
  const {
    db,
    workbench,
    runSync,
    followupQueue,
    conversationId,
    assistantId,
    contextEpoch,
    pendingCalls,
    resolveTool,
    allowDeliverNotice,
    emit,
    onWorkflowMutated,
    signal,
  } = deps

  const toolResultParts: MessagePart[] = []
  const handledCallIds = new Set<string>()

  for (const call of pendingCalls) {
    if (signal.aborted) break
    emit({ type: 'tool_call_start', messageId: assistantId, callId: call.callId, name: call.name, args: call.args })

    const spec = resolveTool(call.name)
    let result: unknown
    let isError = false
    if (call.parseError) {
      isError = true
      result = {
        ok: false,
        code: 'invalid_tool_arguments',
        message: `工具参数 JSON 解析失败：${call.parseError}。请修正为合法 JSON 对象后重试。`,
        ...(call.rawArguments ? { rawArguments: call.rawArguments.slice(0, 500) } : {}),
      }
    } else if (!spec) {
      isError = true
      result = {
        ok: false,
        code: 'tool_not_allowed',
        message: `当前回合不允许调用工具：${call.name}`,
      }
    } else {
      runSync?.registerCallConversation(call.callId, conversationId)
      try {
        result = await spec.execute(call.args, {
          callId: call.callId,
          sessionId: conversationId,
          contextEpoch,
          outputDir: workbench.outputDir,
          signal,
          ...(allowDeliverNotice
            ? { deliverNotice: text => followupQueue?.enqueue(conversationId, text) }
            : {}),
          onProgress: progress => {
            emit({ type: 'tool_progress', messageId: assistantId, callId: call.callId, name: call.name, progress })
          },
        })
        if (result && typeof result === 'object' && (result as { ok?: unknown }).ok === false) {
          isError = true
        }
      } catch (err) {
        isError = true
        result = { ok: false, message: err instanceof Error ? err.message : String(err) }
      } finally {
        runSync?.unregisterCallConversation(call.callId)
      }
    }

    const submittedRuns = extractSubmittedRuns(call.name, call.args, result)
    const promptIds = submittedRuns.map(item => item.promptId)
    emit({
      type: 'tool_call_end',
      messageId: assistantId,
      callId: call.callId,
      name: call.name,
      result,
      isError,
      ...(promptIds.length > 0 ? { promptIds } : {}),
    })

    if (submittedRuns.length > 0) {
      for (const item of submittedRuns) {
        const pid = item.promptId
        const memState = workbench.runtime?.driver?.runs?.get(pid)?.state as RunState | undefined
        const initialState: RunState = memState ?? (item.artifacts.length > 0 ? 'done' : 'queued')
        const inserted = await db
          .insert(generationRuns)
          .values({
            promptId: pid,
            conversationId,
            messageId: assistantId,
            toolCallId: call.callId,
            workflowId: item.workflowId,
            workflowHash: item.workflowHash,
            state: initialState,
            vars: item.vars,
            artifacts: item.artifacts,
            finishedAt: initialState === 'done' ? new Date() : null,
          })
          .onConflictDoNothing({ target: generationRuns.promptId })
          .returning()

        let runRow = inserted[0]
        if (!runRow) {
          const existing = await db
            .select()
            .from(generationRuns)
            .where(eq(generationRuns.promptId, pid))
          runRow = existing[0]
        }

        if (runRow) {
          const runDto: GenerationRunDto = {
            promptId: runRow.promptId,
            conversationId: runRow.conversationId,
            messageId: runRow.messageId,
            toolCallId: runRow.toolCallId,
            workflowId: runRow.workflowId,
            workflowHash: runRow.workflowHash,
            state: runRow.state,
            vars: runRow.vars,
            artifacts: runRow.artifacts,
            starred: runRow.starred,
            error: runRow.error ?? null,
            submittedAt: runRow.submittedAt.toISOString(),
            finishedAt: runRow.finishedAt ? runRow.finishedAt.toISOString() : null,
          }
          emit({ type: 'run_registered', run: runDto })
          await runSync?.onRunRegistered(pid, conversationId)
        }
      }
    }

    if (!isError) {
      const action = typeof call.args.action === 'string' ? call.args.action : ''
      if (
        call.name === 'comfyui_workflow_edit'
        || (call.name === 'comfyui_workflow' && WORKFLOW_MUTATING_ACTIONS.has(action))
      ) {
        onWorkflowMutated?.()
      }
    }

    handledCallIds.add(call.callId)
    toolResultParts.push({
      type: 'tool_result',
      callId: call.callId,
      name: call.name,
      result,
      isError,
      ...(promptIds.length > 0 ? { promptIds } : {}),
    })
  }

  if (handledCallIds.size < pendingCalls.length) {
    toolResultParts.push(...buildCancelledToolResults(pendingCalls, handledCallIds))
  }

  return toolResultParts
}
