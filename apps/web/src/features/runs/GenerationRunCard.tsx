import { useEffect, useMemo, useRef, useState } from 'react'
import { AlertCircle, CheckCircle2, ChevronDown, ChevronUp, Loader2, Maximize2, MessageSquarePlus, RefreshCw, SlidersHorizontal, Square, Star } from 'lucide-react'
import type { GenerationRunDto, RunArtifact, RunStatusDto } from '@atelier/shared'
import { api, ApiError } from '../../api/client.js'
import { inferMediaKind } from './batch-grid.js'
import type { DirectRunDraft } from './DirectRunModal.js'
import { extractRunSummary } from './run-params.js'
import { RunParamsPanel } from './RunParamsPanel.js'
import { nextPollDelayMs, RUN_POLL_STOP_STATES, shouldAutoPollInitial } from './run-poll-policy.js'
import { mergeStatusMonotonic, toRunStatus } from './useBatchRunStatuses.js'

interface GenerationRunCardProps {
  promptId: string
  initialRun?: GenerationRunDto
  liveStatus?: RunStatusDto
  sseConnected?: boolean
  disabled?: boolean
  onOpenLightbox: (artifact: RunArtifact, run: RunStatusDto) => void
  onRerun: (artifact: RunArtifact, promptId: string) => void
  onDirectRun?: (draft: DirectRunDraft) => void
  onStarToggle: (promptId: string, starred: boolean) => void
  onAddToChat?: (promptId: string, artifact: RunArtifact) => void
}

export function GenerationRunCard({
  promptId,
  initialRun,
  liveStatus,
  sseConnected,
  disabled,
  onOpenLightbox,
  onRerun,
  onDirectRun,
  onStarToggle,
  onAddToChat,
}: GenerationRunCardProps) {
  const [status, setStatus] = useState<RunStatusDto>(() => (
    initialRun ? toRunStatus(initialRun) : { promptId, state: 'queued', starred: false }
  ))
  const [pollError, setPollError] = useState<string | null>(null)
  const [isNotFound, setIsNotFound] = useState(false)
  const [isRechecking, setIsRechecking] = useState(false)
  const [isCancelling, setIsCancelling] = useState(false)
  const [paramsOpen, setParamsOpen] = useState(false)
  const [pollEpoch, setPollEpoch] = useState(0)
  const stopPollingRef = useRef<(() => void) | null>(null)
  const paramSummary = useMemo(() => extractRunSummary(status.vars), [status.vars])

  useEffect(() => {
    if (!liveStatus) return
    setPollError(null)
    setIsNotFound(false)
    setStatus(prev => mergeStatusMonotonic(prev, liveStatus, initialRun?.starred ?? prev.starred))
  }, [liveStatus, initialRun?.starred])

  const initialRunRef = useRef(initialRun)
  initialRunRef.current = initialRun

  useEffect(() => {
    if (sseConnected) {
      stopPollingRef.current?.()
      return
    }
    const snap = initialRunRef.current
    if (pollEpoch === 0 && !shouldAutoPollInitial(snap)) {
      if (snap) {
        setStatus(prev => ({
          ...prev,
          state: snap.state,
          artifacts: snap.artifacts,
          error: snap.error ?? undefined,
          starred: snap.starred,
          workflowId: snap.workflowId,
          vars: snap.vars,
        }))
      }
      return
    }

    let cancelled = false
    let timer: ReturnType<typeof setTimeout> | undefined
    let consecutiveErrors = 0
    const ac = new AbortController()

    const poll = async (): Promise<void> => {
      try {
        const next = await api.getRunStatus(promptId, ac.signal)
        if (cancelled) return
        consecutiveErrors = 0
        setPollError(null)
        setIsNotFound(false)
        setStatus(prev => mergeStatusMonotonic(prev, next, initialRunRef.current?.starred ?? prev.starred))
        if (!RUN_POLL_STOP_STATES.has(next.state)) {
          const delay = nextPollDelayMs(0)
          if (delay !== null) timer = setTimeout(() => void poll(), delay)
        }
      } catch (err) {
        if (cancelled || ac.signal.aborted) return
        if (err instanceof ApiError && err.status === 404) {
          setIsNotFound(true)
          setPollError('运行记录不存在或已被清理')
          return
        }
        consecutiveErrors += 1
        const delay = nextPollDelayMs(consecutiveErrors)
        if (delay === null) {
          setPollError('状态查询连续失败，请点击重试')
          return
        }
        timer = setTimeout(() => void poll(), delay)
      }
    }

    const stop = (): void => {
      cancelled = true
      ac.abort()
      if (timer) clearTimeout(timer)
    }
    stopPollingRef.current = stop

    void poll()
    return () => {
      if (stopPollingRef.current === stop) stopPollingRef.current = null
      stop()
    }
  }, [promptId, pollEpoch, sseConnected])

  const handleCancel = async (): Promise<void> => {
    if (isCancelling) return
    setIsCancelling(true)
    setPollError(null)
    try {
      const next = await api.cancelRun(promptId)
      if (RUN_POLL_STOP_STATES.has(next.state)) {
        stopPollingRef.current?.()
      }
      setStatus(prev => mergeStatusMonotonic(prev, next, initialRun?.starred ?? prev.starred))
    } catch (err) {
      setPollError(err instanceof Error ? err.message : '取消任务失败')
    } finally {
      setIsCancelling(false)
    }
  }

  const handleRecheck = async (): Promise<void> => {
    if (isRechecking) return
    setIsRechecking(true)
    setPollError(null)
    try {
      const next = await api.recheckRun(promptId)
      setIsNotFound(false)
      setStatus(prev => mergeStatusMonotonic(prev, next, initialRun?.starred ?? prev.starred))
      if (!RUN_POLL_STOP_STATES.has(next.state)) {
        setPollEpoch(v => v + 1)
      }
    } catch (err) {
      if (err instanceof ApiError && err.status === 404) {
        setIsNotFound(true)
        setPollError('运行记录不存在或已被清理')
      } else {
        setPollError(err instanceof Error ? err.message : '重新核对失败')
      }
    } finally {
      setIsRechecking(false)
    }
  }

  const pct = status.progress && status.progress.max > 0
    ? Math.min(100, Math.round((status.progress.value / status.progress.max) * 100))
    : undefined

  const isActive = !isNotFound && (status.state === 'queued' || status.state === 'running')
  const artifacts = status.artifacts ?? []

  return (
    <div className="my-2 overflow-hidden rounded-xl border border-[var(--at-border-strong)] bg-[var(--at-surface)] shadow-sm">
      {/* 头部状态条 */}
      <div className="flex items-center justify-between border-b border-[var(--at-border)] bg-[var(--at-elevated)]/60 px-3 py-2 text-[11px]">
        <div className="flex items-center gap-2 text-[var(--at-ink)]">
          {isActive ? (
            <Loader2 className="h-3.5 w-3.5 animate-spin text-[var(--at-accent)]" />
          ) : status.state === 'done' && !isNotFound ? (
            <CheckCircle2 className="h-3.5 w-3.5 text-emerald-500 dark:text-emerald-400" />
          ) : (
            <AlertCircle className="h-3.5 w-3.5 text-rose-500 dark:text-rose-400" />
          )}
          <span className="font-medium">
            {status.workflowId ? status.workflowId : 'ComfyUI 出图任务'}
          </span>
          <span className="text-[var(--at-ink-muted)]">
            {isNotFound && '记录不存在'}
            {!isNotFound && status.state === 'queued' && (status.queuePosition ? `排队第 ${status.queuePosition}` : '排队中…')}
            {!isNotFound && status.state === 'running' && (pct !== undefined ? `采样 ${pct}% (${status.progress?.value}/${status.progress?.max})` : '生成中…')}
            {!isNotFound && status.state === 'done' && `已完成 · ${artifacts.length} 张产物`}
            {!isNotFound && status.state === 'failed' && '执行失败'}
            {!isNotFound && status.state === 'cancelled' && '已取消'}
            {!isNotFound && status.state === 'unknown' && '状态待确认'}
          </span>
        </div>

        <div className="flex items-center gap-2">
          {paramSummary.hasAny && (
            <button
              type="button"
              aria-expanded={paramsOpen}
              onClick={() => setParamsOpen(v => !v)}
              className="inline-flex items-center gap-0.5 rounded-md border border-[var(--at-border-strong)] bg-[var(--at-surface)] px-1.5 py-0.5 text-[10px] font-medium text-[var(--at-ink-secondary)] transition hover:border-[var(--at-accent-border)] hover:text-[var(--at-accent)]"
            >
              <span>参数</span>
              {paramsOpen ? <ChevronUp className="h-3 w-3" /> : <ChevronDown className="h-3 w-3" />}
            </button>
          )}
          {onDirectRun && status.workflowId && (
            <button
              type="button"
              disabled={disabled}
              aria-label="微调参数直出"
              title="微调参数直出（0 Token）"
              onClick={() => onDirectRun({
                workflowId: status.workflowId!,
                initialVars: status.vars,
                sourcePromptId: promptId,
              })}
              className="inline-flex items-center gap-1 rounded-md border border-[var(--at-border-strong)] bg-[var(--at-surface)] px-1.5 py-0.5 text-[10px] font-medium text-[var(--at-ink-secondary)] transition hover:border-[var(--at-accent-border)] hover:text-[var(--at-accent)] disabled:cursor-not-allowed disabled:opacity-45"
            >
              <SlidersHorizontal className="h-3 w-3" />
              <span>微调</span>
            </button>
          )}
          {isActive && (
            <button
              type="button"
              disabled={isCancelling}
              onClick={() => void handleCancel()}
              className="inline-flex items-center gap-1 rounded-md border border-rose-500/35 bg-rose-500/10 px-2 py-0.5 text-[10px] font-medium text-rose-600 transition hover:bg-rose-500/20 disabled:cursor-not-allowed disabled:opacity-50 dark:text-rose-200"
            >
              <Square className="h-2.5 w-2.5 fill-current" />
              {isCancelling ? '取消中…' : '取消'}
            </button>
          )}
          <span className="font-mono text-[10px] text-[var(--at-ink-muted)]">{promptId.slice(0, 8)}</span>
        </div>
      </div>

      {/* 采样进度条 */}
      {isActive && (
        <div className="h-1 w-full bg-[var(--at-elevated)]">
          <div
            className="h-full bg-[var(--at-accent)] transition-all duration-300"
            style={{ width: `${pct ?? 12}%` }}
          />
        </div>
      )}

      {/* 可展开提示词与简略参数 */}
      {paramsOpen && paramSummary.hasAny && <RunParamsPanel summary={paramSummary} />}

      {/* 内容区：潜空间实时帧 or 高清成图网格 */}
      <div className="p-3">
        {artifacts.length > 0 ? (
          <div className={`grid gap-2 ${artifacts.length === 1 ? 'grid-cols-1 max-w-md' : 'grid-cols-2'}`}>
            {artifacts.map(art => {
              const kind = inferMediaKind(art)
              return (
              <div
                key={art.path}
                className="group relative overflow-hidden rounded-lg border border-white/[0.07] bg-black/40"
              >
                {kind === 'video' ? (
                  <video
                    src={api.mediaUrl(art.path)}
                    controls
                    muted
                    playsInline
                    className="max-h-[420px] w-full bg-black object-contain"
                  />
                ) : kind === 'audio' ? (
                  <div className="flex flex-col items-center justify-center gap-2 p-6">
                    <audio src={api.mediaUrl(art.path)} controls className="w-full" />
                  </div>
                ) : (
                  <img
                    src={api.mediaUrl(art.path)}
                    alt={art.path}
                    onClick={() => onOpenLightbox(art, status)}
                    className="max-h-[420px] w-full cursor-zoom-in object-contain transition duration-200 group-hover:scale-[1.01]"
                  />
                )}
                <div className="absolute inset-x-0 bottom-0 flex items-center justify-between bg-gradient-to-t from-black/80 via-black/40 to-transparent px-2.5 pb-2 pt-6 opacity-0 transition group-hover:opacity-100">
                  <span className="text-[10px] text-zinc-300">
                    {art.width && art.height ? `${art.width}×${art.height}` : ''}
                  </span>
                  <div className="flex items-center gap-1.5">
                    <button
                      type="button"
                      title={status.starred ? '取消星标收藏' : '星标收藏（沉淀好图配方）'}
                      onClick={async e => {
                        e.stopPropagation()
                        const nextStar = !status.starred
                        setStatus(prev => ({ ...prev, starred: nextStar }))
                        onStarToggle(promptId, nextStar)
                      }}
                      className={`rounded-md p-1.5 backdrop-blur transition ${
                        status.starred
                          ? 'bg-amber-400/25 text-amber-300'
                          : 'bg-black/50 text-zinc-200 hover:bg-black/75'
                      }`}
                    >
                      <Star className={`h-3.5 w-3.5 ${status.starred ? 'fill-amber-300' : ''}`} />
                    </button>
                    <button
                      type="button"
                      title="同参换种重跑"
                      disabled={disabled}
                      onClick={e => {
                        e.stopPropagation()
                        if (disabled) return
                        onRerun(art, promptId)
                      }}
                      className="rounded-md bg-black/50 p-1.5 text-zinc-200 backdrop-blur transition hover:bg-black/75 disabled:cursor-not-allowed disabled:opacity-40"
                    >
                      <RefreshCw className="h-3.5 w-3.5" />
                    </button>
                    {onAddToChat && (
                      <button
                        type="button"
                        title="加入对话（引用参数）"
                        onClick={e => {
                          e.stopPropagation()
                          onAddToChat(promptId, art)
                        }}
                        className="rounded-md bg-black/50 p-1.5 text-zinc-200 backdrop-blur transition hover:bg-black/75"
                      >
                        <MessageSquarePlus className="h-3.5 w-3.5" />
                      </button>
                    )}
                    <button
                      type="button"
                      title="放大查看"
                      onClick={e => {
                        e.stopPropagation()
                        onOpenLightbox(art, status)
                      }}
                      className="rounded-md bg-black/50 p-1.5 text-zinc-200 backdrop-blur transition hover:bg-black/75"
                    >
                      <Maximize2 className="h-3.5 w-3.5" />
                    </button>
                  </div>
                </div>
              </div>
              )
            })}
          </div>
        ) : isNotFound ? (
          <div className="rounded-lg border border-rose-500/25 bg-rose-500/10 px-3 py-2 text-xs text-rose-700 dark:text-rose-200">
            {pollError || '运行记录不存在或已被清理'}
          </div>
        ) : status.state === 'unknown' ? (
          <div className="flex items-center justify-between gap-3 rounded-lg border border-amber-500/30 bg-amber-500/10 px-3 py-2.5 text-xs text-amber-800 dark:text-amber-100">
            <span>{pollError || status.error?.message || '任务状态待确认，可手动重新核对。'}</span>
            <button
              type="button"
              disabled={isRechecking}
              onClick={() => void handleRecheck()}
              className="shrink-0 rounded-md border border-amber-500/40 bg-amber-500/15 px-2.5 py-1 text-[11px] font-medium text-amber-900 transition hover:bg-amber-500/25 disabled:cursor-not-allowed disabled:opacity-50 dark:text-amber-200"
            >
              {isRechecking ? '核对中…' : '重新核对'}
            </button>
          </div>
        ) : pollError ? (
          <div className="flex items-center justify-between gap-3 rounded-lg border border-rose-500/25 bg-rose-500/10 px-3 py-2 text-xs text-rose-700 dark:text-rose-200">
            <span>{pollError}</span>
            <button
              type="button"
              onClick={() => {
                setPollError(null)
                setPollEpoch(v => v + 1)
              }}
              className="shrink-0 rounded-md border border-rose-500/40 bg-rose-500/15 px-2.5 py-1 text-[11px] font-medium text-rose-800 transition hover:bg-rose-500/25 dark:text-rose-100"
            >
              重试
            </button>
          </div>
        ) : isActive && status.previewSeq !== undefined ? (
          <div className="relative max-w-sm overflow-hidden rounded-lg border border-[var(--at-accent-border)] bg-black/5 dark:bg-black/60">
            <img
              src={api.previewUrl(promptId, status.previewSeq)}
              alt="实时潜空间预览"
              className="w-full object-contain opacity-95 transition-opacity"
            />
            <span className="absolute left-2 top-2 rounded bg-black/65 px-1.5 py-0.5 text-[10px] text-white backdrop-blur">
              实时潜空间预览
            </span>
          </div>
        ) : status.state === 'failed' ? (
          <div className="rounded-lg border border-rose-500/25 bg-rose-500/10 px-3 py-2 text-xs text-rose-700 dark:text-rose-200">
            {status.error?.message || 'ComfyUI 执行失败'}
          </div>
        ) : (
          <div className="flex h-28 items-center justify-center rounded-lg border border-dashed border-[var(--at-border-strong)] bg-[var(--at-elevated)]/60 text-xs text-[var(--at-ink-muted)]">
            {isActive ? '等待潜空间预览帧与成图返回…' : '暂无产物预览'}
          </div>
        )}
      </div>
    </div>
  )
}
