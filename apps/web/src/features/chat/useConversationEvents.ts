import { useEffect, useRef, useState } from 'react'
import type { RefObject } from 'react'
import type {
  AssetItemDto,
  AtelierSseEvent,
  BackgroundJobDto,
  GenerationRunDto,
  MemoryProposalDto,
  PendingInteractionDto,
  PipelineRunDto,
  RunStatusDto,
} from '@atelier/shared'
import { api } from '../../api/client.js'

const RECONNECT_DELAYS_MS = [1000, 2000, 4000, 8000, 15_000]

export interface UseConversationEventsOptions {
  activeId: string | null
  ownTurnIdsRef: RefObject<Set<string>>
  onRemoteTurnActive: (conversationId: string) => void
  onRemoteTurnIdle?: (conversationId: string) => void
  onPendingInteraction?: (conversationId: string, interaction: PendingInteractionDto | null) => void
  onRemoteTurnEvent: (conversationId: string, event: AtelierSseEvent) => void
  onRunRegistered: (run: GenerationRunDto) => void
  onRunUpdated: (run: RunStatusDto, previewDropped?: boolean, conversationId?: string) => void
  onAssetCreated?: (asset: AssetItemDto) => void
  onPipelineUpdated?: (pipeline: PipelineRunDto) => void
  onMemoryProposalUpdated?: (proposal: MemoryProposalDto) => void
  onJobUpdated?: (job: BackgroundJobDto) => void
  onConversationUpdated: (conversationId: string, title?: string) => void
  onReconnectSync: (conversationId: string) => void
}

export function useConversationEvents(opts: UseConversationEventsOptions): {
  sseConnected: boolean
  liveStatusByPromptId: Map<string, RunStatusDto>
} {
  const { activeId, ownTurnIdsRef } = opts
  const [sseConnected, setSseConnected] = useState(false)
  const [liveStatusByPromptId, setLiveStatusByPromptId] = useState<Map<string, RunStatusDto>>(new Map())

  const callbacksRef = useRef(opts)
  callbacksRef.current = opts

  useEffect(() => {
    setLiveStatusByPromptId(new Map())
    setSseConnected(false)
    if (!activeId || typeof EventSource === 'undefined') return

    let disposed = false
    let es: EventSource | null = null
    let reconnectTimer: ReturnType<typeof setTimeout> | undefined
    let attempt = 0
    let hasConnectedOnce = false

    const closeSource = (): void => {
      if (es) {
        es.close()
        es = null
      }
    }

    const connect = (): void => {
      if (disposed) return
      closeSource()

      const source = new EventSource(api.conversationEventsUrl(activeId))
      es = source

      source.onmessage = evt => {
        if (disposed) return
        let parsed: AtelierSseEvent
        try {
          parsed = JSON.parse(evt.data) as AtelierSseEvent
        } catch {
          return
        }

        const cb = callbacksRef.current
        if (parsed.type === 'connected') {
          const isReconnect = hasConnectedOnce
          hasConnectedOnce = true
          attempt = 0
          setSseConnected(true)
          const isOwnActiveTurn = Boolean(parsed.activeTurn && ownTurnIdsRef.current?.has(parsed.activeTurn.turnId))
          if (parsed.activeTurn && !isOwnActiveTurn) {
            cb.onRemoteTurnActive(activeId)
          } else if (!parsed.activeTurn) {
            cb.onRemoteTurnIdle?.(activeId)
          }
          if (parsed.pendingInteraction !== undefined && (parsed.pendingInteraction !== null || !isOwnActiveTurn)) {
            cb.onPendingInteraction?.(activeId, parsed.pendingInteraction ?? null)
          }
          if (isReconnect) {
            setLiveStatusByPromptId(new Map())
            cb.onReconnectSync(activeId)
          }
          return
        }

        if (parsed.type === 'run_updated') {
          setLiveStatusByPromptId(prev => {
            const next = new Map(prev)
            const cur = prev.get(parsed.run.promptId)
            const merged: RunStatusDto = {
              ...(cur ?? {}),
              ...parsed.run,
              ...(cur?.starred !== undefined && parsed.run.starred === undefined ? { starred: cur.starred } : {}),
              ...(cur?.workflowId !== undefined && parsed.run.workflowId === undefined ? { workflowId: cur.workflowId } : {}),
              ...(cur?.vars !== undefined && parsed.run.vars === undefined ? { vars: cur.vars } : {}),
            }
            if (parsed.previewDropped) {
              delete merged.previewSeq
            } else if (parsed.run.previewSeq === undefined && cur?.previewSeq !== undefined && (parsed.run.state === 'queued' || parsed.run.state === 'running')) {
              merged.previewSeq = cur.previewSeq
            }
            next.set(parsed.run.promptId, merged)
            return next
          })
          cb.onRunUpdated(parsed.run, parsed.previewDropped, parsed.conversationId)
          return
        }

        if (parsed.type === 'run_registered') {
          if (parsed.turnId && ownTurnIdsRef.current?.has(parsed.turnId)) return
          cb.onRunRegistered(parsed.run)
          return
        }

        if (parsed.type === 'asset_created') {
          cb.onAssetCreated?.(parsed.asset)
          return
        }

        if (parsed.type === 'pipeline_updated') {
          cb.onPipelineUpdated?.(parsed.pipeline)
          return
        }

        if (parsed.type === 'memory_proposal_updated') {
          cb.onMemoryProposalUpdated?.(parsed.proposal)
          return
        }

        if (parsed.type === 'job_updated') {
          cb.onJobUpdated?.(parsed.job)
          return
        }

        if (parsed.type === 'conversation_updated') {
          cb.onConversationUpdated(parsed.conversationId, parsed.title)
          return
        }

        if (parsed.type === 'followup_queued') return

        // Turn-scoped streaming events: deduplicate turns initiated by this tab's POST /chat.
        if ('turnId' in parsed && parsed.turnId && ownTurnIdsRef.current?.has(parsed.turnId)) {
          return
        }
        cb.onRemoteTurnEvent(activeId, parsed)
      }

      source.onerror = () => {
        if (disposed) return
        setSseConnected(false)
        closeSource()
        const delay = RECONNECT_DELAYS_MS[Math.min(attempt, RECONNECT_DELAYS_MS.length - 1)]!
        attempt += 1
        reconnectTimer = setTimeout(() => {
          reconnectTimer = undefined
          connect()
        }, delay)
      }
    }

    const handleBeforeUnload = (): void => {
      closeSource()
    }
    window.addEventListener('beforeunload', handleBeforeUnload)
    connect()

    return () => {
      disposed = true
      window.removeEventListener('beforeunload', handleBeforeUnload)
      if (reconnectTimer !== undefined) clearTimeout(reconnectTimer)
      closeSource()
      setSseConnected(false)
    }
  }, [activeId, ownTurnIdsRef])

  return { sseConnected, liveStatusByPromptId }
}
