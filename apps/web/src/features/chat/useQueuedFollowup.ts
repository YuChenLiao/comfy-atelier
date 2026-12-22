import { useCallback, useEffect, useRef, useState } from 'react'
import type { AssetItemDto, RegionEditInput } from '@atelier/shared'
import type { MaterialRefSelection } from '../materials/index.js'
import type { RegionEditDraft } from '../runs/index.js'
import type { AttachedMediaItem } from './ComposerRefChips.js'

export interface MaterialRefPayload {
  ref: string
  kind?: 'entry' | 'collection'
  slot?: string
}

export type QueuePauseReason = 'manual_stop' | 'dispatch_failed'

export const MAX_QUEUED_FOLLOWUPS = 5
const STEER_RETRY_DELAY_MS = 200
const STEER_MAX_RETRIES = 2

export interface QueuedDraftInput {
  text: string
  attachments: AttachedMediaItem[]
  assetRefs?: AssetItemDto[]
  materialRefs?: MaterialRefSelection[]
  regionEdits?: RegionEditDraft[]
  assetIds?: string[]
  materialPayloads?: MaterialRefPayload[]
  regionPayloads?: RegionEditInput[]
}

export interface QueuedMessageDraft extends QueuedDraftInput {
  id: string
  conversationId: string
  createdAt: number
  steerPriority?: boolean
}

export function buildQueuedDraftInput(args: {
  text: string
  attachments: AttachedMediaItem[]
  assetRefs: AssetItemDto[]
  materialRefs: MaterialRefSelection[]
  regionEdits: RegionEditDraft[]
}): QueuedDraftInput {
  const assetIds = args.assetRefs.map(a => a.id)
  const materialPayloads: MaterialRefPayload[] = args.materialRefs.map(m => ({
    ref: m.ref,
    kind: m.kind,
    ...(m.slot ? { slot: m.slot } : {}),
  }))
  const regionPayloads: RegionEditInput[] = args.regionEdits.map(r => ({
    ...(r.baseAssetId ? { baseAssetId: r.baseAssetId } : {}),
    ...(r.basePromptId ? { basePromptId: r.basePromptId } : {}),
    ...(r.baseArtifactIndex !== undefined ? { baseArtifactIndex: r.baseArtifactIndex } : {}),
    ...(r.baseUploadId ? { baseUploadId: r.baseUploadId } : {}),
    ...(r.maskUploadId ? { maskUploadId: r.maskUploadId } : {}),
    annotatedUploadId: r.annotatedUploadId,
    mode: r.mode,
    maskCoverage: r.maskCoverage,
    bboxes: r.bboxes,
  }))
  return {
    text: args.text.trim(),
    attachments: args.attachments,
    assetRefs: args.assetRefs,
    materialRefs: args.materialRefs,
    regionEdits: args.regionEdits,
    assetIds: assetIds.length > 0 ? assetIds : undefined,
    materialPayloads: materialPayloads.length > 0 ? materialPayloads : undefined,
    regionPayloads: regionPayloads.length > 0 ? regionPayloads : undefined,
  }
}

interface UseQueuedFollowupOptions {
  activeConversationId: string | null
  isStreaming: boolean
  isBusy: boolean
  hasPendingInteraction: boolean
  onDispatch: (draft: QueuedMessageDraft) => Promise<boolean> | boolean
}

function makeDraftId(): string {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return crypto.randomUUID()
  }
  return `q-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`
}

export function useQueuedFollowup({
  activeConversationId,
  isStreaming,
  isBusy,
  hasPendingInteraction,
  onDispatch,
}: UseQueuedFollowupOptions) {
  const [queuesByConv, setQueuesByConv] = useState<Record<string, QueuedMessageDraft[]>>({})
  const [pauseReasonByConv, setPauseReasonByConv] = useState<Record<string, QueuePauseReason | null>>({})
  const [dispatchTick, setDispatchTick] = useState(0)

  const queuesRef = useRef(queuesByConv)
  queuesRef.current = queuesByConv
  const activeIdRef = useRef(activeConversationId)
  activeIdRef.current = activeConversationId
  const onDispatchRef = useRef(onDispatch)
  onDispatchRef.current = onDispatch
  const dispatchingConvRef = useRef<Set<string>>(new Set())
  const convGenRef = useRef<Map<string, number>>(new Map())
  const retryTimersRef = useRef<Set<ReturnType<typeof setTimeout>>>(new Set())

  useEffect(() => () => {
    for (const timer of retryTimersRef.current) clearTimeout(timer)
    retryTimersRef.current.clear()
  }, [])

  const restoreOnFailure = useCallback((convId: string, gen: number, draft: QueuedMessageDraft) => {
    if ((convGenRef.current.get(convId) ?? 0) !== gen) return
    const current = queuesRef.current[convId] ?? []
    if (!current.some(item => item.id === draft.id)) {
      const nextList = [draft, ...current]
      queuesRef.current = { ...queuesRef.current, [convId]: nextList }
      setQueuesByConv(prev => {
        const list = prev[convId] ?? []
        if (list.some(item => item.id === draft.id)) return prev
        return { ...prev, [convId]: [draft, ...list] }
      })
    }
    setPauseReasonByConv(prev => ({ ...prev, [convId]: 'dispatch_failed' }))
  }, [])

  const dispatchDraft = useCallback((convId: string, draft: QueuedMessageDraft, retriesLeft = 0) => {
    if (dispatchingConvRef.current.has(convId)) return
    const gen = convGenRef.current.get(convId) ?? 0
    dispatchingConvRef.current.add(convId)
    let retrying = false

    const finish = (): void => {
      dispatchingConvRef.current.delete(convId)
      setDispatchTick(t => t + 1)
    }

    const scheduleRetryOrRestore = (): void => {
      if (retriesLeft > 0 && (convGenRef.current.get(convId) ?? 0) === gen && activeIdRef.current === convId) {
        retrying = true
        const timer = setTimeout(() => {
          retryTimersRef.current.delete(timer)
          dispatchingConvRef.current.delete(convId)
          if ((convGenRef.current.get(convId) ?? 0) !== gen || activeIdRef.current !== convId) {
            restoreOnFailure(convId, gen, draft)
            setDispatchTick(t => t + 1)
            return
          }
          dispatchDraft(convId, draft, retriesLeft - 1)
        }, STEER_RETRY_DELAY_MS)
        retryTimersRef.current.add(timer)
        return
      }
      restoreOnFailure(convId, gen, draft)
    }

    void Promise.resolve(onDispatchRef.current(draft))
      .then(accepted => {
        if (accepted === false) scheduleRetryOrRestore()
      })
      .catch(() => {
        scheduleRetryOrRestore()
      })
      .finally(() => {
        if (!retrying) finish()
      })
  }, [restoreOnFailure])

  const enqueue = useCallback((input: QueuedDraftInput): boolean => {
    const convId = activeIdRef.current
    if (!convId) return false
    const current = queuesRef.current[convId] ?? []
    if (current.length >= MAX_QUEUED_FOLLOWUPS) return false
    const draft: QueuedMessageDraft = {
      ...input,
      id: makeDraftId(),
      conversationId: convId,
      createdAt: Date.now(),
    }
    const nextList = [...current, draft]
    queuesRef.current = { ...queuesRef.current, [convId]: nextList }
    setQueuesByConv(prev => ({ ...prev, [convId]: [...(prev[convId] ?? []), draft] }))
    setPauseReasonByConv(prev => (prev[convId] ? { ...prev, [convId]: null } : prev))
    return true
  }, [])

  const steerNow = useCallback((input: QueuedDraftInput, onStopCurrent: () => void): boolean => {
    const convId = activeIdRef.current
    if (!convId) return false
    const current = queuesRef.current[convId] ?? []
    if (current.length >= MAX_QUEUED_FOLLOWUPS) return false
    const draft: QueuedMessageDraft = {
      ...input,
      id: makeDraftId(),
      conversationId: convId,
      createdAt: Date.now(),
      steerPriority: true,
    }
    const nextList = [draft, ...current]
    queuesRef.current = { ...queuesRef.current, [convId]: nextList }
    setQueuesByConv(prev => ({ ...prev, [convId]: [draft, ...(prev[convId] ?? [])] }))
    setPauseReasonByConv(prev => (prev[convId] ? { ...prev, [convId]: null } : prev))
    onStopCurrent()
    return true
  }, [])

  const remove = useCallback((id: string): void => {
    const convId = activeIdRef.current
    if (!convId) return
    const current = queuesRef.current[convId] ?? []
    const nextList = current.filter(item => item.id !== id)
    queuesRef.current = { ...queuesRef.current, [convId]: nextList }
    setQueuesByConv(prev => {
      const filtered = (prev[convId] ?? []).filter(item => item.id !== id)
      if (filtered.length === 0) {
        const rest = { ...prev }
        delete rest[convId]
        return rest
      }
      return { ...prev, [convId]: filtered }
    })
    if (nextList.length === 0) {
      setPauseReasonByConv(prev => (prev[convId] ? { ...prev, [convId]: null } : prev))
    }
  }, [])

  const popForEdit = useCallback((id: string): QueuedMessageDraft | null => {
    const convId = activeIdRef.current
    if (!convId) return null
    const current = queuesRef.current[convId] ?? []
    const target = current.find(item => item.id === id) ?? null
    if (!target) return null
    remove(id)
    return target
  }, [remove])

  const sendNow = useCallback((id: string): void => {
    const convId = activeIdRef.current
    if (!convId || isStreaming || isBusy || hasPendingInteraction) return
    if (dispatchingConvRef.current.has(convId)) return
    const current = queuesRef.current[convId] ?? []
    const target = current.find(item => item.id === id)
    if (!target) return
    remove(id)
    setPauseReasonByConv(prev => (prev[convId] ? { ...prev, [convId]: null } : prev))
    dispatchDraft(convId, target, 0)
  }, [isStreaming, isBusy, hasPendingInteraction, remove, dispatchDraft])

  const markManualStop = useCallback((conversationId: string | null): void => {
    if (!conversationId) return
    const current = queuesRef.current[conversationId] ?? []
    if (current.length > 0) {
      setPauseReasonByConv(prev => ({ ...prev, [conversationId]: 'manual_stop' }))
    }
  }, [])

  const clearConversation = useCallback((conversationId: string): void => {
    convGenRef.current.set(conversationId, (convGenRef.current.get(conversationId) ?? 0) + 1)
    const nextRef = { ...queuesRef.current }
    delete nextRef[conversationId]
    queuesRef.current = nextRef
    setQueuesByConv(prev => {
      if (!(conversationId in prev)) return prev
      const rest = { ...prev }
      delete rest[conversationId]
      return rest
    })
    setPauseReasonByConv(prev => {
      if (!(conversationId in prev)) return prev
      const rest = { ...prev }
      delete rest[conversationId]
      return rest
    })
  }, [])

  const queuedItems = activeConversationId ? (queuesByConv[activeConversationId] ?? []) : []
  const pauseReason = activeConversationId ? (pauseReasonByConv[activeConversationId] ?? null) : null
  const isPaused = pauseReason !== null

  useEffect(() => {
    if (!activeConversationId) return
    if (isStreaming || isBusy || hasPendingInteraction || isPaused) return
    if (dispatchingConvRef.current.has(activeConversationId)) return
    const list = queuesRef.current[activeConversationId] ?? []
    const head = list[0]
    if (!head || head.conversationId !== activeConversationId) return

    const rest = list.slice(1)
    queuesRef.current = { ...queuesRef.current, [activeConversationId]: rest }
    setQueuesByConv(prev => {
      const prevList = prev[activeConversationId] ?? []
      const nextList = prevList.filter(item => item.id !== head.id)
      if (nextList.length === 0) {
        const copy = { ...prev }
        delete copy[activeConversationId]
        return copy
      }
      return { ...prev, [activeConversationId]: nextList }
    })
    dispatchDraft(activeConversationId, head, head.steerPriority ? STEER_MAX_RETRIES : 0)
  }, [activeConversationId, isStreaming, isBusy, hasPendingInteraction, isPaused, queuedItems.length, dispatchTick, dispatchDraft])

  return {
    queuedItems,
    isPaused,
    pauseReason,
    maxQueueSize: MAX_QUEUED_FOLLOWUPS,
    enqueue,
    steerNow,
    remove,
    popForEdit,
    sendNow,
    markManualStop,
    clearConversation,
  }
}
