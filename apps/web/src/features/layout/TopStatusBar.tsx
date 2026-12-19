import { Cloud, Cpu, Moon, PanelRightClose, PanelRightOpen, Sun } from 'lucide-react'
import type { WorkbenchStatusDto } from '@atelier/shared'

export type AtelierTheme = 'light' | 'dark'

interface TopStatusBarProps {
  workbench: WorkbenchStatusDto | null
  theme: AtelierTheme
  rightPanelOpen: boolean
  onToggleTheme: () => void
  onToggleRightPanel: () => void
}

export function TopStatusBar({
  workbench,
  theme,
  rightPanelOpen,
  onToggleTheme,
  onToggleRightPanel,
}: TopStatusBarProps) {
  const isCloud = workbench?.mode === 'cloud'
  const ready = workbench?.serviceState === 'ready' || workbench?.serviceState === 'external'

  return (
    <header className="flex h-13 shrink-0 items-center justify-between border-b border-[var(--at-border)] bg-[var(--at-canvas)]/95 px-4 backdrop-blur">
      <div className="flex items-center gap-2 text-xs">
        <div
          className={`flex items-center gap-1.5 rounded-full border px-2.5 py-1 ${
            ready
              ? 'border-emerald-500/30 bg-emerald-500/10 text-emerald-700 dark:text-emerald-300'
              : 'border-[var(--at-border)] bg-[var(--at-elevated)] text-[var(--at-ink-secondary)]'
          }`}
        >
          {isCloud ? <Cloud className="h-3.5 w-3.5" /> : <Cpu className="h-3.5 w-3.5" />}
          <span className="font-medium">
            {workbench ? (isCloud ? '云端算力' : '本机 ComfyUI') : '检测算力中…'}
          </span>
          {workbench && (
            <span className="text-[11px] opacity-80">
              · {workbench.enabledWorkflowCount} 模板
              {workbench.activeRuns > 0 ? ` · ${workbench.activeRuns} 运行中` : ''}
            </span>
          )}
        </div>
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
  )
}
