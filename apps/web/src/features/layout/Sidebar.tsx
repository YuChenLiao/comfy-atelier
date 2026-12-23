import { useMemo, useRef, useState } from 'react'
import { Check, MessageSquare, Pencil, Pin, PinOff, Plus, Search, Settings, Sparkles, Trash2, X } from 'lucide-react'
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
  onRename?: (id: string, title: string) => Promise<boolean> | void
  onTogglePin?: (id: string, pinned: boolean) => Promise<void> | void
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
  onRename,
  onTogglePin,
  onOpenSettings,
}: SidebarProps) {
  const [searchQuery, setSearchQuery] = useState('')
  const [editingId, setEditingId] = useState<string | null>(null)
  const [editingDraft, setEditingDraft] = useState('')
  const [savingId, setSavingId] = useState<string | null>(null)
  const [pinningId, setPinningId] = useState<string | null>(null)
  const editClosedRef = useRef(false)

  const { width, isResizing, handleProps } = useResizableWidth({
    storageKey: 'atelier-left-sidebar-width',
    defaultWidth: 256,
    minWidth: 200,
    maxWidth: 420,
    minRemainingWidth: 520,
    edge: 'right',
  })

  const filteredConversations = useMemo(() => {
    const q = searchQuery.trim().toLowerCase()
    const matched = q
      ? conversations.filter(
          c => c.title.toLowerCase().includes(q)
            || (c.modeName?.toLowerCase().includes(q) ?? false),
        )
      : conversations
    // Keep pinned conversations at top while preserving relative server order within each group.
    const pinned: ConversationDto[] = []
    const regular: ConversationDto[] = []
    for (const c of matched) {
      if (c.pinned) pinned.push(c)
      else regular.push(c)
    }
    return { pinned, regular, total: matched.length }
  }, [conversations, searchQuery])

  const startRename = (conv: ConversationDto): void => {
    if (!onRename || disabled || savingId === conv.id) return
    editClosedRef.current = false
    setEditingId(conv.id)
    setEditingDraft(conv.title)
  }

  const cancelRename = (): void => {
    editClosedRef.current = true
    setEditingId(null)
    setEditingDraft('')
  }

  const commitRename = async (conv: ConversationDto): Promise<void> => {
    if (editClosedRef.current) return
    editClosedRef.current = true
    const trimmed = editingDraft.trim().slice(0, 120)
    setEditingId(null)
    setEditingDraft('')
    if (!onRename || !trimmed || trimmed === conv.title) return
    setSavingId(conv.id)
    try {
      await onRename(conv.id, trimmed)
    } finally {
      setSavingId(prev => (prev === conv.id ? null : prev))
    }
  }

  const handleTogglePin = async (conv: ConversationDto): Promise<void> => {
    if (!onTogglePin || disabled || pinningId === conv.id) return
    setPinningId(conv.id)
    try {
      await onTogglePin(conv.id, !conv.pinned)
    } finally {
      setPinningId(prev => (prev === conv.id ? null : prev))
    }
  }

  const renderConversationRow = (conv: ConversationDto) => {
    const active = conv.id === activeId
    const isConvStreaming = streamingIds?.has(conv.id) ?? false
    const isEditing = editingId === conv.id
    const isSaving = savingId === conv.id
    const isPinning = pinningId === conv.id

    if (isEditing) {
      return (
        <li
          key={conv.id}
          onBlur={e => {
            if (e.currentTarget.contains(e.relatedTarget as Node | null)) return
            void commitRename(conv)
          }}
          className="rounded-lg border border-[var(--at-accent)] bg-[var(--at-surface)] px-2 py-1.5"
        >
          <div className="flex items-center gap-1">
            <input
              aria-label="编辑对话标题"
              autoFocus
              maxLength={120}
              value={editingDraft}
              onChange={e => setEditingDraft(e.target.value)}
              onKeyDown={e => {
                if (e.nativeEvent.isComposing || e.keyCode === 229) return
                if (e.key === 'Enter') {
                  e.preventDefault()
                  void commitRename(conv)
                } else if (e.key === 'Escape') {
                  e.preventDefault()
                  cancelRename()
                }
              }}
              className="min-w-0 flex-1 bg-transparent text-xs text-[var(--at-ink)] outline-none"
            />
            <button
              type="button"
              aria-label="保存标题"
              onMouseDown={e => e.preventDefault()}
              onClick={() => void commitRename(conv)}
              className="rounded p-0.5 text-[var(--at-accent)] hover:bg-[var(--at-accent-soft)]"
            >
              <Check className="h-3.5 w-3.5" />
            </button>
            <button
              type="button"
              aria-label="取消重命名"
              onMouseDown={e => e.preventDefault()}
              onClick={cancelRename}
              className="rounded p-0.5 text-[var(--at-ink-muted)] hover:bg-[var(--at-hover)] hover:text-[var(--at-ink)]"
            >
              <X className="h-3.5 w-3.5" />
            </button>
          </div>
        </li>
      )
    }

    return (
      <li key={conv.id} className="group relative">
        <button
          type="button"
          aria-current={active ? 'page' : undefined}
          disabled={disabled}
          onClick={() => onSelect(conv.id)}
          onDoubleClick={e => {
            if (!onRename) return
            e.preventDefault()
            startRename(conv)
          }}
          className={`flex w-full items-center gap-2 rounded-lg px-2.5 py-2 pr-20 text-left text-xs transition focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--at-accent)]/40 disabled:cursor-not-allowed disabled:opacity-60 ${
            active
              ? 'bg-[var(--at-active)] font-medium text-[var(--at-ink)]'
              : 'text-[var(--at-ink-secondary)] hover:bg-[var(--at-hover)] hover:text-[var(--at-ink)]'
          }`}
        >
          {conv.pinned ? (
            <Pin className="h-3.5 w-3.5 shrink-0 text-[var(--at-accent)]" />
          ) : (
            <MessageSquare
              className={`h-3.5 w-3.5 shrink-0 ${
                active ? 'text-[var(--at-accent)]' : 'text-[var(--at-ink-muted)]'
              }`}
            />
          )}
          <span className="truncate">{conv.title}</span>
          {isConvStreaming && (
            <span
              title="正在回复中"
              className="ml-auto h-1.5 w-1.5 shrink-0 animate-pulse rounded-full bg-[var(--at-accent)]"
            >
              <span className="sr-only">正在回复中</span>
            </span>
          )}
        </button>

        <div className="pointer-events-none absolute right-1 top-1/2 flex -translate-y-1/2 items-center gap-0.5 rounded-md bg-[var(--at-sidebar)]/90 px-0.5 opacity-0 transition-opacity group-hover:pointer-events-auto group-hover:opacity-100 group-focus-within:pointer-events-auto group-focus-within:opacity-100">
          {onTogglePin && (
            <button
              type="button"
              aria-label={conv.pinned ? '取消置顶' : '置顶对话'}
              aria-pressed={Boolean(conv.pinned)}
              title={conv.pinned ? '取消置顶' : '置顶对话'}
              disabled={disabled || isSaving || isPinning}
              onClick={e => {
                e.stopPropagation()
                void handleTogglePin(conv)
              }}
              className={`rounded p-1 transition hover:bg-[var(--at-hover)] disabled:opacity-40 ${
                conv.pinned ? 'text-[var(--at-accent)]' : 'text-[var(--at-ink-muted)] hover:text-[var(--at-ink)]'
              }`}
            >
              {conv.pinned ? <PinOff className="h-3 w-3" /> : <Pin className="h-3 w-3" />}
            </button>
          )}
          {onRename && (
            <button
              type="button"
              aria-label="重命名对话"
              title="重命名（或双击标题）"
              disabled={disabled || isSaving}
              onClick={e => {
                e.stopPropagation()
                startRename(conv)
              }}
              className="rounded p-1 text-[var(--at-ink-muted)] transition hover:bg-[var(--at-hover)] hover:text-[var(--at-ink)] disabled:opacity-40"
            >
              <Pencil className="h-3 w-3" />
            </button>
          )}
          <button
            type="button"
            aria-label="删除对话"
            title={isConvStreaming ? '当前会话正在回复中，暂不可删除' : '删除对话'}
            disabled={disabled || isConvStreaming}
            onClick={e => {
              e.stopPropagation()
              if (isConvStreaming) return
              onDelete(conv.id)
            }}
            className="rounded p-1 text-[var(--at-ink-muted)] transition hover:bg-[var(--at-hover)] hover:text-rose-500 disabled:cursor-not-allowed disabled:opacity-40"
          >
            <Trash2 className="h-3 w-3" />
          </button>
        </div>
      </li>
    )
  }

  return (
    <aside
      style={{ width }}
      className="relative flex h-full shrink-0 flex-col border-r border-[var(--at-border)] bg-[var(--at-sidebar)]"
    >
      <div className="flex items-center gap-2.5 px-4 py-3">
        <div className="flex h-7 w-7 items-center justify-center rounded-lg bg-[var(--at-accent)] text-[var(--at-accent-fg)] shadow-xs">
          <Sparkles className="h-3.5 w-3.5" />
        </div>
        <div className="min-w-0">
          <div className="truncate text-sm font-semibold tracking-tight text-[var(--at-ink)]">Comfy Atelier</div>
          <div className="truncate text-[10px] text-[var(--at-ink-muted)]">对话式创作画室</div>
        </div>
      </div>

      <div className="space-y-1.5 px-3 pb-2.5">
        <button
          type="button"
          disabled={disabled}
          onClick={onCreate}
          className="flex w-full items-center justify-center gap-1.5 rounded-lg border border-[var(--at-border-strong)] bg-[var(--at-surface)] px-3 py-1.5 text-xs font-medium text-[var(--at-ink)] shadow-2xs transition hover:border-[var(--at-accent-border)] hover:bg-[var(--at-accent-soft)] hover:text-[var(--at-accent)] disabled:cursor-not-allowed disabled:opacity-45"
        >
          <Plus className="h-3.5 w-3.5" />
          新建画室对话
        </button>

        {conversations.length > 0 && (
          <div className="relative">
            <Search className="pointer-events-none absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-[var(--at-ink-muted)]" />
            <input
              aria-label="搜索对话"
              value={searchQuery}
              onChange={e => setSearchQuery(e.target.value)}
              placeholder="搜索会话标题…"
              className="w-full rounded-lg border border-[var(--at-border)]/80 bg-[var(--at-surface)]/80 py-1.5 pl-7 pr-7 text-xs text-[var(--at-ink)] outline-none transition placeholder:text-[var(--at-ink-muted)] focus:border-[var(--at-accent)] focus:bg-[var(--at-surface)]"
            />
            {searchQuery && (
              <button
                type="button"
                aria-label="清空搜索"
                onClick={() => setSearchQuery('')}
                className="absolute right-1.5 top-1/2 -translate-y-1/2 rounded p-0.5 text-[var(--at-ink-muted)] hover:bg-[var(--at-hover)] hover:text-[var(--at-ink)]"
              >
                <X className="h-3 w-3" />
              </button>
            )}
          </div>
        )}
      </div>

      <div className="flex-1 overflow-y-auto px-2 pb-3">
        {conversations.length === 0 ? (
          <div className="px-3 py-8 text-center text-xs text-[var(--at-ink-muted)]">
            还没有对话，点击上方开始创作
          </div>
        ) : filteredConversations.total === 0 ? (
          <div className="space-y-2 px-3 py-8 text-center text-xs text-[var(--at-ink-muted)]">
            <div>未找到匹配的对话</div>
            <button
              type="button"
              onClick={() => setSearchQuery('')}
              className="text-[11px] text-[var(--at-accent)] hover:underline"
            >
              清空搜索条件
            </button>
          </div>
        ) : (
          <div className="space-y-2">
            {filteredConversations.pinned.length > 0 && (
              <div>
                <div className="px-2.5 pb-1 text-[10px] font-medium tracking-wide text-[var(--at-ink-muted)]">
                  已置顶
                </div>
                <ul className="space-y-0.5">
                  {filteredConversations.pinned.map(renderConversationRow)}
                </ul>
              </div>
            )}
            {filteredConversations.regular.length > 0 && (
              <div>
                {filteredConversations.pinned.length > 0 && (
                  <div className="px-2.5 pb-1 text-[10px] font-medium tracking-wide text-[var(--at-ink-muted)]">
                    全部对话
                  </div>
                )}
                <ul className="space-y-0.5">
                  {filteredConversations.regular.map(renderConversationRow)}
                </ul>
              </div>
            )}
          </div>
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
