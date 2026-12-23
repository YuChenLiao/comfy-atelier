import { Inject, Injectable } from '@nestjs/common'
import type { DiscoverModelsInput, DiscoverModelsResult, LlmProviderId, ModelInfo } from '@atelier/shared'
import { SettingsService } from '../settings/settings.service.js'
import { DeepSeekAdapter } from './deepseek.adapter.js'
import { GeminiAdapter } from './gemini.adapter.js'
import { assertCredentialUrlBinding, isLoopbackBaseUrl, normalizeBaseUrl } from '../llm-target.js'
import type { LlmAdapter, LlmStreamChunk, LlmTurnInput } from './llm.types.js'

@Injectable()
export class LlmRouterService {
  private readonly adapters: Record<LlmProviderId, LlmAdapter> = {
    deepseek: new DeepSeekAdapter(),
    gemini: new GeminiAdapter(),
  }

  constructor(@Inject(SettingsService) private readonly settings: SettingsService) {}

  async listModels(provider?: LlmProviderId): Promise<ModelInfo[]> {
    const cfg = await this.settings.resolve()
    const targets: LlmProviderId[] = provider ? [provider] : ['deepseek', 'gemini']
    const results = await Promise.all(
      targets.map(async id => {
        if (id === 'deepseek') return this.adapters.deepseek.listModels(cfg.deepseekApiKey, cfg.deepseekBaseUrl)
        return this.adapters.gemini.listModels(cfg.geminiApiKey, cfg.geminiBaseUrl)
      }),
    )
    return results.flat()
  }

  async discoverModels(input: DiscoverModelsInput): Promise<DiscoverModelsResult> {
    const cfg = await this.settings.resolve()
    const provider: LlmProviderId = input.provider === 'gemini' ? 'gemini' : 'deepseek'
    const adapter = this.adapters[provider]
    let savedKey = provider === 'gemini' ? cfg.geminiApiKey : cfg.deepseekApiKey
    let savedUrl = provider === 'gemini' ? cfg.geminiBaseUrl : cfg.deepseekBaseUrl
    if (provider === 'deepseek' && typeof input.profileId === 'string' && input.profileId.trim() !== '') {
      const matched = cfg.openaiProfiles.find(p => p.id === input.profileId!.trim())
      savedKey = matched?.apiKey ?? ''
      savedUrl = matched?.baseUrl ?? ''
    }
    let baseUrl: string
    let canonicalSavedUrl = ''
    try {
      canonicalSavedUrl = savedUrl ? normalizeBaseUrl(savedUrl) : ''
      baseUrl = input.baseUrl?.trim() ? normalizeBaseUrl(input.baseUrl) : canonicalSavedUrl
      if (!baseUrl) return { ok: false, models: [], error: 'Base URL 不能为空' }
    } catch (err) {
      return { ok: false, models: [], error: err instanceof Error ? err.message : String(err) }
    }

    const draftKey = input.apiKey?.trim() ?? ''
    const allowKeylessLoopback = provider === 'deepseek' && isLoopbackBaseUrl(baseUrl)
    try {
      assertCredentialUrlBinding({
        hasSavedKey: savedKey !== '',
        savedUrl: canonicalSavedUrl,
        nextUrl: baseUrl,
        providedKey: draftKey,
        allowEmptyKey: Boolean(input.allowNoKey && allowKeylessLoopback),
        errorMessage: '更换 Base URL 时必须重新输入 API Key。',
      })
    } catch (err) {
      return { ok: false, models: [], error: err instanceof Error ? err.message : String(err) }
    }
    const canReuseSavedKey = savedKey !== '' && baseUrl === canonicalSavedUrl
    const apiKey = draftKey || (canReuseSavedKey ? savedKey : '')
    if (apiKey === '' && !allowKeylessLoopback) return { ok: false, models: [], error: '请先填写 API Key' }
    return adapter.discoverModels(apiKey, baseUrl)
  }

  async *streamTurn(
    provider: LlmProviderId,
    input: Omit<LlmTurnInput, 'apiKey' | 'baseUrl'>,
  ): AsyncGenerator<LlmStreamChunk> {
    const cfg = await this.settings.resolve()
    const adapter = this.adapters[provider]
    if (!adapter) throw new Error(`不支持的 Provider：${provider}`)
    const apiKey = provider === 'gemini' ? cfg.geminiApiKey : cfg.deepseekApiKey
    const baseUrl = provider === 'gemini' ? cfg.geminiBaseUrl : cfg.deepseekBaseUrl
    yield* adapter.streamTurn({ ...input, apiKey, baseUrl })
  }
}
