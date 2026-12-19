import type { GenerationRunDto, RunState } from '@atelier/shared'

export const RUN_POLL_STOP_STATES = new Set<RunState>(['done', 'failed', 'cancelled', 'unknown'])

const ERROR_BACKOFF_MS = [2000, 4000, 8000, 15000] as const

export function nextPollDelayMs(consecutiveErrors: number): number | null {
  if (consecutiveErrors <= 0) return 1500
  if (consecutiveErrors > ERROR_BACKOFF_MS.length) return null
  return ERROR_BACKOFF_MS[consecutiveErrors - 1]!
}

export function shouldAutoPollInitial(initialRun?: GenerationRunDto): boolean {
  if (!initialRun) return true
  if (initialRun.state === 'failed' || initialRun.state === 'cancelled' || initialRun.state === 'unknown') {
    return false
  }
  if (initialRun.state === 'done') {
    return (initialRun.artifacts?.length ?? 0) === 0
  }
  return true
}
