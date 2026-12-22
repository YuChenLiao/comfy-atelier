import type { GenerationRunDto } from '@atelier/shared'
import { inferMediaKind } from './batch-grid.js'
import type { BatchLightboxItem } from './batch-grid.js'

export interface ViewportTransform {
  scale: number
  tx: number
  ty: number
}

export const MIN_ZOOM = 1
export const MAX_ZOOM = 6
export const DEFAULT_VIEWPORT: ViewportTransform = { scale: 1, tx: 0, ty: 0 }

export interface CompareCandidate {
  id: string
  label: string
  group: 'source' | 'batch' | 'conversation' | 'asset'
  filePath: string
  subtitle?: string
}

const SOURCE_IMAGE_KEYS = [
  'image',
  'input_image',
  'init_image',
  'base_image',
  'source_image',
  'ref_image',
  'reference_image',
] as const

const ABSOLUTE_PATH_RE = /^(?:[a-zA-Z]:[\\/]|\/(?!\/)|\\\\[^\\/]+)/
const IMAGE_EXT_RE = /\.(?:png|jpe?g|webp|gif|bmp)$/i

export function normalizePathKey(p: string): string {
  return p.trim().replace(/\\/g, '/').toLowerCase()
}

export function clampZoom(scale: number, min = MIN_ZOOM, max = MAX_ZOOM): number {
  if (!Number.isFinite(scale)) return min
  const clamped = Math.max(min, Math.min(max, scale))
  return Math.round(clamped * 1000) / 1000
}

export function clampViewport(
  vp: ViewportTransform,
  containerW: number,
  containerH: number,
  min = MIN_ZOOM,
  max = MAX_ZOOM,
): ViewportTransform {
  const scale = clampZoom(vp.scale, min, max)
  if (scale <= 1.001) {
    return { scale: 1, tx: 0, ty: 0 }
  }
  const safeW = Math.max(0, Number.isFinite(containerW) ? containerW : 0)
  const safeH = Math.max(0, Number.isFinite(containerH) ? containerH : 0)
  const maxTx = (safeW * (scale - 1)) / 2
  const maxTy = (safeH * (scale - 1)) / 2
  const tx = Number.isFinite(vp.tx) ? Math.max(-maxTx, Math.min(maxTx, vp.tx)) : 0
  const ty = Number.isFinite(vp.ty) ? Math.max(-maxTy, Math.min(maxTy, vp.ty)) : 0
  return { scale, tx, ty }
}

/**
 * Zoom around a pointer coordinate (relative to the container's top-left corner),
 * keeping the visual content under the pointer stationary (transform-origin: 50% 50%).
 */
export function zoomAroundPoint(
  vp: ViewportTransform,
  nextScaleRaw: number,
  clientOffsetX: number,
  clientOffsetY: number,
  containerW: number,
  containerH: number,
  min = MIN_ZOOM,
  max = MAX_ZOOM,
): ViewportTransform {
  const nextScale = clampZoom(nextScaleRaw, min, max)
  if (nextScale <= 1.001) {
    return { scale: 1, tx: 0, ty: 0 }
  }
  const prevScale = vp.scale > 0 ? vp.scale : 1
  const ratio = nextScale / prevScale
  const cx = clientOffsetX - containerW / 2
  const cy = clientOffsetY - containerH / 2
  const tx = cx - (cx - vp.tx) * ratio
  const ty = cy - (cy - vp.ty) * ratio
  return clampViewport({ scale: nextScale, tx, ty }, containerW, containerH, min, max)
}

export function clampSplitRatio(ratio: number): number {
  if (!Number.isFinite(ratio)) return 0.5
  return Math.max(0.02, Math.min(0.98, Math.round(ratio * 1000) / 1000))
}

export function extractSourceImagePath(
  vars?: Record<string, unknown> | null,
  excludePath?: string,
): string | null {
  if (!vars || typeof vars !== 'object') return null
  const excludeKey = excludePath ? normalizePathKey(excludePath) : ''
  for (const key of SOURCE_IMAGE_KEYS) {
    const val = vars[key]
    if (typeof val !== 'string') continue
    const trimmed = val.trim()
    if (!trimmed) continue
    if (ABSOLUTE_PATH_RE.test(trimmed) && IMAGE_EXT_RE.test(trimmed)) {
      if (excludeKey && normalizePathKey(trimmed) === excludeKey) continue
      return trimmed
    }
  }
  return null
}

export function buildLightboxCompareCandidates(opts: {
  currentPath: string
  vars?: Record<string, unknown> | null
  batchItems?: BatchLightboxItem[]
  runsByPromptId?: Map<string, GenerationRunDto>
  maxConversationItems?: number
}): CompareCandidate[] {
  const { currentPath, vars, batchItems, runsByPromptId, maxConversationItems = 24 } = opts
  const seen = new Set<string>()
  if (currentPath) seen.add(normalizePathKey(currentPath))
  const result: CompareCandidate[] = []

  const pushUnique = (item: CompareCandidate): void => {
    const key = normalizePathKey(item.filePath)
    if (!key || seen.has(key)) return
    seen.add(key)
    result.push(item)
  }

  // 1. Auto-detected source / input image from vars (Before)
  const sourcePath = extractSourceImagePath(vars, currentPath)
  if (sourcePath) {
    pushUnique({
      id: `source:${sourcePath}`,
      label: '输入原图 (Before)',
      group: 'source',
      filePath: sourcePath,
      subtitle: sourcePath.split(/[\\/]/).pop() || sourcePath,
    })
  }

  // 2. Sibling images in the current batch
  if (batchItems && batchItems.length > 1) {
    batchItems.forEach((item, idx) => {
      if (inferMediaKind(item.artifact) !== 'image') return
      pushUnique({
        id: `batch:${item.promptId}:${idx}:${item.artifact.path}`,
        label: `批次 #${idx + 1}`,
        group: 'batch',
        filePath: item.artifact.path,
        subtitle: item.fallbackRun.workflowId || item.promptId.slice(0, 8),
      })
    })
  }

  // 3. Recent image artifacts from the current conversation
  if (runsByPromptId && runsByPromptId.size > 0) {
    const sortedRuns = [...runsByPromptId.values()].sort(
      (a, b) => new Date(b.submittedAt).getTime() - new Date(a.submittedAt).getTime(),
    )
    let added = 0
    for (const run of sortedRuns) {
      if (added >= maxConversationItems) break
      const artifacts = run.artifacts ?? []
      for (let i = 0; i < artifacts.length; i += 1) {
        if (added >= maxConversationItems) break
        const art = artifacts[i]!
        if (inferMediaKind(art) !== 'image') continue
        const before = result.length
        pushUnique({
          id: `conv:${run.promptId}:${i}:${art.path}`,
          label: `${run.workflowId || '对话成图'} · ${run.promptId.slice(0, 6)}`,
          group: 'conversation',
          filePath: art.path,
          subtitle: art.path.split(/[\\/]/).pop() || art.path,
        })
        if (result.length > before) added += 1
      }
    }
  }

  return result
}
