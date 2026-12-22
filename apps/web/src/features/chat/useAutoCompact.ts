import { useEffect, useRef, useState } from 'react'
import type { AutoCompactMode, ContextCompactionSummary } from '@atelier/shared'

interface UseAutoCompactArgs {
  conversationId: string | null
  mode: AutoCompactMode
  thresholdTokens: number
  latestPromptTokens: number
  latestMeasuredMessageId: string
  latestMeasuredAt: string
  compactSummary?: ContextCompactionSummary | null
  canCompact: boolean
  isBusy: boolean
  onCompact: () => Promise<unknown> | void
}

export function useAutoCompact({
  conversationId,
  mode,
  thresholdTokens,
  latestPromptTokens,
  latestMeasuredMessageId,
  latestMeasuredAt,
  compactSummary,
  canCompact,
  isBusy,
  onCompact,
}: UseAutoCompactArgs): {
  showSuggestBanner: boolean
  dismissSuggest: () => void
} {
  const watermark = conversationId && latestMeasuredMessageId
    ? `${conversationId}:${latestMeasuredMessageId}`
    : ''
  const [dismissedByConv, setDismissedByConv] = useState<Record<string, string>>({})
  const autoTriggeredByConvRef = useRef<Map<string, string>>(new Map())
  const onCompactRef = useRef(onCompact)
  onCompactRef.current = onCompact

  const alreadyCompactedForTurn = Boolean(
    compactSummary?.createdAt
    && latestMeasuredAt
    && compactSummary.createdAt >= latestMeasuredAt,
  )

  const exceedsThreshold = Boolean(
    conversationId
    && canCompact
    && latestMeasuredMessageId
    && latestPromptTokens >= thresholdTokens
    && !alreadyCompactedForTurn,
  )

  useEffect(() => {
    if (mode !== 'auto' || !exceedsThreshold || isBusy || !conversationId || !watermark) return
    if (autoTriggeredByConvRef.current.get(conversationId) === watermark) return
    autoTriggeredByConvRef.current.set(conversationId, watermark)
    void onCompactRef.current()
  }, [mode, exceedsThreshold, isBusy, conversationId, watermark])

  const showSuggestBanner = Boolean(
    mode === 'suggest'
    && exceedsThreshold
    && !isBusy
    && conversationId
    && dismissedByConv[conversationId] !== watermark,
  )

  return {
    showSuggestBanner,
    dismissSuggest: () => {
      if (!conversationId || !watermark) return
      setDismissedByConv(prev => ({ ...prev, [conversationId]: watermark }))
    },
  }
}
