import { BadRequestException } from '@nestjs/common'
import type {
  AgentBudgetGuardrails,
  AgentPermissionSettings,
  ApprovalMode,
  AutoCompactMode,
  EmbeddingOnnxDtype,
  EmbeddingProviderKind,
  LlmSamplingPreset,
  LlmThinkingLevel,
  PermissionComputeScope,
  PermissionDecision,
  ReactiveFollowupMode,
  ToolPermissionRule,
} from '@atelier/shared'

export const EMBEDDING_PROVIDERS = new Set<EmbeddingProviderKind>(['local-onnx', 'gemini', 'openai-compat', 'lexical-only'])
export const EMBEDDING_DTYPES = new Set<EmbeddingOnnxDtype>(['q8', 'fp16', 'fp32', 'q4'])
export const SAMPLING_PRESETS = new Set<LlmSamplingPreset>(['auto', 'precise', 'balanced', 'creative', 'provider_default'])
export const THINKING_LEVELS = new Set<LlmThinkingLevel>(['auto', 'off', 'low', 'medium', 'high', 'max'])
export const APPROVAL_MODES = new Set<ApprovalMode>(['auto', 'expensive_only', 'strict'])
export const AUTO_COMPACT_MODES = new Set<AutoCompactMode>(['suggest', 'auto'])
export const DEFAULT_AUTO_COMPACT_THRESHOLD = 64_000
const PERMISSION_DECISIONS = new Set<PermissionDecision>(['allow', 'ask', 'deny'])
const PERMISSION_COMPUTE_SCOPES = new Set<PermissionComputeScope>(['any', 'local', 'cloud', 'remote'])
const MAX_PERMISSION_RULES = 50

export const DEFAULT_AGENT_GUARDRAILS: AgentBudgetGuardrails = {
  maxBatchSize: 12,
  maxCloudRunsPerTurn: 4,
  maxToolStepsPerTurn: 10,
}

export const DEFAULT_AGENT_PERMISSIONS: AgentPermissionSettings = {
  rules: [],
  guardrails: { ...DEFAULT_AGENT_GUARDRAILS },
}

export function parseEmbeddingProvider(raw: string): EmbeddingProviderKind {
  return EMBEDDING_PROVIDERS.has(raw as EmbeddingProviderKind) ? (raw as EmbeddingProviderKind) : 'local-onnx'
}

export function parseEmbeddingDtype(raw: string): EmbeddingOnnxDtype {
  return EMBEDDING_DTYPES.has(raw as EmbeddingOnnxDtype) ? (raw as EmbeddingOnnxDtype) : 'q8'
}

export function defaultEmbeddingModel(provider: EmbeddingProviderKind): string {
  if (provider === 'gemini') return 'gemini-embedding-001'
  if (provider === 'openai-compat') return 'text-embedding-3-small'
  if (provider === 'lexical-only') return ''
  return 'Xenova/bge-base-zh-v1.5'
}

export function parseReactiveFollowup(raw: unknown): ReactiveFollowupMode {
  if (raw === 'off' || raw === 'done-only' || raw === 'all') return raw
  return 'done-only'
}

export function parseSamplingPreset(raw: unknown): LlmSamplingPreset {
  return SAMPLING_PRESETS.has(raw as LlmSamplingPreset) ? (raw as LlmSamplingPreset) : 'auto'
}

export function parseThinkingLevel(raw: unknown): LlmThinkingLevel {
  return THINKING_LEVELS.has(raw as LlmThinkingLevel) ? (raw as LlmThinkingLevel) : 'auto'
}

export function parseApprovalMode(raw: unknown): ApprovalMode {
  return APPROVAL_MODES.has(raw as ApprovalMode) ? (raw as ApprovalMode) : 'expensive_only'
}

export function parseAutoCompactMode(raw: unknown): AutoCompactMode {
  return AUTO_COMPACT_MODES.has(raw as AutoCompactMode) ? (raw as AutoCompactMode) : 'suggest'
}

export function parseAutoCompactThreshold(raw: unknown): number {
  return clampInt(raw, DEFAULT_AUTO_COMPACT_THRESHOLD, 16_000, 256_000)
}

function clampInt(raw: unknown, fallback: number, min: number, max: number): number {
  if (typeof raw !== 'number' || !Number.isFinite(raw)) return fallback
  return Math.max(min, Math.min(max, Math.round(raw)))
}

export function parseAgentPermissions(raw: unknown): AgentPermissionSettings {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return { rules: [], guardrails: { ...DEFAULT_AGENT_GUARDRAILS } }
  }
  const obj = raw as Record<string, unknown>
  const rawRules = Array.isArray(obj.rules) ? obj.rules : []
  const rules: ToolPermissionRule[] = []
  const seenIds = new Set<string>()
  for (let i = 0; i < Math.min(MAX_PERMISSION_RULES, rawRules.length); i += 1) {
    const r = rawRules[i]
    if (!r || typeof r !== 'object' || Array.isArray(r)) continue
    const item = r as Record<string, unknown>
    const tool = typeof item.tool === 'string' ? item.tool.trim().toLowerCase().slice(0, 64) : ''
    if (!tool || !PERMISSION_DECISIONS.has(item.decision as PermissionDecision)) continue
    const baseId = typeof item.id === 'string' && item.id.trim() ? item.id.trim().slice(0, 64) : `rule-${i + 1}`
    let id = baseId
    let suffix = 2
    while (seenIds.has(id)) {
      id = `${baseId}-${suffix}`
      suffix += 1
    }
    seenIds.add(id)
    const action = typeof item.action === 'string' && item.action.trim()
      ? item.action.trim().toLowerCase().slice(0, 40)
      : undefined
    const computeMode = PERMISSION_COMPUTE_SCOPES.has(item.computeMode as PermissionComputeScope)
      ? (item.computeMode as PermissionComputeScope)
      : 'any'
    const note = typeof item.note === 'string' && item.note.trim() ? item.note.trim().slice(0, 120) : undefined
    rules.push({
      id,
      tool,
      ...(action ? { action } : {}),
      computeMode,
      decision: item.decision as PermissionDecision,
      ...(note ? { note } : {}),
    })
  }
  const g = (obj.guardrails && typeof obj.guardrails === 'object' && !Array.isArray(obj.guardrails))
    ? (obj.guardrails as Record<string, unknown>)
    : {}
  return {
    rules,
    guardrails: {
      maxBatchSize: clampInt(g.maxBatchSize, DEFAULT_AGENT_GUARDRAILS.maxBatchSize, 0, 100),
      maxCloudRunsPerTurn: clampInt(g.maxCloudRunsPerTurn, DEFAULT_AGENT_GUARDRAILS.maxCloudRunsPerTurn, 0, 50),
      maxToolStepsPerTurn: clampInt(g.maxToolStepsPerTurn, DEFAULT_AGENT_GUARDRAILS.maxToolStepsPerTurn, 2, 30),
    },
  }
}

export function validateAgentPermissionsInput(raw: unknown): AgentPermissionSettings {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    throw new BadRequestException('字段 permissions 必须是 JSON 对象')
  }
  const obj = raw as Record<string, unknown>
  if (!Array.isArray(obj.rules)) {
    throw new BadRequestException('字段 permissions.rules 必须是数组')
  }
  if (obj.rules.length > MAX_PERMISSION_RULES) {
    throw new BadRequestException(`权限规则数量不能超过 ${MAX_PERMISSION_RULES} 条`)
  }
  for (let i = 0; i < obj.rules.length; i += 1) {
    const r = obj.rules[i]
    if (!r || typeof r !== 'object' || Array.isArray(r)) {
      throw new BadRequestException(`权限规则 #${i + 1} 格式无效`)
    }
    const item = r as Record<string, unknown>
    const toolStr = typeof item.tool === 'string' ? item.tool.trim() : ''
    if (!toolStr || toolStr.length > 64 || (toolStr !== '*' && !/^[a-z0-9_.-]+$/i.test(toolStr))) {
      throw new BadRequestException(`权限规则 #${i + 1} 的 tool 格式无效（仅允许字母、数字、_、-、. 或 *）`)
    }
    if (item.action !== undefined && item.action !== '') {
      const actionStr = typeof item.action === 'string' ? item.action.trim() : ''
      if (!actionStr || actionStr.length > 40 || !/^[a-z0-9_.-]+$/i.test(actionStr)) {
        throw new BadRequestException(`权限规则 #${i + 1} 的 action 格式无效（仅允许 1–40 位字母、数字、_、-、.）`)
      }
    }
    if (!PERMISSION_DECISIONS.has(item.decision as PermissionDecision)) {
      throw new BadRequestException(`权限规则 #${i + 1} 的 decision 必须是 allow / ask / deny`)
    }
    if (item.computeMode !== undefined && !PERMISSION_COMPUTE_SCOPES.has(item.computeMode as PermissionComputeScope)) {
      throw new BadRequestException(`权限规则 #${i + 1} 的 computeMode 无效`)
    }
  }
  if (!obj.guardrails || typeof obj.guardrails !== 'object' || Array.isArray(obj.guardrails)) {
    throw new BadRequestException('字段 permissions.guardrails 必须是对象')
  }
  const g = obj.guardrails as Record<string, unknown>
  const checkInt = (val: unknown, name: string, min: number, max: number): void => {
    if (typeof val !== 'number' || !Number.isInteger(val) || val < min || val > max) {
      throw new BadRequestException(`护栏参数 ${name} 必须是 ${min}–${max} 的整数`)
    }
  }
  checkInt(g.maxBatchSize, 'maxBatchSize', 0, 100)
  checkInt(g.maxCloudRunsPerTurn, 'maxCloudRunsPerTurn', 0, 50)
  checkInt(g.maxToolStepsPerTurn, 'maxToolStepsPerTurn', 2, 30)
  return parseAgentPermissions(raw)
}

export function maskKey(key: string): string {
  const trimmed = key.trim()
  if (trimmed === '') return ''
  if (trimmed.length <= 6) return '••••'
  return `••••${trimmed.slice(-4)}`
}
