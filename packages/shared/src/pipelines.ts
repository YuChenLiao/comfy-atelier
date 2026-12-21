import type { RunArtifact } from './models.js'

export type PipelineStatus =
  | 'drafting'
  | 'scoring'
  | 'awaiting_pick'
  | 'refining'
  | 'done'
  | 'failed'
  | 'cancelled'

export type PipelinePickMode = 'manual' | 'auto_vlm'

export type PipelineRefineMode = 'deterministic' | 'agent'

export interface PipelineDraftCandidateDto {
  promptId: string
  artifactIndex: number
  path: string
  assetId?: string
  width?: number
  height?: number
  seed?: string
  vlmScore?: number
  vlmVerdict?: 'pass' | 'warn' | 'fail'
  vlmSummary?: string
  vlmDegradedReason?: string
}

export interface PipelineRefineConfigDto {
  mode: PipelineRefineMode
  /** Target workflow ID for deterministic refine (also selectable/overridable at Pick stage). */
  workflowId?: string
  /** Optional exposed image input variable key (auto-detected from type==='image' slots if omitted). */
  imageVarKey?: string
  /** Extra variable overrides for deterministic refine (e.g. denoise, steps, upscale_by). */
  vars?: Record<string, unknown>
  /** Optional free-text refinement guidance (primarily used in 'agent' mode). */
  instruction?: string
}

export interface PipelineRunDto {
  id: string
  conversationId: string
  title: string
  status: PipelineStatus
  pickMode: PipelinePickMode
  draftWorkflowId: string
  draftCount: number
  draftVars: Record<string, unknown>
  draftPromptIds: string[]
  candidates: PipelineDraftCandidateDto[]
  pickedPromptId: string | null
  pickedArtifactIndex: number | null
  pickedAssetId: string | null
  pickedPath: string | null
  refine: PipelineRefineConfigDto
  refinePromptId: string | null
  refineArtifacts: RunArtifact[]
  error: string | null
  createdAt: string
  updatedAt: string
  finishedAt: string | null
}

export interface StartPipelineInput {
  conversationId: string
  title?: string
  pickMode?: PipelinePickMode
  draftWorkflowId: string
  draftCount?: number
  draftVars?: Record<string, unknown>
  refine?: Partial<PipelineRefineConfigDto>
}

export interface AdvancePipelineInput {
  promptId: string
  artifactIndex?: number
  refineMode?: PipelineRefineMode
  refineWorkflowId?: string
  imageVarKey?: string
  refineVars?: Record<string, unknown>
  instruction?: string
}
