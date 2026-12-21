import { AlertTriangle, CheckCircle2, Loader2, XCircle } from 'lucide-react'
import type { DoctorActionKind, DoctorItemDto } from '@atelier/shared'
import { Modal, ModalHeader } from '../../components/index.js'

export interface DoctorModalState {
  busy: boolean
  ok: boolean
  error: string
  items: DoctorItemDto[]
}

interface DoctorModalProps {
  state: DoctorModalState
  onClose: () => void
  onAction: (kind: DoctorActionKind) => void
}

const ACTIONABLE_KINDS = new Set<string>(['bootstrap', 'start-service', 'discover', 'copy-report', 'open-settings'])

export function DoctorModal({ state, onClose, onAction }: DoctorModalProps) {
  return (
    <Modal ariaLabel="算力环境自检" onClose={onClose} closeOnBackdrop size="lg" panelClassName="max-h-[82vh]">
      <ModalHeader
        title="算力环境自检"
        closeLabel="关闭自检"
        onClose={onClose}
        badge={!state.busy && !state.error ? (
          <span
            className={`rounded-full px-2 py-0.5 text-[10px] font-medium ${
              state.ok
                ? 'bg-emerald-500/15 text-emerald-700 dark:text-emerald-300'
                : 'bg-rose-500/15 text-rose-700 dark:text-rose-300'
            }`}
          >
            {state.ok ? '全部通过' : '存在阻塞项'}
          </span>
        ) : undefined}
      />

        <div className="flex-1 overflow-y-auto p-4 text-xs">
          {state.busy ? (
            <div className="flex items-center justify-center gap-2 py-10 text-[var(--at-ink-secondary)]">
              <Loader2 className="h-4 w-4 animate-spin text-[var(--at-accent)]" />
              正在探测算力与工作流环境…
            </div>
          ) : state.error ? (
            <div className="rounded-xl border border-rose-500/30 bg-rose-500/10 p-3 text-rose-700 dark:text-rose-300">
              {state.error}
            </div>
          ) : (
            <ul className="space-y-2.5">
              {state.items.map(item => (
                <li
                  key={item.id}
                  className="rounded-xl border border-[var(--at-border)] bg-[var(--at-elevated)] p-3"
                >
                  <div className="flex items-start justify-between gap-2">
                    <div className="flex min-w-0 items-center gap-2">
                      {item.level === 'ok' ? (
                        <CheckCircle2 className="h-4 w-4 shrink-0 text-emerald-500" />
                      ) : item.level === 'warn' ? (
                        <AlertTriangle className="h-4 w-4 shrink-0 text-amber-500" />
                      ) : (
                        <XCircle className="h-4 w-4 shrink-0 text-rose-500" />
                      )}
                      <span className="font-medium text-[var(--at-ink)]">{item.title}</span>
                    </div>
                    {item.action && ACTIONABLE_KINDS.has(item.action.kind) && (
                      <button
                        type="button"
                        onClick={() => onAction(item.action!.kind)}
                        className="shrink-0 rounded-md border border-[var(--at-accent-border)] bg-[var(--at-accent-soft)] px-2 py-0.5 text-[11px] font-medium text-[var(--at-accent)] transition hover:opacity-85"
                      >
                        {item.action.label}
                      </button>
                    )}
                  </div>
                  <div className="mt-1 pl-6 text-[11px] text-[var(--at-ink-secondary)]">{item.detail}</div>
                  {item.fix && (
                    <div className="mt-1 pl-6 text-[11px] text-[var(--at-ink-muted)]">建议：{item.fix}</div>
                  )}
                </li>
              ))}
            </ul>
          )}
        </div>
    </Modal>
  )
}
