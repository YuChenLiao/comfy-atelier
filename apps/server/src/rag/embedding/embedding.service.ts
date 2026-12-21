import { Inject, Injectable, Logger } from '@nestjs/common'
import type { BeforeApplicationShutdown } from '@nestjs/common'
import type { EmbeddingModelState, EmbeddingProviderKind } from '@atelier/shared'
import { SettingsService } from '../../settings/settings.service.js'
import type { ResolvedEmbeddingSettings } from '../../settings/settings.service.js'
import { EmbeddingBusyError } from './embedding.types.js'
import type { EmbeddingProvider, EmbedQueryOptions } from './embedding.types.js'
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
export class EmbeddingService implements BeforeApplicationShutdown {
  private readonly logger = new Logger(EmbeddingService.name)
  private cachedFingerprint = ''
  private cachedProvider: EmbeddingProvider | null = null
  private overrideProvider: EmbeddingProvider | null = null
  private lastDegradedReason?: string
  private activeQueryCount = 0
  private readonly idleWaiters = new Set<() => void>()

  constructor(
    @Inject(SettingsService) private readonly settings: SettingsService,
  ) {}

  /** 供后台批向量化调用：若有前台检索正在算查询向量，让出当前批次直至查询结束。 */
  waitForQueryIdle(signal?: AbortSignal): Promise<void> {
    if (this.activeQueryCount === 0 || signal?.aborted) {
      return Promise.resolve()
    }
    return new Promise<void>(resolve => {
      const done = () => {
        this.idleWaiters.delete(done)
        signal?.removeEventListener('abort', done)
        resolve()
      }
      this.idleWaiters.add(done)
      signal?.addEventListener('abort', done, { once: true })
    })
  }

  private async runWithQuerySlot<T>(fn: () => Promise<T>): Promise<T> {
    this.activeQueryCount += 1
    try {
      return await fn()
    } finally {
      this.activeQueryCount = Math.max(0, this.activeQueryCount - 1)
      if (this.activeQueryCount === 0 && this.idleWaiters.size > 0) {
        for (const wake of [...this.idleWaiters]) wake()
      }
    }
  }

  /** 供离线单元测试与 Eval CLI 注入确定性 Provider，避免加载原生 ONNX 或发起外网请求。 */
  setOverrideProvider(provider: EmbeddingProvider | null): void {
    this.overrideProvider = provider
    this.lastDegradedReason = undefined
  }

  async beforeApplicationShutdown(): Promise<void> {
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
    opts?: EmbedQueryOptions,
  ): Promise<{ vector: number[]; modelTag: string } | null> {
    const { provider } = await this.resolveProvider()
    if (!provider) return null

    if (opts?.skipIfLoading && provider.kind === 'local-onnx') {
      const st = provider.getState().state
      if (st === 'downloading' || st === 'loading') {
        throw new EmbeddingBusyError('本地向量模型正在下载/加载中，本次已自动使用词法检索')
      }
    }

    return this.runWithQuerySlot(async () => {
      const timeoutMs = opts?.timeoutMs
      let timer: ReturnType<typeof setTimeout> | undefined
      let childController: AbortController | undefined
      const onOuterAbort = () => childController?.abort()

      try {
        let vector: number[]
        if (timeoutMs && timeoutMs > 0) {
          childController = new AbortController()
          if (signal?.aborted) childController.abort()
          else signal?.addEventListener('abort', onOuterAbort, { once: true })

          const queryPromise = provider.embedQuery(text, childController.signal)
          // Suppress late rejection if timeout wins the race
          void queryPromise.catch(() => {})

          vector = await Promise.race([
            queryPromise,
            new Promise<never>((_, reject) => {
              timer = setTimeout(() => {
                childController?.abort()
                reject(new EmbeddingBusyError('向量查询超时（后台计算繁忙），本次已自动使用词法检索'))
              }, timeoutMs)
            }),
          ])
        } else {
          vector = await provider.embedQuery(text, signal)
        }
        this.lastDegradedReason = undefined
        return { vector, modelTag: provider.modelTag }
      } catch (err) {
        if (!(err instanceof EmbeddingBusyError)) {
          this.lastDegradedReason = err instanceof Error ? err.message : String(err)
        }
        throw err
      } finally {
        if (timer) clearTimeout(timer)
        if (childController) signal?.removeEventListener('abort', onOuterAbort)
      }
    })
  }

  async embedImage(
    imageBytes: Buffer,
    mimeType: string,
    signal?: AbortSignal,
  ): Promise<{ vector: number[]; modelTag: string } | null> {
    const { provider } = await this.resolveProvider()
    if (!provider || !provider.supportsImage || !provider.embedImage) return null
    return this.runWithQuerySlot(async () => {
      const vector = await provider.embedImage!(imageBytes, mimeType, signal)
      return { vector, modelTag: provider.modelTag }
    })
  }
}
