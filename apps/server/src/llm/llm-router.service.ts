import { Injectable } from '@nestjs/common'
import type { LlmProviderId, ModelInfo } from '@atelier/shared'
import { SettingsService } from '../settings/settings.service.js'
import { DeepSeekAdapter } from './deepseek.adapter.js'
import { GeminiAdapter } from './gemini.adapter.js'
import type { LlmAdapter, LlmStreamChunk, LlmTurnInput } from './llm.types.js'

@Injectable()
export class LlmRouterService {
  private readonly adapters: Record<LlmProviderId, LlmAdapter> = {
    deepseek: new DeepSeekAdapter(),
    gemini: new GeminiAdapter(),
  }

  constructor(private readonly settings: SettingsService) {}

  async listModels(provider?: LlmProviderId): Promise<ModelInfo[]> {
    const cfg = await this.settings.resolve()
    const targets: LlmProviderId[] = provider ? [provider] : ['deepseek', 'gemini']
    const results = await Promise.all(
      targets.map(async id => {
        if (id === 'deepseek') return this.adapters.deepseek.listModels(cfg.deepseekApiKey, cfg.deepseekBaseUrl)
        return this.adapters.gemini.listModels(cfg.geminiApiKey)
      }),
    )
    return results.flat()
  }

  async *streamTurn(
    provider: LlmProviderId,
    input: Omit<LlmTurnInput, 'apiKey' | 'baseUrl'>,
  ): AsyncGenerator<LlmStreamChunk> {
    const cfg = await this.settings.resolve()
    const adapter = this.adapters[provider]
    if (!adapter) throw new Error(`不支持的 Provider：${provider}`)
    const apiKey = provider === 'gemini' ? cfg.geminiApiKey : cfg.deepseekApiKey
    const baseUrl = provider === 'deepseek' ? cfg.deepseekBaseUrl : undefined
    yield* adapter.streamTurn({ ...input, apiKey, baseUrl })
  }
}
