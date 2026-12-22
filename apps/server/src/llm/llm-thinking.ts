import { ThinkingLevel } from '@google/genai'
import type { ThinkingConfig } from '@google/genai'
import type { LlmThinkingLevel } from '@atelier/shared'

export const ALLOWED_THINKING_LEVELS: ReadonlySet<LlmThinkingLevel> = new Set([
  'auto',
  'off',
  'low',
  'medium',
  'high',
  'max',
])

export function parseThinkingLevel(raw: unknown): LlmThinkingLevel {
  return typeof raw === 'string' && ALLOWED_THINKING_LEVELS.has(raw as LlmThinkingLevel)
    ? (raw as LlmThinkingLevel)
    : 'auto'
}

/**
 * Gemini 4 native thinkingConfig mapping (uses thinkingLevel enum only; never legacy thinkingBudget).
 */
export function buildGeminiThinkingConfig(level?: LlmThinkingLevel): ThinkingConfig | undefined {
  if (!level || level === 'auto') return undefined
  switch (level) {
    case 'off':
      return { includeThoughts: false, thinkingLevel: ThinkingLevel.MINIMAL }
    case 'low':
      return { includeThoughts: true, thinkingLevel: ThinkingLevel.LOW }
    case 'medium':
      return { includeThoughts: true, thinkingLevel: ThinkingLevel.MEDIUM }
    case 'high':
      return { includeThoughts: true, thinkingLevel: ThinkingLevel.HIGH }
    case 'max':
      return { includeThoughts: true, thinkingLevel: ThinkingLevel.XHIGH }
    default:
      return undefined
  }
}

/**
 * DeepSeek 4 OpenAI-compatible thinking/reasoning_effort mapping.
 * Official DS4 effort tiers are none / low / high / max, so 'medium' normalizes to 'high'.
 */
export function buildDeepSeekThinkingFields(level?: LlmThinkingLevel): Record<string, unknown> {
  if (!level || level === 'auto') return {}
  if (level === 'off') {
    return { thinking: { type: 'disabled' } }
  }
  const effort = level === 'low' ? 'low' : level === 'max' ? 'max' : 'high'
  return {
    thinking: { type: 'enabled' },
    reasoning_effort: effort,
  }
}

export function isDeepSeekExplicitThinkingEnabled(level?: LlmThinkingLevel): boolean {
  return level === 'low' || level === 'medium' || level === 'high' || level === 'max'
}

export function isThinkingUnsupportedError(errText: string): boolean {
  return /\b(thinking|thinking_level|thinkingLevel|thinkingConfig|reasoning_effort)\b/i.test(errText)
}
