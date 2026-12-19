import { useCallback, useEffect, useRef, useState } from 'react'
import { Check, Database, Loader2, RefreshCw, X } from 'lucide-react'
import type { LlmProviderId, ModelInfo, PublicSettings, ToolsetMode } from '@atelier/shared'
import { api } from '../api/client.js'

interface SettingsModalProps {
  settings: PublicSettings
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

export function SettingsModal({ settings, onClose, onSaved }: SettingsModalProps) {
  const [provider, setProvider] = useState<LlmProviderId>(settings.defaultProvider)
  const [defaultModel, setDefaultModel] = useState(settings.defaultModel)
  const [defaultToolset, setDefaultToolset] = useState<ToolsetMode>(settings.defaultToolset)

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

  useEffect(() => {
    mountedRef.current = true
    return () => {
      mountedRef.current = false
    }
  }, [])

  const activeUrl = urls[provider]
  const activeKeyDraft = keys[provider]
  const activeStatus = settings.providers[provider]
  const urlChanged = normalizedUrl(activeUrl) !== normalizedUrl(activeStatus.baseUrl ?? '')
  const needsFreshKey = activeStatus.hasApiKey && urlChanged && activeKeyDraft.trim() === ''
  const hasUsableKey = activeKeyDraft.trim() !== '' || (activeStatus.hasApiKey && !urlChanged)

  const runDiscover = useCallback(
    async (targetProvider: LlmProviderId, targetUrl: string, targetKey: string): Promise<void> => {
      const savedHasKey = settings.providers[targetProvider].hasApiKey
      const savedUrl = settings.providers[targetProvider].baseUrl ?? ''
      const sameAsSavedUrl = normalizedUrl(targetUrl) === normalizedUrl(savedUrl)
      if (!targetKey.trim() && !(savedHasKey && sameAsSavedUrl)) {
        setFetchedModels([])
        setFetchHint(null)
        return
      }
      setFetching(true)
      setFetchHint(null)
      try {
        const res = await api.discoverModels({
          provider: targetProvider,
          baseUrl: targetUrl.trim(),
          ...(targetKey.trim() ? { apiKey: targetKey.trim() } : {}),
        })
        if (!mountedRef.current) return
        if (res.ok && res.models.length > 0) {
          setFetchedModels(res.models)
          setFetchHint({ ok: true, text: `已拉取 ${res.models.length} 个模型` })
          setDefaultModel(prev => (res.models.some(m => m.id === prev) ? prev : res.models[0]!.id))
        } else {
          setFetchedModels([])
          setFetchHint({ ok: false, text: res.error || '未能拉取到模型' })
        }
      } catch (err) {
        if (!mountedRef.current) return
        setFetchedModels([])
        setFetchHint({ ok: false, text: err instanceof Error ? err.message : String(err) })
      } finally {
        if (mountedRef.current) setFetching(false)
      }
    },
    [settings.providers],
  )

  // 填写 / 修改 URL 或 API Key 后防抖自动拉取模型列表
  useEffect(() => {
    if (!hasUsableKey || !activeUrl.trim()) return
    const timer = setTimeout(() => {
      void runDiscover(provider, activeUrl, activeKeyDraft)
    }, 550)
    return () => clearTimeout(timer)
  }, [provider, activeUrl, activeKeyDraft, hasUsableKey, runDiscover])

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
        defaultToolset,
        ...(urls.deepseek.trim() ? { deepseekBaseUrl: urls.deepseek.trim() } : {}),
        ...(keys.deepseek.trim() ? { deepseekApiKey: keys.deepseek.trim() } : {}),
        ...(urls.gemini.trim() ? { geminiBaseUrl: urls.gemini.trim() } : {}),
        ...(keys.gemini.trim() ? { geminiApiKey: keys.gemini.trim() } : {}),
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
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/75 p-4 backdrop-blur-sm" onClick={onClose}>
      <div
        className="w-full max-w-lg rounded-2xl border border-white/[0.1] bg-[#12141a] p-5 shadow-2xl"
        onClick={e => e.stopPropagation()}
      >
        <div className="mb-4 flex items-center justify-between">
          <div>
            <h2 className="text-sm font-semibold text-zinc-100">模型与环境设置</h2>
            <p className="mt-0.5 text-[11px] text-zinc-500">填写 Base URL 与 API Key 后自动拉取可用模型</p>
          </div>
          <button type="button" onClick={onClose} className="rounded-lg p-1 text-zinc-400 hover:bg-white/[0.08]">
            <X className="h-4 w-4" />
          </button>
        </div>

        {/* 数据库状态条（防折行） */}
        <div className="mb-4 flex flex-wrap items-center gap-x-2.5 gap-y-1 rounded-lg border border-white/[0.07] bg-white/[0.03] px-3 py-2 text-xs text-zinc-300">
          <span className="inline-flex items-center gap-1.5 whitespace-nowrap">
            <Database className="h-3.5 w-3.5 shrink-0 text-amber-300" />
            {settings.database.driver === 'pglite' ? 'PGlite (PostgreSQL WASM)' : '外部 PostgreSQL'}
          </span>
          <span className={`whitespace-nowrap ${settings.database.pgvector ? 'text-emerald-400' : 'text-zinc-500'}`}>
            · pgvector {settings.database.pgvector ? '已启用' : '未启用'}
          </span>
          <span className={`whitespace-nowrap ${settings.database.pgTrgm ? 'text-emerald-400' : 'text-zinc-500'}`}>
            · pg_trgm {settings.database.pgTrgm ? '已启用' : '未启用'}
          </span>
        </div>

        {/* 快捷预设 */}
        <div className="mb-3 flex flex-wrap items-center gap-1.5">
          <span className="mr-1 text-[11px] text-zinc-500">快捷填入：</span>
          {PRESETS.map(p => {
            const active = provider === p.provider && activeUrl.replace(/\/+$/, '') === p.baseUrl
            return (
              <button
                key={p.label}
                type="button"
                onClick={() => applyPreset(p)}
                className={`rounded-md border px-2 py-0.5 text-[11px] transition ${
                  active
                    ? 'border-amber-400/40 bg-amber-400/15 text-amber-200'
                    : 'border-white/[0.09] bg-white/[0.03] text-zinc-400 hover:bg-white/[0.07] hover:text-zinc-200'
                }`}
              >
                {p.label}
              </button>
            )
          })}
        </div>

        <div className="space-y-3 text-xs">
          {/* 协议切换 */}
          <div className="grid grid-cols-2 gap-3">
            <label className="space-y-1">
              <span className="text-zinc-400">接口协议</span>
              <select
                value={provider}
                onChange={e => {
                  setProvider(e.target.value as LlmProviderId)
                  setFetchHint(null)
                }}
                className="w-full rounded-lg border border-white/[0.1] bg-[#181b23] px-2.5 py-2 text-zinc-100 outline-none focus:border-amber-400/50"
              >
                <option value="deepseek">OpenAI 兼容（DeepSeek / 中转）</option>
                <option value="gemini">Gemini 原生接口</option>
              </select>
            </label>

            <label className="space-y-1">
              <span className="text-zinc-400">默认工具集档位</span>
              <select
                value={defaultToolset}
                onChange={e => setDefaultToolset(e.target.value as ToolsetMode)}
                className="w-full rounded-lg border border-white/[0.1] bg-[#181b23] px-2.5 py-2 text-zinc-100 outline-none focus:border-amber-400/50"
              >
                <option value="lite">lite（5 核心工具）</option>
                <option value="core">core（8 工程工具）</option>
                <option value="full">full（15 全量工具）</option>
              </select>
            </label>
          </div>

          {/* Base URL */}
          <label className="block space-y-1">
            <span className="text-zinc-400">Base URL</span>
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
              className="w-full rounded-lg border border-white/[0.1] bg-[#181b23] px-2.5 py-2 font-mono text-zinc-100 outline-none focus:border-amber-400/50"
            />
          </label>

          {/* API Key */}
          <label className="block space-y-1">
            <span className="flex items-center justify-between text-zinc-400">
              <span>API Key</span>
              <span className="font-mono text-[10px] text-zinc-500">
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
              className="w-full rounded-lg border border-white/[0.1] bg-[#181b23] px-2.5 py-2 font-mono text-zinc-100 outline-none focus:border-amber-400/50"
            />
          </label>

          {/* 模型选择 + 自动拉取状态 */}
          <div className="space-y-1">
            <div className="flex items-center justify-between">
              <span className="text-zinc-400">默认模型</span>
              <div className="flex items-center gap-2">
                {fetchHint && (
                  <span className={`text-[11px] ${fetchHint.ok ? 'text-emerald-400' : 'text-amber-300'}`}>
                    {fetchHint.text}
                  </span>
                )}
                <button
                  type="button"
                  disabled={fetching || !hasUsableKey}
                  onClick={() => void runDiscover(provider, activeUrl, activeKeyDraft)}
                  className="inline-flex items-center gap-1 rounded-md border border-white/[0.1] bg-white/[0.04] px-2 py-0.5 text-[11px] text-zinc-300 transition hover:bg-white/[0.09] disabled:opacity-40"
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
                className="w-full rounded-lg border border-white/[0.1] bg-[#181b23] px-2.5 py-2 font-mono text-zinc-100 outline-none focus:border-amber-400/50"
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
                className="w-full rounded-lg border border-white/[0.1] bg-[#181b23] px-2.5 py-2 font-mono text-zinc-100 outline-none focus:border-amber-400/50"
              />
            )}
          </div>
        </div>

        {error && <div className="mt-3 rounded-lg bg-rose-500/15 px-3 py-2 text-xs text-rose-200">{error}</div>}

        <div className="mt-5 flex justify-end gap-2">
          <button
            type="button"
            onClick={onClose}
            className="rounded-lg border border-white/[0.1] px-3.5 py-2 text-xs text-zinc-300 hover:bg-white/[0.06]"
          >
            取消
          </button>
          <button
            type="button"
            onClick={save}
            disabled={saving || needsFreshKey}
            className="inline-flex items-center gap-1.5 rounded-lg bg-amber-400 px-4 py-2 text-xs font-semibold text-zinc-950 transition hover:bg-amber-300 disabled:opacity-50"
          >
            <Check className="h-3.5 w-3.5" />
            {saving ? '保存中…' : '保存设置'}
          </button>
        </div>
      </div>
    </div>
  )
}
