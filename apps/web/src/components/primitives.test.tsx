import '@testing-library/jest-dom/vitest'
import { useRef, useState } from 'react'
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  Banner,
  CopyButton,
  InlineConfirm,
  PanelHeader,
  useClickOutsideOrEscape,
  useTransientMessage,
} from './index.js'

afterEach(() => {
  cleanup()
  vi.useRealTimers()
  vi.restoreAllMocks()
})

function TransientDemo({ durationMs = 1500 }: { durationMs?: number }) {
  const { message, show, clear } = useTransientMessage(durationMs)
  return (
    <div>
      <button type="button" onClick={() => show('已保存')}>触发提示</button>
      <button type="button" onClick={clear}>清除</button>
      {message && <Banner tone="info" message={message} />}
    </div>
  )
}

function OutsideDemo() {
  const [open, setOpen] = useState(true)
  const ref = useRef<HTMLDivElement>(null)
  useClickOutsideOrEscape(ref, open, () => setOpen(false))
  return (
    <div>
      <div data-testid="outside">外部区域</div>
      {open && (
        <div ref={ref} data-testid="popover">
          <span>弹窗内容</span>
        </div>
      )}
    </div>
  )
}

describe('Shared UI primitives (PanelHeader, Banner, InlineConfirm, CopyButton, hooks)', () => {
  it('renders PanelHeader with title, subtitle, badge, and actions', () => {
    render(
      <PanelHeader
        title="运行配置"
        subtitle="本机 / 云端热切换"
        badge={<span>3</span>}
        actions={<button type="button">刷新</button>}
      />,
    )
    expect(screen.getByText('运行配置')).toBeInTheDocument()
    expect(screen.getByText('本机 / 云端热切换')).toBeInTheDocument()
    expect(screen.getByText('3')).toBeInTheDocument()
    expect(screen.getByRole('button', { name: '刷新' })).toBeInTheDocument()
  })

  it('renders Banner with alert/status roles and dismiss callback', () => {
    const onDismiss = vi.fn()
    const { rerender } = render(<Banner tone="error" message="连接失败" onDismiss={onDismiss} />)
    expect(screen.getByRole('alert')).toHaveTextContent('连接失败')
    fireEvent.click(screen.getByRole('button', { name: '关闭提示' }))
    expect(onDismiss).toHaveBeenCalledTimes(1)

    rerender(<Banner tone="success" variant="strip" message="保存成功" />)
    expect(screen.getByRole('status')).toHaveTextContent('保存成功')
  })

  it('auto-dismisses useTransientMessage and cleans up timer on unmount', () => {
    vi.useFakeTimers()
    const { unmount } = render(<TransientDemo durationMs={1000} />)

    fireEvent.click(screen.getByRole('button', { name: '触发提示' }))
    expect(screen.getByRole('status')).toHaveTextContent('已保存')

    act(() => {
      vi.advanceTimersByTime(1000)
    })
    expect(screen.queryByRole('status')).not.toBeInTheDocument()

    fireEvent.click(screen.getByRole('button', { name: '触发提示' }))
    unmount()
    act(() => {
      vi.advanceTimersByTime(1500)
    })
  })

  it('transitions InlineConfirm through idle → confirm/cancel → callback', () => {
    const onConfirm = vi.fn()
    render(<InlineConfirm idleLabel="删除" confirmLabel="确认删除" onConfirm={onConfirm} />)

    fireEvent.click(screen.getByRole('button', { name: '删除' }))
    expect(screen.getByRole('button', { name: '确认删除' })).toBeInTheDocument()

    fireEvent.click(screen.getByRole('button', { name: '取消' }))
    expect(screen.queryByRole('button', { name: '确认删除' })).not.toBeInTheDocument()
    expect(onConfirm).not.toHaveBeenCalled()

    fireEvent.click(screen.getByRole('button', { name: '删除' }))
    fireEvent.click(screen.getByRole('button', { name: '确认删除' }))
    expect(onConfirm).toHaveBeenCalledTimes(1)
  })

  it('writes to clipboard in CopyButton and resets copied label after timeout', async () => {
    vi.useFakeTimers()
    const writeText = vi.fn().mockResolvedValue(undefined)
    Object.defineProperty(navigator, 'clipboard', {
      value: { writeText },
      configurable: true,
    })

    render(<CopyButton text="1girl, solo" label="复制提示词" />)
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: '复制提示词' }))
      await Promise.resolve()
    })

    expect(writeText).toHaveBeenCalledWith('1girl, solo')
    expect(screen.getByRole('button', { name: '已复制' })).toBeInTheDocument()

    act(() => {
      vi.advanceTimersByTime(1700)
    })
    expect(screen.getByRole('button', { name: '复制提示词' })).toBeInTheDocument()
  })

  it('closes on outside mousedown or Escape via useClickOutsideOrEscape', () => {
    render(<OutsideDemo />)
    expect(screen.getByTestId('popover')).toBeInTheDocument()

    fireEvent.mouseDown(screen.getByText('弹窗内容'))
    expect(screen.getByTestId('popover')).toBeInTheDocument()

    fireEvent.mouseDown(screen.getByTestId('outside'))
    expect(screen.queryByTestId('popover')).not.toBeInTheDocument()

    cleanup()
    render(<OutsideDemo />)
    expect(screen.getByTestId('popover')).toBeInTheDocument()
    fireEvent.keyDown(document, { key: 'Escape' })
    expect(screen.queryByTestId('popover')).not.toBeInTheDocument()
  })
})
