import { Plus, Trash2 } from 'lucide-react'
import { isLoopbackUrlClient, profileNeedsFreshKey } from './openai-profiles-draft.js'
import type { OpenAiProfileDraft } from './openai-profiles-draft.js'

interface OpenAiProfilesBarProps {
  drafts: OpenAiProfileDraft[]
  activeId: string
  onSelect: (id: string) => void
  onAdd: () => void
  onRename: (id: string, name: string) => void
  onDelete: (id: string) => void
  onToggleClearKey: (id: string, clear: boolean) => void
}

export function OpenAiProfilesBar({
  drafts,
  activeId,
  onSelect,
  onAdd,
  onRename,
  onDelete,
  onToggleClearKey,
}: OpenAiProfilesBarProps) {
  const active = drafts.find(d => d.id === activeId) ?? drafts[0]
  if (!active) return null
  const isLoopback = isLoopbackUrlClient(active.baseUrl)

  return (
    <div className="space-y-2 rounded-lg border border-[var(--at-border)] bg-[var(--at-elevated)]/65 p-2.5 text-xs">
      <div className="flex flex-wrap items-center justify-between gap-1.5">
        <span className="text-[11px] font-medium text-[var(--at-ink-secondary)]">
          OpenAI 兼容配置档案 ({drafts.length})
        </span>
        <button
          type="button"
          onClick={onAdd}
          disabled={drafts.length >= 20}
          className="inline-flex items-center gap-1 rounded-md border border-[var(--at-border-strong)] bg-[var(--at-surface)] px-2 py-0.5 text-[11px] text-[var(--at-ink-secondary)] transition hover:border-[var(--at-accent-border)] hover:text-[var(--at-accent)] disabled:opacity-40"
        >
          <Plus className="h-3 w-3" />
          新建配置
        </button>
      </div>

      <div role="tablist" aria-label="OpenAI 兼容配置列表" className="flex flex-wrap gap-1.5">
        {drafts.map(p => {
          const selected = p.id === active.id
          const displayName = p.name.trim() || '未命名配置'
          const blocked = profileNeedsFreshKey(p)
          return (
            <button
              key={p.id}
              type="button"
              role="tab"
              aria-selected={selected}
              aria-label={`切换配置：${displayName}`}
              onClick={() => onSelect(p.id)}
              className={`inline-flex items-center gap-1 rounded-md border px-2 py-1 text-[11px] font-medium transition ${
                selected
                  ? 'border-[var(--at-accent-border)] bg-[var(--at-accent-soft)] text-[var(--at-accent)]'
                  : 'border-[var(--at-border)] bg-[var(--at-surface)] text-[var(--at-ink-secondary)] hover:bg-[var(--at-hover)] hover:text-[var(--at-ink)]'
              }`}
            >
              <span>{displayName}</span>
              {blocked && (
                <span aria-label="需补填 API Key" title="该配置修改了地址，需补填 API Key" className="h-1.5 w-1.5 rounded-full bg-amber-500" />
              )}
            </button>
          )
        })}
      </div>

      <div className="flex items-center gap-2">
        <label className="flex min-w-0 flex-1 items-center gap-1.5">
          <span className="shrink-0 text-[11px] text-[var(--at-ink-muted)]">名称</span>
          <input
            aria-label="配置名称"
            value={active.name}
            maxLength={60}
            onChange={e => onRename(active.id, e.target.value)}
            placeholder="例如：DeepSeek / Ollama 本地 / OpenRouter"
            className="at-input py-1 text-[11px]"
          />
        </label>
        <button
          type="button"
          aria-label="删除当前配置"
          disabled={drafts.length <= 1}
          onClick={() => onDelete(active.id)}
          title={drafts.length <= 1 ? '至少保留一个配置' : '删除当前配置'}
          className="inline-flex h-7 w-7 shrink-0 items-center justify-center rounded-md border border-[var(--at-border)] bg-[var(--at-surface)] text-[var(--at-ink-muted)] transition hover:border-rose-500/40 hover:text-rose-600 disabled:opacity-35 dark:hover:text-rose-300"
        >
          <Trash2 className="h-3.5 w-3.5" />
        </button>
      </div>

      {isLoopback && (
        <div className="flex flex-wrap items-center justify-between gap-2 text-[10px] text-emerald-700 dark:text-emerald-300">
          <span>本机回环地址（Ollama / LM Studio / vLLM）· API Key 可留空</span>
          {active.hasSavedKey && (
            <label className="inline-flex cursor-pointer items-center gap-1 text-[var(--at-ink-secondary)]">
              <input
                type="checkbox"
                checked={active.clearApiKey}
                onChange={e => onToggleClearKey(active.id, e.target.checked)}
                className="h-3 w-3 rounded accent-[var(--at-accent)]"
              />
              <span>清空旧 Key</span>
            </label>
          )}
        </div>
      )}
    </div>
  )
}
