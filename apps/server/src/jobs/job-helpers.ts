import type { BackgroundJobDto, BackgroundJobStatus } from '@atelier/shared'
import type { backgroundJobs } from '../database/schema.js'

export interface EnqueueJobInput {
  kind: string
  payload?: Record<string, unknown>
  dedupeKey?: string
  priority?: number
  delayMs?: number
  maxAttempts?: number
}

export interface BackgroundJobContext {
  job: BackgroundJobDto
  signal: AbortSignal
  heartbeat: () => Promise<void>
}

export type BackgroundJobHandler = (
  ctx: BackgroundJobContext,
) => Promise<Record<string, unknown> | void>

export function isAutoWorkerEnabled(): boolean {
  const flag = process.env.ATELIER_JOBS_WORKER?.trim()
  if (flag === '1') return true
  if (flag === '0') return false
  if (process.env.NODE_ENV === 'test' || Boolean(process.env.NODE_TEST_CONTEXT)) {
    return false
  }
  return true
}

/**
 * Normalize PG/PGlite timestamp values to ISO-8601 strings.
 * PGlite `db.execute` returns ISO strings while `node-postgres` returns JS `Date` instances.
 */
export function toIsoString(value: unknown): string | null {
  if (value === null || value === undefined) return null
  if (value instanceof Date) return Number.isNaN(value.getTime()) ? null : value.toISOString()
  if (typeof value === 'string' && value.trim() !== '') {
    const parsed = new Date(value)
    return Number.isNaN(parsed.getTime()) ? value : parsed.toISOString()
  }
  return null
}

export function extractRows<T = Record<string, unknown>>(result: unknown): T[] {
  if (Array.isArray(result)) return result as T[]
  if (result && typeof result === 'object' && Array.isArray((result as { rows?: unknown[] }).rows)) {
    return (result as { rows: T[] }).rows
  }
  return []
}

function asObject(value: unknown): Record<string, unknown> {
  if (value && typeof value === 'object' && !Array.isArray(value)) {
    return value as Record<string, unknown>
  }
  if (typeof value === 'string') {
    try {
      const parsed: unknown = JSON.parse(value)
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
        return parsed as Record<string, unknown>
      }
    } catch {
      // ignore malformed JSON
    }
  }
  return {}
}

export function schemaRowToJobDto(row: typeof backgroundJobs.$inferSelect): BackgroundJobDto {
  return {
    id: row.id,
    kind: row.kind,
    dedupeKey: row.dedupeKey ?? null,
    status: row.status,
    payload: asObject(row.payload),
    priority: row.priority,
    attempts: row.attempts,
    maxAttempts: row.maxAttempts,
    runAfter: toIsoString(row.runAfter) ?? new Date(0).toISOString(),
    lockedBy: row.lockedBy ?? null,
    lockedAt: toIsoString(row.lockedAt),
    leaseExpiresAt: toIsoString(row.leaseExpiresAt),
    lastError: row.lastError ?? null,
    result: row.result ? asObject(row.result) : null,
    createdAt: toIsoString(row.createdAt) ?? new Date(0).toISOString(),
    updatedAt: toIsoString(row.updatedAt) ?? new Date(0).toISOString(),
    finishedAt: toIsoString(row.finishedAt),
  }
}

export function rawRowToJobDto(row: Record<string, unknown>): BackgroundJobDto {
  return {
    id: String(row.id ?? ''),
    kind: String(row.kind ?? ''),
    dedupeKey: typeof row.dedupe_key === 'string' ? row.dedupe_key : null,
    status: String(row.status ?? 'queued') as BackgroundJobStatus,
    payload: asObject(row.payload),
    priority: Number(row.priority ?? 0),
    attempts: Number(row.attempts ?? 0),
    maxAttempts: Number(row.max_attempts ?? 3),
    runAfter: toIsoString(row.run_after) ?? new Date(0).toISOString(),
    lockedBy: typeof row.locked_by === 'string' ? row.locked_by : null,
    lockedAt: toIsoString(row.locked_at),
    leaseExpiresAt: toIsoString(row.lease_expires_at),
    lastError: typeof row.last_error === 'string' ? row.last_error : null,
    result: row.result !== null && row.result !== undefined ? asObject(row.result) : null,
    createdAt: toIsoString(row.created_at) ?? new Date(0).toISOString(),
    updatedAt: toIsoString(row.updated_at) ?? new Date(0).toISOString(),
    finishedAt: toIsoString(row.finished_at),
  }
}

export function computeBackoffMs(attempts: number): number {
  const exp = Math.max(0, attempts - 1)
  return Math.min(60_000, 2000 * (2 ** exp))
}

export function isPgUniqueViolation(err: unknown): boolean {
  if (!err || typeof err !== 'object') return false
  const e = err as { code?: unknown; cause?: { code?: unknown } }
  return e.code === '23505' || e.cause?.code === '23505'
}
