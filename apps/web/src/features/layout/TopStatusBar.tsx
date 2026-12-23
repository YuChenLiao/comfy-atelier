import { useCallback, useEffect, useRef, useState } from 'react'
import { Activity, ChevronDown, Cloud, Cpu, Moon, PanelRightClose, PanelRightOpen, Search, Sun } from 'lucide-react'
import type { BackgroundJobsCountsDto, BackgroundJobsListResponse, DoctorActionKind, WorkbenchStatusDto } from '@atelier/shared'
import { api } from '../../api/client.js'
import { useClickOutsideOrEscape } from '../../components/index.js'
import { ModeHeaderBadge } from '../prompts/index.js'
import { ActivityOverviewPopover } from './ActivityOverviewPopover.js'
import type { SessionOverviewMetrics } from './ActivityOverviewPopover.js'
import { DoctorModal } from './DoctorModal.js'
import type { DoctorModalState } from './DoctorModal.js'
import { ServiceStatusPopover } from './ServiceStatusPopover.js'

export type AtelierTheme = 'light' | 'dark'

interface TopStatusBarProps {
  workbench: WorkbenchStatusDto | null
  theme: AtelierTheme
  rightPanelOpen: boolean
  onToggleTheme: () => void
  onToggleRightPanel: () => void
  onRefreshWorkbench?: () => void
  onWorkflowsBootstrapped?: () => void
  onOpenComputePanel?: () => void
  onComputeChanged?: () => void
  activeModeBadge?: {
    modeId: string
    modeName: string
    description?: string
  } | null
  onExitModeCreator?: () => void
  overview?: SessionOverviewMetrics
  jobsVersion?: number
  onOpenLlmSettings?: () => void
  onOpenUsageDashboard?: () => void
  desktopNotify?: {
    enabled: boolean
    supported: boolean
    statusNote?: string
    onToggle: () => void
  }
  onOpenCommandPalette?: () => void
}

export function TopStatusBar({
  workbench,
  theme,
  rightPanelOpen,
  onToggleTheme,
  onToggleRightPanel,
  onRefreshWorkbench,
  onWorkflowsBootstrapped,
  onOpenComputePanel,
  onComputeChanged,
  activeModeBadge,
  onExitModeCreator,
  overview,
  jobsVersion = 0,
  onOpenLlmSettings,
  onOpenUsageDashboard,
  desktopNotify,
  onOpenCommandPalette,
}: TopStatusBarProps) {
  const [popoverOpen, setPopoverOpen] = useState(false)
  const [overviewOpen, setOverviewOpen] = useState(false)
  const [jobCounts, setJobCounts] = useState<BackgroundJobsCountsDto | null>(null)
  const [doctor, setDoctor] = useState<DoctorModalState | null>(null)
  const pillRef = useRef<HTMLDivElement>(null)
  const pillBtnRef = useRef<HTMLButtonElement>(null)
  const overviewRef = useRef<HTMLDivElement>(null)
  const overviewBtnRef = useRef<HTMLButtonElement>(null)

  const closePopover = useCallback(() => {
    const hadFocusInside = Boolean(pillRef.current?.contains(document.activeElement))
    setPopoverOpen(false)
    if (hadFocusInside) pillBtnRef.current?.focus()
  }, [])
  const closeOverview = useCallback(() => {
    const hadFocusInside = Boolean(overviewRef.current?.contains(document.activeElement))
    setOverviewOpen(false)
    if (hadFocusInside) overviewBtnRef.current?.focus()
  }, [])
  useClickOutsideOrEscape(pillRef, popoverOpen, closePopover)
  useClickOutsideOrEscape(overviewRef, overviewOpen, closeOverview)

  const handleSummaryLoaded = useCallback((res: BackgroundJobsListResponse) => {
    setJobCounts(res.counts)
  }, [])

  useEffect(() => {
    if (typeof api.listJobs !== 'function') return
    const ac = new AbortController()
    void api.listJobs(1, ac.signal).then(res => {
      if (!ac.signal.aborted) setJobCounts(res.counts)
    }).catch(() => {})
    return () => { ac.abort() }
  }, [jobsVersion])

  const runDoctor = async (): Promise<void> => {
    setPopoverOpen(false)
    setDoctor({ busy: true, ok: true, error: '', items: [] })
    try {
      const report = await api.fetchDoctorReport(true)
      setDoctor({ busy: false, ok: report.ok, error: '', items: report.items })
    } catch (err) {
      setDoctor({
        busy: false,
        ok: false,
        error: err instanceof Error ? err.message : String(err),
        items: [],
      })
    }
  }

  const handleDoctorAction = async (kind: DoctorActionKind): Promise<void> => {
    try {
      if (kind === 'open-settings') {
        setDoctor(null)
        onOpenComputePanel?.()
        return
      }
      if (kind === 'bootstrap') {
        await api.bootstrapWorkflows()
        onWorkflowsBootstrapped?.()
        onRefreshWorkbench?.()
        await runDoctor()
      } else if (kind === 'start-service') {
        await api.startLocalService()
        onRefreshWorkbench?.()
      } else if (kind === 'discover') {
        await api.discoverLocalService()
        await runDoctor()
      } else if (kind === 'copy-report') {
        const text = (doctor?.items ?? [])
          .map(i => `[${i.level}] ${i.title}: ${i.detail}${i.fix ? ` (${i.fix})` : ''}`)
          .join('\n')
        void navigator.clipboard?.writeText(text).catch(() => {})
      }
    } catch {
      // leave modal open for user visibility
    }
  }

  const isCloud = workbench?.mode === 'cloud'
  const ready = workbench?.serviceState === 'ready' || workbench?.serviceState === 'external'
  const pillLabel = workbench
    ? (isCloud ? (workbench.activeCloudName || '云端算力') : '本机 ComfyUI')
    : '检测算力中…'

  return (
    <>
      <header className="relative z-30 flex h-12 shrink-0 items-center justify-between gap-2 border-b border-[var(--at-border)] bg-[var(--at-canvas)]/95 px-3.5 backdrop-blur">
        <div ref={pillRef} className="relative flex min-w-0 items-center gap-2 text-xs">
          <button
            ref={pillBtnRef}
            type="button"
            aria-haspopup="dialog"
            aria-expanded={popoverOpen}
            onClick={() => {
              setOverviewOpen(false)
              setPopoverOpen(v => !v)
            }}
            className={`flex min-w-0 items-center gap-1.5 rounded-full border px-2.5 py-1 transition hover:brightness-95 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--at-accent)]/40 ${
              ready
                ? 'border-emerald-500/30 bg-emerald-500/10 text-emerald-700 dark:text-emerald-300'
                : 'border-[var(--at-border)] bg-[var(--at-elevated)] text-[var(--at-ink-secondary)]'
            }`}
          >
            {isCloud ? <Cloud className="h-3.5 w-3.5 shrink-0" /> : <Cpu className="h-3.5 w-3.5 shrink-0" />}
            <span className="max-w-[160px] truncate font-medium">{pillLabel}</span>
            {workbench && (
              <span className="hidden shrink-0 text-[11px] opacity-80 md:inline">
                · {workbench.enabledWorkflowCount} 模板
              </span>
            )}
            {workbench && workbench.activeRuns > 0 && (
              <span className="shrink-0 text-[11px] opacity-80">
                · {workbench.activeRuns} 运行中
              </span>
            )}
            <ChevronDown className={`h-3 w-3 shrink-0 opacity-70 transition-transform ${popoverOpen ? 'rotate-180' : ''}`} />
          </button>

          {popoverOpen && (
            <ServiceStatusPopover
              onRunDoctor={() => void runDoctor()}
              onRefreshWorkbench={onRefreshWorkbench}
              onOpenComputePanel={onOpenComputePanel
                ? () => {
                    setPopoverOpen(false)
                    onOpenComputePanel()
                  }
                : undefined}
              onComputeChanged={onComputeChanged}
            />
          )}

          {activeModeBadge && (
            <ModeHeaderBadge
              modeId={activeModeBadge.modeId}
              modeName={activeModeBadge.modeName}
              description={activeModeBadge.description}
              onExitCreator={onExitModeCreator}
            />
          )}
        </div>

        <div className="flex shrink-0 items-center gap-1">
          {onOpenCommandPalette && (
            <button
              type="button"
              onClick={onOpenCommandPalette}
              aria-label="打开命令面板"
              title="打开全局命令面板 (Ctrl+K)"
              className="inline-flex h-8 items-center gap-1.5 rounded-lg border border-transparent px-2 text-xs text-[var(--at-ink-secondary)] transition hover:bg-[var(--at-elevated)] hover:text-[var(--at-ink)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--at-accent)]/40"
            >
              <Search className="h-3.5 w-3.5" />
              <span className="hidden sm:inline">命令</span>
              <kbd className="hidden rounded border border-[var(--at-border)] bg-[var(--at-surface)] px-1 py-0.5 font-mono text-[10px] leading-none text-[var(--at-ink-secondary)] sm:inline">
                Ctrl+K
              </kbd>
            </button>
          )}
          {overview && (
            <div ref={overviewRef} className="relative">
              {(() => {
                const activeCount = overview.activeRuns
                  + overview.activePipelines
                  + overview.pendingProposals
                  + (jobCounts ? jobCounts.running + jobCounts.queued : 0)
                const failedJobs = jobCounts?.failed ?? 0
                return (
                  <button
                    ref={overviewBtnRef}
                    type="button"
                    aria-haspopup="dialog"
                    aria-expanded={overviewOpen}
                    onClick={() => {
                      setPopoverOpen(false)
                      setOverviewOpen(v => !v)
                    }}
                    title="查看当前会话与后台任务概览"
                    className={`inline-flex h-8 items-center gap-1.5 rounded-lg border px-2 text-xs transition focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--at-accent)]/40 ${
                      overviewOpen
                        ? 'border-[var(--at-accent-border)] bg-[var(--at-accent-soft)] text-[var(--at-accent)]'
                        : 'border-transparent bg-transparent text-[var(--at-ink-secondary)] hover:bg-[var(--at-elevated)] hover:text-[var(--at-ink)]'
                    }`}
                  >
                    <Activity className="h-3.5 w-3.5" />
                    <span>概览</span>
                    {activeCount > 0 && (
                      <span className="rounded-full bg-[var(--at-accent)] px-1.5 py-0.5 font-mono text-[10px] font-semibold leading-none text-[var(--at-accent-fg)]">
                        {activeCount}
                        <span className="sr-only"> 项进行中</span>
                      </span>
                    )}
                    {failedJobs > 0 && (
                      <span
                        title={`${failedJobs} 个后台任务失败`}
                        className="h-2 w-2 rounded-full bg-rose-500"
                      >
                        <span className="sr-only">{failedJobs} 个后台任务失败</span>
                      </span>
                    )}
                  </button>
                )
              })()}
              {overviewOpen && (
                <ActivityOverviewPopover
                  overview={overview}
                  jobsVersion={jobsVersion}
                  onOpenLlmSettings={onOpenLlmSettings
                    ? () => {
                        setOverviewOpen(false)
                        onOpenLlmSettings()
                      }
                    : undefined}
                  onOpenUsageDashboard={onOpenUsageDashboard
                    ? () => {
                        setOverviewOpen(false)
                        onOpenUsageDashboard()
                      }
                    : undefined}
                  desktopNotify={desktopNotify}
                  onSummaryLoaded={handleSummaryLoaded}
                />
              )}
            </div>
          )}

          <button
            type="button"
            onClick={onToggleTheme}
            aria-label={theme === 'dark' ? '切换到日间模式' : '切换到黑夜模式'}
            title={theme === 'dark' ? '切换到日间模式' : '切换到黑夜模式'}
            className="inline-flex h-8 w-8 items-center justify-center rounded-lg border border-transparent text-[var(--at-ink-secondary)] transition hover:bg-[var(--at-elevated)] hover:text-[var(--at-ink)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--at-accent)]/40"
          >
            {theme === 'dark' ? <Sun className="h-3.5 w-3.5" /> : <Moon className="h-3.5 w-3.5" />}
          </button>

          <button
            type="button"
            aria-expanded={rightPanelOpen}
            onClick={onToggleRightPanel}
            title={rightPanelOpen ? '收起右侧工作台' : '展开右侧工作台'}
            className={`inline-flex h-8 items-center gap-1.5 rounded-lg border px-2 text-xs transition focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--at-accent)]/40 ${
              rightPanelOpen
                ? 'border-[var(--at-accent-border)] bg-[var(--at-accent-soft)] text-[var(--at-accent)]'
                : 'border-transparent bg-transparent text-[var(--at-ink-secondary)] hover:bg-[var(--at-elevated)] hover:text-[var(--at-ink)]'
            }`}
          >
            {rightPanelOpen ? <PanelRightClose className="h-3.5 w-3.5" /> : <PanelRightOpen className="h-3.5 w-3.5" />}
            <span>工作台</span>
          </button>
        </div>
      </header>

      {doctor && (
        <DoctorModal
          state={doctor}
          onClose={() => setDoctor(null)}
          onAction={kind => void handleDoctorAction(kind)}
        />
      )}
    </>
  )
}
