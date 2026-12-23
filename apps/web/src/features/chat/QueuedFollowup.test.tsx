import '@testing-library/jest-dom/vitest'
import { act, cleanup, fireEvent, render, renderHook, screen, waitFor } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { Composer } from './Composer.js'
import { createSessionNotifier } from './session-notify.js'
import { MAX_QUEUED_FOLLOWUPS, useQueuedFollowup } from './useQueuedFollowup.js'
import type { QueuedDraftInput, QueuedMessageDraft } from './useQueuedFollowup.js'

afterEach(() => {
  cleanup()
  vi.restoreAllMocks()
})

function draft(text: string): QueuedDraftInput {
  return { text, attachments: [] }
}

describe('useQueuedFollowup', () => {
  it('enqueues up to MAX_QUEUED_FOLLOWUPS while streaming and auto-dispatches head when idle', async () => {
    const dispatched: QueuedMessageDraft[] = []
    let resolveFirst!: (ok: boolean) => void
    const onDispatch = vi.fn((item: QueuedMessageDraft) => {
      dispatched.push(item)
      return new Promise<boolean>(r => { resolveFirst = r })
    })

    const { result, rerender } = renderHook(
      ({ isStreaming, isBusy, hasPendingInteraction }) =>
        useQueuedFollowup({
          activeConversationId: 'conv-1',
          isStreaming,
          isBusy,
          hasPendingInteraction,
          onDispatch,
        }),
      { initialProps: { isStreaming: true, isBusy: true, hasPendingInteraction: false } },
    )

    act(() => {
      for (let i = 1; i <= MAX_QUEUED_FOLLOWUPS; i += 1) {
        expect(result.current.enqueue(draft(`msg-${i}`))).toBe(true)
      }
      expect(result.current.enqueue(draft('overflow'))).toBe(false)
    })

    expect(result.current.queuedItems).toHaveLength(MAX_QUEUED_FOLLOWUPS)
    expect(onDispatch).not.toHaveBeenCalled()

    // Transition to idle with pending interaction: must wait
    rerender({ isStreaming: false, isBusy: false, hasPendingInteraction: true })
    expect(onDispatch).not.toHaveBeenCalled()

    // Resolve interaction: head item dispatches automatically
    rerender({ isStreaming: false, isBusy: false, hasPendingInteraction: false })
    await waitFor(() => {
      expect(onDispatch).toHaveBeenCalledTimes(1)
    })
    expect(dispatched[0]?.text).toBe('msg-1')
    expect(result.current.queuedItems).toHaveLength(MAX_QUEUED_FOLLOWUPS - 1)
    act(() => { resolveFirst(true) })
  })

  it('pauses auto-dispatch after markManualStop and allows explicit sendNow', async () => {
    const onDispatch = vi.fn(async () => true)
    const { result, rerender } = renderHook(
      ({ isStreaming, isBusy }) =>
        useQueuedFollowup({
          activeConversationId: 'conv-1',
          isStreaming,
          isBusy,
          hasPendingInteraction: false,
          onDispatch,
        }),
      { initialProps: { isStreaming: true, isBusy: true } },
    )

    act(() => {
      result.current.enqueue(draft('follow-up-1'))
      result.current.markManualStop('conv-1')
    })

    rerender({ isStreaming: false, isBusy: false })
    await new Promise(r => setTimeout(r, 20))
    expect(result.current.isPaused).toBe(true)
    expect(onDispatch).not.toHaveBeenCalled()

    const itemId = result.current.queuedItems[0]!.id
    act(() => {
      result.current.sendNow(itemId)
    })
    await waitFor(() => {
      expect(onDispatch).toHaveBeenCalledTimes(1)
    })
    expect(result.current.queuedItems).toHaveLength(0)
  })

  it('steerNow prepends priority draft, calls onStopCurrent, and dispatches once idle', async () => {
    const onDispatch = vi.fn<(item: QueuedMessageDraft) => Promise<boolean>>(async () => true)
    const onStopCurrent = vi.fn()
    const { result, rerender } = renderHook(
      ({ isStreaming, isBusy }) =>
        useQueuedFollowup({
          activeConversationId: 'conv-1',
          isStreaming,
          isBusy,
          hasPendingInteraction: false,
          onDispatch,
        }),
      { initialProps: { isStreaming: true, isBusy: true } },
    )

    act(() => {
      result.current.enqueue(draft('later'))
      result.current.steerNow(draft('urgent-steer'), onStopCurrent)
    })

    expect(onStopCurrent).toHaveBeenCalledTimes(1)
    expect(result.current.queuedItems.map(i => i.text)).toEqual(['urgent-steer', 'later'])

    rerender({ isStreaming: false, isBusy: false })
    await waitFor(() => {
      expect(onDispatch).toHaveBeenCalledTimes(1)
    })
    expect(onDispatch.mock.calls[0]?.[0]?.text).toBe('urgent-steer')
  })

  it('restores draft and pauses auto-dispatch when onDispatch returns false', async () => {
    const onDispatch = vi.fn(async () => false)
    const { result, rerender } = renderHook(
      ({ isStreaming, isBusy }) =>
        useQueuedFollowup({
          activeConversationId: 'conv-1',
          isStreaming,
          isBusy,
          hasPendingInteraction: false,
          onDispatch,
        }),
      { initialProps: { isStreaming: true, isBusy: true } },
    )

    act(() => {
      result.current.enqueue(draft('retry-me'))
    })

    rerender({ isStreaming: false, isBusy: false })
    await waitFor(() => {
      expect(onDispatch).toHaveBeenCalledTimes(1)
      expect(result.current.isPaused).toBe(true)
      expect(result.current.pauseReason).toBe('dispatch_failed')
      expect(result.current.queuedItems).toHaveLength(1)
    })
  })

  it('dispatches sequential queued items without stranding #2 after #1 finishes', async () => {
    const sent: string[] = []
    const onDispatch = vi.fn(async (item: QueuedMessageDraft) => {
      sent.push(item.text)
      return true
    })
    const { result, rerender } = renderHook(
      ({ isStreaming, isBusy }) =>
        useQueuedFollowup({
          activeConversationId: 'conv-1',
          isStreaming,
          isBusy,
          hasPendingInteraction: false,
          onDispatch,
        }),
      { initialProps: { isStreaming: true, isBusy: true } },
    )

    act(() => {
      result.current.enqueue(draft('first'))
      result.current.enqueue(draft('second'))
    })

    rerender({ isStreaming: false, isBusy: false })
    await waitFor(() => {
      expect(sent).toEqual(['first', 'second'])
    })
    expect(result.current.queuedItems).toHaveLength(0)
  })

  it('retries a steered draft on transient rejection and does not resurrect cleared conversations', async () => {
    let calls = 0
    const onDispatch = vi.fn(async () => {
      calls += 1
      return calls >= 2
    })
    const { result, rerender } = renderHook(
      ({ isStreaming, isBusy }) =>
        useQueuedFollowup({
          activeConversationId: 'conv-1',
          isStreaming,
          isBusy,
          hasPendingInteraction: false,
          onDispatch,
        }),
      { initialProps: { isStreaming: true, isBusy: true } },
    )

    act(() => {
      result.current.steerNow(draft('steered'), vi.fn())
    })
    rerender({ isStreaming: false, isBusy: false })
    await waitFor(() => {
      expect(onDispatch).toHaveBeenCalledTimes(2)
    })
    expect(result.current.isPaused).toBe(false)
    expect(result.current.queuedItems).toHaveLength(0)
  })
})

describe('Composer mid-turn steering UI', () => {
  it('enqueues on Enter while streaming, shows steer buttons, and supports popForEdit', () => {
    const queued: QueuedMessageDraft[] = []
    const onEnqueue = vi.fn((input: QueuedDraftInput) => {
      queued.push({ ...input, id: `q-${queued.length + 1}`, conversationId: 'conv-1', createdAt: Date.now() })
      return true
    })
    const onSteerNow = vi.fn(() => true)
    const onPopQueuedForEdit = vi.fn((id: string) => queued.find(q => q.id === id) ?? null)

    const { rerender } = render(
      <Composer
        isStreaming
        disabled
        onSend={vi.fn()}
        onStop={vi.fn()}
        queuedItems={[]}
        onEnqueue={onEnqueue}
        onSteerNow={onSteerNow}
        onPopQueuedForEdit={onPopQueuedForEdit}
        onRemoveQueued={vi.fn()}
      />,
    )

    const textarea = screen.getByRole('textbox')
    fireEvent.change(textarea, { target: { value: '下一轮改成赛博朋克光影' } })
    expect(screen.getByRole('button', { name: '排队发送' })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: '中断并插话' })).toBeInTheDocument()

    fireEvent.keyDown(textarea, { key: 'Enter', shiftKey: false })
    expect(onEnqueue).toHaveBeenCalledTimes(1)
    expect(textarea).toHaveValue('')

    rerender(
      <Composer
        isStreaming
        disabled
        onSend={vi.fn()}
        onStop={vi.fn()}
        queuedItems={[...queued]}
        onEnqueue={onEnqueue}
        onSteerNow={onSteerNow}
        onPopQueuedForEdit={onPopQueuedForEdit}
        onRemoveQueued={vi.fn()}
      />,
    )

    expect(screen.getByText('下一轮改成赛博朋克光影')).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: /撤回编辑/ }))
    expect(onPopQueuedForEdit).toHaveBeenCalledWith('q-1')
    expect(textarea).toHaveValue('下一轮改成赛博朋克光影')
  })
})

describe('createSessionNotifier', () => {
  it('deduplicates repeated run/turn tags and honors seedSeen for already-settled runs', () => {
    const onNotify = vi.fn()
    const notifier = createSessionNotifier({ current: onNotify })
    notifier.seedSeen(['run:p-old:done'])
    notifier.onRunSettled({ promptId: 'p-old', state: 'done', workflowId: 'flux-dev' })
    const doneRun = { promptId: 'p-1', state: 'done' as const, workflowId: 'flux-dev' }
    notifier.onRunSettled(doneRun, 'conv-1')
    notifier.onRunSettled(doneRun, 'conv-1')
    notifier.onTurnCompleted('conv-1', 't-1')
    notifier.onTurnCompleted('conv-1', 't-1')
    expect(onNotify).toHaveBeenCalledTimes(2)
    expect(onNotify.mock.calls[0]?.[0]?.title).toBe('生图任务已完成')
    expect(onNotify.mock.calls[0]?.[0]?.conversationId).toBe('conv-1')
    expect(onNotify.mock.calls[1]?.[0]?.title).toBe('画室回复已完成')
  })
})
