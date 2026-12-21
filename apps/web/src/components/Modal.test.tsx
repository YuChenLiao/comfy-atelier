import '@testing-library/jest-dom/vitest'
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { Modal, ModalHeader, Switch } from './index.js'

afterEach(() => {
  cleanup()
})

describe('Shared UI primitives (Modal & Switch)', () => {
  it('defaults Modal closeOnBackdrop to false and closes on Escape or close button', () => {
    const onClose = vi.fn()
    render(
      <Modal ariaLabel="测试编辑弹窗" onClose={onClose}>
        <ModalHeader title="测试编辑弹窗" onClose={onClose} />
        <div>表单内容</div>
      </Modal>,
    )

    fireEvent.click(screen.getByTestId('modal-backdrop'))
    expect(onClose).not.toHaveBeenCalled()

    fireEvent.keyDown(window, { key: 'Escape' })
    expect(onClose).toHaveBeenCalledTimes(1)

    fireEvent.click(screen.getByRole('button', { name: '关闭弹窗' }))
    expect(onClose).toHaveBeenCalledTimes(2)
  })

  it('closes Modal on backdrop click when closeOnBackdrop is true, but not when clicking inside dialog', () => {
    const onClose = vi.fn()
    render(
      <Modal ariaLabel="只读预览弹窗" onClose={onClose} closeOnBackdrop closeOnEscape={false}>
        <div>预览内容</div>
      </Modal>,
    )

    fireEvent.keyDown(window, { key: 'Escape' })
    expect(onClose).not.toHaveBeenCalled()

    fireEvent.click(screen.getByText('预览内容'))
    expect(onClose).not.toHaveBeenCalled()

    fireEvent.click(screen.getByTestId('modal-backdrop'))
    expect(onClose).toHaveBeenCalledTimes(1)
  })

  it('toggles Switch state and respects disabled', () => {
    const onChange = vi.fn()
    const { rerender } = render(<Switch checked={false} label="测试开关" onChange={onChange} />)

    const sw = screen.getByRole('switch', { name: '测试开关' })
    expect(sw).toHaveAttribute('aria-checked', 'false')
    fireEvent.click(sw)
    expect(onChange).toHaveBeenCalledWith(true)

    rerender(<Switch checked disabled label="测试开关" onChange={onChange} />)
    expect(sw).toHaveAttribute('aria-checked', 'true')
    fireEvent.click(sw)
    expect(onChange).toHaveBeenCalledTimes(1)
  })
})
