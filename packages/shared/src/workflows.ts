import type { CloudProviderId } from './compute.js'

export interface WorkflowCloudBindingDto {
  provider: 'runninghub'
  webappId?: string
  workflowId?: string
}

export interface WorkflowSlotDto {
  name: string
  type: string
  group: 'basic' | 'advanced'
  required: boolean
  default?: unknown
  options?: string[]
  label?: string
  hint?: string
}

export interface WorkflowOutputDto {
  kind: string
  count?: number | 'dynamic'
}

export interface WorkflowListItemDto {
  workflowId: string
  title: string
  description: string
  undescribed: boolean
  hasSkill: boolean
  skillSummary?: string
  model: string
  modelKind: string
  otherModels: string[]
  inputKinds: string[]
  inputCount: number
  imageSlots: string[]
  audioSlots: string[]
  basicCount: number
  outputs: WorkflowOutputDto[]
  nodes: number
  workflowHash: string
  enabled: boolean
  presets: string[]
  missingModels?: string[]
  modelHint?: string
  cloud?: WorkflowCloudBindingDto
}

export interface WorkflowSurfaceDto {
  workflowId: string
  title: string
  description: string
  enabled: boolean
  workflowHash: string
  inputs: WorkflowSlotDto[]
  outputs: WorkflowOutputDto[]
  meta: {
    nodeCount: number
  }
  presets: string[]
  hasSkill: boolean
  skill: string
  skillHash: string
  missingModels?: string[]
  modelHint?: string
  cloud?: WorkflowCloudBindingDto
}

export interface WorkflowListResponse {
  workflows: WorkflowListItemDto[]
  broken?: string[]
}

export interface WorkflowUpdateInput {
  enabled?: boolean
  title?: string
  description?: string
  removePreset?: string
  skill?: string
  expectSkillHash?: string
  cloud?: WorkflowCloudBindingDto | null
}

export interface WorkflowUpdateResult {
  workflowId: string
  enabled: boolean
  title: string
  description: string
  presets: string[]
  hasSkill: boolean
  skill: string
  skillHash: string
  skillSummary?: string
  cloud?: WorkflowCloudBindingDto
}

export interface WorkflowAuditDto {
  ok: boolean
  error?: string
  healthy?: number
  total?: number
  verdict?: string
  dead: Array<{ workflowId: string; missingNodes: string[] }>
  degraded: Array<{ workflowId: string; missingModels: string[]; modelHint?: string }>
}

export interface WorkflowBundlePreviewDto {
  suggestedId: string
  title: string
  description: string
  missingNodes: string[]
  missingModels: string[]
  suggestModels: Record<string, string[]>
  availableModels: string[]
  manifest: {
    workflowId: string
    hasSchema: boolean
    hasMeta: boolean
    hasSkill: boolean
    redactedCount: number
    requiredNodes: string[]
  }
}

export interface WorkflowImportResultDto {
  workflowId: string
  replaced: boolean
  source?: string
  conversionNotes?: string[]
  replacedModels?: number
  redactedCount?: number
}

export interface WorkflowBootstrapResultDto {
  created: string[]
  skipped: string[]
  blocked?: string
}

export interface ServiceGpuDto {
  name: string
  vramTotal: number
  vramFree: number
  vramUsedPct: number
}

export interface ServiceActiveRunDto {
  promptId: string
  workflowId: string
  state: string
  queuePosition?: number
  progress?: { value: number; max: number; node?: string }
}

export interface ServiceStatsDto {
  ok: boolean
  mode: 'local' | 'cloud' | 'remote'
  capabilities: {
    graphEdit: boolean
    localService: boolean
    wsPreview: boolean
    workflowBundle: boolean
    objectInfo: boolean
  }
  activeCloudName?: string
  activeCloudProvider?: CloudProviderId
  activeCloudProfileId?: string | null
  service: {
    state: string
    managed?: boolean
    baseUrl?: string
    pid?: number
    detail?: string
  }
  gpu: ServiceGpuDto[]
  active: ServiceActiveRunDto[]
}

export type DoctorActionKind =
  | 'bootstrap'
  | 'start-service'
  | 'discover'
  | 'copy-report'
  | 'open-settings'

export interface DoctorItemDto {
  id: string
  level: 'ok' | 'warn' | 'fail'
  title: string
  detail: string
  fix?: string
  action?: { kind: DoctorActionKind; label: string }
}

export interface DoctorReportDto {
  ok: boolean
  items: DoctorItemDto[]
}
