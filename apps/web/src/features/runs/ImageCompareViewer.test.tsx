import '@testing-library/jest-dom/vitest'
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { GenerationRunDto, RunStatusDto } from '@atelier/shared'
import { api } from '../../api/client.js'
import { ArtifactLightbox } from './ArtifactLightbox.js'
import { BatchCompareModal } from './BatchCompareModal.js'
import {
  buildLightboxCompareCandidates,
  clampViewport,
  extractSourceImagePath,
  zoomAroundPoint,
} from './image-viewport.js'
import { ImageCompareViewer } from './ImageCompareViewer.js'
import { LightboxComparePicker } from './LightboxComparePicker.js'

afterEach(() => {
  cleanup()
  vi.restoreAllMocks()
})

describe('image-viewport pure helpers', () => {
  it('clamps viewport cleanly and keeps zoom anchor point invariant', () => {
    expect(clampViewport({ scale: 1, tx: 120, ty: -80 }, 800, 600)).toEqual({ scale: 1, tx: 0, ty: 0 })
    const clamped = clampViewport({ scale: 2, tx: 999, ty: -999 }, 800, 600)
    expect(clamped).toEqual({ scale: 2, tx: 400, ty: -300 })

    // Zooming around (600, 300) in an 800x600 container (cx = +200, cy = 0)
    const zoomed = zoomAroundPoint({ scale: 1, tx: 0, ty: 0 }, 2, 600, 300, 800, 600)
    expect(zoomed.scale).toBe(2)
    expect(zoomed.tx).toBe(-200)
    expect(zoomed.ty).toBe(0)
  })

  it('extracts only absolute image source paths from vars and rejects bare filenames, protocol-relative URLs, or non-images', () => {
    expect(extractSourceImagePath({ image: 'D:\\ComfyUI\\input\\ref.png' })).toBe('D:\\ComfyUI\\input\\ref.png')
    expect(extractSourceImagePath({ init_image: '/data/uploads/base.webp' })).toBe('/data/uploads/base.webp')
    expect(extractSourceImagePath({ image: '//cdn.example.com/a.png' })).toBeNull()
    expect(extractSourceImagePath({ image: '/out/same.png', init_image: '/in/real.png' }, '/out/same.png')).toBe('/in/real.png')
    expect(extractSourceImagePath({ image: 'example.png' })).toBeNull()
    expect(extractSourceImagePath({ image: '/data/uploads/clip.mp4' })).toBeNull()
    expect(extractSourceImagePath(null)).toBeNull()
  })

  it('builds deduplicated compare candidates ordered source > batch > conversation', () => {
    const runs = new Map<string, GenerationRunDto>([
      ['p-old', {
        promptId: 'p-old',
        conversationId: 'c1',
        messageId: null,
        toolCallId: null,
        workflowId: 't2i',
        workflowHash: null,
        state: 'done',
        starred: false,
        vars: {},
        artifacts: [{ path: '/out/old.png' }],
        error: null,
        submittedAt: '2026-01-01T00:00:00Z',
        finishedAt: '2026-01-01T00:00:10Z',
      }],
      ['p-new', {
        promptId: 'p-new',
        conversationId: 'c1',
        messageId: null,
        toolCallId: null,
        workflowId: 'i2i',
        workflowHash: null,
        state: 'done',
        starred: false,
        vars: {},
        artifacts: [{ path: '/out/new.png' }, { path: '/out/clip.mp4' }],
        error: null,
        submittedAt: '2026-01-02T00:00:00Z',
        finishedAt: '2026-01-02T00:00:10Z',
      }],
    ])

    const candidates = buildLightboxCompareCandidates({
      currentPath: '/out/current.png',
      vars: { input_image: '/in/before.png' },
      batchItems: [
        {
          promptId: 'p-cur',
          artifact: { path: '/out/current.png' },
          fallbackRun: { promptId: 'p-cur', state: 'done', workflowId: 'i2i', starred: false },
        },
        {
          promptId: 'p-sib',
          artifact: { path: '/out/sibling.png' },
          fallbackRun: { promptId: 'p-sib', state: 'done', workflowId: 'i2i', starred: false },
        },
      ],
      runsByPromptId: runs,
    })

    expect(candidates.map(c => c.group)).toEqual(['source', 'batch', 'conversation', 'conversation'])
    expect(candidates.map(c => c.filePath)).toEqual([
      '/in/before.png',
      '/out/sibling.png',
      '/out/new.png',
      '/out/old.png',
    ])
  })
})

describe('ImageCompareViewer, ArtifactLightbox A/B compare & BatchCompareModal split mode', () => {
  it('supports keyboard slider scrubbing, A/B swap, and synced zoom controls', () => {
    render(
      <ImageCompareViewer
        beforeUrl="/api/media/file?path=/in/a.png"
        afterUrl="/api/media/file?path=/out/b.png"
        beforeLabel="A · 原图"
        afterLabel="B · 成图"
        resetKey="a::b"
      />,
    )

    const slider = screen.getByRole('slider', { name: 'A/B 对比分割线' })
    expect(slider).toHaveAttribute('aria-valuenow', '50')

    fireEvent.keyDown(slider, { key: 'ArrowRight', shiftKey: true })
    expect(slider).toHaveAttribute('aria-valuenow', '60')

    fireEvent.keyDown(slider, { key: 'ArrowLeft' })
    expect(slider).toHaveAttribute('aria-valuenow', '58')

    // Swap A/B
    fireEvent.click(screen.getByRole('button', { name: '互换左右对比图' }))
    expect(screen.getByAltText('B · 成图')).toBeInTheDocument()
    expect(screen.getByAltText('A · 原图')).toBeInTheDocument()

    // Zoom in & reset
    fireEvent.click(screen.getByRole('button', { name: '放大' }))
    expect(screen.getByRole('button', { name: '重置缩放' })).toHaveTextContent('125%')
    fireEvent.click(screen.getByRole('button', { name: '重置缩放' }))
    expect(screen.getByRole('button', { name: '重置缩放' })).toHaveTextContent('100%')
  })

  it('auto-selects source image in ArtifactLightbox A/B mode and guards Escape & ArrowRight', () => {
    const onClose = vi.fn()
    const onNavigate = vi.fn()
    const art = { path: '/out/after.png', width: 1024, height: 1024 }
    const run: RunStatusDto = {
      promptId: 'p1',
      state: 'done',
      workflowId: 'i2i',
      starred: false,
      vars: { image: '/in/before.png' },
      artifacts: [art],
    }

    render(
      <ArtifactLightbox
        artifact={art}
        artifactIndex={0}
        run={run}
        batchNav={{ index: 0, total: 2, onNavigate }}
        onClose={onClose}
      />,
    )

    fireEvent.click(screen.getByRole('button', { name: 'A/B 对比' }))
    expect(screen.getByRole('slider', { name: 'A/B 对比分割线' })).toBeInTheDocument()
    expect(screen.getByText('A · 输入原图 (Before)')).toBeInTheDocument()

    // ArrowRight should not navigate batch while in A/B compare mode
    fireEvent.keyDown(window, { key: 'ArrowRight' })
    expect(onNavigate).not.toHaveBeenCalled()

    // First Escape exits A/B compare mode instead of closing lightbox
    fireEvent.keyDown(window, { key: 'Escape' })
    expect(onClose).not.toHaveBeenCalled()
    expect(screen.queryByRole('slider', { name: 'A/B 对比分割线' })).not.toBeInTheDocument()

    // Second Escape closes lightbox
    fireEvent.keyDown(window, { key: 'Escape' })
    expect(onClose).toHaveBeenCalledTimes(1)
  })

  it('switches BatchCompareModal between side-by-side and A/B split slider while keeping param diff table', () => {
    const left = {
      slotIndex: 0,
      promptId: 'p-left-001',
      artifact: { path: '/out/left.png', width: 1024, height: 1024 },
      run: { promptId: 'p-left-001', state: 'done' as const, workflowId: 't2i', starred: false, vars: { cfg: 5 } },
    }
    const right = {
      slotIndex: 1,
      promptId: 'p-right-002',
      artifact: { path: '/out/right.png', width: 1024, height: 1024 },
      run: { promptId: 'p-right-002', state: 'done' as const, workflowId: 't2i', starred: false, vars: { cfg: 7 } },
    }

    render(
      <BatchCompareModal
        left={left}
        right={right}
        onClose={() => {}}
        onPickItems={() => {}}
      />,
    )

    expect(screen.queryByRole('slider', { name: 'A/B 对比分割线' })).not.toBeInTheDocument()
    expect(screen.getByText('CFG')).toBeInTheDocument()

    fireEvent.click(screen.getByRole('button', { name: 'A/B 卷帘' }))
    expect(screen.getByRole('slider', { name: 'A/B 对比分割线' })).toBeInTheDocument()
    expect(screen.getByText('CFG')).toBeInTheDocument()
  })

  it('does not loop infinitely when LightboxComparePicker autoLoadAssets fails and deduplicates Windows slashes', async () => {
    const spy = vi.spyOn(api, 'listAssets')
      .mockRejectedValueOnce(new Error('网络错误'))
      .mockResolvedValueOnce({
        items: [
          {
            id: 'a1',
            filePath: 'D:/out/current.png',
            fileName: 'current.png',
            kind: 'image',
            mime: 'image/png',
            bytes: 100,
            width: 512,
            height: 512,
            promptId: null,
            conversationId: null,
            workflowId: 't2i',
            checkpoint: '',
            positivePrompt: '',
            negativePrompt: '',
            seed: '',
            vars: {},
            favorite: false,
            trashedAt: null,
            createdAt: '2026-01-01T00:00:00Z',
          },
          {
            id: 'a2',
            filePath: 'D:/out/other.png',
            fileName: 'other.png',
            kind: 'image',
            mime: 'image/png',
            bytes: 100,
            width: 512,
            height: 512,
            promptId: null,
            conversationId: null,
            workflowId: 't2i',
            checkpoint: '',
            positivePrompt: '',
            negativePrompt: '',
            seed: '',
            vars: {},
            favorite: false,
            trashedAt: null,
            createdAt: '2026-01-01T00:00:00Z',
          },
        ],
        total: 2,
        hasMore: false,
        workflows: ['t2i'],
        checkpoints: [],
      })

    render(
      <LightboxComparePicker
        currentPath={'D:\\out\\current.png'}
        candidates={[]}
        selectedPath={null}
        autoLoadAssets
        onSelect={() => {}}
      />,
    )

    await act(async () => {
      await Promise.resolve()
      await Promise.resolve()
    })

    expect(spy).toHaveBeenCalledTimes(1)
    expect(screen.getByRole('alert')).toHaveTextContent('网络错误')

    // Manual retry succeeds and deduplicates D:/out/current.png against D:\out\current.png
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: '重试加载资产库' }))
      await Promise.resolve()
      await Promise.resolve()
    })

    expect(spy).toHaveBeenCalledTimes(2)
    expect(screen.getAllByRole('button', { name: /t2i/ })).toHaveLength(1)
  })
})
