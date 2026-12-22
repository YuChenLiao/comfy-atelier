import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import {
  clampViewport,
  DEFAULT_VIEWPORT,
  MAX_ZOOM,
  MIN_ZOOM,
  zoomAroundPoint,
} from './image-viewport.js'
import type { ViewportTransform } from './image-viewport.js'

interface UseZoomPanViewportOptions {
  resetKey: string
  minZoom?: number
  maxZoom?: number
  /** When true, left-click dragging on the container pans whenever scale > 1. */
  dragEnabled?: boolean
}

export interface PanPointerHandlers {
  beginPan: (e: React.PointerEvent<HTMLElement>) => boolean
  movePan: (e: React.PointerEvent<HTMLElement>) => boolean
  endPan: (e: React.PointerEvent<HTMLElement>) => boolean
  cancelPan: () => void
}

export function useZoomPanViewport({
  resetKey,
  minZoom = MIN_ZOOM,
  maxZoom = MAX_ZOOM,
  dragEnabled = true,
}: UseZoomPanViewportOptions) {
  const containerRef = useRef<HTMLDivElement | null>(null)
  const [viewport, setViewport] = useState<ViewportTransform>(DEFAULT_VIEWPORT)
  const [isPanning, setIsPanning] = useState(false)

  const vpRef = useRef(viewport)
  vpRef.current = viewport
  const dragRef = useRef<{
    pointerId: number
    lastX: number
    lastY: number
  } | null>(null)

  useEffect(() => {
    setViewport(DEFAULT_VIEWPORT)
    dragRef.current = null
    setIsPanning(false)
  }, [resetKey])

  const getSize = useCallback((): { w: number; h: number } => {
    const el = containerRef.current
    if (!el) return { w: 0, h: 0 }
    const rect = el.getBoundingClientRect()
    return { w: rect.width, h: rect.height }
  }, [])

  // Non-passive wheel listener so zooming never scrolls the page/modal behind it.
  useEffect(() => {
    const el = containerRef.current
    if (!el) return
    const onWheel = (e: WheelEvent): void => {
      if (e.deltaY === 0) return
      e.preventDefault()
      const rect = el.getBoundingClientRect()
      const factor = e.deltaY < 0 ? 1.18 : 1 / 1.18
      let resetPan = false
      setViewport(prev => {
        const next = zoomAroundPoint(
          prev,
          prev.scale * factor,
          e.clientX - rect.left,
          e.clientY - rect.top,
          rect.width,
          rect.height,
          minZoom,
          maxZoom,
        )
        if (next.scale <= 1.001) resetPan = true
        return next
      })
      if (resetPan && dragRef.current) {
        dragRef.current = null
        setIsPanning(false)
      }
    }
    el.addEventListener('wheel', onWheel, { passive: false })
    return () => el.removeEventListener('wheel', onWheel)
  }, [minZoom, maxZoom])

  // Re-clamp tx/ty whenever the viewport container resizes while zoomed in.
  useEffect(() => {
    const el = containerRef.current
    if (!el || typeof ResizeObserver === 'undefined') return
    const ro = new ResizeObserver(() => {
      if (vpRef.current.scale <= 1.001) return
      const rect = el.getBoundingClientRect()
      setViewport(prev => clampViewport(prev, rect.width, rect.height, minZoom, maxZoom))
    })
    ro.observe(el)
    return () => ro.disconnect()
  }, [minZoom, maxZoom])

  const zoomToCenter = useCallback(
    (factor: number) => {
      const { w, h } = getSize()
      setViewport(prev =>
        zoomAroundPoint(prev, prev.scale * factor, w / 2, h / 2, w, h, minZoom, maxZoom),
      )
    },
    [getSize, minZoom, maxZoom],
  )

  const zoomIn = useCallback(() => zoomToCenter(1.25), [zoomToCenter])
  const zoomOut = useCallback(() => zoomToCenter(1 / 1.25), [zoomToCenter])
  const resetZoom = useCallback(() => {
    dragRef.current = null
    setIsPanning(false)
    setViewport(DEFAULT_VIEWPORT)
  }, [])

  const toggleDoubleClickZoom = useCallback(
    (e: React.MouseEvent<HTMLElement>) => {
      const el = containerRef.current
      if (!el) return
      const rect = el.getBoundingClientRect()
      setViewport(prev =>
        prev.scale > 1.05
          ? DEFAULT_VIEWPORT
          : zoomAroundPoint(prev, 2, e.clientX - rect.left, e.clientY - rect.top, rect.width, rect.height, minZoom, maxZoom),
      )
    },
    [minZoom, maxZoom],
  )

  const beginPan = useCallback((e: React.PointerEvent<HTMLElement>): boolean => {
    const vp = vpRef.current
    if (vp.scale <= 1.001) return false
    e.currentTarget.setPointerCapture?.(e.pointerId)
    dragRef.current = {
      pointerId: e.pointerId,
      lastX: e.clientX,
      lastY: e.clientY,
    }
    setIsPanning(true)
    return true
  }, [])

  const movePan = useCallback(
    (e: React.PointerEvent<HTMLElement>): boolean => {
      const drag = dragRef.current
      if (!drag || drag.pointerId !== e.pointerId) return false
      const dx = e.clientX - drag.lastX
      const dy = e.clientY - drag.lastY
      drag.lastX = e.clientX
      drag.lastY = e.clientY
      const { w, h } = getSize()
      setViewport(prev =>
        clampViewport(
          { scale: prev.scale, tx: prev.tx + dx, ty: prev.ty + dy },
          w,
          h,
          minZoom,
          maxZoom,
        ),
      )
      return true
    },
    [getSize, minZoom, maxZoom],
  )

  const endPan = useCallback((e: React.PointerEvent<HTMLElement>): boolean => {
    const drag = dragRef.current
    if (!drag || drag.pointerId !== e.pointerId) return false
    dragRef.current = null
    setIsPanning(false)
    return true
  }, [])

  const cancelPan = useCallback(() => {
    dragRef.current = null
    setIsPanning(false)
  }, [])

  const panHandlers = useMemo<PanPointerHandlers>(
    () => ({ beginPan, movePan, endPan, cancelPan }),
    [beginPan, movePan, endPan, cancelPan],
  )

  const containerPointerHandlers = dragEnabled
    ? {
        onPointerDown: (e: React.PointerEvent<HTMLDivElement>) => {
          if (e.button !== 0 && e.button !== 1) return
          if (beginPan(e)) e.preventDefault()
        },
        onPointerMove: (e: React.PointerEvent<HTMLDivElement>) => {
          movePan(e)
        },
        onPointerUp: (e: React.PointerEvent<HTMLDivElement>) => {
          endPan(e)
        },
        onPointerCancel: (e: React.PointerEvent<HTMLDivElement>) => {
          endPan(e)
        },
      }
    : {}

  const transformStyle: React.CSSProperties = {
    transform: `translate(${viewport.tx}px, ${viewport.ty}px) scale(${viewport.scale})`,
    transformOrigin: '50% 50%',
  }

  return {
    containerRef,
    viewport,
    isPanning,
    zoomPercent: Math.round(viewport.scale * 100),
    transformStyle,
    zoomIn,
    zoomOut,
    resetZoom,
    toggleDoubleClickZoom,
    setViewport,
    panHandlers,
    containerPointerHandlers,
  }
}
