import { afterEach, describe, expect, it } from 'vitest'
import { invalidateDomains, resetDomainVersions, useDomainVersion } from './query-cache.js'
import { resetWorkbenchUiState, useWorkbenchUiStore } from './workbench-ui-store.js'
import { act, renderHook } from '@testing-library/react'

afterEach(() => {
  localStorage.clear()
  resetWorkbenchUiState()
  resetDomainVersions()
})

describe('workbench-ui-store & query-cache', () => {
  it('manages shell panel, settings, and lightbox state cleanly', () => {
    const store = useWorkbenchUiStore.getState()
    expect(store.rightPanelTab).toBe('gallery')
    expect(store.settingsOpen).toBe(false)

    store.openRightPanelTab('compute')
    expect(useWorkbenchUiStore.getState().rightPanelOpen).toBe(true)
    expect(useWorkbenchUiStore.getState().rightPanelTab).toBe('compute')
    expect(useWorkbenchUiStore.getState().galleryExpanded).toBe(false)

    store.openSettings('permissions')
    expect(useWorkbenchUiStore.getState().settingsOpen).toBe(true)
    expect(useWorkbenchUiStore.getState().settingsTab).toBe('permissions')

    store.closeSettings()
    expect(useWorkbenchUiStore.getState().settingsOpen).toBe(false)

    store.toggleTheme()
    expect(useWorkbenchUiStore.getState().theme).toBe('dark')
  })

  it('bumps subscribed domain versions on invalidateDomains and resets cleanly', () => {
    const { result: mat } = renderHook(() => useDomainVersion('materials'))
    const { result: rag } = renderHook(() => useDomainVersion('rag'))
    expect(mat.current).toBe(0)
    expect(rag.current).toBe(0)

    act(() => {
      invalidateDomains('materials', 'rag')
    })
    expect(mat.current).toBe(1)
    expect(rag.current).toBe(1)

    act(() => {
      resetDomainVersions()
    })
    expect(mat.current).toBe(0)
    expect(rag.current).toBe(0)
  })
})
