import { useEffect, useRef, useState } from 'react'
import {
  AlertTriangle,
  BookMarked,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  FileText,
  Loader2,
  Pencil,
  Sparkles,
  UserPlus,
  XCircle,
} from 'lucide-react'
import type { ApproveMemoryProposalInput, MemoryProposalDto, MemoryProposalTargetType } from '@atelier/shared'
import { api, ApiError } from '../../api/client.js'
import { MATERIAL_ROLE_LABELS } from '../materials/index.js'
import {
  buildApproveInputFromDraft,
  createDraftFromPayload,
  MemoryProposalEditor,
  previewPayloadFromDraft,
} from './MemoryProposalEditor.js'
import type { ProposalDraftState } from './MemoryProposalEditor.js'

const TARGET_META: Record<MemoryProposalTargetType, { label: string; icon: typeof BookMarked }> = {
  workflow_skill: { label: '工作流调参经验', icon: BookMarked },
  skill_reference: { label: '技能参考文档', icon: FileText },
  personal_material: { label: '个人素材 / OC', icon: UserPlus },
}

interface HashConflictState {
  message: string
  currentSkillPreview: string
}

interface MemoryProposalCardProps {
  proposal: MemoryProposalDto
  busy?: boolean
  isSnapshot?: boolean
  onApprove: (proposalId: string, input: ApproveMemoryProposalInput) => Promise<void>
  onReject: (proposalId: string) => Promise<void>
}

export function MemoryProposalCard({
  proposal,
  busy,
  isSnapshot,
  onApprove,
  onReject,
}: MemoryProposalCardProps) {
  const [editing, setEditing] = useState(false)
  const [hasEdited, setHasEdited] = useState(false)
  const [draft, setDraft] = useState<ProposalDraftState>(() => createDraftFromPayload(proposal.payload))
  const [submitting, setSubmitting] = useState<'approve' | 'reject' | null>(null)
  const [localError, setLocalError] = useState('')
  const [conflict, setConflict] = useState<HashConflictState | null>(null)
  const [showExisting, setShowExisting] = useState(false)

  const payloadRef = useRef(proposal.payload)
  payloadRef.current = proposal.payload

  useEffect(() => {
    setDraft(createDraftFromPayload(payloadRef.current))
    setHasEdited(false)
    if (proposal.status !== 'pending') {
      setEditing(false)
      setLocalError('')
      setConflict(null)
    }
  }, [proposal.id, proposal.updatedAt, proposal.status])

  useEffect(() => {
    setEditing(false)
    setLocalError('')
    setConflict(null)
    setShowExisting(false)
  }, [proposal.id])

  const meta = TARGET_META[proposal.targetType]
  const Icon = meta.icon
  const isPending = proposal.status === 'pending'
  const controlsDisabled = Boolean(busy || submitting || isSnapshot)
  const snapshotTooltip = isSnapshot ? '正在同步最新提案状态，请稍候' : undefined
  const displayPayload = isPending && hasEdited
    ? previewPayloadFromDraft(proposal.payload, draft)
    : proposal.payload

  const handleApproveClick = async (forceOverwrite = false): Promise<void> => {
    setLocalError('')
    setSubmitting('approve')
    try {
      const input = editing || hasEdited || forceOverwrite
        ? buildApproveInputFromDraft(proposal.payload, draft, forceOverwrite)
        : {}
      await onApprove(proposal.id, input)
      setConflict(null)
      setEditing(false)
      setHasEdited(false)
    } catch (err) {
      if (err instanceof ApiError && err.status === 409 && err.data?.error === 'skill_hash_mismatch') {
        setConflict({
          message: err.message,
          currentSkillPreview: typeof err.data.currentSkillPreview === 'string'
            ? err.data.currentSkillPreview
            : '',
        })
      } else {
        setConflict(null)
        setLocalError(err instanceof Error ? err.message : String(err))
      }
    } finally {
      setSubmitting(null)
    }
  }

  const handleRejectClick = async (): Promise<void> => {
    setLocalError('')
    setConflict(null)
    setSubmitting('reject')
    try {
      await onReject(proposal.id)
      setEditing(false)
    } catch (err) {
      setLocalError(err instanceof Error ? err.message : String(err))
    } finally {
      setSubmitting(null)
    }
  }

  const statusBadge = proposal.status === 'applied' ? (
    <span className="inline-flex items-center gap-1 rounded-full bg-emerald-500/15 px-2 py-0.5 text-[11px] font-medium text-emerald-700 dark:text-emerald-300">
      <CheckCircle2 className="h-3 w-3" />
      已写入
    </span>
  ) : proposal.status === 'rejected' ? (
    <span className="inline-flex items-center gap-1 rounded-full bg-[var(--at-elevated)] px-2 py-0.5 text-[11px] font-medium text-[var(--at-ink-muted)]">
      <XCircle className="h-3 w-3" />
      已忽略
    </span>
  ) : (
    <span className="inline-flex items-center gap-1 rounded-full bg-amber-500/15 px-2 py-0.5 text-[11px] font-medium text-amber-700 dark:text-amber-300">
      <Sparkles className="h-3 w-3" />
      待确认
    </span>
  )

  return (
    <div className="my-2 rounded-xl border border-[var(--at-accent-border)] bg-[var(--at-elevated)]/70 p-3 text-xs">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex min-w-0 items-center gap-2">
          <div className="flex h-6 w-6 shrink-0 items-center justify-center rounded-lg bg-[var(--at-accent-soft)] text-[var(--at-accent)]">
            <Icon className="h-3.5 w-3.5" />
          </div>
          <div className="min-w-0">
            <div className="flex flex-wrap items-center gap-1.5">
              <span className="rounded bg-[var(--at-accent-soft)] px-1.5 py-0.5 text-[10px] font-medium text-[var(--at-accent)]">
                {meta.label}
              </span>
              <span className="truncate font-semibold text-[var(--at-ink)]">{proposal.title}</span>
              {isPending && hasEdited && (
                <span className="rounded bg-amber-500/15 px-1.5 py-0.5 text-[10px] font-medium text-amber-700 dark:text-amber-300">
                  已修改
                </span>
              )}
            </div>
          </div>
        </div>
        {statusBadge}
      </div>

      {proposal.rationale && (
        <p className="mt-1.5 text-[11px] leading-relaxed text-[var(--at-ink-secondary)]">
          {proposal.rationale}
        </p>
      )}

      {/* Target preview */}
      <div className="mt-2.5 space-y-2">
        {displayPayload.targetType === 'workflow_skill' && (
          <div className="space-y-1.5">
            <div className="flex flex-wrap items-center justify-between gap-1 text-[11px] text-[var(--at-ink-muted)]">
              <span>
                目标工作流：<span className="font-mono text-[var(--at-ink)]">{displayPayload.workflowId}</span>
                {' · '}
                {displayPayload.mode === 'replace' ? '全量替换' : '追加到末尾'}
              </span>
              {displayPayload.existingPreview && (
                <button
                  type="button"
                  aria-expanded={showExisting}
                  onClick={() => setShowExisting(v => !v)}
                  className="inline-flex items-center gap-0.5 text-[11px] text-[var(--at-accent)] hover:underline"
                >
                  {showExisting ? <ChevronUp className="h-3 w-3" /> : <ChevronDown className="h-3 w-3" />}
                  {showExisting ? '收起现有尾部' : '查看现有 Skill 尾部'}
                </button>
              )}
            </div>
            {showExisting && displayPayload.existingPreview && (
              <pre className="max-h-36 overflow-auto whitespace-pre-wrap rounded-lg border border-[var(--at-border)] bg-[var(--at-canvas)]/70 p-2 font-mono text-[11px] text-[var(--at-ink-muted)]">
                {displayPayload.existingPreview}
              </pre>
            )}
            {!editing && (
              <pre className="max-h-48 overflow-auto whitespace-pre-wrap rounded-lg border border-[var(--at-border)] bg-[var(--at-surface)] p-2.5 font-mono text-[11px] text-[var(--at-ink)]">
                {displayPayload.content}
              </pre>
            )}
          </div>
        )}

        {displayPayload.targetType === 'skill_reference' && (
          <div className="space-y-1.5">
            <div className="flex flex-wrap items-center gap-1.5 text-[11px] text-[var(--at-ink-muted)]">
              <span>
                目标{displayPayload.skillKind === 'mode' ? '创作模式' : '通用技能'}：
                <span className="font-medium text-[var(--at-ink)]">{displayPayload.skillName}</span>
              </span>
              <span>·</span>
              <span className="font-mono text-[var(--at-ink)]">{displayPayload.referencePath}</span>
              <span className="rounded bg-[var(--at-surface)] px-1.5 py-0.5 text-[10px]">
                {displayPayload.existedBefore ? '覆盖已有文档' : '新建参考文档'}
              </span>
            </div>
            {displayPayload.referenceDescription && !editing && (
              <div className="text-[11px] text-[var(--at-ink-secondary)]">
                摘要：{displayPayload.referenceDescription}
              </div>
            )}
            {!editing && (
              <pre className="max-h-48 overflow-auto whitespace-pre-wrap rounded-lg border border-[var(--at-border)] bg-[var(--at-surface)] p-2.5 font-mono text-[11px] text-[var(--at-ink)]">
                {displayPayload.content}
              </pre>
            )}
          </div>
        )}

        {displayPayload.targetType === 'personal_material' && (
          <div className="space-y-1.5">
            {displayPayload.duplicateNameWarning && isPending && (
              <div className="flex items-start gap-1.5 rounded-lg border border-amber-500/30 bg-amber-500/10 px-2.5 py-1.5 text-[11px] text-amber-800 dark:text-amber-200">
                <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0" />
                <span>{displayPayload.duplicateNameWarning}</span>
              </div>
            )}
            {!editing && (
              <div className="flex gap-3 rounded-lg border border-[var(--at-border)] bg-[var(--at-surface)] p-2.5">
                {displayPayload.assetId ? (
                  <img
                    src={api.assetThumbUrl(displayPayload.assetId)}
                    alt={displayPayload.name}
                    className="h-16 w-16 shrink-0 rounded-lg border border-[var(--at-border)] object-cover"
                  />
                ) : displayPayload.imagePath ? (
                  <img
                    src={api.mediaUrl(displayPayload.imagePath)}
                    alt={displayPayload.name}
                    className="h-16 w-16 shrink-0 rounded-lg border border-[var(--at-border)] object-cover"
                  />
                ) : null}
                <div className="min-w-0 flex-1 space-y-1">
                  <div className="flex flex-wrap items-center gap-1.5">
                    <span className="font-semibold text-[var(--at-ink)]">{displayPayload.name}</span>
                    {displayPayload.en && (
                      <span className="font-mono text-[10px] text-[var(--at-ink-muted)]">{displayPayload.en}</span>
                    )}
                    <span className="rounded bg-[var(--at-elevated)] px-1.5 py-0.5 text-[10px] text-[var(--at-ink-secondary)]">
                      {MATERIAL_ROLE_LABELS[displayPayload.role]}
                    </span>
                    {displayPayload.taxonomy.length > 0 && (
                      <span className="text-[10px] text-[var(--at-ink-muted)]">
                        {displayPayload.taxonomy.join(' / ')}
                      </span>
                    )}
                    {displayPayload.adult && (
                      <span className="rounded bg-rose-500/15 px-1.5 py-0.5 text-[10px] text-rose-600 dark:text-rose-300">
                        成人向
                      </span>
                    )}
                  </div>
                  {displayPayload.tags.length > 0 && (
                    <div className="flex flex-wrap gap-1">
                      {displayPayload.tags.map(tag => (
                        <span
                          key={tag}
                          className="rounded-full bg-[var(--at-elevated)] px-1.5 py-0.5 text-[10px] text-[var(--at-ink-secondary)]"
                        >
                          {tag}
                        </span>
                      ))}
                    </div>
                  )}
                  {displayPayload.prompt && (
                    <div className="line-clamp-2 font-mono text-[11px] text-[var(--at-ink-secondary)]">
                      {displayPayload.prompt}
                    </div>
                  )}
                  {displayPayload.description && (
                    <div className="line-clamp-2 text-[11px] text-[var(--at-ink-muted)]">
                      {displayPayload.description}
                    </div>
                  )}
                </div>
              </div>
            )}
          </div>
        )}

        {editing && isPending && (
          <MemoryProposalEditor
            payload={proposal.payload}
            draft={draft}
            disabled={controlsDisabled}
            onChange={next => {
              setHasEdited(true)
              setDraft(next)
            }}
          />
        )}
      </div>

      {conflict && isPending && (
        <div role="alert" className="mt-2.5 space-y-2 rounded-lg border border-amber-500/40 bg-amber-500/10 p-2.5 text-[11px] text-amber-800 dark:text-amber-200">
          <div className="flex items-start gap-1.5 font-medium">
            <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0" />
            <span>{conflict.message}</span>
          </div>
          {conflict.currentSkillPreview && (
            <pre className="max-h-32 overflow-auto whitespace-pre-wrap rounded border border-amber-500/25 bg-[var(--at-canvas)]/80 p-2 font-mono text-[10px] text-[var(--at-ink)]">
              {conflict.currentSkillPreview}
            </pre>
          )}
          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              disabled={controlsDisabled}
              title={snapshotTooltip}
              onClick={() => void handleApproveClick(true)}
              className="inline-flex items-center gap-1 rounded-lg bg-amber-600 px-2.5 py-1 text-[11px] font-medium text-white hover:bg-amber-700 disabled:opacity-50"
            >
              {submitting === 'approve' && <Loader2 className="h-3 w-3 animate-spin" />}
              强制覆盖写入
            </button>
            <button
              type="button"
              disabled={controlsDisabled}
              onClick={() => setConflict(null)}
              className="rounded-lg border border-amber-500/40 px-2 py-1 text-[11px] hover:bg-amber-500/15"
            >
              取消
            </button>
          </div>
        </div>
      )}

      {isPending && localError && (
        <div role="alert" className="mt-2 rounded-lg border border-rose-500/30 bg-rose-500/10 px-2.5 py-1.5 text-[11px] text-rose-700 dark:text-rose-200">
          {localError}
        </div>
      )}

      {proposal.status === 'applied' && proposal.appliedResult?.message && (
        <div className="mt-2 rounded-lg border border-emerald-500/30 bg-emerald-500/10 px-2.5 py-1.5 text-[11px] text-emerald-700 dark:text-emerald-200">
          {proposal.appliedResult.message}
        </div>
      )}

      {isPending && (
        <div className="mt-3 flex flex-wrap items-center justify-between gap-2 border-t border-[var(--at-border)] pt-2.5">
          <div className="flex items-center gap-2">
            <button
              type="button"
              aria-expanded={editing}
              disabled={controlsDisabled}
              title={snapshotTooltip}
              onClick={() => setEditing(v => !v)}
              className="inline-flex items-center gap-1 rounded-lg border border-[var(--at-border)] bg-[var(--at-surface)] px-2.5 py-1 text-[11px] text-[var(--at-ink-secondary)] hover:border-[var(--at-accent)] hover:text-[var(--at-ink)] disabled:opacity-50"
            >
              <Pencil className="h-3 w-3" />
              {editing ? '完成编辑预览' : '编辑后再确认'}
            </button>
            {hasEdited && (
              <button
                type="button"
                disabled={controlsDisabled}
                onClick={() => {
                  setDraft(createDraftFromPayload(proposal.payload))
                  setHasEdited(false)
                }}
                className="rounded-lg px-2 py-1 text-[11px] text-[var(--at-ink-muted)] hover:bg-[var(--at-surface)] hover:text-[var(--at-ink)] disabled:opacity-50"
              >
                还原
              </button>
            )}
          </div>
          <div className="flex items-center gap-2">
            <button
              type="button"
              disabled={controlsDisabled}
              title={snapshotTooltip}
              onClick={() => void handleRejectClick()}
              className="inline-flex items-center gap-1 rounded-lg border border-[var(--at-border)] bg-[var(--at-surface)] px-2.5 py-1 text-[11px] text-[var(--at-ink-secondary)] hover:bg-[var(--at-elevated)] disabled:opacity-50"
            >
              {submitting === 'reject' && <Loader2 className="h-3 w-3 animate-spin" />}
              忽略
            </button>
            <button
              type="button"
              disabled={controlsDisabled}
              title={snapshotTooltip}
              onClick={() => void handleApproveClick(false)}
              className="inline-flex items-center gap-1 rounded-lg bg-[var(--at-accent)] px-3 py-1 text-[11px] font-medium text-[var(--at-accent-fg)] hover:bg-[var(--at-accent-hover)] disabled:opacity-50"
            >
              {submitting === 'approve' && <Loader2 className="h-3 w-3 animate-spin" />}
              确认写入
            </button>
          </div>
        </div>
      )}
    </div>
  )
}
