import '@testing-library/jest-dom/vitest'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { AssetItemDto, MaterialHitDto, WorkflowListItemDto } from '@atelier/shared'
import { api } from '../../api/client.js'
import { Composer } from './Composer.js'
import { detectMentionTrigger, filterWorkflowsForMention } from './mention-trigger.js'

afterEach(() => {
  cleanup()
  vi.restoreAllMocks()
})

const SAMPLE_ASSET: AssetItemDto = {
  id: 'asset-001',
  promptId: 'p-1',
  conversationId: 'conv-1',
  workflowId: 'flux_t2i',
  checkpoint: 'flux1-dev.safetensors',
  filePath: '/out/cat.png',
  fileName: 'cat.png',
  mime: 'image/png',
  kind: 'image',
  width: 1024,
  height: 1024,
  bytes: 12000,
  positivePrompt: 'cyberpunk neon cat',
  negativePrompt: '',
  seed: '42',
  vars: {},
  favorite: false,
  trashedAt: null,
  createdAt: '2026-12-22T00:00:00Z',
}

const SAMPLE_MATERIAL: MaterialHitDto = {
  ref: 'personal:char-luna',
  packId: 'personal',
  packName: '个人素材',
  id: 'char-luna',
  name: '露娜（银发少女）',
  role: 'character',
  taxonomy: ['anime'],
  tags: ['silver_hair'],
  media: [],
}

const SAMPLE_WORKFLOW: WorkflowListItemDto = {
  workflowId: 'flux_t2i',
  title: 'Flux 文生图标准流',
  description: '高质量写实与二次元出图',
  undescribed: false,
  hasSkill: true,
  model: 'flux1-dev',
  modelKind: 'flux',
  otherModels: [],
  inputKinds: ['text'],
  inputCount: 3,
  imageSlots: [],
  audioSlots: [],
  basicCount: 2,
  outputs: [{ kind: 'image' }],
  nodes: 8,
  workflowHash: 'h1',
  enabled: true,
  presets: ['portrait'],
}

describe('M7-B detectMentionTrigger & filterWorkflowsForMention', () => {
  it('detects @ trigger with optional category prefixes and ignores email addresses', () => {
    expect(detectMentionTrigger('@', 1)).toEqual({ start: 0, end: 1, rawQuery: '', category: 'all', query: '' })
    expect(detectMentionTrigger('画一张 @资产:猫', 9)).toEqual({
      start: 4,
      end: 9,
      rawQuery: '资产:猫',
      category: 'asset',
      query: '猫',
    })
    expect(detectMentionTrigger('参考 @material:luna', 17)).toEqual({
      start: 3,
      end: 17,
      rawQuery: 'material:luna',
      category: 'material',
      query: 'luna',
    })
    expect(detectMentionTrigger('@工作流：flux', 9)).toEqual({
      start: 0,
      end: 9,
      rawQuery: '工作流：flux',
      category: 'workflow',
      query: 'flux',
    })
    // Email address must NOT trigger mention menu
    expect(detectMentionTrigger('contact foo@bar.com', 19)).toBeNull()
    // CJK punctuation boundary triggers cleanly; fenced code block skips
    expect(detectMentionTrigger('参考，@资产:猫', 9)?.category).toBe('asset')
    expect(detectMentionTrigger('```ts\n@Component', 16)).toBeNull()
  })

  it('filters workflows by id, title, and model with prefix match prioritized and excludes disabled', () => {
    const list: WorkflowListItemDto[] = [
      { ...SAMPLE_WORKFLOW, workflowId: 'sdxl_base', title: 'SDXL 基础', model: 'sdxl', modelKind: 'sdxl' },
      { ...SAMPLE_WORKFLOW, workflowId: 'flux_disabled', title: 'Flux 停用', enabled: false },
      SAMPLE_WORKFLOW,
    ]
    const hits = filterWorkflowsForMention(list, 'flux')
    expect(hits.map(w => w.workflowId)).toEqual(['flux_t2i'])
  })
})

describe('M7-B Composer @ Unified Mention Palette integration', () => {
  it('guards IME composition and prevents Enter from submitting when mention menu has 0 candidates', async () => {
    vi.spyOn(api, 'listAssets').mockResolvedValue({ items: [], total: 0, hasMore: false, workflows: [], checkpoints: [] })
    vi.spyOn(api, 'searchMaterials').mockResolvedValue({ items: [], total: 0 })
    vi.spyOn(api, 'listMaterialCollections').mockResolvedValue({ items: [], total: 0 })
    vi.spyOn(api, 'listWorkflows').mockResolvedValue({ workflows: [] })

    const onSend = vi.fn()
    render(<Composer isStreaming={false} onSend={onSend} onStop={vi.fn()} />)
    const textarea = screen.getByRole('textbox') as HTMLTextAreaElement

    // IME composing Enter must NOT submit
    fireEvent.compositionStart(textarea)
    fireEvent.change(textarea, { target: { value: 'nihao', selectionStart: 5 } })
    fireEvent.keyDown(textarea, { key: 'Enter' })
    expect(onSend).not.toHaveBeenCalled()
    fireEvent.compositionEnd(textarea)

    // Mention menu open with 0 results: Enter must NOT accidentally submit draft
    fireEvent.change(textarea, { target: { value: '画一只 @不存在的词', selectionStart: 10 } })
    await waitFor(() => {
      expect(screen.getByText('未找到匹配的资产、素材或工作流')).toBeInTheDocument()
    })
    fireEvent.keyDown(textarea, { key: 'Enter' })
    expect(onSend).not.toHaveBeenCalled()
  })

  it('loads assets/materials/workflows on @, switches categories, and attaches structured refs or inserts workflow', async () => {
    vi.spyOn(api, 'listAssets').mockResolvedValue({
      items: [SAMPLE_ASSET],
      total: 1,
      hasMore: false,
      workflows: ['flux_t2i'],
      checkpoints: ['flux1-dev.safetensors'],
    })
    vi.spyOn(api, 'searchMaterials').mockResolvedValue({ items: [SAMPLE_MATERIAL], total: 1 })
    vi.spyOn(api, 'listMaterialCollections').mockResolvedValue({ items: [], total: 0 })
    vi.spyOn(api, 'listWorkflows').mockResolvedValue({ workflows: [SAMPLE_WORKFLOW] })

    const onSend = vi.fn()
    render(<Composer isStreaming={false} onSend={onSend} onStop={vi.fn()} />)

    const textarea = screen.getByRole('textbox') as HTMLTextAreaElement
    fireEvent.change(textarea, { target: { value: '@', selectionStart: 1 } })

    // Candidates load and display all 3 categories
    expect(await screen.findByText('cyberpunk neon cat')).toBeInTheDocument()
    expect(screen.getByText('露娜（银发少女）')).toBeInTheDocument()
    expect(screen.getByText('Flux 文生图标准流')).toBeInTheDocument()

    // Select first candidate (asset) via Enter -> strips '@' and attaches asset chip
    fireEvent.keyDown(textarea, { key: 'Enter' })
    expect(textarea.value).toBe('')

    // Trigger @素材: and select material via click
    fireEvent.change(textarea, { target: { value: '@素材:露娜', selectionStart: 6 } })
    const matOption = await screen.findByRole('option', { name: /露娜（银发少女）/ })
    fireEvent.mouseDown(matOption)
    expect(textarea.value).toBe('')

    // Trigger @工作流: and select workflow via ArrowDown + Enter
    fireEvent.change(textarea, { target: { value: '@wf:flux', selectionStart: 8 } })
    await screen.findByRole('option', { name: /Flux 文生图标准流/ })
    fireEvent.keyDown(textarea, { key: 'Enter' })
    expect(textarea.value).toBe('请使用工作流 flux_t2i ')

    // Send carries attached assetId + materialRef + workflow text
    fireEvent.keyDown(textarea, { key: 'Enter' })
    expect(onSend).toHaveBeenCalledWith(
      '请使用工作流 flux_t2i',
      [],
      ['asset-001'],
      [{ ref: 'personal:char-luna', kind: 'entry' }],
    )
  })
})
