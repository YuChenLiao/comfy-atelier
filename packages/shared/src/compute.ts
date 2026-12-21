import type { ReactiveFollowupMode, WorkbenchStatusDto } from './models.js'

export type CloudProviderId = 'comfy-cloud' | 'runninghub' | 'custom-comfy'

export type CloudAuthMode = 'env' | 'inline' | 'none'

export type RunWaitMode = 'async' | 'sync'

export interface ActiveCloudSummaryDto {
  id: string
  name: string
  provider: string
}

export interface CloudProfileDto {
  id: string
  name: string
  provider: CloudProviderId
  endpoint: string
  authMode: CloudAuthMode
  apiKeyEnv?: string
  hasApiKey: boolean
  apiKeyMasked: string
  apiPrefix: string
  authHeader: string
  authScheme: string
  wsTokenParam: string
  runninghub?: {
    defaultAppId?: string
    pollIntervalMs?: number
  }
  updatedAt: string
}

export interface CloudProfilesStateDto {
  activeProfileId: string | null
  mode: 'local' | 'cloud' | 'remote'
  capabilities: WorkbenchStatusDto['capabilities']
  activeCloud: ActiveCloudSummaryDto | null
  profiles: CloudProfileDto[]
}

export interface CloudProfileUpsertInput {
  id?: string
  name: string
  provider: CloudProviderId
  endpoint: string
  apiKey?: string
  apiKeyEnv?: string
  preserveExistingKey?: boolean
  apiPrefix?: string
  authHeader?: string
  authScheme?: string
  wsTokenParam?: string
  runninghub?: {
    defaultAppId?: string
    pollIntervalMs?: number
  }
  activate?: boolean
}

export interface CloudTestInput {
  profileId?: string
  id?: string
  provider?: CloudProviderId
  endpoint?: string
  apiKey?: string
  apiKeyEnv?: string
  apiPrefix?: string
  authHeader?: string
  authScheme?: string
  wsTokenParam?: string
}

export interface CloudTestResultDto {
  ok: boolean
  latencyMs: number
  provider: string
  detail: string
  modelCount?: number
}

export interface RunConfigDto {
  progressStream: boolean
  progressStreamSource: 'toggle' | 'config'
  runWait: RunWaitMode
  runWaitSource: 'toggle' | 'config'
  runWaitMaxMs: number
  reactiveFollowup: ReactiveFollowupMode
  autoCritiqueRetry: boolean
}

export interface RunConfigUpdateInput {
  progressStream?: boolean | null
  runWait?: RunWaitMode | null
  reactiveFollowup?: ReactiveFollowupMode
  autoCritiqueRetry?: boolean
}
