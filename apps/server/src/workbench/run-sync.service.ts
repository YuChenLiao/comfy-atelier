import { Inject, Injectable, Logger, Optional } from '@nestjs/common'
import type { OnApplicationBootstrap, OnModuleDestroy, OnModuleInit } from '@nestjs/common'
import { eq, inArray } from 'drizzle-orm'
import type { RunRegistryEvent } from 'agent-comfyui-workbench-core'
import type { DirectRunResult, GenerationLineageResponse, GenerationRunDto, RunArtifact, RunState, RunStatusDto } from '@atelier/shared'
import { raceWithTimeout } from '../async-utils.js'
import { DRIZZLE } from '../database/database.module.js'
import type { AtelierDb } from '../database/database.module.js'
import { generationRuns } from '../database/schema.js'
import { ConversationEventBus } from '../events/conversation-event-bus.service.js'
import { BackgroundJobsService } from '../jobs/background-jobs.service.js'
import { executeDirectRun } from './direct-run.js'
import { queryRunLineage } from './lineage-query.js'
import {
  CANCELLED_BY_USER_ERROR,
  executeCancelRun,
  executeInterruptRunningRuns,
  executeRecheckRun,
  executeRerunFromRun,
} from './run-actions.js'
import type { MemRunLike, RunActionDeps } from './run-actions.js'
import {
  artifactsEqual,
  canApplyRunState,
  errorEqual,
  normalizeRunArtifacts,
  setBounded,
  TERMINAL_RUN_STATES,
} from './run-state.js'
import { WorkbenchService } from './workbench.service.js'

export { CANCELLED_BY_USER_ERROR }

const ACTIVE_OR_UNKNOWN_STATES: RunState[] = ['queued', 'running', 'unknown']
const SETTLED_RUN_STATES: ReadonlySet<string> = new Set(['done', 'failed', 'cancelled', 'unknown'])
const MAX_PROMPT_CACHE_SIZE = 1000
const MAX_CALL_CACHE_SIZE = 500
const PROGRESS_THROTTLE_MS = 150
const PREVIEW_THROTTLE_MS = 250

export const UNCONFIRMED_AFTER_RESTART_ERROR = {
  code: 'unconfirmed_after_restart',
  message: '服务重启后尚未确认任务状态，请重新核对',
} as const

@Injectable()
export class RunSyncService implements OnModuleInit, OnApplicationBootstrap, OnModuleDestroy {
  private readonly logger = new Logger('RunSyncService')
  private timer: ReturnType<typeof setInterval> | undefined
  private unsubscribe: (() => void) | undefined
  private syncing = false
  private readonly pendingByPromptId = new Map<string, Promise<void>>()
  private readonly promptToConversation = new Map<string, string>()
  private readonly callToConversation = new Map<string, string>()
  private readonly throttleTimers = new Map<string, ReturnType<typeof setTimeout>>()
  private readonly runDoneListeners = new Set<(row: typeof generationRuns.$inferSelect) => Promise<void>>()
  private readonly runSettledListeners = new Set<(row: typeof generationRuns.$inferSelect) => Promise<void>>()
  private resolveStartupReconciled: (() => void) | null = null
  private readonly startupReconciledPromise: Promise<void>

  constructor(
    @Inject(DRIZZLE) private readonly db: AtelierDb,
    @Inject(WorkbenchService) private readonly workbench: WorkbenchService,
    @Optional() @Inject(ConversationEventBus) private readonly eventBus?: ConversationEventBus,
    @Optional() @Inject(BackgroundJobsService) private readonly jobs?: BackgroundJobsService,
  ) {
    this.startupReconciledPromise = new Promise(resolve => {
      this.resolveStartupReconciled = resolve
    })
  }

  whenStartupReconciled(): Promise<void> {
    return this.startupReconciledPromise
  }

  onRunDone(listener: (row: typeof generationRuns.$inferSelect) => Promise<void>): () => void {
    this.runDoneListeners.add(listener)
    return () => {
      this.runDoneListeners.delete(listener)
    }
  }

  onRunSettled(listener: (row: typeof generationRuns.$inferSelect) => Promise<void>): () => void {
    this.runSettledListeners.add(listener)
    return () => {
      this.runSettledListeners.delete(listener)
    }
  }

  private notifyRunDone(row: typeof generationRuns.$inferSelect): void {
    if (row.state !== 'done' || !row.artifacts || row.artifacts.length === 0) return
    for (const listener of [...this.runDoneListeners]) {
      void listener(row).catch(err => {
        this.logger.warn(`RunSyncService onRunDone listener failed (${row.promptId}): ${err instanceof Error ? err.message : String(err)}`)
      })
    }
  }

  private notifyRunSettled(row: typeof generationRuns.$inferSelect): void {
    if (!SETTLED_RUN_STATES.has(row.state)) return
    for (const listener of [...this.runSettledListeners]) {
      void listener(row).catch(err => {
        this.logger.warn(`RunSyncService onRunSettled listener failed (${row.promptId}): ${err instanceof Error ? err.message : String(err)}`)
      })
    }
  }

  async onModuleInit(): Promise<void> {
    const registry = this.workbench.runtime.runs
    const hasSubscribe = typeof registry?.subscribe === 'function'
    if (hasSubscribe) {
      this.unsubscribe = registry.subscribe(event => {
        this.handleRegistryEvent(event)
      })
    }
    const intervalMs = hasSubscribe ? 30_000 : 1000
    this.timer = setInterval(() => {
      void this.syncOnce().catch(err => {
        this.logger.warn(`RunSyncService syncOnce failed: ${err instanceof Error ? err.message : String(err)}`)
      })
    }, intervalMs)
    this.timer.unref?.()
    if (this.jobs) {
      this.jobs.registerHandler('run_reconcile', async ({ job }) => {
        const promptId = typeof job.payload.promptId === 'string' ? job.payload.promptId.trim() : ''
        if (!promptId) return { skipped: true }
        const status = await this.recheckRun(promptId)
        if (!status) return { missing: true }
        if (status.state === 'unknown') {
          throw new Error(`任务 ${promptId} 状态仍未确认，等待下次退避核对`)
        }
        return { promptId, state: status.state }
      })
    }
  }

  async onApplicationBootstrap(): Promise<void> {
    try {
      await this.reconcileOnStartup()
    } finally {
      this.resolveStartupReconciled?.()
      this.resolveStartupReconciled = null
    }
  }

  async onModuleDestroy(): Promise<void> {
    if (this.unsubscribe !== undefined) {
      this.unsubscribe()
      this.unsubscribe = undefined
    }
    if (this.timer !== undefined) {
      clearInterval(this.timer)
      this.timer = undefined
    }
    for (const handle of this.throttleTimers.values()) {
      clearTimeout(handle)
    }
    this.throttleTimers.clear()
    if (this.pendingByPromptId.size > 0) {
      await raceWithTimeout(Promise.allSettled([...this.pendingByPromptId.values()]), 2000)
    }
  }

  registerCallConversation(callId: string, conversationId: string): void {
    if (!callId || !conversationId) return
    setBounded(this.callToConversation, callId, conversationId, MAX_CALL_CACHE_SIZE)
  }

  unregisterCallConversation(callId: string): void {
    this.callToConversation.delete(callId)
  }

  async onRunRegistered(promptId: string, conversationId: string): Promise<void> {
    setBounded(this.promptToConversation, promptId, conversationId, MAX_PROMPT_CACHE_SIZE)
    const mem = this.workbench.runtime.driver.runs.get(promptId) as MemRunLike | undefined
    let memChanged = false
    if (mem) {
      memChanged = await this.syncPromptFromMem(promptId, mem)
      this.publishLiveRun(conversationId, promptId, mem)
    }
    if (memChanged) return
    // Check DB row when mem did not transition it, so runs already settled at INSERT time still trigger hooks once.
    const [latestRow] = await this.db
      .select()
      .from(generationRuns)
      .where(eq(generationRuns.promptId, promptId))
    if (latestRow) {
      if (latestRow.state === 'done' && latestRow.artifacts.length > 0) {
        this.notifyRunDone(latestRow)
      }
      if (SETTLED_RUN_STATES.has(latestRow.state)) {
        this.notifyRunSettled(latestRow)
      }
    }
  }

  private resolveConversationId(promptId: string, callId?: string): string | undefined {
    const cached = this.promptToConversation.get(promptId)
    if (cached) return cached
    if (callId) {
      const viaCall = this.callToConversation.get(callId)
      if (viaCall) {
        setBounded(this.promptToConversation, promptId, viaCall, MAX_PROMPT_CACHE_SIZE)
        return viaCall
      }
    }
    return undefined
  }

  private buildLiveStatus(promptId: string, mem: MemRunLike): RunStatusDto {
    const preview = this.workbench.runtime.driver.runs.preview?.(promptId)
    const artifacts = normalizeRunArtifacts(mem.artifacts)
    return {
      promptId,
      state: mem.state as RunState,
      ...(mem.queuePosition !== undefined ? { queuePosition: mem.queuePosition } : {}),
      ...(mem.progress !== undefined ? { progress: mem.progress } : {}),
      ...(preview?.seq !== undefined ? { previewSeq: preview.seq } : {}),
      ...(artifacts.length > 0 ? { artifacts } : {}),
      ...(mem.error ? { error: mem.error } : {}),
    }
  }

  private publishLiveRun(
    conversationId: string,
    promptId: string,
    mem: MemRunLike,
    previewDropped?: boolean,
  ): void {
    if (!this.eventBus) return
    const status = this.buildLiveStatus(promptId, mem)
    if (previewDropped) delete status.previewSeq
    this.eventBus.publish(conversationId, {
      type: 'run_updated',
      conversationId,
      run: status,
      ...(previewDropped ? { previewDropped: true } : {}),
    })
  }

  private scheduleThrottledPublish(conversationId: string, promptId: string, delayMs: number): void {
    if (!this.eventBus) return
    if (this.throttleTimers.has(promptId)) return
    const handle = setTimeout(() => {
      this.throttleTimers.delete(promptId)
      const latest = this.workbench.runtime.driver.runs.get(promptId) as MemRunLike | undefined
      if (!latest) return
      this.publishLiveRun(conversationId, promptId, latest)
    }, delayMs)
    handle.unref?.()
    this.throttleTimers.set(promptId, handle)
  }

  private cancelThrottle(promptId: string): void {
    const existing = this.throttleTimers.get(promptId)
    if (existing !== undefined) {
      clearTimeout(existing)
      this.throttleTimers.delete(promptId)
    }
  }

  private handleRegistryEvent(event: RunRegistryEvent): void {
    if (event.kind === 'preview') {
      const rec = event.record as unknown as MemRunLike
      const convId = this.resolveConversationId(event.promptId, rec.callId)
      if (convId) this.scheduleThrottledPublish(convId, event.promptId, PREVIEW_THROTTLE_MS)
      return
    }

    if (event.kind === 'preview_dropped') {
      const mem = this.workbench.runtime.driver.runs.get(event.promptId) as MemRunLike | undefined
      const convId = this.resolveConversationId(event.promptId, mem?.callId)
      if (convId) {
        this.cancelThrottle(event.promptId)
        this.publishLiveRun(
          convId,
          event.promptId,
          mem ?? { state: 'running' },
          true,
        )
      }
      return
    }

    if (event.kind !== 'submit' && event.kind !== 'update') return

    const { promptId, record } = event
    const mem = record as unknown as MemRunLike
    const earlyConvId = this.resolveConversationId(promptId, mem.callId)

    const prev = this.pendingByPromptId.get(promptId) ?? Promise.resolve()
    const next = prev
      .then(async () => {
        const result = await this.syncPromptFromMemWithConv(promptId, mem)
        const convId = result.conversationId ?? earlyConvId
        if (!convId) return
        if (result.changed) {
          this.cancelThrottle(promptId)
          this.publishLiveRun(convId, promptId, mem)
        } else if (mem.progress !== undefined || mem.queuePosition !== undefined) {
          this.scheduleThrottledPublish(convId, promptId, PROGRESS_THROTTLE_MS)
        }
      })
      .catch(err => {
        this.logger.warn(`RunSyncService event sync failed (${promptId}): ${err instanceof Error ? err.message : String(err)}`)
      })
      .finally(() => {
        if (this.pendingByPromptId.get(promptId) === next) {
          this.pendingByPromptId.delete(promptId)
        }
      })
    this.pendingByPromptId.set(promptId, next)
  }

  async syncPromptFromMem(promptId: string, mem: MemRunLike): Promise<boolean> {
    const res = await this.syncPromptFromMemWithConv(promptId, mem)
    return res.changed
  }

  private async syncPromptFromMemWithConv(
    promptId: string,
    mem: MemRunLike,
  ): Promise<{ changed: boolean; conversationId?: string }> {
    const [row] = await this.db
      .select()
      .from(generationRuns)
      .where(eq(generationRuns.promptId, promptId))
    if (!row) return { changed: false }
    setBounded(this.promptToConversation, promptId, row.conversationId, MAX_PROMPT_CACHE_SIZE)
    const changed = await this.applyMemToRow(row, mem)
    return { changed, conversationId: row.conversationId }
  }

  private async applyMemToRow(
    row: typeof generationRuns.$inferSelect,
    mem: MemRunLike,
  ): Promise<boolean> {
    const nextState = mem.state as RunState
    if (!canApplyRunState(row.state, nextState)) return false

    const memArtifacts = normalizeRunArtifacts(mem.artifacts)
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

    const updatedRow = {
      ...row,
      state: nextState,
      artifacts: nextArtifacts,
      error: nextError,
      finishedAt: nextFinishedAt,
    }
    if (nextState === 'done' && nextArtifacts.length > 0) {
      this.notifyRunDone(updatedRow)
    }
    if (SETTLED_RUN_STATES.has(nextState)) {
      this.notifyRunSettled(updatedRow)
    }
    return true
  }

  async reconcileOnStartup(): Promise<void> {
    const rows = await this.db
      .select()
      .from(generationRuns)
      .where(inArray(generationRuns.state, ACTIVE_OR_UNKNOWN_STATES))

    for (const row of rows) {
      setBounded(this.promptToConversation, row.promptId, row.conversationId, MAX_PROMPT_CACHE_SIZE)
      const mem = this.workbench.runtime.driver.runs.get(row.promptId) as MemRunLike | undefined
      if (!mem || (mem.state === 'unknown' && mem.stale === true && !mem.error)) {
        const needsUpdate =
          row.state !== 'unknown'
          || !errorEqual(row.error, UNCONFIRMED_AFTER_RESTART_ERROR)
          || row.finishedAt !== null
        if (needsUpdate && canApplyRunState(row.state, 'unknown')) {
          const [updated] = await this.db
            .update(generationRuns)
            .set({
              state: 'unknown',
              error: { ...UNCONFIRMED_AFTER_RESTART_ERROR },
              finishedAt: null,
            })
            .where(eq(generationRuns.promptId, row.promptId))
            .returning()
          if (updated) this.notifyRunSettled(updated)
        }
        const recent = Date.now() - row.submittedAt.getTime() <= 24 * 60 * 60 * 1000
        if (this.jobs && (needsUpdate || (errorEqual(row.error, UNCONFIRMED_AFTER_RESTART_ERROR) && recent))) {
          void this.jobs.enqueue({
            kind: 'run_reconcile',
            dedupeKey: `run_reconcile:${row.promptId}`,
            payload: { promptId: row.promptId },
            delayMs: 5000,
            maxAttempts: 3,
          }).catch(() => {})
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
        setBounded(this.promptToConversation, row.promptId, row.conversationId, MAX_PROMPT_CACHE_SIZE)
        const mem = this.workbench.runtime.driver.runs.get(row.promptId) as MemRunLike | undefined
        if (!mem) continue
        const changed = await this.applyMemToRow(row, mem)
        if (changed) {
          this.publishLiveRun(row.conversationId, row.promptId, mem)
        }
      }
    } finally {
      this.syncing = false
    }
  }

  private actionDeps(): RunActionDeps {
    return {
      db: this.db,
      workbench: this.workbench,
      ...(this.eventBus ? { eventBus: this.eventBus } : {}),
      logger: this.logger,
      syncOnce: () => this.syncOnce(),
      applyMemToRow: (row, mem) => this.applyMemToRow(row, mem),
      registerCallConversation: (callId, conversationId) => this.registerCallConversation(callId, conversationId),
      unregisterCallConversation: callId => this.unregisterCallConversation(callId),
      onRunRegistered: (promptId, conversationId) => this.onRunRegistered(promptId, conversationId),
      notifyRunSettled: row => this.notifyRunSettled(row),
    }
  }

  async recheckRun(promptId: string): Promise<RunStatusDto | null> {
    return executeRecheckRun(this.actionDeps(), promptId)
  }

  async cancelRun(promptId: string): Promise<RunStatusDto | null> {
    return executeCancelRun(this.actionDeps(), promptId)
  }

  async interruptRunningRuns(): Promise<{ ok: boolean; cancelledCount: number; message?: string }> {
    return executeInterruptRunningRuns(this.actionDeps())
  }

  async rerunFromRun(
    promptId: string,
    opts?: { artifactPath?: string },
  ): Promise<GenerationRunDto | null> {
    return executeRerunFromRun(this.actionDeps(), promptId, opts)
  }

  async submitDirectRun(input: unknown): Promise<DirectRunResult> {
    return executeDirectRun(this.actionDeps(), input)
  }

  async getLineage(promptId: string): Promise<GenerationLineageResponse> {
    return queryRunLineage(this.db, promptId, {
      isAuthorizedPath: p => this.workbench.isAuthorizedPath(p),
    })
  }
}
