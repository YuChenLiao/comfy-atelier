interface ModelPricing {
  /** USD per 1M uncached input tokens */
  inputPerMillion: number
  /** USD per 1M cached input tokens */
  cachedInputPerMillion: number
  /** USD per 1M output tokens */
  outputPerMillion: number
}

const DEFAULT_DEEPSEEK_PRICING: ModelPricing = {
  inputPerMillion: 0.27,
  cachedInputPerMillion: 0.07,
  outputPerMillion: 1.10,
}

const DEFAULT_GEMINI_PRICING: ModelPricing = {
  inputPerMillion: 1.25,
  cachedInputPerMillion: 0.31,
  outputPerMillion: 5.0,
}

const MODEL_PRICING_RULES: Array<{ match: RegExp; pricing: ModelPricing }> = [
  { match: /deepseek.*reasoner|deepseek.*r1/i, pricing: { inputPerMillion: 0.55, cachedInputPerMillion: 0.14, outputPerMillion: 2.19 } },
  { match: /deepseek.*flash|deepseek.*lite/i, pricing: { inputPerMillion: 0.14, cachedInputPerMillion: 0.035, outputPerMillion: 0.55 } },
  { match: /deepseek/i, pricing: DEFAULT_DEEPSEEK_PRICING },
  { match: /gemini.*flash/i, pricing: { inputPerMillion: 0.30, cachedInputPerMillion: 0.075, outputPerMillion: 2.50 } },
  { match: /gemini.*pro|gemini.*neon|gemini.*carbon|gemini.*hydrogen/i, pricing: DEFAULT_GEMINI_PRICING },
  { match: /gemini/i, pricing: DEFAULT_GEMINI_PRICING },
]

export function resolveModelPricing(provider: string, model: string): ModelPricing {
  const cleanModel = model.trim()
  for (const rule of MODEL_PRICING_RULES) {
    if (rule.match.test(cleanModel)) return rule.pricing
  }
  return provider === 'gemini' ? DEFAULT_GEMINI_PRICING : DEFAULT_DEEPSEEK_PRICING
}

export function estimateUsageCostUsd(
  provider: string,
  model: string,
  promptTokens: number,
  cachedTokens: number,
  completionTokens: number,
): number {
  const pricing = resolveModelPricing(provider, model)
  const safePrompt = Math.max(0, promptTokens)
  const safeCached = Math.max(0, Math.min(safePrompt, cachedTokens))
  const uncachedPrompt = safePrompt - safeCached
  const safeCompletion = Math.max(0, completionTokens)
  return (
    (uncachedPrompt / 1_000_000) * pricing.inputPerMillion
    + (safeCached / 1_000_000) * pricing.cachedInputPerMillion
    + (safeCompletion / 1_000_000) * pricing.outputPerMillion
  )
}
