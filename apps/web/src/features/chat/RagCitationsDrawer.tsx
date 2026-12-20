import { useState } from 'react'
import { ArrowUpRight, BookOpen, ChevronDown, ChevronRight } from 'lucide-react'
import type { RagSearchMode, RagSourceType, ToolResultPart } from '@atelier/shared'

export interface RagCitationHit {
  sourceType: RagSourceType
  sourceId: string
  pack?: string
  title: string
  score: number
  matchedBy: RagSearchMode
  snippet: string
  metadata: Record<string, unknown>
}

export interface ParsedRagCitationResult {
  callId: string
  modeUsed: RagSearchMode
  tookMs: number
  degradedReason?: string
  hits: RagCitationHit[]
}

const VALID_SOURCES = new Set<string>(['workflow', 'material_entry', 'material_collection', 'asset_recipe'])
const VALID_MODES = new Set<string>(['hybrid', 'vector', 'lexical'])

const SOURCE_LABELS: Record<RagSourceType, string> = {
  workflow: '工作流',
  material_entry: '素材',
  material_collection: '组合卡',
  asset_recipe: '成图配方',
}

const MODE_LABELS: Record<RagSearchMode, string> = {
  hybrid: '混合检索',
  vector: '语义检索',
  lexical: '词法检索',
}

export function parseRagToolResult(part: ToolResultPart): ParsedRagCitationResult | null {
  if (part.name !== 'atelier_knowledge_search' || part.isError) return null
  if (!part.result || typeof part.result !== 'object' || Array.isArray(part.result)) return null
  const obj = part.result as Record<string, unknown>
  if (obj.ok !== true || !Array.isArray(obj.hits)) return null

  const modeUsed: RagSearchMode = typeof obj.modeUsed === 'string' && VALID_MODES.has(obj.modeUsed)
    ? (obj.modeUsed as RagSearchMode)
    : 'hybrid'
  const tookMs = typeof obj.tookMs === 'number' && Number.isFinite(obj.tookMs) ? Math.round(obj.tookMs) : 0
  const degradedReason = typeof obj.degradedReason === 'string' && obj.degradedReason.trim()
    ? obj.degradedReason.trim()
    : undefined

  const hits: RagCitationHit[] = []
  for (const raw of obj.hits) {
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) continue
    const h = raw as Record<string, unknown>
    if (typeof h.sourceType !== 'string' || !VALID_SOURCES.has(h.sourceType)) continue
    if (typeof h.sourceId !== 'string' || typeof h.title !== 'string') continue
    hits.push({
      sourceType: h.sourceType as RagSourceType,
      sourceId: h.sourceId,
      ...(typeof h.pack === 'string' && h.pack ? { pack: h.pack } : {}),
      title: h.title,
      score: typeof h.score === 'number' ? h.score : 0,
      matchedBy: typeof h.matchedBy === 'string' && VALID_MODES.has(h.matchedBy)
        ? (h.matchedBy as RagSearchMode)
        : modeUsed,
      snippet: typeof h.snippet === 'string' ? h.snippet : '',
      metadata: h.metadata && typeof h.metadata === 'object' && !Array.isArray(h.metadata)
        ? (h.metadata as Record<string, unknown>)
        : {},
    })
  }

  return {
    callId: part.callId,
    modeUsed,
    tookMs,
    ...(degradedReason ? { degradedReason } : {}),
    hits,
  }
}

interface RagCitationsDrawerProps {
  citation: ParsedRagCitationResult
  query?: string
  defaultOpen?: boolean
  onUseWorkflow?: (workflowId: string) => void
  onOpenAssetById?: (assetId: string) => void
  onOpenMaterialByRef?: (ref: string, kind: 'entry' | 'collection') => void
}

function resolveHitAction(hit: RagCitationHit): { label: string; kind: 'workflow' | 'asset' | 'entry' | 'collection'; target: string } | null {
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
    const raw = typeof hit.metadata.ref === 'string' && hit.metadata.ref ? hit.metadata.ref : hit.sourceId
    const ref = raw.startsWith('collection:') ? raw.slice('collection:'.length) : raw
    return { label: '查看合集', kind: 'collection', target: ref }
  }
  return null
}

export function RagCitationsDrawer({
  citation,
  query,
  defaultOpen = false,
  onUseWorkflow,
  onOpenAssetById,
  onOpenMaterialByRef,
}: RagCitationsDrawerProps) {
  const [open, setOpen] = useState(defaultOpen)
  const shortQuery = query && query.length > 26 ? `${query.slice(0, 26)}…` : query

  const handleAction = (hit: RagCitationHit): void => {
    const act = resolveHitAction(hit)
    if (!act) return
    if (act.kind === 'workflow') onUseWorkflow?.(act.target)
    else if (act.kind === 'asset') onOpenAssetById?.(act.target)
    else onOpenMaterialByRef?.(act.target, act.kind)
  }

  return (
    <div className="mb-2 rounded-lg border border-[var(--at-border)] bg-[var(--at-elevated)] text-xs">
      <button
        type="button"
        onClick={() => setOpen(v => !v)}
        className="flex w-full items-center gap-1.5 px-2.5 py-1.5 text-left text-[11px] text-[var(--at-ink-secondary)] transition hover:text-[var(--at-ink)]"
      >
        {open ? <ChevronDown className="h-3 w-3 shrink-0" /> : <ChevronRight className="h-3 w-3 shrink-0" />}
        <BookOpen className="h-3 w-3 shrink-0 text-[var(--at-accent)]" />
        <span className="font-medium text-[var(--at-ink)]">知识库命中 {citation.hits.length} 条</span>
        {shortQuery && (
          <span className="truncate text-[var(--at-ink-muted)]">「{shortQuery}」</span>
        )}
        <span className="ml-auto shrink-0 rounded bg-[var(--at-surface)] px-1.5 py-0.5 text-[10px] text-[var(--at-ink-muted)]">
          {MODE_LABELS[citation.modeUsed]} · {citation.tookMs}ms
        </span>
      </button>

      {open && (
        <div className="space-y-2 border-t border-[var(--at-border)] p-2.5">
          {citation.degradedReason && (
            <div className="rounded-md bg-amber-500/12 px-2 py-1 text-[11px] text-amber-800 dark:text-amber-200">
              已降级：{citation.degradedReason}
            </div>
          )}

          {citation.hits.length === 0 ? (
            <div className="py-1 text-[11px] text-[var(--at-ink-muted)]">未命中相关知识库条目</div>
          ) : (
            <div className="space-y-1.5">
              {citation.hits.map(hit => {
                const act = resolveHitAction(hit)
                return (
                  <div
                    key={`${hit.sourceType}:${hit.sourceId}`}
                    className="rounded-md border border-[var(--at-border)] bg-[var(--at-surface)] p-2"
                  >
                    <div className="flex items-start justify-between gap-2">
                      <div className="min-w-0 flex-1">
                        <div className="flex flex-wrap items-center gap-1 text-[10px]">
                          <span className="rounded bg-[var(--at-accent-soft)] px-1.5 py-0.5 font-medium text-[var(--at-accent)]">
                            {SOURCE_LABELS[hit.sourceType]}
                          </span>
                          {hit.pack && (
                            <span className="rounded bg-[var(--at-elevated)] px-1 py-0.5 text-[var(--at-ink-muted)]">
                              {hit.pack === 'personal' ? '个人' : hit.pack}
                            </span>
                          )}
                          <span className="rounded bg-[var(--at-elevated)] px-1 py-0.5 text-[var(--at-ink-muted)]">
                            {MODE_LABELS[hit.matchedBy]}
                          </span>
                        </div>
                        <div className="mt-1 truncate text-xs font-medium text-[var(--at-ink)]" title={hit.title}>
                          {hit.title}
                        </div>
                      </div>
                      {act && (
                        <button
                          type="button"
                          onClick={() => handleAction(hit)}
                          className="inline-flex shrink-0 items-center gap-0.5 rounded border border-[var(--at-border-strong)] bg-[var(--at-elevated)] px-2 py-0.5 text-[10px] font-medium text-[var(--at-accent)] transition hover:border-[var(--at-accent)]"
                        >
                          {act.label}
                          <ArrowUpRight className="h-3 w-3" />
                        </button>
                      )}
                    </div>
                    {hit.snippet && (
                      <p className="mt-1 line-clamp-2 text-[11px] leading-relaxed text-[var(--at-ink-secondary)]">
                        {hit.snippet}
                      </p>
                    )}
                  </div>
                )
              })}
            </div>
          )}
        </div>
      )}
    </div>
  )
}
