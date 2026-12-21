import type { ReactNode } from 'react'
import { X } from 'lucide-react'

export type BannerTone = 'info' | 'success' | 'warning' | 'error'

export interface BannerProps {
  tone: BannerTone
  message: ReactNode
  /** 'card' renders a rounded bordered box; 'strip' renders a full-width top bar with bottom border. */
  variant?: 'card' | 'strip'
  onDismiss?: () => void
  action?: ReactNode
  className?: string
}

const CARD_TONE_CLASSES: Record<BannerTone, string> = {
  info: 'border-[var(--at-accent-border)] bg-[var(--at-accent-soft)] text-[var(--at-accent)]',
  success: 'border-emerald-500/30 bg-emerald-500/10 text-emerald-700 dark:text-emerald-300',
  warning: 'border-amber-500/35 bg-amber-500/10 text-amber-800 dark:text-amber-200',
  error: 'border-rose-500/30 bg-rose-500/10 text-rose-700 dark:text-rose-300',
}

const STRIP_TONE_CLASSES: Record<BannerTone, string> = {
  info: 'border-b border-[var(--at-accent-border)] bg-[var(--at-accent-soft)] text-[var(--at-accent)]',
  success: 'border-b border-emerald-500/30 bg-emerald-500/10 text-emerald-700 dark:text-emerald-300',
  warning: 'border-b border-amber-500/35 bg-amber-500/10 text-amber-800 dark:text-amber-200',
  error: 'border-b border-rose-500/30 bg-rose-500/10 text-rose-700 dark:text-rose-300',
}

export function Banner({
  tone,
  message,
  variant = 'card',
  onDismiss,
  action,
  className = '',
}: BannerProps) {
  const base = variant === 'strip'
    ? `flex items-center justify-between gap-2 px-3 py-1.5 text-[11px] ${STRIP_TONE_CLASSES[tone]}`
    : `flex items-start justify-between gap-2 rounded-lg border px-2.5 py-1.5 text-[11px] ${CARD_TONE_CLASSES[tone]}`

  return (
    <div role={tone === 'error' ? 'alert' : 'status'} className={`${base} ${className}`.trim()}>
      <div className="min-w-0 flex-1 break-words">{message}</div>
      {(action || onDismiss) && (
        <div className="flex shrink-0 items-center gap-1.5">
          {action}
          {onDismiss && (
            <button
              type="button"
              aria-label="关闭提示"
              onClick={onDismiss}
              className="rounded p-0.5 opacity-75 transition hover:opacity-100"
            >
              <X className="h-3 w-3" />
            </button>
          )}
        </div>
      )}
    </div>
  )
}
