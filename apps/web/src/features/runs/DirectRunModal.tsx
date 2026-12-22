import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { ChevronDown, ChevronRight, Loader2, Play } from 'lucide-react'
import type { DirectRunResult, WorkflowSlotDto, WorkflowSurfaceDto } from '@atelier/shared'
import { api } from '../../api/client.js'
import { Banner, Modal, ModalHeader } from '../../components/index.js'
import { DirectRunSlotField, isBooleanSlot, isNumericSlot, isSeedSlot } from './DirectRunSlotField.js'

export interface DirectRunDraft {
  workflowId: string
  initialVars?: Record<string, unknown>
  sourcePromptId?: string
  sourceAssetId?: string
  title?: string
}

interface DirectRunModalProps {
  initial: DirectRunDraft
  conversationId?: string | null
  onClose: () => void
  onSubmitted: (res: DirectRunResult) => void
}

const COUNT_OPTIONS = [1, 2, 4] as const

function buildInitialVars(surface: WorkflowSurfaceDto, rawInitial?: Record<string, unknown>): Record<string, unknown> {
  const out: Record<string, unknown> = {}
  for (const slot of surface.inputs) {
    if (rawInitial && slot.name in rawInitial && rawInitial[slot.name] !== undefined) {
      out[slot.name] = rawInitial[slot.name]
    } else if (slot.default !== undefined) {
      out[slot.name] = slot.default
    } else {
      out[slot.name] = isBooleanSlot(slot) ? false : ''
    }
  }
  return out
}

function buildPayloadVars(
  surface: WorkflowSurfaceDto,
  draftVars: Record<string, unknown>,
  onlySlots?: ReadonlySet<string>,
): Record<string, unknown> {
  const out: Record<string, unknown> = {}
  for (const slot of surface.inputs) {
    if (onlySlots && !onlySlots.has(slot.name)) continue
    const val = draftVars[slot.name]
    if (val === undefined || val === '') continue
    if (isNumericSlot(slot) || isSeedSlot(slot)) {
      const n = typeof val === 'number' ? val : Number(val)
      if (Number.isFinite(n)) out[slot.name] = n
      continue
    }
    out[slot.name] = val
  }
  return out
}

export function DirectRunModal({ initial, conversationId, onClose, onSubmitted }: DirectRunModalProps) {
  const [surface, setSurface] = useState<WorkflowSurfaceDto | null>(null)
  const [loading, setLoading] = useState(true)
  const [vars, setVars] = useState<Record<string, unknown>>({})
  const [touchedSlots, setTouchedSlots] = useState<Set<string>>(() => new Set())
  const [mediaLabels, setMediaLabels] = useState<Record<string, string>>({})
  const [uploadingCount, setUploadingCount] = useState(0)
  const [preset, setPreset] = useState('')
  const [seedMode, setSeedMode] = useState<'keep' | 'random'>('random')
  const [count, setCount] = useState<number>(1)
  const [advancedOpen, setAdvancedOpen] = useState(false)
  const [submitting, setSubmitting] = useState(false)
  const [error, setError] = useState('')
  const initialVarsRef = useRef(initial.initialVars)
  initialVarsRef.current = initial.initialVars

  useEffect(() => {
    let cancelled = false
    setLoading(true)
    setError('')
    setTouchedSlots(new Set())
    setMediaLabels({})
    setPreset('')
    setSeedMode('random')
    setCount(1)
    setAdvancedOpen(false)
    void api.getWorkflowDetail(initial.workflowId)
      .then(detail => {
        if (cancelled) return
        setSurface(detail)
        setVars(buildInitialVars(detail, initialVarsRef.current))
      })
      .catch(err => {
        if (cancelled) return
        setError(err instanceof Error ? err.message : '加载工作流参数定义失败')
      })
      .finally(() => {
        if (!cancelled) setLoading(false)
      })
    return () => { cancelled = true }
  }, [initial.workflowId, initial.sourcePromptId, initial.sourceAssetId])

  const { basicSlots, advancedSlots } = useMemo(() => {
    const list = surface?.inputs ?? []
    const basic: WorkflowSlotDto[] = []
    const advanced: WorkflowSlotDto[] = []
    for (const slot of list) {
      if (slot.group === 'basic') basic.push(slot)
      else advanced.push(slot)
    }
    return { basicSlots: basic, advancedSlots: advanced }
  }, [surface])

  const effectiveSeedMode: 'keep' | 'random' = count > 1 ? 'random' : seedMode
  const isBusy = submitting || uploadingCount > 0
  const safeClose = useCallback(() => {
    if (!submitting) onClose()
  }, [submitting, onClose])
  const handleUploadingDelta = useCallback((delta: 1 | -1) => {
    setUploadingCount(prev => Math.max(0, prev + delta))
  }, [])

  const handleSubmit = async (): Promise<void> => {
    if (!surface || isBusy) return
    setSubmitting(true)
    setError('')
    try {
      // When a preset is selected, send only slots explicitly touched by the user so preset values take effect.
      const payloadVars = buildPayloadVars(surface, vars, preset ? touchedSlots : undefined)
      const res = await api.submitDirectRun({
        workflowId: surface.workflowId,
        vars: payloadVars,
        ...(preset ? { preset } : {}),
        ...(conversationId ? { conversationId } : {}),
        ...(initial.sourcePromptId ? { sourcePromptId: initial.sourcePromptId } : {}),
        ...(initial.sourceAssetId ? { sourceAssetId: initial.sourceAssetId } : {}),
        seedMode: effectiveSeedMode,
        count,
      })
      onSubmitted(res)
      onClose()
    } catch (err) {
      setError(err instanceof Error ? err.message : '参数直出提交失败')
    } finally {
      setSubmitting(false)
    }
  }

  return (
    <Modal ariaLabel="微调参数直出" onClose={safeClose} size="2xl" closeOnBackdrop={false} closeOnEscape={!submitting}>
      <ModalHeader
        title={`微调参数直出 · ${surface?.title || initial.title || initial.workflowId}`}
        subtitle="绕过 LLM 直接提交 ComfyUI（0 Token · 静默更新卡片与资产库）"
        onClose={safeClose}
        className="px-5 py-3.5"
      />

      <div className="flex-1 space-y-4 overflow-y-auto px-5 py-4">
        {error && <Banner tone="error" message={error} onDismiss={() => setError('')} />}

        {loading ? (
          <div className="flex items-center justify-center gap-2 py-12 text-xs text-[var(--at-ink-muted)]">
            <Loader2 className="h-4 w-4 animate-spin text-[var(--at-accent)]" />
            正在读取工作流参数槽位…
          </div>
        ) : surface ? (
          <>
            <div className="grid gap-3 rounded-xl border border-[var(--at-border)] bg-[var(--at-elevated)]/60 p-3 text-xs sm:grid-cols-3">
              <div className="space-y-1">
                <span className="text-[11px] text-[var(--at-ink-secondary)]">生成张数</span>
                <div className="flex items-center gap-1">
                  {COUNT_OPTIONS.map(n => (
                    <button
                      key={n}
                      type="button"
                      aria-pressed={count === n}
                      disabled={submitting}
                      onClick={() => setCount(n)}
                      className={`flex-1 rounded-lg border py-1 text-xs font-medium transition ${
                        count === n
                          ? 'border-[var(--at-accent-border)] bg-[var(--at-accent-soft)] text-[var(--at-accent)]'
                          : 'border-[var(--at-border)] bg-[var(--at-surface)] text-[var(--at-ink-secondary)] hover:bg-[var(--at-hover)]'
                      }`}
                    >
                      {n} 张
                    </button>
                  ))}
                </div>
              </div>

              <div className="space-y-1">
                <span className="text-[11px] text-[var(--at-ink-secondary)]">Seed 策略</span>
                <div className="flex items-center gap-1">
                  <button
                    type="button"
                    aria-pressed={effectiveSeedMode === 'random'}
                    disabled={submitting}
                    onClick={() => setSeedMode('random')}
                    className={`flex-1 rounded-lg border py-1 text-xs font-medium transition ${
                      effectiveSeedMode === 'random'
                        ? 'border-[var(--at-accent-border)] bg-[var(--at-accent-soft)] text-[var(--at-accent)]'
                        : 'border-[var(--at-border)] bg-[var(--at-surface)] text-[var(--at-ink-secondary)] hover:bg-[var(--at-hover)]'
                    }`}
                  >
                    随机新种
                  </button>
                  <button
                    type="button"
                    aria-pressed={effectiveSeedMode === 'keep'}
                    disabled={submitting || count > 1}
                    title={count > 1 ? '多张生成自动为每张分配随机种子' : '保持表单中填写的种子值'}
                    onClick={() => setSeedMode('keep')}
                    className={`flex-1 rounded-lg border py-1 text-xs font-medium transition disabled:cursor-not-allowed disabled:opacity-45 ${
                      effectiveSeedMode === 'keep'
                        ? 'border-[var(--at-accent-border)] bg-[var(--at-accent-soft)] text-[var(--at-accent)]'
                        : 'border-[var(--at-border)] bg-[var(--at-surface)] text-[var(--at-ink-secondary)] hover:bg-[var(--at-hover)]'
                    }`}
                  >
                    锁定当前
                  </button>
                </div>
              </div>

              <label className="block space-y-1">
                <span className="text-[11px] text-[var(--at-ink-secondary)]">快捷预设</span>
                <select
                  aria-label="快捷预设"
                  value={preset}
                  disabled={submitting || surface.presets.length === 0}
                  onChange={e => setPreset(e.target.value)}
                  className="at-input py-1 text-xs disabled:opacity-50"
                >
                  <option value="">
                    {surface.presets.length === 0 ? '该工作流无预设' : '不套用预设（按表单）'}
                  </option>
                  {surface.presets.map(p => (
                    <option key={p} value={p}>{p}</option>
                  ))}
                </select>
              </label>
            </div>

            {(count > 1 || preset) && (
              <div className="space-y-0.5 text-[11px] text-[var(--at-ink-muted)]">
                {count > 1 && <div>提示：一次生成 {count} 张时，后端会自动为每张分配不同随机 Seed 并行排队出图。</div>}
                {preset && <div>已选用预设「{preset}」：未手动改动的参数将沿用预设值，你修改过的字段会覆盖预设。</div>}
              </div>
            )}

            <div className="space-y-3">
              {basicSlots.length === 0 && advancedSlots.length === 0 ? (
                <div className="rounded-lg border border-dashed border-[var(--at-border-strong)] p-4 text-center text-xs text-[var(--at-ink-muted)]">
                  该工作流未暴露可编辑参数槽位，可直接按默认配置提交。
                </div>
              ) : (
                basicSlots.map(slot => (
                  <DirectRunSlotField
                    key={slot.name}
                    slot={slot}
                    value={vars[slot.name]}
                    mediaLabel={mediaLabels[slot.name]}
                    seedRandomized={effectiveSeedMode === 'random'}
                    disabled={submitting}
                    onChange={(next, label) => {
                      setVars(prev => ({ ...prev, [slot.name]: next }))
                      setTouchedSlots(prev => (prev.has(slot.name) ? prev : new Set(prev).add(slot.name)))
                      if (label !== undefined) setMediaLabels(prev => ({ ...prev, [slot.name]: label }))
                    }}
                    onUploadError={setError}
                    onUploadingChange={handleUploadingDelta}
                  />
                ))
              )}
            </div>

            {advancedSlots.length > 0 && (
              <div className="rounded-xl border border-[var(--at-border)] bg-[var(--at-elevated)]/30">
                <button
                  type="button"
                  aria-expanded={advancedOpen}
                  onClick={() => setAdvancedOpen(v => !v)}
                  className="flex w-full items-center justify-between px-3.5 py-2.5 text-xs font-medium text-[var(--at-ink-secondary)] hover:text-[var(--at-ink)]"
                >
                  <span className="inline-flex items-center gap-1.5">
                    {advancedOpen ? <ChevronDown className="h-3.5 w-3.5" /> : <ChevronRight className="h-3.5 w-3.5" />}
                    高级参数（{advancedSlots.length} 项）
                  </span>
                  <span className="text-[10px] text-[var(--at-ink-muted)]">{advancedOpen ? '收起' : '展开'}</span>
                </button>
                {advancedOpen && (
                  <div className="grid gap-3 border-t border-[var(--at-border)] p-3.5 sm:grid-cols-2">
                    {advancedSlots.map(slot => (
                      <DirectRunSlotField
                        key={slot.name}
                        slot={slot}
                        value={vars[slot.name]}
                        mediaLabel={mediaLabels[slot.name]}
                        seedRandomized={effectiveSeedMode === 'random'}
                        disabled={submitting}
                        onChange={(next, label) => {
                          setVars(prev => ({ ...prev, [slot.name]: next }))
                          setTouchedSlots(prev => (prev.has(slot.name) ? prev : new Set(prev).add(slot.name)))
                          if (label !== undefined) setMediaLabels(prev => ({ ...prev, [slot.name]: label }))
                        }}
                        onUploadError={setError}
                        onUploadingChange={handleUploadingDelta}
                      />
                    ))}
                  </div>
                )}
              </div>
            )}
          </>
        ) : null}
      </div>

      <div className="flex items-center justify-between border-t border-[var(--at-border)] bg-[var(--at-elevated)]/40 px-5 py-3">
        <span className="font-mono text-[11px] text-[var(--at-ink-muted)]">{initial.workflowId}</span>
        <div className="flex items-center gap-2">
          <button
            type="button"
            disabled={submitting}
            onClick={safeClose}
            className="rounded-lg border border-[var(--at-border-strong)] px-3.5 py-1.5 text-xs text-[var(--at-ink-secondary)] hover:bg-[var(--at-hover)] disabled:opacity-45"
          >
            取消
          </button>
          <button
            type="button"
            disabled={loading || !surface || isBusy}
            onClick={() => void handleSubmit()}
            className="inline-flex items-center gap-1.5 rounded-lg bg-[var(--at-accent)] px-4 py-1.5 text-xs font-semibold text-[var(--at-accent-fg)] transition hover:bg-[var(--at-accent-hover)] disabled:cursor-not-allowed disabled:opacity-45"
          >
            {isBusy ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Play className="h-3.5 w-3.5 fill-current" />}
            {uploadingCount > 0 ? '文件上传中…' : submitting ? '提交中…' : `立即直出${count > 1 ? ` (${count} 张)` : ''}（0 Token）`}
          </button>
        </div>
      </div>
    </Modal>
  )
}
