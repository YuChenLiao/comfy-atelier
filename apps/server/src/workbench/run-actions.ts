import { BadRequestException, Logger } from '@nestjs/common'
import { eq, inArray } from 'drizzle-orm'
import { markInterrupted, stopWatcher } from 'agent-comfyui-workbench-core'
import type { GenerationRunDto, RunArtifact, RunState, RunStatusDto } from '@atelier/shared'
import type { AtelierDb } from '../database/database.module.js'
import { generationRuns } from '../database/schema.js'
import type { ConversationEventBus } from '../events/conversation-event-bus.service.js'
import { canApplyRunState, TERMINAL_RUN_STATES } from './run-state.js'
import type { WorkbenchService } from './workbench.service.js'

export const CANCELLED_BY_USER_ERROR = {
  code: 'execution_interrupted',
  message: '任务已被用户手动取消',
} as const

export interface MemRunLike {
  state: string
  callId?: string
  queuePosition?: number
  progress?: { value: number; max: number; node?: string }
  artifacts?: ReadonlyArray<{ path: string; bytes?: number; width?: number; height?: number }>
  error?: { code?: string; message?: string; kind?: string }
  finishedAt?: number
  stale?: boolean
}

export function normalizeArtifacts(raw: unknown): RunArtifact[] {
  if (!Array.isArray(raw)) return []
  const out: RunArtifact[] = []
  for (const item of raw) {
    if (typeof item === 'string' && item.trim() !== '') {
      out.push({ path: item.trim() })
    } else if (item && typeof item === 'object' && typeof (item as { path?: unknown }).path === 'string') {
      const rec = item as { path: string; bytes?: unknown; width?: unknown; height?: unknown }
      out.push({
        path: rec.path,
        ...(typeof rec.bytes === 'number' ? { bytes: rec.bytes } : {}),
        ...(typeof rec.width === 'number' ? { width: rec.width } : {}),
        ...(typeof rec.height === 'number' ? { height: rec.height } : {}),
      })
    }
  }
  return out
}

export interface RunActionDeps {
  db: AtelierDb
  workbench: WorkbenchService
  eventBus?: ConversationEventBus
  logger: Logger
  syncOnce: () => Promise<void>
  applyMemToRow: (row: typeof generationRuns.$inferSelect, mem: MemRunLike) => Promise<boolean>
  registerCallConversation: (callId: string, conversationId: string) => void
  unregisterCallConversation: (callId: string) => void
  onRunRegistered: (promptId: string, conversationId: string) => Promise<void>
}

export async function executeRecheckRun(
  deps: RunActionDeps,
  promptId: string,
): Promise<RunStatusDto | null> {
  const [row] = await deps.db
    .select()
    .from(generationRuns)
    .where(eq(generationRuns.promptId, promptId))
  const memBefore = deps.workbench.runtime.driver.runs.get(promptId) as MemRunLike | undefined

  if (!row && !memBefore) return null

  if (row && TERMINAL_RUN_STATES.has(row.state)) {
    return deps.workbench.getRunStatus(promptId)
  }

  const runTool = deps.workbench.getTools().find(t => t.name === 'comfyui_run')
  let toolResult: unknown
  if (runTool) {
    try {
      toolResult = await runTool.execute(
        { promptId, wait: false },
        {
          callId: `recheck-${promptId}`,
          outputDir: deps.workbench.outputDir,
        },
      )
    } catch (err) {
      toolResult = {
        ok: false,
        code: 'recheck_failed',
        message: err instanceof Error ? err.message : String(err),
      }
    }
  }

  await deps.syncOnce()

  if (row && toolResult && typeof toolResult === 'object') {
    const [latestRow] = await deps.db
      .select()
      .from(generationRuns)
      .where(eq(generationRuns.promptId, promptId))
    const memAfter = deps.workbench.runtime.driver.runs.get(promptId) as MemRunLike | undefined
    if (latestRow && !memAfter) {
      const bag = toolResult as Record<string, unknown>
      const artifacts = normalizeArtifacts(bag.artifacts)
      let derivedState: RunState | undefined
      let derivedError: { code?: string; message?: string; kind?: string } | null | undefined
      let derivedFinishedAt: number | undefined

      if (artifacts.length > 0 || bag.state === 'done') {
        derivedState = 'done'
        derivedError = null
        derivedFinishedAt = Date.now()
      } else if (bag.pending === true || bag.detached === true) {
        derivedState = 'running'
        derivedError = null
      } else if (bag.ok === false) {
        const code = typeof bag.code === 'string' ? bag.code : 'recheck_failed'
        const message = typeof bag.message === 'string' ? bag.message : '重新核对失败'
        if (code === 'cancelled' || code === 'interrupted') {
          derivedState = 'cancelled'
          derivedFinishedAt = Date.now()
        } else if (code === 'execution_error' || code === 'failed') {
          derivedState = 'failed'
          derivedFinishedAt = Date.now()
        } else {
          derivedState = 'unknown'
        }
        derivedError = { code, message }
      }

      if (derivedState) {
        await deps.applyMemToRow(latestRow, {
          state: derivedState,
          ...(artifacts.length > 0 ? { artifacts } : {}),
          ...(derivedError !== undefined ? { error: derivedError ?? undefined } : {}),
          ...(derivedFinishedAt !== undefined ? { finishedAt: derivedFinishedAt } : {}),
        })
      }
    }
  }

  const status = await deps.workbench.getRunStatus(promptId)
  if (status && row) {
    deps.eventBus?.publish(row.conversationId, {
      type: 'run_updated',
      conversationId: row.conversationId,
      run: status,
    })
  }
  return status
}

export async function executeCancelRun(
  deps: RunActionDeps,
  promptId: string,
): Promise<RunStatusDto | null> {
  const [row] = await deps.db
    .select()
    .from(generationRuns)
    .where(eq(generationRuns.promptId, promptId))
  const memBefore = deps.workbench.runtime.driver.runs.get(promptId) as MemRunLike | undefined

  if (!row && !memBefore) return null

  const currentState = (row?.state ?? memBefore?.state ?? 'unknown') as RunState
  if (TERMINAL_RUN_STATES.has(currentState)) {
    return deps.workbench.getRunStatus(promptId)
  }

  const now = Date.now()
  markInterrupted(promptId)
  stopWatcher(promptId, { cancelled: true })

  const runsOps = deps.workbench.runtime.driver.runs
  try {
    if (typeof runsOps.cancel === 'function') {
      await runsOps.cancel(promptId)
    } else if (typeof runsOps.interrupt === 'function') {
      await runsOps.interrupt()
    }
  } catch (err) {
    deps.logger.warn(`cancelRun(${promptId}) upstream interrupt failed: ${err instanceof Error ? err.message : String(err)}`)
  }

  if (typeof runsOps.recordUpdate === 'function') {
    runsOps.recordUpdate(promptId, {
      state: 'cancelled',
      finishedAt: now,
      queuePosition: undefined,
      progress: undefined,
      error: { ...CANCELLED_BY_USER_ERROR },
    })
  }

  if (row && canApplyRunState(row.state, 'cancelled')) {
    await deps.db
      .update(generationRuns)
      .set({
        state: 'cancelled',
        finishedAt: new Date(now),
        error: { ...CANCELLED_BY_USER_ERROR },
      })
      .where(eq(generationRuns.promptId, promptId))
  }

  const status = await deps.workbench.getRunStatus(promptId)
  if (status && row) {
    deps.eventBus?.publish(row.conversationId, {
      type: 'run_updated',
      conversationId: row.conversationId,
      run: status,
      previewDropped: true,
    })
  }
  return status
}

export async function executeInterruptRunningRuns(
  deps: RunActionDeps,
): Promise<{ ok: boolean; cancelledCount: number; message?: string }> {
  const runsOps = deps.workbench.runtime.driver.runs
  const allActiveStates: RunState[] = ['running', 'queued']
  const candidateIds = new Set<string>()
  const isPerTask = (pid: string): boolean => (
    typeof deps.workbench.isPerTaskPrompt === 'function'
      ? deps.workbench.isPerTaskPrompt(pid)
      : !deps.workbench.runtime.driver.capabilities.objectInfo
  )
  const memList = (runsOps.list({ limit: 50 }) ?? []) as Array<{ promptId?: unknown; state?: unknown }>
  for (const item of memList) {
    const pid = typeof item.promptId === 'string' ? item.promptId : ''
    if (!pid) continue
    const st = String(item.state)
    if (st === 'running' || (st === 'queued' && isPerTask(pid))) {
      candidateIds.add(pid)
    }
  }
  const dbRows = await deps.db
    .select()
    .from(generationRuns)
    .where(inArray(generationRuns.state, allActiveStates))
  const rowByPromptId = new Map(dbRows.map(r => [r.promptId, r]))
  for (const row of dbRows) {
    if (row.state === 'running' || isPerTask(row.promptId)) {
      candidateIds.add(row.promptId)
    }
  }

  let sent = false
  let errorMessage: string | undefined
  try {
    sent = await runsOps.interrupt()
  } catch (err) {
    errorMessage = err instanceof Error ? err.message : String(err)
    deps.logger.warn(`interruptRunningRuns upstream interrupt failed: ${errorMessage}`)
  }

  if (!sent) {
    return {
      ok: false,
      cancelledCount: 0,
      message: errorMessage ?? '中断请求未发出：ComfyUI 未连接或拒绝',
    }
  }

  for (const row of dbRows) {
    const memAfter = runsOps.get?.(row.promptId) as MemRunLike | undefined
    if (memAfter?.state === 'cancelled') {
      candidateIds.add(row.promptId)
    }
  }

  const now = Date.now()
  let cancelledCount = 0
  for (const promptId of candidateIds) {
    markInterrupted(promptId)
    stopWatcher(promptId, { cancelled: true })
    if (typeof runsOps.recordUpdate === 'function') {
      runsOps.recordUpdate(promptId, {
        state: 'cancelled',
        finishedAt: now,
        queuePosition: undefined,
        progress: undefined,
        error: { ...CANCELLED_BY_USER_ERROR },
      })
    }
    const row = rowByPromptId.get(promptId)
    if (row && canApplyRunState(row.state, 'cancelled')) {
      await deps.db
        .update(generationRuns)
        .set({
          state: 'cancelled',
          finishedAt: new Date(now),
          error: { ...CANCELLED_BY_USER_ERROR },
        })
        .where(eq(generationRuns.promptId, promptId))
      cancelledCount += 1
      const status = await deps.workbench.getRunStatus(promptId)
      if (status) {
        deps.eventBus?.publish(row.conversationId, {
          type: 'run_updated',
          conversationId: row.conversationId,
          run: status,
          previewDropped: true,
        })
      }
    } else if (!row) {
      cancelledCount += 1
    }
  }

  return { ok: true, cancelledCount }
}

export async function executeRerunFromRun(
  deps: RunActionDeps,
  promptId: string,
  opts?: { artifactPath?: string },
): Promise<GenerationRunDto | null> {
  const [sourceRow] = await deps.db
    .select()
    .from(generationRuns)
    .where(eq(generationRuns.promptId, promptId))
  if (!sourceRow) return null

  let fromPath = sourceRow.artifacts[0]?.path
  if (typeof opts?.artifactPath === 'string' && opts.artifactPath.trim() !== '') {
    const requested = opts.artifactPath.trim()
    const belongsToRun = sourceRow.artifacts.some(a => a.path === requested)
    if (!belongsToRun && !deps.workbench.isAuthorizedPath(requested)) {
      throw new BadRequestException('指定的重跑产物路径未通过授权校验')
    }
    fromPath = requested
  }

  const allTools = deps.workbench.getTools()
  const rerunTool = allTools.find(t => t.name === 'comfyui_rerun')
  const runTool = allTools.find(t => t.name === 'comfyui_run')
  const callId = `rerun-${promptId}-${Date.now()}`
  deps.registerCallConversation(callId, sourceRow.conversationId)

  let toolResult: unknown
  try {
    // 0-token deterministic rerun intentionally omits deliverNotice so it never wakes LLM.
    if (fromPath && rerunTool) {
      toolResult = await rerunTool.execute(
        { from: fromPath, seed: 'random', wait: false },
        {
          callId,
          sessionId: sourceRow.conversationId,
          outputDir: deps.workbench.outputDir,
        },
      )
    }

    const isRerunOk = Boolean(
      toolResult
      && typeof toolResult === 'object'
      && (toolResult as { ok?: unknown }).ok !== false
      && typeof (toolResult as { promptId?: unknown }).promptId === 'string',
    )

    if (!isRerunOk && runTool && sourceRow.workflowId) {
      const nextVars: Record<string, unknown> = { ...(sourceRow.vars ?? {}) }
      const randomSeed = Math.floor(Math.random() * 2_147_483_647)
      if ('seed' in nextVars) nextVars.seed = randomSeed
      if ('noise_seed' in nextVars) nextVars.noise_seed = randomSeed
      toolResult = await runTool.execute(
        { workflow: { id: sourceRow.workflowId }, vars: nextVars, wait: false },
        {
          callId,
          sessionId: sourceRow.conversationId,
          outputDir: deps.workbench.outputDir,
        },
      )
    }
  } finally {
    deps.unregisterCallConversation(callId)
  }

  const bag = toolResult && typeof toolResult === 'object' ? (toolResult as Record<string, unknown>) : {}
  const newPromptId = typeof bag.promptId === 'string' ? bag.promptId.trim() : ''
  if (!newPromptId || bag.ok === false) {
    const reason = typeof bag.error === 'string'
      ? bag.error
      : typeof bag.message === 'string'
        ? bag.message
        : '确定性重跑提交失败'
    throw new BadRequestException(reason)
  }

  const nextWorkflowId = typeof bag.workflowId === 'string' && bag.workflowId !== ''
    ? bag.workflowId
    : sourceRow.workflowId
  const nextWorkflowHash = typeof bag.workflowHash === 'string'
    ? bag.workflowHash
    : sourceRow.workflowHash
  const nextVars = (bag.effective && typeof bag.effective === 'object' && !Array.isArray(bag.effective))
    ? (bag.effective as Record<string, unknown>)
    : (bag.effectiveVars && typeof bag.effectiveVars === 'object' && !Array.isArray(bag.effectiveVars))
      ? (bag.effectiveVars as Record<string, unknown>)
      : sourceRow.vars
  const nextArtifacts = normalizeArtifacts(bag.artifacts)
  const memState = deps.workbench.runtime.driver.runs.get(newPromptId)?.state as RunState | undefined
  const initialState: RunState = memState ?? (nextArtifacts.length > 0 ? 'done' : 'queued')

  const inserted = await deps.db
    .insert(generationRuns)
    .values({
      promptId: newPromptId,
      conversationId: sourceRow.conversationId,
      messageId: null,
      toolCallId: `rerun:${promptId}`,
      workflowId: nextWorkflowId,
      workflowHash: nextWorkflowHash,
      state: initialState,
      vars: nextVars,
      artifacts: nextArtifacts,
      finishedAt: initialState === 'done' ? new Date() : null,
    })
    .onConflictDoNothing({ target: generationRuns.promptId })
    .returning()

  let runRow = inserted[0]
  if (!runRow) {
    const existing = await deps.db
      .select()
      .from(generationRuns)
      .where(eq(generationRuns.promptId, newPromptId))
    runRow = existing[0]
  }
  if (!runRow) {
    throw new BadRequestException('重跑记录写入失败')
  }

  const dto: GenerationRunDto = {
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

  deps.eventBus?.publish(sourceRow.conversationId, {
    type: 'run_registered',
    run: dto,
  })
  await deps.onRunRegistered(newPromptId, sourceRow.conversationId)

  return dto
}
