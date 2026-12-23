import type { AgentPermissionSettings, ApprovalMode } from './interactions.js'
import type { EmbeddingPublicSettings, UpdateEmbeddingSettingsRequest } from './rag.js'

export type AutoCompactMode = 'suggest' | 'auto'

export type CloudProviderId = 'comfy-cloud' | 'runninghub' | 'custom-comfy'

export type LlmProviderId = 'deepseek' | 'gemini'

export type RunState = 'queued' | 'running' | 'done' | 'failed' | 'cancelled' | 'unknown'

export type ReactiveFollowupMode = 'off' | 'done-only' | 'all'

export type LlmSamplingPreset = 'auto' | 'precise' | 'balanced' | 'creative' | 'provider_default'

export type LlmThinkingLevel = 'auto' | 'off' | 'low' | 'medium' | 'high' | 'max'

export type LlmSamplingStage = 'orchestrate' | 'prompt_craft' | 'summarize' | 'refine' | 'reactive'

export interface LlmSamplingParams {
  temperature?: number
  topP?: number
}

export interface ActiveTurnInfo {
  turnId: string
  source: 'user' | 'reactive' | 'pipeline'
}

export interface ModelInfo {
  id: string
  label: string
  provider: LlmProviderId
  supportsVision?: boolean
  supportsReasoning?: boolean
}

export interface ProviderStatus {
  id: LlmProviderId
  hasApiKey: boolean
  apiKeyHint: string
  baseUrl?: string
  source: 'env' | 'db' | 'none'
}

export interface OpenAiCompatProfileDto {
  id: string
  name: string
  baseUrl: string
  hasApiKey: boolean
  apiKeyHint: string
  defaultModel?: string
  allowNoKey?: boolean
  source?: 'env' | 'db' | 'none'
}

export interface OpenAiCompatProfileInput {
  id?: string
  name: string
  baseUrl: string
  apiKey?: string
  clearApiKey?: boolean
  defaultModel?: string
  allowNoKey?: boolean
}

export interface PublicSettings {
  defaultProvider: LlmProviderId
  defaultModel: string
  reactiveFollowup: ReactiveFollowupMode
  autoCritiqueRetry?: boolean
  samplingPreset?: LlmSamplingPreset
  defaultThinkingLevel?: LlmThinkingLevel
  approvalMode?: ApprovalMode
  permissions?: AgentPermissionSettings
  autoCompactMode?: AutoCompactMode
  autoCompactThresholdTokens?: number
  providers: Record<LlmProviderId, ProviderStatus>
  openaiProfiles?: OpenAiCompatProfileDto[]
  activeOpenaiProfileId?: string
  database: {
    driver: 'pglite' | 'postgres'
    pgvector: boolean
    pgTrgm: boolean
  }
  embedding?: EmbeddingPublicSettings
}

export interface UpdateSettingsInput {
  defaultProvider?: LlmProviderId
  defaultModel?: string
  reactiveFollowup?: ReactiveFollowupMode
  autoCritiqueRetry?: boolean
  samplingPreset?: LlmSamplingPreset
  defaultThinkingLevel?: LlmThinkingLevel
  approvalMode?: ApprovalMode
  permissions?: AgentPermissionSettings
  autoCompactMode?: AutoCompactMode
  autoCompactThresholdTokens?: number
  deepseekApiKey?: string
  deepseekBaseUrl?: string
  geminiApiKey?: string
  geminiBaseUrl?: string
  openaiProfiles?: OpenAiCompatProfileInput[]
  activeOpenaiProfileId?: string
  embedding?: UpdateEmbeddingSettingsRequest
}

export interface DiscoverModelsInput {
  provider: LlmProviderId
  baseUrl?: string
  apiKey?: string
  profileId?: string
  allowNoKey?: boolean
}

export interface DiscoverModelsResult {
  ok: boolean
  models: ModelInfo[]
  error?: string
}

export interface RunArtifact {
  path: string
  bytes?: number
  width?: number
  height?: number
  kind?: string
}

export interface RunProgress {
  value: number
  max: number
  node?: string
}

export interface GenerationRunDto {
  promptId: string
  conversationId: string
  messageId: string | null
  toolCallId: string | null
  workflowId: string
  workflowHash: string | null
  state: RunState
  vars: Record<string, unknown>
  artifacts: RunArtifact[]
  starred: boolean
  error: { code?: string; message?: string; kind?: string } | null
  submittedAt: string
  finishedAt: string | null
  parentPromptId?: string | null
  parentAssetId?: string | null
  /** Live in-memory progress fields merged on conversation detail load when active. */
  queuePosition?: number
  progress?: RunProgress
  previewSeq?: number
}

export interface RunStatusDto {
  promptId: string
  state: RunState
  queuePosition?: number
  progress?: RunProgress
  previewSeq?: number
  artifacts?: RunArtifact[]
  error?: { code?: string; message?: string; kind?: string }
  starred?: boolean
  workflowId?: string
  vars?: Record<string, unknown>
}

export interface DirectRunInput {
  workflowId: string
  vars: Record<string, unknown>
  preset?: string
  conversationId?: string
  sourcePromptId?: string
  sourceAssetId?: string
  seedMode?: 'keep' | 'random'
  count?: number
}

export interface DirectRunResult {
  runs: GenerationRunDto[]
  conversationId: string
  createdConversation: boolean
  partialError?: string
}

export interface WorkbenchCapabilitiesDto {
  graphEdit: boolean
  localService: boolean
  wsPreview: boolean
  workflowBundle: boolean
  objectInfo: boolean
}

export interface WorkbenchStatusDto {
  ok: boolean
  mode: 'local' | 'cloud' | 'remote'
  serviceState: string
  baseUrl: string
  activeCloudName?: string
  activeCloudProvider?: CloudProviderId
  activeCloudProfileId?: string | null
  serviceManaged?: boolean
  workflowCount: number
  enabledWorkflowCount: number
  activeRuns: number
  capabilities: WorkbenchCapabilitiesDto
}

export type AssetKind = 'image' | 'video' | 'audio'

export type AssetAspectFilter = '' | 'landscape' | 'portrait' | 'square'

export interface AssetItemDto {
  id: string
  filePath: string
  fileName: string
  kind: AssetKind
  mime: string
  bytes: number | null
  width: number | null
  height: number | null
  promptId: string | null
  conversationId: string | null
  workflowId: string
  checkpoint: string
  positivePrompt: string
  negativePrompt: string
  seed: string
  vars: Record<string, unknown>
  favorite: boolean
  trashedAt: string | null
  parentPromptId?: string | null
  parentAssetId?: string | null
  createdAt: string
}

export interface AssetListResponse {
  items: AssetItemDto[]
  total: number
  hasMore: boolean
  workflows: string[]
  checkpoints: string[]
}

export interface AssetInspectResult {
  ok: true
  assetId: string
  filePath: string
  fileName: string
  kind: AssetKind
  mime: string
  width: number | null
  height: number | null
  workflowId: string
  checkpoint: string
  seed: string
  positivePrompt: string
  negativePrompt: string
  vars: Record<string, unknown>
  favorite: boolean
  promptId: string | null
  loras?: string[]
  hasWorkflowJson?: boolean
}

export type MaterialRole =
  | 'character'
  | 'pose'
  | 'costume'
  | 'style'
  | 'detail'
  | 'scene'
  | 'prompt'
  | 'other'

export type MaterialCropDto =
  | {
    kind: 'rect'
    x: number
    y: number
    w: number
    h: number
    sheetW: number
    sheetH: number
  }
  | {
    kind: 'grid'
    col: number
    row: number
    cols: number
    rows: number
  }

export interface MaterialMediaDto {
  slot: string
  label: string
  thumb: string
  full: string
  aspect?: number
  crop?: MaterialCropDto
}

export interface MaterialHitDto {
  id: string
  packId: string
  packName: string
  ref: string
  role: MaterialRole
  name: string
  en?: string
  subtitle?: string
  description?: string
  taxonomy: string[]
  tags: string[]
  prompt?: string
  negativePrompt?: string
  adult?: boolean
  media: MaterialMediaDto[]
  extra?: Record<string, unknown>
}

export interface MaterialCollectionHitDto {
  id: string
  packId: string
  packName: string
  ref: string
  name: string
  description?: string
  palette?: string
  refs: string[]
  prompt?: string
}

export interface MaterialTaxonomyFacetDto {
  name: string
  count: number
  children?: Record<string, number>
}

export interface MaterialPackManifestDto {
  id: string
  name: string
  version: string
  kind: 'remote' | 'local'
  writable: boolean
  defaultRole: MaterialRole
  license?: string
  attribution?: string
  source?: string
  origin?: string
  count: number
  adultCount: number
  safeCount: number
  collectionCount: number
  roles: Record<string, number>
  facets: MaterialTaxonomyFacetDto[]
}

export interface MaterialSearchResponse {
  items: MaterialHitDto[]
  total: number
  countsByPack?: Record<string, number>
  usedQuery?: string
  fellBack?: boolean
}

export interface MaterialImportResult {
  added: number
  skipped: number
  renamed: number
  collectionsAdded: number
}

export interface MaterialInspectResult {
  ok: true
  kind: 'entry' | 'collection'
  ref: string
  packId: string
  packName: string
  name: string
  role?: MaterialRole
  en?: string
  subtitle?: string
  description?: string
  designTip?: string
  taxonomy?: string[]
  tags?: string[]
  prompt?: string
  negativePrompt?: string
  palette?: string
  slots?: Array<{ slot: string; label: string; isSpriteSheet?: boolean }>
  members?: Array<{ ref: string; name: string; role?: MaterialRole; prompt?: string }>
  materialized?: boolean
  localPath?: string
  mediaType?: string
  isSpriteSheet?: boolean
  note?: string
  untrustedNotice: string
}
