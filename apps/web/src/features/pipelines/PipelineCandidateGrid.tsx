import { useState } from 'react'
import { Check, Eye, Loader2, Sparkles } from 'lucide-react'
import type {
  GenerationRunDto,
  PipelineDraftCandidateDto,
  PipelineRunDto,
  RunArtifact,
  RunStatusDto,
} from '@atelier/shared'
import { api } from '../../api/client.js'

interface PipelineCandidateGridProps {
  pipeline: PipelineRunDto
  selectedKey: string | null
  selectable: boolean
  runsByPromptId: ReadonlyMap<string, GenerationRunDto>
  liveStatusByPromptId?: ReadonlyMap<string, RunStatusDto>
  onSelect: (candidate: PipelineDraftCandidateDto) => void
  onOpenLightbox?: (artifact: RunArtifact, run: RunStatusDto) => void
}

export function candidateKey(c: Pick<PipelineDraftCandidateDto, 'promptId' | 'artifactIndex'>): string {
  return `${c.promptId}:${c.artifactIndex}`
}

const RUN_STATE_LABELS: Record<string, string> = {
  queued: '排队中',
  running: '生成中',
  done: '已完成',
  failed: '已失败',
  cancelled: '已取消',
  unknown: '待确认',
}

export function PipelineCandidateGrid({
  pipeline,
  selectedKey,
  selectable,
  runsByPromptId,
  liveStatusByPromptId,
  onSelect,
  onOpenLightbox,
}: PipelineCandidateGridProps) {
  const [brokenPreviews, setBrokenPreviews] = useState<Set<string>>(() => new Set())
  const [fallbackThumbs, setFallbackThumbs] = useState<Set<string>>(() => new Set())
  const pipelineEnded = pipeline.status === 'failed' || pipeline.status === 'cancelled' || pipeline.status === 'done'

  if (pipeline.candidates.length === 0) {
    return (
      <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
        {pipeline.draftPromptIds.map((pid, idx) => {
          const live = liveStatusByPromptId?.get(pid)
          const run = runsByPromptId.get(pid)
          const state = live?.state ?? run?.state ?? (pipelineEnded ? pipeline.status : 'queued')
          const pct = live?.progress && live.progress.max > 0
            ? Math.round((live.progress.value / live.progress.max) * 100)
            : null
          const previewSeq = live?.previewSeq ?? run?.previewSeq
          const previewKey = `${pid}:${previewSeq ?? ''}`
          const showPreview = !pipelineEnded
            && previewSeq !== undefined
            && (state === 'running' || state === 'queued')
            && !brokenPreviews.has(previewKey)
          return (
            <div
              key={pid}
              className="relative flex aspect-square flex-col items-center justify-center overflow-hidden rounded-lg border border-[var(--at-border)] bg-[var(--at-elevated)] text-[11px] text-[var(--at-ink-muted)]"
            >
              {showPreview ? (
                <img
                  src={api.previewUrl(pid, previewSeq)}
                  alt={`草图 #${idx + 1} 预览`}
                  onError={() => setBrokenPreviews(prev => new Set(prev).add(previewKey))}
                  className="h-full w-full object-cover opacity-85"
                />
              ) : (
                <div className="flex flex-col items-center gap-1 px-2 text-center">
                  {!pipelineEnded && (state === 'queued' || state === 'running') && (
                    <Loader2 className="h-4 w-4 animate-spin text-[var(--at-accent)]" />
                  )}
                  <span>草图 #{idx + 1}</span>
                  <span className="text-[10px]">
                    {state === 'running' && pct !== null ? `${pct}%` : (RUN_STATE_LABELS[state] ?? state)}
                  </span>
                </div>
              )}
            </div>
          )
        })}
      </div>
    )
  }

  return (
    <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
      {pipeline.candidates.map((cand, idx) => {
        const key = candidateKey(cand)
        const isSelected = selectedKey === key
        const isPicked = pipeline.pickedPromptId === cand.promptId
          && (pipeline.pickedArtifactIndex ?? 0) === cand.artifactIndex
        const imgSrc = cand.assetId && !fallbackThumbs.has(key)
          ? api.assetThumbUrl(cand.assetId)
          : api.mediaUrl(cand.path)
        const scoreBadge = typeof cand.vlmScore === 'number'
          ? `${cand.vlmScore.toFixed(1)} 分`
          : cand.vlmVerdict === 'fail'
            ? '预检未过'
            : null

        return (
          <div
            key={key}
            className={`group relative overflow-hidden rounded-lg border transition-all ${
              isSelected || isPicked
                ? 'border-[var(--at-accent)] ring-2 ring-[var(--at-accent)]/30'
                : 'border-[var(--at-border)] hover:border-[var(--at-accent-border)]'
            }`}
          >
            {selectable ? (
              <button
                type="button"
                aria-pressed={isSelected}
                aria-label={`选择候选图 #${idx + 1}`}
                onClick={() => onSelect(cand)}
                className="block w-full cursor-pointer text-left focus-visible:outline-none"
              >
                <img
                  src={imgSrc}
                  alt={`候选图 #${idx + 1}`}
                  onError={() => {
                    if (cand.assetId && !fallbackThumbs.has(key)) {
                      setFallbackThumbs(prev => new Set(prev).add(key))
                    }
                  }}
                  className="aspect-square w-full bg-[var(--at-elevated)] object-cover"
                  loading="lazy"
                />
              </button>
            ) : (
              <img
                src={imgSrc}
                alt={`候选图 #${idx + 1}`}
                onError={() => {
                  if (cand.assetId && !fallbackThumbs.has(key)) {
                    setFallbackThumbs(prev => new Set(prev).add(key))
                  }
                }}
                className="aspect-square w-full bg-[var(--at-elevated)] object-cover"
                loading="lazy"
              />
            )}
            <div className="pointer-events-none absolute left-1.5 top-1.5 flex items-center gap-1">
              <span className="rounded bg-black/65 px-1.5 py-0.5 text-[10px] font-medium text-white">
                #{idx + 1}
              </span>
              {scoreBadge && (
                <span
                  title={cand.vlmSummary || cand.vlmDegradedReason}
                  className={`inline-flex items-center gap-0.5 rounded px-1.5 py-0.5 text-[10px] font-medium ${
                    cand.vlmVerdict === 'fail'
                      ? 'bg-red-600/85 text-white'
                      : 'bg-emerald-600/85 text-white'
                  }`}
                >
                  <Sparkles className="h-2.5 w-2.5" />
                  {scoreBadge}
                </span>
              )}
            </div>
            {(isSelected || isPicked) && (
              <span className="pointer-events-none absolute right-1.5 top-1.5 flex h-5 w-5 items-center justify-center rounded-full bg-[var(--at-accent)] text-[var(--at-accent-fg)] shadow">
                <Check className="h-3 w-3" />
              </span>
            )}
            {onOpenLightbox && (
              <button
                type="button"
                aria-label={`放大预览候选图 #${idx + 1}`}
                title="放大预览"
                onClick={e => {
                  e.stopPropagation()
                  const fallbackRun = runsByPromptId.get(cand.promptId)
                  const runStatus: RunStatusDto = liveStatusByPromptId?.get(cand.promptId)
                    ?? (fallbackRun
                      ? { ...fallbackRun, error: fallbackRun.error ?? undefined }
                      : { promptId: cand.promptId, state: 'done', artifacts: [{ path: cand.path }] })
                  onOpenLightbox(
                    { path: cand.path, width: cand.width, height: cand.height },
                    runStatus,
                  )
                }}
                className="absolute bottom-1.5 right-1.5 rounded-md bg-black/60 p-1 text-white opacity-0 transition-opacity hover:bg-black/80 focus-visible:opacity-100 group-hover:opacity-100"
              >
                <Eye className="h-3.5 w-3.5" />
              </button>
            )}
            {(cand.seed || cand.vlmSummary) && (
              <div className="truncate bg-[var(--at-surface)] px-1.5 py-1 text-[10px] text-[var(--at-ink-muted)]">
                {cand.vlmSummary || `seed ${cand.seed}`}
              </div>
            )}
          </div>
        )
      })}
    </div>
  )
}
