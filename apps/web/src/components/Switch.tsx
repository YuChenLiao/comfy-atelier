export interface SwitchProps {
  checked: boolean
  disabled?: boolean
  label: string
  size?: 'sm' | 'md'
  className?: string
  onChange: (next: boolean) => void
}

export function Switch({
  checked,
  disabled = false,
  label,
  size = 'md',
  className = '',
  onChange,
}: SwitchProps) {
  const trackClasses = size === 'sm' ? 'h-4 w-7' : 'h-5 w-9'
  const knobClasses = size === 'sm'
    ? `h-3 w-3 ${checked ? 'translate-x-3.5' : 'translate-x-0.5'}`
    : `h-3.5 w-3.5 ${checked ? 'translate-x-[18px]' : 'translate-x-[3px]'}`

  return (
    <button
      type="button"
      role="switch"
      aria-checked={checked}
      aria-label={label}
      disabled={disabled}
      onClick={() => onChange(!checked)}
      className={`relative inline-flex shrink-0 items-center rounded-full transition disabled:opacity-45 ${trackClasses} ${
        checked ? 'bg-[var(--at-accent)]' : 'bg-[var(--at-border-strong)]'
      } ${className}`}
    >
      <span className={`inline-block rounded-full bg-white shadow transition-transform ${knobClasses}`} />
    </button>
  )
}
