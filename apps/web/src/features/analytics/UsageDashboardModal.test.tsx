import '@testing-library/jest-dom/vitest'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { api } from '../../api/client.js'
import { UsageDashboardModal } from './UsageDashboardModal.js'

afterEach(() => {
  cleanup()
  vi.restoreAllMocks()
})

describe('M7-C UsageDashboardModal', () => {
  it('loads usage analytics, switches range, and renders cache hit rate & reference disclaimer', async () => {
    const spy = vi.spyOn(api, 'getUsageAnalytics').mockImplementation(async (days = 14) => ({
      rangeDays: days,
      totals: {
        turns: 12,
        promptTokens: 50_000,
        cachedTokens: 35_000,
        completionTokens: 4_000,
        totalTokens: 54_000,
        cacheHitRate: 0.7,
        estimatedCostUsd: 0.0321,
      },
      byModel: [
        {
          provider: 'deepseek',
          model: 'deepseek-chat',
          turns: 12,
          promptTokens: 50_000,
          cachedTokens: 35_000,
          completionTokens: 4_000,
          totalTokens: 54_000,
          cacheHitRate: 0.7,
          estimatedCostUsd: 0.0321,
        },
      ],
      daily: [
        {
          date: '2026-12-22',
          turns: 12,
          promptTokens: 50_000,
          cachedTokens: 35_000,
          completionTokens: 4_000,
          totalTokens: 54_000,
          estimatedCostUsd: 0.0321,
        },
      ],
      pricingNote: '费用为基于公开参考单价的估算值（仅供参考）。',
    }))

    render(<UsageDashboardModal onClose={vi.fn()} />)

    expect(await screen.findByText('54.0k')).toBeInTheDocument()
    expect(screen.getAllByText('70%').length).toBeGreaterThanOrEqual(1)
    expect(screen.getByText('deepseek-chat')).toBeInTheDocument()
    expect(screen.getAllByText(/仅供参考/).length).toBeGreaterThanOrEqual(2)

    fireEvent.click(screen.getByRole('button', { name: '近 30 天' }))
    await waitFor(() => {
      expect(spy).toHaveBeenCalledWith(30, expect.any(AbortSignal))
    })
  })
})
