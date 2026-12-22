import { act, renderHook } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { useDesktopNotifications } from './useDesktopNotifications.js'

interface MockNotificationInstance {
  title: string
  options?: NotificationOptions
  onclick: (() => void) | null
  close: ReturnType<typeof vi.fn>
}

describe('useDesktopNotifications', () => {
  const originalNotification = window.Notification
  let instances: MockNotificationInstance[] = []
  let currentPermission: NotificationPermission = 'default'
  let requestPermissionMock: ReturnType<typeof vi.fn<() => Promise<NotificationPermission>>>

  function setDocumentHidden(hidden: boolean): void {
    Object.defineProperty(document, 'hidden', { configurable: true, value: hidden })
  }

  beforeEach(() => {
    localStorage.clear()
    instances = []
    currentPermission = 'default'
    requestPermissionMock = vi.fn<() => Promise<NotificationPermission>>(async () => currentPermission)

    class MockNotification {
      static get permission(): NotificationPermission {
        return currentPermission
      }

      static requestPermission = () => requestPermissionMock()

      title: string
      options?: NotificationOptions
      onclick: (() => void) | null = null
      close = vi.fn()

      constructor(title: string, options?: NotificationOptions) {
        this.title = title
        this.options = options
        instances.push(this)
      }
    }

    Object.defineProperty(window, 'Notification', {
      configurable: true,
      writable: true,
      value: MockNotification,
    })
    setDocumentHidden(false)
  })

  afterEach(() => {
    Object.defineProperty(window, 'Notification', {
      configurable: true,
      writable: true,
      value: originalNotification,
    })
    vi.restoreAllMocks()
  })

  it('defaults to off and never requests permission on mount', () => {
    const { result } = renderHook(() => useDesktopNotifications())
    expect(result.current.supported).toBe(true)
    expect(result.current.enabled).toBe(false)
    expect(requestPermissionMock).not.toHaveBeenCalled()
  })

  it('requests permission on toggle and fires notification only when tab is hidden', async () => {
    requestPermissionMock.mockImplementation(async () => {
      currentPermission = 'granted'
      return 'granted'
    })
    const focusSpy = vi.spyOn(window, 'focus').mockImplementation(() => {})
    const onClick = vi.fn()

    const { result } = renderHook(() => useDesktopNotifications())
    await act(async () => {
      await result.current.toggle()
    })

    expect(result.current.enabled).toBe(true)
    expect(localStorage.getItem('atelier-desktop-notify')).toBe('on')

    // Visible tab: must NOT fire
    setDocumentHidden(false)
    expect(result.current.notify({ title: '测试', body: '前台不弹' })).toBe(false)
    expect(instances).toHaveLength(0)

    // Background tab: fires and handles click
    setDocumentHidden(true)
    expect(result.current.notify({ title: '生图完成', body: '已完成出图', tag: 'run:1', onClick })).toBe(true)
    expect(instances).toHaveLength(1)
    expect(instances[0]?.title).toBe('生图完成')

    instances[0]?.onclick?.()
    expect(focusSpy).toHaveBeenCalledTimes(1)
    expect(onClick).toHaveBeenCalledTimes(1)
    expect(instances[0]?.close).toHaveBeenCalledTimes(1)
  })

  it('stays disabled with statusNote when permission is denied', async () => {
    currentPermission = 'denied'
    const { result } = renderHook(() => useDesktopNotifications())
    await act(async () => {
      await result.current.toggle()
    })
    expect(result.current.enabled).toBe(false)
    expect(result.current.statusNote).toContain('拒绝')
    expect(requestPermissionMock).not.toHaveBeenCalled()
  })

  it('syncs revoked permission on focus and handles requestPermission rejection gracefully', async () => {
    currentPermission = 'granted'
    localStorage.setItem('atelier-desktop-notify', 'on')
    const { result } = renderHook(() => useDesktopNotifications())
    expect(result.current.enabled).toBe(true)

    act(() => {
      currentPermission = 'denied'
      window.dispatchEvent(new Event('focus'))
    })
    expect(result.current.enabled).toBe(false)
    expect(localStorage.getItem('atelier-desktop-notify')).toBe('off')

    currentPermission = 'default'
    requestPermissionMock.mockRejectedValueOnce(new Error('blocked'))
    await act(async () => {
      await result.current.toggle()
    })
    expect(result.current.enabled).toBe(false)
    expect(result.current.statusNote).toContain('失败')
  })
})
