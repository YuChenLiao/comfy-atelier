import '@testing-library/jest-dom/vitest'
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { GenerationRunDto, RunStatusDto } from '@atelier/shared'
import { api, ApiError } from '../../api/client.js'
import { GenerationRunCard } from './GenerationRunCard.js'

beforeEach(() => {
  vi.useFakeTimers()
})

afterEach(() => {
  vi.useRealTimers()
  cleanup()
  vi.restoreAllMocks()
})

describe('GenerationRunCard polling state machine', () => {
  it('stops polling on unknown, shows 重新核对, and renders artifacts when recheck returns done', async () => {
    const seq: RunStatusDto[] = [
      { promptId: 'pid-u', state: 'queued' },
      { promptId: 'pid-u', state: 'running', progress: { value: 5, max: 20 } },
      {
        promptId: 'pid-u',
        state: 'unknown',
        error: { code: 'unconfirmed_after_restart', message: '服务重启后尚未确认任务状态，请重新核对' },
      },
    ]
    let idx = 0
    const getStatusSpy = vi.spyOn(api, 'getRunStatus').mockImplementation(async () => {
      return seq[Math.min(idx++, seq.length - 1)]!
    })
    const recheckSpy = vi.spyOn(api, 'recheckRun').mockResolvedValue({
      promptId: 'pid-u',
      state: 'done',
      artifacts: [{ path: '/out/final.png', width: 512, height: 512 }],
    })

    render(
      <GenerationRunCard
        promptId="pid-u"
        onOpenLightbox={vi.fn()}
        onRerun={vi.fn()}
        onStarToggle={vi.fn()}
      />,
    )

    // Poll 1 -> queued, Poll 2 -> running, Poll 3 -> unknown
    await act(async () => {
      await Promise.resolve()
    })
    await act(async () => {
      await vi.advanceTimersByTimeAsync(1500)
    })
    await act(async () => {
      await vi.advanceTimersByTimeAsync(1500)
    })
    // Advance plenty more time — must NOT poll again after unknown
    await act(async () => {
      await vi.advanceTimersByTimeAsync(10_000)
    })

    expect(getStatusSpy).toHaveBeenCalledTimes(3)
    const recheckBtn = screen.getByRole('button', { name: '重新核对' })
    expect(recheckBtn).toBeInTheDocument()

    await act(async () => {
      fireEvent.click(recheckBtn)
      await Promise.resolve()
    })

    expect(recheckSpy).toHaveBeenCalledWith('pid-u')
    expect(screen.getByAltText('/out/final.png')).toBeInTheDocument()
  })

  it('stops immediately on HTTP 404 without retrying', async () => {
    const getStatusSpy = vi.spyOn(api, 'getRunStatus').mockRejectedValue(new ApiError(404, 'Not Found'))

    render(
      <GenerationRunCard
        promptId="pid-404"
        onOpenLightbox={vi.fn()}
        onRerun={vi.fn()}
        onStarToggle={vi.fn()}
      />,
    )

    await act(async () => {
      await Promise.resolve()
    })
    await act(async () => {
      await vi.advanceTimersByTimeAsync(30_000)
    })

    expect(getStatusSpy).toHaveBeenCalledTimes(1)
    expect(screen.getByText('运行记录不存在或已被清理')).toBeInTheDocument()
  })

  it('backs off on consecutive network errors and stops with a manual 重试 button', async () => {
    const getStatusSpy = vi.spyOn(api, 'getRunStatus').mockRejectedValue(new Error('network down'))

    render(
      <GenerationRunCard
        promptId="pid-err"
        onOpenLightbox={vi.fn()}
        onRerun={vi.fn()}
        onStarToggle={vi.fn()}
      />,
    )

    // Initial attempt (error 1 -> 2000ms) + 4 retries (4000, 8000, 15000, then stop on error 5)
    await act(async () => {
      await Promise.resolve()
    })
    await act(async () => {
      await vi.advanceTimersByTimeAsync(2000 + 4000 + 8000 + 15000 + 30_000)
    })

    expect(getStatusSpy).toHaveBeenCalledTimes(5)
    expect(screen.getByRole('button', { name: '重试' })).toBeInTheDocument()
  })

  it('does not auto-poll initial failed/cancelled/unknown runs', async () => {
    const getStatusSpy = vi.spyOn(api, 'getRunStatus').mockResolvedValue({ promptId: 'pid-f', state: 'failed' })
    const failedRun: GenerationRunDto = {
      promptId: 'pid-f',
      conversationId: 'c1',
      messageId: null,
      toolCallId: null,
      workflowId: 'wf',
      workflowHash: null,
      state: 'failed',
      vars: {},
      artifacts: [],
      starred: false,
      error: { message: 'oom' },
      submittedAt: '2026-01-01T00:00:00.000Z',
      finishedAt: '2026-01-01T00:00:05.000Z',
    }

    render(
      <GenerationRunCard
        promptId="pid-f"
        initialRun={failedRun}
        onOpenLightbox={vi.fn()}
        onRerun={vi.fn()}
        onStarToggle={vi.fn()}
      />,
    )

    await act(async () => {
      await vi.advanceTimersByTimeAsync(10_000)
    })

    expect(getStatusSpy).not.toHaveBeenCalled()
    expect(screen.getByText('oom')).toBeInTheDocument()
  })

  it('cancels an active run when clicking 取消 and stops polling', async () => {
    const getStatusSpy = vi.spyOn(api, 'getRunStatus').mockResolvedValue({
      promptId: 'pid-cancel',
      state: 'running',
      progress: { value: 3, max: 20 },
    })
    const cancelSpy = vi.spyOn(api, 'cancelRun').mockResolvedValue({
      promptId: 'pid-cancel',
      state: 'cancelled',
      error: { code: 'execution_interrupted', message: '任务已被用户手动取消' },
    })

    render(
      <GenerationRunCard
        promptId="pid-cancel"
        onOpenLightbox={vi.fn()}
        onRerun={vi.fn()}
        onStarToggle={vi.fn()}
      />,
    )

    await act(async () => {
      await Promise.resolve()
    })
    expect(getStatusSpy).toHaveBeenCalledTimes(1)

    const cancelBtn = screen.getByRole('button', { name: '取消' })
    await act(async () => {
      fireEvent.click(cancelBtn)
      await Promise.resolve()
    })

    expect(cancelSpy).toHaveBeenCalledWith('pid-cancel')
    expect(screen.getByText('已取消')).toBeInTheDocument()

    await act(async () => {
      await vi.advanceTimersByTimeAsync(10_000)
    })
    expect(getStatusSpy).toHaveBeenCalledTimes(1)
  })
})
