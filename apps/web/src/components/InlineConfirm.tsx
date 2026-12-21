import { useState } from 'react'
import type { ReactNode } from 'react'

export interface InlineConfirmProps {
  idleLabel: ReactNode
  idleIcon?: ReactNode
  idleTitle?: string
  idleClassName?: string
  confirmLabel?: string
  cancelLabel?: string
  busy?: boolean
  disabled?: boolean
  /** Optional controlled state. When omitted, InlineConfirm manages its own confirming state. */
  confirming?: boolean
  onConfirmingChange?: (next: boolean) => void
  onConfirm: () => void | Promise<void>
}

export function InlineConfirm({
  idleLabel,
  idleIcon,
  idleTitle,
  idleClassName = 'inline-flex items-center gap-1 rounded-md border border-[var(--at-border-strong)] bg-[var(--at-surface)] px-2 py-0.5 text-[10px] text-rose-600 hover:border-rose-500/40 dark:text-rose-300 disabled:opacity-45',
  confirmLabel = '确认删除',
  cancelLabel = '取消',
  busy = false,
  disabled = false,
  confirming: controlledConfirming,
  onConfirmingChange,
  onConfirm,
}: InlineConfirmProps) {
  const [internalConfirming, setInternalConfirming] = useState(false)
  const isControlled = controlledConfirming !== undefined
  const isConfirming = isControlled ? controlledConfirming : internalConfirming

  const setConfirming = (next: boolean): void => {
    if (!isControlled) setInternalConfirming(next)
    onConfirmingChange?.(next)
  }

  if (isConfirming) {
    return (
      <span className="inline-flex items-center gap-1">
        <button
          type="button"
          disabled={disabled || busy}
          onClick={() => {
            void Promise.resolve(onConfirm()).finally(() => {
              if (!isControlled) setInternalConfirming(false)
            })
          }}
          className="rounded-md bg-rose-600 px-2 py-0.5 text-[10px] font-medium text-white hover:bg-rose-700 disabled:opacity-45"
        >
          {busy ? '处理中…' : confirmLabel}
        </button>
        <button
          type="button"
          disabled={busy}
          onClick={() => setConfirming(false)}
          className="rounded-md border border-[var(--at-border-strong)] px-2 py-0.5 text-[10px] text-[var(--at-ink-secondary)] hover:text-[var(--at-ink)] disabled:opacity-45"
        >
          {cancelLabel}
        </button>
      </span>
    )
  }

  return (
    <button
      type="button"
      title={idleTitle}
      disabled={disabled || busy}
      onClick={() => setConfirming(true)}
      className={idleClassName}
    >
      {idleIcon}
      {idleLabel}
    </button>
  )
}
