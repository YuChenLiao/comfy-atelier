import type { EmbeddingModelState } from '@atelier/shared'
import { normalizeBaseUrl } from '../../llm/llm-target.js'
import {
  CANONICAL_EMBEDDING_DIM,
  normalizeVectorTo768,
} from './embedding.types.js'
import type { EmbeddingProvider, EmbeddingProviderStatus } from './embedding.types.js'

interface OpenAiEmbeddingResponse {
  data?: Array<{ index?: number; embedding?: number[] }>
  error?: { message?: string }
}

export class OpenAiCompatEmbedder implements EmbeddingProvider {
  readonly kind = 'openai-compat' as const
  readonly modelTag: string
  readonly supportsImage = false

  private readonly normalizedBaseUrl: string
  private state: EmbeddingModelState = 'ready'
  private degradedReason?: string

  constructor(
    baseUrl: string,
    private readonly apiKey: string,
    private readonly modelId: string = 'text-embedding-3-small',
  ) {
    this.normalizedBaseUrl = normalizeBaseUrl(baseUrl)
    this.modelTag = `openai-compat:${modelId}:d${CANONICAL_EMBEDDING_DIM}`
  }

  getState(): EmbeddingProviderStatus {
    return {
      state: this.state,
      degradedReason: this.degradedReason,
    }
  }

  private async request(input: string[], signal?: AbortSignal): Promise<number[][]> {
    if (input.length === 0) return []
    const controller = new AbortController()
    const timer = setTimeout(() => controller.abort(), 30_000)
    const onAbort = () => controller.abort()
    signal?.addEventListener('abort', onAbort, { once: true })

    try {
      const endpoint = this.normalizedBaseUrl.endsWith('/v1')
        ? `${this.normalizedBaseUrl}/embeddings`
        : `${this.normalizedBaseUrl}/v1/embeddings`

      const res = await fetch(endpoint, {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          authorization: `Bearer ${this.apiKey}`,
        },
        body: JSON.stringify({
          model: this.modelId,
          input,
          dimensions: CANONICAL_EMBEDDING_DIM,
        }),
        signal: controller.signal,
      })

      const body = (await res.json().catch(() => ({}))) as OpenAiEmbeddingResponse
      if (!res.ok) {
        const errMsg = body.error?.message || `HTTP ${res.status}`
        throw new Error(`OpenAI 兼容 Embedding 请求失败：${errMsg}`)
      }
      const items = [...(body.data ?? [])].sort((a, b) => (a.index ?? 0) - (b.index ?? 0))
      if (items.length !== input.length) {
        throw new Error(`Embedding 返回数量不匹配：期望 ${input.length}，实际 ${items.length}`)
      }
      this.state = 'ready'
      this.degradedReason = undefined
      return items.map(item => normalizeVectorTo768(item.embedding ?? []))
    } catch (err) {
      this.state = 'degraded'
      this.degradedReason = err instanceof Error ? err.message : String(err)
      throw err
    } finally {
      clearTimeout(timer)
      signal?.removeEventListener('abort', onAbort)
    }
  }

  async embedDocuments(texts: string[], signal?: AbortSignal): Promise<number[][]> {
    return this.request(texts, signal)
  }

  async embedQuery(text: string, signal?: AbortSignal): Promise<number[]> {
    const [vec] = await this.request([text], signal)
    if (!vec) throw new Error('OpenAI 兼容查询向量生成失败')
    return vec
  }
}
