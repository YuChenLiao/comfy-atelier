import { GoogleGenAI } from '@google/genai'
import type { EmbeddingModelState } from '@atelier/shared'
import {
  CANONICAL_EMBEDDING_DIM,
  normalizeVectorTo768,
} from './embedding.types.js'
import type { EmbeddingProvider, EmbeddingProviderStatus } from './embedding.types.js'

function normalizeGeminiBaseUrl(raw?: string): string | undefined {
  const trimmed = raw?.trim().replace(/\/+$/, '')
  if (!trimmed) return undefined
  if (trimmed === 'https://generativelanguage.googleapis.com') return undefined
  return trimmed.replace(/\/(v1beta|v1)$/i, '')
}

export class GeminiEmbedder implements EmbeddingProvider {
  readonly kind = 'gemini' as const
  readonly modelTag: string
  readonly supportsImage: boolean

  private readonly ai: GoogleGenAI
  private state: EmbeddingModelState = 'ready'
  private degradedReason?: string

  constructor(
    apiKey: string,
    private readonly modelId: string = 'gemini-embedding-001',
    baseUrl?: string,
  ) {
    const customBase = normalizeGeminiBaseUrl(baseUrl)
    this.ai = new GoogleGenAI({
      apiKey,
      ...(customBase ? { httpOptions: { baseUrl: customBase } } : {}),
    })
    this.modelTag = `gemini:${modelId}:d${CANONICAL_EMBEDDING_DIM}`
    this.supportsImage = /embedding-2|multimodal/i.test(modelId)
  }

  getState(): EmbeddingProviderStatus {
    return {
      state: this.state,
      degradedReason: this.degradedReason,
    }
  }

  async embedDocuments(texts: string[], signal?: AbortSignal): Promise<number[][]> {
    if (texts.length === 0) return []
    if (signal?.aborted) throw new Error('Embedding 已中止')
    try {
      const res = await this.ai.models.embedContent({
        model: this.modelId,
        contents: texts,
        config: {
          taskType: 'RETRIEVAL_DOCUMENT',
          outputDimensionality: CANONICAL_EMBEDDING_DIM,
        },
      })
      const list = res.embeddings ?? []
      if (list.length !== texts.length) {
        throw new Error(`Gemini Embedding 返回数量不匹配：期望 ${texts.length}，实际 ${list.length}`)
      }
      this.state = 'ready'
      this.degradedReason = undefined
      return list.map(item => normalizeVectorTo768(item.values ?? [], { allowMrlTruncate: true }))
    } catch (err) {
      this.state = 'degraded'
      this.degradedReason = err instanceof Error ? err.message : String(err)
      throw err
    }
  }

  async embedQuery(text: string, signal?: AbortSignal): Promise<number[]> {
    if (signal?.aborted) throw new Error('Embedding 已中止')
    try {
      const res = await this.ai.models.embedContent({
        model: this.modelId,
        contents: text,
        config: {
          taskType: 'RETRIEVAL_QUERY',
          outputDimensionality: CANONICAL_EMBEDDING_DIM,
        },
      })
      const values = res.embeddings?.[0]?.values
      if (!values || values.length === 0) {
        throw new Error('Gemini Embedding 未返回有效向量')
      }
      this.state = 'ready'
      this.degradedReason = undefined
      return normalizeVectorTo768(values, { allowMrlTruncate: true })
    } catch (err) {
      this.state = 'degraded'
      this.degradedReason = err instanceof Error ? err.message : String(err)
      throw err
    }
  }

  async embedImage(imageBytes: Buffer, mimeType: string, signal?: AbortSignal): Promise<number[]> {
    if (signal?.aborted) throw new Error('Embedding 已中止')
    try {
      const res = await this.ai.models.embedContent({
        model: this.modelId,
        contents: [
          {
            inlineData: {
              data: imageBytes.toString('base64'),
              mimeType,
            },
          },
        ],
        config: {
          taskType: 'RETRIEVAL_QUERY',
          outputDimensionality: CANONICAL_EMBEDDING_DIM,
        },
      })
      const values = res.embeddings?.[0]?.values
      if (!values || values.length === 0) {
        throw new Error('Gemini 图片 Embedding 未返回有效向量')
      }
      this.state = 'ready'
      this.degradedReason = undefined
      return normalizeVectorTo768(values, { allowMrlTruncate: true })
    } catch (err) {
      this.state = 'degraded'
      this.degradedReason = err instanceof Error ? err.message : String(err)
      throw err
    }
  }
}
