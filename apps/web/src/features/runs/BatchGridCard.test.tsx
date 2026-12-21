import '@testing-library/jest-dom/vitest'
import { createRef } from 'react'
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { AssetItemDto, GenerationRunDto, RunStatusDto, ToolResultPart } from '@atelier/shared'
import { api } from '../../api/client.js'
import { Composer } from '../chat/index.js'
import type { ComposerHandle } from '../chat/index.js'
import { ArtifactLightbox } from './ArtifactLightbox.js'
import { BatchGridCard } from './BatchGridCard.js'
import { parseBatchToolResult } from './batch-grid.js'
import { canApplyClientRunState } from './useBatchRunStatuses.js'

afterEach(() => {
  cleanup()
  vi.useRealTimers()
  vi.restoreAllMocks()
})

function makeRun(
  promptId: string,
  overrides?: Partial<GenerationRunDto>,
): GenerationRunDto {
  return {
    promptId,
    conversationId: 'conv-1',
    messageId: 'm-1',
    toolCallId: 'tc-batch',
    workflowId: 't2i',
    workflowHash: null,
    state: 'done',
    vars: { prompt: 'sakura', cfg: 5, sampler_name: 'euler', seed: 100 },
    artifacts: [{ path: `/out/${promptId}.png`, width: 1024, height: 1024 }],
    starred: false,
    error: null,
    submittedAt: '2026-01-01T00:00:00.000Z',
    finishedAt: '2026-01-01T00:00:05.000Z',
    ...overrides,
  }
}

function make2DBatch() {
  const part: ToolResultPart = {
    type: 'tool_result',
    callId: 'tc-batch',
    name: 'comfyui_run_batch',
    promptIds: ['p0', 'p1', 'p2', 'p3'],
    result: {
      ok: true,
      submitted: 4,
      failed: 0,
      results: [
        { index: 0, ok: true, promptId: 'p0', workflowId: 't2i', effectiveVars: { prompt: 'sakura', cfg: 5, sampler_name: 'euler', seed: 101 } },
        { index: 1, ok: true, promptId: 'p1', workflowId: 't2i', effectiveVars: { prompt: 'sakura', cfg: 5, sampler_name: 'dpmpp_2m', seed: 102 } },
        { index: 2, ok: true, promptId: 'p2', workflowId: 't2i', effectiveVars: { prompt: 'sakura', cfg: 7, sampler_name: 'euler', seed: 103 } },
        { index: 3, ok: true, promptId: 'p3', workflowId: 't2i', effectiveVars: { prompt: 'sakura', cfg: 7, sampler_name: 'dpmpp_2m', seed: 104 } },
      ],
    },
  }
  const args = {
    workflow: { id: 't2i' },
    vars: { prompt: 'sakura' },
    grid: { cfg: [5, 7], sampler_name: ['euler', 'dpmpp_2m'] },
  }
  return parseBatchToolResult(part, args)!
}

describe('BatchGridCard, CompareModal, Lightbox nav & Composer.addAssetRefs', () => {
  it('renders 2D X/Y matrix, supports transpose, shared params, multi-select compare modal, and batch add to chat', async () => {
    const batch = make2DBatch()
    const runs = new Map<string, GenerationRunDto>([
      ['p0', makeRun('p0', { vars: { prompt: 'sakura', cfg: 5, sampler_name: 'euler', seed: 101 } })],
      ['p1', makeRun('p1', { vars: { prompt: 'sakura', cfg: 5, sampler_name: 'dpmpp_2m', seed: 102 } })],
      ['p2', makeRun('p2', { vars: { prompt: 'sakura', cfg: 7, sampler_name: 'euler', seed: 103 } })],
      ['p3', makeRun('p3', { vars: { prompt: 'sakura', cfg: 7, sampler_name: 'dpmpp_2m', seed: 104 } })],
    ])
    const onAddBatch = vi.fn().mockResolvedValue({ added: 2, skippedLimit: 0, missingCount: 0 })

    render(
      <BatchGridCard
        batch={batch}
        runsByPromptId={runs}
        sseConnected
        onOpenLightbox={() => {}}
        onRerun={() => {}}
        onStarToggle={() => {}}
        onAddBatchToChat={onAddBatch}
      />,
    )

    expect(screen.getByText('X/Y 矩阵 · cfg × sampler_name')).toBeInTheDocument()
    expect(screen.getByText('sampler_name=euler')).toBeInTheDocument()

    // Transpose swaps row/col header label
    fireEvent.click(screen.getByRole('button', { name: '转置' }))
    expect(screen.getByText('X/Y 矩阵 · sampler_name × cfg')).toBeInTheDocument()

    // Shared params drawer
    fireEvent.click(screen.getByRole('button', { name: '共用参数' }))
    expect(screen.getByText('sakura')).toBeInTheDocument()

    // Select 2 items -> Pick Bar + Compare button appears
    fireEvent.click(screen.getByRole('checkbox', { name: '选择第 1 项' }))
    fireEvent.click(screen.getByRole('checkbox', { name: '选择第 4 项' }))
    expect(screen.getByText('已选 2 张')).toBeInTheDocument()

    // Open side-by-side compare modal and inspect diff table
    fireEvent.click(screen.getByRole('button', { name: '双图对比' }))
    const dialog = screen.getByRole('dialog', { name: '双图并排对比' })
    expect(dialog).toBeInTheDocument()
    expect(within(dialog).getByText('CFG')).toBeInTheDocument()
    expect(within(dialog).getByText('101')).toBeInTheDocument()
    expect(within(dialog).getByText('104')).toBeInTheDocument()

    // Pick both from compare modal -> triggers onAddBatchToChat
    fireEvent.click(screen.getByRole('button', { name: '两张都加入对话 (@引用)' }))
    await waitFor(() => {
      expect(onAddBatch).toHaveBeenCalledTimes(1)
    })
    expect(onAddBatch.mock.calls[0]?.[0]?.map((x: { promptId: string }) => x.promptId)).toEqual(['p0', 'p3'])
  })

  it('cancels queued runs BEFORE running runs in cancelAllActive and respects monotonic state + star authority', async () => {
    const cancelOrder: string[] = []
    vi.spyOn(api, 'cancelRun').mockImplementation(async pid => {
      cancelOrder.push(pid)
      return { promptId: pid, state: 'cancelled' }
    })

    const batch = make2DBatch()
    const runs = new Map<string, GenerationRunDto>([
      ['p0', makeRun('p0', { state: 'done', starred: true })],
      ['p1', makeRun('p1', { state: 'running', artifacts: [] })],
      ['p2', makeRun('p2', { state: 'queued', artifacts: [] })],
      ['p3', makeRun('p3', { state: 'queued', artifacts: [] })],
    ])
    // Stale liveStatus tries to regress p0 back to running and overwrite starred=false
    const staleLive = new Map<string, RunStatusDto>([
      ['p0', { promptId: 'p0', state: 'running', starred: false }],
    ])

    render(
      <BatchGridCard
        batch={batch}
        runsByPromptId={runs}
        liveStatusByPromptId={staleLive}
        sseConnected
        onOpenLightbox={() => {}}
        onRerun={() => {}}
        onStarToggle={() => {}}
      />,
    )

    // p0 stays done (1/4 done, 3 active) and does not regress
    expect(screen.getByText(/已完成 1\/4/)).toBeInTheDocument()
    expect(canApplyClientRunState('done', 'running')).toBe(false)
    expect(canApplyClientRunState('running', 'queued')).toBe(false)

    // Cancel all active -> queued (p3, p2) MUST be cancelled before running (p1)
    fireEvent.click(screen.getByRole('button', { name: '全部取消' }))
    await waitFor(() => {
      expect(cancelOrder.length).toBe(3)
    })
    expect(cancelOrder.slice(0, 2).sort()).toEqual(['p2', 'p3'])
    expect(cancelOrder[2]).toBe('p1')
  })

  it('delays fallback polling on mount by grace period and cancels it if SSE connects in time', () => {
    vi.useFakeTimers()
    const getRunStatusSpy = vi.spyOn(api, 'getRunStatus').mockResolvedValue({
      promptId: 'p0',
      state: 'running',
    })
    const batch = make2DBatch()
    const runs = new Map<string, GenerationRunDto>([
      ['p0', makeRun('p0', { state: 'queued', artifacts: [] })],
      ['p1', makeRun('p1', { state: 'done' })],
      ['p2', makeRun('p2', { state: 'done' })],
      ['p3', makeRun('p3', { state: 'done' })],
    ])

    const { rerender } = render(
      <BatchGridCard
        batch={batch}
        runsByPromptId={runs}
        sseConnected={false}
        onOpenLightbox={() => {}}
        onRerun={() => {}}
        onStarToggle={() => {}}
      />,
    )

    // Before 400ms grace period expires, ZERO polls fired
    act(() => {
      vi.advanceTimersByTime(200)
    })
    expect(getRunStatusSpy).not.toHaveBeenCalled()

    // SSE connects before 400ms -> still ZERO polls fired
    rerender(
      <BatchGridCard
        batch={batch}
        runsByPromptId={runs}
        sseConnected
        onOpenLightbox={() => {}}
        onRerun={() => {}}
        onStarToggle={() => {}}
      />,
    )
    act(() => {
      vi.advanceTimersByTime(1000)
    })
    expect(getRunStatusSpy).not.toHaveBeenCalled()
  })

  it('supports ArtifactLightbox batchNav keyboard navigation and run-mode add-to-chat', () => {
    const onNavigate = vi.fn()
    const onAddRun = vi.fn()
    const onClose = vi.fn()
    const art = { path: '/out/p0.png', width: 1024, height: 1024 }
    const run: RunStatusDto = { promptId: 'p0', state: 'done', workflowId: 't2i', starred: false, artifacts: [art] }

    render(
      <ArtifactLightbox
        artifact={art}
        run={run}
        batchNav={{ index: 0, total: 3, onNavigate }}
        onClose={onClose}
        onAddRunArtifactToChat={onAddRun}
      />,
    )

    expect(screen.getByText('1 / 3')).toBeInTheDocument()
    fireEvent.keyDown(window, { key: 'ArrowRight' })
    expect(onNavigate).toHaveBeenCalledWith(1)
    fireEvent.keyDown(window, { key: 'ArrowLeft' })
    expect(onNavigate).toHaveBeenCalledWith(2)

    fireEvent.click(screen.getByRole('button', { name: '加入对话（引用参数）' }))
    expect(onAddRun).toHaveBeenCalledWith('p0', art)
    expect(onClose).toHaveBeenCalledTimes(1)
  })

  it('enforces Composer.addAssetRefs 8-item cap atomically with accurate counts', () => {
    const ref = createRef<ComposerHandle>()
    render(<Composer ref={ref} isStreaming={false} onSend={() => true} onStop={() => {}} />)

    const makeAsset = (i: number): AssetItemDto => ({
      id: `asset-${i}`,
      filePath: `/out/a-${i}.png`,
      fileName: `a-${i}.png`,
      kind: 'image',
      mime: 'image/png',
      bytes: 100,
      width: 512,
      height: 512,
      promptId: `p-${i}`,
      conversationId: 'c1',
      workflowId: 't2i',
      checkpoint: '',
      positivePrompt: '',
      negativePrompt: '',
      seed: '',
      vars: {},
      favorite: false,
      trashedAt: null,
      createdAt: '2026-01-01T00:00:00Z',
    })

    let res1: { added: number; skippedDuplicate: number; skippedLimit: number } | undefined
    act(() => {
      res1 = ref.current?.addAssetRefs(Array.from({ length: 6 }, (_, i) => makeAsset(i)))
    })
    expect(res1).toEqual({ added: 6, skippedDuplicate: 0, skippedLimit: 0 })

    let res2: { added: number; skippedDuplicate: number; skippedLimit: number } | undefined
    act(() => {
      res2 = ref.current?.addAssetRefs([makeAsset(5), makeAsset(6), makeAsset(7), makeAsset(8), makeAsset(9)])
    })
    expect(res2).toEqual({ added: 2, skippedDuplicate: 1, skippedLimit: 2 })
    expect(screen.getByText(/单次最多引用 8 个资产/)).toBeInTheDocument()

    // Removing a chip synchronously updates assetRefsRef so subsequent addAssetRefs does not resurrect it
    const removeButtons = screen.getAllByRole('button', { name: /移除/ })
    if (removeButtons[0]) {
      fireEvent.click(removeButtons[0])
      let res3: { added: number; skippedDuplicate: number; skippedLimit: number } | undefined
      act(() => {
        res3 = ref.current?.addAssetRefs([makeAsset(99)])
      })
      expect(res3?.added).toBe(1)
    }
  })

  it('lets fallback poll override frozen liveStatus when SSE is disconnected and rolls back optimistic star on failure', async () => {
    vi.useFakeTimers()
    vi.spyOn(api, 'getRunStatus').mockResolvedValue({
      promptId: 'p0',
      state: 'running',
      progress: { value: 18, max: 20 },
    })

    const batch = make2DBatch()
    const runs = new Map<string, GenerationRunDto>([
      ['p0', makeRun('p0', { state: 'running', artifacts: [], progress: { value: 2, max: 20 } })],
      ['p1', makeRun('p1', { state: 'done', starred: false })],
      ['p2', makeRun('p2', { state: 'done', starred: false })],
      ['p3', makeRun('p3', { state: 'done', starred: false })],
    ])
    // Frozen pre-disconnect liveStatus stuck at 2/20
    const frozenLive = new Map<string, RunStatusDto>([
      ['p0', { promptId: 'p0', state: 'running', progress: { value: 2, max: 20 } }],
    ])
    const failingStar = vi.fn().mockResolvedValue(false)

    render(
      <BatchGridCard
        batch={batch}
        runsByPromptId={runs}
        liveStatusByPromptId={frozenLive}
        sseConnected={false}
        onOpenLightbox={() => {}}
        onRerun={() => {}}
        onStarToggle={failingStar}
      />,
    )

    // Advance past 400ms grace period -> fallback poll updates p0 to 90% (18/20) despite frozen liveStatus at 10%
    await act(async () => {
      vi.advanceTimersByTime(450)
      await Promise.resolve()
    })
    expect(screen.getByText('采样 90%')).toBeInTheDocument()

    // Select p1 and click bulk star when server rejects -> rolls back and shows failure feedback
    fireEvent.click(screen.getByRole('checkbox', { name: '选择第 2 项' }))
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: '批量收藏' }))
      await Promise.resolve()
    })
    expect(failingStar).toHaveBeenCalledWith('p1', true)
    expect(screen.getByText('收藏失败，请稍后重试')).toBeInTheDocument()
  })
})
