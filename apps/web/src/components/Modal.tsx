import { useEffect, useRef } from 'react'
import type { DragEventHandler, ReactNode } from 'react'
import { X } from 'lucide-react'

export type ModalSize = 'md' | 'lg' | 'xl' | '2xl' | '4xl' | '6xl' | 'auto'

const SIZE_CLASSES: Record<ModalSize, string> = {
  md: 'max-w-md',
  lg: 'max-w-lg',
  xl: 'max-w-xl',
  '2xl': 'max-w-2xl',
  '4xl': 'max-w-4xl',
  '6xl': 'max-w-6xl',
  auto: 'w-auto',
}

export interface ModalProps {
  ariaLabel: string
  onClose: () => void
  /** Defaults to `false` so form/edit modals cannot be dismissed accidentally. */
  closeOnBackdrop?: boolean
  /** Defaults to `true`. Set `false` while an inner editor owns Escape. */
  closeOnEscape?: boolean
  size?: ModalSize
  backdropTone?: 'default' | 'dark'
  panelClassName?: string
  onPanelDragOver?: DragEventHandler<HTMLDivElement>
  onPanelDrop?: DragEventHandler<HTMLDivElement>
  children: ReactNode
}

export function Modal({
  ariaLabel,
  onClose,
  closeOnBackdrop = false,
  closeOnEscape = true,
  size = 'lg',
  backdropTone = 'default',
  panelClassName = '',
  onPanelDragOver,
  onPanelDrop,
  children,
}: ModalProps) {
  const onCloseRef = useRef(onClose)
  onCloseRef.current = onClose

  useEffect(() => {
    if (!closeOnEscape) return
    const handleKeyDown = (ev: KeyboardEvent): void => {
      if (ev.key === 'Escape' && !ev.defaultPrevented) {
        onCloseRef.current()
      }
    }
    window.addEventListener('keydown', handleKeyDown)
    return () => window.removeEventListener('keydown', handleKeyDown)
  }, [closeOnEscape])

  const backdropClasses = backdropTone === 'dark'
    ? 'bg-black/75 backdrop-blur-sm'
    : 'bg-black/55 backdrop-blur-xs dark:bg-black/70'

  return (
    <div
      data-testid="modal-backdrop"
      className={`fixed inset-0 z-50 flex items-center justify-center p-4 ${backdropClasses}`}
      onClick={ev => {
        if (closeOnBackdrop && ev.target === ev.currentTarget) {
          onClose()
        }
      }}
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-label={ariaLabel}
        onDragOver={onPanelDragOver}
        onDrop={onPanelDrop}
        className={`flex max-h-[88vh] w-full flex-col overflow-hidden rounded-2xl border border-[var(--at-border-strong)] bg-[var(--at-surface)] text-[var(--at-ink)] shadow-2xl ${SIZE_CLASSES[size]} ${panelClassName}`}
      >
        {children}
      </div>
    </div>
  )
}

export interface ModalHeaderProps {
  title: ReactNode
  subtitle?: ReactNode
  icon?: ReactNode
  badge?: ReactNode
  extra?: ReactNode
  closeLabel?: string
  onClose: () => void
  className?: string
}

export function ModalHeader({
  title,
  subtitle,
  icon,
  badge,
  extra,
  closeLabel = '关闭弹窗',
  onClose,
  className = '',
}: ModalHeaderProps) {
  return (
    <div className={`flex items-center justify-between gap-2 border-b border-[var(--at-border)] px-4 py-3 ${className}`}>
      <div className="min-w-0">
        <div className="flex items-center gap-2">
          {icon}
          <h3 className="truncate text-sm font-semibold text-[var(--at-ink)]">{title}</h3>
          {badge}
        </div>
        {subtitle && (
          <p className="mt-0.5 text-[11px] text-[var(--at-ink-muted)]">{subtitle}</p>
        )}
      </div>
      <div className="flex shrink-0 items-center gap-2">
        {extra}
        <button
          type="button"
          aria-label={closeLabel}
          onClick={onClose}
          className="rounded-lg p-1 text-[var(--at-ink-muted)] transition hover:bg-[var(--at-hover)] hover:text-[var(--at-ink)]"
        >
          <X className="h-4 w-4" />
        </button>
      </div>
    </div>
  )
}
