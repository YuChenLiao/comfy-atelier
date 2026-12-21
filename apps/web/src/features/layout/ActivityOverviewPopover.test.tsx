import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { BackgroundJobsListResponse } from '@atelier/shared'
import { api } from '../../api/client.js'
import { TopStatusBar } from './TopStatusBar.js'

afterEach(() => {
  cleanup()
  vi.restoreAllMocks()
})

const SAMPLE_JOBS: BackgroundJobsListResponse = {
  counts: { queued: 1, running: 0, done: 2, failed: 1, cancelled: 0 },
  jobs: [
    {
      id: 'job-failed-1',
      kind: 'rag_sync',
      dedupeKey: 'rag_sync:personal',
      status: 'failed',
      payload: {},
      priority: 0,
      attempts: 3,
      maxAttempts: 3,
      runAfter: '2026-12-22T00:00:00.000Z',
      lockedBy: null,
      lockedAt: null,
      leaseExpiresAt: null,
      lastError: 'ONNX runtime timeout',
      result: null,
      createdAt: '2026-12-22T00:00:00.000Z',
      updatedAt: '2026-12-22T00:00:00.000Z',
      finishedAt: '2026-12-22T00:01:00.000Z',
    },
    {
      id: 'job-queued-1',
      kind: 'run_reconcile',
      dedupeKey: 'run_reconcile:p-1',
      status: 'queued',
      payload: { promptId: 'p-1' },
      priority: 0,
      attempts: 0,
      maxAttempts: 3,
      runAfter: '2026-12-22T00:00:00.000Z',
      lockedBy: null,
      lockedAt: null,
      leaseExpiresAt: null,
      lastError: null,
      result: null,
      createdAt: '2026-12-22T00:00:00.000Z',
      updatedAt: '2026-12-22T00:00:00.000Z',
      finishedAt: null,
    },
  ],
}

describe('TopStatusBar & ActivityOverviewPopover', () => {
  it('renders overview badge, opens popover with session metrics + sampling shortcut + background jobs, and handles retry/cancel', async () => {
    const listSpy = vi.spyOn(api, 'listJobs').mockResolvedValue(SAMPLE_JOBS)
    const retrySpy = vi.spyOn(api, 'retryJob').mockResolvedValue({ ...SAMPLE_JOBS.jobs[0]!, status: 'queued', attempts: 0 })
    const cancelSpy = vi.spyOn(api, 'cancelJob').mockResolvedValue({ ...SAMPLE_JOBS.jobs[1]!, status: 'cancelled' })
    const onOpenLlmSettings = vi.fn()

    render(
      <TopStatusBar
        workbench={null}
        theme="light"
        rightPanelOpen={false}
        onToggleTheme={() => {}}
        onToggleRightPanel={() => {}}
        overview={{
          activeRuns: 1,
          activePipelines: 1,
          pendingProposals: 2,
          samplingPreset: 'auto',
        }}
        onOpenLlmSettings={onOpenLlmSettings}
      />,
    )

    // Initial lightweight badge fetch
    await waitFor(() => expect(listSpy).toHaveBeenCalled())
    const btn = screen.getByRole('button', { name: /概览/ })
    expect(btn.textContent).toContain('5') // 1 run + 1 pipe + 2 proposals + 1 queued job

    // Open popover
    fireEvent.click(btn)
    await waitFor(() => expect(screen.getByRole('dialog', { name: '运行概览与后台任务' })).toBeTruthy())
    expect(screen.getByText('分阶段自动编排')).toBeTruthy()
    expect(screen.getByText('知识库同步')).toBeTruthy()
    expect(screen.getByText('ONNX runtime timeout')).toBeTruthy()
    expect(screen.getByText('重启任务核对')).toBeTruthy()

    // Click retry on failed job
    fireEvent.click(screen.getByRole('button', { name: '重试' }))
    await waitFor(() => expect(retrySpy).toHaveBeenCalledWith('job-failed-1'))

    // Click cancel on queued job
    fireEvent.click(screen.getByRole('button', { name: '取消' }))
    await waitFor(() => expect(cancelSpy).toHaveBeenCalledWith('job-queued-1'))

    // Click sampling settings shortcut
    fireEvent.click(screen.getByRole('button', { name: '调整' }))
    expect(onOpenLlmSettings).toHaveBeenCalledTimes(1)
  })
})
