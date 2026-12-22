import { useEffect, useRef, useState } from 'react'
import { ArrowLeftRight, GripVertical, Minus, Plus, RotateCcw } from 'lucide-react'
import { clampSplitRatio, MAX_ZOOM, MIN_ZOOM } from './image-viewport.js'
import { useZoomPanViewport } from './useZoomPanViewport.js'

export interface FloatingZoomBarProps {
  zoomPercent: number
  canZoomOut: boolean
  canZoomIn: boolean
  onZoomOut: () => void
  onZoomIn: () => void
  onReset: () => void
  zoomOutLabel?: string
  zoomInLabel?: string
  resetLabel?: string
  resetViewLabel?: string
  extra?: React.ReactNode
}

export function FloatingZoomBar({
  zoomPercent,
  canZoomOut,
  canZoomIn,
  onZoomOut,
  onZoomIn,
  onReset,
  zoomOutLabel = '缩小',
  zoomInLabel = '放大',
  resetLabel = '重置缩放',
  resetViewLabel = '复位视图',
  extra,
}: FloatingZoomBarProps) {
  return (
    <div
      className="pointer-events-auto flex items-center gap-1 rounded-full border border-white/15 bg-black/65 px-2 py-1 text-[11px] text-white shadow-lg backdrop-blur"
      onPointerDown={e => e.stopPropagation()}
      onDoubleClick={e => e.stopPropagation()}
    >
      <button
        type="button"
        aria-label={zoomOutLabel}
        disabled={!canZoomOut}
        onClick={onZoomOut}
        className="rounded-full p-1 transition hover:bg-white/15 disabled:opacity-35"
      >
        <Minus className="h-3.5 w-3.5" />
      </button>
      <button
        type="button"
        aria-label={resetLabel}
        onClick={onReset}
        className="min-w-[44px] rounded-full px-1.5 py-0.5 text-center font-mono text-[11px] transition hover:bg-white/15"
        title="点击复位 100%"
      >
        {zoomPercent}%
      </button>
      <button
        type="button"
        aria-label={zoomInLabel}
        disabled={!canZoomIn}
        onClick={onZoomIn}
        className="rounded-full p-1 transition hover:bg-white/15 disabled:opacity-35"
      >
        <Plus className="h-3.5 w-3.5" />
      </button>
      {zoomPercent > 100 && (
        <button
          type="button"
          aria-label={resetViewLabel}
          onClick={onReset}
          className="rounded-full p-1 transition hover:bg-white/15"
          title="复位视图"
        >
          <RotateCcw className="h-3 w-3" />
        </button>
      )}
      {extra}
    </div>
  )
}

interface ZoomableImageViewerProps {
  src: string
  alt: string
  resetKey: string
  className?: string
}

export function ZoomableImageViewer({
  src,
  alt,
  resetKey,
  className = 'h-[44vh] w-full md:h-[72vh]',
}: ZoomableImageViewerProps) {
  const [loadFailed, setLoadFailed] = useState(false)
  const {
    containerRef,
    viewport,
    isPanning,
    zoomPercent,
    transformStyle,
    zoomIn,
    zoomOut,
    resetZoom,
    toggleDoubleClickZoom,
    containerPointerHandlers,
  } = useZoomPanViewport({ resetKey, dragEnabled: true })

  useEffect(() => {
    setLoadFailed(false)
  }, [src, resetKey])

  return (
    <div
      ref={containerRef}
      {...containerPointerHandlers}
      onDoubleClick={toggleDoubleClickZoom}
      className={`relative flex select-none items-center justify-center overflow-hidden touch-none ${className}`}
      style={{
        cursor: viewport.scale > 1.001 ? (isPanning ? 'grabbing' : 'grab') : 'zoom-in',
      }}
    >
      <div
        className="flex h-full w-full items-center justify-center"
        style={transformStyle}
      >
        {loadFailed ? (
          <div role="alert" className="rounded-lg border border-rose-500/40 bg-rose-500/15 px-3 py-2 text-xs text-rose-700 dark:text-rose-200">
            图片加载失败，可能文件不存在或未授权
          </div>
        ) : (
          <img
            key={src}
            src={src}
            alt={alt}
            draggable={false}
            onError={() => setLoadFailed(true)}
            className="max-h-full max-w-full rounded-lg object-contain"
          />
        )}
      </div>

      <div className="pointer-events-none absolute bottom-3 left-1/2 z-10 -translate-x-1/2">
        <FloatingZoomBar
          zoomPercent={zoomPercent}
          canZoomOut={viewport.scale > MIN_ZOOM + 0.01}
          canZoomIn={viewport.scale < MAX_ZOOM - 0.01}
          onZoomOut={zoomOut}
          onZoomIn={zoomIn}
          onReset={resetZoom}
        />
      </div>
    </div>
  )
}

interface ImageCompareViewerProps {
  beforeUrl: string
  afterUrl: string
  beforeLabel?: string
  afterLabel?: string
  resetKey: string
  maxHeightClass?: string
}

export function ImageCompareViewer({
  beforeUrl,
  afterUrl,
  beforeLabel = 'A · 对比图',
  afterLabel = 'B · 当前图',
  resetKey,
  maxHeightClass = 'h-[44vh] w-full md:h-[66vh]',
}: ImageCompareViewerProps) {
  const [split, setSplit] = useState(0.5)
  const [swapped, setSwapped] = useState(false)
  const [failedUrls, setFailedUrls] = useState<Set<string>>(() => new Set())
  const splitDragRef = useRef<number | null>(null)

  const {
    containerRef,
    viewport,
    isPanning,
    zoomPercent,
    transformStyle,
    zoomIn,
    zoomOut,
    resetZoom,
    toggleDoubleClickZoom,
    containerPointerHandlers,
  } = useZoomPanViewport({ resetKey, dragEnabled: true })

  useEffect(() => {
    setSplit(0.5)
    setSwapped(false)
    setFailedUrls(new Set())
    splitDragRef.current = null
  }, [resetKey, beforeUrl, afterUrl])

  const markFailed = (url: string): void => {
    setFailedUrls(prev => {
      if (prev.has(url)) return prev
      const next = new Set(prev)
      next.add(url)
      return next
    })
  }

  const leftUrl = swapped ? afterUrl : beforeUrl
  const rightUrl = swapped ? beforeUrl : afterUrl
  const leftLabel = swapped ? afterLabel : beforeLabel
  const rightLabel = swapped ? beforeLabel : afterLabel
  const leftError = failedUrls.has(leftUrl)
  const rightError = failedUrls.has(rightUrl)

  const updateSplitFromClientX = (clientX: number): void => {
    const el = containerRef.current
    if (!el) return
    const rect = el.getBoundingClientRect()
    if (rect.width <= 0) return
    setSplit(clampSplitRatio((clientX - rect.left) / rect.width))
  }

  const handleSliderPointerDown = (e: React.PointerEvent<HTMLDivElement>): void => {
    if (e.button !== 0) return
    e.stopPropagation()
    e.preventDefault()
    e.currentTarget.setPointerCapture?.(e.pointerId)
    splitDragRef.current = e.pointerId
    updateSplitFromClientX(e.clientX)
  }

  const handleSliderPointerMove = (e: React.PointerEvent<HTMLDivElement>): void => {
    if (splitDragRef.current !== e.pointerId) return
    e.stopPropagation()
    updateSplitFromClientX(e.clientX)
  }

  const handleSliderPointerEnd = (e: React.PointerEvent<HTMLDivElement>): void => {
    if (splitDragRef.current !== e.pointerId) return
    e.stopPropagation()
    splitDragRef.current = null
  }

  const handleSliderKeyDown = (e: React.KeyboardEvent<HTMLDivElement>): void => {
    const step = e.shiftKey ? 0.1 : 0.02
    if (e.key === 'ArrowLeft') {
      e.preventDefault()
      e.stopPropagation()
      setSplit(prev => clampSplitRatio(prev - step))
    } else if (e.key === 'ArrowRight') {
      e.preventDefault()
      e.stopPropagation()
      setSplit(prev => clampSplitRatio(prev + step))
    } else if (e.key === 'Home') {
      e.preventDefault()
      e.stopPropagation()
      setSplit(0.02)
    } else if (e.key === 'End') {
      e.preventDefault()
      e.stopPropagation()
      setSplit(0.98)
    }
  }

  const splitPct = Math.round(split * 100)

  return (
    <div
      ref={containerRef}
      {...containerPointerHandlers}
      onDoubleClick={toggleDoubleClickZoom}
      className={`relative select-none overflow-hidden rounded-lg touch-none ${maxHeightClass}`}
      style={{
        cursor: viewport.scale > 1.001 ? (isPanning ? 'grabbing' : 'grab') : 'default',
      }}
    >
      {/* Layer B (Right / After) — symmetrically clipped so different aspect ratios or alpha never bleed */}
      <div
        className="absolute inset-0 flex items-center justify-center overflow-hidden"
        style={{ clipPath: `inset(0 0 0 ${split * 100}%)` }}
      >
        <div className="flex h-full w-full items-center justify-center" style={transformStyle}>
          {rightError ? (
            <div role="alert" className="rounded-lg border border-rose-500/40 bg-rose-500/15 px-3 py-2 text-xs text-rose-700 dark:text-rose-200">
              右侧图片加载失败，可能文件不存在或未授权
            </div>
          ) : (
            <img
              key={rightUrl}
              src={rightUrl}
              alt={rightLabel}
              draggable={false}
              onError={() => markFailed(rightUrl)}
              className="h-full w-full object-contain"
            />
          )}
        </div>
      </div>

      {/* Layer A (Left / Before) — clipped in outer viewport space so divider stays zoom-invariant */}
      <div
        className="pointer-events-none absolute inset-0 flex items-center justify-center overflow-hidden"
        style={{ clipPath: `inset(0 ${(1 - split) * 100}% 0 0)` }}
      >
        <div className="flex h-full w-full items-center justify-center" style={transformStyle}>
          {leftError ? (
            <div role="alert" className="rounded-lg border border-rose-500/40 bg-rose-500/15 px-3 py-2 text-xs text-rose-700 dark:text-rose-200">
              对比图加载失败，可能文件不存在或未授权
            </div>
          ) : (
            <img
              key={leftUrl}
              src={leftUrl}
              alt={leftLabel}
              draggable={false}
              onError={() => markFailed(leftUrl)}
              className="h-full w-full object-contain"
            />
          )}
        </div>
      </div>

      {/* Corner A / B Labels */}
      <div className="pointer-events-none absolute left-3 top-3 z-10 max-w-[44%] truncate rounded-full bg-black/65 px-2.5 py-1 text-[11px] font-medium text-white backdrop-blur">
        {leftLabel}
      </div>
      <div className="pointer-events-none absolute right-3 top-3 z-10 max-w-[44%] truncate rounded-full bg-black/65 px-2.5 py-1 text-[11px] font-medium text-white backdrop-blur">
        {rightLabel}
      </div>

      {/* Vertical Split Handle */}
      <div
        role="slider"
        tabIndex={0}
        aria-label="A/B 对比分割线"
        aria-valuemin={2}
        aria-valuemax={98}
        aria-valuenow={splitPct}
        aria-valuetext={`${splitPct}%`}
        onPointerDown={handleSliderPointerDown}
        onPointerMove={handleSliderPointerMove}
        onPointerUp={handleSliderPointerEnd}
        onPointerCancel={handleSliderPointerEnd}
        onKeyDown={handleSliderKeyDown}
        onDoubleClick={e => {
          e.stopPropagation()
          setSplit(0.5)
        }}
        className="group absolute inset-y-0 z-20 flex w-7 -translate-x-1/2 cursor-ew-resize items-center justify-center focus:outline-none"
        style={{ left: `${split * 100}%` }}
      >
        <div className="h-full w-0.5 bg-white/90 shadow-[0_0_8px_rgba(0,0,0,0.85)]" />
        <div className="absolute flex h-8 w-8 items-center justify-center rounded-full border border-white/80 bg-black/75 text-white shadow-lg transition group-hover:scale-105 group-focus-visible:ring-2 group-focus-visible:ring-[var(--at-accent)]">
          <GripVertical className="h-4 w-4" />
        </div>
      </div>

      {/* Bottom Floating Zoom & Swap Bar */}
      <div className="pointer-events-none absolute bottom-3 left-1/2 z-20 -translate-x-1/2">
        <FloatingZoomBar
          zoomPercent={zoomPercent}
          canZoomOut={viewport.scale > MIN_ZOOM + 0.01}
          canZoomIn={viewport.scale < MAX_ZOOM - 0.01}
          onZoomOut={zoomOut}
          onZoomIn={zoomIn}
          onReset={resetZoom}
          extra={(
            <>
              <span className="mx-0.5 h-3.5 w-px bg-white/20" />
              <button
                type="button"
                aria-label="互换左右对比图"
                aria-pressed={swapped}
                onClick={() => setSwapped(prev => !prev)}
                className="inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-[11px] transition hover:bg-white/15"
                title="互换 A / B 位置"
              >
                <ArrowLeftRight className="h-3 w-3" />
                互换
              </button>
            </>
          )}
        />
      </div>
    </div>
  )
}
