import assert from 'node:assert/strict'
import { test } from 'node:test'
import { BadRequestException, ConflictException } from '@nestjs/common'
import { PGlite } from '@electric-sql/pglite'
import { drizzle } from 'drizzle-orm/pglite'
import { eq } from 'drizzle-orm'
import type { AtelierSseEvent } from '@atelier/shared'
import * as schema from '../src/database/schema.js'
import type { AtelierDb } from '../src/database/database.module.js'
import { ConversationEventBus } from '../src/events/conversation-event-bus.service.js'
import { ConversationTurnLock } from '../src/agent/conversation-turn-lock.service.js'
import { BackgroundJobsService } from '../src/jobs/background-jobs.service.js'

const DDL = `
CREATE TABLE background_jobs (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  kind text NOT NULL,
  dedupe_key text,
  status text NOT NULL DEFAULT 'queued',
  payload jsonb NOT NULL DEFAULT '{}'::jsonb,
  priority integer NOT NULL DEFAULT 0,
  attempts integer NOT NULL DEFAULT 0,
  max_attempts integer NOT NULL DEFAULT 3,
  run_after timestamptz NOT NULL DEFAULT now(),
  locked_by text,
  locked_at timestamptz,
  lease_expires_at timestamptz,
  last_error text,
  result jsonb,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  finished_at timestamptz
);
CREATE UNIQUE INDEX idx_bg_jobs_queued_dedupe
  ON background_jobs (dedupe_key) WHERE dedupe_key IS NOT NULL AND status = 'queued';
CREATE INDEX idx_bg_jobs_claim
  ON background_jobs (status, run_after ASC, priority DESC, created_at ASC);
CREATE INDEX idx_bg_jobs_lease
  ON background_jobs (status, lease_expires_at) WHERE status = 'running';
`

async function setupDb() {
  const client = new PGlite()
  await client.exec(DDL)
  const db = drizzle(client, { schema }) as unknown as AtelierDb
  const events: AtelierSseEvent[] = []
  const eventBus = {
    broadcast: (ev: AtelierSseEvent) => { events.push(ev) },
  } as unknown as ConversationEventBus
  const jobs = new BackgroundJobsService(db, eventBus)
  return { client, db, events, jobs }
}

test('BackgroundJobsService: PGlite atomic claim, dedupe coalescing while running (no lost update), retry/backoff & dead-letter', async () => {
  const { client, db, events, jobs } = await setupDb()
  try {
    const runs: number[] = []
    let releaseFirst!: () => void
    const firstGate = new Promise<void>(r => { releaseFirst = r })

    jobs.registerHandler('rag_sync', async ({ job }) => {
      const seq = Number(job.payload.seq ?? 0)
      runs.push(seq)
      if (seq === 1) await firstGate
      return { seq }
    })

    // 1. Enqueue seq=1, claim & start running
    const j1 = await jobs.enqueue({ kind: 'rag_sync', dedupeKey: 'rag_sync:personal', payload: { seq: 1 } })
    assert.equal(j1.status, 'queued')
    // Duplicate enqueue while queued coalesces to same row
    const j1Dup = await jobs.enqueue({ kind: 'rag_sync', dedupeKey: 'rag_sync:personal', payload: { seq: 99 } })
    assert.equal(j1Dup.id, j1.id)

    const runningPromise = jobs.drainOnce()
    // Wait a tick for j1 to enter handler
    await new Promise(r => setTimeout(r, 30))

    // 2. While j1 is RUNNING, enqueue a second rag_sync:personal -> MUST queue (NOT be dropped!)
    const j2 = await jobs.enqueue({ kind: 'rag_sync', dedupeKey: 'rag_sync:personal', payload: { seq: 2 } })
    assert.notEqual(j2.id, j1.id)
    assert.equal(j2.status, 'queued')

    // Another worker claim while j1 is still running MUST NOT claim j2 (same dedupe_key mutual exclusion)
    const blockedClaim = await jobs.claimNext()
    assert.equal(blockedClaim, null)

    // Finish j1 -> now j2 can be drained
    releaseFirst()
    assert.equal(await runningPromise, true)
    assert.equal(await jobs.drainOnce(), true)
    assert.deepEqual(runs, [1, 2])
    assert.ok(events.some(e => e.type === 'job_updated'))

    // 3. Failing handler -> backoff requeue -> dead-letter failed -> manual retryJob
    let failCount = 0
    jobs.registerHandler('flaky', async () => {
      failCount += 1
      throw new Error(`boom #${failCount}`)
    })
    const jf = await jobs.enqueue({ kind: 'flaky', maxAttempts: 2 })
    assert.equal(await jobs.drainOnce(), true)
    const [after1] = await db.select().from(schema.backgroundJobs).where(eq(schema.backgroundJobs.id, jf.id))
    assert.equal(after1!.status, 'queued')
    assert.equal(after1!.attempts, 1)
    assert.ok(after1!.lastError?.includes('boom #1'))

    // Fast-forward run_after for deterministic 2nd attempt
    await db.update(schema.backgroundJobs).set({ runAfter: new Date(Date.now() - 1000) }).where(eq(schema.backgroundJobs.id, jf.id))
    assert.equal(await jobs.drainOnce(), true)
    const [after2] = await db.select().from(schema.backgroundJobs).where(eq(schema.backgroundJobs.id, jf.id))
    assert.equal(after2!.status, 'failed')
    assert.equal(after2!.attempts, 2)

    // Manual retry resets to queued
    const retried = await jobs.retryJob(jf.id)
    assert.equal(retried.status, 'queued')
    assert.equal(retried.attempts, 0)
    // Retrying a queued job throws 409
    await assert.rejects(() => jobs.retryJob(jf.id), ConflictException)
    await assert.rejects(() => jobs.retryJob('bad-uuid'), BadRequestException)

    // Summary counts
    const summary = await jobs.listSummary(10)
    assert.equal(summary.counts.done, 2)
    assert.equal(summary.counts.queued, 1)
  } finally {
    await client.close()
  }
})

test('BackgroundJobsService: stale lease recovery, cancel guard against overwrite, and penalty-free graceful shutdown release', async () => {
  const { client, db, jobs } = await setupDb()
  try {
    // 1. Stale lease recovery
    const [staleRow] = await db.insert(schema.backgroundJobs).values({
      kind: 'rag_sync',
      status: 'running',
      attempts: 1,
      maxAttempts: 3,
      lockedBy: 'dead-worker',
      lockedAt: new Date(Date.now() - 120_000),
      leaseExpiresAt: new Date(Date.now() - 60_000),
    }).returning()
    const recovered = await jobs.recoverExpiredLeases()
    assert.equal(recovered, 1)
    const [freshStale] = await db.select().from(schema.backgroundJobs).where(eq(schema.backgroundJobs.id, staleRow!.id))
    assert.equal(freshStale!.status, 'queued')

    // 2. Cancel running job aborts signal & worker does NOT overwrite 'cancelled' back to 'done'
    let cancelSignalAborted = false
    let releaseCancelJob!: () => void
    const cancelGate = new Promise<void>(r => { releaseCancelJob = r })
    jobs.registerHandler('cancellable', async ({ signal }) => {
      signal.addEventListener('abort', () => {
        cancelSignalAborted = true
        releaseCancelJob()
      })
      await cancelGate
      return { finished: true }
    })
    const jc = await jobs.enqueue({ kind: 'cancellable' })
    const pCancel = jobs.drainOnce()
    await new Promise(r => setTimeout(r, 30))
    const cancelled = await jobs.cancelJob(jc.id)
    assert.equal(cancelled.status, 'cancelled')
    await pCancel
    assert.equal(cancelSignalAborted, true)
    const [afterCancel] = await db.select().from(schema.backgroundJobs).where(eq(schema.backgroundJobs.id, jc.id))
    assert.equal(afterCancel!.status, 'cancelled')

    // 3. Graceful shutdown releases running job back to queued WITHOUT attempt penalty
    let shutdownAborted = false
    jobs.registerHandler('slow_shutdown', async ({ signal }) => {
      await new Promise<void>((resolve, reject) => {
        signal.addEventListener('abort', () => {
          shutdownAborted = true
          reject(new Error('aborted'))
        })
      })
    })
    const js = await jobs.enqueue({ kind: 'slow_shutdown', maxAttempts: 3 })
    const pSlow = jobs.drainOnce()
    await new Promise(r => setTimeout(r, 30))
    await jobs.onModuleDestroy()
    await pSlow
    assert.equal(shutdownAborted, true)
    const [afterShutdown] = await db.select().from(schema.backgroundJobs).where(eq(schema.backgroundJobs.id, js.id))
    assert.equal(afterShutdown!.status, 'queued')
    assert.equal(afterShutdown!.attempts, 0)
    assert.equal(afterShutdown!.lockedBy, null)
  } finally {
    await client.close()
  }
})

test('ConversationTurnLock.onModuleDestroy aborts active turns, waits for release, rejects new locks, and suppresses releaseListeners', async () => {
  const lock = new ConversationTurnLock()
  let listenerFired = false
  lock.onRelease(() => { listenerFired = true })

  const ac = new AbortController()
  const release = lock.tryAcquire('conv-1', { turnId: 't1', source: 'user', abortController: ac })
  assert.ok(release)
  ac.signal.addEventListener('abort', () => {
    setTimeout(() => release!(), 10)
  })

  await lock.onModuleDestroy()
  assert.equal(ac.signal.aborted, true)
  assert.equal(lock.activeCount(), 0)
  assert.equal(listenerFired, false)
  assert.equal(lock.tryAcquire('conv-2'), null)
})

test('M5-C P0 regressions: dedupe_key running->queued transitions cancel superseded job instead of 23505 deadlock (retry, lease recovery, shutdown) + SSE 503', async () => {
  const { client, db, jobs } = await setupDb()
  try {
    // 1. Failing running job with queued successor of same dedupe_key -> marks running job cancelled, successor runs cleanly
    let releaseFail!: () => void
    const failGate = new Promise<void>(r => { releaseFail = r })
    let ranSuccessor = false
    jobs.registerHandler('dedupe_fail', async ({ job }) => {
      if (job.payload.seq === 1) {
        await failGate
        throw new Error('transient failure on job 1')
      }
      ranSuccessor = true
      return { ok: true }
    })
    const jA = await jobs.enqueue({ kind: 'dedupe_fail', dedupeKey: 'k-retry', payload: { seq: 1 }, maxAttempts: 3 })
    const pA = jobs.drainOnce()
    await new Promise(r => setTimeout(r, 25))
    const jB = await jobs.enqueue({ kind: 'dedupe_fail', dedupeKey: 'k-retry', payload: { seq: 2 }, maxAttempts: 3 })
    assert.notEqual(jB.id, jA.id)
    releaseFail()
    await pA

    const [aAfter] = await db.select().from(schema.backgroundJobs).where(eq(schema.backgroundJobs.id, jA.id))
    assert.equal(aAfter!.status, 'cancelled')
    assert.equal(await jobs.drainOnce(), true)
    assert.equal(ranSuccessor, true)

    // 2. Lease recovery with queued successor + exhausted dead-letter row -> NO 23505 abort
    const [expSuperseded] = await db.insert(schema.backgroundJobs).values({
      kind: 'rag_sync',
      dedupeKey: 'k-lease',
      status: 'running',
      attempts: 1,
      maxAttempts: 3,
      lockedBy: 'dead-1',
      lockedAt: new Date(Date.now() - 120_000),
      leaseExpiresAt: new Date(Date.now() - 60_000),
    }).returning()
    const [queuedSucc] = await db.insert(schema.backgroundJobs).values({
      kind: 'rag_sync',
      dedupeKey: 'k-lease',
      status: 'queued',
      attempts: 0,
      maxAttempts: 3,
    }).returning()
    const [expDead] = await db.insert(schema.backgroundJobs).values({
      kind: 'rag_sync',
      status: 'running',
      attempts: 3,
      maxAttempts: 3,
      lockedBy: 'dead-2',
      lockedAt: new Date(Date.now() - 120_000),
      leaseExpiresAt: new Date(Date.now() - 60_000),
    }).returning()

    const recCount = await jobs.recoverExpiredLeases()
    assert.equal(recCount, 2)
    const [afterExpSup] = await db.select().from(schema.backgroundJobs).where(eq(schema.backgroundJobs.id, expSuperseded!.id))
    const [afterExpDead] = await db.select().from(schema.backgroundJobs).where(eq(schema.backgroundJobs.id, expDead!.id))
    assert.equal(afterExpSup!.status, 'cancelled')
    assert.equal(afterExpDead!.status, 'failed')

    // retryJob on cancelled expSuperseded hits 23505 (queuedSucc already queued) -> ConflictException
    await assert.rejects(() => jobs.retryJob(expSuperseded!.id), ConflictException)
    assert.equal(queuedSucc!.status, 'queued')

    // 3. Shutdown release when running job has queued successor -> marks running job cancelled (no 23505), rejects new enqueue
    jobs.registerHandler('dedupe_shutdown', async ({ signal }) => {
      await new Promise<void>((_res, rej) => {
        signal.addEventListener('abort', () => rej(new Error('shutdown')))
      })
    })
    const js1 = await jobs.enqueue({ kind: 'dedupe_shutdown', dedupeKey: 'k-shut', payload: { seq: 1 } })
    const pShut = jobs.drainOnce()
    await new Promise(r => setTimeout(r, 25))
    const js2 = await jobs.enqueue({ kind: 'dedupe_shutdown', dedupeKey: 'k-shut', payload: { seq: 2 } })
    await jobs.onModuleDestroy()
    await pShut
    const [js1After] = await db.select().from(schema.backgroundJobs).where(eq(schema.backgroundJobs.id, js1.id))
    const [js2After] = await db.select().from(schema.backgroundJobs).where(eq(schema.backgroundJobs.id, js2.id))
    assert.equal(js1After!.status, 'cancelled')
    assert.equal(js2After!.status, 'queued')
    await assert.rejects(() => jobs.enqueue({ kind: 'dedupe_shutdown' }), ConflictException)

    // 4. ConversationEventBus rejects SSE subscribe with 503 after onModuleDestroy
    const bus = new ConversationEventBus()
    bus.onModuleDestroy()
    let statusCode = 0
    let ended = false
    const fakeRes = {
      writableEnded: false,
      status(code: number) { statusCode = code; return this },
      end() { ended = true; this.writableEnded = true },
    }
    bus.subscribeSse('conv-1', fakeRes as never)
    assert.equal(statusCode, 503)
    assert.equal(ended, true)
    assert.equal(bus.subscriberCount(), 0)
  } finally {
    await client.close()
  }
})
