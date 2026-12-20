import { Plus, Trash2, Settings, Sparkles, MessageSquare } from 'lucide-react'
import type { ConversationDto } from '@atelier/shared'
import { useResizableWidth } from './useResizableWidth.js'

interface SidebarProps {
  conversations: ConversationDto[]
  activeId: string | null
  streamingIds?: ReadonlySet<string>
  disabled?: boolean
  onSelect: (id: string) => void
  onCreate: () => void
  onDelete: (id: string) => void
  onOpenSettings: () => void
}

export function Sidebar({
  conversations,
  activeId,
  streamingIds,
  disabled,
  onSelect,
  onCreate,
  onDelete,
  onOpenSettings,
}: SidebarProps) {
  const { width, isResizing, handleProps } = useResizableWidth({
    storageKey: 'atelier-left-sidebar-width',
    defaultWidth: 256,
    minWidth: 200,
    maxWidth: 420,
    minRemainingWidth: 520,
    edge: 'right',
  })

  return (
    <aside
      style={{ width }}
      className="relative flex h-full shrink-0 flex-col border-r border-[var(--at-border)] bg-[var(--at-sidebar)]"
    >
      <div className="flex items-center gap-2.5 px-4 py-4">
        <div className="flex h-8 w-8 items-center justify-center rounded-lg bg-[var(--at-accent)] text-[var(--at-accent-fg)] shadow-xs">
          <Sparkles className="h-4 w-4" />
        </div>
        <div className="min-w-0">
          <div className="truncate text-sm font-semibold tracking-tight text-[var(--at-ink)]">Comfy Atelier</div>
          <div className="truncate text-[11px] text-[var(--at-ink-muted)]">对话式创作画室</div>
        </div>
      </div>

      <div className="px-3 pb-3">
        <button
          type="button"
          disabled={disabled}
          onClick={onCreate}
          className="flex w-full items-center justify-center gap-1.5 rounded-lg border border-[var(--at-border-strong)] bg-[var(--at-surface)] px-3 py-2 text-xs font-medium text-[var(--at-ink)] shadow-2xs transition hover:border-[var(--at-accent-border)] hover:bg-[var(--at-accent-soft)] hover:text-[var(--at-accent)] disabled:cursor-not-allowed disabled:opacity-45"
        >
          <Plus className="h-3.5 w-3.5" />
          新建画室对话
        </button>
      </div>

      <div className="flex-1 overflow-y-auto px-2 pb-3">
        {conversations.length === 0 ? (
          <div className="px-3 py-8 text-center text-xs text-[var(--at-ink-muted)]">
            还没有对话，点击上方开始创作
          </div>
        ) : (
          <ul className="space-y-0.5">
            {conversations.map(conv => {
              const active = conv.id === activeId
              const isConvStreaming = streamingIds?.has(conv.id) ?? false
              return (
                <li key={conv.id} className="group relative">
                  <button
                    type="button"
                    disabled={disabled}
                    onClick={() => onSelect(conv.id)}
                    className={`flex w-full items-center gap-2 rounded-lg px-2.5 py-2 pr-8 text-left text-xs transition disabled:cursor-not-allowed disabled:opacity-60 ${
                      active
                        ? 'bg-[var(--at-active)] font-medium text-[var(--at-ink)]'
                        : 'text-[var(--at-ink-secondary)] hover:bg-[var(--at-hover)] hover:text-[var(--at-ink)]'
                    }`}
                  >
                    <MessageSquare
                      className={`h-3.5 w-3.5 shrink-0 ${
                        active ? 'text-[var(--at-accent)]' : 'text-[var(--at-ink-muted)]'
                      }`}
                    />
                    <span className="truncate">{conv.title}</span>
                    {isConvStreaming && (
                      <span
                        title="正在回复中"
                        className="ml-auto h-1.5 w-1.5 shrink-0 animate-pulse rounded-full bg-[var(--at-accent)]"
                      />
                    )}
                  </button>
                  <button
                    type="button"
                    title={isConvStreaming ? '当前会话正在回复中，暂不可删除' : '删除对话'}
                    disabled={disabled || isConvStreaming}
                    onClick={e => {
                      e.stopPropagation()
                      if (isConvStreaming) return
                      onDelete(conv.id)
                    }}
                    className="absolute right-1.5 top-1/2 hidden -translate-y-1/2 rounded p-1 text-[var(--at-ink-muted)] transition hover:bg-[var(--at-hover)] hover:text-rose-500 disabled:cursor-not-allowed disabled:opacity-40 group-hover:flex"
                  >
                    <Trash2 className="h-3 w-3" />
                  </button>
                </li>
              )
            })}
          </ul>
        )}
      </div>

      <div className="border-t border-[var(--at-border)] p-3">
        <button
          type="button"
          onClick={onOpenSettings}
          className="flex w-full items-center gap-2 rounded-lg px-2.5 py-2 text-xs text-[var(--at-ink-secondary)] transition hover:bg-[var(--at-hover)] hover:text-[var(--at-ink)]"
        >
          <Settings className="h-3.5 w-3.5 text-[var(--at-ink-muted)]" />
          模型与环境设置
        </button>
      </div>

      {/* 右侧拖拽调宽手柄（双击恢复默认宽度） */}
      <div
        {...handleProps}
        aria-label="调整左侧会话栏宽度"
        title="拖拽调整宽度（双击恢复默认）"
        className="group absolute inset-y-0 -right-1 z-20 w-2 cursor-col-resize touch-none select-none outline-none"
      >
        <div
          className={`mx-auto h-full w-0.5 transition-colors ${
            isResizing
              ? 'bg-[var(--at-accent)]'
              : 'bg-transparent group-hover:bg-[var(--at-accent)]/70 group-focus-visible:bg-[var(--at-accent)]'
          }`}
        />
      </div>
    </aside>
  )
}
