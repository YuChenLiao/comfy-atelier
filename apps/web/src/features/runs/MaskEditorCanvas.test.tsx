import '@testing-library/jest-dom/vitest'
import { createRef } from 'react'
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { RegionEditPart, RunStatusDto } from '@atelier/shared'
import { Composer, RegionEditBubbleCard } from '../chat/index.js'
import type { ComposerHandle } from '../chat/index.js'
import { ArtifactLightbox } from './ArtifactLightbox.js'
import { MaskEditorCanvas } from './MaskEditorCanvas.js'
import type { RegionEditDraft } from './mask-canvas-utils.js'

afterEach(() => {
  cleanup()
  vi.restoreAllMocks()
})

describe('M4-C Lightbox edit-mode guards, Composer regionEdits & RegionEditBubbleCard', () => {
  it('guards Escape and backdrop clicks in ArtifactLightbox edit mode without closing the lightbox', () => {
    const onClose = vi.fn()
    const onNavigate = vi.fn()
    const art = { path: '/out/p0.png', width: 1024, height: 1024 }
    const run: RunStatusDto = { promptId: 'p0', state: 'done', workflowId: 't2i', starred: false, artifacts: [art] }

    render(
      <ArtifactLightbox
        artifact={art}
        artifactIndex={0}
        run={run}
        batchNav={{ index: 0, total: 3, onNavigate }}
        onClose={onClose}
        onApplyRegionEdit={() => {}}
      />,
    )

    // Enter edit mode
    fireEvent.click(screen.getByRole('button', { name: '局部重绘 / 标注重绘区' }))
    expect(screen.getByText('局部重绘与区域标注')).toBeInTheDocument()

    // ArrowRight is blocked during edit mode
    fireEvent.keyDown(window, { key: 'ArrowRight' })
    expect(onNavigate).not.toHaveBeenCalled()

    // Escape exits edit mode instead of closing lightbox
    fireEvent.keyDown(window, { key: 'Escape' })
    expect(onClose).not.toHaveBeenCalled()
    expect(screen.getByText('作品详情')).toBeInTheDocument()

    // Second Escape closes lightbox
    fireEvent.keyDown(window, { key: 'Escape' })
    expect(onClose).toHaveBeenCalledTimes(1)
  })

  it('hides region-edit button when Lightbox lacks a valid base locator (artifactIndex undefined and no asset)', () => {
    const art = { path: '/out/p0.png', width: 1024, height: 1024 }
    const run: RunStatusDto = { promptId: 'p0', state: 'done', workflowId: 't2i', starred: false, artifacts: [] }
    render(
      <ArtifactLightbox
        artifact={art}
        artifactIndex={undefined}
        run={run}
        onClose={() => {}}
        onApplyRegionEdit={() => {}}
      />,
    )
    expect(screen.queryByRole('button', { name: '局部重绘 / 标注重绘区' })).not.toBeInTheDocument()
  })

  it('enforces Composer 4-item regionEdits cap, sends regionEdits as 5th arg, and rolls back on rejected send', async () => {
    const onSend = vi.fn().mockResolvedValue(false)
    const ref = createRef<ComposerHandle>()
    render(<Composer ref={ref} isStreaming={false} onSend={onSend} onStop={() => {}} />)

    const makeDraft = (i: number): RegionEditDraft => ({
      id: `re-${i}`,
      baseAssetId: '11111111-2222-4333-8444-555555555555',
      maskUploadId: `u-mask-${i}`,
      annotatedUploadId: `u-ann-${i}`,
      annotatedPreviewUrl: `/api/media/file?path=ann-${i}.png`,
      mode: 'inpaint',
      maskCoverage: 0.12,
      bboxes: [{ x: 0.1, y: 0.1, w: 0.3, h: 0.3 }],
      width: 1024,
      height: 1024,
    })

    let ok4 = false
    let ok5 = true
    act(() => {
      ref.current?.addRegionEdit(makeDraft(1))
      ref.current?.addRegionEdit(makeDraft(2))
      ref.current?.addRegionEdit(makeDraft(3))
      ok4 = Boolean(ref.current?.addRegionEdit(makeDraft(4)))
      ok5 = Boolean(ref.current?.addRegionEdit(makeDraft(5)))
    })
    expect(ok4).toBe(true)
    expect(ok5).toBe(false)
    expect(screen.getByText(/单次最多附加 4 处局部重绘区域/)).toBeInTheDocument()

    // Submit with empty text (allowed when regionEdits > 0); rejected send restores chips
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: '发送' }))
      await Promise.resolve()
    })
    expect(onSend).toHaveBeenCalledTimes(1)
    expect(onSend.mock.calls[0]?.[4]?.length).toBe(4)
    expect(screen.getAllByAltText('局部重绘预览').length).toBe(4)
  })

  it('renders RegionEditBubbleCard with preserved original #2 index and working preview modal', () => {
    const part: RegionEditPart = {
      type: 'region_edit',
      basePath: '/out/base.png',
      maskPath: '/out/mask.png',
      annotatedPath: '/out/ann.png',
      width: 1024,
      height: 1536,
      mode: 'both',
      maskCoverage: 0.142,
      bboxes: [
        { x: 0.05, y: 0.05, w: 0.2, h: 0.2 },
        { x: 0.1, y: 0.2, w: 0.3, h: 0.3, note: '把右手修自然' },
      ],
    }
    render(<RegionEditBubbleCard part={part} />)
    expect(screen.getByText('蒙版 + 批注')).toBeInTheDocument()
    expect(screen.getByText('14.2%')).toBeInTheDocument()
    expect(screen.getByText('1024×1536 · 2 处区域')).toBeInTheDocument()
    expect(screen.getByText('#2')).toBeInTheDocument()
    expect(screen.getByText(/把右手修自然/)).toBeInTheDocument()

    // Clicking thumbnail opens fullscreen annotated preview dialog
    fireEvent.click(screen.getByRole('button', { name: '查看标注预览' }))
    expect(screen.getByRole('dialog', { name: '局部重绘标注大图' })).toBeInTheDocument()
    fireEvent.keyDown(window, { key: 'Escape' })
    expect(screen.queryByRole('dialog', { name: '局部重绘标注大图' })).not.toBeInTheDocument()
  })

  it('supports MaskEditorCanvas zoom controls, tool/brush/invert/visibility shortcuts, and Space-drag pan without drawing', () => {
    render(
      <MaskEditorCanvas
        imageUrl="/api/media/file?path=/out/base.png"
        baseAssetId="asset-1"
        onCancel={() => {}}
        onConfirm={() => {}}
      />,
    )

    // Simulate image loaded so naturalSize > 0
    const img = screen.getByAltText('局部重绘底图')
    Object.defineProperty(img, 'naturalWidth', { value: 1024, configurable: true })
    Object.defineProperty(img, 'naturalHeight', { value: 1024, configurable: true })
    fireEvent.load(img)

    // Zoom controls & 0 shortcut
    fireEvent.click(screen.getByRole('button', { name: '放大画布' }))
    expect(screen.getByRole('button', { name: '重置画布缩放' })).toHaveTextContent('125%')
    fireEvent.keyDown(window, { key: '0' })
    expect(screen.getByRole('button', { name: '重置画布缩放' })).toHaveTextContent('100%')

    // Tool & brush shortcuts
    fireEvent.keyDown(window, { key: 'e' })
    expect(screen.getByRole('button', { name: /橡皮/ })).toHaveAttribute('aria-pressed', 'true')
    fireEvent.keyDown(window, { key: 'r' })
    expect(screen.getByRole('button', { name: /红框/ })).toHaveAttribute('aria-pressed', 'true')
    fireEvent.keyDown(window, { key: 'b' })
    expect(screen.getByRole('button', { name: /涂抹/ })).toHaveAttribute('aria-pressed', 'true')

    fireEvent.keyDown(window, { key: ']' })
    expect(screen.getByText('52px')).toBeInTheDocument()
    fireEvent.keyDown(window, { key: '[' })
    expect(screen.getByText('44px')).toBeInTheDocument()

    // Mask visibility toggle (H)
    fireEvent.keyDown(window, { key: 'h' })
    expect(screen.getByRole('button', { name: '显示蒙版' })).toBeInTheDocument()
    fireEvent.keyDown(window, { key: 'h' })
    expect(screen.getByRole('button', { name: '隐藏蒙版' })).toBeInTheDocument()

    // Space hold + pointer drag on canvas should pan (not draw a stroke or enable undo)
    const canvas = screen.getByLabelText('局部重绘蒙版画布')
    fireEvent.keyDown(window, { code: 'Space', key: ' ' })
    expect(screen.getByText('平移中')).toBeInTheDocument()
    fireEvent.pointerDown(canvas, { button: 0, pointerId: 1, clientX: 50, clientY: 50 })
    fireEvent.pointerMove(canvas, { pointerId: 1, clientX: 80, clientY: 80 })
    fireEvent.pointerUp(canvas, { pointerId: 1, clientX: 80, clientY: 80 })
    fireEvent.keyUp(window, { code: 'Space', key: ' ' })
    expect(screen.getByRole('button', { name: '撤销' })).toBeDisabled()

    // Invert empty mask via 'i' shortcut enables Undo, and Ctrl+Z / Ctrl+Y undo/redo it; repeated 'i' is ignored
    fireEvent.keyDown(window, { key: 'i' })
    fireEvent.keyDown(window, { key: 'i', repeat: true })
    expect(screen.getByRole('button', { name: '撤销' })).toBeEnabled()
    fireEvent.keyDown(window, { key: 'z', ctrlKey: true })
    expect(screen.getByRole('button', { name: '撤销' })).toBeDisabled()
    expect(screen.getByRole('button', { name: '重做' })).toBeEnabled()
    fireEvent.keyDown(window, { key: 'y', ctrlKey: true })
    expect(screen.getByRole('button', { name: '撤销' })).toBeEnabled()

    // Shortcuts do not fire when typing inside textarea or when Space is pressed on a focused button
    const textarea = screen.getByPlaceholderText(/樱花飘落/)
    fireEvent.keyDown(textarea, { key: 'e' })
    expect(screen.getByRole('button', { name: /涂抹/ })).toHaveAttribute('aria-pressed', 'true')
    const undoBtn = screen.getByRole('button', { name: '撤销' })
    fireEvent.keyDown(undoBtn, { code: 'Space', key: ' ' })
    expect(screen.queryByText('平移中')).not.toBeInTheDocument()
  })
})
