import { useEffect, useState } from 'react'
import { Paintbrush, X } from 'lucide-react'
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
  const [previewOpen, setPreviewOpen] = useState(false)
  const covPct = Math.round(part.maskCoverage * 1000) / 10
  const notedBoxes = part.bboxes
    .map((b, idx) => ({ num: idx + 1, note: b.note }))
    .filter((b): b is { num: number; note: string } => Boolean(b.note))

  useEffect(() => {
    if (!previewOpen) return
    const onKeyDown = (e: KeyboardEvent): void => {
      if (e.key === 'Escape') setPreviewOpen(false)
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [previewOpen])

  const handlePreview = (): void => {
    if (onPreviewImage) onPreviewImage(part.annotatedPath)
    else setPreviewOpen(true)
  }

  return (
    <>
      <div className="flex max-w-[320px] items-start gap-2.5 rounded-xl border border-rose-500/35 bg-[var(--at-surface)] p-2 text-left">
        <button
          type="button"
          onClick={handlePreview}
          className="relative h-16 w-16 shrink-0 overflow-hidden rounded-lg border border-[var(--at-border)] bg-black/10 transition hover:opacity-90"
          title="查看标注预览"
          aria-label="查看标注预览"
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
              {notedBoxes.slice(0, 3).map(b => (
                <div key={b.num} className="truncate">
                  <span className="font-mono font-semibold text-rose-500">#{b.num}</span> {b.note}
                </div>
              ))}
            </div>
          )}
        </div>
      </div>

      {previewOpen && (
        <div
          role="dialog"
          aria-label="局部重绘标注大图"
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/75 p-4 backdrop-blur-sm"
          onClick={() => setPreviewOpen(false)}
        >
          <div className="relative max-h-[88vh] max-w-[90vw]" onClick={e => e.stopPropagation()}>
            <button
              type="button"
              aria-label="关闭标注预览"
              onClick={() => setPreviewOpen(false)}
              className="absolute right-2 top-2 rounded-full bg-black/65 p-1.5 text-white hover:bg-black/85"
            >
              <X className="h-4 w-4" />
            </button>
            <img
              src={api.mediaUrl(part.annotatedPath)}
              alt="局部重绘标注大图"
              className="max-h-[86vh] max-w-[88vw] rounded-xl border border-white/15 object-contain shadow-2xl"
            />
          </div>
        </div>
      )}
    </>
  )
}
