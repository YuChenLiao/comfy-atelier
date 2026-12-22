import { useEffect, useMemo, useRef, useState } from 'react'
import { FolderHeart, Image as ImageIcon, Loader2, Workflow } from 'lucide-react'
import type { AssetItemDto, MaterialCollectionHitDto, MaterialHitDto, WorkflowListItemDto } from '@atelier/shared'
import { api } from '../../api/client.js'
import { collectionToRefSelection, entryToRefSelection } from '../materials/index.js'
import { filterWorkflowsForMention } from './mention-trigger.js'
import type { MentionCandidate, MentionCategory, MentionTriggerMatch } from './mention-trigger.js'

export const MENTION_LISTBOX_ID = 'composer-mention-listbox'

export function mentionOptionId(index: number): string {
  return `composer-mention-option-${index}`
}

const WORKFLOWS_CACHE_TTL_MS = 20_000

const CATEGORY_TABS: Array<{ id: MentionCategory; label: string }> = [
  { id: 'all', label: '全部' },
  { id: 'asset', label: '资产' },
  { id: 'material', label: '素材' },
  { id: 'workflow', label: '工作流' },
]

const KIND_BADGE: Record<MentionCandidate['kind'], { label: string; className: string }> = {
  asset: { label: '资产', className: 'bg-sky-500/15 text-sky-700 dark:text-sky-300' },
  material: { label: '素材', className: 'bg-violet-500/15 text-violet-700 dark:text-violet-300' },
  workflow: { label: '工作流', className: 'bg-emerald-500/15 text-emerald-700 dark:text-emerald-300' },
}

export function useMentionCandidates(
  match: MentionTriggerMatch | null,
  activeCategory: MentionCategory,
): { candidates: MentionCandidate[]; loading: boolean; error: string } {
  const [assets, setAssets] = useState<AssetItemDto[]>([])
  const [materialEntries, setMaterialEntries] = useState<MaterialHitDto[]>([])
  const [materialCollections, setMaterialCollections] = useState<MaterialCollectionHitDto[]>([])
  const [workflows, setWorkflows] = useState<WorkflowListItemDto[]>([])
  const [remoteLoading, setRemoteLoading] = useState(false)
  const [workflowsLoading, setWorkflowsLoading] = useState(false)
  const [error, setError] = useState('')
  const workflowsFetchedAtRef = useRef(0)
  const reqSeqRef = useRef(0)

  const query = match?.query ?? ''
  const isOpen = match !== null
  const needWorkflows = activeCategory === 'all' || activeCategory === 'workflow'

  useEffect(() => {
    if (!isOpen) return
    const now = Date.now()
    if (workflowsFetchedAtRef.current > 0 && now - workflowsFetchedAtRef.current < WORKFLOWS_CACHE_TTL_MS) {
      return
    }
    let active = true
    setWorkflowsLoading(true)
    void api.listWorkflows(false)
      .then(res => {
        if (!active) return
        workflowsFetchedAtRef.current = Date.now()
        setWorkflows(res.workflows ?? [])
      })
      .catch(() => {
        // ignore workflow fetch failure; user can still mention assets/materials
      })
      .finally(() => {
        if (active) setWorkflowsLoading(false)
      })
    return () => { active = false }
  }, [isOpen])

  useEffect(() => {
    if (!isOpen) {
      reqSeqRef.current += 1
      setAssets([])
      setMaterialEntries([])
      setMaterialCollections([])
      setRemoteLoading(false)
      setError('')
      return
    }
    const needAssets = activeCategory === 'all' || activeCategory === 'asset'
    const needMaterials = activeCategory === 'all' || activeCategory === 'material'
    if (!needAssets && !needMaterials) {
      reqSeqRef.current += 1
      setRemoteLoading(false)
      setError('')
      return
    }

    const seq = ++reqSeqRef.current
    // Clear stale remote slices so previous query results cannot be accidentally selected
    if (needAssets) setAssets([])
    if (needMaterials) {
      setMaterialEntries([])
      setMaterialCollections([])
    }
    setRemoteLoading(true)
    setError('')

    const timer = setTimeout(() => {
      const limit = activeCategory === 'all' ? 4 : 8
      const tasks: Array<Promise<'ok' | 'err'>> = []

      if (needAssets) {
        tasks.push(
          api.listAssets({ ...(query ? { q: query } : {}), limit })
            .then(res => {
              if (seq === reqSeqRef.current) setAssets(res.items ?? [])
              return 'ok' as const
            })
            .catch(() => {
              if (seq === reqSeqRef.current) setAssets([])
              return 'err' as const
            }),
        )
      }
      if (needMaterials) {
        tasks.push(
          api.searchMaterials({ ...(query ? { q: query } : {}), limit })
            .then(res => {
              if (seq === reqSeqRef.current) setMaterialEntries(res.items ?? [])
              return 'ok' as const
            })
            .catch(() => {
              if (seq === reqSeqRef.current) setMaterialEntries([])
              return 'err' as const
            }),
          api.listMaterialCollections({ ...(query ? { q: query } : {}), limit: activeCategory === 'all' ? 2 : 4 })
            .then(res => {
              if (seq === reqSeqRef.current) setMaterialCollections(res.items ?? [])
              return 'ok' as const
            })
            .catch(() => {
              if (seq === reqSeqRef.current) setMaterialCollections([])
              return 'err' as const
            }),
        )
      }

      void Promise.all(tasks).then(outcomes => {
        if (seq !== reqSeqRef.current) return
        setRemoteLoading(false)
        const failed = outcomes.filter(o => o === 'err').length
        if (failed === outcomes.length && outcomes.length > 0) {
          setError('加载提及候选失败，请稍后重试')
        } else if (failed > 0) {
          setError('部分提及来源加载失败，已展示可用结果')
        }
      })
    }, 150)

    return () => {
      clearTimeout(timer)
      reqSeqRef.current += 1
    }
  }, [isOpen, query, activeCategory])

  const candidates = useMemo<MentionCandidate[]>(() => {
    if (!isOpen) return []
    const out: MentionCandidate[] = []

    if (activeCategory === 'all' || activeCategory === 'asset') {
      const limit = activeCategory === 'all' ? 4 : 8
      for (const asset of assets.slice(0, limit)) {
        const dim = asset.width && asset.height ? `${asset.width}×${asset.height}` : ''
        out.push({
          kind: 'asset',
          key: `asset:${asset.id}`,
          label: asset.positivePrompt?.trim().slice(0, 42) || asset.workflowId || `资产 ${asset.id.slice(0, 8)}`,
          sublabel: [asset.workflowId, dim].filter(Boolean).join(' · ') || asset.id.slice(0, 8),
          thumbUrl: api.assetThumbUrl(asset.id),
          asset,
        })
      }
    }

    if (activeCategory === 'all' || activeCategory === 'material') {
      const colLimit = activeCategory === 'all' ? 2 : 4
      for (const col of materialCollections.slice(0, colLimit)) {
        const selection = collectionToRefSelection(col)
        out.push({
          kind: 'material',
          key: `mat-col:${col.ref}`,
          label: col.name,
          sublabel: `合集 · ${col.ref}`,
          selection,
        })
      }
      const entryLimit = activeCategory === 'all' ? 4 : 8
      for (const entry of materialEntries.slice(0, entryLimit)) {
        const selection = entryToRefSelection(entry)
        out.push({
          kind: 'material',
          key: `mat:${entry.ref}`,
          label: entry.name || entry.ref,
          sublabel: [entry.role, entry.taxonomy?.[0], entry.ref].filter(Boolean).join(' · '),
          ...(selection.imageUrl ? { thumbUrl: selection.imageUrl } : {}),
          selection,
        })
      }
    }

    if (needWorkflows) {
      const wfLimit = activeCategory === 'all' ? 4 : 8
      for (const wf of filterWorkflowsForMention(workflows, query, wfLimit)) {
        out.push({
          kind: 'workflow',
          key: `wf:${wf.workflowId}`,
          label: wf.title || wf.workflowId,
          sublabel: [wf.workflowId, wf.modelKind, wf.description].filter(Boolean).join(' · '),
          workflow: wf,
        })
      }
    }

    return out
  }, [isOpen, activeCategory, assets, materialCollections, materialEntries, workflows, needWorkflows, query])

  const loading = remoteLoading || (needWorkflows && workflowsLoading && workflows.length === 0)
  return { candidates, loading, error }
}

interface MentionMenuProps {
  category: MentionCategory
  candidates: MentionCandidate[]
  activeIndex: number
  loading: boolean
  error: string
  onCategoryChange: (cat: MentionCategory) => void
  onSelect: (item: MentionCandidate) => void
  onHoverIndex: (index: number) => void
}

export function MentionMenu({
  category,
  candidates,
  activeIndex,
  loading,
  error,
  onCategoryChange,
  onSelect,
  onHoverIndex,
}: MentionMenuProps) {
  const optionRefs = useRef<Map<number, HTMLButtonElement>>(new Map())

  useEffect(() => {
    const el = optionRefs.current.get(activeIndex)
    if (el && typeof el.scrollIntoView === 'function') {
      el.scrollIntoView({ block: 'nearest' })
    }
  }, [activeIndex, candidates.length])

  return (
    <div className="mb-1.5 overflow-hidden rounded-xl border border-[var(--at-border-strong)] bg-[var(--at-surface)] shadow-lg">
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[var(--at-border)] bg-[var(--at-elevated)]/70 px-2 py-1.5">
        <div className="flex items-center gap-1" role="tablist" aria-label="提及类型筛选">
          {CATEGORY_TABS.map(tab => (
            <button
              key={tab.id}
              type="button"
              role="tab"
              aria-selected={category === tab.id}
              onMouseDown={e => e.preventDefault()}
              onClick={() => onCategoryChange(tab.id)}
              className={`rounded-md px-2 py-0.5 text-[11px] font-medium transition ${
                category === tab.id
                  ? 'bg-[var(--at-accent)] text-[var(--at-accent-fg)]'
                  : 'text-[var(--at-ink-secondary)] hover:bg-[var(--at-hover)] hover:text-[var(--at-ink)]'
              }`}
            >
              {tab.label}
            </button>
          ))}
        </div>
        <div className="flex items-center gap-1.5 text-[10px] text-[var(--at-ink-muted)]">
          {loading && candidates.length > 0 && <Loader2 className="h-3 w-3 animate-spin" />}
          <span>↑↓ 选择 · Enter/Tab 插入 · Esc 关闭</span>
        </div>
      </div>

      {error && (
        <div role="status" className="border-b border-rose-500/20 bg-rose-500/10 px-2.5 py-1 text-[11px] text-rose-600 dark:text-rose-300">
          {error}
        </div>
      )}

      <div
        id={MENTION_LISTBOX_ID}
        role="listbox"
        aria-label="提及资产、素材或工作流"
        className="max-h-60 overflow-y-auto p-1"
      >
        {loading && candidates.length === 0 && (
          <div className="flex items-center justify-center gap-1.5 py-4 text-xs text-[var(--at-ink-muted)]">
            <Loader2 className="h-3.5 w-3.5 animate-spin" />
            正在检索…
          </div>
        )}
        {!loading && !error && candidates.length === 0 && (
          <div className="py-4 text-center text-xs text-[var(--at-ink-muted)]">
            未找到匹配的资产、素材或工作流
          </div>
        )}

        {candidates.map((item, idx) => {
          const active = idx === activeIndex
          const badge = KIND_BADGE[item.kind]
          return (
            <button
              key={item.key}
              id={mentionOptionId(idx)}
              ref={node => {
                if (node) optionRefs.current.set(idx, node)
                else optionRefs.current.delete(idx)
              }}
              type="button"
              role="option"
              aria-selected={active}
              onMouseDown={e => {
                e.preventDefault()
                onSelect(item)
              }}
              onMouseEnter={() => onHoverIndex(idx)}
              className={`flex w-full items-center gap-2.5 rounded-lg px-2 py-1.5 text-left text-xs transition ${
                active
                  ? 'bg-[var(--at-accent-soft)] text-[var(--at-accent)]'
                  : 'text-[var(--at-ink)] hover:bg-[var(--at-hover)]'
              }`}
            >
              {'thumbUrl' in item && item.thumbUrl ? (
                <img
                  src={item.thumbUrl}
                  alt=""
                  className="h-7 w-7 shrink-0 rounded-md border border-[var(--at-border)] object-cover"
                />
              ) : (
                <div className="flex h-7 w-7 shrink-0 items-center justify-center rounded-md border border-[var(--at-border)] bg-[var(--at-elevated)] text-[var(--at-ink-secondary)]">
                  {item.kind === 'asset' ? (
                    <ImageIcon className="h-3.5 w-3.5" />
                  ) : item.kind === 'material' ? (
                    <FolderHeart className="h-3.5 w-3.5" />
                  ) : (
                    <Workflow className="h-3.5 w-3.5" />
                  )}
                </div>
              )}
              <div className="min-w-0 flex-1">
                <div className="truncate font-medium">{item.label}</div>
                {item.sublabel && (
                  <div className="truncate text-[10px] text-[var(--at-ink-muted)]">{item.sublabel}</div>
                )}
              </div>
              <span className={`shrink-0 rounded px-1.5 py-0.5 text-[10px] font-medium ${badge.className}`}>
                {badge.label}
              </span>
            </button>
          )
        })}
      </div>
    </div>
  )
}
