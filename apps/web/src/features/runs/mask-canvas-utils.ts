import type { NormalizedBBox, RegionEditMode } from '@atelier/shared'

export interface MaskPoint {
  x: number
  y: number
}

export interface MaskStrokeCommand {
  kind: 'stroke'
  mode: 'brush' | 'eraser'
  /** Brush radius as fraction of max(width, height). */
  radiusRatio: number
  points: MaskPoint[]
}

export interface MaskInvertCommand {
  kind: 'invert'
}

export interface MaskBoxFillCommand {
  kind: 'fill_boxes'
  boxes: NormalizedBBox[]
}

export type MaskCommand = MaskStrokeCommand | MaskInvertCommand | MaskBoxFillCommand

export interface RegionBoxItem {
  id: string
  x: number
  y: number
  w: number
  h: number
  note: string
}

export interface RegionEditDraft {
  id: string
  baseAssetId?: string
  basePromptId?: string
  baseArtifactIndex?: number
  baseUploadId?: string
  maskUploadId?: string
  annotatedUploadId: string
  annotatedPreviewUrl: string
  mode: RegionEditMode
  maskCoverage: number
  bboxes: NormalizedBBox[]
  width: number
  height: number
}

function clamp01(v: number): number {
  return Math.max(0, Math.min(1, v))
}

function round4(v: number): number {
  return Math.round(v * 10000) / 10000
}

export function normalizeDragRect(
  start: MaskPoint,
  end: MaskPoint,
): { x: number; y: number; w: number; h: number } | null {
  const rx1 = round4(clamp01(Math.min(start.x, end.x)))
  const ry1 = round4(clamp01(Math.min(start.y, end.y)))
  const rx2 = round4(clamp01(Math.max(start.x, end.x)))
  const ry2 = round4(clamp01(Math.max(start.y, end.y)))
  const w = round4(rx2 - rx1)
  const h = round4(ry2 - ry1)
  if (w < 0.01 || h < 0.01) return null
  return { x: rx1, y: ry1, w, h }
}

export function hasActiveMaskCommands(commands: readonly MaskCommand[]): boolean {
  return commands.some(cmd => (cmd.kind === 'stroke' && cmd.mode === 'brush') || cmd.kind === 'fill_boxes')
}

export function renderMaskCommandsToCtx(
  ctx: CanvasRenderingContext2D,
  width: number,
  height: number,
  commands: readonly MaskCommand[],
): void {
  ctx.clearRect(0, 0, width, height)
  const scale = Math.max(width, height)

  for (const cmd of commands) {
    if (cmd.kind === 'invert') {
      ctx.save()
      ctx.globalCompositeOperation = 'xor'
      ctx.fillStyle = '#ffffff'
      ctx.fillRect(0, 0, width, height)
      ctx.restore()
      continue
    }

    if (cmd.kind === 'fill_boxes') {
      ctx.save()
      ctx.globalCompositeOperation = 'source-over'
      ctx.fillStyle = '#ffffff'
      for (const b of cmd.boxes) {
        ctx.fillRect(b.x * width, b.y * height, b.w * width, b.h * height)
      }
      ctx.restore()
      continue
    }

    if (cmd.points.length === 0) continue
    const radius = Math.max(1, cmd.radiusRatio * scale)
    ctx.save()
    ctx.globalCompositeOperation = cmd.mode === 'eraser' ? 'destination-out' : 'source-over'
    ctx.strokeStyle = '#ffffff'
    ctx.fillStyle = '#ffffff'
    ctx.lineCap = 'round'
    ctx.lineJoin = 'round'
    ctx.lineWidth = radius * 2

    if (cmd.points.length === 1) {
      const pt = cmd.points[0]!
      ctx.beginPath()
      ctx.arc(pt.x * width, pt.y * height, radius, 0, Math.PI * 2)
      ctx.fill()
    } else {
      ctx.beginPath()
      const first = cmd.points[0]!
      ctx.moveTo(first.x * width, first.y * height)
      for (let i = 1; i < cmd.points.length; i += 1) {
        const pt = cmd.points[i]!
        ctx.lineTo(pt.x * width, pt.y * height)
      }
      ctx.stroke()
    }
    ctx.restore()
  }
}

export function computeMaskCoverage(
  commands: readonly MaskCommand[],
  naturalWidth: number,
  naturalHeight: number,
  maxSample = 256,
): { coverage: number; tightBBox: NormalizedBBox | null } {
  if (!hasActiveMaskCommands(commands) || naturalWidth <= 0 || naturalHeight <= 0) {
    return { coverage: 0, tightBBox: null }
  }
  const scale = Math.min(1, maxSample / Math.max(naturalWidth, naturalHeight))
  const w = Math.max(1, Math.round(naturalWidth * scale))
  const h = Math.max(1, Math.round(naturalHeight * scale))
  const canvas = document.createElement('canvas')
  canvas.width = w
  canvas.height = h
  const ctx = canvas.getContext('2d')
  if (!ctx) return { coverage: 0, tightBBox: null }

  try {
    renderMaskCommandsToCtx(ctx, w, h, commands)
    const data = ctx.getImageData(0, 0, w, h).data
    let masked = 0
    let minX = w
    let minY = h
    let maxX = -1
    let maxY = -1
    for (let y = 0; y < h; y += 1) {
      for (let x = 0; x < w; x += 1) {
        const a = data[(y * w + x) * 4 + 3]!
        if (a >= 128) {
          masked += 1
          if (x < minX) minX = x
          if (y < minY) minY = y
          if (x > maxX) maxX = x
          if (y > maxY) maxY = y
        }
      }
    }
    const coverage = masked > 0
      ? Math.max(0.0001, round4(masked / (w * h)))
      : 0
    let tightBBox: NormalizedBBox | null = null
    if (masked > 0) {
      const rx1 = round4(clamp01(minX / w))
      const ry1 = round4(clamp01(minY / h))
      const rx2 = round4(clamp01((maxX + 1) / w))
      const ry2 = round4(clamp01((maxY + 1) / h))
      const bw = round4(Math.max(0.0001, rx2 - rx1))
      const bh = round4(Math.max(0.0001, ry2 - ry1))
      tightBBox = {
        x: Math.min(rx1, round4(1 - bw)),
        y: Math.min(ry1, round4(1 - bh)),
        w: bw,
        h: bh,
      }
    }
    return { coverage, tightBBox }
  } finally {
    canvas.width = 0
    canvas.height = 0
  }
}

function canvasToPngBlob(canvas: HTMLCanvasElement): Promise<Blob> {
  return new Promise((resolve, reject) => {
    canvas.toBlob(blob => {
      if (blob) resolve(blob)
      else reject(new Error('导出画布 PNG 失败'))
    }, 'image/png')
  })
}

export function drawWorkingOverlay(opts: {
  canvas: HTMLCanvasElement
  naturalWidth: number
  naturalHeight: number
  commands: readonly MaskCommand[]
  boxes: readonly RegionBoxItem[]
  dragRect: { x: number; y: number; w: number; h: number } | null
}): void {
  const { canvas, naturalWidth, naturalHeight, commands, boxes, dragRect } = opts
  const scale = Math.min(1, 1024 / Math.max(naturalWidth, naturalHeight))
  const w = Math.max(1, Math.round(naturalWidth * scale))
  const h = Math.max(1, Math.round(naturalHeight * scale))
  if (canvas.width !== w || canvas.height !== h) {
    canvas.width = w
    canvas.height = h
  }
  const ctx = canvas.getContext('2d')
  if (!ctx) return

  ctx.clearRect(0, 0, w, h)
  if (commands.length > 0) {
    const off = document.createElement('canvas')
    off.width = w
    off.height = h
    const offCtx = off.getContext('2d')
    if (offCtx) {
      renderMaskCommandsToCtx(offCtx, w, h, commands)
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

  boxes.forEach((b, idx) => {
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

  if (dragRect) {
    ctx.save()
    ctx.setLineDash([6, 4])
    ctx.strokeStyle = '#ef4444'
    ctx.fillStyle = 'rgba(239, 68, 68, 0.14)'
    ctx.fillRect(dragRect.x * w, dragRect.y * h, dragRect.w * w, dragRect.h * h)
    ctx.strokeRect(dragRect.x * w, dragRect.y * h, dragRect.w * w, dragRect.h * h)
    ctx.restore()
  }
}

export async function exportRegionEditBlobs(opts: {
  imgEl: HTMLImageElement
  naturalWidth: number
  naturalHeight: number
  commands: readonly MaskCommand[]
  boxes: readonly RegionBoxItem[]
}): Promise<{
  maskBlob: Blob | null
  annotatedBlob: Blob
  coverage: number
  mode: RegionEditMode
  bboxes: NormalizedBBox[]
}> {
  const { imgEl, naturalWidth, naturalHeight, commands, boxes } = opts
  const { coverage, tightBBox } = computeMaskCoverage(commands, naturalWidth, naturalHeight)
  const hasMask = coverage > 0
  const hasBoxes = boxes.length > 0
  if (!hasMask && !hasBoxes) {
    throw new Error('请先涂抹有效重绘区域或绘制至少一个红框')
  }

  const mode: RegionEditMode = hasMask && hasBoxes
    ? 'both'
    : hasMask
      ? 'inpaint'
      : 'annotate'

  const bboxes: NormalizedBBox[] = boxes.map(b => ({
    x: b.x,
    y: b.y,
    w: b.w,
    h: b.h,
    ...(b.note.trim() ? { note: b.note.trim().slice(0, 200) } : {}),
  }))
  if (mode === 'inpaint' && bboxes.length === 0 && tightBBox) {
    bboxes.push(tightBBox)
  }

  let maskBlob: Blob | null = null
  if (hasMask) {
    const maskCanvas = document.createElement('canvas')
    maskCanvas.width = naturalWidth
    maskCanvas.height = naturalHeight
    const maskCtx = maskCanvas.getContext('2d')
    const layerCanvas = document.createElement('canvas')
    layerCanvas.width = naturalWidth
    layerCanvas.height = naturalHeight
    const layerCtx = layerCanvas.getContext('2d')
    try {
      if (!maskCtx || !layerCtx) throw new Error('无法初始化离屏蒙版画布')
      renderMaskCommandsToCtx(layerCtx, naturalWidth, naturalHeight, commands)
      maskCtx.fillStyle = '#000000'
      maskCtx.fillRect(0, 0, naturalWidth, naturalHeight)
      maskCtx.drawImage(layerCanvas, 0, 0)
      maskBlob = await canvasToPngBlob(maskCanvas)
    } finally {
      maskCanvas.width = 0
      maskCanvas.height = 0
      layerCanvas.width = 0
      layerCanvas.height = 0
    }
  }

  const annScale = Math.min(1, 1024 / Math.max(naturalWidth, naturalHeight))
  const annW = Math.max(1, Math.round(naturalWidth * annScale))
  const annH = Math.max(1, Math.round(naturalHeight * annScale))
  const annCanvas = document.createElement('canvas')
  annCanvas.width = annW
  annCanvas.height = annH
  const annCtx = annCanvas.getContext('2d')
  const tintCanvas = document.createElement('canvas')
  tintCanvas.width = annW
  tintCanvas.height = annH
  const tintCtx = tintCanvas.getContext('2d')

  try {
    if (!annCtx || !tintCtx) throw new Error('无法初始化离屏标注画布')
    annCtx.drawImage(imgEl, 0, 0, annW, annH)

    if (hasMask) {
      renderMaskCommandsToCtx(tintCtx, annW, annH, commands)
      tintCtx.globalCompositeOperation = 'source-in'
      tintCtx.fillStyle = 'rgba(239, 68, 68, 0.44)'
      tintCtx.fillRect(0, 0, annW, annH)
      annCtx.drawImage(tintCanvas, 0, 0)
    }

    const strokeW = Math.max(2, Math.round(Math.max(annW, annH) * 0.003))
    const fontSize = Math.max(12, Math.round(Math.max(annW, annH) * 0.02))
    annCtx.lineWidth = strokeW
    annCtx.font = `bold ${fontSize}px sans-serif`

    boxes.forEach((b, idx) => {
      const bx = b.x * annW
      const by = b.y * annH
      const bw = b.w * annW
      const bh = b.h * annH
      annCtx.strokeStyle = '#ef4444'
      annCtx.strokeRect(bx, by, bw, bh)

      const label = `#${idx + 1}`
      const padX = 5
      const tagW = annCtx.measureText(label).width + padX * 2
      const tagH = fontSize + 6
      const tagY = by >= tagH ? by - tagH : by
      annCtx.fillStyle = '#ef4444'
      annCtx.fillRect(bx, tagY, tagW, tagH)
      annCtx.fillStyle = '#ffffff'
      annCtx.fillText(label, bx + padX, tagY + fontSize + 1)
    })

    const annotatedBlob = await canvasToPngBlob(annCanvas)
    return { maskBlob, annotatedBlob, coverage, mode, bboxes }
  } finally {
    annCanvas.width = 0
    annCanvas.height = 0
    tintCanvas.width = 0
    tintCanvas.height = 0
  }
}
