import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import {
  ArrowLeft,
  Check,
  Eraser,
  FlipHorizontal2,
  Loader2,
  Paintbrush,
  Redo2,
  SquareDashed,
  Trash2,
  Undo2,
  X,
} from 'lucide-react'
import { api } from '../../api/client.js'
import {
  computeMaskCoverage,
  exportRegionEditBlobs,
  hasActiveMaskCommands,
  normalizeDragRect,
  renderMaskCommandsToCtx,
} from './mask-canvas-utils.js'
import type { MaskCommand, MaskPoint, RegionBoxItem, RegionEditDraft } from './mask-canvas-utils.js'

type EditorTool = 'brush' | 'eraser' | 'box'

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
  onCancel: () => void
  onConfirm: (draft: RegionEditDraft, instruction?: string) => void
}

const MAX_HISTORY = 100

export function MaskEditorCanvas({
  imageUrl,
  baseAssetId,
  basePromptId,
  baseArtifactIndex,
  baseUploadId,
  onCancel,
  onConfirm,
}: MaskEditorCanvasProps) {
  const [tool, setTool] = useState<EditorTool>('brush')
  const [brushPx, setBrushPx] = useState(44)
  const [history, setHistory] = useState<HistoryState[]>([{ commands: [], boxes: [] }])
  const [histIdx, setHistIdx] = useState(0)
  const [activeStroke, setActiveStroke] = useState<MaskCommand | null>(null)
  const [dragBox, setDragBox] = useState<{ start: MaskPoint; end: MaskPoint } | null>(null)
  const [naturalSize, setNaturalSize] = useState<{ w: number; h: number }>({ w: 0, h: 0 })
  const [instruction, setInstruction] = useState('')
  const [submitting, setSubmitting] = useState(false)
  const [error, setError] = useState('')

  const imgRef = useRef<HTMLImageElement | null>(null)
  const canvasRef = useRef<HTMLCanvasElement | null>(null)
  const pointerIdRef = useRef<number | null>(null)

  const current = history[histIdx] ?? { commands: [], boxes: [] }
  const allCommands = useMemo(
    () => (activeStroke ? [...current.commands, activeStroke] : current.commands),
    [current.commands, activeStroke],
  )
  const hasMask = hasActiveMaskCommands(current.commands)
  const canUndo = histIdx > 0
  const canRedo = histIdx < history.length - 1
  const canSubmit = (hasMask || current.boxes.length > 0) && naturalSize.w > 0 && !submitting

  const coverageInfo = useMemo(
    () => computeMaskCoverage(current.commands, naturalSize.w, naturalSize.h),
    [current.commands, naturalSize.w, naturalSize.h],
  )

  const pushState = useCallback((next: HistoryState) => {
    setHistory(prev => {
      const sliced = prev.slice(0, histIdx + 1)
      const appended = [...sliced, next]
      return appended.length > MAX_HISTORY ? appended.slice(appended.length - MAX_HISTORY) : appended
    })
    setHistIdx(prev => Math.min(prev + 1, MAX_HISTORY - 1))
  }, [histIdx])

  const undo = useCallback(() => {
    setHistIdx(i => Math.max(0, i - 1))
  }, [])

  const redo = useCallback(() => {
    setHistIdx(i => Math.min(history.length - 1, i + 1))
  }, [history.length])

  // Keyboard shortcuts: Ctrl+Z / Ctrl+Shift+Z, [ / ] brush size (skipped in inputs)
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent): void => {
      const tag = (e.target as HTMLElement | null)?.tagName
      if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'z') {
        e.preventDefault()
        if (e.shiftKey) redo()
        else undo()
      } else if (e.key === '[') {
        setBrushPx(v => Math.max(12, v - 8))
      } else if (e.key === ']') {
        setBrushPx(v => Math.min(120, v + 8))
      }
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [undo, redo])

  // Redraw working overlay canvas (capped at <=1024px)
  useEffect(() => {
    const canvas = canvasRef.current
    if (!canvas || naturalSize.w <= 0 || naturalSize.h <= 0) return
    const scale = Math.min(1, 1024 / Math.max(naturalSize.w, naturalSize.h))
    const w = Math.max(1, Math.round(naturalSize.w * scale))
    const h = Math.max(1, Math.round(naturalSize.h * scale))
    if (canvas.width !== w || canvas.height !== h) {
      canvas.width = w
      canvas.height = h
    }
    const ctx = canvas.getContext('2d')
    if (!ctx) return

    ctx.clearRect(0, 0, w, h)
    if (allCommands.length > 0) {
      const off = document.createElement('canvas')
      off.width = w
      off.height = h
      const offCtx = off.getContext('2d')
      if (offCtx) {
        renderMaskCommandsToCtx(offCtx, w, h, allCommands)
        offCtx.globalCompositeOperation = 'source-in'
        offCtx.fillStyle = 'rgba(239, 68, 68, 0.45)'
        offCtx.fillRect(0, 0, w, h)
        ctx.drawImage(off, 0, 0)
      }
      off.width = 0
      off.height = 0
    }

    const strokeW = Math.max(2, Math.round(Math.max(w, h) * 0.003))
    const fontSize = Math.max(12, Math.round(Math.max(w, h) * 0.02))
    ctx.lineWidth = strokeW
    ctx.font = `bold ${fontSize}px sans-serif`

    current.boxes.forEach((b, idx) => {
      const bx = b.x * w
      const by = b.y * h
      const bw = b.w * w
      const bh = b.h * h
      ctx.strokeStyle = '#ef4444'
      ctx.strokeRect(bx, by, bw, bh)
      const label = `#${idx + 1}`
      const tagW = ctx.measureText(label).width + 10
      const tagH = fontSize + 6
      const tagY = by >= tagH ? by - tagH : by
      ctx.fillStyle = '#ef4444'
      ctx.fillRect(bx, tagY, tagW, tagH)
      ctx.fillStyle = '#ffffff'
      ctx.fillText(label, bx + 5, tagY + fontSize + 1)
    })

    if (dragBox) {
      const rect = normalizeDragRect(dragBox.start, dragBox.end)
      if (rect) {
        ctx.save()
        ctx.setLineDash([6, 4])
        ctx.strokeStyle = '#ef4444'
        ctx.fillStyle = 'rgba(239, 68, 68, 0.14)'
        ctx.fillRect(rect.x * w, rect.y * h, rect.w * w, rect.h * h)
        ctx.strokeRect(rect.x * w, rect.y * h, rect.w * w, rect.h * h)
        ctx.restore()
      }
    }
  }, [allCommands, current.boxes, dragBox, naturalSize])

  const pointFromEvent = (e: React.PointerEvent<HTMLCanvasElement>): MaskPoint => {
    const rect = e.currentTarget.getBoundingClientRect()
    const x = rect.width > 0 ? Math.max(0, Math.min(1, (e.clientX - rect.left) / rect.width)) : 0
    const y = rect.height > 0 ? Math.max(0, Math.min(1, (e.clientY - rect.top) / rect.height)) : 0
    return { x, y }
  }

  const handlePointerDown = (e: React.PointerEvent<HTMLCanvasElement>): void => {
    if (e.button !== 0 || naturalSize.w <= 0) return
    e.currentTarget.setPointerCapture?.(e.pointerId)
    pointerIdRef.current = e.pointerId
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
    if (pointerIdRef.current !== e.pointerId) return
    const pt = pointFromEvent(e)
    if (tool === 'box') {
      setDragBox(prev => (prev ? { ...prev, end: pt } : null))
      return
    }
    setActiveStroke(prev =>
      prev && prev.kind === 'stroke' ? { ...prev, points: [...prev.points, pt] } : prev,
    )
  }

  const finishPointer = (e: React.PointerEvent<HTMLCanvasElement>): void => {
    if (pointerIdRef.current !== e.pointerId) return
    pointerIdRef.current = null
    if (tool === 'box' && dragBox) {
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

  const handleInvert = (): void => {
    if (!hasMask) return
    pushState({ commands: [...current.commands, { kind: 'invert' }], boxes: current.boxes })
  }

  const handleBoxesToMask = (): void => {
    if (current.boxes.length === 0) return
    const fillCmd: MaskCommand = {
      kind: 'fill_boxes',
      boxes: current.boxes.map(b => ({ x: b.x, y: b.y, w: b.w, h: b.h })),
    }
    pushState({ commands: [...current.commands, fillCmd], boxes: current.boxes })
  }

  const handleClear = (): void => {
    if (current.commands.length === 0 && current.boxes.length === 0) return
    pushState({ commands: [], boxes: [] })
  }

  const updateBoxNote = (id: string, note: string): void => {
    setHistory(prev => prev.map((entry, idx) =>
      idx === histIdx
        ? { ...entry, boxes: entry.boxes.map(b => (b.id === id ? { ...b, note } : b)) }
        : entry,
    ))
  }

  const removeBox = (id: string): void => {
    pushState({ commands: current.commands, boxes: current.boxes.filter(b => b.id !== id) })
  }

  const handleConfirm = async (): Promise<void> => {
    const imgEl = imgRef.current
    if (!imgEl || !canSubmit) return
    setSubmitting(true)
    setError('')
    try {
      const exported = await exportRegionEditBlobs({
        imgEl,
        naturalWidth: naturalSize.w,
        naturalHeight: naturalSize.h,
        commands: current.commands,
        boxes: current.boxes,
      })
      const annFile = new File([exported.annotatedBlob], `annotated-${Date.now()}.png`, { type: 'image/png' })
      const uploads = [api.uploadMedia(annFile)]
      if (exported.maskBlob) {
        const maskFile = new File([exported.maskBlob], `mask-${Date.now()}.png`, { type: 'image/png' })
        uploads.push(api.uploadMedia(maskFile))
      }
      const [annRes, maskRes] = await Promise.all(uploads)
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
      setError(err instanceof Error ? err.message : '导出或上传蒙版失败')
    } finally {
      setSubmitting(false)
    }
  }

  return (
    <div className="flex max-h-[90vh] w-full max-w-6xl flex-col overflow-hidden rounded-2xl border border-[var(--at-border-strong)] bg-[var(--at-surface)] text-[var(--at-ink)] shadow-2xl md:flex-row">
      {/* 左侧画布区：tight wrapper 确保 canvas 与 img 1:1 重合 */}
      <div className="flex flex-1 items-center justify-center overflow-auto bg-neutral-100 p-4 dark:bg-[#090a0d]">
        <div className="relative inline-block max-h-[78vh] max-w-full select-none leading-none">
          <img
            ref={imgRef}
            src={imageUrl}
            alt="局部重绘底图"
            draggable={false}
            onLoad={e => {
              const el = e.currentTarget
              setNaturalSize({ w: el.naturalWidth, h: el.naturalHeight })
            }}
            className="block max-h-[78vh] max-w-full rounded-lg"
          />
          <canvas
            ref={canvasRef}
            aria-label="局部重绘蒙版画布"
            onPointerDown={handlePointerDown}
            onPointerMove={handlePointerMove}
            onPointerUp={finishPointer}
            onPointerCancel={finishPointer}
            className="absolute inset-0 h-full w-full touch-none rounded-lg"
            style={{ cursor: tool === 'box' ? 'crosshair' : 'cell' }}
          />
        </div>
      </div>

      {/* 右侧工具与区域批注面板 */}
      <div className="flex w-full shrink-0 flex-col border-t border-[var(--at-border)] p-4 md:w-80 md:border-l md:border-t-0">
        <div className="mb-3 flex items-center justify-between">
          <h3 className="text-sm font-semibold text-[var(--at-ink)]">局部重绘与区域标注</h3>
          <button
            type="button"
            aria-label="退出编辑"
            onClick={onCancel}
            className="rounded-lg p-1 text-[var(--at-ink-muted)] hover:bg-[var(--at-hover)] hover:text-[var(--at-ink)]"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        <div className="flex-1 space-y-3 overflow-y-auto pr-1 text-xs">
          {/* 工具切换 */}
          <div className="grid grid-cols-3 gap-1 rounded-lg border border-[var(--at-border)] bg-[var(--at-elevated)] p-1">
            {([
              { id: 'brush', label: '涂抹', icon: Paintbrush },
              { id: 'eraser', label: '橡皮', icon: Eraser },
              { id: 'box', label: '红框', icon: SquareDashed },
            ] as const).map(item => {
              const Icon = item.icon
              return (
                <button
                  key={item.id}
                  type="button"
                  onClick={() => setTool(item.id)}
                  className={`flex items-center justify-center gap-1 rounded-md py-1.5 text-[11px] font-medium transition ${
                    tool === item.id
                      ? 'bg-[var(--at-surface)] text-[var(--at-accent)] shadow-2xs'
                      : 'text-[var(--at-ink-secondary)] hover:text-[var(--at-ink)]'
                  }`}
                >
                  <Icon className="h-3.5 w-3.5" />
                  {item.label}
                </button>
              )
            })}
          </div>

          {/* 笔刷大小 */}
          {tool !== 'box' && (
            <label className="block space-y-1">
              <div className="flex items-center justify-between text-[11px] text-[var(--at-ink-secondary)]">
                <span>笔刷大小（[ / ]）</span>
                <span className="font-mono text-[var(--at-ink)]">{brushPx}px</span>
              </div>
              <input
                type="range"
                min={12}
                max={120}
                step={4}
                value={brushPx}
                onChange={e => setBrushPx(Number(e.target.value))}
                className="w-full accent-[var(--at-accent)]"
              />
            </label>
          )}

          {/* 历史与蒙版操作 */}
          <div className="flex flex-wrap gap-1.5">
            <button type="button" disabled={!canUndo} onClick={undo} className="inline-flex items-center gap-1 rounded-md border border-[var(--at-border-strong)] bg-[var(--at-elevated)] px-2 py-1 text-[11px] text-[var(--at-ink-secondary)] hover:text-[var(--at-ink)] disabled:opacity-40">
              <Undo2 className="h-3 w-3" />撤销
            </button>
            <button type="button" disabled={!canRedo} onClick={redo} className="inline-flex items-center gap-1 rounded-md border border-[var(--at-border-strong)] bg-[var(--at-elevated)] px-2 py-1 text-[11px] text-[var(--at-ink-secondary)] hover:text-[var(--at-ink)] disabled:opacity-40">
              <Redo2 className="h-3 w-3" />重做
            </button>
            <button type="button" disabled={!hasMask} onClick={handleInvert} className="inline-flex items-center gap-1 rounded-md border border-[var(--at-border-strong)] bg-[var(--at-elevated)] px-2 py-1 text-[11px] text-[var(--at-ink-secondary)] hover:text-[var(--at-ink)] disabled:opacity-40">
              <FlipHorizontal2 className="h-3 w-3" />反选蒙版
            </button>
            {current.boxes.length > 0 && (
              <button type="button" onClick={handleBoxesToMask} className="inline-flex items-center gap-1 rounded-md border border-[var(--at-accent-border)] bg-[var(--at-accent-soft)] px-2 py-1 text-[11px] text-[var(--at-accent)]">
                红框转蒙版
              </button>
            )}
            <button type="button" disabled={current.commands.length === 0 && current.boxes.length === 0} onClick={handleClear} className="inline-flex items-center gap-1 rounded-md border border-[var(--at-border-strong)] bg-[var(--at-elevated)] px-2 py-1 text-[11px] text-rose-600 hover:bg-rose-500/10 disabled:opacity-40 dark:text-rose-300">
              <Trash2 className="h-3 w-3" />清空
            </button>
          </div>

          <div className="rounded-lg border border-[var(--at-border)] bg-[var(--at-elevated)] px-2.5 py-1.5 text-[11px] text-[var(--at-ink-secondary)]">
            {coverageInfo.coverage > 0
              ? `蒙版覆盖 ${Math.round(coverageInfo.coverage * 1000) / 10}%（白=重绘，黑=保留）`
              : current.boxes.length > 0
                ? `已标注 ${current.boxes.length} 个红框区域`
                : '在左侧画面涂抹重绘区或拖拽绘制红框'}
          </div>

          {/* 红框批注列表 */}
          {current.boxes.length > 0 && (
            <div className="space-y-1.5">
              <div className="text-[11px] font-medium text-[var(--at-ink-secondary)]">红框修改批注</div>
              {current.boxes.map((box, idx) => (
                <div key={box.id} className="flex items-center gap-1.5 rounded-lg border border-[var(--at-border)] bg-[var(--at-elevated)] p-1.5">
                  <span className="shrink-0 rounded bg-rose-500 px-1.5 py-0.5 font-mono text-[10px] font-bold text-white">
                    #{idx + 1}
                  </span>
                  <input
                    value={box.note}
                    onChange={e => updateBoxNote(box.id, e.target.value)}
                    placeholder="填写此区域修改意见…"
                    className="min-w-0 flex-1 bg-transparent text-[11px] text-[var(--at-ink)] outline-none placeholder:text-[var(--at-ink-muted)]"
                  />
                  <button type="button" aria-label={`删除红框 #${idx + 1}`} onClick={() => removeBox(box.id)} className="rounded p-0.5 text-[var(--at-ink-muted)] hover:text-rose-500">
                    <X className="h-3 w-3" />
                  </button>
                </div>
              ))}
            </div>
          )}

          {/* 整体修改说明 */}
          <label className="block space-y-1">
            <span className="text-[11px] text-[var(--at-ink-secondary)]">整体修改说明（可选，将填入对话框）</span>
            <textarea
              rows={2}
              value={instruction}
              onChange={e => setInstruction(e.target.value)}
              placeholder="例如：把涂抹区域改成樱花飘落效果，保持人物不变"
              className="w-full resize-none rounded-lg border border-[var(--at-border-strong)] bg-[var(--at-elevated)] px-2.5 py-1.5 text-[11px] text-[var(--at-ink)] outline-none focus:border-[var(--at-accent)]"
            />
          </label>

          {error && (
            <div className="rounded-lg bg-rose-500/15 px-2.5 py-1.5 text-[11px] text-rose-700 dark:text-rose-200">
              {error}
            </div>
          )}
        </div>

        {/* 底部操作 */}
        <div className="mt-4 flex gap-2 border-t border-[var(--at-border)] pt-3">
          <button
            type="button"
            onClick={onCancel}
            className="inline-flex items-center justify-center gap-1 rounded-lg border border-[var(--at-border-strong)] px-3 py-2 text-xs text-[var(--at-ink-secondary)] hover:bg-[var(--at-hover)]"
          >
            <ArrowLeft className="h-3.5 w-3.5" />
            返回
          </button>
          <button
            type="button"
            disabled={!canSubmit}
            onClick={() => void handleConfirm()}
            className="inline-flex flex-1 items-center justify-center gap-1.5 rounded-lg bg-[var(--at-accent)] px-3 py-2 text-xs font-semibold text-[var(--at-accent-fg)] hover:bg-[var(--at-accent-hover)] disabled:opacity-45"
          >
            {submitting ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Check className="h-3.5 w-3.5" />}
            {submitting ? '上传蒙版中…' : '确认并加入对话'}
          </button>
        </div>
      </div>
    </div>
  )
}
