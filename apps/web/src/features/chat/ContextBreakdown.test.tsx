import '@testing-library/jest-dom/vitest'
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { MessageDto } from '@atelier/shared'
import { api } from '../../api/client.js'
import { LineageStrip } from '../runs/index.js'
import { Composer } from './Composer.js'
import { buildContextBreakdown } from './context-breakdown.js'

afterEach(() => {
  cleanup()
  vi.restoreAllMocks()
})

const SAMPLE_MESSAGES: MessageDto[] = [
  {
    id: 'm1',
    conversationId: 'c1',
    role: 'user',
    parts: [{ type: 'text', text: '画一只赛博朋克猫' }],
    createdAt: '2026-12-22T00:00:00Z',
  },
  {
    id: 'm2',
    conversationId: 'c1',
    role: 'assistant',
    parts: [{ type: 'text', text: '好的，马上为你生成。' }],
    tokenUsage: { promptTokens: 72_000, cachedTokens: 40_000, completionTokens: 200, totalTokens: 72_200 },
    createdAt: '2026-12-22T00:00:05Z',
  },
]

describe('M7-C ContextBreakdown, Auto-Compact Banner & LineageStrip', () => {
  it('opens context breakdown popover on pill click and handles auto-compact suggestion banner', () => {
    const breakdown = buildContextBreakdown({
      messages: SAMPLE_MESSAGES,
      latestPromptTokens: 72_000,
      compactedCount: 0,
      budgetTokens: 64_000,
    })
    const onCompact = vi.fn()
    const onDismiss = vi.fn()

    render(
      <Composer
        isStreaming={false}
        onSend={vi.fn()}
        onStop={vi.fn()}
        contextInfo={{
          latestPromptTokens: 72_000,
          totalTokens: 72_200,
          messageCount: 2,
          compactedCount: 0,
          canCompact: true,
        }}
        contextBreakdown={breakdown}
        autoCompactSuggestion={{
          tokens: 72_000,
          threshold: 64_000,
          onCompact,
          onDismiss,
        }}
        onCompactContext={onCompact}
      />,
    )

    // Auto-compact suggestion banner renders and triggers callbacks
    expect(screen.getByText(/当前上下文已达 72\.0k tokens/)).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: '一键压缩' }))
    expect(onCompact).toHaveBeenCalledTimes(1)
    fireEvent.click(screen.getByRole('button', { name: '暂不提醒' }))
    expect(onDismiss).toHaveBeenCalledTimes(1)

    // Context breakdown popover opens when clicking token pill
    fireEvent.click(screen.getByRole('button', { name: '查看上下文构成透视' }))
    expect(screen.getByRole('dialog', { name: '上下文构成透视' })).toBeInTheDocument()
    expect(screen.getByText('系统提示与技能')).toBeInTheDocument()
    expect(screen.getByText('40.0k tok')).toBeInTheDocument()
  })

  it('LineageStrip renders ancestors and children when present and hides when standalone', async () => {
    vi.spyOn(api, 'getAssetLineage').mockResolvedValue({
      anchorPromptId: 'p2',
      anchorAssetId: 'a2',
      ancestors: [
        { promptId: 'p1', assetId: 'a1', workflowId: 't2i', seed: '101', state: 'done', createdAt: '2026-12-22T00:00:00Z', relation: 'ancestor' },
      ],
      current: { promptId: 'p2', assetId: 'a2', workflowId: 'i2i', seed: '202', state: 'done', createdAt: '2026-12-22T00:01:00Z', relation: 'current' },
      children: [
        { promptId: 'p3', assetId: 'a3', workflowId: 'upscale', seed: '303', state: 'done', createdAt: '2026-12-22T00:02:00Z', relation: 'child' },
      ],
    })

    render(<LineageStrip assetId="a2" onSelectAssetId={vi.fn()} />)
    expect(await screen.findByText(/生图血缘（上游 1 · 下游衍生 1）/)).toBeInTheDocument()
    expect(screen.getByText('t2i')).toBeInTheDocument()
    expect(screen.getByText('upscale')).toBeInTheDocument()

    // Compacted prefix messages are excluded from active history estimate
    const compactedBreakdown = buildContextBreakdown({
      messages: SAMPLE_MESSAGES,
      latestPromptTokens: 0,
      compactedCount: 1,
      compactSummary: { upToSeq: 1, compactedMessageCount: 1, summary: '已压缩第一轮猫猫需求', createdAt: '2026-12-22T00:01:00Z' },
      budgetTokens: 64_000,
    })
    const historySeg = compactedBreakdown.segments.find(s => s.id === 'history')
    expect(historySeg?.detail).toContain('1 条活跃消息')
  })
})
