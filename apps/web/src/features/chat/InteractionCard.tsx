import { useEffect, useMemo, useRef, useState } from 'react'
import { Check, ChevronDown, ChevronRight, HelpCircle, Loader2, ShieldAlert, X } from 'lucide-react'
import type {
  AskUserAnswerEntry,
  AskUserInteractionDto,
  InteractionResponsePayload,
  PendingInteractionDto,
  ToolApprovalInteractionDto,
} from '@atelier/shared'

interface InteractionCardProps {
  interaction: PendingInteractionDto
  onRespond: (interactionId: string, payload: InteractionResponsePayload, conversationId?: string) => Promise<boolean>
}

function AskUserCard({
  interaction,
  onRespond,
}: {
  interaction: AskUserInteractionDto
  onRespond: (interactionId: string, payload: InteractionResponsePayload, conversationId?: string) => Promise<boolean>
}) {
  const [selectedByQ, setSelectedByQ] = useState<Record<string, string[]>>({})
  const [customByQ, setCustomByQ] = useState<Record<string, string>>({})
  const [submitting, setSubmitting] = useState(false)
  const [error, setError] = useState('')
  const submittingRef = useRef(false)
  const mountedRef = useRef(true)

  useEffect(() => {
    mountedRef.current = true
    return () => { mountedRef.current = false }
  }, [])

  useEffect(() => {
    setSelectedByQ({})
    setCustomByQ({})
    setSubmitting(false)
    submittingRef.current = false
    setError('')
  }, [interaction.id])

  const canSubmit = useMemo(
    () => interaction.questions.every(q => {
      const sel = selectedByQ[q.id] ?? []
      const custom = (customByQ[q.id] ?? '').trim()
      return sel.length > 0 || custom.length > 0
    }),
    [interaction.questions, selectedByQ, customByQ],
  )

  const toggleOption = (qId: string, label: string, multiSelect?: boolean): void => {
    setSelectedByQ(prev => {
      const cur = prev[qId] ?? []
      if (multiSelect) {
        return { ...prev, [qId]: cur.includes(label) ? cur.filter(x => x !== label) : [...cur, label] }
      }
      return { ...prev, [qId]: cur.includes(label) ? [] : [label] }
    })
  }

  const handleSubmit = async (cancelled: boolean): Promise<void> => {
    if (submittingRef.current) return
    submittingRef.current = true
    setSubmitting(true)
    setError('')
    try {
      const answers: Record<string, AskUserAnswerEntry> = {}
      if (!cancelled) {
        for (const q of interaction.questions) {
          const customText = (customByQ[q.id] ?? '').trim()
          answers[q.id] = {
            selected: selectedByQ[q.id] ?? [],
            ...(customText ? { customText } : {}),
          }
        }
      }
      const ok = await onRespond(interaction.id, { kind: 'ask_user', cancelled, answers }, interaction.conversationId)
      if (!ok && mountedRef.current) setError('提交选择失败，请重试')
    } catch (err) {
      if (mountedRef.current) setError(err instanceof Error ? err.message : '提交选择失败')
    } finally {
      submittingRef.current = false
      if (mountedRef.current) setSubmitting(false)
    }
  }

  return (
    <div
      role="region"
      aria-label={interaction.title || '请确认你的创作偏好'}
      className="rounded-xl border border-[var(--at-accent-border)] bg-[var(--at-surface)] p-3.5 text-xs shadow-sm"
    >
      <div className="mb-2.5 flex items-center gap-2">
        <HelpCircle className="h-4 w-4 shrink-0 text-[var(--at-accent)]" />
        <div className="font-semibold text-[var(--at-ink)]">
          {interaction.title || '请确认你的创作偏好'}
        </div>
        <span className="ml-auto rounded-full bg-[var(--at-accent-soft)] px-2 py-0.5 text-[10px] font-medium text-[var(--at-accent)]">
          等待选择
        </span>
      </div>

      <div className="space-y-3">
        {interaction.questions.map((q, idx) => {
          const selected = selectedByQ[q.id] ?? []
          return (
            <div key={q.id} className="space-y-1.5 rounded-lg border border-[var(--at-border)] bg-[var(--at-elevated)]/60 p-2.5">
              <div className="flex items-baseline justify-between gap-2">
                <div className="font-medium text-[var(--at-ink)]">
                  {interaction.questions.length > 1 ? `${idx + 1}. ` : ''}{q.question}
                </div>
                {q.multiSelect && (
                  <span className="shrink-0 text-[10px] text-[var(--at-ink-muted)]">可多选</span>
                )}
              </div>

              <div className="flex flex-wrap gap-1.5">
                {q.options.map(opt => {
                  const active = selected.includes(opt.label)
                  return (
                    <button
                      key={opt.label}
                      type="button"
                      disabled={submitting}
                      aria-pressed={active}
                      onClick={() => toggleOption(q.id, opt.label, q.multiSelect)}
                      className={`flex flex-col items-start rounded-lg border px-2.5 py-1.5 text-left transition disabled:opacity-45 ${
                        active
                          ? 'border-[var(--at-accent)] bg-[var(--at-accent-soft)] text-[var(--at-accent)]'
                          : 'border-[var(--at-border-strong)] bg-[var(--at-surface)] text-[var(--at-ink)] hover:border-[var(--at-accent-border)]'
                      }`}
                    >
                      <span className="inline-flex items-center gap-1 text-[11px] font-medium">
                        {active && <Check className="h-3 w-3 shrink-0" />}
                        {opt.label}
                        {opt.recommended && (
                          <span className="rounded bg-emerald-500/15 px-1 py-0.5 text-[9px] font-medium text-emerald-700 dark:text-emerald-300">
                            推荐
                          </span>
                        )}
                      </span>
                      {opt.description && (
                        <span className="mt-0.5 text-[10px] text-[var(--at-ink-muted)]">{opt.description}</span>
                      )}
                    </button>
                  )
                })}
              </div>

              {q.allowCustom !== false && (
                <input
                  value={customByQ[q.id] ?? ''}
                  disabled={submitting}
                  onChange={e => setCustomByQ(prev => ({ ...prev, [q.id]: e.target.value }))}
                  placeholder="或输入自定义补充说明（可选）…"
                  aria-label={`${q.question} 自定义补充`}
                  className="mt-1 w-full rounded-md border border-[var(--at-border)] bg-[var(--at-surface)] px-2.5 py-1 text-[11px] text-[var(--at-ink)] outline-none placeholder:text-[var(--at-ink-muted)] focus:border-[var(--at-accent)]"
                />
              )}
            </div>
          )
        })}
      </div>

      {error && (
        <div role="alert" className="mt-2 rounded-lg bg-rose-500/15 px-2.5 py-1.5 text-[11px] text-rose-700 dark:text-rose-200">
          {error}
        </div>
      )}

      <div className="mt-3 flex items-center justify-end gap-2">
        <button
          type="button"
          disabled={submitting}
          onClick={() => void handleSubmit(true)}
          className="inline-flex items-center gap-1 rounded-lg border border-[var(--at-border-strong)] bg-[var(--at-elevated)] px-3 py-1.5 text-[11px] text-[var(--at-ink-secondary)] transition hover:bg-[var(--at-hover)] hover:text-[var(--at-ink)] disabled:opacity-45"
        >
          <X className="h-3.5 w-3.5" />
          跳过
        </button>
        <button
          type="button"
          disabled={submitting || !canSubmit}
          onClick={() => void handleSubmit(false)}
          className="inline-flex items-center gap-1 rounded-lg bg-[var(--at-accent)] px-3.5 py-1.5 text-[11px] font-semibold text-[var(--at-accent-fg)] transition hover:bg-[var(--at-accent-hover)] disabled:opacity-45"
        >
          {submitting ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Check className="h-3.5 w-3.5" />}
          提交选择
        </button>
      </div>
    </div>
  )
}

function ToolApprovalCard({
  interaction,
  onRespond,
}: {
  interaction: ToolApprovalInteractionDto
  onRespond: (interactionId: string, payload: InteractionResponsePayload, conversationId?: string) => Promise<boolean>
}) {
  const initialJson = useMemo(() => JSON.stringify(interaction.args, null, 2), [interaction.args])
  const [showArgs, setShowArgs] = useState(false)
  const [argsDraft, setArgsDraft] = useState(initialJson)
  const [rejectReason, setRejectReason] = useState('')
  const [submittingAction, setSubmittingAction] = useState<'approve' | 'remember' | 'reject' | null>(null)
  const submitting = submittingAction !== null
  const [error, setError] = useState('')
  const submittingRef = useRef(false)
  const mountedRef = useRef(true)

  useEffect(() => {
    mountedRef.current = true
    return () => { mountedRef.current = false }
  }, [])

  useEffect(() => {
    setShowArgs(false)
    setArgsDraft(initialJson)
    setRejectReason('')
    setSubmittingAction(null)
    submittingRef.current = false
    setError('')
  }, [interaction.id, initialJson])

  const parsedDraft = useMemo(() => {
    if (argsDraft === initialJson) return { valid: true as const, edited: false, value: undefined }
    try {
      const parsed: unknown = JSON.parse(argsDraft)
      if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
        return { valid: false as const, error: '工具参数必须是 JSON 对象（{ ... }）' }
      }
      return { valid: true as const, edited: true, value: parsed as Record<string, unknown> }
    } catch (err) {
      return { valid: false as const, error: `JSON 语法错误：${err instanceof Error ? err.message : String(err)}` }
    }
  }, [argsDraft, initialJson])

  const handleDecision = async (decision: 'approve' | 'reject', rememberForSession = false): Promise<void> => {
    if (submittingRef.current) return
    if (decision === 'approve' && !parsedDraft.valid) return
    submittingRef.current = true
    setSubmittingAction(decision === 'reject' ? 'reject' : rememberForSession ? 'remember' : 'approve')
    setError('')
    try {
      const payload: InteractionResponsePayload = decision === 'approve'
        ? {
            kind: 'tool_approval',
            decision: 'approve',
            ...(rememberForSession ? { rememberForSession: true } : {}),
            ...(parsedDraft.valid && parsedDraft.edited ? { editedArgs: parsedDraft.value } : {}),
          }
        : {
            kind: 'tool_approval',
            decision: 'reject',
            ...(rejectReason.trim() ? { reason: rejectReason.trim() } : {}),
          }
      const ok = await onRespond(interaction.id, payload, interaction.conversationId)
      if (!ok && mountedRef.current) setError('提交审批结果失败，请重试')
    } catch (err) {
      if (mountedRef.current) setError(err instanceof Error ? err.message : '提交审批结果失败')
    } finally {
      submittingRef.current = false
      if (mountedRef.current) setSubmittingAction(null)
    }
  }

  const isBudgetGuardrail = Boolean(interaction.budgetGuardrail)
  const isHighRisk = interaction.riskLevel === 'high'
  const argsErrorId = `args-error-${interaction.id}`

  return (
    <div
      role="region"
      aria-label={`操作审批：${interaction.toolName}`}
      className={`rounded-xl border p-3.5 text-xs shadow-sm ${
        isBudgetGuardrail
          ? 'border-rose-500/45 bg-rose-500/8'
          : isHighRisk
            ? 'border-amber-500/45 bg-amber-500/8'
            : 'border-[var(--at-accent-border)] bg-[var(--at-surface)]'
      }`}
    >
      <div className="flex flex-wrap items-center gap-2">
        <ShieldAlert
          className={`h-4 w-4 shrink-0 ${
            isBudgetGuardrail
              ? 'text-rose-600 dark:text-rose-300'
              : isHighRisk
                ? 'text-amber-600 dark:text-amber-300'
                : 'text-[var(--at-accent)]'
          }`}
        />
        <span className="font-semibold text-[var(--at-ink)]">{interaction.reason}</span>
        <span className="rounded bg-[var(--at-elevated)] px-1.5 py-0.5 font-mono text-[10px] text-[var(--at-ink-secondary)]">
          {interaction.toolName}
        </span>
        <span
          className={`ml-auto rounded-full px-2 py-0.5 text-[10px] font-medium ${
            isBudgetGuardrail
              ? 'bg-rose-500/20 text-rose-700 dark:text-rose-200'
              : isHighRisk
                ? 'bg-amber-500/20 text-amber-700 dark:text-amber-200'
                : 'bg-[var(--at-accent-soft)] text-[var(--at-accent)]'
          }`}
        >
          {isBudgetGuardrail ? '超出预算护栏' : isHighRisk ? '高开销确认' : '写入确认'}
        </span>
      </div>

      <div className="mt-1.5 text-[11px] text-[var(--at-ink-secondary)]">
        {interaction.summary}
      </div>
      {isBudgetGuardrail && (
        <div className="mt-1 text-[11px] text-rose-700 dark:text-rose-300">
          已触发预算护栏，需单次人工确认（无法加入本会话始终允许）
        </div>
      )}
      {!isBudgetGuardrail && interaction.scopeKey && interaction.scopeLabel && (
        <div className="mt-1 text-[11px] text-[var(--at-ink-muted)]">
          {interaction.scopeLabel}
        </div>
      )}

      <div className="mt-2.5">
        <button
          type="button"
          aria-expanded={showArgs}
          onClick={() => setShowArgs(v => !v)}
          className="inline-flex items-center gap-1 text-[11px] font-medium text-[var(--at-ink-secondary)] hover:text-[var(--at-ink)]"
        >
          {showArgs ? <ChevronDown className="h-3.5 w-3.5" /> : <ChevronRight className="h-3.5 w-3.5" />}
          {showArgs ? '收起参数 JSON' : '查看 / 修改参数 JSON'}
        </button>

        {showArgs && (
          <div className="mt-1.5">
            <textarea
              aria-label="编辑工具参数 JSON"
              aria-invalid={!parsedDraft.valid}
              aria-describedby={!parsedDraft.valid ? argsErrorId : undefined}
              rows={6}
              spellCheck={false}
              disabled={submitting}
              value={argsDraft}
              onChange={e => setArgsDraft(e.target.value)}
              className="w-full rounded-lg border border-[var(--at-border-strong)] bg-[var(--at-surface)] p-2 font-mono text-[11px] text-[var(--at-ink)] outline-none focus:border-[var(--at-accent)]"
            />
          </div>
        )}
        {!parsedDraft.valid && (
          <div id={argsErrorId} role="alert" className="mt-1 text-[11px] text-rose-600 dark:text-rose-300">
            {parsedDraft.error}
          </div>
        )}
      </div>

      <div className="mt-2.5 flex flex-wrap items-center gap-2">
        <input
          value={rejectReason}
          disabled={submitting}
          onChange={e => setRejectReason(e.target.value)}
          placeholder="拒绝原因（可选，将反馈给模型调整方案）…"
          aria-label="拒绝原因"
          className="min-w-[180px] flex-1 rounded-lg border border-[var(--at-border)] bg-[var(--at-surface)] px-2.5 py-1.5 text-[11px] text-[var(--at-ink)] outline-none placeholder:text-[var(--at-ink-muted)] focus:border-[var(--at-accent)]"
        />
        <button
          type="button"
          disabled={submitting}
          onClick={() => void handleDecision('reject')}
          className="inline-flex items-center gap-1 rounded-lg border border-rose-500/35 bg-rose-500/10 px-3 py-1.5 text-[11px] font-medium text-rose-700 transition hover:bg-rose-500/20 disabled:opacity-45 dark:text-rose-200"
        >
          {submittingAction === 'reject' ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <X className="h-3.5 w-3.5" />}
          拒绝
        </button>
        {interaction.scopeKey && !isBudgetGuardrail && (
          <button
            type="button"
            disabled={submitting || !parsedDraft.valid}
            title={interaction.scopeLabel || '本会话内同类操作不再弹窗确认'}
            onClick={() => void handleDecision('approve', true)}
            className="inline-flex items-center gap-1 rounded-lg border border-[var(--at-accent-border)] bg-[var(--at-accent-soft)] px-2.5 py-1.5 text-[11px] font-medium text-[var(--at-accent)] transition hover:opacity-90 disabled:opacity-45"
          >
            {submittingAction === 'remember' && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
            {parsedDraft.valid && parsedDraft.edited ? '应用修改并本会话允许' : '本会话始终允许'}
          </button>
        )}
        <button
          type="button"
          disabled={submitting || !parsedDraft.valid}
          onClick={() => void handleDecision('approve', false)}
          className="inline-flex items-center gap-1 rounded-lg bg-[var(--at-accent)] px-3.5 py-1.5 text-[11px] font-semibold text-[var(--at-accent-fg)] transition hover:bg-[var(--at-accent-hover)] disabled:opacity-45"
        >
          {submittingAction === 'approve' ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Check className="h-3.5 w-3.5" />}
          {parsedDraft.valid && parsedDraft.edited ? '批准并应用修改' : '批准执行'}
        </button>
      </div>

      {error && (
        <div role="alert" className="mt-2 rounded-lg bg-rose-500/15 px-2.5 py-1.5 text-[11px] text-rose-700 dark:text-rose-200">
          {error}
        </div>
      )}
    </div>
  )
}

export function InteractionCard({ interaction, onRespond }: InteractionCardProps) {
  if (interaction.kind === 'ask_user') {
    return <AskUserCard interaction={interaction} onRespond={onRespond} />
  }
  return <ToolApprovalCard interaction={interaction} onRespond={onRespond} />
}
