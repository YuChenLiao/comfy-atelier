import '@testing-library/jest-dom/vitest'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { GenerationRunDto, RunArtifact, RunStatusDto } from '@atelier/shared'
import { api } from '../../api/client.js'
import { Composer } from './Composer.js'
import { ArtifactLightbox, GenerationRunCard } from '../runs/index.js'
import { RightPanelSlot } from '../layout/index.js'

afterEach(() => {
  cleanup()
  vi.restoreAllMocks()
})

const ARTIFACT: RunArtifact = { path: '/tmp/out.png', width: 512, height: 512 }

const DONE_RUN: GenerationRunDto = {
  promptId: 'pid-done-1',
  conversationId: 'conv-1',
  messageId: 'msg-1',
  toolCallId: 'call-1',
  workflowId: 'wf-1',
  workflowHash: null,
  state: 'done',
  vars: { seed: 42 },
  artifacts: [ARTIFACT],
  starred: false,
  error: null,
  submittedAt: '2026-01-01T00:00:00.000Z',
  finishedAt: '2026-01-01T00:00:10.000Z',
}

const RUN_STATUS: RunStatusDto = {
  promptId: 'pid-done-1',
  state: 'done',
  artifacts: [ARTIFACT],
  starred: false,
  workflowId: 'wf-1',
  vars: { seed: 42 },
}

describe('Scheduling control disabled states', () => {
  it('disables Composer send button when disabled (e.g. loading conversation)', () => {
    const onSend = vi.fn()
    render(<Composer disabled isStreaming={false} onSend={onSend} onStop={vi.fn()} />)
    const textarea = screen.getByPlaceholderText(/描述你想创作的内容/)
    fireEvent.change(textarea, { target: { value: '画一只猫' } })
    const buttons = screen.getAllByRole('button')
    const sendBtn = buttons[buttons.length - 1]!
    expect(sendBtn).toBeDisabled()
    fireEvent.click(sendBtn)
    expect(onSend).not.toHaveBeenCalled()
  })

  it('renders provider-aware thinking level selector in Composer and emits changes', () => {
    const onThinkingLevelChange = vi.fn()
    const { rerender } = render(
      <Composer
        isStreaming={false}
        onSend={vi.fn()}
        onStop={vi.fn()}
        provider="deepseek"
        thinkingLevel="auto"
        onThinkingLevelChange={onThinkingLevelChange}
      />,
    )
    const select = screen.getByLabelText('思考等级') as HTMLSelectElement
    expect([...select.options].map(o => o.value)).toEqual(['auto', 'off', 'low', 'high', 'max'])
    fireEvent.change(select, { target: { value: 'max' } })
    expect(onThinkingLevelChange).toHaveBeenCalledWith('max')

    rerender(
      <Composer
        isStreaming={false}
        onSend={vi.fn()}
        onStop={vi.fn()}
        provider="gemini"
        thinkingLevel="medium"
        onThinkingLevelChange={onThinkingLevelChange}
      />,
    )
    expect([...select.options].map(o => o.value)).toEqual(['auto', 'off', 'low', 'medium', 'high', 'max'])
    expect(select.value).toBe('medium')

    // DeepSeek normalizes 'medium' display to 'high' and respects disabled
    rerender(
      <Composer
        disabled
        isStreaming={false}
        onSend={vi.fn()}
        onStop={vi.fn()}
        provider="deepseek"
        thinkingLevel="medium"
        onThinkingLevelChange={onThinkingLevelChange}
      />,
    )
    expect(select.value).toBe('high')
    expect(select).toBeDisabled()
  })

  it('disables GenerationRunCard rerun button when disabled (e.g. streaming)', () => {
    const onRerun = vi.fn()
    render(
      <GenerationRunCard
        promptId="pid-done-1"
        initialRun={DONE_RUN}
        disabled
        onOpenLightbox={vi.fn()}
        onRerun={onRerun}
        onStarToggle={vi.fn()}
      />,
    )
    const rerunBtn = screen.getByTitle('同参换种重跑')
    expect(rerunBtn).toBeDisabled()
    fireEvent.click(rerunBtn)
    expect(onRerun).not.toHaveBeenCalled()
  })

  it('disables ArtifactLightbox rerun button when disabled', () => {
    const onRerun = vi.fn()
    render(
      <ArtifactLightbox
        artifact={ARTIFACT}
        run={RUN_STATUS}
        disabled
        onClose={vi.fn()}
        onStarToggle={vi.fn()}
        onRerun={onRerun}
      />,
    )
    const rerunBtn = screen.getByRole('button', { name: /换种重跑/ })
    expect(rerunBtn).toBeDisabled()
    fireEvent.click(rerunBtn)
    expect(onRerun).not.toHaveBeenCalled()
  })

  it('renders model selector inside Composer and supports drag-and-drop media upload', async () => {
    const uploadSpy = vi.spyOn(api, 'uploadMedia').mockResolvedValue({
      id: 'up-1',
      path: '/uploads/drop.png',
      name: 'drop.png',
      mime: 'image/png',
      size: 123,
    })
    const onModelSelect = vi.fn()
    render(
      <Composer
        isStreaming={false}
        onSend={vi.fn()}
        onStop={vi.fn()}
        model="deepseek-chat"
        models={[
          { id: 'deepseek-chat', label: 'deepseek-chat', provider: 'deepseek' },
          { id: 'gemini-2.5-pro', label: 'Gemini 2.5 Pro', provider: 'gemini' },
        ]}
        onModelSelect={onModelSelect}
      />,
    )

    const modelSelect = screen.getByLabelText('模型选择')
    fireEvent.change(modelSelect, { target: { value: 'gemini-2.5-pro' } })
    expect(onModelSelect).toHaveBeenCalledWith('gemini-2.5-pro', 'gemini')

    const file = new File([new Uint8Array([1, 2, 3])], 'drop.png', { type: 'image/png' })
    const dropTarget = screen.getByPlaceholderText(/描述你想创作的内容/).closest('div')!
    fireEvent.drop(dropTarget, {
      dataTransfer: { files: [file], types: ['Files'] },
    })

    await waitFor(() => {
      expect(uploadSpy).toHaveBeenCalledTimes(1)
      expect(screen.getByAltText('drop.png')).toBeInTheDocument()
    })
  })

  it('renders RightPanelSlot with reserved tabs and close button', () => {
    const onClose = vi.fn()
    render(<RightPanelSlot workbench={null} runsCount={2} onClose={onClose} />)
    expect(screen.getByText(/当前会话生图记录：2/)).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: '工作流' }))
    expect(screen.getByText('工作流管理槽位')).toBeInTheDocument()
    fireEvent.click(screen.getByTitle('收起右侧栏'))
    expect(onClose).toHaveBeenCalledTimes(1)
  })
})
