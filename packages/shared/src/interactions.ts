export type ApprovalMode = 'auto' | 'expensive_only' | 'strict'

export type PermissionDecision = 'allow' | 'ask' | 'deny'
export type PermissionComputeScope = 'any' | 'local' | 'cloud' | 'remote'

export interface ToolPermissionRule {
  id: string
  tool: string
  action?: string
  computeMode?: PermissionComputeScope
  decision: PermissionDecision
  note?: string
}

export interface AgentBudgetGuardrails {
  /** Batch count above this threshold always asks confirmation (0 = unlimited). */
  maxBatchSize: number
  /** Cloud/remote runs per user turn before forcing confirmation (0 = unlimited). */
  maxCloudRunsPerTurn: number
  /** Maximum LLM tool-calling steps per user turn (2..30). */
  maxToolStepsPerTurn: number
}

export interface AgentPermissionSettings {
  rules: ToolPermissionRule[]
  guardrails: AgentBudgetGuardrails
}

export interface AskUserOption {
  label: string
  description?: string
  recommended?: boolean
}

export interface AskUserQuestionItem {
  id: string
  question: string
  options: AskUserOption[]
  multiSelect?: boolean
  allowCustom?: boolean
}

export interface AskUserInteractionDto {
  id: string
  kind: 'ask_user'
  conversationId: string
  callId: string
  title?: string
  questions: AskUserQuestionItem[]
  createdAt: string
}

export interface ToolApprovalInteractionDto {
  id: string
  kind: 'tool_approval'
  conversationId: string
  callId: string
  toolName: string
  riskLevel: 'high' | 'medium'
  reason: string
  summary: string
  args: Record<string, unknown>
  scopeKey?: string
  scopeLabel?: string
  budgetGuardrail?: boolean
  createdAt: string
}

export type PendingInteractionDto = AskUserInteractionDto | ToolApprovalInteractionDto

export type InteractionOutcome = 'submitted' | 'approved' | 'rejected' | 'cancelled'

export interface AskUserAnswerEntry {
  selected: string[]
  customText?: string
}

export type InteractionResponsePayload =
  | {
    kind: 'ask_user'
    cancelled?: boolean
    answers?: Record<string, AskUserAnswerEntry>
  }
  | {
    kind: 'tool_approval'
    decision: 'approve' | 'reject'
    rememberForSession?: boolean
    editedArgs?: Record<string, unknown>
    reason?: string
  }
