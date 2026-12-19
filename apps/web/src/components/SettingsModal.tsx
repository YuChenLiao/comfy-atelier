import { useState } from 'react'
import { Check, Database, X } from 'lucide-react'
import type { LlmProviderId, PublicSettings, ToolsetMode } from '@atelier/shared'
import { api } from '../api/client.js'

interface SettingsModalProps {
  settings: PublicSettings
  onClose: () => void
  onSaved: (next: PublicSettings) => void
}

export function SettingsModal({ settings, onClose, onSaved }: SettingsModalProps) {
  const [defaultProvider, setDefaultProvider] = useState<LlmProviderId>(settings.defaultProvider)
  const [defaultModel, setDefaultModel] = useState(settings.defaultModel)
  const [defaultToolset, setDefaultToolset] = useState<ToolsetMode>(settings.defaultToolset)
  const [deepseekApiKey, setDeepseekApiKey] = useState('')
  const [deepseekBaseUrl, setDeepseekBaseUrl] = useState(settings.providers.deepseek.baseUrl ?? 'https://api.deepseek.com')
  const [geminiApiKey, setGeminiApiKey] = useState('')
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState('')

  const save = async (): Promise<void> => {
    setSaving(true)
    setError('')
    try {
      const updated = await api.updateSettings({
        defaultProvider,
        defaultModel,
        defaultToolset,
        ...(deepseekApiKey.trim() ? { deepseekApiKey: deepseekApiKey.trim() } : {}),
        ...(deepseekBaseUrl.trim() ? { deepseekBaseUrl: deepseekBaseUrl.trim() } : {}),
        ...(geminiApiKey.trim() ? { geminiApiKey: geminiApiKey.trim() } : {}),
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
            <p className="mt-0.5 text-[11px] text-zinc-500">API Key 留空则保持现有值，界面仅展示脱敏尾号</p>
          </div>
          <button type="button" onClick={onClose} className="rounded-lg p-1 text-zinc-400 hover:bg-white/[0.08]">
            <X className="h-4 w-4" />
          </button>
        </div>

        <div className="mb-4 flex items-center gap-2 rounded-lg border border-white/[0.07] bg-white/[0.03] px-3 py-2 text-xs text-zinc-300">
          <Database className="h-3.5 w-3.5 text-amber-300" />
          <span>数据库：{settings.database.driver === 'pglite' ? 'PGlite (内嵌 PostgreSQL WASM)' : '外部 PostgreSQL'}</span>
          <span className={settings.database.pgvector ? 'text-emerald-400' : 'text-zinc-500'}>
            · pgvector {settings.database.pgvector ? '已启用' : '未启用'}
          </span>
          <span className={settings.database.pgTrgm ? 'text-emerald-400' : 'text-zinc-500'}>
            · pg_trgm {settings.database.pgTrgm ? '已启用' : '未启用'}
          </span>
        </div>

        <div className="space-y-3 text-xs">
          <div className="grid grid-cols-2 gap-3">
            <label className="space-y-1">
              <span className="text-zinc-400">默认 Provider</span>
              <select
                value={defaultProvider}
                onChange={e => setDefaultProvider(e.target.value as LlmProviderId)}
                className="w-full rounded-lg border border-white/[0.1] bg-[#181b23] px-2.5 py-2 text-zinc-100 outline-none focus:border-amber-400/50"
              >
                <option value="deepseek">DeepSeek</option>
                <option value="gemini">Gemini</option>
              </select>
            </label>
            <label className="space-y-1">
              <span className="text-zinc-400">默认工具集档位</span>
              <select
                value={defaultToolset}
                onChange={e => setDefaultToolset(e.target.value as ToolsetMode)}
                className="w-full rounded-lg border border-white/[0.1] bg-[#181b23] px-2.5 py-2 text-zinc-100 outline-none focus:border-amber-400/50"
              >
                <option value="lite">lite（5 个核心工具，最省 Token）</option>
                <option value="core">core（8 个工程/批跑工具）</option>
                <option value="full">full（全部 15 个工具含素材库）</option>
              </select>
            </label>
          </div>

          <label className="block space-y-1">
            <span className="text-zinc-400">默认模型 ID</span>
            <input
              value={defaultModel}
              onChange={e => setDefaultModel(e.target.value)}
              placeholder="例如 deepseek-chat / gemini-carbon"
              className="w-full rounded-lg border border-white/[0.1] bg-[#181b23] px-2.5 py-2 text-zinc-100 outline-none focus:border-amber-400/50"
            />
          </label>

          <label className="block space-y-1">
            <span className="flex items-center justify-between text-zinc-400">
              <span>DeepSeek API Key</span>
              <span className="font-mono text-[10px] text-zinc-500">
                {settings.providers.deepseek.hasApiKey ? `已配置 (${settings.providers.deepseek.apiKeyHint})` : '未配置'}
              </span>
            </span>
            <input
              type="password"
              value={deepseekApiKey}
              onChange={e => setDeepseekApiKey(e.target.value)}
              placeholder="sk-..."
              className="w-full rounded-lg border border-white/[0.1] bg-[#181b23] px-2.5 py-2 text-zinc-100 outline-none focus:border-amber-400/50"
            />
          </label>

          <label className="block space-y-1">
            <span className="text-zinc-400">DeepSeek Base URL</span>
            <input
              value={deepseekBaseUrl}
              onChange={e => setDeepseekBaseUrl(e.target.value)}
              className="w-full rounded-lg border border-white/[0.1] bg-[#181b23] px-2.5 py-2 text-zinc-100 outline-none focus:border-amber-400/50"
            />
          </label>

          <label className="block space-y-1">
            <span className="flex items-center justify-between text-zinc-400">
              <span>Gemini API Key</span>
              <span className="font-mono text-[10px] text-zinc-500">
                {settings.providers.gemini.hasApiKey ? `已配置 (${settings.providers.gemini.apiKeyHint})` : '未配置'}
              </span>
            </span>
            <input
              type="password"
              value={geminiApiKey}
              onChange={e => setGeminiApiKey(e.target.value)}
              placeholder="AIza..."
              className="w-full rounded-lg border border-white/[0.1] bg-[#181b23] px-2.5 py-2 text-zinc-100 outline-none focus:border-amber-400/50"
            />
          </label>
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
            disabled={saving}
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
