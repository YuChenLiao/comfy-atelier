import { useCallback, useEffect, useRef, useState } from 'react'

const STORAGE_KEY = 'atelier-desktop-notify'

export interface DesktopNotifyPayload {
  title: string
  body?: string
  tag?: string
  onClick?: () => void
}

export interface DesktopNotificationsController {
  supported: boolean
  permission: NotificationPermission | 'unsupported'
  enabled: boolean
  statusNote: string
  toggle: () => Promise<void>
  notify: (payload: DesktopNotifyPayload) => boolean
}

function readNotifyPref(): string | null {
  try { return localStorage.getItem(STORAGE_KEY) } catch { return null }
}

function writeNotifyPref(value: 'on' | 'off'): void {
  try { localStorage.setItem(STORAGE_KEY, value) } catch { /* ignore */ }
}

function isNotificationSupported(): boolean {
  return typeof window !== 'undefined' && typeof window.Notification === 'function'
}

async function requestPermissionCompat(): Promise<NotificationPermission> {
  return new Promise<NotificationPermission>((resolve, reject) => {
    try {
      const maybePromise = window.Notification.requestPermission(res => resolve(res))
      if (maybePromise && typeof maybePromise.then === 'function') {
        maybePromise.then(resolve, reject)
      }
    } catch (err) {
      reject(err)
    }
  })
}

export function useDesktopNotifications(): DesktopNotificationsController {
  const supported = isNotificationSupported()
  const [permission, setPermission] = useState<NotificationPermission | 'unsupported'>(() =>
    supported ? window.Notification.permission : 'unsupported',
  )
  const [enabled, setEnabled] = useState<boolean>(() =>
    supported && window.Notification.permission === 'granted' && readNotifyPref() === 'on',
  )
  const [statusNote, setStatusNote] = useState('')

  const enabledRef = useRef(enabled)
  enabledRef.current = enabled
  const requestingRef = useRef(false)

  useEffect(() => {
    if (!supported) return
    const syncPermission = (): void => {
      const current = window.Notification.permission
      setPermission(current)
      if (current === 'granted') {
        setStatusNote('')
      } else if (enabledRef.current) {
        setEnabled(false)
        writeNotifyPref('off')
      }
    }
    document.addEventListener('visibilitychange', syncPermission)
    window.addEventListener('focus', syncPermission)
    return () => {
      document.removeEventListener('visibilitychange', syncPermission)
      window.removeEventListener('focus', syncPermission)
    }
  }, [supported])

  const toggle = useCallback(async () => {
    if (!isNotificationSupported()) {
      setPermission('unsupported')
      setEnabled(false)
      setStatusNote('当前浏览器不支持桌面通知')
      return
    }
    if (requestingRef.current) return
    if (enabledRef.current) {
      setEnabled(false)
      writeNotifyPref('off')
      setStatusNote('')
      return
    }
    const current = window.Notification.permission
    if (current === 'denied') {
      setPermission('denied')
      setEnabled(false)
      writeNotifyPref('off')
      setStatusNote('通知权限已被浏览器拒绝，请在站点设置中重新允许')
      return
    }
    let nextPermission: NotificationPermission = current
    if (current === 'default') {
      requestingRef.current = true
      try {
        nextPermission = await requestPermissionCompat()
      } catch {
        setStatusNote('请求通知权限失败')
        return
      } finally {
        requestingRef.current = false
      }
    }
    setPermission(nextPermission)
    if (nextPermission === 'granted') {
      setEnabled(true)
      writeNotifyPref('on')
      setStatusNote('')
    } else {
      setEnabled(false)
      writeNotifyPref('off')
      setStatusNote(nextPermission === 'denied' ? '通知权限已被拒绝' : '未授予通知权限')
    }
  }, [])

  const notify = useCallback((payload: DesktopNotifyPayload): boolean => {
    if (!enabledRef.current || !isNotificationSupported()) return false
    if (window.Notification.permission !== 'granted') return false
    if (typeof document === 'undefined' || !document.hidden) return false
    try {
      const n = new window.Notification(payload.title, {
        body: payload.body,
        tag: payload.tag,
      })
      n.onclick = () => {
        try { window.focus() } catch { /* ignore */ }
        payload.onClick?.()
        n.close()
      }
      return true
    } catch {
      return false
    }
  }, [])

  return { supported, permission, enabled, statusNote, toggle, notify }
}
