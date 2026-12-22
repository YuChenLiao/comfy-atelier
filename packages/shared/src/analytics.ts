import type { RunState } from './models.js'

export interface UsageByModelDto {
  provider: string
  model: string
  turns: number
  promptTokens: number
  cachedTokens: number
  completionTokens: number
  totalTokens: number
  cacheHitRate: number
  estimatedCostUsd: number
}

export interface UsageDailyPointDto {
  date: string
  turns: number
  promptTokens: number
  cachedTokens: number
  completionTokens: number
  totalTokens: number
  estimatedCostUsd: number
}

export interface UsageDashboardResponse {
  rangeDays: number
  totals: {
    turns: number
    promptTokens: number
    cachedTokens: number
    completionTokens: number
    totalTokens: number
    cacheHitRate: number
    estimatedCostUsd: number
  }
  byModel: UsageByModelDto[]
  daily: UsageDailyPointDto[]
  pricingNote: string
}

export type ContextBreakdownSegmentId = 'system' | 'summary' | 'history' | 'tools' | 'media'

export interface ContextBreakdownSegmentDto {
  id: ContextBreakdownSegmentId
  label: string
  estimatedTokens: number
  ratio: number
  detail: string
}

export interface ContextBreakdownDto {
  totalEstimatedTokens: number
  latestPromptTokens: number
  cachedTokens: number
  budgetTokens: number
  usageRatio: number
  compactedCount: number
  messageCount: number
  segments: ContextBreakdownSegmentDto[]
}

export interface LineageNodeDto {
  promptId: string | null
  assetId?: string | null
  filePath?: string | null
  workflowId: string
  seed?: string
  state: RunState
  createdAt: string
  relation: 'ancestor' | 'current' | 'child'
}

export interface GenerationLineageResponse {
  anchorPromptId: string | null
  anchorAssetId: string | null
  ancestors: LineageNodeDto[]
  current: LineageNodeDto | null
  children: LineageNodeDto[]
}
