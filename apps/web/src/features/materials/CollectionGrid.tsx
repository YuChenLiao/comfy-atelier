import { BookmarkPlus, Layers, MessageSquarePlus, Pencil, Trash2 } from 'lucide-react'
import type { MaterialCollectionHitDto } from '@atelier/shared'

interface CollectionGridProps {
  items: MaterialCollectionHitDto[]
  onOpen: (col: MaterialCollectionHitDto) => void
  onAddToChat: (col: MaterialCollectionHitDto) => void
  onClone?: (col: MaterialCollectionHitDto) => void
  onEdit?: (col: MaterialCollectionHitDto) => void
  onDelete?: (col: MaterialCollectionHitDto) => void
}

export function CollectionGrid({
  items,
  onOpen,
  onAddToChat,
  onClone,
  onEdit,
  onDelete,
}: CollectionGridProps) {
  if (items.length === 0) {
    return (
      <div className="flex flex-col items-center justify-center py-12 text-center text-xs text-[var(--at-ink-muted)]">
        <Layers className="mb-2 h-6 w-6 opacity-45" />
        <div>暂无组合卡</div>
      </div>
    )
  }

  return (
    <div className="grid grid-cols-[repeat(auto-fill,minmax(220px,1fr))] gap-2.5">
      {items.map(col => {
        const isPersonal = col.packId === 'personal'
        return (
          <div
            key={col.ref}
            className="flex flex-col justify-between rounded-xl border border-[var(--at-border-strong)] bg-[var(--at-surface)] p-3 text-xs shadow-2xs transition hover:border-[var(--at-accent-border)]"
          >
            <div onClick={() => onOpen(col)} className="cursor-pointer space-y-1.5">
              <div className="flex items-center justify-between gap-2">
                <span className="truncate font-semibold text-[var(--at-ink)]">{col.name}</span>
                <span className="shrink-0 rounded bg-[var(--at-elevated)] px-1.5 py-0.5 text-[10px] text-[var(--at-ink-muted)]">
                  {col.refs.length} 项
                </span>
              </div>
              {col.description && (
                <p className="line-clamp-2 text-[11px] text-[var(--at-ink-secondary)]">{col.description}</p>
              )}
              {col.prompt && (
                <p className="line-clamp-2 rounded bg-[var(--at-elevated)] px-2 py-1 font-mono text-[10px] text-[var(--at-ink-secondary)]">
                  {col.prompt}
                </p>
              )}
            </div>

            <div className="mt-2.5 flex items-center justify-between border-t border-[var(--at-border)] pt-2">
              <button
                type="button"
                onClick={() => onAddToChat(col)}
                className="inline-flex items-center gap-1 rounded-md px-1.5 py-1 text-[11px] font-medium text-[var(--at-accent)] hover:bg-[var(--at-accent-soft)]"
              >
                <MessageSquarePlus className="h-3.5 w-3.5" /> 加入对话
              </button>
              <div className="flex items-center gap-1">
                {isPersonal ? (
                  <>
                    {onEdit && (
                      <button
                        type="button"
                        title="编辑组合卡"
                        onClick={() => onEdit(col)}
                        className="rounded-md p-1 text-[var(--at-ink-secondary)] hover:bg-[var(--at-hover)]"
                      >
                        <Pencil className="h-3.5 w-3.5" />
                      </button>
                    )}
                    {onDelete && (
                      <button
                        type="button"
                        title="删除组合卡"
                        onClick={() => onDelete(col)}
                        className="rounded-md p-1 text-[var(--at-ink-secondary)] hover:bg-rose-500/10 hover:text-rose-600"
                      >
                        <Trash2 className="h-3.5 w-3.5" />
                      </button>
                    )}
                  </>
                ) : onClone ? (
                  <button
                    type="button"
                    title="另存为个人组合卡"
                    onClick={() => onClone(col)}
                    className="rounded-md p-1 text-[var(--at-ink-secondary)] hover:bg-[var(--at-hover)]"
                  >
                    <BookmarkPlus className="h-3.5 w-3.5" />
                  </button>
                ) : null}
              </div>
            </div>
          </div>
        )
      })}
    </div>
  )
}
