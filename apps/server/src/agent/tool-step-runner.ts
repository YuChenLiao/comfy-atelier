import crypto from 'node:crypto'
import path from 'node:path'
import { eq, or } from 'drizzle-orm'
import type { ToolSpec } from 'agent-comfyui-workbench-core'
import type { AgentPermissionSettings, ApprovalMode, AtelierSseEvent, MessagePart } from '@atelier/shared'
import type { AtelierDb } from '../database/database.module.js'
import { assets } from '../database/schema.js'
import type { SamplingTurnKind } from '../llm/llm-sampling.js'
import { upsertAndRegisterRun } from '../workbench/run-persistence.js'
import { extractSubmittedRuns, isRunSubmissionCall } from '../workbench/run-state.js'
import type { RunSyncService } from '../workbench/run-sync.service.js'
import type { WorkbenchService } from '../workbench/workbench.service.js'
import { evaluateToolApproval } from './approval-policy.js'
import type { FollowupQueueService } from './followup-queue.service.js'
import type { InteractionGateService } from './interaction-gate.service.js'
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
  interactionGate?: InteractionGateService
  approvalMode?: ApprovalMode
  permissions?: AgentPermissionSettings
  turnCloudRunCounter?: { count: number }
  turnKind?: SamplingTurnKind
  conversationId: string
  assistantId: string
  contextEpoch: number
  pendingCalls: PendingToolCall[]
  resolveTool: (name: string) => ToolSpec | undefined
  allowDeliverNotice: boolean
  emit: (event: AtelierSseEvent) => void
  onWorkflowMutated?: () => void
  onRunRegistered?: (promptId: string) => void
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
    interactionGate,
    approvalMode = 'auto',
    permissions,
    turnCloudRunCounter,
    turnKind = 'user',
    conversationId,
    assistantId,
    contextEpoch,
    pendingCalls,
    resolveTool,
    allowDeliverNotice,
    emit,
    onWorkflowMutated,
    onRunRegistered,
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
    let effectiveArgs = call.args
    let approvedToExecute = false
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
      approvedToExecute = true
      const computeMode = workbench.runtime?.driver?.mode ?? 'local'
      if (interactionGate || permissions) {
        const activeCloudName = typeof workbench.getActiveCloudName === 'function'
          ? workbench.getActiveCloudName()
          : undefined
        const evaluation = evaluateToolApproval({
          mode: interactionGate ? approvalMode : 'auto',
          toolName: call.name,
          args: call.args,
          computeMode,
          activeCloudName,
          turnKind,
          permissions,
          sessionAllowedScopes: interactionGate?.getSessionAllowedScopesSet(conversationId),
          turnCloudRuns: turnCloudRunCounter?.count ?? 0,
        })
        if (evaluation.decision === 'deny') {
          approvedToExecute = false
          isError = true
          result = {
            ok: false,
            code: 'permission_denied',
            message: evaluation.reason,
          }
        } else if (evaluation.decision === 'ask' && interactionGate) {
          const gateOutcome = await interactionGate.requestInteraction({
            interaction: {
              id: crypto.randomUUID(),
              kind: 'tool_approval',
              conversationId,
              callId: call.callId,
              toolName: call.name,
              riskLevel: evaluation.riskLevel,
              reason: evaluation.reason,
              summary: evaluation.summary,
              args: call.args,
              ...(evaluation.scopeKey ? { scopeKey: evaluation.scopeKey } : {}),
              ...(evaluation.scopeLabel ? { scopeLabel: evaluation.scopeLabel } : {}),
              ...(evaluation.budgetGuardrail ? { budgetGuardrail: true } : {}),
              createdAt: new Date().toISOString(),
            },
            signal,
            emit,
          })
          if (gateOutcome.status === 'aborted') {
            emit({
              type: 'tool_call_end',
              messageId: assistantId,
              callId: call.callId,
              name: call.name,
              result: { ok: false, code: 'cancelled', message: '用户已取消当前回合，未执行该工具调用' },
              isError: true,
            })
            break
          }
          if (gateOutcome.status === 'timeout') {
            approvedToExecute = false
            isError = true
            result = {
              ok: false,
              code: 'approval_timeout',
              message: '等待用户审批超时，已取消执行该工具。',
            }
          } else if (
            gateOutcome.payload.kind !== 'tool_approval'
            || gateOutcome.payload.decision === 'reject'
          ) {
            approvedToExecute = false
            isError = true
            const rejectReason = gateOutcome.payload.kind === 'tool_approval' ? gateOutcome.payload.reason : undefined
            result = {
              ok: false,
              code: 'user_rejected',
              message: rejectReason
                ? `用户拒绝执行工具 ${call.name}，原因：${rejectReason}`
                : `用户拒绝执行工具 ${call.name}，请根据用户意愿调整方案或询问下一步指示。`,
            }
          } else {
            let reEval: ReturnType<typeof evaluateToolApproval> | null = null
            if (gateOutcome.payload.editedArgs) {
              effectiveArgs = gateOutcome.payload.editedArgs
              reEval = evaluateToolApproval({
                mode: approvalMode,
                toolName: call.name,
                args: effectiveArgs,
                computeMode,
                activeCloudName,
                turnKind,
                permissions,
                sessionAllowedScopes: interactionGate.getSessionAllowedScopesSet(conversationId),
                turnCloudRuns: turnCloudRunCounter?.count ?? 0,
              })
              if (reEval.decision === 'deny') {
                approvedToExecute = false
                isError = true
                result = {
                  ok: false,
                  code: 'permission_denied',
                  message: reEval.reason,
                }
              }
            }
            const reEvalTripsGuardrail = reEval?.decision === 'ask' && Boolean(reEval.budgetGuardrail)
            const reEvalChangedScope = reEval?.decision === 'ask' && Boolean(reEval.scopeKey) && reEval.scopeKey !== evaluation.scopeKey
            if (
              approvedToExecute
              && gateOutcome.payload.rememberForSession
              && evaluation.scopeKey
              && !evaluation.budgetGuardrail
              && !reEvalTripsGuardrail
              && !reEvalChangedScope
            ) {
              interactionGate.grantSessionScope(conversationId, evaluation.scopeKey)
            }
          }
        }
      }

      if (approvedToExecute) {
        runSync?.registerCallConversation(call.callId, conversationId)
        try {
          result = await spec.execute(effectiveArgs, {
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
    }

    const submittedRuns = extractSubmittedRuns(call.name, effectiveArgs, result)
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
      let rerunParentPromptId = call.name === 'comfyui_rerun' && typeof effectiveArgs.promptId === 'string' && effectiveArgs.promptId.trim()
        ? effectiveArgs.promptId.trim()
        : null
      let rerunParentAssetId: string | null = null
      if (call.name === 'comfyui_rerun' && !rerunParentPromptId && typeof effectiveArgs.from === 'string' && effectiveArgs.from.trim()) {
        const rawFrom = effectiveArgs.from.trim()
        const resolvedFrom = path.resolve(rawFrom)
        try {
          const [matchedAsset] = await db
            .select({ id: assets.id, promptId: assets.promptId })
            .from(assets)
            .where(or(eq(assets.filePath, rawFrom), eq(assets.filePath, resolvedFrom)))
          if (matchedAsset) {
            rerunParentAssetId = matchedAsset.id
            rerunParentPromptId = matchedAsset.promptId ?? null
          }
        } catch {
          // ignore if test mock db has no select
        }
      }
      for (const item of submittedRuns) {
        await upsertAndRegisterRun(
          {
            db,
            workbench,
            emit,
            onRunRegistered: runSync ? (pid, cid) => runSync.onRunRegistered(pid, cid) : undefined,
          },
          {
            promptId: item.promptId,
            conversationId,
            messageId: assistantId,
            toolCallId: call.callId,
            workflowId: item.workflowId,
            workflowHash: item.workflowHash,
            vars: item.vars,
            artifacts: item.artifacts,
            ...(rerunParentPromptId ? { parentPromptId: rerunParentPromptId } : {}),
            ...(rerunParentAssetId ? { parentAssetId: rerunParentAssetId } : {}),
          },
        )
        onRunRegistered?.(item.promptId)
      }
    }

    if (turnCloudRunCounter && (call.name === 'comfyui_run' || call.name === 'comfyui_rerun' || call.name === 'comfyui_run_batch')) {
      const mode = workbench.runtime?.driver?.mode ?? 'local'
      if (mode === 'cloud' || mode === 'remote') {
        if (submittedRuns.length > 0) {
          turnCloudRunCounter.count += submittedRuns.length
        } else if (!isError && approvedToExecute && isRunSubmissionCall(call.name, effectiveArgs)) {
          turnCloudRunCounter.count += 1
        }
      }
    }

    if (!isError) {
      const action = typeof effectiveArgs.action === 'string' ? effectiveArgs.action.trim().toLowerCase() : ''
      if (
        call.name === 'comfyui_workflow_edit'
        || (call.name === 'comfyui_workflow' && WORKFLOW_MUTATING_ACTIONS.has(action))
        || (call.name === 'comfyui_doctor' && action === 'bootstrap')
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
