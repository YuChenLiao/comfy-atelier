import { Inject, Injectable, Logger } from '@nestjs/common'
import type { OnModuleDestroy } from '@nestjs/common'
import type { EmbeddingModelState, EmbeddingProviderKind } from '@atelier/shared'
import { SettingsService } from '../../settings/settings.service.js'
import type { ResolvedEmbeddingSettings } from '../../settings/settings.service.js'
import type { EmbeddingProvider } from './embedding.types.js'
import { GeminiEmbedder } from './gemini.embedder.js'
import { LocalOnnxEmbedder } from './local-onnx.embedder.js'
import { OpenAiCompatEmbedder } from './openai-compat.embedder.js'

export interface EmbeddingServiceStatus {
  provider: EmbeddingProviderKind
  modelTag: string | null
  modelState: EmbeddingModelState
  downloadProgress?: number
  degradedReason?: string
  supportsImage: boolean
}

function configFingerprint(cfg: ResolvedEmbeddingSettings): string {
  return JSON.stringify([
    cfg.provider,
    cfg.model,
    cfg.dtype,
    cfg.hfMirror,
    cfg.baseUrl,
    cfg.apiKey,
    cfg.geminiApiKey,
    cfg.geminiBaseUrl,
  ])
}

@Injectable()
export class EmbeddingService implements OnModuleDestroy {
  private readonly logger = new Logger(EmbeddingService.name)
  private cachedFingerprint = ''
  private cachedProvider: EmbeddingProvider | null = null
  private overrideProvider: EmbeddingProvider | null = null
  private lastDegradedReason?: string

  constructor(
    @Inject(SettingsService) private readonly settings: SettingsService,
  ) {}

  /** 供离线单元测试与 Eval CLI 注入确定性 Provider，避免加载原生 ONNX 或发起外网请求。 */
  setOverrideProvider(provider: EmbeddingProvider | null): void {
    this.overrideProvider = provider
    this.lastDegradedReason = undefined
  }

  async onModuleDestroy(): Promise<void> {
    if (this.cachedProvider?.dispose) {
      await this.cachedProvider.dispose().catch(() => {})
    }
    this.cachedProvider = null
  }

  private async resolveProvider(): Promise<{
    provider: EmbeddingProvider | null
    kind: EmbeddingProviderKind
    degradedReason?: string
  }> {
    if (this.overrideProvider) {
      return {
        provider: this.overrideProvider,
        kind: this.overrideProvider.kind,
      }
    }

    const cfg = await this.settings.resolveEmbedding()
    if (cfg.provider === 'lexical-only') {
      return { provider: null, kind: 'lexical-only' }
    }

    const fp = configFingerprint(cfg)
    if (fp === this.cachedFingerprint && this.cachedProvider) {
      return { provider: this.cachedProvider, kind: cfg.provider }
    }

    if (this.cachedProvider?.dispose) {
      await this.cachedProvider.dispose().catch(() => {})
    }
    this.cachedProvider = null
    this.cachedFingerprint = fp

    try {
      if (cfg.provider === 'local-onnx') {
        const model = cfg.model || 'Xenova/bge-base-zh-v1.5'
        this.cachedProvider = new LocalOnnxEmbedder(model, cfg.dtype, cfg.hfMirror)
      } else if (cfg.provider === 'gemini') {
        if (!cfg.geminiApiKey) {
          return { provider: null, kind: 'gemini', degradedReason: '未配置 Gemini API Key，已降级为词法检索' }
        }
        this.cachedProvider = new GeminiEmbedder(
          cfg.geminiApiKey,
          cfg.model || 'gemini-embedding-001',
          cfg.geminiBaseUrl,
        )
      } else if (cfg.provider === 'openai-compat') {
        if (!cfg.baseUrl || !cfg.apiKey) {
          return {
            provider: null,
            kind: 'openai-compat',
            degradedReason: '未配置 OpenAI 兼容 Embedding Base URL 或 API Key，已降级为词法检索',
          }
        }
        this.cachedProvider = new OpenAiCompatEmbedder(
          cfg.baseUrl,
          cfg.apiKey,
          cfg.model || 'text-embedding-3-small',
        )
      }
      this.lastDegradedReason = undefined
      return { provider: this.cachedProvider, kind: cfg.provider }
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err)
      this.lastDegradedReason = msg
      this.logger.warn(`Embedding Provider 初始化失败，降级词法检索: ${msg}`)
      return { provider: null, kind: cfg.provider, degradedReason: msg }
    }
  }

  async getCurrentModelTag(): Promise<string | null> {
    const { provider } = await this.resolveProvider()
    return provider ? provider.modelTag : null
  }

  async getStatus(): Promise<EmbeddingServiceStatus> {
    const { provider, kind, degradedReason } = await this.resolveProvider()
    if (!provider) {
      return {
        provider: kind,
        modelTag: null,
        modelState: kind === 'lexical-only' ? 'unloaded' : 'degraded',
        degradedReason: degradedReason ?? this.lastDegradedReason,
        supportsImage: false,
      }
    }
    const st = provider.getState()
    return {
      provider: provider.kind,
      modelTag: provider.modelTag,
      modelState: st.state,
      downloadProgress: st.downloadProgress,
      degradedReason: st.degradedReason ?? this.lastDegradedReason,
      supportsImage: provider.supportsImage,
    }
  }

  async embedDocuments(
    texts: string[],
    signal?: AbortSignal,
  ): Promise<{ vectors: number[][]; modelTag: string } | null> {
    const { provider } = await this.resolveProvider()
    if (!provider) return null
    try {
      const vectors = await provider.embedDocuments(texts, signal)
      this.lastDegradedReason = undefined
      return { vectors, modelTag: provider.modelTag }
    } catch (err) {
      this.lastDegradedReason = err instanceof Error ? err.message : String(err)
      throw err
    }
  }

  async embedQuery(
    text: string,
    signal?: AbortSignal,
  ): Promise<{ vector: number[]; modelTag: string } | null> {
    const { provider } = await this.resolveProvider()
    if (!provider) return null
    try {
      const vector = await provider.embedQuery(text, signal)
      this.lastDegradedReason = undefined
      return { vector, modelTag: provider.modelTag }
    } catch (err) {
      this.lastDegradedReason = err instanceof Error ? err.message : String(err)
      throw err
    }
  }

  async embedImage(
    imageBytes: Buffer,
    mimeType: string,
    signal?: AbortSignal,
  ): Promise<{ vector: number[]; modelTag: string } | null> {
    const { provider } = await this.resolveProvider()
    if (!provider || !provider.supportsImage || !provider.embedImage) return null
    const vector = await provider.embedImage(imageBytes, mimeType, signal)
    return { vector, modelTag: provider.modelTag }
  }
}
