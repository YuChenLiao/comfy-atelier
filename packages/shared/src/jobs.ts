export type BackgroundJobStatus = 'queued' | 'running' | 'done' | 'failed' | 'cancelled'

export interface BackgroundJobDto {
  id: string
  kind: string
  dedupeKey: string | null
  status: BackgroundJobStatus
  payload: Record<string, unknown>
  priority: number
  attempts: number
  maxAttempts: number
  runAfter: string
  lockedBy: string | null
  lockedAt: string | null
  leaseExpiresAt: string | null
  lastError: string | null
  result: Record<string, unknown> | null
  createdAt: string
  updatedAt: string
  finishedAt: string | null
}

export interface BackgroundJobsCountsDto {
  queued: number
  running: number
  done: number
  failed: number
  cancelled: number
}

export interface BackgroundJobsListResponse {
  counts: BackgroundJobsCountsDto
  jobs: BackgroundJobDto[]
}
