import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { Hand } from 'lucide-react'
import { api } from '../../api/client.js'
import { MAX_ZOOM, MIN_ZOOM } from './image-viewport.js'
import { FloatingZoomBar } from './ImageCompareViewer.js'
import {
  computeMaskCoverage,
  drawWorkingOverlay,
  exportRegionEditBlobs,
  normalizeDragRect,
} from './mask-canvas-utils.js'
import type { MaskCommand, MaskPoint, RegionBoxItem, RegionEditDraft } from './mask-canvas-utils.js'
import { MaskEditorSidebar } from './MaskEditorSidebar.js'
import type { EditorTool } from './MaskEditorSidebar.js'
import { useZoomPanViewport } from './useZoomPanViewport.js'

interface HistoryState {
  commands: MaskCommand[]
  boxes: RegionBoxItem[]
}

interface MaskEditorCanvasProps {
  imageUrl: string
  baseAssetId?: string
  basePromptId?: string
  baseArtifactIndex?: number
  baseUploadId?: string
  onSubmittingChange?: (submitting: boolean) => void
  onCancel: () => void
  onConfirm: (draft: RegionEditDraft, instruction?: string) => void
}

const MAX_HISTORY = 100

function isEditableTarget(target: EventTarget | null): boolean {
  const el = target as HTMLElement | null
  if (!el) return false
  return ['INPUT', 'TEXTAREA', 'SELECT'].includes(el.tagName) || el.isContentEditable || Boolean(el.closest?.('[contenteditable="true"]'))
}

function isInteractiveControl(target: EventTarget | null): boolean {
  const el = target as HTMLElement | null
  if (!el) return false
  return ['BUTTON', 'A', 'SUMMARY'].includes(el.tagName) || Boolean(el.closest?.('button, a, [role="button"]'))
}

export function MaskEditorCanvas({
  imageUrl,
  baseAssetId,
  basePromptId,
  baseArtifactIndex,
  baseUploadId,
  onSubmittingChange,
  onCancel,
  onConfirm,
}: MaskEditorCanvasProps) {
  const [tool, setTool] = useState<EditorTool>('brush')
  const [brushPx, setBrushPx] = useState(44)
  const [maskVisible, setMaskVisible] = useState(true)
  const [spacePressed, setSpacePressed] = useState(false)
  const [hoverPos, setHoverPos] = useState<{ x: number; y: number } | null>(null)
  const [histState, setHistState] = useState<{ entries: HistoryState[]; idx: number }>({
    entries: [{ commands: [], boxes: [] }],
    idx: 0,
  })
  const [notesByBoxId, setNotesByBoxId] = useState<Record<string, string>>({})
  const [activeStroke, setActiveStroke] = useState<MaskCommand | null>(null)
  const [dragBox, setDragBox] = useState<{ start: MaskPoint; end: MaskPoint } | null>(null)
  const [naturalSize, setNaturalSize] = useState<{ w: number; h: number }>({ w: 0, h: 0 })
  const [instruction, setInstruction] = useState('')
  const [submitting, setSubmitting] = useState(false)
  const [error, setError] = useState('')

  const imgRef = useRef<HTMLImageElement | null>(null)
  const canvasRef = useRef<HTMLCanvasElement | null>(null)
  const pointerIdRef = useRef<number | null>(null)
  const mountedRef = useRef(true)

  const {
    containerRef,
    viewport,
    isPanning,
    zoomPercent,
    transformStyle,
    zoomIn,
    zoomOut,
    resetZoom,
    panHandlers,
  } = useZoomPanViewport({ resetKey: imageUrl, dragEnabled: false })

  useEffect(() => {
    mountedRef.current = true
    return () => {
      mountedRef.current = false
    }
  }, [])

  useEffect(() => {
    onSubmittingChange?.(submitting)
    return () => onSubmittingChange?.(false)
  }, [submitting, onSubmittingChange])

  useEffect(() => {
    const el = imgRef.current
    if (el && el.complete && el.naturalWidth > 0 && el.naturalHeight > 0) {
      setNaturalSize({ w: el.naturalWidth, h: el.naturalHeight })
    }
  }, [imageUrl])

  const current = histState.entries[histState.idx] ?? { commands: [], boxes: [] }
  const allCommands = useMemo(
    () => (activeStroke ? [...current.commands, activeStroke] : current.commands),
    [current.commands, activeStroke],
  )
  const coverageInfo = useMemo(
    () => computeMaskCoverage(current.commands, naturalSize.w, naturalSize.h),
    [current.commands, naturalSize.w, naturalSize.h],
  )
  const hasEffectiveMask = coverageInfo.coverage > 0
  const canUndo = histState.idx > 0
  const canRedo = histState.idx < histState.entries.length - 1
  const canInvert = naturalSize.w > 0
  const canSubmit = (hasEffectiveMask || current.boxes.length > 0) && naturalSize.w > 0 && !submitting

  const pushState = useCallback((next: HistoryState) => {
    setHistState(prev => {
      const sliced = prev.entries.slice(0, prev.idx + 1)
      const appended = [...sliced, next]
      const entries = appended.length > MAX_HISTORY ? appended.slice(appended.length - MAX_HISTORY) : appended
      return { entries, idx: entries.length - 1 }
    })
  }, [])

  const undo = useCallback(() => {
    setHistState(prev => ({ ...prev, idx: Math.max(0, prev.idx - 1) }))
  }, [])

  const redo = useCallback(() => {
    setHistState(prev => ({ ...prev, idx: Math.min(prev.entries.length - 1, prev.idx + 1) }))
  }, [])

  const handleInvert = useCallback(() => {
    if (naturalSize.w <= 0) return
    setMaskVisible(true)
    setHistState(prev => {
      const cur = prev.entries[prev.idx] ?? { commands: [], boxes: [] }
      const sliced = prev.entries.slice(0, prev.idx + 1)
      const appended = [...sliced, { commands: [...cur.commands, { kind: 'invert' as const }], boxes: cur.boxes }]
      const entries = appended.length > MAX_HISTORY ? appended.slice(appended.length - MAX_HISTORY) : appended
      return { entries, idx: entries.length - 1 }
    })
  }, [naturalSize.w])

  // Keyboard shortcuts & Space-to-pan (skipped in editable targets & IME composition)
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent): void => {
      if (e.isComposing || e.keyCode === 229 || isEditableTarget(e.target)) return
      const key = e.key.toLowerCase()
      if (e.code === 'Space' && !e.ctrlKey && !e.metaKey && !e.altKey) {
        if (isInteractiveControl(e.target) || pointerIdRef.current !== null) return
        e.preventDefault()
        if (!e.repeat) setSpacePressed(true)
        return
      }
      if ((e.ctrlKey || e.metaKey) && key === 'z') {
        e.preventDefault()
        if (e.shiftKey) redo()
        else undo()
      } else if ((e.ctrlKey || e.metaKey) && key === 'y') {
        e.preventDefault()
        redo()
      } else if ((e.ctrlKey || e.metaKey) && e.key === '0') {
        e.preventDefault()
        if (!e.repeat) resetZoom()
      } else if (!e.ctrlKey && !e.metaKey && !e.altKey) {
        if (e.key === '[') setBrushPx(v => Math.max(12, v - 8))
        else if (e.key === ']') setBrushPx(v => Math.min(120, v + 8))
        else if (e.key === '+' || e.key === '=') zoomIn()
        else if (e.key === '-') zoomOut()
        else if (!e.repeat) {
          if (key === 'b' && pointerIdRef.current === null) setTool('brush')
          else if (key === 'e' && pointerIdRef.current === null) setTool('eraser')
          else if (key === 'r' && pointerIdRef.current === null) setTool('box')
          else if (key === 'i') { e.preventDefault(); handleInvert() }
          else if (key === 'h') setMaskVisible(v => !v)
          else if (e.key === '0') resetZoom()
        }
      }
    }
    const onKeyUp = (e: KeyboardEvent): void => {
      if (e.code === 'Space') setSpacePressed(false)
    }
    const onBlur = (): void => {
      setSpacePressed(false)
      panHandlers.cancelPan()
    }
    window.addEventListener('keydown', onKeyDown)
    window.addEventListener('keyup', onKeyUp)
    window.addEventListener('blur', onBlur)
    return () => {
      window.removeEventListener('keydown', onKeyDown)
      window.removeEventListener('keyup', onKeyUp)
      window.removeEventListener('blur', onBlur)
    }
  }, [undo, redo, handleInvert, resetZoom, zoomIn, zoomOut, panHandlers])

  // Redraw working overlay canvas (capped at <=1024px)
  useEffect(() => {
    const canvas = canvasRef.current
    if (!canvas || naturalSize.w <= 0 || naturalSize.h <= 0) return
    drawWorkingOverlay({
      canvas,
      naturalWidth: naturalSize.w,
      naturalHeight: naturalSize.h,
      commands: allCommands,
      boxes: current.boxes,
      dragRect: dragBox ? normalizeDragRect(dragBox.start, dragBox.end) : null,
    })
  }, [allCommands, current.boxes, dragBox, naturalSize])

  const pointFromEvent = (e: React.PointerEvent<HTMLCanvasElement>): MaskPoint => {
    const rect = e.currentTarget.getBoundingClientRect()
    const x = rect.width > 0 ? Math.max(0, Math.min(1, (e.clientX - rect.left) / rect.width)) : 0
    const y = rect.height > 0 ? Math.max(0, Math.min(1, (e.clientY - rect.top) / rect.height)) : 0
    return { x, y }
  }

  const updateHoverPos = (e: React.PointerEvent<HTMLCanvasElement>): void => {
    const stage = containerRef.current
    if (!stage || naturalSize.w <= 0 || tool === 'box' || spacePressed || isPanning) {
      setHoverPos(null)
      return
    }
    const stageRect = stage.getBoundingClientRect()
    setHoverPos({ x: e.clientX - stageRect.left, y: e.clientY - stageRect.top })
  }

  // Pan events are owned exclusively by containerRef; canvas only handles drawing when not panning.
  const handlePointerDown = (e: React.PointerEvent<HTMLCanvasElement>): void => {
    if (spacePressed || e.button === 1 || isPanning) return
    if (e.button !== 0 || naturalSize.w <= 0) return
    e.stopPropagation()
    e.currentTarget.setPointerCapture?.(e.pointerId)
    pointerIdRef.current = e.pointerId
    if (!maskVisible) setMaskVisible(true)
    const pt = pointFromEvent(e)
    setError('')

    if (tool === 'box') {
      setDragBox({ start: pt, end: pt })
      return
    }
    const radiusRatio = brushPx / 2 / Math.max(naturalSize.w, naturalSize.h)
    setActiveStroke({ kind: 'stroke', mode: tool, radiusRatio, points: [pt] })
  }

  const handlePointerMove = (e: React.PointerEvent<HTMLCanvasElement>): void => {
    if (isPanning) return
    updateHoverPos(e)
    if (pointerIdRef.current !== e.pointerId) return
    e.stopPropagation()
    const pt = pointFromEvent(e)
    if (dragBox) {
      setDragBox(prev => (prev ? { ...prev, end: pt } : null))
      return
    }
    setActiveStroke(prev =>
      prev && prev.kind === 'stroke' ? { ...prev, points: [...prev.points, pt] } : prev,
    )
  }

  const finishPointer = (e: React.PointerEvent<HTMLCanvasElement>): void => {
    if (pointerIdRef.current !== e.pointerId) return
    e.stopPropagation()
    pointerIdRef.current = null
    if (dragBox) {
      const rect = normalizeDragRect(dragBox.start, dragBox.end)
      setDragBox(null)
      if (rect && current.boxes.length < 16) {
        pushState({
          commands: current.commands,
          boxes: [...current.boxes, { id: `box-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`, ...rect, note: '' }],
        })
      }
      return
    }
    if (activeStroke) {
      const committed = activeStroke
      setActiveStroke(null)
      pushState({ commands: [...current.commands, committed], boxes: current.boxes })
    }
  }

  const cancelPointer = (e: React.PointerEvent<HTMLCanvasElement>): void => {
    if (pointerIdRef.current !== e.pointerId) return
    e.stopPropagation()
    pointerIdRef.current = null
    setDragBox(null)
    setActiveStroke(null)
  }

  const handleBoxesToMask = (): void => {
    if (current.boxes.length === 0) return
    setMaskVisible(true)
    const fillCmd: MaskCommand = {
      kind: 'fill_boxes',
      boxes: current.boxes.map(b => ({ x: b.x, y: b.y, w: b.w, h: b.h })),
    }
    pushState({ commands: [...current.commands, fillCmd], boxes: current.boxes })
  }

  const handleClear = (): void => {
    if (current.commands.length === 0 && current.boxes.length === 0) return
    setNotesByBoxId({})
    pushState({ commands: [], boxes: [] })
  }

  const handleConfirm = async (): Promise<void> => {
    const imgEl = imgRef.current
    if (!imgEl || !canSubmit) return
    setSubmitting(true)
    setError('')
    try {
      const boxesWithNotes = current.boxes.map(b => ({ ...b, note: notesByBoxId[b.id] ?? '' }))
      const exported = await exportRegionEditBlobs({
        imgEl,
        naturalWidth: naturalSize.w,
        naturalHeight: naturalSize.h,
        commands: current.commands,
        boxes: boxesWithNotes,
      })
      const annFile = new File([exported.annotatedBlob], `annotated-${Date.now()}.png`, { type: 'image/png' })
      const uploads = [api.uploadMedia(annFile)]
      if (exported.maskBlob) {
        const maskFile = new File([exported.maskBlob], `mask-${Date.now()}.png`, { type: 'image/png' })
        uploads.push(api.uploadMedia(maskFile))
      }
      const [annRes, maskRes] = await Promise.all(uploads)
      if (!mountedRef.current) return
      const draft: RegionEditDraft = {
        id: `re-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
        ...(baseAssetId ? { baseAssetId } : {}),
        ...(basePromptId ? { basePromptId } : {}),
        ...(baseArtifactIndex !== undefined ? { baseArtifactIndex } : {}),
        ...(baseUploadId ? { baseUploadId } : {}),
        ...(maskRes ? { maskUploadId: maskRes.id } : {}),
        annotatedUploadId: annRes!.id,
        annotatedPreviewUrl: api.mediaUrl(annRes!.path),
        mode: exported.mode,
        maskCoverage: exported.coverage,
        bboxes: exported.bboxes,
        width: naturalSize.w,
        height: naturalSize.h,
      }
      onConfirm(draft, instruction.trim() || undefined)
    } catch (err) {
      if (mountedRef.current) {
        setError(err instanceof Error ? err.message : '导出或上传蒙版失败')
      }
    } finally {
      if (mountedRef.current) setSubmitting(false)
    }
  }

  // Derive live brush ring diameter so wheel-zoom or [/] updates it even when cursor is still.
  let brushDiameter = brushPx
  if (hoverPos && canvasRef.current && naturalSize.w > 0) {
    const canvasRect = canvasRef.current.getBoundingClientRect()
    const maxNat = Math.max(naturalSize.w, naturalSize.h)
    const maxDisp = Math.max(canvasRect.width, canvasRect.height)
    if (maxNat > 0 && maxDisp > 0) {
      brushDiameter = Math.max(6, (brushPx / maxNat) * maxDisp)
    }
  }

  const canvasCursor = isPanning
    ? 'grabbing'
    : spacePressed
      ? 'grab'
      : tool === 'box'
        ? 'crosshair'
        : 'none'

  return (
    <div className="flex max-h-[90vh] w-full max-w-6xl flex-col overflow-hidden rounded-2xl border border-[var(--at-border-strong)] bg-[var(--at-surface)] text-[var(--at-ink)] shadow-2xl md:flex-row">
      {/* 左侧画布区：支持缩放/平移，tight wrapper 确保 canvas 与 img 1:1 重合 */}
      <div
        ref={containerRef}
        onPointerDown={e => {
          if (spacePressed || e.button === 1) {
            e.preventDefault()
            panHandlers.beginPan(e)
          }
        }}
        onPointerMove={e => { panHandlers.movePan(e) }}
        onPointerUp={e => { panHandlers.endPan(e) }}
        onPointerCancel={e => { panHandlers.endPan(e) }}
        className="relative flex flex-1 items-center justify-center overflow-hidden bg-neutral-100 p-4 select-none touch-none dark:bg-[#090a0d]"
      >
        <div
          className="relative inline-block max-h-[42vh] max-w-full leading-none md:max-h-[78vh]"
          style={transformStyle}
        >
          <img
            ref={imgRef}
            src={imageUrl}
            alt="局部重绘底图"
            draggable={false}
            onLoad={e => {
              const el = e.currentTarget
              setNaturalSize({ w: el.naturalWidth, h: el.naturalHeight })
            }}
            onError={() => setError('底图加载失败，请返回重试')}
            className="block max-h-[42vh] max-w-full rounded-lg md:max-h-[78vh]"
          />
          <canvas
            ref={canvasRef}
            aria-label="局部重绘蒙版画布"
            onPointerDown={handlePointerDown}
            onPointerMove={handlePointerMove}
            onPointerUp={finishPointer}
            onPointerCancel={cancelPointer}
            onPointerLeave={() => setHoverPos(null)}
            className="absolute inset-0 h-full w-full touch-none rounded-lg transition-opacity duration-150"
            style={{ cursor: canvasCursor, opacity: maskVisible ? 1 : 0 }}
          />
        </div>

        {/* 笔刷实时大小预览环 */}
        {hoverPos && tool !== 'box' && !spacePressed && !isPanning && (
          <div
            aria-hidden="true"
            className={`pointer-events-none absolute z-20 -translate-x-1/2 -translate-y-1/2 rounded-full border-2 shadow-xs ${
              tool === 'eraser' ? 'border-sky-300 bg-sky-400/10' : 'border-rose-400 bg-rose-500/15'
            }`}
            style={{ left: hoverPos.x, top: hoverPos.y, width: brushDiameter, height: brushDiameter }}
          />
        )}

        {/* 左上角缩放与平移控制条 */}
        <div className="pointer-events-none absolute left-3 top-3 z-20">
          <FloatingZoomBar
            zoomPercent={zoomPercent}
            canZoomOut={viewport.scale > MIN_ZOOM + 0.01}
            canZoomIn={viewport.scale < MAX_ZOOM - 0.01}
            onZoomOut={zoomOut}
            onZoomIn={zoomIn}
            onReset={resetZoom}
            zoomOutLabel="缩小画布"
            zoomInLabel="放大画布"
            resetLabel="重置画布缩放"
            resetViewLabel="复位画布视图"
            extra={spacePressed ? (
              <span className="ml-1 inline-flex items-center gap-1 rounded-full bg-white/15 px-2 py-0.5 text-[10px]">
                <Hand className="h-3 w-3" />平移中
              </span>
            ) : undefined}
          />
        </div>
      </div>

      <MaskEditorSidebar
        tool={tool}
        brushPx={brushPx}
        canUndo={canUndo}
        canRedo={canRedo}
        canInvert={canInvert}
        canClear={current.commands.length > 0 || current.boxes.length > 0}
        canSubmit={canSubmit}
        maskVisible={maskVisible}
        coverage={coverageInfo.coverage}
        boxes={current.boxes}
        notesByBoxId={notesByBoxId}
        instruction={instruction}
        submitting={submitting}
        error={error}
        onSelectTool={setTool}
        onBrushPxChange={setBrushPx}
        onUndo={undo}
        onRedo={redo}
        onInvert={handleInvert}
        onToggleMaskVisible={() => setMaskVisible(v => !v)}
        onBoxesToMask={handleBoxesToMask}
        onClear={handleClear}
        onUpdateBoxNote={(id, note) => setNotesByBoxId(prev => ({ ...prev, [id]: note }))}
        onRemoveBox={id => pushState({ commands: current.commands, boxes: current.boxes.filter(b => b.id !== id) })}
        onInstructionChange={setInstruction}
        onCancel={onCancel}
        onConfirm={() => void handleConfirm()}
      />
    </div>
  )
}
