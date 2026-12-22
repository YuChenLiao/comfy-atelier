import { useEffect, useMemo, useRef, useState } from 'react'
import type { AssetItemDto } from '@atelier/shared'
import { AssetCard } from './AssetCard.js'

interface AssetMasonryGridProps {
  items: AssetItemDto[]
  selecting: boolean
  selectedIds: Set<string>
  disabled?: boolean
  onToggleSelect: (id: string) => void
  onOpenLightbox: (asset: AssetItemDto) => void
  onRerun: (asset: AssetItemDto) => void
  onDirectRun?: (asset: AssetItemDto) => void
  onToggleFavorite: (asset: AssetItemDto) => void
  onAddToChat: (asset: AssetItemDto) => void
  onTrash: (asset: AssetItemDto) => void
  onSaveAsMaterial?: (asset: AssetItemDto) => void
  onNotify?: (message: string) => void
}

function computeColumnCount(width: number): number {
  if (width >= 1060) return 5
  if (width >= 760) return 4
  if (width >= 480) return 3
  return 2
}

export function AssetMasonryGrid({
  items,
  selecting,
  selectedIds,
  disabled,
  onToggleSelect,
  onOpenLightbox,
  onRerun,
  onDirectRun,
  onToggleFavorite,
  onAddToChat,
  onTrash,
  onSaveAsMaterial,
  onNotify,
}: AssetMasonryGridProps) {
  const containerRef = useRef<HTMLDivElement>(null)
  const [columnCount, setColumnCount] = useState(2)

  useEffect(() => {
    const el = containerRef.current
    if (!el) return
    const update = (): void => {
      const w = el.clientWidth
      if (w > 0) setColumnCount(computeColumnCount(w))
    }
    update()
    if (typeof ResizeObserver === 'undefined') return
    const observer = new ResizeObserver(entries => {
      const w = entries[0]?.contentRect.width ?? el.clientWidth
      if (w > 0) setColumnCount(computeColumnCount(w))
    })
    observer.observe(el)
    return () => observer.disconnect()
  }, [])

  // Shortest-column masonry distribution using natural aspect ratio (width/height).
  const columns = useMemo(() => {
    const cols: AssetItemDto[][] = Array.from({ length: columnCount }, () => [])
    const heights = new Array<number>(columnCount).fill(0)
    for (const item of items) {
      let shortest = 0
      for (let i = 1; i < columnCount; i += 1) {
        if (heights[i]! < heights[shortest]!) shortest = i
      }
      cols[shortest]!.push(item)
      const ratio = item.width && item.height && item.width > 0
        ? Math.min(2.4, Math.max(0.45, item.height / item.width))
        : 1
      heights[shortest] = heights[shortest]! + ratio + 0.35
    }
    return cols
  }, [items, columnCount])

  return (
    <div ref={containerRef} className="flex items-start gap-2.5">
      {columns.map((col, colIdx) => (
        <div key={colIdx} className="flex min-w-0 flex-1 flex-col gap-2.5">
          {col.map(asset => (
            <AssetCard
              key={asset.id}
              asset={asset}
              selecting={selecting}
              selected={selectedIds.has(asset.id)}
              disabled={disabled}
              onToggleSelect={onToggleSelect}
              onOpenLightbox={onOpenLightbox}
              onRerun={onRerun}
              onDirectRun={onDirectRun}
              onToggleFavorite={onToggleFavorite}
              onAddToChat={onAddToChat}
              onTrash={onTrash}
              onSaveAsMaterial={onSaveAsMaterial}
              onNotify={onNotify}
            />
          ))}
        </div>
      ))}
    </div>
  )
}
