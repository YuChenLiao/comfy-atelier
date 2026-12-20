export type RagSourceType =
  | 'workflow'
  | 'material_entry'
  | 'material_collection'
  | 'asset_recipe'

export type EmbeddingProviderKind =
  | 'local-onnx'
  | 'gemini'
  | 'openai-compat'
  | 'lexical-only'

export type EmbeddingOnnxDtype = 'q8' | 'fp16' | 'fp32' | 'q4'

export type EmbeddingModelState =
  | 'unloaded'
  | 'downloading'
  | 'loading'
  | 'ready'
  | 'degraded'

export interface EmbeddingPublicSettings {
  provider: EmbeddingProviderKind
  model: string
  dtype: EmbeddingOnnxDtype
  hfMirror?: string
  baseUrl?: string
  hasApiKey: boolean
  apiKeyHint?: string
  dimensions: number
}

export interface UpdateEmbeddingSettingsRequest {
  provider?: EmbeddingProviderKind
  model?: string
  dtype?: EmbeddingOnnxDtype
  hfMirror?: string | null
  baseUrl?: string | null
  apiKey?: string | null
}

export type RagSearchMode = 'hybrid' | 'vector' | 'lexical'

export interface RagSearchRequest {
  query: string
  sources?: RagSourceType[]
  pack?: string
  enabledOnly?: boolean
  starredOnly?: boolean
  inputKind?: string
  imageAssetId?: string
  limit?: number
  mode?: RagSearchMode
}

export interface RagSearchHit {
  id: string
  sourceType: RagSourceType
  sourceId: string
  pack: string | null
  title: string
  snippet: string
  score: number
  matchedBy: RagSearchMode
  vectorRank?: number
  lexicalRank?: number
  metadata: Record<string, unknown>
}

export interface RagSearchResponse {
  hits: RagSearchHit[]
  modeUsed: RagSearchMode
  embeddingModel: string | null
  tookMs: number
  degradedReason?: string
}

export type RagSyncScope = 'personal' | 'builtin' | 'all'

export interface RagSyncRequest {
  scope?: RagSyncScope
  vectorize?: boolean
  forceReembed?: boolean
}

export interface RagSyncProgress {
  running: boolean
  phase: 'idle' | 'lexical' | 'vectorizing' | 'cancelling'
  scope?: RagSyncScope
  processed: number
  total: number
  embedded: number
  failed: number
  lastError?: string
  startedAt?: string
  finishedAt?: string
}

export interface RagSourceStats {
  sourceType: RagSourceType
  total: number
  vectorized: number
  currentModelVectorized: number
}

export interface RagStatusResponse {
  pgvector: boolean
  pgTrgm: boolean
  provider: EmbeddingProviderKind
  modelTag: string | null
  modelState: EmbeddingModelState
  downloadProgress?: number
  degradedReason?: string
  totals: {
    chunks: number
    vectorized: number
    currentModelVectorized: number
  }
  bySource: RagSourceStats[]
  sync: RagSyncProgress
}
