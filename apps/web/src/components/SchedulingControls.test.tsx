import '@testing-library/jest-dom/vitest'
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { GenerationRunDto, RunArtifact, RunStatusDto } from '@atelier/shared'
import { Composer } from './Composer.js'
import { GenerationRunCard } from './GenerationRunCard.js'
import { ArtifactLightbox } from './ArtifactLightbox.js'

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
    const textarea = screen.getByPlaceholderText(/描述你想生成的画面/)
    fireEvent.change(textarea, { target: { value: '画一只猫' } })
    const buttons = screen.getAllByRole('button')
    const sendBtn = buttons[buttons.length - 1]!
    expect(sendBtn).toBeDisabled()
    fireEvent.click(sendBtn)
    expect(onSend).not.toHaveBeenCalled()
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
})
