import { useCallback, useEffect, useRef, useState } from 'react'
import { Check } from 'lucide-react'
import type { LlmProviderId, LlmSamplingPreset, LlmThinkingLevel, ModelInfo, PublicSettings, ReactiveFollowupMode } from '@atelier/shared'
import { api } from '../../api/client.js'
import { Banner, Modal, ModalHeader } from '../../components/index.js'
import { CreativeModesTab, PromptsAndSkillsTab } from '../prompts/index.js'
import {
  buildEmbeddingUpdatePayload,
  createEmbeddingDraft,
  EmbeddingSettingsTab,
  isEmbeddingFreshKeyRequired,
} from './EmbeddingSettingsTab.js'
import type { EmbeddingDraft } from './EmbeddingSettingsTab.js'
import { LlmSettingsTab } from './LlmSettingsTab.js'

export type SettingsModalTab = 'llm' | 'prompts' | 'modes' | 'embedding'

interface SettingsModalProps {
  settings: PublicSettings
  initialTab?: SettingsModalTab
  onClose: () => void
  onSaved: (next: PublicSettings) => void
  onPromptsMutated?: () => void
  onDefaultModeApplied?: (modeId: string) => void
  onStartModeCreator?: () => void
}

function normalizedUrl(raw: string): string {
  return raw.trim().replace(/\/+$/, '')
}

const TABS: Array<{ id: SettingsModalTab; label: string }> = [
  { id: 'llm', label: '模型与对话' },
  { id: 'prompts', label: '提示词与技能' },
  { id: 'modes', label: '创作模式' },
  { id: 'embedding', label: 'Embedding 引擎' },
]

export function SettingsModal({
  settings,
  initialTab = 'llm',
  onClose,
  onSaved,
  onPromptsMutated,
  onDefaultModeApplied,
  onStartModeCreator,
}: SettingsModalProps) {
  const [activeTab, setActiveTab] = useState<SettingsModalTab>(initialTab)
  const [provider, setProvider] = useState<LlmProviderId>(settings.defaultProvider)
  const [defaultModel, setDefaultModel] = useState(settings.defaultModel)
  const [reactiveFollowup, setReactiveFollowup] = useState<ReactiveFollowupMode>(settings.reactiveFollowup)
  const [autoCritiqueRetry, setAutoCritiqueRetry] = useState<boolean>(Boolean(settings.autoCritiqueRetry))
  const [samplingPreset, setSamplingPreset] = useState<LlmSamplingPreset>(settings.samplingPreset ?? 'auto')
  const [samplingDirty, setSamplingDirty] = useState(false)
  const [defaultThinkingLevel, setDefaultThinkingLevel] = useState<LlmThinkingLevel>(settings.defaultThinkingLevel ?? 'auto')
  const [thinkingDirty, setThinkingDirty] = useState(false)
  const [embeddingDraft, setEmbeddingDraft] = useState<EmbeddingDraft>(() => createEmbeddingDraft(settings.embedding))
  const [embeddingDirty, setEmbeddingDirty] = useState(false)

  const [urls, setUrls] = useState<Record<LlmProviderId, string>>({
    deepseek: settings.providers.deepseek.baseUrl ?? 'https://api.deepseek.com',
    gemini: settings.providers.gemini.baseUrl ?? 'https://generativelanguage.googleapis.com',
  })
  const [keys, setKeys] = useState<Record<LlmProviderId, string>>({
    deepseek: '',
    gemini: '',
  })

  const [fetchedModels, setFetchedModels] = useState<ModelInfo[]>([])
  const [fetching, setFetching] = useState(false)
  const [fetchHint, setFetchHint] = useState<{ ok: boolean; text: string } | null>(null)
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState('')
  const mountedRef = useRef(true)
  const discoverSeqRef = useRef(0)
  const discoverAbortRef = useRef<AbortController | null>(null)

  useEffect(() => {
    if (!samplingDirty) {
      setSamplingPreset(settings.samplingPreset ?? 'auto')
    }
  }, [settings.samplingPreset, samplingDirty])

  useEffect(() => {
    if (!thinkingDirty) {
      setDefaultThinkingLevel(settings.defaultThinkingLevel ?? 'auto')
    }
  }, [settings.defaultThinkingLevel, thinkingDirty])

  useEffect(() => {
    mountedRef.current = true
    return () => {
      mountedRef.current = false
      discoverSeqRef.current += 1
      discoverAbortRef.current?.abort()
      discoverAbortRef.current = null
    }
  }, [])

  const activeUrl = urls[provider]
  const activeKeyDraft = keys[provider]
  const activeStatus = settings.providers[provider]
  const urlChanged = normalizedUrl(activeUrl) !== normalizedUrl(activeStatus.baseUrl ?? '')
  const needsFreshKey = activeStatus.hasApiKey && urlChanged && activeKeyDraft.trim() === ''
  const needsFreshEmbKey = embeddingDirty && isEmbeddingFreshKeyRequired(embeddingDraft, settings.embedding)
  const hasUsableKey = activeKeyDraft.trim() !== '' || (activeStatus.hasApiKey && !urlChanged)

  const runDiscover = useCallback(
    async (targetProvider: LlmProviderId, targetUrl: string, targetKey: string): Promise<void> => {
      discoverAbortRef.current?.abort()
      const seq = ++discoverSeqRef.current
      const savedHasKey = settings.providers[targetProvider].hasApiKey
      const savedUrl = settings.providers[targetProvider].baseUrl ?? ''
      const sameAsSavedUrl = normalizedUrl(targetUrl) === normalizedUrl(savedUrl)
      if (!targetKey.trim() && !(savedHasKey && sameAsSavedUrl)) {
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
          },
          ac.signal,
        )
        if (!mountedRef.current || ac.signal.aborted || seq !== discoverSeqRef.current) return
        if (res.ok && res.models.length > 0) {
          setFetchedModels(res.models)
          setFetchHint({ ok: true, text: `已拉取 ${res.models.length} 个模型` })
          setDefaultModel(prev => (res.models.some(m => m.id === prev) ? prev : res.models[0]!.id))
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
    [settings.providers],
  )

  useEffect(() => {
    if (activeTab !== 'llm' || !hasUsableKey || !activeUrl.trim()) {
      discoverAbortRef.current?.abort()
      discoverSeqRef.current += 1
      setFetching(false)
      return
    }
    const timer = setTimeout(() => {
      void runDiscover(provider, activeUrl, activeKeyDraft)
    }, 550)
    return () => {
      clearTimeout(timer)
      discoverAbortRef.current?.abort()
    }
  }, [activeTab, provider, activeUrl, activeKeyDraft, hasUsableKey, runDiscover])

  const save = async (): Promise<void> => {
    setSaving(true)
    setError('')
    try {
      const updated = await api.updateSettings({
        defaultProvider: provider,
        defaultModel: defaultModel.trim() || (provider === 'gemini' ? 'gemini-carbon' : 'deepseek-chat'),
        reactiveFollowup,
        autoCritiqueRetry: reactiveFollowup === 'off' ? false : autoCritiqueRetry,
        samplingPreset,
        defaultThinkingLevel: provider !== 'gemini' && defaultThinkingLevel === 'medium' ? 'high' : defaultThinkingLevel,
        ...(urls.deepseek.trim() ? { deepseekBaseUrl: urls.deepseek.trim() } : {}),
        ...(keys.deepseek.trim() ? { deepseekApiKey: keys.deepseek.trim() } : {}),
        ...(urls.gemini.trim() ? { geminiBaseUrl: urls.gemini.trim() } : {}),
        ...(keys.gemini.trim() ? { geminiApiKey: keys.gemini.trim() } : {}),
        ...(embeddingDirty ? { embedding: buildEmbeddingUpdatePayload(embeddingDraft, settings.embedding) } : {}),
      })
      if (!mountedRef.current) return
      onSaved(updated)
      onClose()
    } catch (err) {
      if (mountedRef.current) setError(err instanceof Error ? err.message : String(err))
    } finally {
      if (mountedRef.current) setSaving(false)
    }
  }

  const isGlobalSettingsTab = activeTab === 'llm' || activeTab === 'embedding'

  const selectProvider = (next: LlmProviderId): void => {
    setProvider(next)
    if (next !== 'gemini' && defaultThinkingLevel === 'medium') {
      setDefaultThinkingLevel('high')
      setThinkingDirty(true)
    }
    setFetchHint(null)
  }

  return (
    <Modal ariaLabel="模型与环境设置" onClose={onClose} size="2xl">
      <ModalHeader
        title="模型与环境设置"
        subtitle="配置对话模型、提示词与技能、创作模式及 Embedding 引擎"
        onClose={onClose}
        className="px-5 py-3.5"
      />
      <div className="flex-1 overflow-y-auto px-5 py-4">
        <div className="mb-4 grid grid-cols-4 gap-1 rounded-lg border border-[var(--at-border)] bg-[var(--at-elevated)] p-1 text-xs">
          {TABS.map(t => (
            <button
              key={t.id}
              type="button"
              onClick={() => setActiveTab(t.id)}
              className={`rounded-md px-2 py-1.5 font-medium transition ${
                activeTab === t.id
                  ? 'bg-[var(--at-surface)] text-[var(--at-accent)] shadow-2xs'
                  : 'text-[var(--at-ink-secondary)] hover:text-[var(--at-ink)]'
              }`}
            >
              {t.label}
            </button>
          ))}
        </div>

        {activeTab === 'llm' && (
          <LlmSettingsTab
            settings={settings}
            provider={provider}
            activeUrl={activeUrl}
            activeKeyDraft={activeKeyDraft}
            defaultModel={defaultModel}
            reactiveFollowup={reactiveFollowup}
            autoCritiqueRetry={autoCritiqueRetry}
            samplingPreset={samplingPreset}
            defaultThinkingLevel={defaultThinkingLevel}
            fetchedModels={fetchedModels}
            fetching={fetching}
            fetchHint={fetchHint}
            needsFreshKey={needsFreshKey}
            hasUsableKey={hasUsableKey}
            onChangeProvider={selectProvider}
            onChangeUrl={(p, val) => setUrls(prev => ({ ...prev, [p]: val }))}
            onChangeKey={(p, val) => setKeys(prev => ({ ...prev, [p]: val }))}
            onChangeModel={setDefaultModel}
            onChangeReactiveFollowup={setReactiveFollowup}
            onChangeAutoCritiqueRetry={setAutoCritiqueRetry}
            onChangeSamplingPreset={next => {
              setSamplingPreset(next)
              setSamplingDirty(true)
            }}
            onChangeDefaultThinkingLevel={next => {
              setDefaultThinkingLevel(next)
              setThinkingDirty(true)
            }}
            onApplyPreset={preset => {
              selectProvider(preset.provider)
              setUrls(prev => ({ ...prev, [preset.provider]: preset.baseUrl }))
            }}
            onDiscover={() => void runDiscover(provider, activeUrl, activeKeyDraft)}
          />
        )}

        {activeTab === 'prompts' && (
          <PromptsAndSkillsTab onMutated={onPromptsMutated} />
        )}

        {activeTab === 'modes' && (
          <CreativeModesTab
            onMutated={onPromptsMutated}
            onDefaultModeApplied={onDefaultModeApplied}
            onStartModeCreator={onStartModeCreator
              ? () => {
                  onClose()
                  onStartModeCreator()
                }
              : undefined}
          />
        )}

        {activeTab === 'embedding' && (
          <EmbeddingSettingsTab
            draft={embeddingDraft}
            saved={settings.embedding}
            dirty={embeddingDirty}
            onChange={next => {
              setEmbeddingDraft(next)
              setEmbeddingDirty(true)
            }}
          />
        )}

        {isGlobalSettingsTab && error && <Banner tone="error" message={error} className="mt-3" />}

        <div className="mt-5 flex justify-end gap-2">
          {isGlobalSettingsTab ? (
            <>
              <button
                type="button"
                onClick={onClose}
                className="rounded-lg border border-[var(--at-border-strong)] px-3.5 py-2 text-xs text-[var(--at-ink-secondary)] hover:bg-[var(--at-hover)]"
              >
                取消
              </button>
              <button
                type="button"
                onClick={() => void save()}
                disabled={saving || needsFreshKey || needsFreshEmbKey}
                className="inline-flex items-center gap-1.5 rounded-lg bg-[var(--at-accent)] px-4 py-2 text-xs font-semibold text-[var(--at-accent-fg)] transition hover:bg-[var(--at-accent-hover)] disabled:opacity-50"
              >
                <Check className="h-3.5 w-3.5" />
                {saving ? '保存中…' : '保存设置'}
              </button>
            </>
          ) : (
            <button
              type="button"
              onClick={onClose}
              className="rounded-lg border border-[var(--at-border-strong)] px-4 py-2 text-xs text-[var(--at-ink-secondary)] hover:bg-[var(--at-hover)]"
            >
              关闭
            </button>
          )}
        </div>
      </div>
    </Modal>
  )
}
