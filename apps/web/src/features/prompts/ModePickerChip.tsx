import { useCallback, useRef, useState } from 'react'
import { Check, ChevronDown, Compass, Settings2 } from 'lucide-react'
import type { PromptSkillDto } from '@atelier/shared'
import { useClickOutsideOrEscape } from '../../components/index.js'

interface ModePickerChipProps {
  modes: PromptSkillDto[]
  currentModeId: string
  defaultModeId?: string
  disabled?: boolean
  onSelect: (modeId: string) => void
  onManageModes?: () => void
}

export function ModePickerChip({
  modes,
  currentModeId,
  defaultModeId,
  disabled = false,
  onSelect,
  onManageModes,
}: ModePickerChipProps) {
  const [open, setOpen] = useState(false)
  const wrapRef = useRef<HTMLDivElement>(null)
  const close = useCallback(() => setOpen(false), [])
  useClickOutsideOrEscape(wrapRef, open, close)

  if (modes.length === 0) return null
  const active = modes.find(m => m.id === currentModeId) ?? modes[0]!

  return (
    <div ref={wrapRef} className="relative inline-block text-left">
      <button
        type="button"
        disabled={disabled}
        aria-haspopup="listbox"
        aria-expanded={open}
        onClick={() => setOpen(v => !v)}
        className="inline-flex items-center gap-1.5 rounded-full border border-[var(--at-border-strong)] bg-[var(--at-surface)] px-3 py-1.5 text-xs font-medium text-[var(--at-ink)] shadow-2xs transition hover:border-[var(--at-accent-border)] hover:text-[var(--at-accent)] disabled:opacity-50"
      >
        <Compass className="h-3.5 w-3.5 text-[var(--at-accent)]" />
        <span>创作模式：{active.name}</span>
        <ChevronDown className={`h-3.5 w-3.5 opacity-70 transition-transform ${open ? 'rotate-180' : ''}`} />
      </button>

      {open && (
        <div
          role="listbox"
          aria-label="选择创作模式"
          className="absolute left-1/2 z-40 mt-2 w-72 -translate-x-1/2 overflow-hidden rounded-xl border border-[var(--at-border-strong)] bg-[var(--at-surface)] p-1.5 shadow-xl"
        >
          <div className="max-h-64 space-y-0.5 overflow-y-auto">
            {modes.map(mode => {
              const selected = mode.id === active.id
              return (
                <button
                  key={mode.id}
                  type="button"
                  role="option"
                  aria-selected={selected}
                  onClick={() => {
                    setOpen(false)
                    if (!selected) onSelect(mode.id)
                  }}
                  className={`flex w-full items-start gap-2 rounded-lg px-2.5 py-2 text-left transition ${
                    selected
                      ? 'bg-[var(--at-accent-soft)] text-[var(--at-accent)]'
                      : 'text-[var(--at-ink)] hover:bg-[var(--at-hover)]'
                  }`}
                >
                  <div className="min-w-0 flex-1">
                    <div className="flex items-center gap-1.5 text-xs font-medium">
                      <span className="truncate">{mode.name}</span>
                      {mode.id === defaultModeId && (
                        <span className="rounded bg-[var(--at-elevated)] px-1 py-0.5 text-[9px] font-normal text-[var(--at-ink-muted)]">
                          默认
                        </span>
                      )}
                      {mode.trust === 'user' && (
                        <span className="rounded bg-[var(--at-elevated)] px-1 py-0.5 text-[9px] font-normal text-[var(--at-ink-secondary)]">
                          自定义
                        </span>
                      )}
                    </div>
                    {mode.description && (
                      <div className="mt-0.5 line-clamp-2 text-[11px] font-normal text-[var(--at-ink-muted)]">
                        {mode.description}
                      </div>
                    )}
                  </div>
                  {selected && <Check className="mt-0.5 h-3.5 w-3.5 shrink-0" />}
                </button>
              )
            })}
          </div>
          {onManageModes && (
            <div className="mt-1 border-t border-[var(--at-border)] pt-1">
              <button
                type="button"
                onClick={() => {
                  setOpen(false)
                  onManageModes()
                }}
                className="flex w-full items-center gap-1.5 rounded-lg px-2.5 py-1.5 text-[11px] text-[var(--at-ink-secondary)] transition hover:bg-[var(--at-hover)] hover:text-[var(--at-accent)]"
              >
                <Settings2 className="h-3.5 w-3.5" />
                <span>管理创作模式…</span>
              </button>
            </div>
          )}
        </div>
      )}
    </div>
  )
}
