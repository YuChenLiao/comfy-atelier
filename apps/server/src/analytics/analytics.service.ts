import { Inject, Injectable } from '@nestjs/common'
import { and, eq, gte, isNotNull } from 'drizzle-orm'
import type { UsageByModelDto, UsageDailyPointDto, UsageDashboardResponse } from '@atelier/shared'
import { DRIZZLE } from '../database/database.module.js'
import type { AtelierDb } from '../database/database.module.js'
import { conversations, messages } from '../database/schema.js'
import { estimateUsageCostUsd } from './pricing.js'

const PRICING_DISCLAIMER = '费用为基于公开参考单价的估算值（仅供参考，实际账单以各模型服务商控制台为准）。'

function clampDays(raw: number | undefined): number {
  if (typeof raw !== 'number' || !Number.isFinite(raw)) return 14
  return Math.max(1, Math.min(90, Math.round(raw)))
}

function toSafeNum(val: unknown): number {
  return typeof val === 'number' && Number.isFinite(val) && val > 0 ? Math.round(val) : 0
}

@Injectable()
export class AnalyticsService {
  constructor(@Inject(DRIZZLE) private readonly db: AtelierDb) {}

  async getUsageDashboard(rawDays?: number): Promise<UsageDashboardResponse> {
    const rangeDays = clampDays(rawDays)
    const now = new Date()
    // Align cutoff to UTC start-of-day so we return exactly `rangeDays` calendar day buckets
    const cutoff = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate() - (rangeDays - 1)))

    const rows = await this.db
      .select({
        provider: conversations.provider,
        model: conversations.model,
        tokenUsage: messages.tokenUsage,
        createdAt: messages.createdAt,
      })
      .from(messages)
      .innerJoin(conversations, eq(messages.conversationId, conversations.id))
      .where(
        and(
          eq(messages.role, 'assistant'),
          isNotNull(messages.tokenUsage),
          gte(messages.createdAt, cutoff),
        ),
      )

    let totalTurns = 0
    let totalPrompt = 0
    let totalCached = 0
    let totalCompletion = 0
    let totalTokens = 0
    let totalCostUsd = 0

    const byModelMap = new Map<string, UsageByModelDto>()
    const dailyMap = new Map<string, UsageDailyPointDto>()

    for (const row of rows) {
      const u = row.tokenUsage
      if (!u) continue
      const prompt = toSafeNum(u.promptTokens)
      const cached = Math.min(prompt, toSafeNum(u.cachedTokens))
      const completion = toSafeNum(u.completionTokens)
      const total = toSafeNum(u.totalTokens) || (prompt + completion)
      if (total === 0 && prompt === 0 && completion === 0) continue

      const provider = u.provider || row.provider || 'deepseek'
      const model = u.model || row.model || 'unknown'
      const cost = estimateUsageCostUsd(provider, model, prompt, cached, completion)

      totalTurns += 1
      totalPrompt += prompt
      totalCached += cached
      totalCompletion += completion
      totalTokens += total
      totalCostUsd += cost

      const modelKey = `${provider}:${model}`
      const mBucket = byModelMap.get(modelKey) ?? {
        provider,
        model,
        turns: 0,
        promptTokens: 0,
        cachedTokens: 0,
        completionTokens: 0,
        totalTokens: 0,
        cacheHitRate: 0,
        estimatedCostUsd: 0,
      }
      mBucket.turns += 1
      mBucket.promptTokens += prompt
      mBucket.cachedTokens += cached
      mBucket.completionTokens += completion
      mBucket.totalTokens += total
      mBucket.estimatedCostUsd += cost
      byModelMap.set(modelKey, mBucket)

      const dateKey = row.createdAt.toISOString().slice(0, 10)
      const dBucket = dailyMap.get(dateKey) ?? {
        date: dateKey,
        turns: 0,
        promptTokens: 0,
        cachedTokens: 0,
        completionTokens: 0,
        totalTokens: 0,
        estimatedCostUsd: 0,
      }
      dBucket.turns += 1
      dBucket.promptTokens += prompt
      dBucket.cachedTokens += cached
      dBucket.completionTokens += completion
      dBucket.totalTokens += total
      dBucket.estimatedCostUsd += cost
      dailyMap.set(dateKey, dBucket)
    }

    const byModel = [...byModelMap.values()]
      .map(item => ({
        ...item,
        cacheHitRate: item.promptTokens > 0 ? Math.round((item.cachedTokens / item.promptTokens) * 1000) / 1000 : 0,
        estimatedCostUsd: Math.round(item.estimatedCostUsd * 10000) / 10000,
      }))
      .sort((a, b) => b.totalTokens - a.totalTokens)

    const daily = [...dailyMap.values()]
      .map(item => ({
        ...item,
        estimatedCostUsd: Math.round(item.estimatedCostUsd * 10000) / 10000,
      }))
      .sort((a, b) => a.date.localeCompare(b.date))

    return {
      rangeDays,
      totals: {
        turns: totalTurns,
        promptTokens: totalPrompt,
        cachedTokens: totalCached,
        completionTokens: totalCompletion,
        totalTokens,
        cacheHitRate: totalPrompt > 0 ? Math.round((totalCached / totalPrompt) * 1000) / 1000 : 0,
        estimatedCostUsd: Math.round(totalCostUsd * 10000) / 10000,
      },
      byModel,
      daily,
      pricingNote: PRICING_DISCLAIMER,
    }
  }
}
