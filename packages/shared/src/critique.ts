export type ProgrammaticVerdict = 'pass' | 'warn' | 'fail'

export type ProgrammaticFlagCode =
  | 'corrupt_file'
  | 'blank_or_flat'
  | 'pure_black'
  | 'pure_white'
  | 'low_sharpness'
  | 'overexposed'
  | 'underexposed'
  | 'low_contrast'
  | 'oversaturated'
  | 'aspect_mismatch'
  | 'low_resolution'

export interface ProgrammaticImageFlag {
  code: ProgrammaticFlagCode
  severity: 'info' | 'warn' | 'fail'
  message: string
}

import type { LlmProviderId } from './models.js'

export interface ProgrammaticImageMetrics {
  width: number
  height: number
  format: string
  bytes: number
  entropy: number
  sharpness: number
  meanLuma: number
  contrastStdev: number
  highlightClipRatio: number
  shadowClipRatio: number
  oversaturatedRatio: number
  isOpaque: boolean
  dominantHex?: string
  expectedAspect?: number
  actualAspect: number
}

export interface ProgrammaticCritiqueReport {
  verdict: ProgrammaticVerdict
  metrics: ProgrammaticImageMetrics | null
  flags: ProgrammaticImageFlag[]
  pluginScores?: Record<string, number>
}

export interface VlmCritiqueDefect {
  area: string
  severity: 'minor' | 'major' | 'critical'
  description: string
}

export interface VlmCritiqueTweak {
  param: string
  suggestion: string
}

export interface VlmCritiqueReport {
  overallScore: number
  matchesPrompt: boolean
  summary: string
  defects: VlmCritiqueDefect[]
  suggestedTweaks: VlmCritiqueTweak[]
}

export interface ImageCritiqueResult {
  ok: true
  assetId?: string
  promptId?: string
  uploadId?: string
  workflowId?: string
  programmatic: ProgrammaticCritiqueReport
  vlm?: VlmCritiqueReport
  shortCircuited: boolean
  vlmProvider?: LlmProviderId
  vlmModel?: string
  degradedReason?: string
  tookMs: number
}
