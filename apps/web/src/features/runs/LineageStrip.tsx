import { useEffect, useState } from 'react'
import { ArrowRight, GitBranch } from 'lucide-react'
import type { GenerationLineageResponse, LineageNodeDto } from '@atelier/shared'
import { api } from '../../api/client.js'

interface LineageStripProps {
  assetId?: string | null
  promptId?: string | null
  onSelectAssetId?: (assetId: string) => void
}

function nodeThumbSrc(node: LineageNodeDto): string | null {
  if (node.assetId) return api.assetThumbUrl(node.assetId)
  if (node.filePath) return api.mediaUrl(node.filePath)
  return null
}

function LineageChip({
  node,
  onSelectAssetId,
}: {
  node: LineageNodeDto
  onSelectAssetId?: (assetId: string) => void
}) {
  const thumb = nodeThumbSrc(node)
  const isCurrent = node.relation === 'current'
  const clickable = !isCurrent && Boolean(node.assetId && onSelectAssetId)
  const label = isCurrent ? '当前' : node.relation === 'ancestor' ? '来源' : '衍生'

  const content = (
    <>
      {thumb ? (
        <img src={thumb} alt="" className="h-8 w-8 shrink-0 rounded object-cover" />
      ) : (
        <div className="flex h-8 w-8 shrink-0 items-center justify-center rounded bg-[var(--at-elevated)] font-mono text-[9px] text-[var(--at-ink-muted)]">
          {node.state}
        </div>
      )}
      <div className="min-w-0 text-left">
        <div className="flex items-center gap-1">
          <span
            className={`rounded px-1 py-0.5 text-[9px] font-medium ${
              isCurrent
                ? 'bg-[var(--at-accent)] text-[var(--at-accent-fg)]'
                : 'bg-[var(--at-elevated)] text-[var(--at-ink-secondary)]'
            }`}
          >
            {label}
          </span>
          <span className="max-w-[84px] truncate font-mono text-[10px] text-[var(--at-ink)]">
            {node.workflowId || (node.promptId ? node.promptId.slice(0, 8) : (node.assetId?.slice(0, 8) ?? 'asset'))}
          </span>
        </div>
        {node.seed && (
          <div className="truncate font-mono text-[9px] text-[var(--at-ink-muted)]">
            seed {node.seed}
          </div>
        )}
      </div>
    </>
  )

  const baseClass = `inline-flex shrink-0 items-center gap-1.5 rounded-lg border px-1.5 py-1 transition ${
    isCurrent
      ? 'border-[var(--at-accent)] bg-[var(--at-accent-soft)]'
      : clickable
        ? 'cursor-pointer border-[var(--at-border-strong)] bg-[var(--at-surface)] hover:border-[var(--at-accent)]'
        : 'border-[var(--at-border)] bg-[var(--at-surface)] opacity-80'
  }`

  if (clickable && node.assetId && onSelectAssetId) {
    return (
      <button
        type="button"
        onClick={() => onSelectAssetId(node.assetId!)}
        title={`跳转到${label}资产 (${node.workflowId})`}
        className={baseClass}
      >
        {content}
      </button>
    )
  }

  return <div className={baseClass}>{content}</div>
}

export function LineageStrip({ assetId, promptId, onSelectAssetId }: LineageStripProps) {
  const [data, setData] = useState<GenerationLineageResponse | null>(null)

  useEffect(() => {
    setData(null)
    if (!assetId && !promptId) return
    const ac = new AbortController()
    let active = true
    const req = assetId
      ? api.getAssetLineage(assetId, ac.signal)
      : api.getRunLineage(promptId!, ac.signal)
    void req
      .then(res => {
        if (active && !ac.signal.aborted) setData(res)
      })
      .catch(() => {
        if (active && !ac.signal.aborted) setData(null)
      })
    return () => {
      active = false
      ac.abort()
    }
  }, [assetId, promptId])

  if (!data || !data.current || (data.ancestors.length === 0 && data.children.length === 0)) {
    return null
  }

  return (
    <div
      aria-label="生图血缘链"
      className="border-t border-[var(--at-border)]/70 bg-[var(--at-surface)]/90 px-3 py-2 text-[11px]"
    >
      <div className="mb-1.5 flex items-center gap-1.5 text-[10px] font-medium text-[var(--at-ink-muted)]">
        <GitBranch className="h-3 w-3 text-[var(--at-accent)]" />
        <span>
          生图血缘（上游 {data.ancestors.length} · 下游衍生 {data.children.length}）
        </span>
      </div>
      <div className="flex items-center gap-1.5 overflow-x-auto pb-0.5">
        {data.ancestors.map((node, idx) => (
          <div key={`anc:${node.assetId ?? node.promptId ?? idx}`} className="inline-flex shrink-0 items-center gap-1.5">
            <LineageChip node={node} onSelectAssetId={onSelectAssetId} />
            <ArrowRight className="h-3 w-3 shrink-0 text-[var(--at-ink-muted)]" />
          </div>
        ))}
        <LineageChip node={data.current} />
        {data.children.length > 0 && (
          <>
            <ArrowRight className="h-3 w-3 shrink-0 text-[var(--at-ink-muted)]" />
            <div className="inline-flex shrink-0 items-center gap-1.5">
              {data.children.map((child, idx) => (
                <LineageChip key={`ch:${child.assetId ?? child.promptId ?? idx}`} node={child} onSelectAssetId={onSelectAssetId} />
              ))}
            </div>
          </>
        )}
      </div>
    </div>
  )
}
