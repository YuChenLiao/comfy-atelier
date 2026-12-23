import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import type { GenerationRunDto, RunState, RunStatusDto } from '@atelier/shared'
import { api, ApiError } from '../../api/client.js'
import { nextPollDelayMs, RUN_POLL_STOP_STATES } from './run-poll-policy.js'

const INITIAL_POLL_GRACE_MS = 400
const MAX_POLL_CONCURRENCY = 4

export function canApplyClientRunState(current: RunState, next: RunState): boolean {
  if (current === next) return true
  if (current === 'done') return false
  if (current === 'failed' || current === 'cancelled') return next === 'done'
  if (current === 'running' && next === 'queued') return false
  // current is 'queued', 'running' (non-queued next, incl. timeout/restart -> unknown), or 'unknown'
  return true
}

export function mergeStatusMonotonic(
  prev: RunStatusDto | undefined,
  incoming: RunStatusDto,
  authoritativeStarred?: boolean,
): RunStatusDto {
  const nextState = prev && !canApplyClientRunState(prev.state, incoming.state)
    ? prev.state
    : incoming.state
  const keepPrevArtifacts = nextState === 'done'
    && (!incoming.artifacts || incoming.artifacts.length === 0)
    && prev?.artifacts
    && prev.artifacts.length > 0

  return {
    ...(prev ?? {}),
    ...incoming,
    state: nextState,
    previewSeq: nextState === 'done' || nextState === 'failed' || nextState === 'cancelled'
      ? undefined
      : incoming.previewSeq,
    starred: authoritativeStarred ?? prev?.starred ?? incoming.starred ?? false,
    workflowId: incoming.workflowId ?? prev?.workflowId,
    vars: incoming.vars && Object.keys(incoming.vars).length > 0 ? incoming.vars : prev?.vars,
    artifacts: keepPrevArtifacts
      ? prev!.artifacts
      : (incoming.artifacts && incoming.artifacts.length > 0 ? incoming.artifacts : prev?.artifacts),
    error: nextState === 'done' ? undefined : (incoming.error ?? prev?.error),
  }
}

export function toRunStatus(run: GenerationRunDto): RunStatusDto {
  return {
    promptId: run.promptId,
    state: run.state,
    ...(run.queuePosition !== undefined ? { queuePosition: run.queuePosition } : {}),
    ...(run.progress !== undefined ? { progress: run.progress } : {}),
    ...(run.previewSeq !== undefined ? { previewSeq: run.previewSeq } : {}),
    artifacts: run.artifacts,
    error: run.error ?? undefined,
    starred: run.starred,
    workflowId: run.workflowId,
    vars: run.vars,
  }
}

export interface UseBatchRunStatusesOptions {
  promptIds: readonly string[]
  runsByPromptId: ReadonlyMap<string, GenerationRunDto>
  liveStatusByPromptId?: ReadonlyMap<string, RunStatusDto>
  sseConnected?: boolean
  onStarToggle: (promptId: string, starred: boolean) => Promise<boolean> | boolean | void
}

export interface UseBatchRunStatusesReturn {
  statusByPromptId: Map<string, RunStatusDto>
  pollErrors: Map<string, string>
  notFoundIds: Set<string>
  cancellingIds: Set<string>
  recheckingIds: Set<string>
  isCancellingAll: boolean
  pollStalled: boolean
  retryPoll: () => void
  cancelRun: (promptId: string) => Promise<void>
  cancelAllActive: () => Promise<void>
  recheckRun: (promptId: string) => Promise<void>
  toggleStar: (promptId: string) => Promise<boolean>
}

export function useBatchRunStatuses({
  promptIds,
  runsByPromptId,
  liveStatusByPromptId,
  sseConnected,
  onStarToggle,
}: UseBatchRunStatusesOptions): UseBatchRunStatusesReturn {
  const [polledByPromptId, setPolledByPromptId] = useState<Map<string, RunStatusDto>>(() => new Map())
  const [optimisticStars, setOptimisticStars] = useState<Map<string, boolean>>(() => new Map())
  const [pollErrors, setPollErrors] = useState<Map<string, string>>(() => new Map())
  const [notFoundIds, setNotFoundIds] = useState<Set<string>>(() => new Set())
  const [cancellingIds, setCancellingIds] = useState<Set<string>>(() => new Set())
  const [recheckingIds, setRecheckingIds] = useState<Set<string>>(() => new Set())
  const [isCancellingAll, setIsCancellingAll] = useState(false)
  const [pollStalled, setPollStalled] = useState(false)
  const [pollEpoch, setPollEpoch] = useState(0)

  const stablePromptIdsRef = useRef<readonly string[]>(promptIds)
  if (
    stablePromptIdsRef.current.length !== promptIds.length
    || stablePromptIdsRef.current.some((id, i) => id !== promptIds[i])
  ) {
    stablePromptIdsRef.current = [...promptIds]
  }
  const stablePromptIds = stablePromptIdsRef.current

  // Clear stale fallback poll snapshots when SSE connects/reconnects
  useEffect(() => {
    if (!sseConnected) return
    setPolledByPromptId(prev => (prev.size === 0 ? prev : new Map()))
    setPollStalled(false)
  }, [sseConnected])

  // Clear optimistic override once runsByPromptId catches up to that value
  useEffect(() => {
    setOptimisticStars(prev => {
      if (prev.size === 0) return prev
      let changed = false
      const next = new Map(prev)
      for (const [pid, star] of prev) {
        if (runsByPromptId.get(pid)?.starred === star) {
          next.delete(pid)
          changed = true
        }
      }
      return changed ? next : prev
    })
  }, [runsByPromptId])

  const statusByPromptId = useMemo(() => {
    const out = new Map<string, RunStatusDto>()
    for (const pid of stablePromptIds) {
      const dbRun = runsByPromptId.get(pid)
      const live = liveStatusByPromptId?.get(pid)
      const polled = polledByPromptId.get(pid)
      const authoritativeStar = optimisticStars.has(pid)
        ? optimisticStars.get(pid)
        : dbRun?.starred

      let merged: RunStatusDto = dbRun
        ? toRunStatus(dbRun)
        : { promptId: pid, state: 'queued', starred: authoritativeStar ?? false }

      if (sseConnected) {
        if (live) merged = mergeStatusMonotonic(merged, live, authoritativeStar)
        const shouldBackfillDoneArtifacts = merged.state === 'done'
          && (!merged.artifacts || merged.artifacts.length === 0)
          && Boolean(polled?.artifacts?.length)
        if (
          polled
          && (
            !live
            || shouldBackfillDoneArtifacts
            || (polled.state !== merged.state && canApplyClientRunState(merged.state, polled.state))
          )
        ) {
          merged = mergeStatusMonotonic(merged, polled, authoritativeStar)
        }
      } else {
        // When SSE is disconnected, frozen pre-disconnect liveStatus must yield to fresher fallback polls
        if (live) merged = mergeStatusMonotonic(merged, live, authoritativeStar)
        if (polled) merged = mergeStatusMonotonic(merged, polled, authoritativeStar)
      }
      if (authoritativeStar !== undefined) merged.starred = authoritativeStar
      out.set(pid, merged)
    }
    return out
  }, [stablePromptIds, sseConnected, runsByPromptId, liveStatusByPromptId, polledByPromptId, optimisticStars])

  const statusRef = useRef(statusByPromptId)
  statusRef.current = statusByPromptId
  const notFoundRef = useRef(notFoundIds)
  notFoundRef.current = notFoundIds

  // Coordinated fallback polling when SSE is disconnected
  useEffect(() => {
    if (sseConnected || stablePromptIds.length === 0) return

    let disposed = false
    let timer: ReturnType<typeof setTimeout> | undefined
    let consecutiveNetErrors = 0
    const ac = new AbortController()

    const pollTick = async (): Promise<void> => {
      if (disposed || ac.signal.aborted) return
      const activeIds = stablePromptIds.filter(pid => {
        if (notFoundRef.current.has(pid)) return false
        const st = statusRef.current.get(pid)?.state ?? 'queued'
        return !RUN_POLL_STOP_STATES.has(st)
      })
      if (activeIds.length === 0) return

      let hadNetworkError = false
      let anySuccess = false

      for (let i = 0; i < activeIds.length; i += MAX_POLL_CONCURRENCY) {
        if (disposed || ac.signal.aborted) return
        const chunk = activeIds.slice(i, i + MAX_POLL_CONCURRENCY)
        await Promise.all(
          chunk.map(async pid => {
            try {
              const next = await api.getRunStatus(pid, ac.signal)
              if (disposed || ac.signal.aborted) return
              anySuccess = true
              setPollErrors(prev => {
                if (!prev.has(pid)) return prev
                const copy = new Map(prev)
                copy.delete(pid)
                return copy
              })
              setPolledByPromptId(prev => {
                const copy = new Map(prev)
                copy.set(pid, mergeStatusMonotonic(prev.get(pid), next))
                return copy
              })
            } catch (err) {
              if (disposed || ac.signal.aborted) return
              if (err instanceof ApiError && err.status === 404) {
                setNotFoundIds(prev => (prev.has(pid) ? prev : new Set(prev).add(pid)))
                setPollErrors(prev => new Map(prev).set(pid, '运行记录不存在或已被清理'))
                return
              }
              hadNetworkError = true
            }
          }),
        )
      }

      if (disposed || ac.signal.aborted) return
      if (anySuccess) consecutiveNetErrors = 0
      else if (hadNetworkError) consecutiveNetErrors += 1

      const stillActive = stablePromptIds.some(pid => {
        if (notFoundRef.current.has(pid)) return false
        const st = statusRef.current.get(pid)?.state ?? 'queued'
        return !RUN_POLL_STOP_STATES.has(st)
      })
      if (!stillActive) return

      const delay = nextPollDelayMs(consecutiveNetErrors)
      if (delay !== null) {
        timer = setTimeout(() => void pollTick(), delay)
      } else {
        setPollStalled(true)
      }
    }

    timer = setTimeout(() => void pollTick(), INITIAL_POLL_GRACE_MS)

    return () => {
      disposed = true
      ac.abort()
      if (timer) clearTimeout(timer)
    }
  }, [stablePromptIds, sseConnected, pollEpoch])

  const cancelRun = useCallback(async (promptId: string): Promise<void> => {
    setCancellingIds(prev => new Set(prev).add(promptId))
    try {
      const next = await api.cancelRun(promptId)
      setPolledByPromptId(prev => new Map(prev).set(promptId, mergeStatusMonotonic(prev.get(promptId), next)))
      setPollErrors(prev => {
        if (!prev.has(promptId)) return prev
        const copy = new Map(prev)
        copy.delete(promptId)
        return copy
      })
    } catch (err) {
      setPollErrors(prev => new Map(prev).set(promptId, err instanceof Error ? err.message : '取消任务失败'))
    } finally {
      setCancellingIds(prev => {
        if (!prev.has(promptId)) return prev
        const copy = new Set(prev)
        copy.delete(promptId)
        return copy
      })
    }
  }, [])

  const cancelAllActive = useCallback(async (): Promise<void> => {
    const queued: string[] = []
    const running: string[] = []
    for (const pid of stablePromptIds) {
      if (notFoundRef.current.has(pid)) continue
      const st = statusRef.current.get(pid)?.state
      if (st === 'queued') queued.push(pid)
      else if (st === 'running') running.push(pid)
    }
    if (queued.length === 0 && running.length === 0) return

    setIsCancellingAll(true)
    try {
      // Cancel queued items in reverse order BEFORE running items so ComfyUI doesn't pop the next queued item
      if (queued.length > 0) {
        await Promise.allSettled([...queued].reverse().map(pid => cancelRun(pid)))
      }
      if (running.length > 0) {
        await Promise.allSettled(running.map(pid => cancelRun(pid)))
      }
    } finally {
      setIsCancellingAll(false)
    }
  }, [stablePromptIds, cancelRun])

  const recheckRun = useCallback(async (promptId: string): Promise<void> => {
    setRecheckingIds(prev => new Set(prev).add(promptId))
    try {
      const next = await api.recheckRun(promptId)
      setNotFoundIds(prev => {
        if (!prev.has(promptId)) return prev
        const copy = new Set(prev)
        copy.delete(promptId)
        return copy
      })
      setPollErrors(prev => {
        if (!prev.has(promptId)) return prev
        const copy = new Map(prev)
        copy.delete(promptId)
        return copy
      })
      setPolledByPromptId(prev => new Map(prev).set(promptId, next))
      if (!RUN_POLL_STOP_STATES.has(next.state)) {
        setPollStalled(false)
        setPollEpoch(v => v + 1)
      }
    } catch (err) {
      if (err instanceof ApiError && err.status === 404) {
        setNotFoundIds(prev => new Set(prev).add(promptId))
        setPollErrors(prev => new Map(prev).set(promptId, '运行记录不存在或已被清理'))
      } else {
        setPollErrors(prev => new Map(prev).set(promptId, err instanceof Error ? err.message : '重新核对失败'))
      }
    } finally {
      setRecheckingIds(prev => {
        if (!prev.has(promptId)) return prev
        const copy = new Set(prev)
        copy.delete(promptId)
        return copy
      })
    }
  }, [])

  const retryPoll = useCallback((): void => {
    setPollStalled(false)
    setPollEpoch(v => v + 1)
  }, [])

  const toggleStar = useCallback(async (promptId: string): Promise<boolean> => {
    const current = Boolean(statusRef.current.get(promptId)?.starred)
    const nextStar = !current
    setOptimisticStars(prev => new Map(prev).set(promptId, nextStar))
    try {
      const res = await onStarToggle(promptId, nextStar)
      if (res === false) {
        setOptimisticStars(prev => {
          if (prev.get(promptId) !== nextStar) return prev
          const copy = new Map(prev)
          copy.delete(promptId)
          return copy
        })
        return false
      }
      return true
    } catch {
      setOptimisticStars(prev => {
        if (prev.get(promptId) !== nextStar) return prev
        const copy = new Map(prev)
        copy.delete(promptId)
        return copy
      })
      return false
    }
  }, [onStarToggle])

  return {
    statusByPromptId,
    pollErrors,
    notFoundIds,
    cancellingIds,
    recheckingIds,
    isCancellingAll,
    pollStalled,
    retryPoll,
    cancelRun,
    cancelAllActive,
    recheckRun,
    toggleStar,
  }
}
