import { useEffect, useMemo, useRef, useState } from 'react'
import {
  CornerDownLeft,
  LayoutPanelLeft,
  Loader2,
  MessageSquare,
  Play,
  Search,
  Settings,
  Sparkles,
  Workflow,
} from 'lucide-react'
import type { WorkflowListItemDto } from '@atelier/shared'
import { api } from '../../api/client.js'
import { COMMAND_GROUP_LABELS, COMMAND_GROUP_ORDER, filterPaletteCommands } from './command-types.js'
import type { CommandGroup, PaletteCommand } from './command-types.js'
import { useCommandPaletteItems } from './useCommandPaletteItems.js'
import type { CommandPaletteBuilderProps } from './useCommandPaletteItems.js'

export interface CommandPaletteProps extends Omit<CommandPaletteBuilderProps, 'workflows'> {
  open: boolean
  onClose: () => void
}

const DEFAULT_GROUP_LIMITS: Partial<Record<CommandGroup, number>> = {
  conversations: 20,
  workflows: 20,
}

function GroupIcon({ group }: { group: CommandGroup }) {
  if (group === 'actions') return <Sparkles className="h-3.5 w-3.5 shrink-0 opacity-75" />
  if (group === 'panels') return <LayoutPanelLeft className="h-3.5 w-3.5 shrink-0 opacity-75" />
  if (group === 'settings') return <Settings className="h-3.5 w-3.5 shrink-0 opacity-75" />
  if (group === 'conversations') return <MessageSquare className="h-3.5 w-3.5 shrink-0 opacity-75" />
  return <Workflow className="h-3.5 w-3.5 shrink-0 opacity-75" />
}

function findNextEnabledIndex(list: readonly PaletteCommand[], start: number, delta: 1 | -1): number {
  const len = list.length
  if (len === 0) return -1
  for (let step = 1; step <= len; step += 1) {
    const idx = (start + delta * step + len) % len
    if (!list[idx]?.disabled) return idx
  }
  return -1
}

export function CommandPalette({ open, onClose, ...builderProps }: CommandPaletteProps) {
  const [query, setQuery] = useState('')
  const [activeIndex, setActiveIndex] = useState(0)
  const [workflows, setWorkflows] = useState<WorkflowListItemDto[]>([])
  const [loadingWorkflows, setLoadingWorkflows] = useState(false)
  const inputRef = useRef<HTMLInputElement>(null)
  const previousFocusRef = useRef<HTMLElement | null>(null)
  const executedRef = useRef(false)
  const composingRef = useRef(false)
  const itemRefs = useRef<Map<number, HTMLDivElement>>(new Map())
  const onCloseRef = useRef(onClose)
  onCloseRef.current = onClose

  useEffect(() => {
    if (!open) return
    executedRef.current = false
    previousFocusRef.current = document.activeElement instanceof HTMLElement ? document.activeElement : null
    setQuery('')
    setActiveIndex(0)
    requestAnimationFrame(() => inputRef.current?.focus())

    let active = true
    setLoadingWorkflows(true)
    void api.listWorkflows(false)
      .then(res => {
        if (active) setWorkflows(res.workflows ?? [])
      })
      .catch(() => {
        // ignore workflow fetch failure; static commands still work
      })
      .finally(() => {
        if (active) setLoadingWorkflows(false)
      })

    const onWindowKeyDown = (e: KeyboardEvent): void => {
      if (e.key === 'Escape' && !e.isComposing) {
        e.preventDefault()
        e.stopPropagation()
        onCloseRef.current()
      }
    }
    window.addEventListener('keydown', onWindowKeyDown, true)

    return () => {
      active = false
      window.removeEventListener('keydown', onWindowKeyDown, true)
      const prev = previousFocusRef.current
      previousFocusRef.current = null
      // Only restore focus on dismissal (Escape / backdrop / Ctrl+K), never after executing a command
      if (!executedRef.current && prev && prev.isConnected) {
        requestAnimationFrame(() => {
          if (!document.querySelector('[role="dialog"][aria-modal="true"]')) {
            prev.focus()
          }
        })
      }
    }
  }, [open])

  const allCommands = useCommandPaletteItems({ ...builderProps, workflows })
  const filtered = useMemo(() => filterPaletteCommands(allCommands, query), [allCommands, query])

  const { groupedSections, flatList } = useMemo(() => {
    const byGroup = new Map<CommandGroup, PaletteCommand[]>()
    for (const cmd of filtered) {
      const list = byGroup.get(cmd.group)
      if (list) list.push(cmd)
      else byGroup.set(cmd.group, [cmd])
    }
    const isSearching = query.trim() !== ''
    const sections: Array<{ group: CommandGroup; items: Array<{ cmd: PaletteCommand; flatIdx: number }> }> = []
    const flat: PaletteCommand[] = []
    for (const group of COMMAND_GROUP_ORDER) {
      const list = byGroup.get(group)
      if (!list || list.length === 0) continue
      const limit = isSearching ? list.length : (DEFAULT_GROUP_LIMITS[group] ?? list.length)
      const sectionItems = list.slice(0, limit).map(cmd => {
        const flatIdx = flat.length
        flat.push(cmd)
        return { cmd, flatIdx }
      })
      sections.push({ group, items: sectionItems })
    }
    return { groupedSections: sections, flatList: flat }
  }, [filtered, query])

  const safeIndex = useMemo(() => {
    if (flatList.length === 0) return -1
    const clamped = Math.max(0, Math.min(activeIndex, flatList.length - 1))
    if (!flatList[clamped]?.disabled) return clamped
    return findNextEnabledIndex(flatList, clamped, 1)
  }, [flatList, activeIndex])

  useEffect(() => {
    if (!open || safeIndex < 0) return
    const el = itemRefs.current.get(safeIndex)
    if (el && typeof el.scrollIntoView === 'function') {
      el.scrollIntoView({ block: 'nearest' })
    }
  }, [open, safeIndex])

  if (!open) return null

  const executeCommand = (cmd: PaletteCommand): void => {
    if (cmd.disabled) return
    executedRef.current = true
    onClose()
    cmd.onSelect()
  }

  return (
    <div
      className="fixed inset-0 z-[60] flex items-start justify-center bg-black/50 px-4 pt-[12vh] backdrop-blur-[2px]"
      onMouseDown={e => {
        if (e.target === e.currentTarget) onClose()
      }}
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-label="全局命令面板"
        className="flex w-full max-w-xl flex-col overflow-hidden rounded-2xl border border-[var(--at-border-strong)] bg-[var(--at-surface)] shadow-2xl"
        onKeyDown={e => {
          if (e.nativeEvent.isComposing || e.keyCode === 229 || composingRef.current) return
          if (e.key === 'Escape') {
            e.preventDefault()
            e.stopPropagation()
            onClose()
            return
          }
          if (e.key === 'ArrowDown' && flatList.length > 0) {
            e.preventDefault()
            const next = findNextEnabledIndex(flatList, safeIndex < 0 ? -1 : safeIndex, 1)
            if (next >= 0) setActiveIndex(next)
            return
          }
          if (e.key === 'ArrowUp' && flatList.length > 0) {
            e.preventDefault()
            const next = findNextEnabledIndex(flatList, safeIndex < 0 ? 0 : safeIndex, -1)
            if (next >= 0) setActiveIndex(next)
            return
          }
          if (e.key === 'Enter' && flatList.length > 0) {
            if (e.target instanceof HTMLButtonElement) return
            e.preventDefault()
            const picked = safeIndex >= 0 ? flatList[safeIndex] : undefined
            if (picked) executeCommand(picked)
          }
        }}
      >
        <div className="flex items-center gap-2.5 border-b border-[var(--at-border)] px-3.5 py-2.5">
          <Search className="h-4 w-4 shrink-0 text-[var(--at-ink-muted)]" />
          <input
            ref={inputRef}
            type="text"
            value={query}
            onCompositionStart={() => { composingRef.current = true }}
            onCompositionEnd={() => { composingRef.current = false }}
            onChange={e => {
              setQuery(e.target.value)
              setActiveIndex(0)
            }}
            placeholder="搜索会话、工作流、快捷动作、面板或设置…"
            aria-label="搜索命令"
            className="min-w-0 flex-1 bg-transparent text-sm text-[var(--at-ink)] outline-none placeholder:text-[var(--at-ink-muted)]"
          />
          {loadingWorkflows && <Loader2 className="h-3.5 w-3.5 shrink-0 animate-spin text-[var(--at-ink-muted)]" />}
          <kbd className="rounded border border-[var(--at-border-strong)] bg-[var(--at-elevated)] px-1.5 py-0.5 font-mono text-[10px] text-[var(--at-ink-muted)]">
            Esc
          </kbd>
        </div>

        <div role="listbox" aria-label="命令结果" className="max-h-[58vh] overflow-y-auto p-1.5">
          {groupedSections.length === 0 ? (
            <div className="py-8 text-center text-xs text-[var(--at-ink-muted)]">
              没有找到匹配「{query}」的命令
            </div>
          ) : (
            groupedSections.map(section => (
              <div key={section.group} className="mb-2 last:mb-0">
                <div className="px-2.5 py-1 text-[10px] font-semibold tracking-wide text-[var(--at-ink-muted)]">
                  {COMMAND_GROUP_LABELS[section.group]}
                </div>
                {section.items.map(({ cmd, flatIdx }) => {
                  const active = flatIdx === safeIndex && !cmd.disabled
                  return (
                    <div
                      key={cmd.id}
                      ref={node => {
                        if (node) itemRefs.current.set(flatIdx, node)
                        else itemRefs.current.delete(flatIdx)
                      }}
                      role="option"
                      aria-selected={active}
                      aria-disabled={cmd.disabled || undefined}
                      onMouseEnter={() => { if (!cmd.disabled) setActiveIndex(flatIdx) }}
                      onClick={() => executeCommand(cmd)}
                      className={`flex cursor-pointer items-center gap-2.5 rounded-lg px-2.5 py-2 text-xs transition ${
                        cmd.disabled
                          ? 'cursor-not-allowed opacity-45'
                          : active
                            ? 'bg-[var(--at-accent-soft)] text-[var(--at-accent)]'
                            : 'text-[var(--at-ink)] hover:bg-[var(--at-hover)]'
                      }`}
                    >
                      <GroupIcon group={cmd.group} />
                      <div className="min-w-0 flex-1">
                        <div className="flex items-center gap-1.5">
                          <span className="truncate font-medium">{cmd.label}</span>
                          {cmd.badge && (
                            <span className="shrink-0 rounded bg-[var(--at-elevated)] px-1.5 py-0.5 text-[10px] text-[var(--at-ink-secondary)]">
                              {cmd.badge}
                            </span>
                          )}
                        </div>
                        {cmd.description && (
                          <div className="truncate text-[10px] text-[var(--at-ink-muted)]">{cmd.description}</div>
                        )}
                      </div>
                      {cmd.secondaryAction && (
                        <button
                          type="button"
                          disabled={cmd.disabled}
                          onClick={e => {
                            e.stopPropagation()
                            if (cmd.disabled) return
                            executedRef.current = true
                            onClose()
                            cmd.secondaryAction?.onSelect()
                          }}
                          className="inline-flex shrink-0 items-center gap-1 rounded-md border border-[var(--at-border-strong)] bg-[var(--at-surface)] px-2 py-0.5 text-[10px] font-medium text-[var(--at-ink-secondary)] transition hover:border-[var(--at-accent)] hover:text-[var(--at-accent)] disabled:opacity-45"
                        >
                          <Play className="h-2.5 w-2.5" />
                          {cmd.secondaryAction.label}
                        </button>
                      )}
                      {active && (
                        <CornerDownLeft className="h-3.5 w-3.5 shrink-0 opacity-70" />
                      )}
                    </div>
                  )
                })}
              </div>
            ))
          )}
        </div>

        <div className="flex items-center justify-between border-t border-[var(--at-border)] bg-[var(--at-elevated)]/60 px-3.5 py-1.5 text-[10px] text-[var(--at-ink-muted)]">
          <span>↑↓ 导航 · Enter 执行 · Esc 关闭</span>
          <span>共 {flatList.length} 项</span>
        </div>
      </div>
    </div>
  )
}
