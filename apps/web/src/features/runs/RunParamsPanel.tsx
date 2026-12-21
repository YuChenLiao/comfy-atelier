import { useState } from 'react'
import { CopyButton } from '../../components/index.js'
import type { ExtractedRunSummary } from './run-params.js'

interface RunParamsPanelProps {
  summary: ExtractedRunSummary
}

export function RunParamsPanel({ summary }: RunParamsPanelProps) {
  const [showFullPrompt, setShowFullPrompt] = useState(false)

  return (
    <div className="space-y-2 border-b border-[var(--at-border)] bg-[var(--at-elevated)]/40 px-3 py-2.5 text-xs">
      {summary.positivePrompt && (
        <div className="space-y-1">
          <div className="flex items-center justify-between gap-2">
            <span className="text-[10px] font-medium text-[var(--at-ink-muted)]">正向提示词</span>
            <CopyButton
              text={summary.positivePrompt}
              label="复制提示词"
              className="inline-flex items-center gap-1 rounded px-1.5 py-0.5 text-[10px] text-[var(--at-ink-secondary)] transition hover:bg-[var(--at-hover)] hover:text-[var(--at-ink)]"
            />
          </div>
          <div
            onClick={() => setShowFullPrompt(v => !v)}
            title="点击展开/收起完整提示词"
            className={`cursor-pointer whitespace-pre-wrap rounded-lg border border-[var(--at-border)] bg-[var(--at-surface)] px-2.5 py-1.5 text-[11px] leading-relaxed text-[var(--at-ink)] ${
              showFullPrompt ? '' : 'line-clamp-3'
            }`}
          >
            {summary.positivePrompt}
          </div>
        </div>
      )}

      {summary.negativePrompt && (
        <div className="space-y-1">
          <div className="text-[10px] font-medium text-[var(--at-ink-muted)]">负向提示词</div>
          <div className="line-clamp-2 whitespace-pre-wrap rounded-lg border border-[var(--at-border)] bg-[var(--at-surface)]/70 px-2.5 py-1.5 text-[11px] leading-relaxed text-[var(--at-ink-secondary)]">
            {summary.negativePrompt}
          </div>
        </div>
      )}

      {summary.chips.length > 0 && (
        <div className="flex flex-wrap gap-1.5">
          {summary.chips.map(chip => (
            <span
              key={`${chip.label}-${chip.value}`}
              className="inline-flex items-center gap-1 rounded-md border border-[var(--at-border)] bg-[var(--at-surface)] px-2 py-0.5 text-[10px]"
            >
              <span className="text-[var(--at-ink-muted)]">{chip.label}</span>
              <span className="max-w-[140px] truncate font-mono text-[var(--at-ink)]">{chip.value}</span>
            </span>
          ))}
        </div>
      )}

      {summary.extraParams.length > 0 && (
        <div className="flex flex-wrap gap-x-3 gap-y-1 text-[10px] text-[var(--at-ink-muted)]">
          {summary.extraParams.map(param => (
            <span key={param.label} className="truncate">
              {param.label}: <span className="font-mono text-[var(--at-ink-secondary)]">{param.value}</span>
            </span>
          ))}
        </div>
      )}
    </div>
  )
}
