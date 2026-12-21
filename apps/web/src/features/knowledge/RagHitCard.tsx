import { ArrowUpRight } from 'lucide-react'
import type { RagSearchMode, RagSourceType } from '@atelier/shared'

export interface RagHitLike {
  sourceType: RagSourceType
  sourceId: string
  pack?: string | null
  title: string
  matchedBy: RagSearchMode
  snippet: string
  metadata: Record<string, unknown>
}

export interface RagHitAction {
  label: string
  kind: 'workflow' | 'asset' | 'entry' | 'collection'
  target: string
}

export const RAG_SOURCE_LABELS: Record<RagSourceType, string> = {
  workflow: '工作流',
  material_entry: '素材',
  material_collection: '组合卡',
  asset_recipe: '成图配方',
}

export const RAG_MODE_LABELS: Record<RagSearchMode, string> = {
  hybrid: '混合检索',
  vector: '语义检索',
  lexical: '词法检索',
}

export const RAG_MODE_SHORT_LABELS: Record<RagSearchMode, string> = {
  hybrid: '混合',
  vector: '向量',
  lexical: '词法',
}

export function resolveRagHitAction(hit: RagHitLike): RagHitAction | null {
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

interface RagHitCardProps {
  hit: RagHitLike
  variant?: 'panel' | 'drawer'
  onUseWorkflow?: (workflowId: string) => void
  onOpenAssetById?: (assetId: string) => void
  onOpenMaterialByRef?: (ref: string, kind: 'entry' | 'collection') => void
}

export function RagHitCard({
  hit,
  variant = 'panel',
  onUseWorkflow,
  onOpenAssetById,
  onOpenMaterialByRef,
}: RagHitCardProps) {
  const action = resolveRagHitAction(hit)
  const isDrawer = variant === 'drawer'
  const modeLabel = isDrawer ? RAG_MODE_LABELS[hit.matchedBy] : RAG_MODE_SHORT_LABELS[hit.matchedBy]

  const handleAction = (): void => {
    if (!action) return
    if (action.kind === 'workflow') onUseWorkflow?.(action.target)
    else if (action.kind === 'asset') onOpenAssetById?.(action.target)
    else onOpenMaterialByRef?.(action.target, action.kind)
  }

  return (
    <div
      className={
        isDrawer
          ? 'rounded-md border border-[var(--at-border)] bg-[var(--at-surface)] p-2'
          : 'rounded-lg border border-[var(--at-border)] bg-[var(--at-elevated)] p-2.5 transition hover:border-[var(--at-accent-border)]'
      }
    >
      <div className="flex items-start justify-between gap-2">
        <div className="min-w-0 flex-1">
          <div className="flex flex-wrap items-center gap-1 text-[10px]">
            <span className="rounded bg-[var(--at-accent-soft)] px-1.5 py-0.5 font-medium text-[var(--at-accent)]">
              {RAG_SOURCE_LABELS[hit.sourceType]}
            </span>
            {hit.pack && (
              <span className={`rounded px-1.5 py-0.5 text-[var(--at-ink-muted)] ${isDrawer ? 'bg-[var(--at-elevated)]' : 'bg-[var(--at-surface)]'}`}>
                {hit.pack === 'personal' ? '个人' : hit.pack}
              </span>
            )}
            <span className={`rounded px-1.5 py-0.5 text-[var(--at-ink-muted)] ${isDrawer ? 'bg-[var(--at-elevated)]' : 'bg-[var(--at-surface)]'}`}>
              {modeLabel}
            </span>
          </div>
          <div className={`mt-1 truncate font-medium text-[var(--at-ink)] ${isDrawer ? 'text-xs' : ''}`} title={hit.title}>
            {hit.title}
          </div>
        </div>
        {action && (
          <button
            type="button"
            onClick={handleAction}
            className={
              isDrawer
                ? 'inline-flex shrink-0 items-center gap-0.5 rounded border border-[var(--at-border-strong)] bg-[var(--at-elevated)] px-2 py-0.5 text-[10px] font-medium text-[var(--at-accent)] transition hover:border-[var(--at-accent)]'
                : 'inline-flex shrink-0 items-center gap-0.5 rounded-md border border-[var(--at-border-strong)] bg-[var(--at-surface)] px-2 py-1 text-[10px] font-medium text-[var(--at-accent)] transition hover:border-[var(--at-accent)]'
            }
          >
            {action.label}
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
}
