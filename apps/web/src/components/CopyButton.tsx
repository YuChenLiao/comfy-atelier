import { useCallback, useEffect, useRef, useState } from 'react'
import { Check, Copy } from 'lucide-react'

export interface CopyButtonProps {
  text: string
  label?: string
  copiedLabel?: string
  title?: string
  iconOnly?: boolean
  className?: string
  onCopied?: () => void
}

export function CopyButton({
  text,
  label = '复制',
  copiedLabel = '已复制',
  title,
  iconOnly = false,
  className = 'inline-flex items-center gap-1 rounded border border-[var(--at-border)] bg-[var(--at-surface)] px-1.5 py-0.5 text-[10px] text-[var(--at-ink-secondary)] transition hover:border-[var(--at-accent-border)] hover:text-[var(--at-accent)]',
  onCopied,
}: CopyButtonProps) {
  const [copied, setCopied] = useState(false)
  const timerRef = useRef<ReturnType<typeof setTimeout> | undefined>(undefined)

  useEffect(() => {
    return () => {
      if (timerRef.current !== undefined) clearTimeout(timerRef.current)
    }
  }, [])

  const handleCopy = useCallback(async () => {
    try {
      await navigator.clipboard.writeText(text)
      setCopied(true)
      onCopied?.()
      if (timerRef.current !== undefined) clearTimeout(timerRef.current)
      timerRef.current = setTimeout(() => {
        timerRef.current = undefined
        setCopied(false)
      }, 1600)
    } catch {
      // clipboard unavailable
    }
  }, [text, onCopied])

  return (
    <button
      type="button"
      title={title ?? (copied ? copiedLabel : label)}
      onClick={() => void handleCopy()}
      className={className}
    >
      {copied ? (
        <Check className="h-3 w-3 text-emerald-500" />
      ) : (
        <Copy className="h-3 w-3" />
      )}
      {!iconOnly && <span>{copied ? copiedLabel : label}</span>}
    </button>
  )
}
