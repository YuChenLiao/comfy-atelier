import { useEffect, useMemo, useRef, useState } from 'react'
import { CheckCircle2, Eye, GitBranch, Loader2, XCircle } from 'lucide-react'
import type {
  AdvancePipelineInput,
  GenerationRunDto,
  PipelineDraftCandidateDto,
  PipelineRunDto,
  RunArtifact,
  RunStatusDto,
  WorkflowListItemDto,
} from '@atelier/shared'
import { api } from '../../api/client.js'
import { candidateKey, PipelineCandidateGrid } from './PipelineCandidateGrid.js'
import { PipelineRefineBar } from './PipelineRefineBar.js'

interface PipelineCardProps {
  pipeline: PipelineRunDto
  workflows: readonly WorkflowListItemDto[]
  runsByPromptId: ReadonlyMap<string, GenerationRunDto>
  liveStatusByPromptId?: ReadonlyMap<string, RunStatusDto>
  busy?: boolean
  isSnapshot?: boolean
  onAdvance: (pipelineId: string, input: AdvancePipelineInput) => Promise<void>
  onCancel: (pipelineId: string) => Promise<void>
  onOpenLightbox?: (artifact: RunArtifact, run: RunStatusDto) => void
}

const STATUS_LABELS: Record<PipelineRunDto['status'], string> = {
  drafting: '草图抽样中',
  scoring: 'VLM 自动初筛中',
  awaiting_pick: '待选图进入精修',
  refining: '精修 / 超分中',
  done: '流水线已完成',
  failed: '执行失败',
  cancelled: '已取消',
}

function stepState(pipeline: PipelineRunDto, step: 1 | 2 | 3): 'done' | 'active' | 'pending' {
  const s = pipeline.status
  if (step === 1) {
    if (s === 'drafting') return 'active'
    if (pipeline.candidates.length === 0 && (s === 'failed' || s === 'cancelled')) return 'pending'
    return 'done'
  }
  if (step === 2) {
    if (s === 'drafting') return 'pending'
    if (s === 'scoring' || s === 'awaiting_pick') return 'active'
    return pipeline.pickedPromptId ? 'done' : 'pending'
  }
  if (s === 'refining') return 'active'
  if (s === 'done') return 'done'
  return 'pending'
}

export function PipelineCard({
  pipeline,
  workflows,
  runsByPromptId,
  liveStatusByPromptId,
  busy = false,
  isSnapshot = false,
  onAdvance,
  onCancel,
  onOpenLightbox,
}: PipelineCardProps) {
  const defaultSelected = useMemo<PipelineDraftCandidateDto | null>(() => {
    if (pipeline.candidates.length === 0) return null
    if (pipeline.pickedPromptId) {
      const matched = pipeline.candidates.find(
        c => c.promptId === pipeline.pickedPromptId && c.artifactIndex === (pipeline.pickedArtifactIndex ?? 0),
      )
      if (matched) return matched
    }
    const scored = [...pipeline.candidates]
      .filter(c => c.vlmVerdict !== 'fail' && typeof c.vlmScore === 'number')
      .sort((a, b) => (b.vlmScore ?? 0) - (a.vlmScore ?? 0))
    return scored[0] ?? pipeline.candidates[0] ?? null
  }, [pipeline.candidates, pipeline.pickedPromptId, pipeline.pickedArtifactIndex])

  const userSelectedRef = useRef(false)
  const [selected, setSelected] = useState<PipelineDraftCandidateDto | null>(defaultSelected)
  const [cancelling, setCancelling] = useState(false)
  const [cancelError, setCancelError] = useState('')
  const [pickedImgFallback, setPickedImgFallback] = useState(false)

  useEffect(() => {
    userSelectedRef.current = false
    setPickedImgFallback(false)
  }, [pipeline.id])

  useEffect(() => {
    if (pipeline.status !== 'awaiting_pick') {
      userSelectedRef.current = false
    }
  }, [pipeline.status])

  useEffect(() => {
    setSelected(prev => {
      if (userSelectedRef.current && prev) {
        const fresh = pipeline.candidates.find(c => candidateKey(c) === candidateKey(prev))
        if (fresh) return fresh
      }
      return defaultSelected
    })
  }, [defaultSelected, pipeline.candidates])

  const handleSelectCandidate = (cand: PipelineDraftCandidateDto): void => {
    userSelectedRef.current = true
    setSelected(cand)
  }

  const isActive = !isSnapshot && (
    pipeline.status === 'drafting'
    || pipeline.status === 'scoring'
    || pipeline.status === 'awaiting_pick'
    || pipeline.status === 'refining'
  )

  const refineFallback = pipeline.refinePromptId ? runsByPromptId.get(pipeline.refinePromptId) : undefined
  const refineLive: RunStatusDto | undefined = pipeline.refinePromptId
    ? liveStatusByPromptId?.get(pipeline.refinePromptId)
      ?? (refineFallback ? { ...refineFallback, error: refineFallback.error ?? undefined } : undefined)
    : undefined

  const handleCancel = async (): Promise<void> => {
    setCancelError('')
    setCancelling(true)
    try {
      await onCancel(pipeline.id)
    } catch (err) {
      setCancelError(err instanceof Error ? err.message : String(err))
    } finally {
      setCancelling(false)
    }
  }

  const steps: Array<{ id: 1 | 2 | 3; label: string }> = [
    { id: 1, label: `① 抽样 Draft (${pipeline.candidates.length}/${pipeline.draftCount})` },
    { id: 2, label: `② 选图 Pick (${pipeline.pickMode === 'auto_vlm' ? 'VLM 初筛' : '人工点选'})` },
    { id: 3, label: `③ 精修 Refine (${pipeline.refine.mode === 'agent' ? 'Agent' : '预设直跑'})` },
  ]

  return (
    <div className="my-2 space-y-2.5 rounded-xl border border-[var(--at-border)] bg-[var(--at-surface)] p-3 text-xs shadow-sm">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex min-w-0 items-center gap-2">
          <GitBranch className="h-4 w-4 shrink-0 text-[var(--at-accent)]" />
          <span className="truncate font-semibold text-[var(--at-ink)]">{pipeline.title}</span>
          <span
            className={`inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-[10px] font-medium ${
              pipeline.status === 'done'
                ? 'bg-emerald-500/15 text-emerald-600 dark:text-emerald-400'
                : pipeline.status === 'failed' || pipeline.status === 'cancelled'
                  ? 'bg-red-500/15 text-red-600 dark:text-red-400'
                  : 'bg-[var(--at-accent-soft)] text-[var(--at-accent)]'
            }`}
          >
            {(pipeline.status === 'drafting' || pipeline.status === 'scoring' || pipeline.status === 'refining') && (
              <Loader2 className="h-2.5 w-2.5 animate-spin" />
            )}
            {pipeline.status === 'done' && <CheckCircle2 className="h-2.5 w-2.5" />}
            {(pipeline.status === 'failed' || pipeline.status === 'cancelled') && <XCircle className="h-2.5 w-2.5" />}
            {STATUS_LABELS[pipeline.status]}
          </span>
        </div>
        {isActive && (
          <button
            type="button"
            disabled={cancelling}
            onClick={() => void handleCancel()}
            className="rounded-md border border-[var(--at-border)] px-2 py-0.5 text-[11px] text-[var(--at-ink-secondary)] hover:border-red-400 hover:text-red-500 disabled:opacity-50"
          >
            {cancelling ? '取消中…' : '取消流水线'}
          </button>
        )}
      </div>

      <div className="flex flex-wrap items-center gap-1.5">
        {steps.map(s => {
          const st = stepState(pipeline, s.id)
          return (
            <span
              key={s.id}
              className={`rounded-md px-2 py-0.5 text-[10px] ${
                st === 'done'
                  ? 'bg-emerald-500/10 text-emerald-600 dark:text-emerald-400'
                  : st === 'active'
                    ? 'bg-[var(--at-accent-soft)] font-medium text-[var(--at-accent)]'
                    : 'bg-[var(--at-elevated)] text-[var(--at-ink-muted)]'
              }`}
            >
              {s.label}
            </span>
          )
        })}
      </div>

      {(pipeline.error || cancelError) && (
        <div className="rounded-lg border border-amber-500/30 bg-amber-500/10 px-2.5 py-1.5 text-[11px] text-amber-700 dark:text-amber-300">
          {cancelError || pipeline.error}
        </div>
      )}

      <PipelineCandidateGrid
        pipeline={pipeline}
        selectedKey={selected ? candidateKey(selected) : null}
        selectable={!isSnapshot && pipeline.status === 'awaiting_pick'}
        runsByPromptId={runsByPromptId}
        liveStatusByPromptId={liveStatusByPromptId}
        onSelect={handleSelectCandidate}
        onOpenLightbox={onOpenLightbox}
      />

      {!isSnapshot && pipeline.status === 'awaiting_pick' && (
        <PipelineRefineBar
          pipeline={pipeline}
          selectedCandidate={selected}
          workflows={workflows}
          busy={busy}
          onAdvance={onAdvance}
        />
      )}

      {pipeline.status === 'refining' && (
        <div className="flex items-center gap-2 rounded-lg border border-[var(--at-border)] bg-[var(--at-elevated)] px-3 py-2 text-[11px] text-[var(--at-ink-secondary)]">
          <Loader2 className="h-3.5 w-3.5 animate-spin text-[var(--at-accent)]" />
          <span>
            {pipeline.refinePromptId
              ? `精修任务 ${pipeline.refinePromptId.slice(0, 8)} 执行中${refineLive?.progress && refineLive.progress.max > 0 ? ` (${Math.round((refineLive.progress.value / refineLive.progress.max) * 100)}%)` : ''}…`
              : '正在由 Agent 规划并提交精修任务…'}
          </span>
        </div>
      )}

      {pipeline.status === 'done' && pipeline.refineArtifacts.length > 0 && (
        <div className="space-y-1.5 rounded-lg border border-emerald-500/30 bg-emerald-500/5 p-2.5">
          <div className="text-[11px] font-medium text-emerald-700 dark:text-emerald-300">
            精修成品对比（草图 → 精修）
          </div>
          <div className="grid grid-cols-2 gap-2">
            {pipeline.pickedPath && (
              <div className="group relative overflow-hidden rounded-lg border border-[var(--at-border)] bg-[var(--at-surface)]">
                <img
                  src={!pickedImgFallback && pipeline.pickedAssetId ? api.assetThumbUrl(pipeline.pickedAssetId) : api.mediaUrl(pipeline.pickedPath)}
                  alt="选中的草图"
                  onError={() => setPickedImgFallback(true)}
                  className="aspect-square w-full object-cover"
                />
                {onOpenLightbox && pipeline.pickedPromptId && (
                  <button
                    type="button"
                    aria-label="放大预览选中草图"
                    title="放大预览选中草图"
                    onClick={() => onOpenLightbox(
                      { path: pipeline.pickedPath! },
                      { promptId: pipeline.pickedPromptId!, state: 'done', artifacts: [{ path: pipeline.pickedPath! }] },
                    )}
                    className="absolute bottom-7 right-1.5 rounded-md bg-black/60 p-1 text-white opacity-0 transition-opacity hover:bg-black/80 focus-visible:opacity-100 group-hover:opacity-100"
                  >
                    <Eye className="h-3.5 w-3.5" />
                  </button>
                )}
                <div className="px-2 py-1 text-[10px] text-[var(--at-ink-muted)]">选中草图</div>
              </div>
            )}
            {pipeline.refineArtifacts.map((art, artIdx) => (
              <div
                key={`${art.path}-${artIdx}`}
                className="group relative overflow-hidden rounded-lg border border-emerald-500/40 bg-[var(--at-surface)]"
              >
                <img
                  src={api.mediaUrl(art.path)}
                  alt={`精修成品 #${artIdx + 1}`}
                  className="aspect-square w-full object-cover"
                />
                {onOpenLightbox && pipeline.refinePromptId && (
                  <button
                    type="button"
                    aria-label="放大预览精修成品"
                    title="放大预览精修成品"
                    onClick={() => onOpenLightbox(
                      art,
                      refineLive ?? { promptId: pipeline.refinePromptId!, state: 'done', artifacts: pipeline.refineArtifacts },
                    )}
                    className="absolute bottom-7 right-1.5 rounded-md bg-black/60 p-1 text-white opacity-0 transition-opacity hover:bg-black/80 focus-visible:opacity-100 group-hover:opacity-100"
                  >
                    <Eye className="h-3.5 w-3.5" />
                  </button>
                )}
                <div className="px-2 py-1 text-[10px] font-medium text-emerald-700 dark:text-emerald-300">
                  精修成品{pipeline.refineArtifacts.length > 1 ? ` #${artIdx + 1}` : ''}{art.width && art.height ? ` · ${art.width}×${art.height}` : ''}
                </div>
              </div>
            ))}
          </div>
        </div>
      )}
    </div>
  )
}
