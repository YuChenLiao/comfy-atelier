import { useCallback, useMemo, useRef, useState } from 'react'
import type { AtelierSseEvent, PendingInteractionDto } from '@atelier/shared'

export interface ActiveToolCallView {
  callId: string
  name: string
  progress?: { value: number; max: number }
}

export interface ConversationStreamState {
  isStreaming: boolean
  streamingText: string
  streamingReasoning: string
  activeToolCalls: ActiveToolCallView[]
  pendingInteraction: PendingInteractionDto | null
  abortController: AbortController | null
}

const EMPTY_TOOL_CALLS: ActiveToolCallView[] = []

function emptyStreamState(): ConversationStreamState {
  return {
    isStreaming: false,
    streamingText: '',
    streamingReasoning: '',
    activeToolCalls: [],
    pendingInteraction: null,
    abortController: null,
  }
}

export function useConversationStreams(activeId: string | null) {
  const [streamsByConv, setStreamsByConv] = useState<Record<string, ConversationStreamState>>({})
  const streamsRef = useRef<Record<string, ConversationStreamState>>({})
  streamsRef.current = streamsByConv

  const updateStream = useCallback(
    (conversationId: string, updater: (prev: ConversationStreamState) => ConversationStreamState | null) => {
      setStreamsByConv(prev => {
        const cur = prev[conversationId] ?? emptyStreamState()
        const next = updater(cur)
        if (next === null) {
          if (!(conversationId in prev)) return prev
          const copy = { ...prev }
          delete copy[conversationId]
          streamsRef.current = copy
          return copy
        }
        const updated = { ...prev, [conversationId]: next }
        streamsRef.current = updated
        return updated
      })
    },
    [],
  )

  const beginStream = useCallback(
    (conversationId: string, abortController: AbortController) => {
      updateStream(conversationId, () => ({
        isStreaming: true,
        streamingText: '',
        streamingReasoning: '',
        activeToolCalls: [],
        pendingInteraction: null,
        abortController,
      }))
    },
    [updateStream],
  )

  const beginRemoteStream = useCallback(
    (conversationId: string) => {
      updateStream(conversationId, prev =>
        prev.isStreaming
          ? prev
          : {
              isStreaming: true,
              streamingText: '',
              streamingReasoning: '',
              activeToolCalls: [],
              pendingInteraction: prev.pendingInteraction,
              abortController: null,
            },
      )
    },
    [updateStream],
  )

  const syncRemotePendingInteraction = useCallback(
    (conversationId: string, interaction: PendingInteractionDto | null) => {
      updateStream(conversationId, prev => {
        // Never let a stale remote snapshot/handshake wipe a live interaction owned by this tab's POST /chat.
        if (!interaction && prev.abortController !== null && prev.pendingInteraction !== null) {
          return prev
        }
        if (!interaction && !prev.isStreaming && !prev.streamingText && !prev.streamingReasoning && prev.activeToolCalls.length === 0) {
          return null
        }
        return { ...prev, pendingInteraction: interaction }
      })
    },
    [updateStream],
  )

  const clearPendingInteraction = useCallback(
    (conversationId: string, interactionId: string) => {
      updateStream(conversationId, prev => {
        if (prev.pendingInteraction?.id !== interactionId) return prev
        if (!prev.isStreaming && !prev.streamingText && !prev.streamingReasoning && prev.activeToolCalls.length === 0) {
          return null
        }
        return { ...prev, pendingInteraction: null }
      })
    },
    [updateStream],
  )

  const applyStreamEvent = useCallback(
    (conversationId: string, ev: AtelierSseEvent) => {
      switch (ev.type) {
        case 'turn_start':
          updateStream(conversationId, prev => ({
            ...prev,
            isStreaming: true,
            streamingText: '',
            streamingReasoning: '',
            activeToolCalls: [],
          }))
          break
        case 'reasoning_delta':
          updateStream(conversationId, prev => ({ ...prev, isStreaming: true, streamingReasoning: prev.streamingReasoning + ev.delta }))
          break
        case 'text_delta':
          updateStream(conversationId, prev => ({ ...prev, isStreaming: true, streamingText: prev.streamingText + ev.delta }))
          break
        case 'tool_call_start':
          updateStream(conversationId, prev => ({
            ...prev,
            isStreaming: true,
            activeToolCalls: [...prev.activeToolCalls, { callId: ev.callId, name: ev.name }],
          }))
          break
        case 'tool_progress':
          updateStream(conversationId, prev => ({
            ...prev,
            activeToolCalls: prev.activeToolCalls.map(tc =>
              tc.callId === ev.callId ? { ...tc, progress: ev.progress } : tc,
            ),
          }))
          break
        case 'tool_call_end':
          updateStream(conversationId, prev => ({
            ...prev,
            activeToolCalls: prev.activeToolCalls.filter(tc => tc.callId !== ev.callId),
            pendingInteraction: prev.pendingInteraction?.callId === ev.callId ? null : prev.pendingInteraction,
          }))
          break
        case 'interaction_required':
          updateStream(conversationId, prev => ({
            ...prev,
            isStreaming: true,
            pendingInteraction: ev.interaction,
          }))
          break
        case 'interaction_resolved':
          updateStream(conversationId, prev => ({
            ...prev,
            pendingInteraction: prev.pendingInteraction?.id === ev.interactionId ? null : prev.pendingInteraction,
          }))
          break
        case 'message_committed':
          if (ev.message.role === 'assistant') {
            updateStream(conversationId, prev => ({ ...prev, streamingText: '', streamingReasoning: '' }))
          }
          break
        case 'turn_end':
          updateStream(conversationId, prev => (prev.abortController ? { ...prev, pendingInteraction: null } : null))
          break
        default:
          break
      }
    },
    [updateStream],
  )

  const finishStream = useCallback(
    (conversationId: string, keepPartialOutput: boolean) => {
      updateStream(conversationId, prev => {
        if (keepPartialOutput && (prev.streamingText || prev.streamingReasoning)) {
          return {
            ...prev,
            isStreaming: false,
            activeToolCalls: [],
            pendingInteraction: null,
            abortController: null,
          }
        }
        return null
      })
    },
    [updateStream],
  )

  const clearStream = useCallback(
    (conversationId: string) => {
      updateStream(conversationId, () => null)
    },
    [updateStream],
  )

  const clearRemoteStream = useCallback(
    (conversationId: string) => {
      updateStream(conversationId, prev => (prev.abortController ? prev : null))
    },
    [updateStream],
  )

  const abortStream = useCallback((conversationId: string | null) => {
    if (!conversationId) return
    streamsRef.current[conversationId]?.abortController?.abort()
  }, [])

  const isConversationStreaming = useCallback((conversationId: string | null): boolean => {
    if (!conversationId) return false
    return streamsRef.current[conversationId]?.isStreaming ?? false
  }, [])

  const streamingIds = useMemo(() => {
    const set = new Set<string>()
    for (const [cid, st] of Object.entries(streamsByConv)) {
      if (st.isStreaming) set.add(cid)
    }
    return set
  }, [streamsByConv])

  const active = activeId ? streamsByConv[activeId] : undefined

  return {
    isStreaming: active?.isStreaming ?? false,
    streamingText: active?.streamingText ?? '',
    streamingReasoning: active?.streamingReasoning ?? '',
    activeToolCalls: active?.activeToolCalls ?? EMPTY_TOOL_CALLS,
    pendingInteraction: active?.pendingInteraction ?? null,
    streamingIds,
    beginStream,
    beginRemoteStream,
    syncRemotePendingInteraction,
    clearPendingInteraction,
    applyStreamEvent,
    finishStream,
    clearStream,
    clearRemoteStream,
    abortStream,
    isConversationStreaming,
  }
}
