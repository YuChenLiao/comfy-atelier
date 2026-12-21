import { useCallback, useEffect, useRef, useState } from 'react'

export interface TransientMessageState {
  message: string
  show: (msg: string, durationMs?: number) => void
  clear: () => void
}

export function useTransientMessage(defaultDurationMs = 2600): TransientMessageState {
  const [message, setMessage] = useState('')
  const timerRef = useRef<ReturnType<typeof setTimeout> | undefined>(undefined)

  const clear = useCallback(() => {
    if (timerRef.current !== undefined) {
      clearTimeout(timerRef.current)
      timerRef.current = undefined
    }
    setMessage('')
  }, [])

  const show = useCallback(
    (msg: string, durationMs?: number) => {
      if (timerRef.current !== undefined) {
        clearTimeout(timerRef.current)
      }
      setMessage(msg)
      const ms = durationMs ?? defaultDurationMs
      if (ms > 0) {
        timerRef.current = setTimeout(() => {
          timerRef.current = undefined
          setMessage('')
        }, ms)
      }
    },
    [defaultDurationMs],
  )

  useEffect(() => {
    return () => {
      if (timerRef.current !== undefined) {
        clearTimeout(timerRef.current)
      }
    }
  }, [])

  return { message, show, clear }
}
