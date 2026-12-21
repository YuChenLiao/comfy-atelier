import { Compass, LogOut, Sparkles } from 'lucide-react'

interface ModeHeaderBadgeProps {
  modeId: string
  modeName: string
  description?: string
  onExitCreator?: () => void
}

export function ModeHeaderBadge({
  modeId,
  modeName,
  description,
  onExitCreator,
}: ModeHeaderBadgeProps) {
  const isCreator = modeId === 'mode-creator'
  return (
    <div className="inline-flex items-center gap-1.5">
      <span
        title={description || `当前会话模式：${modeName}（已锁定）`}
        className={`inline-flex items-center gap-1 rounded-full border px-2.5 py-1 text-[11px] font-medium ${
          isCreator
            ? 'border-[var(--at-accent-border)] bg-[var(--at-accent-soft)] text-[var(--at-accent)]'
            : 'border-[var(--at-border)] bg-[var(--at-elevated)] text-[var(--at-ink-secondary)]'
        }`}
      >
        {isCreator ? <Sparkles className="h-3 w-3" /> : <Compass className="h-3 w-3 opacity-80" />}
        <span>{modeName}</span>
      </span>
      {isCreator && onExitCreator && (
        <button
          type="button"
          onClick={onExitCreator}
          title="退出向导并新建普通对话"
          className="inline-flex items-center gap-1 rounded-full border border-[var(--at-border)] bg-[var(--at-surface)] px-2 py-1 text-[10px] text-[var(--at-ink-secondary)] transition hover:border-[var(--at-accent-border)] hover:text-[var(--at-accent)]"
        >
          <LogOut className="h-3 w-3" />
          <span>退出向导</span>
        </button>
      )}
    </div>
  )
}
