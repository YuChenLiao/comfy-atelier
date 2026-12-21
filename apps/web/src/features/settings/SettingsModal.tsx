import { useCallback, useEffect, useRef, useState } from 'react'
import { Check, Database, Loader2, RefreshCw, X } from 'lucide-react'
import type { LlmProviderId, ModelInfo, PublicSettings, ReactiveFollowupMode } from '@atelier/shared'
import { api } from '../../api/client.js'
import {
  buildEmbeddingUpdatePayload,
  createEmbeddingDraft,
  EmbeddingSettingsTab,
  isEmbeddingFreshKeyRequired,
} from './EmbeddingSettingsTab.js'
import type { EmbeddingDraft } from './EmbeddingSettingsTab.js'

export type SettingsModalTab = 'llm' | 'embedding'

interface SettingsModalProps {
  settings: PublicSettings
  initialTab?: SettingsModalTab
  onClose: () => void
  onSaved: (next: PublicSettings) => void
}

const PRESETS: Array<{ label: string; provider: LlmProviderId; baseUrl: string }> = [
  { label: 'DeepSeek', provider: 'deepseek', baseUrl: 'https://api.deepseek.com' },
  { label: 'Gemini', provider: 'gemini', baseUrl: 'https://generativelanguage.googleapis.com' },
  { label: 'OpenRouter', provider: 'deepseek', baseUrl: 'https://openrouter.ai/api/v1' },
  { label: '硅基流动', provider: 'deepseek', baseUrl: 'https://api.siliconflow.cn/v1' },
]

function normalizedUrl(raw: string): string {
  return raw.trim().replace(/\/+$/, '')
}

export function SettingsModal({ settings, initialTab = 'llm', onClose, onSaved }: SettingsModalProps) {
  const [activeTab, setActiveTab] = useState<SettingsModalTab>(initialTab)
  const [provider, setProvider] = useState<LlmProviderId>(settings.defaultProvider)
  const [defaultModel, setDefaultModel] = useState(settings.defaultModel)
  const [reactiveFollowup, setReactiveFollowup] = useState<ReactiveFollowupMode>(settings.reactiveFollowup)
  const [autoCritiqueRetry, setAutoCritiqueRetry] = useState<boolean>(Boolean(settings.autoCritiqueRetry))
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

  // 填写 / 修改 URL 或 API Key 后防抖自动拉取模型列表（仅在模型与对话 Tab 激活时运行）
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

  const applyPreset = (preset: (typeof PRESETS)[number]): void => {
    setProvider(preset.provider)
    setUrls(prev => ({ ...prev, [preset.provider]: preset.baseUrl }))
    setFetchHint(null)
  }

  const save = async (): Promise<void> => {
    setSaving(true)
    setError('')
    try {
      const updated = await api.updateSettings({
        defaultProvider: provider,
        defaultModel: defaultModel.trim() || (provider === 'gemini' ? 'gemini-carbon' : 'deepseek-chat'),
        reactiveFollowup,
        autoCritiqueRetry: reactiveFollowup === 'off' ? false : autoCritiqueRetry,
        ...(urls.deepseek.trim() ? { deepseekBaseUrl: urls.deepseek.trim() } : {}),
        ...(keys.deepseek.trim() ? { deepseekApiKey: keys.deepseek.trim() } : {}),
        ...(urls.gemini.trim() ? { geminiBaseUrl: urls.gemini.trim() } : {}),
        ...(keys.gemini.trim() ? { geminiApiKey: keys.gemini.trim() } : {}),
        ...(embeddingDirty ? { embedding: buildEmbeddingUpdatePayload(embeddingDraft, settings.embedding) } : {}),
      })
      onSaved(updated)
      onClose()
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err))
    } finally {
      setSaving(false)
    }
  }

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4 backdrop-blur-sm dark:bg-black/75" onClick={onClose}>
      <div
        className="w-full max-w-lg rounded-2xl border border-[var(--at-border-strong)] bg-[var(--at-surface)] p-5 text-[var(--at-ink)] shadow-2xl"
        onClick={e => e.stopPropagation()}
      >
        <div className="mb-3 flex items-center justify-between">
          <div>
            <h2 className="text-sm font-semibold text-[var(--at-ink)]">模型与环境设置</h2>
            <p className="mt-0.5 text-[11px] text-[var(--at-ink-muted)]">配置对话模型与知识库 Embedding 引擎</p>
          </div>
          <button type="button" onClick={onClose} className="rounded-lg p-1 text-[var(--at-ink-muted)] hover:bg-[var(--at-hover)] hover:text-[var(--at-ink)]">
            <X className="h-4 w-4" />
          </button>
        </div>

        <div className="mb-4 grid grid-cols-2 gap-1 rounded-lg border border-[var(--at-border)] bg-[var(--at-elevated)] p-1 text-xs">
          <button
            type="button"
            onClick={() => setActiveTab('llm')}
            className={`rounded-md px-2.5 py-1.5 font-medium transition ${
              activeTab === 'llm'
                ? 'bg-[var(--at-surface)] text-[var(--at-accent)] shadow-2xs'
                : 'text-[var(--at-ink-secondary)] hover:text-[var(--at-ink)]'
            }`}
          >
            模型与对话
          </button>
          <button
            type="button"
            onClick={() => setActiveTab('embedding')}
            className={`rounded-md px-2.5 py-1.5 font-medium transition ${
              activeTab === 'embedding'
                ? 'bg-[var(--at-surface)] text-[var(--at-accent)] shadow-2xs'
                : 'text-[var(--at-ink-secondary)] hover:text-[var(--at-ink)]'
            }`}
          >
            Embedding 引擎
          </button>
        </div>

        {activeTab === 'embedding' ? (
          <EmbeddingSettingsTab
            draft={embeddingDraft}
            saved={settings.embedding}
            dirty={embeddingDirty}
            onChange={next => {
              setEmbeddingDraft(next)
              setEmbeddingDirty(true)
            }}
          />
        ) : (
          <>

        {/* 数据库状态条（防折行） */}
        <div className="mb-4 flex flex-wrap items-center gap-x-2.5 gap-y-1 rounded-lg border border-[var(--at-border)] bg-[var(--at-elevated)] px-3 py-2 text-xs text-[var(--at-ink-secondary)]">
          <span className="inline-flex items-center gap-1.5 whitespace-nowrap">
            <Database className="h-3.5 w-3.5 shrink-0 text-[var(--at-accent)]" />
            {settings.database.driver === 'pglite' ? 'PGlite (PostgreSQL WASM)' : '外部 PostgreSQL'}
          </span>
          <span className={`whitespace-nowrap ${settings.database.pgvector ? 'text-emerald-600 dark:text-emerald-400' : 'text-[var(--at-ink-muted)]'}`}>
            · pgvector {settings.database.pgvector ? '已启用' : '未启用'}
          </span>
          <span className={`whitespace-nowrap ${settings.database.pgTrgm ? 'text-emerald-600 dark:text-emerald-400' : 'text-[var(--at-ink-muted)]'}`}>
            · pg_trgm {settings.database.pgTrgm ? '已启用' : '未启用'}
          </span>
        </div>

        {/* 快捷预设 */}
        <div className="mb-3 flex flex-wrap items-center gap-1.5">
          <span className="mr-1 text-[11px] text-[var(--at-ink-muted)]">快捷填入：</span>
          {PRESETS.map(p => {
            const active = provider === p.provider && activeUrl.replace(/\/+$/, '') === p.baseUrl
            return (
              <button
                key={p.label}
                type="button"
                onClick={() => applyPreset(p)}
                className={`rounded-md border px-2 py-0.5 text-[11px] transition ${
                  active
                    ? 'border-[var(--at-accent-border)] bg-[var(--at-accent-soft)] text-[var(--at-accent)]'
                    : 'border-[var(--at-border)] bg-[var(--at-elevated)] text-[var(--at-ink-secondary)] hover:bg-[var(--at-hover)] hover:text-[var(--at-ink)]'
                }`}
              >
                {p.label}
              </button>
            )
          })}
        </div>

        <div className="space-y-3 text-xs">
          {/* 协议切换 */}
          <label className="block space-y-1">
            <span className="text-[var(--at-ink-secondary)]">接口协议</span>
            <select
              value={provider}
              onChange={e => {
                setProvider(e.target.value as LlmProviderId)
                setFetchHint(null)
              }}
              className="w-full rounded-lg border border-[var(--at-border-strong)] bg-[var(--at-elevated)] px-2.5 py-2 text-[var(--at-ink)] outline-none focus:border-[var(--at-accent)]"
            >
              <option value="deepseek">OpenAI 兼容（DeepSeek / 中转）</option>
              <option value="gemini">Gemini 原生接口</option>
            </select>
          </label>

          {/* Base URL */}
          <label className="block space-y-1">
            <span className="text-[var(--at-ink-secondary)]">Base URL</span>
            <input
              value={activeUrl}
              onChange={e => {
                const val = e.target.value
                setUrls(prev => ({ ...prev, [provider]: val }))
                if (/generativelanguage\.googleapis\.com/i.test(val) && provider !== 'gemini') {
                  setProvider('gemini')
                  setUrls(prev => ({ ...prev, gemini: val }))
                }
              }}
              placeholder={provider === 'gemini' ? 'https://generativelanguage.googleapis.com' : 'https://api.deepseek.com'}
              className="w-full rounded-lg border border-[var(--at-border-strong)] bg-[var(--at-elevated)] px-2.5 py-2 font-mono text-[var(--at-ink)] outline-none focus:border-[var(--at-accent)]"
            />
          </label>

          {/* API Key */}
          <label className="block space-y-1">
            <span className="flex items-center justify-between text-[var(--at-ink-secondary)]">
              <span>API Key</span>
              <span className="font-mono text-[10px] text-[var(--at-ink-muted)]">
                {needsFreshKey
                  ? '地址已变更 · 需重新填写 Key'
                  : activeStatus.hasApiKey
                    ? `已保存 (${activeStatus.apiKeyHint}) · 留空保留`
                    : '未配置'}
              </span>
            </span>
            <input
              type="password"
              value={activeKeyDraft}
              onChange={e => setKeys(prev => ({ ...prev, [provider]: e.target.value }))}
              placeholder={provider === 'gemini' ? 'AIza...' : 'sk-...'}
              className="w-full rounded-lg border border-[var(--at-border-strong)] bg-[var(--at-elevated)] px-2.5 py-2 font-mono text-[var(--at-ink)] outline-none focus:border-[var(--at-accent)]"
            />
          </label>

          {/* 模型选择 + 自动拉取状态 */}
          <div className="space-y-1">
            <div className="flex items-center justify-between">
              <span className="text-[var(--at-ink-secondary)]">默认模型</span>
              <div className="flex items-center gap-2">
                {fetchHint && (
                  <span className={`text-[11px] ${fetchHint.ok ? 'text-emerald-600 dark:text-emerald-400' : 'text-amber-600 dark:text-amber-300'}`}>
                    {fetchHint.text}
                  </span>
                )}
                <button
                  type="button"
                  disabled={fetching || !hasUsableKey}
                  onClick={() => void runDiscover(provider, activeUrl, activeKeyDraft)}
                  className="inline-flex items-center gap-1 rounded-md border border-[var(--at-border-strong)] bg-[var(--at-elevated)] px-2 py-0.5 text-[11px] text-[var(--at-ink-secondary)] transition hover:border-[var(--at-accent-border)] hover:text-[var(--at-accent)] disabled:opacity-40"
                >
                  {fetching ? <Loader2 className="h-3 w-3 animate-spin" /> : <RefreshCw className="h-3 w-3" />}
                  拉取模型
                </button>
              </div>
            </div>

            {fetchedModels.length > 0 ? (
              <select
                value={defaultModel}
                onChange={e => setDefaultModel(e.target.value)}
                className="w-full rounded-lg border border-[var(--at-border-strong)] bg-[var(--at-elevated)] px-2.5 py-2 font-mono text-[var(--at-ink)] outline-none focus:border-[var(--at-accent)]"
              >
                {!fetchedModels.some(m => m.id === defaultModel) && (
                  <option value={defaultModel}>{defaultModel}</option>
                )}
                {fetchedModels.map(m => (
                  <option key={m.id} value={m.id}>
                    {m.label !== m.id ? `${m.label} (${m.id})` : m.id}
                  </option>
                ))}
              </select>
            ) : (
              <input
                value={defaultModel}
                onChange={e => setDefaultModel(e.target.value)}
                placeholder={provider === 'gemini' ? 'gemini-carbon' : 'deepseek-chat'}
                className="w-full rounded-lg border border-[var(--at-border-strong)] bg-[var(--at-elevated)] px-2.5 py-2 font-mono text-[var(--at-ink)] outline-none focus:border-[var(--at-accent)]"
              />
            )}
          </div>

          {/* 后台出图完成后自动汇报 */}
          <label className="block space-y-1">
            <span className="text-[var(--at-ink-secondary)]">后台出图完成后自动汇报</span>
            <select
              aria-label="后台出图完成后自动汇报"
              value={reactiveFollowup}
              onChange={e => setReactiveFollowup(e.target.value as ReactiveFollowupMode)}
              className="w-full rounded-lg border border-[var(--at-border-strong)] bg-[var(--at-elevated)] px-2.5 py-2 text-[var(--at-ink)] outline-none focus:border-[var(--at-accent)]"
            >
              <option value="done-only">仅成功时自动简评（推荐）</option>
              <option value="all">成功与失败均自动汇报</option>
              <option value="off">关闭（仅静默更新卡片）</option>
            </select>
          </label>

          {/* 自动审图微调重试（默认关闭） */}
          <label
            className={`flex items-start gap-2 rounded-lg border border-[var(--at-border)] bg-[var(--at-elevated)] px-2.5 py-2 ${
              reactiveFollowup === 'off' ? 'opacity-55' : 'cursor-pointer'
            }`}
          >
            <input
              type="checkbox"
              aria-label="出图异常时自动审图并微调重跑"
              checked={reactiveFollowup !== 'off' && autoCritiqueRetry}
              disabled={reactiveFollowup === 'off'}
              onChange={e => setAutoCritiqueRetry(e.target.checked)}
              className="mt-0.5 h-3.5 w-3.5 rounded accent-[var(--at-accent)]"
            />
            <span className="space-y-0.5">
              <span className="block font-medium text-[var(--at-ink)]">出图异常时自动审图并微调重跑（最多 2 次）</span>
              <span className="block text-[10px] text-[var(--at-ink-muted)]">
                {reactiveFollowup === 'off'
                  ? '需先开启上方的「后台出图完成后自动汇报」才会生效'
                  : '仅在审图确认废图或严重崩坏时触发，禁止批量重跑'}
              </span>
            </span>
          </label>
        </div>
          </>
        )}

        {error && <div className="mt-3 rounded-lg bg-rose-500/15 px-3 py-2 text-xs text-rose-700 dark:text-rose-200">{error}</div>}

        <div className="mt-5 flex justify-end gap-2">
          <button
            type="button"
            onClick={onClose}
            className="rounded-lg border border-[var(--at-border-strong)] px-3.5 py-2 text-xs text-[var(--at-ink-secondary)] hover:bg-[var(--at-hover)]"
          >
            取消
          </button>
          <button
            type="button"
            onClick={save}
            disabled={saving || needsFreshKey || needsFreshEmbKey}
            className="inline-flex items-center gap-1.5 rounded-lg bg-[var(--at-accent)] px-4 py-2 text-xs font-semibold text-[var(--at-accent-fg)] transition hover:bg-[var(--at-accent-hover)] disabled:opacity-50"
          >
            <Check className="h-3.5 w-3.5" />
            {saving ? '保存中…' : '保存设置'}
          </button>
        </div>
      </div>
    </div>
  )
}
