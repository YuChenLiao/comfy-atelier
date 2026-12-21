import crypto from 'node:crypto'
import {
  BadRequestException,
  ConflictException,
  Inject,
  Injectable,
  Logger,
  NotFoundException,
  Optional,
} from '@nestjs/common'
import type { OnApplicationBootstrap, OnModuleDestroy } from '@nestjs/common'
import { and, desc, eq, sql } from 'drizzle-orm'
import type {
  BackgroundJobDto,
  BackgroundJobsCountsDto,
  BackgroundJobsListResponse,
} from '@atelier/shared'
import { DRIZZLE } from '../database/database.module.js'
import type { AtelierDb } from '../database/database.module.js'
import { backgroundJobs } from '../database/schema.js'
import { ConversationEventBus } from '../events/conversation-event-bus.service.js'
import { assertUuid } from '../http-security.js'
import {
  computeBackoffMs,
  extractRows,
  isAutoWorkerEnabled,
  isPgUniqueViolation,
  rawRowToJobDto,
  schemaRowToJobDto,
} from './job-helpers.js'
import type { BackgroundJobContext, BackgroundJobHandler, EnqueueJobInput } from './job-helpers.js'

export type { BackgroundJobContext, BackgroundJobHandler, EnqueueJobInput }

const POLL_INTERVAL_MS = 2000
const LEASE_DURATION_MS = 60_000
const LEASE_RENEW_INTERVAL_MS = 15_000
const LEASE_SWEEP_INTERVAL_MS = 30_000
const SHUTDOWN_DRAIN_MS = 4000
const MAX_CONCURRENCY = 2

@Injectable()
export class BackgroundJobsService implements OnApplicationBootstrap, OnModuleDestroy {
  private readonly logger = new Logger(BackgroundJobsService.name)
  readonly workerId = `worker-${process.pid}-${crypto.randomUUID().slice(0, 8)}`
  private readonly handlers = new Map<string, BackgroundJobHandler>()
  private readonly activeControllers = new Map<string, AbortController>()
  private readonly activePromises = new Set<Promise<void>>()
  private pollTimer: ReturnType<typeof setInterval> | null = null
  private sweepTimer: ReturnType<typeof setInterval> | null = null
  private kicking = false
  private shuttingDown = false

  constructor(
    @Inject(DRIZZLE) private readonly db: AtelierDb,
    @Optional() @Inject(ConversationEventBus) private readonly eventBus?: ConversationEventBus,
  ) {}

  registerHandler(kind: string, handler: BackgroundJobHandler): void {
    const clean = kind.trim()
    if (!clean) throw new BadRequestException('job kind 不能为空')
    this.handlers.set(clean, handler)
  }

  onApplicationBootstrap(): void {
    if (!isAutoWorkerEnabled()) return
    this.startWorker()
  }

  startWorker(): void {
    if (this.shuttingDown || this.pollTimer) return
    void this.recoverExpiredLeases().catch(err => {
      this.logger.warn(`恢复过期任务租约失败: ${err instanceof Error ? err.message : String(err)}`)
    })
    this.pollTimer = setInterval(() => {
      void this.kick()
    }, POLL_INTERVAL_MS)
    this.pollTimer.unref?.()
    this.sweepTimer = setInterval(() => {
      void this.recoverExpiredLeases().catch(() => {})
    }, LEASE_SWEEP_INTERVAL_MS)
    this.sweepTimer.unref?.()
    void this.kick()
  }

  private publish(dto: BackgroundJobDto): BackgroundJobDto {
    this.eventBus?.broadcast({ type: 'job_updated', job: dto })
    return dto
  }

  async enqueue(input: EnqueueJobInput): Promise<BackgroundJobDto> {
    if (this.shuttingDown) {
      throw new ConflictException('服务正在关机，暂不接收新的后台任务')
    }
    const kind = input.kind.trim()
    if (!kind) throw new BadRequestException('kind 不能为空')
    const dedupeKey = input.dedupeKey?.trim() || null
    const delayMs = Math.max(0, Math.floor(input.delayMs ?? 0))
    const runAfter = new Date(Date.now() + delayMs)
    const maxAttempts = Math.max(1, Math.min(10, Math.floor(input.maxAttempts ?? 3)))
    const priority = Math.floor(input.priority ?? 0)
    const payload = input.payload ?? {}

    const inserted = await this.db
      .insert(backgroundJobs)
      .values({
        kind,
        dedupeKey,
        status: 'queued',
        payload,
        priority,
        attempts: 0,
        maxAttempts,
        runAfter,
      })
      .onConflictDoNothing()
      .returning()

    let dto: BackgroundJobDto
    if (inserted[0]) {
      dto = this.publish(schemaRowToJobDto(inserted[0]))
    } else if (dedupeKey) {
      const [existing] = await this.db
        .select()
        .from(backgroundJobs)
        .where(and(eq(backgroundJobs.dedupeKey, dedupeKey), eq(backgroundJobs.status, 'queued')))
        .limit(1)
      if (!existing) {
        throw new ConflictException(`后台任务去重冲突：${dedupeKey}`)
      }
      dto = schemaRowToJobDto(existing)
    } else {
      throw new ConflictException('后台任务入队失败')
    }

    if (this.pollTimer && delayMs === 0) {
      void this.kick()
    }
    return dto
  }

  async claimNext(): Promise<BackgroundJobDto | null> {
    if (this.shuttingDown) return null
    const kinds = [...this.handlers.keys()]
    if (kinds.length === 0) return null

    const kindList = sql.join(kinds.map(k => sql`${k}`), sql`, `)
    const leaseUntil = new Date(Date.now() + LEASE_DURATION_MS)
    const now = new Date()

    const res = await this.db.execute(sql`
      UPDATE background_jobs
      SET status = 'running',
          locked_by = ${this.workerId},
          locked_at = ${now},
          lease_expires_at = ${leaseUntil},
          attempts = attempts + 1,
          updated_at = ${now}
      WHERE id = (
        SELECT id FROM background_jobs
        WHERE status = 'queued'
          AND run_after <= ${now}
          AND kind IN (${kindList})
          AND NOT EXISTS (
            SELECT 1 FROM background_jobs r
            WHERE r.status = 'running'
              AND r.dedupe_key IS NOT NULL
              AND r.dedupe_key = background_jobs.dedupe_key
          )
        ORDER BY priority DESC, created_at ASC
        LIMIT 1
        FOR UPDATE SKIP LOCKED
      )
      RETURNING *
    `)

    const rows = extractRows(res)
    if (rows.length === 0) return null
    return this.publish(rawRowToJobDto(rows[0]!))
  }

  private async kick(): Promise<void> {
    if (this.shuttingDown || this.kicking) return
    this.kicking = true
    try {
      while (!this.shuttingDown && this.activeControllers.size < MAX_CONCURRENCY) {
        const job = await this.claimNext()
        if (!job) break
        const task = this.executeClaimed(job)
        this.activePromises.add(task)
        void task.finally(() => {
          this.activePromises.delete(task)
          if (!this.shuttingDown && this.pollTimer) {
            setImmediate(() => { void this.kick() })
          }
        })
      }
    } catch (err) {
      if (!this.shuttingDown) {
        this.logger.warn(`后台队列拉取失败: ${err instanceof Error ? err.message : String(err)}`)
      }
    } finally {
      this.kicking = false
    }
  }

  /** Deterministic single-job claim & run helper for tests. */
  async drainOnce(): Promise<boolean> {
    const job = await this.claimNext()
    if (!job) return false
    await this.executeClaimed(job)
    return true
  }

  private async renewLease(jobId: string): Promise<void> {
    const nextLease = new Date(Date.now() + LEASE_DURATION_MS)
    await this.db
      .update(backgroundJobs)
      .set({ leaseExpiresAt: nextLease, updatedAt: new Date() })
      .where(
        and(
          eq(backgroundJobs.id, jobId),
          eq(backgroundJobs.status, 'running'),
          eq(backgroundJobs.lockedBy, this.workerId),
        ),
      )
  }

  private async executeClaimed(job: BackgroundJobDto): Promise<void> {
    const handler = this.handlers.get(job.kind)
    if (!handler) return

    const ac = new AbortController()
    this.activeControllers.set(job.id, ac)
    const heartbeatTimer = setInterval(() => {
      if (!ac.signal.aborted && !this.shuttingDown) {
        void this.renewLease(job.id).catch(() => {})
      }
    }, LEASE_RENEW_INTERVAL_MS)
    heartbeatTimer.unref?.()

    try {
      const result = await handler({
        job,
        signal: ac.signal,
        heartbeat: () => this.renewLease(job.id),
      })
      if (this.shuttingDown) {
        await this.releaseJobOnShutdown(job.id)
        return
      }
      const now = new Date()
      const [doneRow] = await this.db
        .update(backgroundJobs)
        .set({
          status: 'done',
          result: result ?? null,
          lastError: null,
          lockedBy: null,
          lockedAt: null,
          leaseExpiresAt: null,
          updatedAt: now,
          finishedAt: now,
        })
        .where(
          and(
            eq(backgroundJobs.id, job.id),
            eq(backgroundJobs.status, 'running'),
            eq(backgroundJobs.lockedBy, this.workerId),
          ),
        )
        .returning()
      if (doneRow) this.publish(schemaRowToJobDto(doneRow))
    } catch (err) {
      if (this.shuttingDown) {
        await this.releaseJobOnShutdown(job.id)
        return
      }
      const msg = (err instanceof Error ? err.message : String(err)).slice(0, 1000)
      const now = new Date()
      const canRetry = job.attempts < job.maxAttempts
      const nextStatus = canRetry ? 'queued' : 'failed'
      const nextRunAfter = canRetry ? new Date(Date.now() + computeBackoffMs(job.attempts)) : new Date(job.runAfter)
      const [updated] = await this.db
        .update(backgroundJobs)
        .set({
          status: nextStatus,
          lastError: msg,
          runAfter: nextRunAfter,
          lockedBy: null,
          lockedAt: null,
          leaseExpiresAt: null,
          updatedAt: now,
          ...(canRetry ? {} : { finishedAt: now }),
        })
        .where(
          and(
            eq(backgroundJobs.id, job.id),
            eq(backgroundJobs.status, 'running'),
            eq(backgroundJobs.lockedBy, this.workerId),
          ),
        )
        .returning()
      if (updated) this.publish(schemaRowToJobDto(updated))
    } finally {
      clearInterval(heartbeatTimer)
      this.activeControllers.delete(job.id)
    }
  }

  private async releaseJobOnShutdown(jobId: string): Promise<void> {
    const now = new Date()
    await this.db.execute(sql`
      UPDATE background_jobs
      SET status = 'queued',
          attempts = GREATEST(0, attempts - 1),
          locked_by = NULL,
          locked_at = NULL,
          lease_expires_at = NULL,
          updated_at = ${now}
      WHERE id = ${jobId}
        AND status = 'running'
        AND locked_by = ${this.workerId}
    `).catch(() => {})
  }

  async recoverExpiredLeases(): Promise<number> {
    const now = new Date()
    const requeued = await this.db.execute(sql`
      UPDATE background_jobs
      SET status = CASE WHEN attempts < max_attempts THEN 'queued' ELSE 'failed' END,
          last_error = COALESCE(last_error, '任务租约过期（上次进程异常中断）'),
          run_after = ${now},
          locked_by = NULL,
          locked_at = NULL,
          lease_expires_at = NULL,
          updated_at = ${now},
          finished_at = CASE WHEN attempts < max_attempts THEN NULL::timestamptz ELSE ${now}::timestamptz END
      WHERE status = 'running'
        AND lease_expires_at IS NOT NULL
        AND lease_expires_at < ${now}
      RETURNING *
    `)
    const rows = extractRows(requeued)
    for (const r of rows) this.publish(rawRowToJobDto(r))
    return rows.length
  }

  async listSummary(limit = 30): Promise<BackgroundJobsListResponse> {
    const safeLimit = Math.max(1, Math.min(100, Math.floor(limit) || 30))
    const [countRes, jobRows] = await Promise.all([
      this.db.execute(sql`
        SELECT status, COUNT(*)::int AS cnt
        FROM background_jobs
        GROUP BY status
      `),
      this.db
        .select()
        .from(backgroundJobs)
        .orderBy(desc(backgroundJobs.createdAt))
        .limit(safeLimit),
    ])

    const counts: BackgroundJobsCountsDto = {
      queued: 0,
      running: 0,
      done: 0,
      failed: 0,
      cancelled: 0,
    }
    for (const row of extractRows<{ status: string; cnt: number }>(countRes)) {
      const st = row.status as keyof BackgroundJobsCountsDto
      if (st in counts) counts[st] = Number(row.cnt) || 0
    }
    return {
      counts,
      jobs: jobRows.map(schemaRowToJobDto),
    }
  }

  async retryJob(id: string): Promise<BackgroundJobDto> {
    assertUuid(id, 'jobId')
    const [row] = await this.db.select().from(backgroundJobs).where(eq(backgroundJobs.id, id))
    if (!row) throw new NotFoundException(`找不到后台任务：${id}`)
    if (row.status !== 'failed' && row.status !== 'cancelled') {
      throw new ConflictException(`仅 failed 或 cancelled 状态的任务可重试（当前：${row.status}）`)
    }
    const now = new Date()
    try {
      const [updated] = await this.db
        .update(backgroundJobs)
        .set({
          status: 'queued',
          attempts: 0,
          runAfter: now,
          lastError: null,
          lockedBy: null,
          lockedAt: null,
          leaseExpiresAt: null,
          finishedAt: null,
          updatedAt: now,
        })
        .where(and(eq(backgroundJobs.id, id), eq(backgroundJobs.status, row.status)))
        .returning()
      if (!updated) throw new ConflictException('任务状态已变更，请刷新重试')
      const dto = this.publish(schemaRowToJobDto(updated))
      if (this.pollTimer) void this.kick()
      return dto
    } catch (err) {
      if (isPgUniqueViolation(err)) {
        throw new ConflictException('已有相同的排队任务存在，无需重复重试')
      }
      throw err
    }
  }

  async cancelJob(id: string): Promise<BackgroundJobDto> {
    assertUuid(id, 'jobId')
    const [row] = await this.db.select().from(backgroundJobs).where(eq(backgroundJobs.id, id))
    if (!row) throw new NotFoundException(`找不到后台任务：${id}`)
    if (row.status !== 'queued' && row.status !== 'running') {
      return schemaRowToJobDto(row)
    }
    const now = new Date()
    const [updated] = await this.db
      .update(backgroundJobs)
      .set({
        status: 'cancelled',
        lockedBy: null,
        lockedAt: null,
        leaseExpiresAt: null,
        updatedAt: now,
        finishedAt: now,
      })
      .where(and(eq(backgroundJobs.id, id), eq(backgroundJobs.status, row.status)))
      .returning()

    const localAc = this.activeControllers.get(id)
    if (localAc && !localAc.signal.aborted) {
      localAc.abort()
    }
    return updated ? this.publish(schemaRowToJobDto(updated)) : schemaRowToJobDto(row)
  }

  async onModuleDestroy(): Promise<void> {
    this.shuttingDown = true
    if (this.pollTimer) {
      clearInterval(this.pollTimer)
      this.pollTimer = null
    }
    if (this.sweepTimer) {
      clearInterval(this.sweepTimer)
      this.sweepTimer = null
    }
    for (const ac of this.activeControllers.values()) {
      if (!ac.signal.aborted) ac.abort()
    }
    if (this.activePromises.size > 0) {
      await Promise.race([
        Promise.allSettled([...this.activePromises]),
        new Promise(resolve => setTimeout(resolve, SHUTDOWN_DRAIN_MS)),
      ])
    }
    // Safety net: release any running jobs still owned by this worker without attempt penalty
    const now = new Date()
    await this.db.execute(sql`
      UPDATE background_jobs
      SET status = 'queued',
          attempts = GREATEST(0, attempts - 1),
          locked_by = NULL,
          locked_at = NULL,
          lease_expires_at = NULL,
          updated_at = ${now}
      WHERE status = 'running'
        AND locked_by = ${this.workerId}
    `).catch(() => {})
  }
}
