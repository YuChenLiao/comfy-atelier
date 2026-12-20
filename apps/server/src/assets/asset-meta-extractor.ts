import fs from 'node:fs'
import path from 'node:path'
import {
  mediaKindOf,
  metaSummary,
  MIME_BY_EXT,
  readFullSidecar,
  readMeta,
} from 'agent-comfyui-workbench-core/assets'
import type { AssetKind, RunArtifact } from '@atelier/shared'

const POSITIVE_KEYS = ['prompt', 'positive', 'positive_prompt', 'text', 'prompt_text', 'pos_prompt'] as const
const NEGATIVE_KEYS = ['negative', 'negative_prompt', 'neg_prompt'] as const
const SEED_KEYS = ['seed', 'noise_seed', 'random_seed'] as const
const CHECKPOINT_KEYS = ['checkpoint', 'ckpt_name', 'model', 'unet_name', 'base_model'] as const

function pickString(vars: Record<string, unknown>, keys: readonly string[]): string {
  for (const key of keys) {
    const val = vars[key]
    if (typeof val === 'string' && val.trim() !== '') return val.trim()
  }
  return ''
}

function pickSeed(vars: Record<string, unknown>): string {
  for (const key of SEED_KEYS) {
    const val = vars[key]
    if (typeof val === 'number' && Number.isFinite(val)) return String(val)
    if (typeof val === 'string' && val.trim() !== '') return val.trim()
  }
  return ''
}

function pickPositiveInt(value: unknown): number | null {
  if (typeof value === 'number' && Number.isFinite(value) && value > 0) return Math.round(value)
  if (typeof value === 'string' && /^\d+$/.test(value.trim())) {
    const n = Number.parseInt(value.trim(), 10)
    return n > 0 ? n : null
  }
  return null
}

function resolveKind(filePath: string, hint?: string): AssetKind {
  if (hint === 'video' || hint === 'audio' || hint === 'image') return hint
  const ext = path.extname(filePath).toLowerCase()
  const detected = mediaKindOf(ext)
  if (detected === 'video' || detected === 'audio') return detected
  return 'image'
}

function resolveMime(filePath: string, kind: AssetKind): string {
  const ext = path.extname(filePath).toLowerCase()
  const byExt = MIME_BY_EXT[ext]
  if (byExt) return byExt
  if (kind === 'video') return 'video/mp4'
  if (kind === 'audio') return 'audio/mpeg'
  return 'image/png'
}

export interface ExtractedAssetMetadata {
  filePath: string
  fileName: string
  kind: AssetKind
  mime: string
  bytes: number | null
  width: number | null
  height: number | null
  workflowId: string
  checkpoint: string
  positivePrompt: string
  negativePrompt: string
  seed: string
  vars: Record<string, unknown>
}

export function extractAssetMetadata(
  artifact: RunArtifact,
  run: { workflowId: string; vars: Record<string, unknown> },
): ExtractedAssetMetadata {
  const filePath = artifact.path
  const fileName = path.basename(filePath)
  const kind = resolveKind(filePath, artifact.kind)
  const mime = resolveMime(filePath, kind)

  let bytes: number | null = typeof artifact.bytes === 'number' ? artifact.bytes : null
  if (bytes === null) {
    try {
      bytes = fs.statSync(filePath).size
    } catch {
      bytes = null
    }
  }

  const vars = run.vars && typeof run.vars === 'object' ? run.vars : {}
  const meta = readMeta(filePath)
  const summary = meta ? metaSummary(meta) : undefined

  const str = (v: unknown): string => (typeof v === 'string' ? v.trim() : '')
  const positivePrompt = pickString(vars, POSITIVE_KEYS) || str(summary?.prompt)
  const negativePrompt = pickString(vars, NEGATIVE_KEYS) || str(summary?.negative)
  const checkpoint = pickString(vars, CHECKPOINT_KEYS) || str(summary?.model)
  const seed = pickSeed(vars) || (summary?.seed !== undefined ? String(summary.seed) : '')
  const width = pickPositiveInt(artifact.width) ?? pickPositiveInt(vars.width) ?? pickPositiveInt(summary?.width)
  const height = pickPositiveInt(artifact.height) ?? pickPositiveInt(vars.height) ?? pickPositiveInt(summary?.height)
  const workflowId = run.workflowId || str(summary?.workflowId)

  return {
    filePath,
    fileName,
    kind,
    mime,
    bytes,
    width,
    height,
    workflowId,
    checkpoint,
    positivePrompt,
    negativePrompt,
    seed,
    vars,
  }
}

export function readSidecarExtras(filePath: string): {
  loras?: string[]
  hasWorkflowJson: boolean
  workflowJson?: unknown
} {
  const full = readFullSidecar(filePath)
  if (!full) return { hasWorkflowJson: false }
  const summary = metaSummary(full)
  const workflow = full.workflow
  const loras = Array.isArray(summary.loras) && summary.loras.length > 0 ? summary.loras : undefined
  return {
    ...(loras ? { loras } : {}),
    hasWorkflowJson: workflow !== undefined && workflow !== null,
    ...(workflow !== undefined && workflow !== null ? { workflowJson: workflow } : {}),
  }
}
