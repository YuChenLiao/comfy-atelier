import '@testing-library/jest-dom/vitest'
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { RightPanelSlot } from './RightPanelSlot.js'
import { Sidebar } from './Sidebar.js'

beforeEach(() => {
  localStorage.clear()
  Object.defineProperty(window, 'innerWidth', { configurable: true, writable: true, value: 1440 })
})

afterEach(() => {
  cleanup()
  localStorage.clear()
})

describe('Resizable sidebars (Sidebar & RightPanelSlot)', () => {
  it('drags RightPanelSlot left handle to resize, clamps bounds, persists, and resets on double-click', () => {
    render(
      <RightPanelSlot
        workbench={null}
        runsCount={0}
        onClose={() => {}}
      />,
    )

    const aside = screen.getByLabelText('右侧画室工作台槽位')
    const handle = screen.getByRole('separator', { name: '调整右侧工作台宽度' })
    expect(aside).toHaveStyle({ width: '352px' })

    // Drag left by 120px -> width increases by 120px to 472px
    fireEvent.pointerDown(handle, { button: 0, clientX: 1000 })
    fireEvent.pointerMove(window, { clientX: 880 })
    fireEvent.pointerUp(window)

    expect(aside).toHaveStyle({ width: '472px' })
    expect(localStorage.getItem('atelier-right-panel-width')).toBe('472')

    // Drag right past minWidth (280px) -> clamped to 280px
    fireEvent.pointerDown(handle, { button: 0, clientX: 880 })
    fireEvent.pointerMove(window, { clientX: 1400 })
    fireEvent.pointerUp(window)
    expect(aside).toHaveStyle({ width: '280px' })

    // Double-click resets to default 352px
    fireEvent.doubleClick(handle)
    expect(aside).toHaveStyle({ width: '352px' })
    expect(localStorage.getItem('atelier-right-panel-width')).toBe('352')
  })

  it('hides resize handle in expanded wide overlay mode', () => {
    render(
      <RightPanelSlot
        workbench={null}
        runsCount={0}
        expanded
        onClose={() => {}}
      />,
    )
    expect(screen.queryByRole('separator', { name: '调整右侧工作台宽度' })).not.toBeInTheDocument()
  })

  it('drags left Sidebar right handle to resize and persists width', () => {
    render(
      <Sidebar
        conversations={[]}
        activeId={null}
        onSelect={() => {}}
        onCreate={() => {}}
        onDelete={() => {}}
        onOpenSettings={() => {}}
      />,
    )

    const handle = screen.getByRole('separator', { name: '调整左侧会话栏宽度' })
    const aside = handle.closest('aside') as HTMLElement
    expect(aside).toHaveStyle({ width: '256px' })

    // Drag right by 60px -> 316px
    fireEvent.pointerDown(handle, { button: 0, clientX: 256 })
    fireEvent.pointerMove(window, { clientX: 316 })
    fireEvent.pointerUp(window)

    expect(aside).toHaveStyle({ width: '316px' })
    expect(localStorage.getItem('atelier-left-sidebar-width')).toBe('316')

    // Double-click resets to 256px
    fireEvent.doubleClick(handle)
    expect(aside).toHaveStyle({ width: '256px' })
  })
})
