import '@testing-library/jest-dom/vitest'
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { createRef } from 'react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { AssetItemDto, GenerationRunDto } from '@atelier/shared'
import { Composer } from '../chat/index.js'
import type { ComposerHandle } from '../chat/index.js'
import { GenerationRunCard } from '../runs/index.js'
import { AssetCard, AssetMasonryGrid } from './index.js'

afterEach(() => {
  cleanup()
  vi.restoreAllMocks()
})

const SAMPLE_ASSET: AssetItemDto = {
  id: '22222222-2222-4222-8222-222222222222',
  filePath: 'D:\\out\\sakura.png',
  fileName: 'sakura.png',
  kind: 'image',
  mime: 'image/png',
  bytes: 120_000,
  width: 1024,
  height: 1536,
  promptId: 'p-1',
  conversationId: 'c-1',
  workflowId: 'flux_t2i',
  checkpoint: 'flux_dev.safetensors',
  positivePrompt: '1girl, solo, white hair, sakura petals',
  negativePrompt: 'lowres, blurry',
  seed: '20261124',
  vars: { prompt: '1girl, solo, white hair, sakura petals', steps: 24, cfg: 7 },
  favorite: false,
  trashedAt: null,
  createdAt: '2026-12-20T00:00:00.000Z',
}

describe('AssetCard, AssetMasonryGrid, GenerationRunCard params, and Composer asset refs', () => {
  it('renders AssetCard with 5 bottom actions + ellipsis menu and uncropped aspect ratio', () => {
    const onRerun = vi.fn()
    const onFav = vi.fn()
    const onAdd = vi.fn()
    const onTrash = vi.fn()

    render(
      <AssetMasonryGrid
        items={[SAMPLE_ASSET]}
        selecting={false}
        selectedIds={new Set()}
        onToggleSelect={() => {}}
        onOpenLightbox={() => {}}
        onRerun={onRerun}
        onToggleFavorite={onFav}
        onAddToChat={onAdd}
        onTrash={onTrash}
      />,
    )

    const img = screen.getByRole('img', { name: SAMPLE_ASSET.positivePrompt })
    expect(img).toHaveStyle({ aspectRatio: '1024 / 1536' })
    expect(img.className).toContain('object-contain')

    // 5 primary buttons visible at bottom
    expect(screen.getByRole('button', { name: '复制图片' })).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: '换种重跑' }))
    fireEvent.click(screen.getByRole('button', { name: '收藏' }))
    fireEvent.click(screen.getByRole('button', { name: '加入对话' }))
    fireEvent.click(screen.getByRole('button', { name: '移入回收站' }))
    expect(onRerun).toHaveBeenCalledWith(SAMPLE_ASSET)
    expect(onFav).toHaveBeenCalledWith(SAMPLE_ASSET)
    expect(onAdd).toHaveBeenCalledWith(SAMPLE_ASSET)
    expect(onTrash).toHaveBeenCalledWith(SAMPLE_ASSET)

    // Secondary actions stay inside ellipsis menu until clicked
    expect(screen.queryByText('复制提示词')).not.toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: '更多操作' }))
    expect(screen.getByText('复制提示词')).toBeInTheDocument()
    expect(screen.getByText('导出工作流')).toBeInTheDocument()
    expect(screen.getByText('下载原图')).toBeInTheDocument()
    expect(screen.getByText('查看详情')).toBeInTheDocument()
  })

  it('expands prompt and summary params inside GenerationRunCard', () => {
    const run: GenerationRunDto = {
      promptId: 'p-expand-1',
      conversationId: 'c-1',
      messageId: 'm-1',
      toolCallId: 'tc-1',
      workflowId: 'flux_t2i',
      workflowHash: null,
      state: 'done',
      vars: {
        prompt: 'cyberpunk neon alley in heavy rain',
        negative_prompt: 'watermark',
        width: 1024,
        height: 1536,
        steps: 28,
        cfg: 6.5,
        seed: 4242,
      },
      artifacts: [{ path: 'D:\\out\\rain.png', width: 1024, height: 1536 }],
      starred: false,
      error: null,
      submittedAt: '2026-12-20T00:00:00.000Z',
      finishedAt: '2026-12-20T00:00:10.000Z',
    }

    render(
      <GenerationRunCard
        promptId="p-expand-1"
        initialRun={run}
        sseConnected
        onOpenLightbox={() => {}}
        onRerun={() => {}}
        onStarToggle={() => {}}
      />,
    )

    expect(screen.queryByText('cyberpunk neon alley in heavy rain')).not.toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: /参数/ }))
    expect(screen.getByText('cyberpunk neon alley in heavy rain')).toBeInTheDocument()
    expect(screen.getAllByText('1024×1536').length).toBeGreaterThanOrEqual(1)
    expect(screen.getByText('4242')).toBeInTheDocument()
  })

  it('attaches asset reference chip in Composer and sends assetIds without stuffing prompt text', () => {
    const onSend = vi.fn().mockReturnValue(true)
    const composerRef = createRef<ComposerHandle>()

    render(
      <Composer
        ref={composerRef}
        isStreaming={false}
        onSend={onSend}
        onStop={() => {}}
      />,
    )

    act(() => {
      composerRef.current?.addAssetRef(SAMPLE_ASSET)
    })

    expect(screen.getByText('引用')).toBeInTheDocument()
    expect(screen.getByText('flux_t2i')).toBeInTheDocument()

    // Can submit with only an asset reference + short instruction
    fireEvent.change(screen.getByRole('textbox'), { target: { value: '把头发改成金色' } })
    fireEvent.keyDown(screen.getByRole('textbox'), { key: 'Enter' })

    expect(onSend).toHaveBeenCalledWith('把头发改成金色', [], [SAMPLE_ASSET.id])
  })

  it('disables copy-image button on non-image assets', () => {
    const videoAsset: AssetItemDto = { ...SAMPLE_ASSET, id: '33333333-3333-4333-8333-333333333333', kind: 'video', mime: 'video/mp4', fileName: 'clip.mp4' }
    render(
      <AssetCard
        asset={videoAsset}
        selecting={false}
        selected={false}
        onToggleSelect={() => {}}
        onOpenLightbox={() => {}}
        onRerun={() => {}}
        onToggleFavorite={() => {}}
        onAddToChat={() => {}}
        onTrash={() => {}}
      />,
    )
    expect(screen.getByRole('button', { name: '复制图片' })).toBeDisabled()
  })
})
