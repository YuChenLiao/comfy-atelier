import { useEffect, useMemo, useState } from 'react'
import { Bot, Loader2, Play, SlidersHorizontal } from 'lucide-react'
import type {
  AdvancePipelineInput,
  PipelineDraftCandidateDto,
  PipelineRefineMode,
  PipelineRunDto,
  WorkflowListItemDto,
} from '@atelier/shared'

interface PipelineRefineBarProps {
  pipeline: PipelineRunDto
  selectedCandidate: PipelineDraftCandidateDto | null
  workflows: readonly WorkflowListItemDto[]
  busy?: boolean
  onAdvance: (pipelineId: string, input: AdvancePipelineInput) => Promise<void>
}

export function PipelineRefineBar({
  pipeline,
  selectedCandidate,
  workflows,
  busy = false,
  onAdvance,
}: PipelineRefineBarProps) {
  const [mode, setMode] = useState<PipelineRefineMode>(pipeline.refine.mode)
  const [workflowId, setWorkflowId] = useState(pipeline.refine.workflowId ?? '')
  const [instruction, setInstruction] = useState(pipeline.refine.instruction ?? '')
  const [submitting, setSubmitting] = useState(false)
  const [localError, setLocalError] = useState('')

  const imageWorkflows = useMemo(
    () => workflows.filter(w => w.enabled && w.imageSlots.length > 0),
    [workflows],
  )
  const fallbackWorkflows = useMemo(
    () => (imageWorkflows.length > 0 ? imageWorkflows : workflows.filter(w => w.enabled)),
    [imageWorkflows, workflows],
  )

  useEffect(() => {
    setMode(pipeline.refine.mode)
    setWorkflowId(pipeline.refine.workflowId ?? '')
    setInstruction(pipeline.refine.instruction ?? '')
  }, [pipeline.id, pipeline.refine.mode, pipeline.refine.workflowId, pipeline.refine.instruction])

  useEffect(() => {
    if (mode === 'deterministic' && !workflowId && fallbackWorkflows.length > 0) {
      setWorkflowId(fallbackWorkflows[0]!.workflowId)
    }
  }, [mode, workflowId, fallbackWorkflows])

  const handleSubmit = async (): Promise<void> => {
    if (!selectedCandidate) {
      setLocalError('请先在上方点选一张候选图')
      return
    }
    if (mode === 'deterministic' && !workflowId.trim()) {
      setLocalError('请选择精修/超分工作流，或切换为「交由 Agent 决策精修」')
      return
    }
    setLocalError('')
    setSubmitting(true)
    try {
      await onAdvance(pipeline.id, {
        promptId: selectedCandidate.promptId,
        artifactIndex: selectedCandidate.artifactIndex,
        refineMode: mode,
        ...(mode === 'deterministic' ? { refineWorkflowId: workflowId.trim() } : {}),
        ...(instruction.trim() ? { instruction: instruction.trim() } : {}),
      })
    } catch (err) {
      setLocalError(err instanceof Error ? err.message : String(err))
    } finally {
      setSubmitting(false)
    }
  }

  return (
    <div className="space-y-2 rounded-lg border border-[var(--at-border)] bg-[var(--at-elevated)] p-2.5 text-xs">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <span className="font-medium text-[var(--at-ink)]">精修 / 超分执行方式</span>
        <div className="inline-flex rounded-lg border border-[var(--at-border)] bg-[var(--at-surface)] p-0.5 text-[11px]">
          <button
            type="button"
            onClick={() => setMode('deterministic')}
            className={`inline-flex items-center gap-1 rounded-md px-2 py-1 transition-colors ${
              mode === 'deterministic'
                ? 'bg-[var(--at-accent)] font-medium text-[var(--at-accent-fg)]'
                : 'text-[var(--at-ink-secondary)] hover:text-[var(--at-ink)]'
            }`}
          >
            <SlidersHorizontal className="h-3 w-3" />
            预设工作流直跑
          </button>
          <button
            type="button"
            onClick={() => setMode('agent')}
            className={`inline-flex items-center gap-1 rounded-md px-2 py-1 transition-colors ${
              mode === 'agent'
                ? 'bg-[var(--at-accent)] font-medium text-[var(--at-accent-fg)]'
                : 'text-[var(--at-ink-secondary)] hover:text-[var(--at-ink)]'
            }`}
          >
            <Bot className="h-3 w-3" />
            交由 Agent 决策精修
          </button>
        </div>
      </div>

      {mode === 'deterministic' ? (
        <div className="flex flex-wrap items-center gap-2">
          <select
            aria-label="精修工作流"
            value={workflowId}
            onChange={e => setWorkflowId(e.target.value)}
            disabled={submitting || busy}
            className="min-w-[180px] flex-1 rounded-lg border border-[var(--at-border)] bg-[var(--at-surface)] px-2.5 py-1.5 text-xs text-[var(--at-ink)] focus:border-[var(--at-accent)] focus:outline-none"
          >
            {fallbackWorkflows.length === 0 ? (
              <option value="">暂无已启用带图槽的工作流</option>
            ) : (
              fallbackWorkflows.map(w => (
                <option key={w.workflowId} value={w.workflowId}>
                  {w.title || w.workflowId} ({w.workflowId})
                </option>
              ))
            )}
          </select>
          <button
            type="button"
            disabled={submitting || busy || !selectedCandidate || !workflowId}
            onClick={() => void handleSubmit()}
            className="inline-flex shrink-0 items-center gap-1.5 rounded-lg bg-[var(--at-accent)] px-3 py-1.5 text-xs font-medium text-[var(--at-accent-fg)] hover:bg-[var(--at-accent-hover)] disabled:opacity-50"
          >
            {submitting ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Play className="h-3.5 w-3.5" />}
            精修选中图
          </button>
        </div>
      ) : (
        <div className="flex flex-wrap items-center gap-2">
          <input
            type="text"
            value={instruction}
            onChange={e => setInstruction(e.target.value)}
            disabled={submitting || busy}
            placeholder="可选：补充精修要求（如提亮眼神光、修复手指后再 2x 超分…）"
            className="min-w-[200px] flex-1 rounded-lg border border-[var(--at-border)] bg-[var(--at-surface)] px-2.5 py-1.5 text-xs text-[var(--at-ink)] placeholder:text-[var(--at-ink-muted)] focus:border-[var(--at-accent)] focus:outline-none"
          />
          <button
            type="button"
            disabled={submitting || busy || !selectedCandidate}
            onClick={() => void handleSubmit()}
            className="inline-flex shrink-0 items-center gap-1.5 rounded-lg bg-[var(--at-accent)] px-3 py-1.5 text-xs font-medium text-[var(--at-accent-fg)] hover:bg-[var(--at-accent-hover)] disabled:opacity-50"
          >
            {submitting ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Bot className="h-3.5 w-3.5" />}
            发给 Agent 精修
          </button>
        </div>
      )}

      {localError && (
        <div className="text-[11px] text-red-500">{localError}</div>
      )}
    </div>
  )
}
