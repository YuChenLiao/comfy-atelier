import { useEffect, useState } from 'react'
import { Plus, RotateCcw, Shield, Trash2 } from 'lucide-react'
import type {
  AgentPermissionSettings,
  ApprovalMode,
  PermissionComputeScope,
  PermissionDecision,
  ToolPermissionRule,
} from '@atelier/shared'
import { api } from '../../api/client.js'

export const DEFAULT_UI_PERMISSIONS: AgentPermissionSettings = {
  rules: [],
  guardrails: {
    maxBatchSize: 12,
    maxCloudRunsPerTurn: 4,
    maxToolStepsPerTurn: 10,
  },
}

const ACTION_PATTERN = /^[a-z0-9_.-]{1,40}$/i

const TOOL_PRESETS = [
  { value: 'comfyui_run', label: 'comfyui_run（单图生图）' },
  { value: 'comfyui_run_batch', label: 'comfyui_run_batch（批量生图）' },
  { value: 'comfyui_rerun', label: 'comfyui_rerun（同参重跑）' },
  { value: 'comfyui_workflow', label: 'comfyui_workflow（工作流管理）' },
  { value: 'comfyui_workflow_edit', label: 'comfyui_workflow_edit（编辑工作流节点）' },
  { value: 'comfyui_material', label: 'comfyui_material（素材库）' },
  { value: 'comfyui_doctor', label: 'comfyui_doctor（环境诊断/初始化）' },
  { value: 'atelier_start_pipeline', label: 'atelier_start_pipeline（接力流水线）' },
  { value: 'atelier_save_creative_mode', label: 'atelier_save_creative_mode（保存创作模式）' },
  { value: 'danbooru_sync', label: 'danbooru_sync（同步标签库）' },
  { value: '*', label: '*（所有业务工具通配）' },
]

const QUICK_RULE_PRESETS: Array<{ label: string; rule: Omit<ToolPermissionRule, 'id'> }> = [
  {
    label: '+ 禁止云端生图',
    rule: { tool: 'comfyui_run', computeMode: 'cloud', decision: 'deny', note: '禁止云端自动生图' },
  },
  {
    label: '+ 本机批跑免确认',
    rule: { tool: 'comfyui_run_batch', computeMode: 'local', decision: 'allow', note: '本机批跑直接放行' },
  },
  {
    label: '+ 禁止修改工作流',
    rule: { tool: 'comfyui_workflow_edit', computeMode: 'any', decision: 'deny', note: '锁定工作流结构' },
  },
  {
    label: '+ 禁止同步 Danbooru',
    rule: { tool: 'danbooru_sync', computeMode: 'any', decision: 'deny', note: '仅用本地标签库' },
  },
]

const DECISION_STYLE: Record<PermissionDecision, string> = {
  allow: 'border-emerald-500/35 bg-emerald-500/15 text-emerald-700 dark:text-emerald-300',
  ask: 'border-amber-500/35 bg-amber-500/15 text-amber-700 dark:text-amber-300',
  deny: 'border-rose-500/35 bg-rose-500/15 text-rose-700 dark:text-rose-200',
}

const DECISION_LABEL: Record<PermissionDecision, string> = {
  allow: '放行 Allow',
  ask: '询问 Ask',
  deny: '禁止 Deny',
}

const COMPUTE_LABEL: Record<PermissionComputeScope, string> = {
  any: '全部算力',
  local: '本机',
  cloud: '云端',
  remote: '远程',
}

function ruleScopeKey(rule: Pick<ToolPermissionRule, 'tool' | 'action' | 'computeMode'>): string {
  return `${rule.tool.trim().toLowerCase()}|${(rule.action ?? '').trim().toLowerCase()}|${rule.computeMode ?? 'any'}`
}

interface PermissionsSettingsTabProps {
  approvalMode: ApprovalMode
  permissions: AgentPermissionSettings
  activeConversationId?: string | null
  onChangeApprovalMode: (mode: ApprovalMode) => void
  onChangePermissions: (next: AgentPermissionSettings) => void
}

export function PermissionsSettingsTab({
  approvalMode,
  permissions,
  activeConversationId,
  onChangeApprovalMode,
  onChangePermissions,
}: PermissionsSettingsTabProps) {
  const [draftTool, setDraftTool] = useState('comfyui_run_batch')
  const [draftAction, setDraftAction] = useState('')
  const [draftCompute, setDraftCompute] = useState<PermissionComputeScope>('any')
  const [draftDecision, setDraftDecision] = useState<PermissionDecision>('allow')
  const [draftNote, setDraftNote] = useState('')

  const [batchDraft, setBatchDraft] = useState(() => String(permissions.guardrails.maxBatchSize))
  const [cloudDraft, setCloudDraft] = useState(() => String(permissions.guardrails.maxCloudRunsPerTurn))
  const [stepsDraft, setStepsDraft] = useState(() => String(permissions.guardrails.maxToolStepsPerTurn))

  const [sessionScopes, setSessionScopes] = useState<string[]>([])
  const [loadingScopes, setLoadingScopes] = useState(false)
  const [clearingScopes, setClearingScopes] = useState(false)
  const [scopeHint, setScopeHint] = useState('')

  useEffect(() => {
    setBatchDraft(String(permissions.guardrails.maxBatchSize))
  }, [permissions.guardrails.maxBatchSize])

  useEffect(() => {
    setCloudDraft(String(permissions.guardrails.maxCloudRunsPerTurn))
  }, [permissions.guardrails.maxCloudRunsPerTurn])

  useEffect(() => {
    setStepsDraft(String(permissions.guardrails.maxToolStepsPerTurn))
  }, [permissions.guardrails.maxToolStepsPerTurn])

  useEffect(() => {
    if (!activeConversationId) {
      setSessionScopes([])
      setScopeHint('')
      return
    }
    const ac = new AbortController()
    let active = true
    setLoadingScopes(true)
    setScopeHint('')
    void api.getSessionPermissions(activeConversationId, ac.signal)
      .then(res => {
        if (active) setSessionScopes(res.scopes ?? [])
      })
      .catch(() => {
        if (active) setSessionScopes([])
      })
      .finally(() => {
        if (active) setLoadingScopes(false)
      })
    return () => {
      active = false
      ac.abort()
    }
  }, [activeConversationId])

  const trimmedAction = draftAction.trim()
  const actionError = trimmedAction !== '' && !ACTION_PATTERN.test(trimmedAction)
    ? '子动作仅允许 1–40 位字母、数字、_、-、.'
    : ''

  const upsertRule = (rule: Omit<ToolPermissionRule, 'id'>): void => {
    const normalized: Omit<ToolPermissionRule, 'id'> = {
      ...rule,
      tool: rule.tool.trim().toLowerCase(),
      ...(rule.action ? { action: rule.action.trim().toLowerCase() } : {}),
    }
    const key = ruleScopeKey(normalized)
    const existingIdx = permissions.rules.findIndex(r => ruleScopeKey(r) === key)
    if (existingIdx >= 0) {
      const nextRules = permissions.rules.map((r, i) => (
        i === existingIdx ? { ...normalized, id: r.id } : r
      ))
      onChangePermissions({ ...permissions, rules: nextRules })
      return
    }
    if (permissions.rules.length >= 50) return
    const nextRule: ToolPermissionRule = {
      id: `rule-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
      ...normalized,
    }
    onChangePermissions({ ...permissions, rules: [...permissions.rules, nextRule] })
  }

  const handleAddCustomRule = (): void => {
    const tool = draftTool.trim().toLowerCase()
    if (!tool || actionError) return
    upsertRule({
      tool,
      ...(trimmedAction ? { action: trimmedAction.toLowerCase() } : {}),
      computeMode: draftCompute,
      decision: draftDecision,
      ...(draftNote.trim() ? { note: draftNote.trim().slice(0, 120) } : {}),
    })
    setDraftAction('')
    setDraftNote('')
  }

  const removeRule = (id: string): void => {
    onChangePermissions({
      ...permissions,
      rules: permissions.rules.filter(r => r.id !== id),
    })
  }

  const handleGuardrailChange = (
    key: keyof AgentPermissionSettings['guardrails'],
    rawVal: string,
    setDraft: (v: string) => void,
    min: number,
    max: number,
  ): void => {
    setDraft(rawVal)
    const trimmed = rawVal.trim()
    if (!/^\d+$/.test(trimmed)) return
    const parsed = Number.parseInt(trimmed, 10)
    if (Number.isInteger(parsed) && parsed >= min && parsed <= max) {
      onChangePermissions({
        ...permissions,
        guardrails: { ...permissions.guardrails, [key]: parsed },
      })
    }
  }

  const handleGuardrailBlur = (
    key: keyof AgentPermissionSettings['guardrails'],
    rawVal: string,
    setDraft: (v: string) => void,
    min: number,
    max: number,
  ): void => {
    const parsed = Number.parseInt(rawVal.trim(), 10)
    const fallback = permissions.guardrails[key]
    const clamped = Number.isFinite(parsed) ? Math.max(min, Math.min(max, parsed)) : fallback
    setDraft(String(clamped))
    if (clamped !== fallback) {
      onChangePermissions({
        ...permissions,
        guardrails: { ...permissions.guardrails, [key]: clamped },
      })
    }
  }

  const handleClearSessionScopes = async (): Promise<void> => {
    if (!activeConversationId || clearingScopes) return
    setClearingScopes(true)
    setScopeHint('')
    try {
      const res = await api.clearSessionPermissions(activeConversationId)
      setSessionScopes([])
      setScopeHint(res.cleared > 0 ? `已清除 ${res.cleared} 条本会话临时授权` : '当前会话暂无临时授权')
    } catch (err) {
      setScopeHint(err instanceof Error ? err.message : '清除失败')
    } finally {
      setClearingScopes(false)
    }
  }

  const presetMatchesExisting = (presetRule: Omit<ToolPermissionRule, 'id'>): boolean => {
    const key = ruleScopeKey(presetRule)
    return permissions.rules.some(r => ruleScopeKey(r) === key && r.decision === presetRule.decision)
  }

  return (
    <div className="space-y-4 text-xs">
      {/* 默认审批模式 */}
      <div className="space-y-2">
        <div className="flex items-center gap-1.5 font-medium text-[var(--at-ink)]">
          <Shield className="h-3.5 w-3.5 text-[var(--at-accent)]" />
          默认审批模式
        </div>
        <div className="grid grid-cols-1 gap-2 sm:grid-cols-3">
          {([
            { id: 'expensive_only', title: '仅高开销需确认（推荐）', desc: '本机单图直跑；批量生图、云端算力、修改工作流/素材弹窗确认' },
            { id: 'auto', title: '全自动放行', desc: '常规工具不弹窗（显式 Deny/Ask 规则与预算护栏依然生效）' },
            { id: 'strict', title: '严格审批', desc: '所有生图与未列入只读白名单的工具调用均需人工确认' },
          ] as const).map(item => (
            <button
              key={item.id}
              type="button"
              aria-pressed={approvalMode === item.id}
              onClick={() => onChangeApprovalMode(item.id)}
              className={`rounded-xl border p-2.5 text-left transition ${
                approvalMode === item.id
                  ? 'border-[var(--at-accent)] bg-[var(--at-accent-soft)]'
                  : 'border-[var(--at-border)] bg-[var(--at-elevated)] hover:border-[var(--at-border-strong)]'
              }`}
            >
              <div className={`text-xs font-semibold ${approvalMode === item.id ? 'text-[var(--at-accent)]' : 'text-[var(--at-ink)]'}`}>
                {item.title}
              </div>
              <div className="mt-1 text-[11px] leading-relaxed text-[var(--at-ink-muted)]">{item.desc}</div>
            </button>
          ))}
        </div>
      </div>

      {/* 预算与循环护栏 */}
      <div className="space-y-2 rounded-xl border border-[var(--at-border)] bg-[var(--at-elevated)]/60 p-3">
        <div className="font-medium text-[var(--at-ink)]">预算与循环护栏（超出后强制人工确认，无法被自动模式跳过）</div>
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
          <label className="block space-y-1">
            <span className="text-[11px] text-[var(--at-ink-secondary)]">单次批量提醒阈值（0=不限）</span>
            <input
              type="number"
              min={0}
              max={100}
              aria-label="单次批量提醒阈值"
              value={batchDraft}
              onChange={e => handleGuardrailChange('maxBatchSize', e.target.value, setBatchDraft, 0, 100)}
              onBlur={e => handleGuardrailBlur('maxBatchSize', e.target.value, setBatchDraft, 0, 100)}
              className="w-full rounded-lg border border-[var(--at-border-strong)] bg-[var(--at-surface)] px-2.5 py-1.5 font-mono text-xs text-[var(--at-ink)] outline-none focus:border-[var(--at-accent)]"
            />
          </label>
          <label className="block space-y-1">
            <span className="text-[11px] text-[var(--at-ink-secondary)]">单回合云端生图上限（0=不限）</span>
            <input
              type="number"
              min={0}
              max={50}
              aria-label="单回合云端生图上限"
              value={cloudDraft}
              onChange={e => handleGuardrailChange('maxCloudRunsPerTurn', e.target.value, setCloudDraft, 0, 50)}
              onBlur={e => handleGuardrailBlur('maxCloudRunsPerTurn', e.target.value, setCloudDraft, 0, 50)}
              className="w-full rounded-lg border border-[var(--at-border-strong)] bg-[var(--at-surface)] px-2.5 py-1.5 font-mono text-xs text-[var(--at-ink)] outline-none focus:border-[var(--at-accent)]"
            />
          </label>
          <label className="block space-y-1">
            <span className="text-[11px] text-[var(--at-ink-secondary)]">单回合最大工具步数（2–30）</span>
            <input
              type="number"
              min={2}
              max={30}
              aria-label="单回合最大工具步数"
              value={stepsDraft}
              onChange={e => handleGuardrailChange('maxToolStepsPerTurn', e.target.value, setStepsDraft, 2, 30)}
              onBlur={e => handleGuardrailBlur('maxToolStepsPerTurn', e.target.value, setStepsDraft, 2, 30)}
              className="w-full rounded-lg border border-[var(--at-border-strong)] bg-[var(--at-surface)] px-2.5 py-1.5 font-mono text-xs text-[var(--at-ink)] outline-none focus:border-[var(--at-accent)]"
            />
          </label>
        </div>
      </div>

      {/* 本会话临时授权 */}
      {activeConversationId && (
        <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-[var(--at-border)] bg-[var(--at-elevated)]/60 px-3 py-2.5">
          <div className="min-w-0 flex-1 space-y-0.5">
            <div className="font-medium text-[var(--at-ink)]">
              当前会话临时授权（{loadingScopes ? '加载中…' : `${sessionScopes.length} 条`}）
            </div>
            <div className="truncate text-[11px] text-[var(--at-ink-muted)]">
              {scopeHint || (sessionScopes.length > 0 ? sessionScopes.join(' · ') : '通过审批卡点击「本会话始终允许」产生的临时放行会显示在这里')}
            </div>
          </div>
          <button
            type="button"
            disabled={clearingScopes || loadingScopes}
            onClick={() => void handleClearSessionScopes()}
            className="inline-flex shrink-0 items-center gap-1 rounded-lg border border-[var(--at-border-strong)] bg-[var(--at-surface)] px-2.5 py-1.5 text-[11px] text-[var(--at-ink-secondary)] transition hover:border-rose-500/40 hover:text-rose-600 disabled:opacity-45 dark:hover:text-rose-300"
          >
            <RotateCcw className="h-3 w-3" />
            清除本会话临时授权
          </button>
        </div>
      )}

      {/* 细粒度工具权限规则 */}
      <div className="space-y-2.5 rounded-xl border border-[var(--at-border)] bg-[var(--at-elevated)]/60 p-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="font-medium text-[var(--at-ink)]">
            工具权限规则（Allow / Ask / Deny · {permissions.rules.length}/50）
          </div>
          <span className="text-[10px] text-[var(--at-ink-muted)]">
            优先级：禁止 Deny &gt; 预算护栏 &gt; 显式规则 &gt; 本会话允许 &gt; 默认审批模式
          </span>
        </div>

        {/* 常用快捷预设 */}
        <div className="flex flex-wrap gap-1.5">
          {QUICK_RULE_PRESETS.map(p => {
            const exists = presetMatchesExisting(p.rule)
            return (
              <button
                key={p.label}
                type="button"
                disabled={exists || permissions.rules.length >= 50}
                onClick={() => upsertRule(p.rule)}
                className="rounded-md border border-[var(--at-border-strong)] bg-[var(--at-surface)] px-2 py-1 text-[11px] text-[var(--at-ink-secondary)] transition hover:border-[var(--at-accent)] hover:text-[var(--at-accent)] disabled:opacity-40"
              >
                {exists ? `${p.label.replace(/^\+\s*/, '')}（已添加）` : p.label}
              </button>
            )
          })}
        </div>

        {/* 添加规则表单 */}
        <div className="grid grid-cols-1 gap-2 rounded-lg border border-[var(--at-border)] bg-[var(--at-surface)] p-2.5 sm:grid-cols-12">
          <select
            aria-label="规则目标工具"
            value={draftTool}
            onChange={e => setDraftTool(e.target.value)}
            className="rounded-md border border-[var(--at-border-strong)] bg-[var(--at-elevated)] px-2 py-1.5 text-[11px] text-[var(--at-ink)] outline-none focus:border-[var(--at-accent)] sm:col-span-4"
          >
            {TOOL_PRESETS.map(t => (
              <option key={t.value} value={t.value}>{t.label}</option>
            ))}
          </select>
          <input
            aria-label="规则子动作"
            aria-invalid={Boolean(actionError)}
            maxLength={40}
            value={draftAction}
            onChange={e => setDraftAction(e.target.value)}
            placeholder="子动作（可选，如 delete）"
            className="rounded-md border border-[var(--at-border-strong)] bg-[var(--at-elevated)] px-2 py-1.5 text-[11px] text-[var(--at-ink)] outline-none placeholder:text-[var(--at-ink-muted)] focus:border-[var(--at-accent)] sm:col-span-3"
          />
          <select
            aria-label="规则算力范围"
            value={draftCompute}
            onChange={e => setDraftCompute(e.target.value as PermissionComputeScope)}
            className="rounded-md border border-[var(--at-border-strong)] bg-[var(--at-elevated)] px-2 py-1.5 text-[11px] text-[var(--at-ink)] outline-none focus:border-[var(--at-accent)] sm:col-span-2"
          >
            <option value="any">全部算力</option>
            <option value="local">仅本机</option>
            <option value="cloud">仅云端</option>
            <option value="remote">仅远程</option>
          </select>
          <select
            aria-label="规则决策"
            value={draftDecision}
            onChange={e => setDraftDecision(e.target.value as PermissionDecision)}
            className="rounded-md border border-[var(--at-border-strong)] bg-[var(--at-elevated)] px-2 py-1.5 text-[11px] text-[var(--at-ink)] outline-none focus:border-[var(--at-accent)] sm:col-span-3"
          >
            <option value="allow">放行 Allow</option>
            <option value="ask">询问 Ask</option>
            <option value="deny">禁止 Deny</option>
          </select>
          <input
            aria-label="规则备注"
            maxLength={120}
            value={draftNote}
            onChange={e => setDraftNote(e.target.value)}
            placeholder="备注说明（可选）"
            className="rounded-md border border-[var(--at-border-strong)] bg-[var(--at-elevated)] px-2 py-1.5 text-[11px] text-[var(--at-ink)] outline-none placeholder:text-[var(--at-ink-muted)] focus:border-[var(--at-accent)] sm:col-span-9"
          />
          <button
            type="button"
            disabled={Boolean(actionError) || permissions.rules.length >= 50}
            onClick={handleAddCustomRule}
            className="inline-flex items-center justify-center gap-1 rounded-md bg-[var(--at-accent)] px-2.5 py-1.5 text-[11px] font-medium text-[var(--at-accent-fg)] transition hover:bg-[var(--at-accent-hover)] disabled:opacity-45 sm:col-span-3"
          >
            <Plus className="h-3.5 w-3.5" />
            添加规则
          </button>
          {actionError && (
            <div role="alert" className="text-[11px] text-rose-600 sm:col-span-12 dark:text-rose-300">
              {actionError}
            </div>
          )}
        </div>

        {/* 已配置规则列表 */}
        {permissions.rules.length === 0 ? (
          <div className="py-3 text-center text-[11px] text-[var(--at-ink-muted)]">
            暂无自定义规则，当前按上方默认审批模式与护栏执行
          </div>
        ) : (
          <ul className="space-y-1.5">
            {permissions.rules.map(rule => (
              <li
                key={rule.id}
                className="flex flex-wrap items-center gap-2 rounded-lg border border-[var(--at-border)] bg-[var(--at-surface)] px-2.5 py-1.5"
              >
                <span className={`rounded border px-1.5 py-0.5 text-[10px] font-medium ${DECISION_STYLE[rule.decision]}`}>
                  {DECISION_LABEL[rule.decision]}
                </span>
                <span className="font-mono text-[11px] font-medium text-[var(--at-ink)]">
                  {rule.tool}
                  {rule.action ? `:${rule.action}` : ''}
                </span>
                <span className="rounded bg-[var(--at-elevated)] px-1.5 py-0.5 text-[10px] text-[var(--at-ink-secondary)]">
                  {COMPUTE_LABEL[rule.computeMode ?? 'any']}
                </span>
                {rule.note && (
                  <span className="min-w-0 flex-1 truncate text-[11px] text-[var(--at-ink-muted)]">{rule.note}</span>
                )}
                <button
                  type="button"
                  aria-label={`删除规则 ${rule.tool}${rule.action ? `:${rule.action}` : ''} (${rule.computeMode ?? 'any'} / ${rule.decision})`}
                  onClick={() => removeRule(rule.id)}
                  className="ml-auto rounded p-1 text-[var(--at-ink-muted)] hover:bg-[var(--at-hover)] hover:text-rose-500"
                >
                  <Trash2 className="h-3.5 w-3.5" />
                </button>
              </li>
            ))}
          </ul>
        )}
      </div>
    </div>
  )
}
