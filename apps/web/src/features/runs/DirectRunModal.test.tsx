import '@testing-library/jest-dom/vitest'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { DirectRunResult, WorkflowSurfaceDto } from '@atelier/shared'
import { api } from '../../api/client.js'
import { DirectRunModal } from './DirectRunModal.js'
import { adjustPromptWeight } from './prompt-weight.js'

afterEach(() => {
  cleanup()
  vi.restoreAllMocks()
})

const DEMO_SURFACE: WorkflowSurfaceDto = {
  workflowId: 'demo-t2i',
  title: '演示文生图',
  description: 'test',
  enabled: true,
  workflowHash: 'hash-1',
  inputs: [
    { name: 'positive', type: 'string', group: 'basic', required: true, default: '1girl', label: '正向提示词' },
    { name: 'seed', type: 'number', group: 'basic', required: false, default: 100, label: '随机种子' },
    { name: 'steps', type: 'number', group: 'advanced', required: false, default: 24, label: '步数' },
    { name: 'mask_img', type: 'mask', group: 'advanced', required: false, label: '重绘蒙版' },
  ],
  outputs: [{ kind: 'image', count: 1 }],
  meta: { nodeCount: 6 },
  presets: ['anime-fast', 'detail-hd'],
  hasSkill: false,
  skill: '',
  skillHash: '',
}

describe('adjustPromptWeight', () => {
  it('expands collapsed cursor to token, increments/decrements weight, clamps, and unwraps at 1.0', () => {
    const up = adjustPromptWeight('1girl, silver hair, red eyes', 10, 10, 0.1)
    expect(up.text).toBe('1girl, (silver hair:1.1), red eyes')

    const up2 = adjustPromptWeight(up.text, up.selectionStart, up.selectionEnd, 0.1)
    expect(up2.text).toBe('1girl, (silver hair:1.2), red eyes')

    const down = adjustPromptWeight(up.text, up.selectionStart, up.selectionEnd, -0.1)
    expect(down.text).toBe('1girl, silver hair, red eyes')

    const clamped = adjustPromptWeight('(glow:2.0)', 0, 10, 0.1)
    expect(clamped.text).toBe('(glow:2.0)')

    // Multi-paren selection must not corrupt balanced parens
    const multi = adjustPromptWeight('(a:1.2), (b:1.3)', 0, 16, 0.1)
    expect(multi.text).toBe('((a:1.2), (b:1.3):1.1)')

    // Comma inside weighted parens stays grouped when cursor is inside
    const insideGroup = adjustPromptWeight('(1girl, silver hair:1.2), blue sky', 3, 3, 0.1)
    expect(insideGroup.text).toBe('(1girl, silver hair:1.3), blue sky')

    // Escaped parens are preserved rather than stripped
    const escaped = adjustPromptWeight('\\(tag\\)', 0, 7, 0.1)
    expect(escaped.text).toBe('(\\(tag\\):1.1)')
  })
})

describe('DirectRunModal', () => {
  it('prefills vars, supports Ctrl+ArrowUp weight shortcut, expands advanced slots, and submits direct run', async () => {
    vi.spyOn(api, 'getWorkflowDetail').mockResolvedValue(DEMO_SURFACE)
    const fakeResult: DirectRunResult = {
      runs: [
        {
          promptId: 'p-new-1',
          conversationId: 'conv-1',
          messageId: null,
          toolCallId: 'direct:p-orig',
          workflowId: 'demo-t2i',
          workflowHash: 'hash-1',
          state: 'queued',
          vars: {},
          artifacts: [],
          starred: false,
          error: null,
          submittedAt: '2026-12-22T00:00:00.000Z',
          finishedAt: null,
        },
      ],
      conversationId: 'conv-1',
      createdConversation: false,
    }
    const submitSpy = vi.spyOn(api, 'submitDirectRun').mockResolvedValue(fakeResult)
    const onSubmitted = vi.fn()
    const onClose = vi.fn()

    render(
      <DirectRunModal
        initial={{
          workflowId: 'demo-t2i',
          initialVars: { positive: '1girl, silver hair', seed: 777, steps: 30 },
          sourcePromptId: 'p-orig',
        }}
        conversationId="conv-1"
        onClose={onClose}
        onSubmitted={onSubmitted}
      />,
    )

    const promptInput = await screen.findByLabelText('正向提示词') as HTMLTextAreaElement
    expect(promptInput.value).toBe('1girl, silver hair')

    // Ctrl+ArrowUp adjusts token weight at cursor
    promptInput.setSelectionRange(10, 10)
    fireEvent.keyDown(promptInput, { key: 'ArrowUp', ctrlKey: true })
    expect(promptInput.value).toBe('1girl, (silver hair:1.1)')

    // Expand advanced params and tweak steps (now 2 advanced slots: steps + mask_img)
    fireEvent.click(screen.getByRole('button', { name: /高级参数（2 项）/ }))
    const stepsInput = screen.getByLabelText('步数') as HTMLInputElement
    expect(stepsInput.value).toBe('30')
    fireEvent.change(stepsInput, { target: { value: '28' } })
    // Mask slot renders as media uploader (not raw text input)
    expect(screen.getByText('mask')).toBeInTheDocument()

    // Select count=2 (auto-locks seedMode to random)
    fireEvent.click(screen.getByRole('button', { name: '2 张' }))
    expect(screen.getByRole('button', { name: '锁定当前' })).toBeDisabled()

    fireEvent.click(screen.getByRole('button', { name: /立即直出/ }))

    await waitFor(() => {
      expect(submitSpy).toHaveBeenCalledWith(expect.objectContaining({
        workflowId: 'demo-t2i',
        conversationId: 'conv-1',
        sourcePromptId: 'p-orig',
        seedMode: 'random',
        count: 2,
        vars: expect.objectContaining({
          positive: '1girl, (silver hair:1.1)',
          steps: 28,
        }),
      }))
      expect(onSubmitted).toHaveBeenCalledWith(fakeResult)
      expect(onClose).toHaveBeenCalled()
    })
  })

  it('sends only touched slots when a preset is selected so preset values are not overwritten', async () => {
    vi.spyOn(api, 'getWorkflowDetail').mockResolvedValue(DEMO_SURFACE)
    const submitSpy = vi.spyOn(api, 'submitDirectRun').mockResolvedValue({
      runs: [],
      conversationId: 'conv-1',
      createdConversation: false,
    })

    render(
      <DirectRunModal
        initial={{ workflowId: 'demo-t2i', initialVars: { positive: '1girl', steps: 30 } }}
        conversationId="conv-1"
        onClose={vi.fn()}
        onSubmitted={vi.fn()}
      />,
    )

    const promptInput = await screen.findByLabelText('正向提示词')
    fireEvent.change(screen.getByLabelText('快捷预设'), { target: { value: 'detail-hd' } })
    fireEvent.change(promptInput, { target: { value: '1girl, sunset' } })
    fireEvent.click(screen.getByRole('button', { name: /立即直出/ }))

    await waitFor(() => {
      expect(submitSpy).toHaveBeenCalledWith(expect.objectContaining({
        preset: 'detail-hd',
        vars: { positive: '1girl, sunset' },
      }))
    })
  })
})
