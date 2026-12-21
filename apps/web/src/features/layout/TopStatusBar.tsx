import { useCallback, useRef, useState } from 'react'
import { ChevronDown, Cloud, Cpu, Moon, PanelRightClose, PanelRightOpen, Sun } from 'lucide-react'
import type { DoctorActionKind, WorkbenchStatusDto } from '@atelier/shared'
import { api } from '../../api/client.js'
import { useClickOutsideOrEscape } from '../../components/index.js'
import { ModeHeaderBadge } from '../prompts/index.js'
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
}: TopStatusBarProps) {
  const [popoverOpen, setPopoverOpen] = useState(false)
  const [doctor, setDoctor] = useState<DoctorModalState | null>(null)
  const pillRef = useRef<HTMLDivElement>(null)

  const closePopover = useCallback(() => setPopoverOpen(false), [])
  useClickOutsideOrEscape(pillRef, popoverOpen, closePopover)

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
      <header className="relative z-30 flex h-13 shrink-0 items-center justify-between border-b border-[var(--at-border)] bg-[var(--at-canvas)]/95 px-4 backdrop-blur">
        <div ref={pillRef} className="relative flex items-center gap-2 text-xs">
          <button
            type="button"
            aria-expanded={popoverOpen}
            onClick={() => setPopoverOpen(v => !v)}
            className={`flex items-center gap-1.5 rounded-full border px-2.5 py-1 transition hover:brightness-95 ${
              ready
                ? 'border-emerald-500/30 bg-emerald-500/10 text-emerald-700 dark:text-emerald-300'
                : 'border-[var(--at-border)] bg-[var(--at-elevated)] text-[var(--at-ink-secondary)]'
            }`}
          >
            {isCloud ? <Cloud className="h-3.5 w-3.5" /> : <Cpu className="h-3.5 w-3.5" />}
            <span className="font-medium">{pillLabel}</span>
            {workbench && (
              <span className="text-[11px] opacity-80">
                · {workbench.enabledWorkflowCount} 模板
                {workbench.activeRuns > 0 ? ` · ${workbench.activeRuns} 运行中` : ''}
              </span>
            )}
            <ChevronDown className={`h-3 w-3 opacity-70 transition-transform ${popoverOpen ? 'rotate-180' : ''}`} />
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

        <div className="flex items-center gap-1.5">
          <button
            type="button"
            onClick={onToggleTheme}
            title={theme === 'dark' ? '切换到日间模式' : '切换到黑夜模式'}
            className="inline-flex items-center gap-1.5 rounded-lg border border-[var(--at-border)] bg-[var(--at-elevated)] px-2.5 py-1.5 text-xs text-[var(--at-ink-secondary)] transition hover:border-[var(--at-accent-border)] hover:text-[var(--at-accent)]"
          >
            {theme === 'dark' ? <Sun className="h-3.5 w-3.5" /> : <Moon className="h-3.5 w-3.5" />}
            <span>{theme === 'dark' ? '日间' : '黑夜'}</span>
          </button>

          <button
            type="button"
            onClick={onToggleRightPanel}
            title={rightPanelOpen ? '收起右侧工作台' : '展开右侧工作台'}
            className={`inline-flex items-center gap-1.5 rounded-lg border px-2.5 py-1.5 text-xs transition ${
              rightPanelOpen
                ? 'border-[var(--at-accent-border)] bg-[var(--at-accent-soft)] text-[var(--at-accent)]'
                : 'border-[var(--at-border)] bg-[var(--at-elevated)] text-[var(--at-ink-secondary)] hover:border-[var(--at-accent-border)] hover:text-[var(--at-accent)]'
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
