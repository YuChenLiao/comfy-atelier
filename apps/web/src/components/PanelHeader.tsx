import type { ReactNode } from 'react'

export interface PanelHeaderProps {
  title: ReactNode
  subtitle?: ReactNode
  icon?: ReactNode
  badge?: ReactNode
  actions?: ReactNode
  /** When true, omits the outer border/padding so it can sit inside a multi-row toolbar container. */
  borderless?: boolean
  className?: string
}

export function PanelHeader({
  title,
  subtitle,
  icon,
  badge,
  actions,
  borderless = false,
  className = '',
}: PanelHeaderProps) {
  const outer = borderless
    ? `flex items-center justify-between gap-2 ${className}`
    : `flex shrink-0 items-center justify-between gap-2 border-b border-[var(--at-border)] px-3 py-2 ${className}`

  return (
    <div className={outer.trim()}>
      <div className="min-w-0">
        <div className="flex items-center gap-1.5 text-xs font-semibold text-[var(--at-ink)]">
          {icon}
          <span className="truncate">{title}</span>
          {badge}
        </div>
        {subtitle && (
          <div className="mt-0.5 truncate text-[10px] text-[var(--at-ink-muted)]">{subtitle}</div>
        )}
      </div>
      {actions && <div className="flex shrink-0 items-center gap-1">{actions}</div>}
    </div>
  )
}
