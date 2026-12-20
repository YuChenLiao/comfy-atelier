import { useCallback, useEffect, useRef, useState } from 'react'
import {
  ArrowUpRight,
  BookOpen,
  Loader2,
  Maximize2,
  Minimize2,
  Search,
  Star,
  X,
} from 'lucide-react'
import type {
  RagSearchHit,
  RagSearchMode,
  RagSearchResponse,
  RagSourceType,
  RagStatusResponse,
  RagSyncRequest,
} from '@atelier/shared'
import { api } from '../../api/client.js'
import { KnowledgeIndexCard } from './KnowledgeIndexCard.js'

interface KnowledgePanelProps {
  active: boolean
  expanded: boolean
  refreshVersion?: number
  onToggleExpand: () => void
  onOpenEmbeddingSettings: () => void
  onUseWorkflow: (workflowId: string) => void
  onOpenAssetById: (assetId: string) => void
  onOpenMaterialByRef: (ref: string, kind: 'entry' | 'collection') => void
}

const SOURCE_FILTER_OPTIONS: Array<{ id: '' | RagSourceType; label: string }> = [
  { id: '', label: '全部' },
  { id: 'workflow', label: '工作流' },
  { id: 'material_entry', label: '素材' },
  { id: 'material_collection', label: '组合卡' },
  { id: 'asset_recipe', label: '配方' },
]

const SOURCE_BADGES: Record<RagSourceType, string> = {
  workflow: '工作流',
  material_entry: '素材',
  material_collection: '组合卡',
  asset_recipe: '成图配方',
}

const MODE_BADGES: Record<RagSearchMode, string> = {
  hybrid: '混合',
  vector: '向量',
  lexical: '词法',
}

function getHitAction(hit: RagSearchHit): { label: string; kind: 'workflow' | 'asset' | 'entry' | 'collection'; target: string } | null {
  if (hit.sourceType === 'workflow') {
    const wfId = typeof hit.metadata.workflowId === 'string' && hit.metadata.workflowId
      ? hit.metadata.workflowId
      : hit.sourceId
    return { label: '填入对话', kind: 'workflow', target: wfId }
  }
  if (hit.sourceType === 'asset_recipe') {
    const assetId = typeof hit.metadata.assetId === 'string' && hit.metadata.assetId
      ? hit.metadata.assetId
      : hit.sourceId
    return { label: '查看成图', kind: 'asset', target: assetId }
  }
  if (hit.sourceType === 'material_entry') {
    const ref = typeof hit.metadata.ref === 'string' && hit.metadata.ref ? hit.metadata.ref : hit.sourceId
    return { label: '查看素材', kind: 'entry', target: ref }
  }
  if (hit.sourceType === 'material_collection') {
    const rawRef = typeof hit.metadata.ref === 'string' && hit.metadata.ref ? hit.metadata.ref : hit.sourceId
    const ref = rawRef.startsWith('collection:') ? rawRef.slice('collection:'.length) : rawRef
    return { label: '查看合集', kind: 'collection', target: ref }
  }
  return null
}

export function KnowledgePanel({
  active,
  expanded,
  refreshVersion = 0,
  onToggleExpand,
  onOpenEmbeddingSettings,
  onUseWorkflow,
  onOpenAssetById,
  onOpenMaterialByRef,
}: KnowledgePanelProps) {
  const [status, setStatus] = useState<RagStatusResponse | null>(null)
  const [statusLoading, setStatusLoading] = useState(false)
  const [statusError, setStatusError] = useState('')
  const [busyAction, setBusyAction] = useState<string | null>(null)

  const [query, setQuery] = useState('')
  const [mode, setMode] = useState<RagSearchMode>('hybrid')
  const [sourceFilter, setSourceFilter] = useState<'' | RagSourceType>('')
  const [starredOnly, setStarredOnly] = useState(false)
  const [searching, setSearching] = useState(false)
  const [searchError, setSearchError] = useState('')
  const [result, setResult] = useState<RagSearchResponse | null>(null)

  const abortRef = useRef<AbortController | null>(null)
  const statusSeqRef = useRef(0)
  const searchAbortRef = useRef<AbortController | null>(null)
  const searchSeqRef = useRef(0)
  const mountedRef = useRef(true)

  useEffect(() => {
    mountedRef.current = true
    return () => {
      mountedRef.current = false
      abortRef.current?.abort()
      searchAbortRef.current?.abort()
    }
  }, [])

  const fetchStatus = useCallback(async (silent = false): Promise<void> => {
    abortRef.current?.abort()
    const seq = ++statusSeqRef.current
    const ac = new AbortController()
    abortRef.current = ac
    if (!silent) setStatusLoading(true)
    try {
      const next = await api.getRagStatus(ac.signal)
      if (!mountedRef.current || ac.signal.aborted || seq !== statusSeqRef.current) return
      setStatus(next)
      setStatusError('')
    } catch (err) {
      if (!mountedRef.current || ac.signal.aborted || seq !== statusSeqRef.current) return
      setStatusError(err instanceof Error ? err.message : String(err))
    } finally {
      if (mountedRef.current && !silent && seq === statusSeqRef.current) setStatusLoading(false)
    }
  }, [])

  useEffect(() => {
    if (!active) {
      abortRef.current?.abort()
      return
    }
    void fetchStatus(false)
  }, [active, refreshVersion, fetchStatus])

  const shouldPoll = active && (
    status?.sync.running === true
    || status?.modelState === 'downloading'
    || status?.modelState === 'loading'
  )

  useEffect(() => {
    if (!shouldPoll) return
    const timer = setInterval(() => {
      void fetchStatus(true)
    }, 1200)
    return () => clearInterval(timer)
  }, [shouldPoll, fetchStatus])

  const handleSync = async (req: RagSyncRequest): Promise<void> => {
    setBusyAction(req.scope ?? 'personal')
    setStatusError('')
    try {
      const progress = await api.syncRag(req)
      if (!mountedRef.current) return
      setStatus(prev => (prev ? { ...prev, sync: progress } : prev))
      await fetchStatus(true)
    } catch (err) {
      if (!mountedRef.current) return
      setStatusError(err instanceof Error ? err.message : String(err))
    } finally {
      if (mountedRef.current) setBusyAction(null)
    }
  }

  const handleCancel = async (): Promise<void> => {
    setBusyAction('cancel')
    try {
      const progress = await api.cancelRagSync()
      if (!mountedRef.current) return
      setStatus(prev => (prev ? { ...prev, sync: progress } : prev))
      await fetchStatus(true)
    } catch (err) {
      if (!mountedRef.current) return
      setStatusError(err instanceof Error ? err.message : String(err))
    } finally {
      if (mountedRef.current) setBusyAction(null)
    }
  }

  const executeSearch = useCallback(async (params: {
    query: string
    mode: RagSearchMode
    sourceFilter: '' | RagSourceType
    starredOnly: boolean
  }): Promise<void> => {
    const trimmed = params.query.trim()
    if (!trimmed) return
    searchAbortRef.current?.abort()
    const seq = ++searchSeqRef.current
    const ac = new AbortController()
    searchAbortRef.current = ac
    setSearching(true)
    setSearchError('')
    try {
      const res = await api.searchRag(
        {
          query: trimmed,
          mode: params.mode,
          ...(params.sourceFilter ? { sources: [params.sourceFilter] } : {}),
          ...(params.starredOnly && (params.sourceFilter === '' || params.sourceFilter === 'asset_recipe')
            ? { starredOnly: true }
            : {}),
          limit: 12,
        },
        ac.signal,
      )
      if (!mountedRef.current || ac.signal.aborted || seq !== searchSeqRef.current) return
      setResult(res)
    } catch (err) {
      if (!mountedRef.current || ac.signal.aborted || seq !== searchSeqRef.current) return
      setSearchError(err instanceof Error ? err.message : String(err))
    } finally {
      if (mountedRef.current && seq === searchSeqRef.current) setSearching(false)
    }
  }, [])

  const runSearch = async (e?: React.FormEvent): Promise<void> => {
    e?.preventDefault()
    await executeSearch({ query, mode, sourceFilter, starredOnly })
  }

  const clearSearch = (): void => {
    searchAbortRef.current?.abort()
    searchSeqRef.current += 1
    setSearching(false)
    setQuery('')
    setResult(null)
    setSearchError('')
  }

  const triggerHitAction = (hit: RagSearchHit): void => {
    const action = getHitAction(hit)
    if (!action) return
    if (action.kind === 'workflow') onUseWorkflow(action.target)
    else if (action.kind === 'asset') onOpenAssetById(action.target)
    else onOpenMaterialByRef(action.target, action.kind)
  }

  return (
    <div className="flex h-full flex-col">
      <div className="flex shrink-0 items-center justify-between border-b border-[var(--at-border)] px-3.5 py-2.5">
        <div className="flex items-center gap-1.5 text-xs font-semibold text-[var(--at-ink)]">
          <BookOpen className="h-3.5 w-3.5 text-[var(--at-accent)]" />
          <span>知识库检索与管理</span>
          {status && (
            <span className="rounded-full bg-[var(--at-elevated)] px-1.5 py-0.5 font-mono text-[10px] font-normal text-[var(--at-ink-muted)]">
              {status.totals.chunks}
            </span>
          )}
        </div>
        <button
          type="button"
          title={expanded ? '恢复侧栏宽度' : '展开全宽查看'}
          onClick={onToggleExpand}
          className="rounded-md p-1 text-[var(--at-ink-muted)] transition hover:bg-[var(--at-hover)] hover:text-[var(--at-ink)]"
        >
          {expanded ? <Minimize2 className="h-3.5 w-3.5" /> : <Maximize2 className="h-3.5 w-3.5" />}
        </button>
      </div>

      <div className="flex-1 space-y-3 overflow-y-auto p-3">
        {/* 混合检索工作台 */}
        <div className="space-y-2.5 rounded-xl border border-[var(--at-border)] bg-[var(--at-surface)] p-3 text-xs">
          <form onSubmit={e => void runSearch(e)} className="flex items-center gap-1.5">
            <div className="relative min-w-0 flex-1">
              <Search className="pointer-events-none absolute top-1/2 left-2.5 h-3.5 w-3.5 -translate-y-1/2 text-[var(--at-ink-muted)]" />
              <input
                value={query}
                onChange={e => setQuery(e.target.value)}
                placeholder="搜工作流、角色素材或历史成图配方…"
                aria-label="知识库检索关键词"
                className="w-full rounded-lg border border-[var(--at-border-strong)] bg-[var(--at-elevated)] py-1.5 pr-7 pl-8 text-xs text-[var(--at-ink)] outline-none focus:border-[var(--at-accent)]"
              />
              {query && (
                <button
                  type="button"
                  aria-label="清空检索词"
                  onClick={clearSearch}
                  className="absolute top-1/2 right-1.5 -translate-y-1/2 rounded p-0.5 text-[var(--at-ink-muted)] hover:text-[var(--at-ink)]"
                >
                  <X className="h-3 w-3" />
                </button>
              )}
            </div>
            <button
              type="submit"
              disabled={searching || !query.trim()}
              className="shrink-0 rounded-lg bg-[var(--at-accent)] px-3 py-1.5 text-xs font-medium text-[var(--at-accent-fg)] transition hover:bg-[var(--at-accent-hover)] disabled:opacity-45"
            >
              {searching ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : '检索'}
            </button>
          </form>

          <div className="flex flex-wrap items-center gap-1">
            <select
              aria-label="检索模式"
              value={mode}
              onChange={e => {
                const nextMode = e.target.value as RagSearchMode
                setMode(nextMode)
                if (result !== null && query.trim()) {
                  void executeSearch({ query, mode: nextMode, sourceFilter, starredOnly })
                }
              }}
              className="rounded-md border border-[var(--at-border)] bg-[var(--at-elevated)] px-1.5 py-0.5 text-[11px] text-[var(--at-ink-secondary)] outline-none focus:border-[var(--at-accent)]"
            >
              <option value="hybrid">混合 RRF</option>
              <option value="vector">纯向量</option>
              <option value="lexical">纯词法</option>
            </select>
            {SOURCE_FILTER_OPTIONS.map(opt => {
              const selected = sourceFilter === opt.id
              return (
                <button
                  key={opt.id || 'all'}
                  type="button"
                  onClick={() => {
                    setSourceFilter(opt.id)
                    if (result !== null && query.trim()) {
                      void executeSearch({ query, mode, sourceFilter: opt.id, starredOnly })
                    }
                  }}
                  className={`rounded-md border px-2 py-0.5 text-[11px] transition ${
                    selected
                      ? 'border-[var(--at-accent-border)] bg-[var(--at-accent-soft)] text-[var(--at-accent)]'
                      : 'border-[var(--at-border)] bg-[var(--at-elevated)] text-[var(--at-ink-secondary)] hover:text-[var(--at-ink)]'
                  }`}
                >
                  {opt.label}
                </button>
              )
            })}
            {(sourceFilter === '' || sourceFilter === 'asset_recipe') && (
              <button
                type="button"
                onClick={() => {
                  const nextStar = !starredOnly
                  setStarredOnly(nextStar)
                  if (result !== null && query.trim()) {
                    void executeSearch({ query, mode, sourceFilter, starredOnly: nextStar })
                  }
                }}
                className={`inline-flex items-center gap-1 rounded-md border px-2 py-0.5 text-[11px] transition ${
                  starredOnly
                    ? 'border-amber-500/40 bg-amber-500/15 text-amber-700 dark:text-amber-300'
                    : 'border-[var(--at-border)] bg-[var(--at-elevated)] text-[var(--at-ink-secondary)] hover:text-[var(--at-ink)]'
                }`}
              >
                <Star className="h-3 w-3" />
                仅星标
              </button>
            )}
          </div>

          {searchError && (
            <div className="rounded-lg bg-rose-500/15 px-2.5 py-1.5 text-[11px] text-rose-700 dark:text-rose-200">
              {searchError}
            </div>
          )}

          {result && (
            <div className="space-y-2 pt-1">
              <div className="flex flex-wrap items-center justify-between gap-1 text-[11px] text-[var(--at-ink-muted)]">
                <span>
                  命中 <strong className="text-[var(--at-ink)]">{result.hits.length}</strong> 条 · {MODE_BADGES[result.modeUsed]} · {result.tookMs}ms
                </span>
                {result.degradedReason && (
                  <span className="text-amber-700 dark:text-amber-300">{result.degradedReason}</span>
                )}
              </div>

              {result.hits.length === 0 ? (
                <div className="rounded-lg bg-[var(--at-elevated)] px-3 py-4 text-center text-[11px] text-[var(--at-ink-muted)]">
                  未找到匹配条目，可尝试换词或先在下方同步知识库索引。
                </div>
              ) : (
                <div className={expanded ? 'grid grid-cols-2 gap-2' : 'space-y-2'}>
                  {result.hits.map(hit => {
                    const action = getHitAction(hit)
                    return (
                      <div
                        key={hit.id}
                        className="rounded-lg border border-[var(--at-border)] bg-[var(--at-elevated)] p-2.5 transition hover:border-[var(--at-accent-border)]"
                      >
                        <div className="flex items-start justify-between gap-2">
                          <div className="min-w-0 flex-1">
                            <div className="flex flex-wrap items-center gap-1 text-[10px]">
                              <span className="rounded bg-[var(--at-accent-soft)] px-1.5 py-0.5 font-medium text-[var(--at-accent)]">
                                {SOURCE_BADGES[hit.sourceType]}
                              </span>
                              {hit.pack && (
                                <span className="rounded bg-[var(--at-surface)] px-1.5 py-0.5 text-[var(--at-ink-muted)]">
                                  {hit.pack === 'personal' ? '个人' : hit.pack}
                                </span>
                              )}
                              <span className="rounded bg-[var(--at-surface)] px-1.5 py-0.5 text-[var(--at-ink-muted)]">
                                {MODE_BADGES[hit.matchedBy]}
                              </span>
                            </div>
                            <div className="mt-1 truncate font-medium text-[var(--at-ink)]" title={hit.title}>
                              {hit.title}
                            </div>
                          </div>
                          {action && (
                            <button
                              type="button"
                              onClick={() => triggerHitAction(hit)}
                              className="inline-flex shrink-0 items-center gap-0.5 rounded-md border border-[var(--at-border-strong)] bg-[var(--at-surface)] px-2 py-1 text-[10px] font-medium text-[var(--at-accent)] transition hover:border-[var(--at-accent)]"
                            >
                              {action.label}
                              <ArrowUpRight className="h-3 w-3" />
                            </button>
                          )}
                        </div>
                        <p className="mt-1 line-clamp-2 text-[11px] leading-relaxed text-[var(--at-ink-secondary)]">
                          {hit.snippet}
                        </p>
                      </div>
                    )
                  })}
                </div>
              )}
            </div>
          )}
        </div>

        {/* 索引状态与同步控制 */}
        <KnowledgeIndexCard
          status={status}
          loading={statusLoading}
          busyAction={busyAction}
          error={statusError || undefined}
          onSync={req => void handleSync(req)}
          onCancel={() => void handleCancel()}
          onRefresh={() => void fetchStatus(false)}
          onOpenEmbeddingSettings={onOpenEmbeddingSettings}
        />
      </div>
    </div>
  )
}
