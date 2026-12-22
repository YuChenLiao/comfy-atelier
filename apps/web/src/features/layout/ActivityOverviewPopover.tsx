import { useCallback, useEffect, useRef, useState } from 'react'
import {
  Activity,
  AlertCircle,
  BarChart3,
  Bell,
  BellOff,
  CheckCircle2,
  Clock,
  Loader2,
  RefreshCw,
  RotateCcw,
  Sliders,
  Sparkles,
  XCircle,
} from 'lucide-react'
import type {
  BackgroundJobDto,
  BackgroundJobsListResponse,
  LlmSamplingPreset,
} from '@atelier/shared'
import { api } from '../../api/client.js'
import { Banner } from '../../components/index.js'

export interface SessionOverviewMetrics {
  activeRuns: number
  activePipelines: number
  pendingProposals: number
  samplingPreset: LlmSamplingPreset
  contextTokens?: number
  compactedCount?: number
}

const SAMPLING_LABELS: Record<LlmSamplingPreset, string> = {
  auto: '分阶段自动编排',
  precise: '精准优先',
  balanced: '均衡模式',
  creative: '创意发散',
  provider_default: '跟随模型默认',
}

const JOB_KIND_LABELS: Record<string, string> = {
  rag_sync: '知识库同步',
  run_reconcile: '重启任务核对',
}

function jobKindLabel(kind: string): string {
  return JOB_KIND_LABELS[kind] ?? kind
}

function statusPill(status: BackgroundJobDto['status']) {
  if (status === 'running') {
    return (
      <span className="inline-flex items-center gap-1 rounded-full bg-[var(--at-accent-soft)] px-1.5 py-0.5 text-[10px] font-medium text-[var(--at-accent)]">
        <Loader2 className="h-2.5 w-2.5 animate-spin" />
        运行中
      </span>
    )
  }
  if (status === 'queued') {
    return (
      <span className="inline-flex items-center gap-1 rounded-full bg-amber-500/15 px-1.5 py-0.5 text-[10px] font-medium text-amber-700 dark:text-amber-300">
        <Clock className="h-2.5 w-2.5" />
        排队中
      </span>
    )
  }
  if (status === 'done') {
    return (
      <span className="inline-flex items-center gap-1 rounded-full bg-emerald-500/15 px-1.5 py-0.5 text-[10px] font-medium text-emerald-700 dark:text-emerald-300">
        <CheckCircle2 className="h-2.5 w-2.5" />
        已完成
      </span>
    )
  }
  if (status === 'failed') {
    return (
      <span className="inline-flex items-center gap-1 rounded-full bg-rose-500/15 px-1.5 py-0.5 text-[10px] font-medium text-rose-700 dark:text-rose-300">
        <AlertCircle className="h-2.5 w-2.5" />
        失败
      </span>
    )
  }
  return (
    <span className="inline-flex items-center gap-1 rounded-full bg-[var(--at-elevated)] px-1.5 py-0.5 text-[10px] text-[var(--at-ink-muted)]">
      <XCircle className="h-2.5 w-2.5" />
      已取消
    </span>
  )
}

interface ActivityOverviewPopoverProps {
  overview: SessionOverviewMetrics
  jobsVersion?: number
  onOpenLlmSettings?: () => void
  onOpenUsageDashboard?: () => void
  desktopNotify?: {
    enabled: boolean
    supported: boolean
    statusNote?: string
    onToggle: () => void
  }
  onSummaryLoaded?: (summary: BackgroundJobsListResponse) => void
}

export function ActivityOverviewPopover({
  overview,
  jobsVersion = 0,
  onOpenLlmSettings,
  onOpenUsageDashboard,
  desktopNotify,
  onSummaryLoaded,
}: ActivityOverviewPopoverProps) {
  const [data, setData] = useState<BackgroundJobsListResponse | null>(null)
  const [loading, setLoading] = useState(true)
  const [busyJobIds, setBusyJobIds] = useState<Set<string>>(() => new Set())
  const [error, setError] = useState('')

  const mountedRef = useRef(true)
  const reqSeqRef = useRef(0)
  const abortRef = useRef<AbortController | null>(null)
  const onSummaryLoadedRef = useRef(onSummaryLoaded)
  onSummaryLoadedRef.current = onSummaryLoaded

  const refresh = useCallback(async (silent = false) => {
    if (typeof api.listJobs !== 'function') {
      if (mountedRef.current) setLoading(false)
      return
    }
    abortRef.current?.abort()
    const ac = new AbortController()
    abortRef.current = ac
    const seq = ++reqSeqRef.current
    if (!silent && mountedRef.current) setLoading(true)
    try {
      const res = await api.listJobs(15, ac.signal)
      if (!mountedRef.current || ac.signal.aborted || seq !== reqSeqRef.current) return
      setData(res)
      setError('')
      onSummaryLoadedRef.current?.(res)
    } catch (err) {
      if (!mountedRef.current || ac.signal.aborted || seq !== reqSeqRef.current) return
      setError(err instanceof Error ? err.message : String(err))
    } finally {
      if (mountedRef.current && seq === reqSeqRef.current && !silent) {
        setLoading(false)
      }
    }
  }, [])

  useEffect(() => {
    mountedRef.current = true
    let timer: ReturnType<typeof setTimeout> | undefined
    const scheduleNext = (): void => {
      if (!mountedRef.current) return
      timer = setTimeout(() => {
        if (!mountedRef.current) return
        if (document.visibilityState === 'visible') {
          void refresh(true).finally(scheduleNext)
        } else {
          scheduleNext()
        }
      }, 4000)
    }
    void refresh(false).finally(scheduleNext)

    const onVisibility = (): void => {
      if (document.visibilityState === 'visible' && mountedRef.current) {
        void refresh(true)
      }
    }
    document.addEventListener('visibilitychange', onVisibility)
    return () => {
      mountedRef.current = false
      if (timer !== undefined) clearTimeout(timer)
      document.removeEventListener('visibilitychange', onVisibility)
      abortRef.current?.abort()
      abortRef.current = null
    }
  }, [refresh])

  useEffect(() => {
    if (jobsVersion > 0) void refresh(true)
  }, [jobsVersion, refresh])

  const setJobBusy = (jobId: string, busy: boolean): void => {
    if (!mountedRef.current) return
    setBusyJobIds(prev => {
      const next = new Set(prev)
      if (busy) next.add(jobId)
      else next.delete(jobId)
      return next
    })
  }

  const handleRetry = async (jobId: string): Promise<void> => {
    setJobBusy(jobId, true)
    if (mountedRef.current) setError('')
    try {
      await api.retryJob(jobId)
      await refresh(true)
    } catch (err) {
      if (mountedRef.current) setError(err instanceof Error ? err.message : String(err))
    } finally {
      setJobBusy(jobId, false)
    }
  }

  const handleCancel = async (jobId: string): Promise<void> => {
    setJobBusy(jobId, true)
    if (mountedRef.current) setError('')
    try {
      await api.cancelJob(jobId)
      await refresh(true)
    } catch (err) {
      if (mountedRef.current) setError(err instanceof Error ? err.message : String(err))
    } finally {
      setJobBusy(jobId, false)
    }
  }

  const counts = data?.counts

  return (
    <div
      role="dialog"
      aria-label="运行概览与后台任务"
      className="absolute right-0 top-full z-40 mt-2 max-h-[calc(100vh-4.5rem)] w-80 max-w-[calc(100vw-1rem)] overflow-y-auto rounded-xl border border-[var(--at-border-strong)] bg-[var(--at-surface)] p-3 text-xs text-[var(--at-ink)] shadow-xl"
    >
      <div className="mb-2 flex items-center justify-between">
        <span className="inline-flex items-center gap-1.5 font-semibold text-[var(--at-ink)]">
          <Activity className="h-3.5 w-3.5 text-[var(--at-accent)]" />
          运行概览
        </span>
        <button
          type="button"
          onClick={() => void refresh(false)}
          disabled={loading}
          className="inline-flex items-center gap-1 rounded-md px-1.5 py-0.5 text-[11px] text-[var(--at-ink-secondary)] hover:bg-[var(--at-hover)] hover:text-[var(--at-ink)] disabled:opacity-50"
        >
          <RefreshCw className={`h-3 w-3 ${loading ? 'animate-spin' : ''}`} />
          刷新
        </button>
      </div>

      {/* 当前会话摘要 */}
      <div className="grid grid-cols-3 gap-1.5 rounded-lg border border-[var(--at-border)] bg-[var(--at-elevated)] p-2 text-center">
        <div>
          <div className="text-[10px] text-[var(--at-ink-muted)]">生图任务</div>
          <div className="mt-0.5 font-mono text-sm font-semibold text-[var(--at-ink)]">{overview.activeRuns}</div>
        </div>
        <div>
          <div className="text-[10px] text-[var(--at-ink-muted)]">接力流水线</div>
          <div className="mt-0.5 font-mono text-sm font-semibold text-[var(--at-ink)]">{overview.activePipelines}</div>
        </div>
        <div>
          <div className="text-[10px] text-[var(--at-ink-muted)]">待确认提案</div>
          <div className="mt-0.5 font-mono text-sm font-semibold text-[var(--at-ink)]">{overview.pendingProposals}</div>
        </div>
      </div>

      {((overview.contextTokens !== undefined && overview.contextTokens > 0) || (overview.compactedCount ?? 0) > 0) && (
        <div className="mt-2 flex items-center justify-between rounded-lg border border-[var(--at-border)] bg-[var(--at-elevated)]/60 px-2.5 py-1.5 text-[11px] text-[var(--at-ink-secondary)]">
          <span>上下文占用</span>
          <span className="font-mono text-[var(--at-ink)]">
            {overview.contextTokens
              ? (overview.contextTokens >= 1000 ? `${(overview.contextTokens / 1000).toFixed(1)}k tok` : `${overview.contextTokens} tok`)
              : '0 tok'}
            {(overview.compactedCount ?? 0) > 0 ? ` · 已压 ${overview.compactedCount} 条` : ''}
          </span>
        </div>
      )}

      {/* 采样策略快捷入口 */}
      <div className="mt-2 flex items-center justify-between rounded-lg border border-[var(--at-border)] bg-[var(--at-elevated)]/60 px-2.5 py-1.5">
        <div className="flex items-center gap-1.5 text-[11px]">
          <Sparkles className="h-3 w-3 text-[var(--at-accent)]" />
          <span className="text-[var(--at-ink-muted)]">采样策略</span>
          <span className="font-medium text-[var(--at-ink)]">
            {SAMPLING_LABELS[overview.samplingPreset] ?? overview.samplingPreset}
          </span>
        </div>
        {onOpenLlmSettings && (
          <button
            type="button"
            onClick={onOpenLlmSettings}
            className="inline-flex items-center gap-0.5 rounded px-1.5 py-0.5 text-[10px] text-[var(--at-accent)] hover:bg-[var(--at-accent-soft)]"
          >
            <Sliders className="h-2.5 w-2.5" />
            调整
          </button>
        )}
      </div>

      {onOpenUsageDashboard && (
        <button
          type="button"
          onClick={onOpenUsageDashboard}
          className="mt-2 flex w-full items-center justify-between rounded-lg border border-[var(--at-border)] bg-[var(--at-elevated)]/60 px-2.5 py-1.5 text-[11px] text-[var(--at-ink)] transition hover:border-[var(--at-accent-border)] hover:text-[var(--at-accent)]"
        >
          <span className="inline-flex items-center gap-1.5 font-medium">
            <BarChart3 className="h-3.5 w-3.5 text-[var(--at-accent)]" />
            用量与缓存仪表盘
          </span>
          <span className="text-[10px] text-[var(--at-ink-muted)]">查看统计 →</span>
        </button>
      )}

      {desktopNotify && (
        <div className="mt-2 rounded-lg border border-[var(--at-border)] bg-[var(--at-elevated)]/60 px-2.5 py-1.5">
          <div className="flex items-center justify-between gap-2 text-[11px]">
            <span className="inline-flex items-center gap-1.5 font-medium text-[var(--at-ink)]">
              {desktopNotify.enabled
                ? <Bell className="h-3.5 w-3.5 text-[var(--at-accent)]" />
                : <BellOff className="h-3.5 w-3.5 text-[var(--at-ink-muted)]" />}
              后台桌面提醒
            </span>
            <button
              type="button"
              disabled={!desktopNotify.supported}
              aria-pressed={desktopNotify.enabled}
              onClick={desktopNotify.onToggle}
              className={`rounded-md px-2 py-0.5 text-[10px] font-medium transition disabled:cursor-not-allowed disabled:opacity-45 ${
                desktopNotify.enabled
                  ? 'bg-[var(--at-accent)] text-[var(--at-accent-fg)]'
                  : 'border border-[var(--at-border)] bg-[var(--at-surface)] text-[var(--at-ink-secondary)] hover:border-[var(--at-accent-border)] hover:text-[var(--at-accent)]'
              }`}
            >
              {!desktopNotify.supported ? '不支持' : desktopNotify.enabled ? '已开启' : '未开启'}
            </button>
          </div>
          {desktopNotify.statusNote && (
            <div className="mt-1 text-[10px] text-amber-600 dark:text-amber-300">
              {desktopNotify.statusNote}
            </div>
          )}
        </div>
      )}

      {/* 后台任务队列 */}
      <div className="mt-3 border-t border-[var(--at-border)] pt-2.5">
        <div className="mb-1.5 flex items-center justify-between">
          <span className="font-medium text-[var(--at-ink-secondary)]">后台持久化任务</span>
          {counts && (
            <div className="flex items-center gap-1.5 font-mono text-[10px] text-[var(--at-ink-muted)]">
              <span>运行 {counts.running}</span>
              <span>·</span>
              <span>排队 {counts.queued}</span>
              {counts.failed > 0 && (
                <>
                  <span>·</span>
                  <span className="font-semibold text-rose-600 dark:text-rose-400">失败 {counts.failed}</span>
                </>
              )}
            </div>
          )}
        </div>

        {error && <Banner tone="error" message={error} className="mb-2" />}

        {!data && loading ? (
          <div className="flex items-center justify-center gap-1.5 py-4 text-[11px] text-[var(--at-ink-muted)]">
            <Loader2 className="h-3.5 w-3.5 animate-spin" />
            加载后台队列…
          </div>
        ) : !error && data && data.jobs.length === 0 ? (
          <div className="py-3 text-center text-[11px] text-[var(--at-ink-muted)]">暂无后台任务记录</div>
        ) : data && data.jobs.length > 0 ? (
          <div className="max-h-56 space-y-1.5 overflow-y-auto pr-0.5">
            {data.jobs.map(job => {
              const busy = busyJobIds.has(job.id)
              return (
                <div
                  key={job.id}
                  className="rounded-lg border border-[var(--at-border)] bg-[var(--at-elevated)]/55 p-2"
                >
                  <div className="flex items-center justify-between gap-1.5">
                    <span className="truncate font-medium text-[var(--at-ink)]">
                      {jobKindLabel(job.kind)}
                    </span>
                    {statusPill(job.status)}
                  </div>
                  <div className="mt-1 flex items-center justify-between text-[10px] text-[var(--at-ink-muted)]">
                    <span className="truncate font-mono">{job.dedupeKey || job.id.slice(0, 8)}</span>
                    <span>重试 {job.attempts}/{job.maxAttempts}</span>
                  </div>
                  {job.lastError && (
                    <div className="mt-1 line-clamp-2 rounded bg-rose-500/10 px-1.5 py-1 text-[10px] text-rose-700 dark:text-rose-200">
                      {job.lastError}
                    </div>
                  )}
                  {(job.status === 'failed' || job.status === 'cancelled' || job.status === 'queued' || job.status === 'running') && (
                    <div className="mt-1.5 flex justify-end gap-1.5">
                      {(job.status === 'failed' || job.status === 'cancelled') && (
                        <button
                          type="button"
                          disabled={busy}
                          onClick={() => void handleRetry(job.id)}
                          className="inline-flex items-center gap-1 rounded border border-[var(--at-accent-border)] bg-[var(--at-accent-soft)] px-2 py-0.5 text-[10px] font-medium text-[var(--at-accent)] hover:opacity-90 disabled:opacity-50"
                        >
                          <RotateCcw className="h-2.5 w-2.5" />
                          重试
                        </button>
                      )}
                      {(job.status === 'queued' || job.status === 'running') && (
                        <button
                          type="button"
                          disabled={busy}
                          onClick={() => void handleCancel(job.id)}
                          className="inline-flex items-center gap-1 rounded border border-[var(--at-border)] bg-[var(--at-surface)] px-2 py-0.5 text-[10px] text-[var(--at-ink-secondary)] hover:bg-[var(--at-hover)] disabled:opacity-50"
                        >
                          取消
                        </button>
                      )}
                    </div>
                  )}
                </div>
              )
            })}
          </div>
        ) : null}
      </div>
    </div>
  )
}
