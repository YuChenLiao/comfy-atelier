import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { Logger } from '@nestjs/common'
import type { EmbeddingModelState, EmbeddingOnnxDtype } from '@atelier/shared'
import {
  CANONICAL_EMBEDDING_DIM,
  normalizeVectorTo768,
} from './embedding.types.js'
import type { EmbeddingProvider, EmbeddingProviderStatus } from './embedding.types.js'

const BGE_ZH_QUERY_PREFIX = '为这个句子生成表示以用于检索相关文章：'

interface ExtractorCallable {
  (
    input: string | string[],
    options?: { pooling?: 'mean' | 'cls' | 'none'; normalize?: boolean },
  ): Promise<{ tolist: () => unknown }>
  dispose?: () => Promise<void>
}

function resolveDefaultModelCacheDir(): string {
  const custom = process.env.ATELIER_MODEL_CACHE_DIR?.trim()
  if (custom) return path.resolve(custom)
  const here = path.dirname(fileURLToPath(import.meta.url))
  const repoRoot = path.resolve(here, '..', '..', '..', '..', '..')
  return path.join(repoRoot, 'data', 'models')
}

function shouldPrependBgeZhPrefix(modelId: string): boolean {
  const lower = modelId.toLowerCase()
  return lower.includes('bge') && lower.includes('zh')
}

export class LocalOnnxEmbedder implements EmbeddingProvider {
  readonly kind = 'local-onnx' as const
  readonly modelTag: string
  readonly supportsImage = false

  private readonly logger = new Logger(LocalOnnxEmbedder.name)
  private extractor: ExtractorCallable | null = null
  private initPromise: Promise<ExtractorCallable> | null = null
  private disposed = false
  private state: EmbeddingModelState = 'unloaded'
  private downloadProgress?: number
  private degradedReason?: string

  constructor(
    private readonly modelId: string,
    private readonly dtype: EmbeddingOnnxDtype = 'q8',
    private readonly hfMirror?: string,
  ) {
    this.modelTag = `local-onnx:${modelId}:${dtype}:d${CANONICAL_EMBEDDING_DIM}`
  }

  getState(): EmbeddingProviderStatus {
    return {
      state: this.state,
      downloadProgress: this.downloadProgress,
      degradedReason: this.degradedReason,
    }
  }

  private async ensureExtractor(signal?: AbortSignal): Promise<ExtractorCallable> {
    if (this.disposed) throw new Error('Embedding 实例已释放')
    if (signal?.aborted) throw new Error('Embedding 已中止')
    if (this.extractor) return this.extractor
    if (this.initPromise) return this.initPromise

    this.initPromise = (async () => {
      try {
        this.state = 'loading'
        this.degradedReason = undefined
        const cacheDir = resolveDefaultModelCacheDir()
        fs.mkdirSync(cacheDir, { recursive: true })

        const transformers = await import('@huggingface/transformers')
        transformers.env.cacheDir = cacheDir
        transformers.env.allowLocalModels = true
        transformers.env.allowRemoteModels = true

        const mirror = this.hfMirror?.trim() || process.env.HF_ENDPOINT?.trim()
        transformers.env.remoteHost = mirror
          ? (mirror.endsWith('/') ? mirror : `${mirror}/`)
          : 'https://huggingface.co/'

        const createPipeline = transformers.pipeline as unknown as (
          task: 'feature-extraction',
          model: string,
          options: Record<string, unknown>,
        ) => Promise<ExtractorCallable>

        const extractor = await createPipeline('feature-extraction', this.modelId, {
          dtype: this.dtype,
          device: 'cpu',
          progress_callback: (info: { status?: string; progress?: number }) => {
            if (this.disposed) return
            if (info?.status === 'progress' && typeof info.progress === 'number') {
              this.state = 'downloading'
              this.downloadProgress = Math.max(0, Math.min(100, Math.round(info.progress)))
            } else if (info?.status === 'initiate' || info?.status === 'download') {
              this.state = 'downloading'
            }
          },
        })

        if (this.disposed) {
          await extractor.dispose?.().catch(() => {})
          throw new Error('Embedding 实例已释放')
        }

        this.extractor = extractor
        this.state = 'ready'
        this.downloadProgress = 100
        this.logger.log(`本地 ONNX Embedding 模型就绪：${this.modelTag}（缓存：${cacheDir}）`)
        return extractor
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err)
        if (!this.disposed) {
          this.state = 'degraded'
          this.degradedReason = msg
        }
        this.initPromise = null
        throw err
      }
    })()

    return this.initPromise
  }

  async embedDocuments(texts: string[], signal?: AbortSignal): Promise<number[][]> {
    if (texts.length === 0) return []
    const extractor = await this.ensureExtractor(signal)
    if (signal?.aborted) throw new Error('Embedding 已中止')
    const tensor = await extractor(texts, { pooling: 'mean', normalize: true })
    const raw = tensor.tolist()
    if (!Array.isArray(raw)) {
      throw new Error('ONNX feature-extraction 返回了非数组张量')
    }
    const rows: number[][] = Array.isArray(raw[0])
      ? (raw as number[][])
      : [raw as number[]]
    return rows.map(row => normalizeVectorTo768(row))
  }

  async embedQuery(text: string, signal?: AbortSignal): Promise<number[]> {
    const queryText = shouldPrependBgeZhPrefix(this.modelId)
      ? `${BGE_ZH_QUERY_PREFIX}${text}`
      : text
    const [vec] = await this.embedDocuments([queryText], signal)
    if (!vec) throw new Error('ONNX 查询向量生成失败')
    return vec
  }

  async dispose(): Promise<void> {
    this.disposed = true
    const current = this.extractor
    this.extractor = null
    this.initPromise = null
    this.state = 'unloaded'
    if (current?.dispose) {
      await current.dispose().catch(() => {})
    }
  }
}
