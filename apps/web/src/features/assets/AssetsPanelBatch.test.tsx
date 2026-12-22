import '@testing-library/jest-dom/vitest'
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { AssetItemDto } from '@atelier/shared'
import { api } from '../../api/client.js'
import { AssetsPanel } from './AssetsPanel.js'

afterEach(() => {
  cleanup()
  vi.restoreAllMocks()
})

const ITEMS: AssetItemDto[] = [
  {
    id: '11111111-1111-4111-8111-111111111111',
    filePath: 'D:\\out\\a.png',
    fileName: 'a.png',
    kind: 'image',
    mime: 'image/png',
    bytes: 1000,
    width: 1024,
    height: 1024,
    promptId: 'p1',
    conversationId: 'c1',
    workflowId: 't2i',
    checkpoint: 'flux',
    positivePrompt: 'sakura girl',
    negativePrompt: '',
    seed: '1',
    vars: {},
    favorite: false,
    trashedAt: null,
    createdAt: '2026-12-20T00:00:00Z',
  },
  {
    id: '22222222-2222-4222-8222-222222222222',
    filePath: 'D:\\out\\b.png',
    fileName: 'b.png',
    kind: 'image',
    mime: 'image/png',
    bytes: 1000,
    width: 1024,
    height: 1024,
    promptId: 'p2',
    conversationId: 'c1',
    workflowId: 't2i',
    checkpoint: 'flux',
    positivePrompt: 'cyber night',
    negativePrompt: '',
    seed: '2',
    vars: {},
    favorite: false,
    trashedAt: null,
    createdAt: '2026-12-20T00:01:00Z',
  },
]

describe('AssetsPanel multi-select batch favorite, ZIP export with stripMetadata, and batch trash', () => {
  it('supports select-all, batch favorite, metadata-stripped ZIP export, and batch trash', async () => {
    vi.useFakeTimers()
    try {
      vi.spyOn(api, 'listAssets').mockResolvedValue({
        items: ITEMS,
        total: 2,
        hasMore: false,
        workflows: ['t2i'],
        checkpoints: ['flux'],
      })
      vi.spyOn(api, 'listTrashAssets').mockResolvedValue({ items: [], total: 0 })
      const favSpy = vi.spyOn(api, 'favoriteAssetsBatch').mockResolvedValue({ updated: 2, favorite: true })
      const zipSpy = vi.spyOn(api, 'exportAssetsZip').mockResolvedValue({
        blob: new Blob(['zip'], { type: 'application/zip' }),
        filename: 'atelier-assets-clean.zip',
        exportedCount: 2,
      })
      const trashSpy = vi.spyOn(api, 'trashAssetsBatch').mockResolvedValue({ trashed: 2 })
      const createUrlSpy = vi.spyOn(URL, 'createObjectURL').mockReturnValue('blob:mock-zip')
      const revokeUrlSpy = vi.spyOn(URL, 'revokeObjectURL').mockImplementation(() => {})

      render(
        <AssetsPanel
          expanded={false}
          onToggleExpand={() => {}}
          onOpenLightbox={() => {}}
          onRerunAsset={() => {}}
          onAddToChat={() => {}}
        />,
      )

      await act(async () => {
        vi.advanceTimersByTime(220)
        await Promise.resolve()
      })

      // Enter multi-select & select all
      fireEvent.click(screen.getByRole('button', { name: '选择' }))
      fireEvent.click(screen.getByRole('button', { name: '全选当前' }))
      expect(screen.getByRole('button', { name: '取消全选' })).toBeInTheDocument()

      // Batch favorite
      await act(async () => {
        fireEvent.click(screen.getByRole('button', { name: '批量收藏' }))
        await Promise.resolve()
      })
      expect(favSpy).toHaveBeenCalledWith([ITEMS[0]!.id, ITEMS[1]!.id], true)
      expect(screen.getByRole('button', { name: '取消收藏' })).toBeInTheDocument()

      // Toggle stripMetadata & export ZIP
      fireEvent.click(screen.getByLabelText('去元数据'))
      await act(async () => {
        fireEvent.click(screen.getByRole('button', { name: '打包下载' }))
        await Promise.resolve()
      })
      expect(zipSpy).toHaveBeenCalledWith([ITEMS[0]!.id, ITEMS[1]!.id], true, expect.any(AbortSignal))
      expect(createUrlSpy).toHaveBeenCalledTimes(1)

      await act(async () => {
        vi.advanceTimersByTime(1100)
      })
      expect(revokeUrlSpy).toHaveBeenCalledWith('blob:mock-zip')

      // Batch trash
      await act(async () => {
        fireEvent.click(screen.getByRole('button', { name: '移入回收站' }))
        await Promise.resolve()
      })
      expect(trashSpy).toHaveBeenCalledWith([ITEMS[0]!.id, ITEMS[1]!.id])
    } finally {
      vi.useRealTimers()
    }
  })
})
