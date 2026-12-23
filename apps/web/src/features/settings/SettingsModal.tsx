import { useEffect, useRef, useState } from 'react'
import { Check } from 'lucide-react'
import type {
  AgentPermissionSettings,
  ApprovalMode,
  AutoCompactMode,
  LlmProviderId,
  LlmSamplingPreset,
  LlmThinkingLevel,
  PublicSettings,
  ReactiveFollowupMode,
} from '@atelier/shared'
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
import type { LlmPresetItem } from './LlmSettingsTab.js'
import {
  buildOpenAiProfilesPayload,
  createBlankOpenAiDraft,
  createInitialOpenAiDrafts,
  isLoopbackUrlClient,
  isOfficialDeepSeekUrlClient,
  normalizeUrlClient,
  profileHasUsableCredential,
  profileNeedsFreshKey,
} from './openai-profiles-draft.js'
import type { OpenAiProfileDraft } from './openai-profiles-draft.js'
import { DEFAULT_UI_PERMISSIONS, PermissionsSettingsTab } from './PermissionsSettingsTab.js'
import { useModelDiscovery } from './useModelDiscovery.js'

export type SettingsModalTab = 'llm' | 'prompts' | 'modes' | 'embedding' | 'permissions'

interface SettingsModalProps {
  settings: PublicSettings
  initialTab?: SettingsModalTab
  activeConversationId?: string | null
  onClose: () => void
  onSaved: (next: PublicSettings) => void
  onPromptsMutated?: () => void
  onDefaultModeApplied?: (modeId: string) => void
  onStartModeCreator?: () => void
}

const TABS: Array<{ id: SettingsModalTab; label: string }> = [
  { id: 'llm', label: '模型与对话' },
  { id: 'prompts', label: '提示词与技能' },
  { id: 'modes', label: '创作模式' },
  { id: 'embedding', label: 'Embedding 引擎' },
  { id: 'permissions', label: '权限与护栏' },
]

export function SettingsModal({
  settings,
  initialTab = 'llm',
  activeConversationId,
  onClose,
  onSaved,
  onPromptsMutated,
  onDefaultModeApplied,
  onStartModeCreator,
}: SettingsModalProps) {
  const [activeTab, setActiveTab] = useState<SettingsModalTab>(initialTab)
  const [llmDirty, setLlmDirty] = useState(false)
  const [provider, setProvider] = useState<LlmProviderId>(settings.defaultProvider)
  const [defaultModel, setDefaultModel] = useState(settings.defaultModel)
  const [reactiveFollowup, setReactiveFollowup] = useState<ReactiveFollowupMode>(settings.reactiveFollowup)
  const [autoCritiqueRetry, setAutoCritiqueRetry] = useState<boolean>(Boolean(settings.autoCritiqueRetry))
  const [samplingPreset, setSamplingPreset] = useState<LlmSamplingPreset>(settings.samplingPreset ?? 'auto')
  const [samplingDirty, setSamplingDirty] = useState(false)
  const [defaultThinkingLevel, setDefaultThinkingLevel] = useState<LlmThinkingLevel>(settings.defaultThinkingLevel ?? 'auto')
  const [thinkingDirty, setThinkingDirty] = useState(false)
  const [autoCompactMode, setAutoCompactMode] = useState<AutoCompactMode>(settings.autoCompactMode ?? 'suggest')
  const [autoCompactThresholdTokens, setAutoCompactThresholdTokens] = useState<number>(settings.autoCompactThresholdTokens ?? 64_000)
  const [autoCompactDirty, setAutoCompactDirty] = useState(false)
  const [embeddingDraft, setEmbeddingDraft] = useState<EmbeddingDraft>(() => createEmbeddingDraft(settings.embedding))
  const [embeddingDirty, setEmbeddingDirty] = useState(false)
  const [approvalMode, setApprovalMode] = useState<ApprovalMode>(settings.approvalMode ?? 'expensive_only')
  const [approvalDirty, setApprovalDirty] = useState(false)
  const [permissionsDraft, setPermissionsDraft] = useState<AgentPermissionSettings>(
    () => settings.permissions ?? DEFAULT_UI_PERMISSIONS,
  )
  const [permissionsDirty, setPermissionsDirty] = useState(false)

  const [initialProfiles] = useState(() => createInitialOpenAiDrafts(settings))
  const [openaiDrafts, setOpenaiDrafts] = useState<OpenAiProfileDraft[]>(initialProfiles.drafts)
  const [activeOpenaiId, setActiveOpenaiId] = useState<string>(initialProfiles.activeId)
  const [geminiUrl, setGeminiUrl] = useState<string>(
    settings.providers.gemini.baseUrl ?? 'https://generativelanguage.googleapis.com',
  )
  const [geminiKey, setGeminiKey] = useState<string>('')

  const [saving, setSaving] = useState(false)
  const [error, setError] = useState('')
  const mountedRef = useRef(true)

  useEffect(() => {
    if (!samplingDirty) setSamplingPreset(settings.samplingPreset ?? 'auto')
    if (!thinkingDirty) setDefaultThinkingLevel(settings.defaultThinkingLevel ?? 'auto')
    if (!autoCompactDirty) {
      setAutoCompactMode(settings.autoCompactMode ?? 'suggest')
      setAutoCompactThresholdTokens(settings.autoCompactThresholdTokens ?? 64_000)
    }
    if (!approvalDirty) setApprovalMode(settings.approvalMode ?? 'expensive_only')
    if (!permissionsDirty) setPermissionsDraft(settings.permissions ?? DEFAULT_UI_PERMISSIONS)
  }, [
    settings.samplingPreset, samplingDirty,
    settings.defaultThinkingLevel, thinkingDirty,
    settings.autoCompactMode, settings.autoCompactThresholdTokens, autoCompactDirty,
    settings.approvalMode, approvalDirty,
    settings.permissions, permissionsDirty,
  ])

  useEffect(() => {
    mountedRef.current = true
    return () => { mountedRef.current = false }
  }, [])

  const activeOpenai = openaiDrafts.find(d => d.id === activeOpenaiId) ?? openaiDrafts[0]!
  const activeUrl = provider === 'gemini' ? geminiUrl : activeOpenai.baseUrl
  const activeKeyDraft = provider === 'gemini' ? geminiKey : activeOpenai.apiKeyDraft
  const activeHasSavedKey = provider === 'gemini'
    ? settings.providers.gemini.hasApiKey
    : (activeOpenai.hasSavedKey && !activeOpenai.clearApiKey)
  const activeKeyHint = provider === 'gemini' ? settings.providers.gemini.apiKeyHint : activeOpenai.apiKeyHint

  const geminiUrlChanged = normalizeUrlClient(geminiUrl) !== normalizeUrlClient(settings.providers.gemini.baseUrl ?? '')
  const geminiNeedsFreshKey = settings.providers.gemini.hasApiKey && geminiUrlChanged && geminiKey.trim() === ''
  const blockedOpenaiProfile = openaiDrafts.find(profileNeedsFreshKey)
  const anyOpenaiNeedsFreshKey = Boolean(blockedOpenaiProfile)
  const needsFreshKey = provider === 'gemini' ? geminiNeedsFreshKey : profileNeedsFreshKey(activeOpenai)
  const needsFreshEmbKey = embeddingDirty && isEmbeddingFreshKeyRequired(embeddingDraft, settings.embedding)
  const hasUsableKey = provider === 'gemini'
    ? (geminiKey.trim() !== '' || (settings.providers.gemini.hasApiKey && !geminiUrlChanged))
    : profileHasUsableCredential(activeOpenai)
  const llmSaveBlocked = (llmDirty || activeTab === 'llm') && (geminiNeedsFreshKey || anyOpenaiNeedsFreshKey)
  const embSaveBlocked = needsFreshEmbKey
  const hiddenLlmBlockHint = activeTab === 'llm' && llmSaveBlocked && !needsFreshKey
    ? (geminiNeedsFreshKey
        ? 'Gemini 接口地址已变更，请切换回 Gemini 补填 API Key 再保存'
        : `配置「${blockedOpenaiProfile?.name || '未命名配置'}」修改了接口地址，请切换该配置补填 API Key 再保存`)
    : ''
  const crossTabBlockHint = llmSaveBlocked && activeTab !== 'llm'
    ? '「模型与对话」页修改了接口地址，请先补填 API Key 再保存'
    : embSaveBlocked && activeTab !== 'embedding'
      ? '「Embedding 引擎」页修改了接口地址，请先补填 API Key 再保存'
      : hiddenLlmBlockHint

  const { fetchedModels, fetching, fetchHint, runDiscover, resetDiscovery } = useModelDiscovery({
    enabled: activeTab === 'llm',
    provider,
    activeUrl,
    activeKeyDraft,
    hasUsableKey,
    activeOpenai,
    geminiStatus: settings.providers.gemini,
    onAutoSelectModel: (firstModelId, targetProvider, targetProfileId) => {
      setDefaultModel(prev => {
        const nextModel = prev || firstModelId
        if (targetProvider === 'deepseek' && targetProfileId && !prev) {
          setOpenaiDrafts(drafts => drafts.map(d => (d.id === targetProfileId ? { ...d, defaultModel: nextModel } : d)))
        }
        return nextModel
      })
    },
  })

  const save = async (): Promise<void> => {
    setSaving(true)
    setError('')
    try {
      const includeLlm = llmDirty || activeTab === 'llm'
      const fallbackModel = provider === 'gemini' || !isOfficialDeepSeekUrlClient(activeOpenai.baseUrl)
        ? ''
        : 'deepseek-chat'
      const openAiModelForPayload = provider === 'deepseek' ? defaultModel : activeOpenai.defaultModel
      const updated = await api.updateSettings({
        ...(includeLlm
          ? {
              defaultProvider: provider,
              defaultModel: defaultModel.trim() || fallbackModel,
              reactiveFollowup,
              autoCritiqueRetry: reactiveFollowup === 'off' ? false : autoCritiqueRetry,
              samplingPreset,
              defaultThinkingLevel: provider !== 'gemini' && defaultThinkingLevel === 'medium' ? 'high' : defaultThinkingLevel,
              openaiProfiles: buildOpenAiProfilesPayload(openaiDrafts, activeOpenai.id, openAiModelForPayload),
              activeOpenaiProfileId: activeOpenai.id,
              ...(geminiUrl.trim() ? { geminiBaseUrl: geminiUrl.trim() } : {}),
              ...(geminiKey.trim() ? { geminiApiKey: geminiKey.trim() } : {}),
            }
          : {}),
        ...(embeddingDirty ? { embedding: buildEmbeddingUpdatePayload(embeddingDraft, settings.embedding) } : {}),
        ...(autoCompactDirty ? { autoCompactMode, autoCompactThresholdTokens } : {}),
        ...(approvalDirty ? { approvalMode } : {}),
        ...(permissionsDirty ? { permissions: permissionsDraft } : {}),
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

  const updateOpenAiDraft = (id: string, patch: Partial<OpenAiProfileDraft>): void => {
    setOpenaiDrafts(prev => prev.map(d => (d.id === id ? { ...d, ...patch } : d)))
    setLlmDirty(true)
  }

  const selectOpenAiProfile = (id: string): void => {
    if (id === activeOpenai.id) return
    const next = openaiDrafts.find(d => d.id === id)
    if (!next) return
    setOpenaiDrafts(prev => prev.map(d => (d.id === activeOpenai.id ? { ...d, defaultModel } : d)))
    setActiveOpenaiId(id)
    setDefaultModel(next.defaultModel || (isOfficialDeepSeekUrlClient(next.baseUrl) ? 'deepseek-chat' : ''))
    resetDiscovery()
    setLlmDirty(true)
  }

  const addOpenAiProfile = (): void => {
    const fresh = createBlankOpenAiDraft(openaiDrafts.map(d => d.name))
    setOpenaiDrafts(prev => [
      ...prev.map(d => (d.id === activeOpenai.id ? { ...d, defaultModel } : d)),
      fresh,
    ])
    setActiveOpenaiId(fresh.id)
    setDefaultModel('')
    resetDiscovery()
    setLlmDirty(true)
  }

  const deleteOpenAiProfile = (id: string): void => {
    if (openaiDrafts.length <= 1) return
    const remaining = openaiDrafts.filter(d => d.id !== id)
    setOpenaiDrafts(remaining)
    if (activeOpenai.id === id) {
      const next = remaining[0]!
      setActiveOpenaiId(next.id)
      setDefaultModel(next.defaultModel || (isOfficialDeepSeekUrlClient(next.baseUrl) ? 'deepseek-chat' : ''))
      resetDiscovery()
    }
    setLlmDirty(true)
  }

  const applyPreset = (preset: LlmPresetItem): void => {
    selectProvider(preset.provider)
    if (preset.provider === 'gemini') {
      setGeminiUrl(preset.baseUrl)
    } else {
      const urlDiffers = normalizeUrlClient(preset.baseUrl) !== normalizeUrlClient(activeOpenai.baseUrl)
      const nextModel = isOfficialDeepSeekUrlClient(preset.baseUrl) ? 'deepseek-chat' : ''
      updateOpenAiDraft(activeOpenai.id, {
        baseUrl: preset.baseUrl,
        allowNoKey: Boolean(preset.allowNoKey),
        clearApiKey: Boolean(preset.allowNoKey && activeOpenai.hasSavedKey),
        ...(urlDiffers ? { defaultModel: nextModel } : {}),
      })
      if (urlDiffers) {
        setDefaultModel(nextModel)
      }
    }
    setLlmDirty(true)
  }

  const isGlobalSettingsTab = activeTab === 'llm' || activeTab === 'embedding' || activeTab === 'permissions'

  const selectProvider = (next: LlmProviderId): void => {
    if (next !== provider && provider === 'deepseek') {
      setOpenaiDrafts(prev => prev.map(d => (d.id === activeOpenai.id ? { ...d, defaultModel } : d)))
    }
    setProvider(next)
    setLlmDirty(true)
    resetDiscovery()
    if (next !== provider) {
      if (next === 'gemini') {
        setDefaultModel(settings.defaultProvider === 'gemini' ? settings.defaultModel : '')
      } else {
        setDefaultModel(
          activeOpenai.defaultModel
          || (isOfficialDeepSeekUrlClient(activeOpenai.baseUrl) ? 'deepseek-chat' : ''),
        )
      }
    }
    if (next !== 'gemini' && defaultThinkingLevel === 'medium') {
      setDefaultThinkingLevel('high')
      setThinkingDirty(true)
    }
  }

  const isTabDirty = (id: SettingsModalTab): boolean =>
    id === 'llm' ? llmDirty : id === 'embedding' ? embeddingDirty : id === 'permissions' ? (approvalDirty || permissionsDirty) : false

  return (
    <Modal ariaLabel="模型与环境设置" onClose={onClose} size="2xl">
      <ModalHeader
        title="模型与环境设置"
        subtitle="配置对话模型、提示词与技能、创作模式、Embedding 引擎与权限护栏"
        onClose={onClose}
        className="px-5 py-3.5"
      />
      <div className="flex-1 overflow-y-auto px-5 py-4">
        <div className="mb-4 grid grid-cols-2 gap-1 rounded-lg border border-[var(--at-border)] bg-[var(--at-elevated)] p-1 text-xs sm:grid-cols-5">
          {TABS.map(t => (
            <button
              key={t.id}
              type="button"
              onClick={() => setActiveTab(t.id)}
              className={`inline-flex items-center justify-center gap-1 rounded-md px-2 py-1.5 font-medium transition ${
                activeTab === t.id
                  ? 'bg-[var(--at-surface)] text-[var(--at-accent)] shadow-2xs'
                  : 'text-[var(--at-ink-secondary)] hover:text-[var(--at-ink)]'
              }`}
            >
              <span>{t.label}</span>
              {isTabDirty(t.id) && (
                <span aria-label="有未保存更改" className="h-1.5 w-1.5 rounded-full bg-[var(--at-accent)]" />
              )}
            </button>
          ))}
        </div>

        {activeTab === 'llm' && (
          <LlmSettingsTab
            settings={settings}
            provider={provider}
            openaiDrafts={openaiDrafts}
            activeOpenaiId={activeOpenai.id}
            activeUrl={activeUrl}
            activeKeyDraft={activeKeyDraft}
            activeHasSavedKey={activeHasSavedKey}
            activeKeyHint={activeKeyHint}
            defaultModel={defaultModel}
            reactiveFollowup={reactiveFollowup}
            autoCritiqueRetry={autoCritiqueRetry}
            samplingPreset={samplingPreset}
            defaultThinkingLevel={defaultThinkingLevel}
            autoCompactMode={autoCompactMode}
            autoCompactThresholdTokens={autoCompactThresholdTokens}
            fetchedModels={fetchedModels}
            fetching={fetching}
            fetchHint={fetchHint}
            needsFreshKey={needsFreshKey}
            hasUsableKey={hasUsableKey}
            onChangeProvider={selectProvider}
            onSelectOpenAiProfile={selectOpenAiProfile}
            onAddOpenAiProfile={addOpenAiProfile}
            onRenameOpenAiProfile={(id, name) => updateOpenAiDraft(id, { name })}
            onDeleteOpenAiProfile={deleteOpenAiProfile}
            onToggleClearOpenAiKey={(id, clearApiKey) => updateOpenAiDraft(id, { clearApiKey })}
            onChangeUrl={(p, val) => {
              if (p === 'gemini') setGeminiUrl(val)
              else {
                const loopback = isLoopbackUrlClient(val)
                updateOpenAiDraft(activeOpenai.id, {
                  baseUrl: val,
                  allowNoKey: loopback,
                  ...(!loopback ? { clearApiKey: false } : {}),
                })
              }
              setLlmDirty(true)
            }}
            onChangeKey={(p, val) => {
              if (p === 'gemini') setGeminiKey(val)
              else updateOpenAiDraft(activeOpenai.id, { apiKeyDraft: val, clearApiKey: false })
              setLlmDirty(true)
            }}
            onChangeModel={val => {
              setDefaultModel(val)
              if (provider === 'deepseek') updateOpenAiDraft(activeOpenai.id, { defaultModel: val })
              setLlmDirty(true)
            }}
            onChangeReactiveFollowup={val => {
              setReactiveFollowup(val)
              setLlmDirty(true)
            }}
            onChangeAutoCritiqueRetry={val => {
              setAutoCritiqueRetry(val)
              setLlmDirty(true)
            }}
            onChangeSamplingPreset={next => {
              setSamplingPreset(next)
              setSamplingDirty(true)
              setLlmDirty(true)
            }}
            onChangeDefaultThinkingLevel={next => {
              setDefaultThinkingLevel(next)
              setThinkingDirty(true)
              setLlmDirty(true)
            }}
            onChangeAutoCompactMode={next => {
              setAutoCompactMode(next)
              setAutoCompactDirty(true)
              setLlmDirty(true)
            }}
            onChangeAutoCompactThreshold={next => {
              setAutoCompactThresholdTokens(next)
              setAutoCompactDirty(true)
              setLlmDirty(true)
            }}
            onApplyPreset={applyPreset}
            onDiscover={() => void runDiscover(provider, activeUrl, activeKeyDraft, provider === 'deepseek' ? activeOpenai : undefined)}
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

        {activeTab === 'permissions' && (
          <PermissionsSettingsTab
            approvalMode={approvalMode}
            permissions={permissionsDraft}
            activeConversationId={activeConversationId}
            onChangeApprovalMode={next => {
              setApprovalMode(next)
              setApprovalDirty(true)
            }}
            onChangePermissions={next => {
              setPermissionsDraft(next)
              setPermissionsDirty(true)
            }}
          />
        )}

        {isGlobalSettingsTab && crossTabBlockHint && <Banner tone="warning" message={crossTabBlockHint} className="mt-3" />}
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
                disabled={saving || llmSaveBlocked || embSaveBlocked}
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
