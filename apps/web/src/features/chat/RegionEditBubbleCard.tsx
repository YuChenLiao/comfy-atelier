import { Paintbrush } from 'lucide-react'
import type { RegionEditPart } from '@atelier/shared'
import { api } from '../../api/client.js'

interface RegionEditBubbleCardProps {
  part: RegionEditPart
  onPreviewImage?: (path: string) => void
}

const MODE_LABELS: Record<RegionEditPart['mode'], string> = {
  inpaint: '局部重绘',
  annotate: '红框批注',
  both: '蒙版 + 批注',
}

export function RegionEditBubbleCard({ part, onPreviewImage }: RegionEditBubbleCardProps) {
  const covPct = Math.round(part.maskCoverage * 1000) / 10
  const notedBoxes = part.bboxes.filter(b => b.note)

  return (
    <div className="flex max-w-[320px] items-start gap-2.5 rounded-xl border border-rose-500/35 bg-[var(--at-surface)] p-2 text-left">
      <button
        type="button"
        onClick={() => onPreviewImage?.(part.annotatedPath)}
        className="relative h-16 w-16 shrink-0 overflow-hidden rounded-lg border border-[var(--at-border)] bg-black/10"
        title="查看标注预览"
      >
        <img
          src={api.mediaUrl(part.annotatedPath)}
          alt="局部重绘标注预览"
          className="h-full w-full object-cover"
        />
      </button>
      <div className="min-w-0 flex-1 space-y-1">
        <div className="flex items-center gap-1.5 text-[11px] font-semibold text-rose-600 dark:text-rose-300">
          <Paintbrush className="h-3 w-3 shrink-0" />
          <span>{MODE_LABELS[part.mode]}</span>
          {part.maskCoverage > 0 && (
            <span className="font-mono text-[10px] font-normal text-[var(--at-ink-muted)]">
              {covPct}%
            </span>
          )}
        </div>
        <div className="font-mono text-[10px] text-[var(--at-ink-muted)]">
          {part.width}×{part.height}
          {part.bboxes.length > 0 ? ` · ${part.bboxes.length} 处区域` : ''}
        </div>
        {notedBoxes.length > 0 && (
          <div className="space-y-0.5 text-[10px] text-[var(--at-ink-secondary)]">
            {notedBoxes.slice(0, 3).map((b, i) => (
              <div key={i} className="truncate">
                <span className="font-mono font-semibold text-rose-500">#{i + 1}</span> {b.note}
              </div>
            ))}
          </div>
        )}
      </div>
    </div>
  )
}
