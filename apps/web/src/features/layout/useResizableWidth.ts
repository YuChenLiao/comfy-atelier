import { useCallback, useEffect, useRef, useState } from 'react'
import type { KeyboardEvent as ReactKeyboardEvent, PointerEvent as ReactPointerEvent } from 'react'

export interface UseResizableWidthOptions {
  storageKey: string
  defaultWidth: number
  minWidth: number
  maxWidth: number
  /** Minimum viewport width to keep free for the remaining panes. */
  minRemainingWidth?: number
  /** Which border of the panel holds the resize handle. */
  edge: 'left' | 'right'
  disabled?: boolean
}

export interface UseResizableWidthResult {
  width: number
  isResizing: boolean
  resetWidth: () => void
  handleProps: {
    role: 'separator'
    'aria-orientation': 'vertical'
    'aria-valuenow': number
    'aria-valuemin': number
    'aria-valuemax': number
    tabIndex: number
    onPointerDown: (event: ReactPointerEvent<HTMLDivElement>) => void
    onDoubleClick: () => void
    onKeyDown: (event: ReactKeyboardEvent<HTMLDivElement>) => void
  }
}

function getEffectiveMax(minWidth: number, maxWidth: number, minRemainingWidth: number): number {
  if (typeof window === 'undefined' || !window.innerWidth) return maxWidth
  return Math.max(minWidth, Math.min(maxWidth, window.innerWidth - minRemainingWidth))
}

function clampWidth(value: number, minWidth: number, maxWidth: number, minRemainingWidth: number): number {
  const effectiveMax = getEffectiveMax(minWidth, maxWidth, minRemainingWidth)
  return Math.round(Math.min(effectiveMax, Math.max(minWidth, value)))
}

function readStoredWidth(
  storageKey: string,
  defaultWidth: number,
  minWidth: number,
  maxWidth: number,
  minRemainingWidth: number,
): number {
  try {
    const raw = localStorage.getItem(storageKey)
    if (raw) {
      const parsed = Number(raw)
      if (Number.isFinite(parsed) && parsed > 0) {
        return clampWidth(parsed, minWidth, maxWidth, minRemainingWidth)
      }
    }
  } catch {
    // ignore storage errors
  }
  return clampWidth(defaultWidth, minWidth, maxWidth, minRemainingWidth)
}

function writeStoredWidth(storageKey: string, width: number): void {
  try {
    localStorage.setItem(storageKey, String(Math.round(width)))
  } catch {
    // ignore storage errors
  }
}

export function useResizableWidth({
  storageKey,
  defaultWidth,
  minWidth,
  maxWidth,
  minRemainingWidth = 480,
  edge,
  disabled = false,
}: UseResizableWidthOptions): UseResizableWidthResult {
  const [width, setWidth] = useState<number>(() =>
    readStoredWidth(storageKey, defaultWidth, minWidth, maxWidth, minRemainingWidth),
  )
  const [isResizing, setIsResizing] = useState(false)

  const widthRef = useRef(width)
  widthRef.current = width

  // Keep width inside bounds when the browser window shrinks.
  useEffect(() => {
    const onWindowResize = (): void => {
      setWidth(prev => clampWidth(prev, minWidth, maxWidth, minRemainingWidth))
    }
    window.addEventListener('resize', onWindowResize)
    return () => window.removeEventListener('resize', onWindowResize)
  }, [minWidth, maxWidth, minRemainingWidth])

  // Clean up body cursor/selection if unmounted mid-drag.
  useEffect(() => {
    if (!isResizing) return
    const prevCursor = document.body.style.cursor
    const prevUserSelect = document.body.style.userSelect
    document.body.style.cursor = 'col-resize'
    document.body.style.userSelect = 'none'
    return () => {
      document.body.style.cursor = prevCursor
      document.body.style.userSelect = prevUserSelect
    }
  }, [isResizing])

  const resetWidth = useCallback(() => {
    const next = clampWidth(defaultWidth, minWidth, maxWidth, minRemainingWidth)
    setWidth(next)
    writeStoredWidth(storageKey, next)
  }, [defaultWidth, minWidth, maxWidth, minRemainingWidth, storageKey])

  const onPointerDown = useCallback(
    (event: ReactPointerEvent<HTMLDivElement>) => {
      if (disabled || event.button !== 0) return
      event.preventDefault()

      const startX = event.clientX
      const startWidth = widthRef.current
      setIsResizing(true)

      const onPointerMove = (moveEv: PointerEvent): void => {
        const delta = edge === 'right' ? moveEv.clientX - startX : startX - moveEv.clientX
        const next = clampWidth(startWidth + delta, minWidth, maxWidth, minRemainingWidth)
        widthRef.current = next
        setWidth(next)
      }

      const finish = (): void => {
        window.removeEventListener('pointermove', onPointerMove)
        window.removeEventListener('pointerup', finish)
        window.removeEventListener('pointercancel', finish)
        setIsResizing(false)
        writeStoredWidth(storageKey, widthRef.current)
      }

      window.addEventListener('pointermove', onPointerMove)
      window.addEventListener('pointerup', finish)
      window.addEventListener('pointercancel', finish)
    },
    [disabled, edge, minWidth, maxWidth, minRemainingWidth, storageKey],
  )

  const onKeyDown = useCallback(
    (event: ReactKeyboardEvent<HTMLDivElement>) => {
      if (disabled) return
      const step = event.shiftKey ? 48 : 16
      let delta = 0
      if (event.key === 'ArrowLeft') delta = edge === 'right' ? -step : step
      else if (event.key === 'ArrowRight') delta = edge === 'right' ? step : -step
      else if (event.key === 'Home') {
        event.preventDefault()
        resetWidth()
        return
      } else {
        return
      }
      event.preventDefault()
      const next = clampWidth(widthRef.current + delta, minWidth, maxWidth, minRemainingWidth)
      widthRef.current = next
      setWidth(next)
      writeStoredWidth(storageKey, next)
    },
    [disabled, edge, minWidth, maxWidth, minRemainingWidth, resetWidth, storageKey],
  )

  return {
    width,
    isResizing,
    resetWidth,
    handleProps: {
      role: 'separator',
      'aria-orientation': 'vertical',
      'aria-valuenow': width,
      'aria-valuemin': minWidth,
      'aria-valuemax': getEffectiveMax(minWidth, maxWidth, minRemainingWidth),
      tabIndex: disabled ? -1 : 0,
      onPointerDown,
      onDoubleClick: resetWidth,
      onKeyDown,
    },
  }
}
