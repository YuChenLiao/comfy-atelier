import type { EmbeddingModelState, EmbeddingProviderKind } from '@atelier/shared'

export const CANONICAL_EMBEDDING_DIM = 768

export class EmbeddingDimensionError extends Error {
  constructor(actual: number, expected = CANONICAL_EMBEDDING_DIM) {
    super(`Embedding 维度不匹配：收到 ${actual} 维，当前表结构要求 <= ${expected} 维`)
    this.name = 'EmbeddingDimensionError'
  }
}

export class EmbeddingBusyError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'EmbeddingBusyError'
  }
}

export interface EmbedQueryOptions {
  skipIfLoading?: boolean
  timeoutMs?: number
}

export interface EmbeddingProviderStatus {
  state: EmbeddingModelState
  downloadProgress?: number
  degradedReason?: string
}

export interface EmbeddingProvider {
  readonly kind: EmbeddingProviderKind
  readonly modelTag: string
  readonly supportsImage: boolean
  getState(): EmbeddingProviderStatus
  embedDocuments(texts: string[], signal?: AbortSignal): Promise<number[][]>
  embedQuery(text: string, signal?: AbortSignal): Promise<number[]>
  embedImage?(imageBytes: Buffer, mimeType: string, signal?: AbortSignal): Promise<number[]>
  dispose?(): Promise<void>
}

export function normalizeVectorTo768(
  vec: number[],
  opts?: { allowMrlTruncate?: boolean },
): number[] {
  if (!Array.isArray(vec) || vec.length === 0) {
    throw new Error('Embedding 输出为空向量')
  }
  let working = vec
  if (working.length > CANONICAL_EMBEDDING_DIM) {
    if (!opts?.allowMrlTruncate) {
      throw new EmbeddingDimensionError(working.length, CANONICAL_EMBEDDING_DIM)
    }
    working = working.slice(0, CANONICAL_EMBEDDING_DIM)
  }

  let sumSq = 0
  for (let i = 0; i < working.length; i++) {
    const v = working[i]!
    if (!Number.isFinite(v)) {
      throw new Error('Embedding 输出包含非有限数值')
    }
    sumSq += v * v
  }
  if (sumSq <= 0) {
    throw new Error('Embedding 输出为零向量，无法归一化')
  }
  const invNorm = 1 / Math.sqrt(sumSq)
  const out = new Array<number>(CANONICAL_EMBEDDING_DIM)
  for (let i = 0; i < working.length; i++) {
    out[i] = working[i]! * invNorm
  }
  for (let i = working.length; i < CANONICAL_EMBEDDING_DIM; i++) {
    out[i] = 0
  }
  return out
}

export function formatPgVectorLiteral(vec: number[]): string {
  if (vec.length !== CANONICAL_EMBEDDING_DIM) {
    throw new EmbeddingDimensionError(vec.length, CANONICAL_EMBEDDING_DIM)
  }
  return `[${vec.map(v => Number(v.toFixed(7))).join(',')}]`
}
