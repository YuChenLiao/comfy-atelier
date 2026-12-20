import { Inject, Injectable, Logger } from '@nestjs/common'
import type { OnModuleDestroy, OnModuleInit } from '@nestjs/common'
import { eq, inArray } from 'drizzle-orm'
import { markInterrupted, stopWatcher } from 'agent-comfyui-workbench-core'
import type { RunArtifact, RunState, RunStatusDto } from '@atelier/shared'
import { DRIZZLE } from '../database/database.module.js'
import type { AtelierDb } from '../database/database.module.js'
import { generationRuns } from '../database/schema.js'
import { canApplyRunState, TERMINAL_RUN_STATES } from './run-state.js'
import { WorkbenchService } from './workbench.service.js'

const ACTIVE_OR_UNKNOWN_STATES: RunState[] = ['queued', 'running', 'unknown']

export const UNCONFIRMED_AFTER_RESTART_ERROR = {
  code: 'unconfirmed_after_restart',
  message: '服务重启后尚未确认任务状态，请重新核对',
} as const

export const CANCELLED_BY_USER_ERROR = {
  code: 'execution_interrupted',
  message: '任务已被用户手动取消',
} as const

interface MemRunLike {
  state: string
  artifacts?: ReadonlyArray<{ path: string; bytes?: number; width?: number; height?: number }>
  error?: { code?: string; message?: string; kind?: string }
  finishedAt?: number
  stale?: boolean
}

function normalizeArtifacts(raw: unknown): RunArtifact[] {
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

function artifactsEqual(a: readonly RunArtifact[] | null | undefined, b: readonly RunArtifact[]): boolean {
  const left = a ?? []
  if (left.length !== b.length) return false
  for (let i = 0; i < left.length; i += 1) {
    const la = left[i]!
    const lb = b[i]!
    if (la.path !== lb.path || la.bytes !== lb.bytes || la.width !== lb.width || la.height !== lb.height) {
      return false
    }
  }
  return true
}

function errorEqual(
  a: { code?: string; message?: string; kind?: string } | null | undefined,
  b: { code?: string; message?: string; kind?: string } | null | undefined,
): boolean {
  if (!a && !b) return true
  if (!a || !b) return false
  return a.code === b.code && a.message === b.message && a.kind === b.kind
}

@Injectable()
export class RunSyncService implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger('RunSyncService')
  private timer: ReturnType<typeof setInterval> | undefined
  private syncing = false

  constructor(
    @Inject(DRIZZLE) private readonly db: AtelierDb,
    @Inject(WorkbenchService) private readonly workbench: WorkbenchService,
  ) {}

  async onModuleInit(): Promise<void> {
    await this.reconcileOnStartup()
    this.timer = setInterval(() => {
      void this.syncOnce().catch(err => {
        this.logger.warn(`RunSyncService syncOnce failed: ${err instanceof Error ? err.message : String(err)}`)
      })
    }, 1000)
    this.timer.unref?.()
  }

  onModuleDestroy(): void {
    if (this.timer !== undefined) {
      clearInterval(this.timer)
      this.timer = undefined
    }
  }

  private async applyMemToRow(
    row: typeof generationRuns.$inferSelect,
    mem: MemRunLike,
  ): Promise<boolean> {
    const nextState = mem.state as RunState
    if (!canApplyRunState(row.state, nextState)) return false

    const memArtifacts = normalizeArtifacts(mem.artifacts)
    const nextArtifacts = memArtifacts.length > 0 ? memArtifacts : (row.artifacts ?? [])
    const recoveredToActive = nextState === 'running' || nextState === 'queued'
    const nextError = recoveredToActive
      ? null
      : (mem.error !== undefined ? mem.error : (row.error ?? null))
    const nextFinishedAt = recoveredToActive
      ? null
      : (mem.finishedAt !== undefined
          ? new Date(mem.finishedAt)
          : (TERMINAL_RUN_STATES.has(nextState) ? (row.finishedAt ?? new Date()) : (row.finishedAt ?? null)))

    const changed =
      nextState !== row.state
      || !artifactsEqual(row.artifacts, nextArtifacts)
      || !errorEqual(row.error, nextError)
      || (row.finishedAt?.getTime() ?? null) !== (nextFinishedAt?.getTime() ?? null)

    if (!changed) return false

    await this.db
      .update(generationRuns)
      .set({
        state: nextState,
        artifacts: nextArtifacts,
        error: nextError,
        finishedAt: nextFinishedAt,
      })
      .where(eq(generationRuns.promptId, row.promptId))
    return true
  }

  async reconcileOnStartup(): Promise<void> {
    const rows = await this.db
      .select()
      .from(generationRuns)
      .where(inArray(generationRuns.state, ACTIVE_OR_UNKNOWN_STATES))

    for (const row of rows) {
      const mem = this.workbench.runtime.driver.runs.get(row.promptId) as MemRunLike | undefined
      if (!mem || (mem.state === 'unknown' && mem.stale === true && !mem.error)) {
        const needsUpdate =
          row.state !== 'unknown'
          || !errorEqual(row.error, UNCONFIRMED_AFTER_RESTART_ERROR)
          || row.finishedAt !== null
        if (needsUpdate && canApplyRunState(row.state, 'unknown')) {
          await this.db
            .update(generationRuns)
            .set({
              state: 'unknown',
              error: { ...UNCONFIRMED_AFTER_RESTART_ERROR },
              finishedAt: null,
            })
            .where(eq(generationRuns.promptId, row.promptId))
        }
        continue
      }
      await this.applyMemToRow(row, mem)
    }
  }

  async syncOnce(): Promise<void> {
    if (this.syncing) return
    this.syncing = true
    try {
      const rows = await this.db
        .select()
        .from(generationRuns)
        .where(inArray(generationRuns.state, ACTIVE_OR_UNKNOWN_STATES))

      for (const row of rows) {
        const mem = this.workbench.runtime.driver.runs.get(row.promptId) as MemRunLike | undefined
        if (!mem) continue
        await this.applyMemToRow(row, mem)
      }
    } finally {
      this.syncing = false
    }
  }

  async recheckRun(promptId: string): Promise<RunStatusDto | null> {
    const [row] = await this.db
      .select()
      .from(generationRuns)
      .where(eq(generationRuns.promptId, promptId))
    const memBefore = this.workbench.runtime.driver.runs.get(promptId) as MemRunLike | undefined

    if (!row && !memBefore) return null

    if (row && TERMINAL_RUN_STATES.has(row.state)) {
      return this.workbench.getRunStatus(promptId)
    }

    const runTool = this.workbench.getTools('full').find(t => t.name === 'comfyui_run')
    let toolResult: unknown
    if (runTool) {
      try {
        toolResult = await runTool.execute(
          { promptId, wait: false },
          {
            callId: `recheck-${promptId}`,
            outputDir: this.workbench.outputDir,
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

    await this.syncOnce()

    // Fallback: @cwb/core RunRegistry.update() is a no-op when promptId was absent from memory
    // (e.g. runs.json trimmed >200 or cleared) and the run already finished done/failed.
    // Directly consume the tool result so DB still converges.
    if (row && toolResult && typeof toolResult === 'object') {
      const [latestRow] = await this.db
        .select()
        .from(generationRuns)
        .where(eq(generationRuns.promptId, promptId))
      const memAfter = this.workbench.runtime.driver.runs.get(promptId) as MemRunLike | undefined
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
          await this.applyMemToRow(latestRow, {
            state: derivedState,
            ...(artifacts.length > 0 ? { artifacts } : {}),
            ...(derivedError !== undefined ? { error: derivedError ?? undefined } : {}),
            ...(derivedFinishedAt !== undefined ? { finishedAt: derivedFinishedAt } : {}),
          })
        }
      }
    }

    return this.workbench.getRunStatus(promptId)
  }

  async cancelRun(promptId: string): Promise<RunStatusDto | null> {
    const [row] = await this.db
      .select()
      .from(generationRuns)
      .where(eq(generationRuns.promptId, promptId))
    const memBefore = this.workbench.runtime.driver.runs.get(promptId) as MemRunLike | undefined

    if (!row && !memBefore) return null

    const currentState = (row?.state ?? memBefore?.state ?? 'unknown') as RunState
    if (TERMINAL_RUN_STATES.has(currentState)) {
      return this.workbench.getRunStatus(promptId)
    }

    const now = Date.now()
    markInterrupted(promptId)
    stopWatcher(promptId, { cancelled: true })

    const runsOps = this.workbench.runtime.driver.runs
    try {
      if (typeof runsOps.cancel === 'function') {
        await runsOps.cancel(promptId)
      } else if (typeof runsOps.interrupt === 'function') {
        await runsOps.interrupt()
      }
    } catch (err) {
      this.logger.warn(`cancelRun(${promptId}) upstream interrupt failed: ${err instanceof Error ? err.message : String(err)}`)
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
      await this.db
        .update(generationRuns)
        .set({
          state: 'cancelled',
          finishedAt: new Date(now),
          error: { ...CANCELLED_BY_USER_ERROR },
        })
        .where(eq(generationRuns.promptId, promptId))
    }

    return this.workbench.getRunStatus(promptId)
  }
}
