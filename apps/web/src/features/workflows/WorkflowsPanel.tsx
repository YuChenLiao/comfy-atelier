import { useCallback, useEffect, useRef, useState } from 'react'
import {
  Maximize2,
  Minimize2,
  RefreshCw,
  ShieldCheck,
  Sparkles,
  Upload,
  Workflow,
} from 'lucide-react'
import type {
  WorkflowAuditDto,
  WorkflowListItemDto,
  WorkflowSurfaceDto,
  WorkflowUpdateInput,
} from '@atelier/shared'
import { api } from '../../api/client.js'
import {
  groupsToExpandForAudit,
  groupWorkflows,
  isFiltering,
  resolveExpanded,
} from './grouping.js'
import type { WorkflowFilter, WorkflowGroup } from './grouping.js'
import { WorkflowCard } from './WorkflowCard.js'
import { WorkflowImportModal } from './WorkflowImportModal.js'
import type { DroppedWorkflowDraft } from './WorkflowImportModal.js'

interface WorkflowsPanelProps {
  expanded: boolean
  refreshVersion?: number
  workflowBundleCap?: boolean
  onToggleExpand: () => void
  onUseInChat: (workflowId: string) => void
  onWorkflowsChanged?: () => void
}

const FILTERS: Array<{ value: WorkflowFilter; label: string }> = [
  { value: 'all', label: '全部' },
  { value: 'enabled', label: '已启用' },
  { value: 'image', label: '吃图' },
  { value: 'warning', label: '有告警' },
  { value: 'disabled', label: '已停用' },
]

function prefKeyOf(group: WorkflowGroup): string {
  return group.tail ? 'atelier-wf-group-tail' : `atelier-wf-group-${group.key}`
}

function readBoolPref(key: string): boolean {
  try { return localStorage.getItem(key) === '1' } catch { return false }
}

function writeBoolPref(key: string, val: boolean): void {
  try { localStorage.setItem(key, val ? '1' : '0') } catch { /* ignore */ }
}

export function WorkflowsPanel({
  expanded,
  refreshVersion = 0,
  workflowBundleCap = true,
  onToggleExpand,
  onUseInChat,
  onWorkflowsChanged,
}: WorkflowsPanelProps) {
  const [items, setItems] = useState<WorkflowListItemDto[]>([])
  const [loading, setLoading] = useState(true)
  const [saving, setSaving] = useState<Record<string, boolean>>({})
  const [auditBusy, setAuditBusy] = useState(false)
  const [audit, setAudit] = useState<WorkflowAuditDto | null>(null)
  const [query, setQuery] = useState('')
  const [filter, setFilter] = useState<WorkflowFilter>('all')
  const [expandedGroups, setExpandedGroups] = useState<Record<string, boolean>>({})
  const [openCard, setOpenCard] = useState('')
  const [details, setDetails] = useState<Record<string, WorkflowSurfaceDto>>({})
  const [importOpen, setImportOpen] = useState(false)
  const [draft, setDraft] = useState<DroppedWorkflowDraft | null>(null)
  const [dropActive, setDropActive] = useState(false)
  const [batchReport, setBatchReport] = useState<string[]>([])
  const [toast, setToast] = useState('')
  const [error, setError] = useState('')
  const toastTimerRef = useRef<ReturnType<typeof setTimeout> | undefined>(undefined)

  const showToast = useCallback((msg: string) => {
    setToast(msg)
    if (toastTimerRef.current) clearTimeout(toastTimerRef.current)
    toastTimerRef.current = setTimeout(() => setToast(''), 2500)
  }, [])

  const load = useCallback(async (refresh = false) => {
    setLoading(true)
    try {
      const res = await api.listWorkflows(refresh)
      setItems(res.workflows)
      setError('')
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err))
    } finally {
      setLoading(false)
    }
  }, [])

  useEffect(() => {
    void load(false)
  }, [load, refreshVersion])

  useEffect(() => {
    if (items.length === 0) return
    setExpandedGroups(prev => {
      const next = { ...prev }
      for (const group of groupWorkflows(items)) {
        if (next[group.key] === undefined) next[group.key] = readBoolPref(prefKeyOf(group))
      }
      return next
    })
  }, [items])

  const loadDetail = (id: string): void => {
    if (details[id]) return
    void api.getWorkflowDetail(id).then(surface => {
      setDetails(prev => ({ ...prev, [id]: surface }))
    }).catch(err => {
      setError(err instanceof Error ? err.message : String(err))
    })
  }

  const patch = async (id: string, body: WorkflowUpdateInput): Promise<void> => {
    setSaving(prev => ({ ...prev, [id]: true }))
    try {
      const next = await api.updateWorkflow(id, body)
      setItems(prev => prev.map(it => (it.workflowId === id ? { ...it, ...next } : it)))
      setDetails(prev => {
        const cur = prev[id]
        if (!cur) return prev
        return {
          ...prev,
          [id]: {
            ...cur,
            enabled: next.enabled,
            title: next.title,
            description: next.description,
            presets: next.presets,
            hasSkill: next.hasSkill,
            skill: next.skill,
            skillHash: next.skillHash,
          },
        }
      })
      showToast('已保存')
      setError('')
      onWorkflowsChanged?.()
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err))
    } finally {
      setSaving(prev => ({ ...prev, [id]: false }))
    }
  }

  const remove = async (id: string): Promise<void> => {
    setSaving(prev => ({ ...prev, [id]: true }))
    try {
      await api.deleteWorkflow(id)
      setOpenCard('')
      setDetails(prev => {
        const next = { ...prev }
        delete next[id]
        return next
      })
      showToast(`已删除工作流：${id}`)
      await load(false)
      onWorkflowsChanged?.()
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err))
    } finally {
      setSaving(prev => ({ ...prev, [id]: false }))
    }
  }

  const runAudit = async (): Promise<void> => {
    setAuditBusy(true)
    try {
      const res = await api.auditWorkflows(true)
      setAudit(res)
      showToast(res.ok ? (res.verdict || `体检完成：${res.healthy ?? 0}/${res.total ?? items.length}`) : (res.error || '体检失败'))
      const flagged = new Set([...res.dead.map(d => d.workflowId), ...res.degraded.map(d => d.workflowId)])
      const keys = groupsToExpandForAudit(groupWorkflows(items), flagged)
      if (keys.length > 0) {
        setExpandedGroups(prev => {
          const next = { ...prev }
          for (const key of keys) next[key] = true
          return next
        })
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err))
    } finally {
      setAuditBusy(false)
    }
  }

  const runBootstrap = async (): Promise<void> => {
    try {
      const res = await api.bootstrapWorkflows()
      if (res.blocked) {
        setError(res.blocked)
        return
      }
      showToast(`已生成 ${res.created.length} 份基础模板`)
      await load(true)
      onWorkflowsChanged?.()
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err))
    }
  }

  const handleRootDrop = async (fileList: FileList): Promise<void> => {
    if (fileList.length === 0) return
    const first = fileList[0]!
    if (fileList.length === 1 && (first.type === 'application/zip' || /\.(?:cwb\.)?zip$/i.test(first.name))) {
      setDraft({ name: first.name.replace(/\.cwb\.zip$|\.zip$/i, ''), text: '', seq: Date.now(), bundleFile: first })
      setImportOpen(true)
      return
    }
    if (fileList.length === 1 && /\.json$/i.test(first.name)) {
      const text = await first.text()
      setDraft({ name: first.name.replace(/\.json$/i, ''), text, seq: Date.now() })
      setImportOpen(true)
      return
    }
    const okList: string[] = []
    const failList: string[] = []
    for (const file of Array.from(fileList)) {
      try {
        if (file.type === 'application/zip' || /\.(?:cwb\.)?zip$/i.test(file.name)) {
          okList.push((await api.importWorkflowBundle(file)).workflowId)
        } else {
          okList.push((await api.importWorkflowFile(file, { name: file.name.replace(/\.(png|json)$/i, '') })).workflowId)
        }
      } catch (err) {
        failList.push(`${file.name}：${err instanceof Error ? err.message : String(err)}`)
      }
    }
    setBatchReport([
      ...(okList.length > 0 ? [`已导入 ${okList.length} 份：${okList.join('、')}`] : []),
      ...(failList.length > 0 ? [`失败 ${failList.length} 份：`, ...failList] : []),
    ])
    await load(false)
    onWorkflowsChanged?.()
  }

  const auditWarnIds = audit
    ? new Set([...audit.dead.map(d => d.workflowId), ...audit.degraded.map(d => d.workflowId)])
    : undefined
  const groups = groupWorkflows(items, { query, filter, auditWarnIds })
  const filtering = isFiltering(query, filter)
  const shown = resolveExpanded(groups, expandedGroups, filtering)
  const enabledCount = items.filter(it => it.enabled !== false).length

  return (
    <div
      className={`flex h-full flex-col ${dropActive ? 'ring-2 ring-inset ring-[var(--at-accent)]' : ''}`}
      onDragOver={e => {
        if (!e.dataTransfer.types.includes('Files')) return
        e.preventDefault()
        e.stopPropagation()
        setDropActive(true)
      }}
      onDragLeave={e => {
        e.stopPropagation()
        setDropActive(false)
      }}
      onDrop={e => {
        e.preventDefault()
        e.stopPropagation()
        setDropActive(false)
        void handleRootDrop(e.dataTransfer.files)
      }}
    >
      {/* 顶部工具条（无运行设置、无云端配置） */}
      <div className="space-y-2 border-b border-[var(--at-border)] p-2.5">
        <div className="flex items-center justify-between gap-2">
          <div className="text-[11px] text-[var(--at-ink-secondary)]">
            已启用 <span className="font-mono font-semibold text-[var(--at-accent)]">{enabledCount}</span> / {items.length}
          </div>
          <div className="flex items-center gap-1">
            <button
              type="button"
              onClick={() => { setDraft(null); setImportOpen(true) }}
              className="inline-flex items-center gap-1 rounded-md border border-[var(--at-border)] bg-[var(--at-surface)] px-2 py-1 text-[11px] hover:border-[var(--at-accent-border)] hover:text-[var(--at-accent)]"
            >
              <Upload className="h-3 w-3" />
              导入
            </button>
            <button
              type="button"
              disabled={auditBusy}
              onClick={() => void runAudit()}
              title="模板体检（检测缺节点/缺模型）"
              className="inline-flex items-center gap-1 rounded-md border border-[var(--at-border)] bg-[var(--at-surface)] px-2 py-1 text-[11px] hover:border-[var(--at-accent-border)] hover:text-[var(--at-accent)] disabled:opacity-45"
            >
              <ShieldCheck className="h-3 w-3" />
              体检
            </button>
            <button
              type="button"
              aria-label="刷新工作流"
              onClick={() => void load(true)}
              className="rounded-md border border-[var(--at-border)] bg-[var(--at-surface)] p-1 text-[var(--at-ink-secondary)] hover:text-[var(--at-accent)]"
            >
              <RefreshCw className={`h-3.5 w-3.5 ${loading ? 'animate-spin' : ''}`} />
            </button>
            <button
              type="button"
              aria-label={expanded ? '收起宽屏' : '宽屏展开'}
              onClick={onToggleExpand}
              className="rounded-md border border-[var(--at-border)] bg-[var(--at-surface)] p-1 text-[var(--at-ink-secondary)] hover:text-[var(--at-accent)]"
            >
              {expanded ? <Minimize2 className="h-3.5 w-3.5" /> : <Maximize2 className="h-3.5 w-3.5" />}
            </button>
          </div>
        </div>

        <input
          type="search"
          value={query}
          placeholder="搜索标题 / ID / 底模 / 备注…"
          onChange={e => setQuery(e.target.value)}
          className="w-full rounded-lg border border-[var(--at-border)] bg-[var(--at-canvas)] px-2.5 py-1.5 text-xs text-[var(--at-ink)] outline-none focus:border-[var(--at-accent)]"
        />

        <div className="flex flex-wrap items-center justify-between gap-1">
          <div className="flex flex-wrap gap-1">
            {FILTERS.map(f => (
              <button
                key={f.value}
                type="button"
                onClick={() => setFilter(f.value)}
                className={`rounded-full px-2 py-0.5 text-[10px] font-medium transition ${
                  filter === f.value
                    ? 'bg-[var(--at-accent-soft)] text-[var(--at-accent)] ring-1 ring-[var(--at-accent-border)]'
                    : 'bg-[var(--at-elevated)] text-[var(--at-ink-secondary)] hover:text-[var(--at-ink)]'
                }`}
              >
                {f.label}
              </button>
            ))}
          </div>
          <div className="flex items-center gap-1.5 text-[10px] text-[var(--at-ink-muted)]">
            <button
              type="button"
              onClick={() => {
                const next: Record<string, boolean> = {}
                for (const g of groups) { next[g.key] = true; writeBoolPref(prefKeyOf(g), true) }
                setExpandedGroups(prev => ({ ...prev, ...next }))
              }}
              className="hover:text-[var(--at-accent)]"
            >
              全展
            </button>
            <span>/</span>
            <button
              type="button"
              onClick={() => {
                const next: Record<string, boolean> = {}
                for (const g of groups) { next[g.key] = false; writeBoolPref(prefKeyOf(g), false) }
                setExpandedGroups(prev => ({ ...prev, ...next }))
              }}
              className="hover:text-[var(--at-accent)]"
            >
              全收
            </button>
          </div>
        </div>
      </div>

      {toast && (
        <div className="border-b border-[var(--at-accent-border)] bg-[var(--at-accent-soft)] px-3 py-1 text-[11px] text-[var(--at-accent)]">
          {toast}
        </div>
      )}
      {error && (
        <div className="border-b border-rose-500/25 bg-rose-500/10 px-3 py-1.5 text-[11px] text-rose-600 dark:text-rose-300">
          {error}
        </div>
      )}
      {batchReport.length > 0 && (
        <div className="space-y-0.5 border-b border-[var(--at-border)] bg-[var(--at-elevated)] px-3 py-2 text-[11px]">
          {batchReport.map((line, i) => <div key={i}>{line}</div>)}
          <button type="button" onClick={() => setBatchReport([])} className="text-[var(--at-accent)] underline">关闭</button>
        </div>
      )}

      <div className="flex-1 overflow-y-auto p-2.5">
        {items.length === 0 && !loading ? (
          <div className="flex flex-col items-center justify-center gap-2 py-12 text-center text-xs text-[var(--at-ink-muted)]">
            <Workflow className="h-7 w-7 opacity-45" />
            <div>还没有工作流模板</div>
            <p className="max-w-[220px] text-[11px] opacity-80">可拖入 .json / .png / .cwb.zip 导入，或按本机已安装模型一键生成基础模板。</p>
            <button
              type="button"
              onClick={() => void runBootstrap()}
              className="mt-1 inline-flex items-center gap-1 rounded-lg border border-[var(--at-accent-border)] bg-[var(--at-accent-soft)] px-3 py-1.5 text-xs font-medium text-[var(--at-accent)]"
            >
              <Sparkles className="h-3.5 w-3.5" />
              一键生成基础模板
            </button>
          </div>
        ) : groups.length === 0 && !loading ? (
          <div className="py-12 text-center text-xs text-[var(--at-ink-muted)]">没有匹配筛选条件的工作流</div>
        ) : (
          <div className="space-y-2.5">
            {groups.map(group => {
              const isOpen = shown[group.key] === true
              return (
                <section key={group.key} className="space-y-1.5">
                  <button
                    type="button"
                    disabled={filtering}
                    onClick={() => {
                      const next = !isOpen
                      setExpandedGroups(prev => ({ ...prev, [group.key]: next }))
                      writeBoolPref(prefKeyOf(group), next)
                    }}
                    className="flex w-full items-center gap-1.5 rounded-lg bg-[var(--at-elevated)] px-2 py-1.5 text-left text-xs hover:bg-[var(--at-hover)] disabled:cursor-default"
                  >
                    <span className="text-[10px] text-[var(--at-ink-muted)]">{isOpen ? '▾' : '▸'}</span>
                    <span className="min-w-0 flex-1 truncate font-medium text-[var(--at-ink)]" title={group.items[0]?.model ?? group.label}>
                      {group.label}
                    </span>
                    {group.kind && (
                      <span className="rounded bg-[var(--at-surface)] px-1.5 py-0.5 text-[10px] text-[var(--at-ink-muted)]">
                        {group.kind}
                      </span>
                    )}
                    <span className="font-mono text-[10px] text-[var(--at-ink-secondary)]">
                      {group.enabledCount}/{group.items.length}
                    </span>
                    {group.warning && (
                      <span className="flex h-4 w-4 items-center justify-center rounded-full bg-amber-500/20 text-[10px] font-bold text-amber-600 dark:text-amber-300">
                        !
                      </span>
                    )}
                  </button>

                  {isOpen && (
                    <div className="space-y-1.5 pl-1">
                      {group.items.map(item => (
                        <WorkflowCard
                          key={item.workflowId}
                          item={item}
                          saving={saving[item.workflowId] === true}
                          audit={audit}
                          open={openCard === item.workflowId}
                          detail={details[item.workflowId]}
                          workflowBundleCap={workflowBundleCap}
                          onToggleOpen={() => {
                            const next = openCard === item.workflowId ? '' : item.workflowId
                            setOpenCard(next)
                            if (next) loadDetail(next)
                          }}
                          onEnabled={next => void patch(item.workflowId, { enabled: next })}
                          onSave={body => void patch(item.workflowId, body)}
                          onRemovePreset={name => void patch(item.workflowId, { removePreset: name })}
                          onUseInChat={onUseInChat}
                          onRemove={() => void remove(item.workflowId)}
                        />
                      ))}
                    </div>
                  )}
                </section>
              )
            })}
          </div>
        )}
      </div>

      {importOpen && (
        <WorkflowImportModal
          draft={draft}
          onClose={() => { setImportOpen(false); setDraft(null) }}
          onNotice={showToast}
          onBatchReport={setBatchReport}
          onImported={() => {
            void load(true)
            onWorkflowsChanged?.()
          }}
        />
      )}
    </div>
  )
}
