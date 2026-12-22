import { Minimize2, Zap } from 'lucide-react'
import type { ContextBreakdownDto, ContextBreakdownSegmentId } from '@atelier/shared'

const SEGMENT_COLORS: Record<ContextBreakdownSegmentId, string> = {
  system: 'bg-sky-500',
  history: 'bg-[var(--at-accent)]',
  tools: 'bg-violet-500',
  media: 'bg-amber-500',
  summary: 'bg-emerald-500',
}

function fmtTok(n: number): string {
  if (n >= 1000) return `${(n / 1000).toFixed(1)}k`
  return String(n)
}

interface ContextBreakdownPopoverProps {
  breakdown: ContextBreakdownDto
  canCompact: boolean
  compacting?: boolean
  disabled?: boolean
  onCompact?: () => void
}

export function ContextBreakdownPopover({
  breakdown,
  canCompact,
  compacting,
  disabled,
  onCompact,
}: ContextBreakdownPopoverProps) {
  const effectiveTokens = breakdown.latestPromptTokens > 0
    ? breakdown.latestPromptTokens
    : breakdown.totalEstimatedTokens
  const pct = Math.round(breakdown.usageRatio * 100)

  return (
    <div
      role="dialog"
      aria-label="上下文构成透视"
      className="absolute bottom-full right-0 z-40 mb-2 w-72 max-w-[calc(100vw-2rem)] rounded-xl border border-[var(--at-border-strong)] bg-[var(--at-surface)] p-3 text-xs text-[var(--at-ink)] shadow-xl sm:left-0 sm:right-auto"
    >
      <div className="flex items-center justify-between gap-2">
        <span className="font-semibold">上下文构成透视</span>
        <span className="font-mono text-[11px] text-[var(--at-ink-secondary)]">
          {fmtTok(effectiveTokens)} / {fmtTok(breakdown.budgetTokens)} ({pct}%)
        </span>
      </div>

      {/* Stacked bar */}
      <div className="mt-2 flex h-2 w-full overflow-hidden rounded-full bg-[var(--at-elevated)]">
        {breakdown.segments.map(seg => (
          <div
            key={seg.id}
            title={`${seg.label}: ${fmtTok(seg.estimatedTokens)} tok`}
            className={`h-full min-w-[3px] ${SEGMENT_COLORS[seg.id]}`}
            style={{ flexGrow: Math.max(1, seg.estimatedTokens), flexBasis: 0 }}
          />
        ))}
      </div>

      {/* Breakdown rows */}
      <ul className="mt-2.5 space-y-1.5">
        {breakdown.segments.map(seg => (
          <li key={seg.id} className="flex items-center justify-between gap-2 text-[11px]">
            <div className="flex min-w-0 items-center gap-1.5">
              <span className={`h-2 w-2 shrink-0 rounded-full ${SEGMENT_COLORS[seg.id]}`} />
              <span className="truncate text-[var(--at-ink)]">{seg.label}</span>
              <span className="truncate text-[10px] text-[var(--at-ink-muted)]">{seg.detail}</span>
            </div>
            <span className="shrink-0 font-mono text-[10px] text-[var(--at-ink-secondary)]">
              ~{fmtTok(seg.estimatedTokens)}
            </span>
          </li>
        ))}
      </ul>

      {breakdown.cachedTokens > 0 && (
        <div className="mt-2 flex items-center justify-between rounded-lg bg-emerald-500/10 px-2 py-1 text-[10px] text-emerald-700 dark:text-emerald-300">
          <span className="inline-flex items-center gap-1">
            <Zap className="h-3 w-3" />
            本会话累计缓存命中
          </span>
          <span className="font-mono font-medium">{fmtTok(breakdown.cachedTokens)} tok</span>
        </div>
      )}

      {onCompact && (
        <button
          type="button"
          disabled={disabled || compacting || !canCompact}
          onClick={onCompact}
          className="mt-2.5 inline-flex w-full items-center justify-center gap-1.5 rounded-lg border border-[var(--at-accent-border)] bg-[var(--at-accent-soft)] px-2.5 py-1.5 text-[11px] font-medium text-[var(--at-accent)] transition hover:opacity-90 disabled:cursor-not-allowed disabled:opacity-45"
        >
          <Minimize2 className="h-3.5 w-3.5" />
          {compacting ? '正在压缩上下文…' : '立即压缩上下文'}
        </button>
      )}
    </div>
  )
}
