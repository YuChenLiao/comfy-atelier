import type { AgentPermissionSettings, ApprovalMode, ToolPermissionRule } from '@atelier/shared'
import type { SamplingTurnKind } from '../llm/llm-sampling.js'
import { isRunSubmissionCall } from '../workbench/run-state.js'

export type ToolApprovalEvaluation =
  | { decision: 'allow'; required: false }
  | { decision: 'deny'; required: false; reason: string; ruleId?: string }
  | {
    decision: 'ask'
    required: true
    riskLevel: 'high' | 'medium'
    reason: string
    summary: string
    scopeKey?: string
    scopeLabel?: string
    budgetGuardrail?: boolean
  }

const INTERNAL_META_TOOLS = new Set([
  'atelier_ask_user',
  'atelier_enable_tools',
])

const READ_ONLY_OR_INTERNAL_TOOLS = new Set([
  'atelier_ask_user',
  'atelier_enable_tools',
  'comfyui_runs',
  'comfyui_node_search',
  'comfyui_compose',
  'atelier_knowledge_search',
  'atelier_inspect_asset',
  'atelier_inspect_material',
  'atelier_read_skill',
  'atelier_critique_image',
  'atelier_get_pipeline',
  'atelier_propose_memory_update',
  'danbooru_lookup',
])

const RUN_TOOLS = new Set(['comfyui_run', 'comfyui_rerun', 'comfyui_run_batch'])

const WORKFLOW_MUTATING_ACTIONS = new Set([
  'describe',
  'preset',
  'skill',
  'enable',
  'disable',
  'delete',
  'remove',
  'import',
])

const MATERIAL_MUTATING_ACTIONS = new Set([
  'save',
  'create',
  'update',
  'delete',
  'remove',
  'import',
  'import_bundle',
  'upsert_collection',
  'set',
])

const MATERIAL_TOOLS = new Set([
  'comfyui_material',
  'comfyui_character',
  'comfyui_costume',
  'comfyui_pose',
])

const MAX_BATCH_COUNT_CAP = 10_000

export function estimateBatchVariantCount(args: Record<string, unknown>): number {
  if (Array.isArray(args.runs) && args.runs.length > 0) return args.runs.length
  if (args.grid && typeof args.grid === 'object' && !Array.isArray(args.grid)) {
    let product = 1
    let hasAxis = false
    for (const val of Object.values(args.grid as Record<string, unknown>)) {
      if (Array.isArray(val) && val.length > 0) {
        hasAxis = true
        product = Math.min(MAX_BATCH_COUNT_CAP, product * val.length)
      }
    }
    if (hasAxis && product > 0) return product
  }
  if (Array.isArray(args.variants) && args.variants.length > 0) return args.variants.length
  if (Array.isArray(args.axes) && args.axes.length > 0) {
    let product = 1
    for (const axis of args.axes) {
      if (axis && typeof axis === 'object' && Array.isArray((axis as { values?: unknown }).values)) {
        product = Math.min(MAX_BATCH_COUNT_CAP, product * Math.max(1, (axis as { values: unknown[] }).values.length))
      }
    }
    if (product > 1) return product
  }
  if (typeof args.count === 'number' && Number.isFinite(args.count) && args.count > 0) {
    return Math.min(MAX_BATCH_COUNT_CAP, Math.round(args.count))
  }
  return 0
}

function describeRunSummary(toolName: string, args: Record<string, unknown>): string {
  const wfObjId = args.workflow && typeof args.workflow === 'object' && !Array.isArray(args.workflow)
    ? (args.workflow as { id?: unknown }).id
    : undefined
  const wf = typeof args.workflowId === 'string' && args.workflowId
    ? args.workflowId
    : typeof wfObjId === 'string' && wfObjId
      ? wfObjId
      : typeof args.workflow === 'string' && args.workflow
        ? args.workflow
        : '未指定工作流'
  if (toolName === 'comfyui_run_batch') {
    const count = estimateBatchVariantCount(args)
    const countPart = count > 0 ? ` · ${count} 组变体` : ''
    return `批量运行工作流 ${wf}${countPart}`
  }
  if (toolName === 'comfyui_rerun') {
    const pid = typeof args.promptId === 'string' ? args.promptId.slice(0, 8) : ''
    return pid ? `重跑历史任务 ${pid}` : `重跑工作流 ${wf}`
  }
  return `运行工作流 ${wf}`
}

export function buildApprovalScope(
  toolName: string,
  action: string,
  computeMode: 'local' | 'cloud' | 'remote',
): { scopeKey: string; scopeLabel: string } {
  if (RUN_TOOLS.has(toolName)) {
    const modeLabel = computeMode === 'cloud' ? '云端' : computeMode === 'remote' ? '远程' : '本机'
    return {
      scopeKey: `${toolName}@${computeMode}`,
      scopeLabel: `本会话始终允许：${modeLabel} ${toolName}`,
    }
  }
  if (action) {
    return {
      scopeKey: `${toolName}:${action}`,
      scopeLabel: `本会话始终允许：${toolName} (${action})`,
    }
  }
  return {
    scopeKey: toolName,
    scopeLabel: `本会话始终允许：${toolName}`,
  }
}

function ruleMatches(
  rule: ToolPermissionRule,
  toolName: string,
  action: string,
  computeMode: 'local' | 'cloud' | 'remote',
): boolean {
  const normalizedTool = toolName.trim().toLowerCase()
  const ruleTool = rule.tool.trim().toLowerCase()
  if (ruleTool === '*') {
    if (INTERNAL_META_TOOLS.has(normalizedTool)) return false
  } else if (ruleTool !== normalizedTool) {
    return false
  }
  if (rule.action && rule.action.trim().toLowerCase() !== action) return false
  if (rule.computeMode && rule.computeMode !== 'any' && rule.computeMode !== computeMode) return false
  return true
}

export function evaluateToolApproval(opts: {
  mode: ApprovalMode
  toolName: string
  args: Record<string, unknown>
  computeMode: 'local' | 'cloud' | 'remote'
  activeCloudName?: string
  turnKind: SamplingTurnKind
  permissions?: AgentPermissionSettings
  sessionAllowedScopes?: ReadonlySet<string>
  turnCloudRuns?: number
}): ToolApprovalEvaluation {
  const {
    mode,
    toolName,
    args,
    computeMode,
    activeCloudName,
    turnKind,
    permissions,
    sessionAllowedScopes,
    turnCloudRuns = 0,
  } = opts
  const action = typeof args.action === 'string' ? args.action.trim().toLowerCase() : ''
  const rules = permissions?.rules ?? []
  const matchingRules = rules.filter(r => ruleMatches(r, toolName, action, computeMode))

  // 1. Explicit DENY rules always win over everything (including reactive/refine turns).
  const denyRule = matchingRules.find(r => r.decision === 'deny')
  if (denyRule) {
    return {
      decision: 'deny',
      required: false,
      ruleId: denyRule.id,
      reason: denyRule.note
        ? `权限规则已禁止：${denyRule.note}（${toolName}）`
        : `权限规则已禁止调用工具 ${toolName}${action ? ` (action=${action})` : ''}`,
    }
  }

  // 2. Budget guardrails always enforce limits (force manual approval in user turns, deny in non-user turns).
  const guardrails = permissions?.guardrails
  if (guardrails && toolName === 'comfyui_run_batch' && guardrails.maxBatchSize > 0) {
    const batchCount = estimateBatchVariantCount(args)
    if (batchCount > guardrails.maxBatchSize) {
      const reason = `超出单次批量上限护栏（本次 ${batchCount} 组 > 上限 ${guardrails.maxBatchSize} 组）`
      if (turnKind !== 'user') return { decision: 'deny', required: false, reason }
      return {
        decision: 'ask',
        required: true,
        riskLevel: 'high',
        budgetGuardrail: true,
        reason,
        summary: describeRunSummary(toolName, args),
      }
    }
  }
  if (
    guardrails
    && RUN_TOOLS.has(toolName)
    && isRunSubmissionCall(toolName, args)
    && (computeMode === 'cloud' || computeMode === 'remote')
    && guardrails.maxCloudRunsPerTurn > 0
  ) {
    const incomingRuns = toolName === 'comfyui_run_batch' ? Math.max(1, estimateBatchVariantCount(args)) : 1
    if (turnCloudRuns >= guardrails.maxCloudRunsPerTurn || turnCloudRuns + incomingRuns > guardrails.maxCloudRunsPerTurn) {
      const reason = incomingRuns > 1
        ? `超出单回合云端生图护栏（本回合已提交 ${turnCloudRuns} 次，本次批量 +${incomingRuns} 次 > 上限 ${guardrails.maxCloudRunsPerTurn} 次）`
        : `超出单回合云端生图护栏（本回合已提交 ${turnCloudRuns} / ${guardrails.maxCloudRunsPerTurn} 次）`
      if (turnKind !== 'user') return { decision: 'deny', required: false, reason }
      return {
        decision: 'ask',
        required: true,
        riskLevel: 'high',
        budgetGuardrail: true,
        reason,
        summary: describeRunSummary(toolName, args),
      }
    }
  }

  if (turnKind !== 'user') return { decision: 'allow', required: false }

  const scope = buildApprovalScope(toolName, action, computeMode)

  // 3. Explicit ALLOW / ASK rules (first matching rule in user order).
  // Explicit ASK omits scopeKey so it always prompts and never offers a no-op "本会话始终允许" button.
  const firstRule = matchingRules[0]
  if (firstRule) {
    if (firstRule.decision === 'allow') {
      return { decision: 'allow', required: false }
    }
    return {
      decision: 'ask',
      required: true,
      riskLevel: RUN_TOOLS.has(toolName) ? 'high' : 'medium',
      reason: firstRule.note ? `权限规则要求确认：${firstRule.note}` : `权限规则要求确认调用 ${toolName}`,
      summary: RUN_TOOLS.has(toolName)
        ? describeRunSummary(toolName, args)
        : (action ? `执行 ${toolName}（action=${action}）` : `执行工具 ${toolName}`),
    }
  }

  // 4. Session allowlist granted by user clicking "本会话始终允许".
  if (sessionAllowedScopes?.has(scope.scopeKey)) {
    return { decision: 'allow', required: false }
  }

  // 5. Baseline approvalMode.
  if (mode === 'auto') return { decision: 'allow', required: false }
  if (READ_ONLY_OR_INTERNAL_TOOLS.has(toolName)) return { decision: 'allow', required: false }

  if (toolName === 'comfyui_run_batch') {
    return {
      decision: 'ask',
      required: true,
      riskLevel: 'high',
      reason: '批量生图任务（高算力消耗）',
      summary: describeRunSummary(toolName, args),
      ...scope,
    }
  }

  if (toolName === 'comfyui_run' || toolName === 'comfyui_rerun') {
    if (computeMode === 'cloud' || computeMode === 'remote') {
      const target = activeCloudName || (computeMode === 'cloud' ? '云端算力' : '远程算力')
      return {
        decision: 'ask',
        required: true,
        riskLevel: 'high',
        reason: `云端/远程算力生图（${target}）`,
        summary: describeRunSummary(toolName, args),
        ...scope,
      }
    }
    if (mode === 'strict') {
      return {
        decision: 'ask',
        required: true,
        riskLevel: 'medium',
        reason: '严格审批模式 · 本机生图任务',
        summary: describeRunSummary(toolName, args),
        ...scope,
      }
    }
    return { decision: 'allow', required: false }
  }

  if (toolName === 'atelier_start_pipeline') {
    const wf = typeof args.draftWorkflowId === 'string' ? args.draftWorkflowId : ''
    return {
      decision: 'ask',
      required: true,
      riskLevel: 'high',
      reason: '启动多阶段创作流水线（含多图草稿与精修）',
      summary: wf ? `启动创作流水线（草稿工作流：${wf}）` : '启动多阶段创作流水线',
      ...scope,
    }
  }

  if (toolName === 'comfyui_doctor') {
    if (action === 'bootstrap') {
      return {
        decision: 'ask',
        required: true,
        riskLevel: 'medium',
        reason: '初始化并写入基础工作流模板',
        summary: '执行 comfyui_doctor（action=bootstrap）',
        ...scope,
      }
    }
    return { decision: 'allow', required: false }
  }

  if (toolName === 'comfyui_workflow') {
    if (WORKFLOW_MUTATING_ACTIONS.has(action)) {
      return {
        decision: 'ask',
        required: true,
        riskLevel: 'medium',
        reason: '修改工作流配置或模板',
        summary: `执行 comfyui_workflow（action=${action}）`,
        ...scope,
      }
    }
    return { decision: 'allow', required: false }
  }

  if (MATERIAL_TOOLS.has(toolName)) {
    if (MATERIAL_MUTATING_ACTIONS.has(action)) {
      return {
        decision: 'ask',
        required: true,
        riskLevel: 'medium',
        reason: '修改或导入素材库内容',
        summary: `执行 ${toolName}（action=${action}）`,
        ...scope,
      }
    }
    return { decision: 'allow', required: false }
  }

  if (
    toolName === 'comfyui_workflow_edit'
    || toolName === 'atelier_save_creative_mode'
    || toolName === 'danbooru_sync'
  ) {
    return {
      decision: 'ask',
      required: true,
      riskLevel: 'medium',
      reason: '修改工作流、标签库或创作模式配置',
      summary: action ? `执行 ${toolName}（action=${action}）` : `执行写入工具 ${toolName}`,
      ...scope,
    }
  }

  if (toolName === 'atelier_cancel_pipeline') {
    if (mode === 'strict') {
      return {
        decision: 'ask',
        required: true,
        riskLevel: 'medium',
        reason: '严格审批模式 · 取消流水线',
        summary: '取消正在运行的多阶段创作流水线',
        ...scope,
      }
    }
    return { decision: 'allow', required: false }
  }

  if (mode === 'strict') {
    return {
      decision: 'ask',
      required: true,
      riskLevel: 'medium',
      reason: '严格审批模式 · 未列入只读白名单的工具',
      summary: `执行工具 ${toolName}`,
      ...scope,
    }
  }

  return { decision: 'allow', required: false }
}
