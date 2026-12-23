import { useCallback, useEffect, useRef, useState } from 'react'
import type { LlmProviderId, ModelInfo, PublicSettings } from '@atelier/shared'
import { api } from '../../api/client.js'
import { isLoopbackUrlClient, normalizeUrlClient } from './openai-profiles-draft.js'
import type { OpenAiProfileDraft } from './openai-profiles-draft.js'

interface UseModelDiscoveryInput {
  enabled: boolean
  provider: LlmProviderId
  activeUrl: string
  activeKeyDraft: string
  hasUsableKey: boolean
  activeOpenai: OpenAiProfileDraft
  geminiStatus: PublicSettings['providers']['gemini']
  onAutoSelectModel: (modelId: string, provider: LlmProviderId, profileId?: string) => void
}

export function useModelDiscovery({
  enabled,
  provider,
  activeUrl,
  activeKeyDraft,
  hasUsableKey,
  activeOpenai,
  geminiStatus,
  onAutoSelectModel,
}: UseModelDiscoveryInput) {
  const [fetchedModels, setFetchedModels] = useState<ModelInfo[]>([])
  const [fetching, setFetching] = useState(false)
  const [fetchHint, setFetchHint] = useState<{ ok: boolean; text: string } | null>(null)
  const mountedRef = useRef(true)
  const discoverSeqRef = useRef(0)
  const discoverAbortRef = useRef<AbortController | null>(null)
  const onAutoSelectRef = useRef(onAutoSelectModel)
  const activeOpenaiRef = useRef(activeOpenai)

  useEffect(() => {
    onAutoSelectRef.current = onAutoSelectModel
  }, [onAutoSelectModel])

  useEffect(() => {
    activeOpenaiRef.current = activeOpenai
  }, [activeOpenai])

  useEffect(() => {
    mountedRef.current = true
    return () => {
      mountedRef.current = false
      discoverSeqRef.current += 1
      discoverAbortRef.current?.abort()
      discoverAbortRef.current = null
    }
  }, [])

  const resetDiscovery = useCallback((): void => {
    discoverAbortRef.current?.abort()
    discoverSeqRef.current += 1
    setFetching(false)
    setFetchedModels([])
    setFetchHint(null)
  }, [])

  const runDiscover = useCallback(
    async (
      targetProvider: LlmProviderId,
      targetUrl: string,
      targetKey: string,
      targetProfile?: OpenAiProfileDraft,
    ): Promise<void> => {
      discoverAbortRef.current?.abort()
      const seq = ++discoverSeqRef.current
      const isLoopbackOpenAi = targetProvider === 'deepseek' && isLoopbackUrlClient(targetUrl)
      const savedHasKey = targetProvider === 'gemini'
        ? geminiStatus.hasApiKey
        : Boolean(targetProfile?.hasSavedKey && !targetProfile.clearApiKey)
      const savedUrl = targetProvider === 'gemini'
        ? (geminiStatus.baseUrl ?? '')
        : (targetProfile?.savedBaseUrl ?? '')
      const sameAsSavedUrl = normalizeUrlClient(targetUrl) === normalizeUrlClient(savedUrl)
      const canKeyless = isLoopbackOpenAi && (!targetProfile?.hasSavedKey || targetProfile.clearApiKey || sameAsSavedUrl)
      if (!targetKey.trim() && !(savedHasKey && sameAsSavedUrl) && !canKeyless) {
        discoverAbortRef.current = null
        setFetching(false)
        setFetchedModels([])
        setFetchHint(null)
        return
      }
      const ac = new AbortController()
      discoverAbortRef.current = ac
      setFetching(true)
      setFetchHint(null)
      try {
        const res = await api.discoverModels(
          {
            provider: targetProvider,
            baseUrl: targetUrl.trim(),
            ...(targetKey.trim() ? { apiKey: targetKey.trim() } : {}),
            ...(targetProvider === 'deepseek' && targetProfile && !targetProfile.isNew ? { profileId: targetProfile.id } : {}),
            ...(canKeyless ? { allowNoKey: true } : {}),
          },
          ac.signal,
        )
        if (!mountedRef.current || ac.signal.aborted || seq !== discoverSeqRef.current) return
        if (res.ok && res.models.length > 0) {
          setFetchedModels(res.models)
          setFetchHint({ ok: true, text: `已拉取 ${res.models.length} 个模型` })
          onAutoSelectRef.current(res.models[0]!.id, targetProvider, targetProfile?.id)
        } else {
          setFetchedModels([])
          setFetchHint({ ok: false, text: res.error || '未能拉取到模型' })
        }
      } catch (err) {
        if (!mountedRef.current || ac.signal.aborted || seq !== discoverSeqRef.current) return
        setFetchedModels([])
        setFetchHint({ ok: false, text: err instanceof Error ? err.message : String(err) })
      } finally {
        if (mountedRef.current && seq === discoverSeqRef.current) {
          setFetching(false)
        }
      }
    },
    [geminiStatus],
  )

  // Only re-run discovery when discovery-relevant primitives change (NOT on profile name or defaultModel edits)
  const openAiId = provider === 'deepseek' ? activeOpenai.id : ''
  const openAiSavedUrl = provider === 'deepseek' ? activeOpenai.savedBaseUrl : ''
  const openAiHasSavedKey = provider === 'deepseek' ? activeOpenai.hasSavedKey : false
  const openAiClearKey = provider === 'deepseek' ? activeOpenai.clearApiKey : false
  const openAiIsNew = provider === 'deepseek' ? Boolean(activeOpenai.isNew) : false

  useEffect(() => {
    if (!enabled || !hasUsableKey || !activeUrl.trim()) {
      discoverAbortRef.current?.abort()
      discoverSeqRef.current += 1
      setFetching(false)
      setFetchedModels([])
      setFetchHint(null)
      return
    }
    const timer = setTimeout(() => {
      void runDiscover(provider, activeUrl, activeKeyDraft, provider === 'deepseek' ? activeOpenaiRef.current : undefined)
    }, 550)
    return () => {
      clearTimeout(timer)
      discoverAbortRef.current?.abort()
    }
  }, [
    enabled,
    provider,
    activeUrl,
    activeKeyDraft,
    hasUsableKey,
    openAiId,
    openAiSavedUrl,
    openAiHasSavedKey,
    openAiClearKey,
    openAiIsNew,
    runDiscover,
  ])

  return {
    fetchedModels,
    fetching,
    fetchHint,
    runDiscover,
    resetDiscovery,
  }
}
