import type { ContextBreakdownDto, ContextBreakdownSegmentDto, ContextCompactionSummary, MessageDto } from '@atelier/shared'

function estimateTextTokens(text: string): number {
  if (!text) return 0
  // Rough CJK + ASCII heuristic (~2 chars/token for CJK, ~4 chars/token for Latin)
  let cjk = 0
  for (let i = 0; i < text.length; i += 1) {
    if (text.charCodeAt(i) > 0x2e80) cjk += 1
  }
  const latin = text.length - cjk
  return Math.max(1, Math.round(cjk / 1.8 + latin / 3.8))
}

function safeJsonTokens(val: unknown): number {
  if (val === undefined || val === null) return 0
  try {
    return estimateTextTokens(JSON.stringify(val))
  } catch {
    return 0
  }
}

export function buildContextBreakdown(opts: {
  messages: readonly MessageDto[]
  latestPromptTokens: number
  compactedCount: number
  compactSummary?: ContextCompactionSummary | null
  budgetTokens: number
}): ContextBreakdownDto {
  const { messages, latestPromptTokens, compactedCount, compactSummary, budgetTokens } = opts
  const safeBudget = Math.max(16_000, budgetTokens)

  // Baseline system prompt + tool schema estimate
  let systemRaw = 1800
  const summaryRaw = compactSummary?.summary ? estimateTextTokens(compactSummary.summary) : 0
  let historyRaw = 0
  let toolsRaw = 0
  let mediaRaw = 0
  let mediaCount = 0
  let toolCount = 0
  let cachedTokens = 0
  for (const msg of messages) {
    if (msg.tokenUsage?.cachedTokens) {
      cachedTokens += msg.tokenUsage.cachedTokens
    }
  }

  // Only count uncompacted active messages so already-compacted history isn't double-counted with summaryRaw
  const activeMessages = compactedCount > 0
    ? messages.slice(Math.min(compactedCount, messages.length))
    : messages

  for (const msg of activeMessages) {
    for (const part of msg.parts) {
      if (part.type === 'text' || part.type === 'notice' || part.type === 'reasoning') {
        historyRaw += estimateTextTokens(part.text)
      } else if (part.type === 'skill_invoke') {
        systemRaw += estimateTextTokens(part.body)
      } else if (part.type === 'tool_call') {
        toolCount += 1
        toolsRaw += 32 + safeJsonTokens(part.args)
      } else if (part.type === 'tool_result') {
        toolCount += 1
        toolsRaw += 24 + safeJsonTokens(part.result)
      } else if (part.type === 'image' || part.type === 'asset_ref' || part.type === 'material_ref' || part.type === 'region_edit') {
        mediaCount += 1
        // Vision token overhead per attached image/ref
        mediaRaw += 850
      }
    }
  }

  const rawSum = systemRaw + summaryRaw + historyRaw + toolsRaw + mediaRaw
  const targetTotal = latestPromptTokens > 0 ? latestPromptTokens : rawSum
  const scale = rawSum > 0 && targetTotal > 0 ? targetTotal / rawSum : 1

  const scaled = (n: number): number => (n > 0 ? Math.max(1, Math.round(n * scale)) : 0)
  const segmentsRaw: Array<{ id: ContextBreakdownSegmentDto['id']; label: string; tokens: number; detail: string }> = [
    { id: 'system', label: '系统提示与技能', tokens: scaled(systemRaw), detail: '底层原则、创作模式与工具定义' },
    { id: 'history', label: '对话文本与思考', tokens: scaled(historyRaw), detail: `${activeMessages.length} 条活跃消息` },
    { id: 'tools', label: '工具调用与返回', tokens: scaled(toolsRaw), detail: `${toolCount} 次工具交互` },
    { id: 'media', label: '图片与素材引用', tokens: scaled(mediaRaw), detail: `${mediaCount} 项视觉/媒体上下文` },
    { id: 'summary', label: '压缩摘要', tokens: scaled(summaryRaw), detail: compactedCount > 0 ? `已压缩早期 ${compactedCount} 条` : '尚未压缩' },
  ]

  const totalEstimated = segmentsRaw.reduce((acc, s) => acc + s.tokens, 0)
  const denom = Math.max(1, totalEstimated)
  const segments: ContextBreakdownSegmentDto[] = segmentsRaw
    .filter(s => s.tokens > 0 || s.id === 'system' || s.id === 'history')
    .map(s => ({
      id: s.id,
      label: s.label,
      estimatedTokens: s.tokens,
      ratio: Math.round((s.tokens / denom) * 1000) / 1000,
      detail: s.detail,
    }))

  const effectiveTokens = latestPromptTokens > 0 ? latestPromptTokens : totalEstimated
  return {
    totalEstimatedTokens: totalEstimated,
    latestPromptTokens,
    cachedTokens,
    budgetTokens: safeBudget,
    usageRatio: Math.min(1, Math.round((effectiveTokens / safeBudget) * 1000) / 1000),
    compactedCount,
    messageCount: messages.length,
    segments,
  }
}
