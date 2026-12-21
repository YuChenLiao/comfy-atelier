import type { MaterialRole } from './models.js'

export type MemoryProposalTargetType = 'workflow_skill' | 'skill_reference' | 'personal_material'

export type MemoryProposalStatus = 'pending' | 'applied' | 'rejected'

export interface WorkflowSkillProposalPayload {
  targetType: 'workflow_skill'
  workflowId: string
  workflowTitle: string
  mode: 'append' | 'replace'
  content: string
  baseSkillHash: string
  existingPreview: string
}

export interface SkillReferenceProposalPayload {
  targetType: 'skill_reference'
  skillId: string
  skillName: string
  skillKind: 'general' | 'mode'
  referencePath: string
  referenceDescription: string
  content: string
  existedBefore: boolean
}

export interface PersonalMaterialProposalPayload {
  targetType: 'personal_material'
  assetId?: string
  promptId?: string
  artifactIndex?: number
  imagePath?: string
  name: string
  role: MaterialRole
  en?: string
  taxonomy: string[]
  tags: string[]
  prompt: string
  negativePrompt: string
  description: string
  adult?: boolean
  duplicateNameWarning?: string
}

export type MemoryProposalPayload =
  | WorkflowSkillProposalPayload
  | SkillReferenceProposalPayload
  | PersonalMaterialProposalPayload

export interface MemoryProposalAppliedResult {
  workflowId?: string
  skillId?: string
  referencePath?: string
  materialId?: string
  materialRef?: string
  message: string
}

export interface MemoryProposalDto {
  id: string
  conversationId: string
  targetType: MemoryProposalTargetType
  status: MemoryProposalStatus
  title: string
  rationale: string
  payload: MemoryProposalPayload
  appliedResult: MemoryProposalAppliedResult | null
  error: string | null
  createdAt: string
  updatedAt: string
  resolvedAt: string | null
}

export interface ApproveMemoryProposalInput {
  /** Edited body content (workflow_skill or skill_reference). */
  content?: string
  /** Optional workflow_skill mode override. */
  mode?: 'append' | 'replace'
  /** Force overwrite when workflow skill hash changed since proposal creation. */
  forceOverwrite?: boolean
  /** Edited reference description (skill_reference). */
  referenceDescription?: string
  /** Edited fields for personal_material. */
  name?: string
  role?: MaterialRole
  en?: string
  taxonomy?: string[]
  tags?: string[]
  prompt?: string
  negativePrompt?: string
  description?: string
  adult?: boolean
}
