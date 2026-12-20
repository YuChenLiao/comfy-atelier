export type LlmProviderId = 'deepseek' | 'gemini'

export type ToolsetMode = 'lite' | 'core' | 'full'

export type RunState = 'queued' | 'running' | 'done' | 'failed' | 'cancelled' | 'unknown'

export type ReactiveFollowupMode = 'off' | 'done-only' | 'all'

export interface ActiveTurnInfo {
  turnId: string
  source: 'user' | 'reactive'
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

export interface PublicSettings {
  defaultProvider: LlmProviderId
  defaultModel: string
  defaultToolset: ToolsetMode
  reactiveFollowup: ReactiveFollowupMode
  providers: Record<LlmProviderId, ProviderStatus>
  database: {
    driver: 'pglite' | 'postgres'
    pgvector: boolean
    pgTrgm: boolean
  }
}

export interface UpdateSettingsInput {
  defaultProvider?: LlmProviderId
  defaultModel?: string
  defaultToolset?: ToolsetMode
  reactiveFollowup?: ReactiveFollowupMode
  deepseekApiKey?: string
  deepseekBaseUrl?: string
  geminiApiKey?: string
  geminiBaseUrl?: string
}

export interface DiscoverModelsInput {
  provider: LlmProviderId
  baseUrl?: string
  apiKey?: string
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

export interface WorkbenchStatusDto {
  ok: boolean
  mode: 'local' | 'cloud' | 'remote'
  serviceState: string
  baseUrl: string
  workflowCount: number
  enabledWorkflowCount: number
  activeRuns: number
  capabilities: {
    graphEdit: boolean
    localService: boolean
    wsPreview: boolean
    workflowBundle: boolean
    objectInfo: boolean
  }
}
