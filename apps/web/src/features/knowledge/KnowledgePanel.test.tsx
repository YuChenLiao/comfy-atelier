import '@testing-library/jest-dom/vitest'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { RagSearchResponse, RagStatusResponse } from '@atelier/shared'
import { api } from '../../api/client.js'
import { KnowledgePanel } from './KnowledgePanel.js'

afterEach(() => {
  cleanup()
  vi.restoreAllMocks()
})

function makeStatus(overrides: Partial<RagStatusResponse> = {}): RagStatusResponse {
  return {
    pgvector: true,
    pgTrgm: true,
    provider: 'local-onnx',
    modelTag: 'local-onnx:Xenova/bge-base-zh-v1.5:q8:d768',
    modelState: 'ready',
    totals: { chunks: 120, vectorized: 90, currentModelVectorized: 90 },
    bySource: [
      { sourceType: 'workflow', total: 10, vectorized: 10, currentModelVectorized: 10 },
      { sourceType: 'material_entry', total: 80, vectorized: 50, currentModelVectorized: 50 },
      { sourceType: 'material_collection', total: 10, vectorized: 10, currentModelVectorized: 10 },
      { sourceType: 'asset_recipe', total: 20, vectorized: 20, currentModelVectorized: 20 },
    ],
    sync: {
      running: false,
      phase: 'idle',
      processed: 0,
      total: 0,
      embedded: 0,
      failed: 0,
    },
    ...overrides,
  }
}

describe('KnowledgePanel', () => {
  it('loads RAG status, triggers sync/cancel, and dispatches hit callbacks', async () => {
    const getStatusSpy = vi.spyOn(api, 'getRagStatus').mockResolvedValue(makeStatus())
    const syncSpy = vi.spyOn(api, 'syncRag').mockResolvedValue({
      running: true,
      phase: 'vectorizing',
      scope: 'personal',
      processed: 5,
      total: 20,
      embedded: 5,
      failed: 0,
    })
    const cancelSpy = vi.spyOn(api, 'cancelRagSync').mockResolvedValue({
      running: false,
      phase: 'idle',
      processed: 5,
      total: 20,
      embedded: 5,
      failed: 0,
    })
    const searchRes: RagSearchResponse = {
      modeUsed: 'hybrid',
      embeddingModel: 'local-onnx:Xenova/bge-base-zh-v1.5:q8:d768',
      tookMs: 12,
      hits: [
        {
          id: 'workflow:cyber-t2i',
          sourceType: 'workflow',
          sourceId: 'cyber-t2i',
          pack: null,
          title: '赛博雨夜工作流',
          snippet: '专精霓虹反光街景',
          score: 0.032,
          matchedBy: 'hybrid',
          metadata: { workflowId: 'cyber-t2i' },
        },
        {
          id: 'material_entry:atlas:m1',
          sourceType: 'material_entry',
          sourceId: 'atlas:m1',
          pack: 'atlas',
          title: '透明水彩',
          snippet: '柔和晕染风格',
          score: 0.028,
          matchedBy: 'vector',
          metadata: { ref: 'atlas:m1' },
        },
        {
          id: 'asset_recipe:asset-9',
          sourceType: 'asset_recipe',
          sourceId: 'asset-9',
          pack: null,
          title: '白发星标配方',
          snippet: '1girl, white hair',
          score: 0.025,
          matchedBy: 'lexical',
          metadata: { assetId: 'asset-9', favorite: true },
        },
      ],
    }
    const searchSpy = vi.spyOn(api, 'searchRag').mockResolvedValue(searchRes)

    const onUseWorkflow = vi.fn()
    const onOpenAssetById = vi.fn()
    const onOpenMaterialByRef = vi.fn()
    const onOpenEmbeddingSettings = vi.fn()

    render(
      <KnowledgePanel
        active
        expanded={false}
        onToggleExpand={vi.fn()}
        onOpenEmbeddingSettings={onOpenEmbeddingSettings}
        onUseWorkflow={onUseWorkflow}
        onOpenAssetById={onOpenAssetById}
        onOpenMaterialByRef={onOpenMaterialByRef}
      />,
    )

    await screen.findByText('本地 ONNX')
    expect(screen.getByText('50 / 80')).toBeInTheDocument()
    expect(getStatusSpy).toHaveBeenCalledTimes(1)

    // Search and invoke hit actions
    fireEvent.change(screen.getByLabelText('知识库检索关键词'), { target: { value: '赛博雨夜' } })
    fireEvent.click(screen.getByRole('button', { name: '检索' }))
    await screen.findByText('赛博雨夜工作流')
    expect(searchSpy).toHaveBeenCalledWith(
      expect.objectContaining({ query: '赛博雨夜', mode: 'hybrid' }),
      expect.anything(),
    )

    fireEvent.click(screen.getByRole('button', { name: /填入对话/ }))
    expect(onUseWorkflow).toHaveBeenCalledWith('cyber-t2i')

    fireEvent.click(screen.getByRole('button', { name: /查看素材/ }))
    expect(onOpenMaterialByRef).toHaveBeenCalledWith('atlas:m1', 'entry')

    fireEvent.click(screen.getByRole('button', { name: /查看成图/ }))
    expect(onOpenAssetById).toHaveBeenCalledWith('asset-9')

    // Trigger sync -> running state -> cancel
    getStatusSpy.mockResolvedValueOnce(makeStatus({
      sync: { running: true, phase: 'vectorizing', scope: 'personal', processed: 5, total: 20, embedded: 5, failed: 0 },
    }))
    fireEvent.click(screen.getByRole('button', { name: '同步个人域' }))
    await screen.findByRole('button', { name: /中止同步/ })
    expect(syncSpy).toHaveBeenCalledWith({ scope: 'personal', vectorize: true })

    fireEvent.click(screen.getByRole('button', { name: /中止同步/ }))
    await waitFor(() => {
      expect(cancelSpy).toHaveBeenCalledTimes(1)
    })

    fireEvent.click(screen.getByRole('button', { name: /Embedding 配置/ }))
    expect(onOpenEmbeddingSettings).toHaveBeenCalledTimes(1)
  })

  it('does not fetch or poll while inactive', async () => {
    const getStatusSpy = vi.spyOn(api, 'getRagStatus').mockResolvedValue(makeStatus({
      sync: { running: true, phase: 'vectorizing', processed: 1, total: 10, embedded: 1, failed: 0 },
    }))

    render(
      <KnowledgePanel
        active={false}
        expanded={false}
        onToggleExpand={vi.fn()}
        onOpenEmbeddingSettings={vi.fn()}
        onUseWorkflow={vi.fn()}
        onOpenAssetById={vi.fn()}
        onOpenMaterialByRef={vi.fn()}
      />,
    )

    await new Promise(resolve => setTimeout(resolve, 30))
    expect(getStatusSpy).not.toHaveBeenCalled()
  })

  it('guards against stale slow search results and auto re-searches when filter pills change', async () => {
    vi.spyOn(api, 'getRagStatus').mockResolvedValue(makeStatus())

    let resolveSlow!: (val: RagSearchResponse) => void
    const slowPromise = new Promise<RagSearchResponse>(r => {
      resolveSlow = r
    })

    const searchSpy = vi.spyOn(api, 'searchRag').mockImplementation(req => {
      if (req.query === '慢查询') return slowPromise
      return Promise.resolve({
        modeUsed: req.mode ?? 'hybrid',
        embeddingModel: 'mock',
        tookMs: 5,
        hits: [
          {
            id: `workflow:${req.sources?.[0] ?? 'all'}`,
            sourceType: 'workflow',
            sourceId: req.sources?.[0] ?? 'all',
            pack: null,
            title: req.sources?.includes('workflow') ? '仅工作流命中' : '快查询命中',
            snippet: 'ok',
            score: 0.03,
            matchedBy: 'hybrid',
            metadata: { workflowId: 'wf-fast' },
          },
        ],
      })
    })

    render(
      <KnowledgePanel
        active
        expanded={false}
        onToggleExpand={vi.fn()}
        onOpenEmbeddingSettings={vi.fn()}
        onUseWorkflow={vi.fn()}
        onOpenAssetById={vi.fn()}
        onOpenMaterialByRef={vi.fn()}
      />,
    )
    await screen.findByText('本地 ONNX')

    // Start slow search A, then immediately submit fast search B
    const input = screen.getByLabelText('知识库检索关键词')
    fireEvent.change(input, { target: { value: '慢查询' } })
    fireEvent.submit(input.closest('form')!)

    fireEvent.change(input, { target: { value: '快查询' } })
    fireEvent.submit(input.closest('form')!)
    await screen.findByText('快查询命中')

    // Now resolve stale slow search A — must NOT overwrite B's results
    resolveSlow({
      modeUsed: 'hybrid',
      embeddingModel: 'mock',
      tookMs: 200,
      hits: [{
        id: 'workflow:stale',
        sourceType: 'workflow',
        sourceId: 'stale',
        pack: null,
        title: '过期慢查询结果',
        snippet: 'stale',
        score: 0.01,
        matchedBy: 'hybrid',
        metadata: {},
      }],
    })
    await new Promise(resolve => setTimeout(resolve, 25))
    expect(screen.getByText('快查询命中')).toBeInTheDocument()
    expect(screen.queryByText('过期慢查询结果')).not.toBeInTheDocument()

    // Clicking a source filter pill auto re-triggers search with sources: ['workflow']
    fireEvent.click(screen.getByRole('button', { name: '工作流' }))
    await screen.findByText('仅工作流命中')
    expect(searchSpy).toHaveBeenLastCalledWith(
      expect.objectContaining({ query: '快查询', sources: ['workflow'] }),
      expect.anything(),
    )
  })
})
