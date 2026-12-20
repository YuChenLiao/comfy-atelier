import '@testing-library/jest-dom/vitest'
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { createRef } from 'react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { AssetItemDto, MaterialHitDto } from '@atelier/shared'
import { AssetCard } from '../assets/index.js'
import { Composer } from '../chat/index.js'
import type { ComposerHandle } from '../chat/index.js'
import { entryToRefSelection, MaterialCard } from './index.js'

afterEach(() => {
  cleanup()
  vi.restoreAllMocks()
})

const SAMPLE_BUILTIN_MATERIAL: MaterialHitDto = {
  ref: 'dsh-poses:standing_wave',
  packId: 'dsh-poses',
  packName: '内置姿势',
  id: 'standing_wave',
  name: '挥手站姿',
  en: 'standing wave',
  role: 'pose',
  taxonomy: ['站姿', '日常'],
  tags: ['standing', 'wave'],
  prompt: 'standing, waving hand, smiling at viewer',
  media: [
    { slot: 'front', thumb: 'poses/wave_front.png', full: 'poses/wave_front.png', label: '正面' },
    { slot: 'side', thumb: 'poses/wave_side.png', full: 'poses/wave_side.png', label: '侧面' },
  ],
}

const SAMPLE_PERSONAL_MATERIAL: MaterialHitDto = {
  ...SAMPLE_BUILTIN_MATERIAL,
  ref: 'personal:hero_girl',
  packId: 'personal',
  packName: '我的素材库',
  id: 'hero_girl',
  name: '白发女主',
  role: 'character',
  prompt: '1girl, solo, silver hair, blue eyes',
}

const SAMPLE_ASSET: AssetItemDto = {
  id: '33333333-3333-4333-8333-333333333333',
  filePath: 'D:\\out\\hero.png',
  fileName: 'hero.png',
  kind: 'image',
  mime: 'image/png',
  bytes: 84_000,
  width: 1024,
  height: 1536,
  promptId: 'p-mat-1',
  conversationId: 'c-1',
  workflowId: 'flux_t2i',
  checkpoint: 'flux_dev.safetensors',
  positivePrompt: '1girl, silver hair, cathedral sunlight',
  negativePrompt: 'lowres',
  seed: '998877',
  vars: { prompt: '1girl, silver hair, cathedral sunlight' },
  favorite: false,
  trashedAt: null,
  createdAt: '2026-12-20T00:00:00.000Z',
}

describe('Materials Library cards, unified Composer refs, and Asset -> Material link', () => {
  it('renders MaterialCard with unified 加入对话 (no 发提示词) and role-appropriate actions', () => {
    const onAddToChat = vi.fn()
    const onCollect = vi.fn()
    const onEdit = vi.fn()
    const onDelete = vi.fn()
    const onCopyPrompt = vi.fn()

    const { rerender } = render(
      <MaterialCard
        item={SAMPLE_BUILTIN_MATERIAL}
        onOpen={() => {}}
        onAddToChat={onAddToChat}
        onCollect={onCollect}
        onCopyPrompt={onCopyPrompt}
      />,
    )

    expect(screen.queryByText(/发提示词/)).not.toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: '加入对话' }))
    expect(onAddToChat).toHaveBeenCalledWith(SAMPLE_BUILTIN_MATERIAL)

    // Builtin card shows 收进我的素材 button and ellipsis menu with 复制提示词 / 查看详情
    fireEvent.click(screen.getByRole('button', { name: '收进我的素材' }))
    expect(onCollect).toHaveBeenCalledWith(SAMPLE_BUILTIN_MATERIAL)

    fireEvent.click(screen.getByRole('button', { name: '更多操作' }))
    expect(screen.getByText('查看详情')).toBeInTheDocument()
    fireEvent.click(screen.getByText('复制提示词'))
    expect(onCopyPrompt).toHaveBeenCalledWith(SAMPLE_BUILTIN_MATERIAL)

    // Personal card shows 编辑素材 & 删除素材 instead of 收进我的素材
    rerender(
      <MaterialCard
        item={SAMPLE_PERSONAL_MATERIAL}
        onOpen={() => {}}
        onAddToChat={onAddToChat}
        onEdit={onEdit}
        onDelete={onDelete}
      />,
    )
    expect(screen.queryByRole('button', { name: '收进我的素材' })).not.toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: '编辑素材' }))
    expect(onEdit).toHaveBeenCalledWith(SAMPLE_PERSONAL_MATERIAL)
    fireEvent.click(screen.getByRole('button', { name: '删除素材' }))
    expect(onDelete).toHaveBeenCalledWith(SAMPLE_PERSONAL_MATERIAL)
  })

  it('attaches both AssetRef and MaterialRef chips in Composer without dumping prompts into textarea', async () => {
    const composerRef = createRef<ComposerHandle>()
    const onSend = vi.fn().mockResolvedValue(true)

    render(
      <Composer
        ref={composerRef}
        disabled={false}
        isStreaming={false}
        model="deepseek-chat"
        models={[]}
        onModelSelect={() => {}}
        onSend={onSend}
        onStop={() => {}}
      />,
    )

    act(() => {
      composerRef.current?.addAssetRef(SAMPLE_ASSET)
      composerRef.current?.addMaterialRef(entryToRefSelection(SAMPLE_PERSONAL_MATERIAL, 'front'))
    })

    // Both chips render while textarea stays empty (no prompt text dumped)
    expect(screen.getByText('引用')).toBeInTheDocument()
    expect(screen.getByText('flux_t2i')).toBeInTheDocument()
    expect(screen.getByText('白发女主')).toBeInTheDocument()
    const textarea = screen.getByRole('textbox') as HTMLTextAreaElement
    expect(textarea.value).toBe('')

    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: '发送' }))
    })

    expect(onSend).toHaveBeenCalledWith(
      '',
      [],
      [SAMPLE_ASSET.id],
      [{ kind: 'entry', ref: 'personal:hero_girl', slot: 'front' }],
    )
  })

  it('shows 存为个人素材 in AssetCard ellipsis menu and marks non-image assets as prompt-only', () => {
    const onSaveAsMaterial = vi.fn()
    const { rerender } = render(
      <AssetCard
        asset={SAMPLE_ASSET}
        selecting={false}
        selected={false}
        onToggleSelect={() => {}}
        onOpenLightbox={() => {}}
        onRerun={() => {}}
        onToggleFavorite={() => {}}
        onAddToChat={() => {}}
        onTrash={() => {}}
        onSaveAsMaterial={onSaveAsMaterial}
      />,
    )

    fireEvent.click(screen.getByRole('button', { name: '更多操作' }))
    fireEvent.click(screen.getByText('存为个人素材'))
    expect(onSaveAsMaterial).toHaveBeenCalledWith(SAMPLE_ASSET)

    const videoAsset: AssetItemDto = {
      ...SAMPLE_ASSET,
      id: '44444444-4444-4444-8444-444444444444',
      kind: 'video',
      fileName: 'clip.mp4',
    }
    rerender(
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
        onSaveAsMaterial={onSaveAsMaterial}
      />,
    )
    fireEvent.click(screen.getByRole('button', { name: '更多操作' }))
    expect(screen.getByText('存为个人素材 (仅提示词)')).toBeInTheDocument()
  })
})
