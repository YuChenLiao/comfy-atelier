import '@testing-library/jest-dom/vitest'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { PromptConfigDto, PromptSkillDto } from '@atelier/shared'
import { api, ApiError } from '../../api/client.js'
import {
  CreativeModesTab,
  detectSlashSkillTrigger,
  filterSlashSkills,
  ModeHeaderBadge,
  ModePickerChip,
  PromptsAndSkillsTab,
  SlashSkillMenu,
} from './index.js'

afterEach(() => {
  cleanup()
  vi.restoreAllMocks()
})

const BASE_CONFIG: PromptConfigDto = {
  systemPrompt: '初始全局提示词',
  defaultModeId: 'free',
  showModePicker: true,
  enforceChineseThinking: true,
  effectiveDefaultModeId: 'free',
  corePrinciplesPreview: 'L0 CORE PREVIEW',
  builtinSkillActivations: { 'quality-checklist': 'on_demand' },
}

const SAMPLE_SKILLS: PromptSkillDto[] = [
  {
    id: 'free',
    kind: 'mode',
    trust: 'system',
    name: '自由创作',
    description: '默认自由模式',
    body: 'free body',
    activation: 'pinned',
    references: [],
    createdAt: '2026-01-01T00:00:00Z',
    updatedAt: '2026-01-01T00:00:00Z',
  },
  {
    id: 'anime-illustration',
    kind: 'mode',
    trust: 'system',
    name: '动漫插画',
    description: '二次元赛璐璐',
    body: 'anime body',
    activation: 'pinned',
    references: [
      { path: 'references/prompt-layers.md', description: '分层词序', content: '# 分层' },
    ],
    createdAt: '2026-01-01T00:00:00Z',
    updatedAt: '2026-01-01T00:00:00Z',
  },
  {
    id: 'my-style',
    kind: 'mode',
    trust: 'user',
    name: '我的水彩',
    description: '自定义水彩模式',
    body: 'watercolor body',
    activation: 'pinned',
    references: [],
    createdAt: '2026-01-01T00:00:00Z',
    updatedAt: '2026-01-01T00:00:00Z',
  },
  {
    id: 'quality-checklist',
    kind: 'general',
    trust: 'system',
    name: '出图质检清单',
    description: '防崩防多指',
    body: 'checklist body',
    activation: 'on_demand',
    references: [],
    createdAt: '2026-01-01T00:00:00Z',
    updatedAt: '2026-01-01T00:00:00Z',
  },
]

describe('M4-E Prompts & Creative Modes UI', () => {
  it('ModePickerChip selects a creative mode and ModeHeaderBadge renders locked badge + creator exit', () => {
    const onSelect = vi.fn()
    const onExit = vi.fn()
    render(
      <>
        <ModePickerChip
          modes={SAMPLE_SKILLS.filter(s => s.kind === 'mode')}
          currentModeId="free"
          defaultModeId="free"
          onSelect={onSelect}
        />
        <ModeHeaderBadge modeId="mode-creator" modeName="模式共创向导" onExitCreator={onExit} />
      </>,
    )

    fireEvent.click(screen.getByRole('button', { name: /创作模式：自由创作/ }))
    fireEvent.click(screen.getByRole('option', { name: /动漫插画/ }))
    expect(onSelect).toHaveBeenCalledWith('anime-illustration')

    expect(screen.getByText('模式共创向导')).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: /退出向导/ }))
    expect(onExit).toHaveBeenCalledTimes(1)
  })

  it('CreativeModesTab sets default mode, opens copy dialog, deletes custom mode with confirm, and launches creator wizard', async () => {
    vi.spyOn(api, 'getPromptConfig').mockResolvedValue(BASE_CONFIG)
    vi.spyOn(api, 'listSkills').mockResolvedValue({ skills: SAMPLE_SKILLS })
    const updateCfgSpy = vi.spyOn(api, 'updatePromptConfig').mockResolvedValue({
      ...BASE_CONFIG,
      defaultModeId: 'anime-illustration',
      effectiveDefaultModeId: 'anime-illustration',
    })
    const deleteSpy = vi.spyOn(api, 'deleteSkill').mockResolvedValue({ ok: true, resetDefaultMode: false })
    const onDefaultApplied = vi.fn()
    const onStartCreator = vi.fn()

    render(
      <CreativeModesTab
        onDefaultModeApplied={onDefaultApplied}
        onStartModeCreator={onStartCreator}
      />,
    )

    await waitFor(() => {
      expect(screen.getByText('动漫插画')).toBeInTheDocument()
      expect(screen.getByText('1 篇参考')).toBeInTheDocument()
      expect(screen.getByText('我的水彩')).toBeInTheDocument()
    })

    // Export link points to zip for mode with references
    const exportLinks = screen.getAllByRole('link', { name: /导出/ })
    expect(exportLinks.some(a => a.getAttribute('href') === '/api/skills/anime-illustration/export?format=zip')).toBe(true)

    // Click card body to set default
    fireEvent.click(screen.getByRole('button', { name: /动漫插画/ }))
    await waitFor(() => {
      expect(updateCfgSpy).toHaveBeenCalledWith({ defaultModeId: 'anime-illustration' })
      expect(onDefaultApplied).toHaveBeenCalledWith('anime-illustration')
    })

    // Click dashed creator card
    fireEvent.click(screen.getByRole('button', { name: /\+ 通过对话创建新模式/ }))
    expect(onStartCreator).toHaveBeenCalledTimes(1)

    // InlineConfirm delete custom mode
    fireEvent.click(screen.getByRole('button', { name: '删除' }))
    fireEvent.click(screen.getByRole('button', { name: '确认删除' }))
    await waitFor(() => {
      expect(deleteSpy).toHaveBeenCalledWith('my-style')
    })
  })

  it('PromptsAndSkillsTab saves L1 system prompt and toggles L2 skill activation', async () => {
    vi.spyOn(api, 'getPromptConfig').mockResolvedValue(BASE_CONFIG)
    vi.spyOn(api, 'listSkills').mockResolvedValue({ skills: SAMPLE_SKILLS })
    const updateCfgSpy = vi.spyOn(api, 'updatePromptConfig').mockResolvedValue({
      ...BASE_CONFIG,
      systemPrompt: '新的画室人设',
    })
    const updateSkillSpy = vi.spyOn(api, 'updateSkill').mockResolvedValue({
      ...SAMPLE_SKILLS[3]!,
      activation: 'pinned',
    })

    render(<PromptsAndSkillsTab />)

    await waitFor(() => {
      expect(screen.getByLabelText('全局系统提示词')).toHaveValue('初始全局提示词')
    })

    fireEvent.change(screen.getByLabelText('全局系统提示词'), { target: { value: '新的画室人设' } })
    fireEvent.click(screen.getByRole('button', { name: /保存系统提示词/ }))
    await waitFor(() => {
      expect(updateCfgSpy).toHaveBeenCalledWith({ systemPrompt: '新的画室人设' })
    })

    fireEvent.click(screen.getByRole('button', { name: '常驻' }))
    await waitFor(() => {
      expect(updateSkillSpy).toHaveBeenCalledWith('quality-checklist', { activation: 'pinned' })
    })
  })

  it('SlashSkillMenu triggers, filters, and selects general skills', () => {
    expect(detectSlashSkillTrigger('/qual', 5)).toEqual({ start: 0, end: 5, query: 'qual' })
    expect(detectSlashSkillTrigger('https://a.com/qual', 18)).toBeNull()

    const general = SAMPLE_SKILLS.filter(s => s.kind === 'general')
    const matched = filterSlashSkills(general, 'qual')
    expect(matched).toHaveLength(1)

    const onSelect = vi.fn()
    render(
      <SlashSkillMenu
        skills={matched}
        activeIndex={0}
        onSelect={onSelect}
        onHoverIndex={() => {}}
      />,
    )
    fireEvent.mouseDown(screen.getByRole('option', { name: /\/quality-checklist/ }))
    expect(onSelect).toHaveBeenCalledWith(general[0])
  })

  it('CreativeModesTab handles 409 import conflict with auto-rename retry', async () => {
    vi.spyOn(api, 'getPromptConfig').mockResolvedValue(BASE_CONFIG)
    vi.spyOn(api, 'listSkills').mockResolvedValue({ skills: SAMPLE_SKILLS })
    const importSpy = vi.spyOn(api, 'importSkill')
      .mockRejectedValueOnce(new ApiError(409, 'ID「my-style」已存在', {
        code: 'already_exists',
        existingId: 'my-style',
        existingTrust: 'user',
        existingKind: 'mode',
        resolvedKind: 'mode',
      }))
      .mockResolvedValueOnce({
        skill: { ...SAMPLE_SKILLS[2]!, id: 'my-style-2' },
        replaced: false,
        renamedFrom: 'my-style',
        importedReferences: 1,
      })

    const { container } = render(<CreativeModesTab />)
    await waitFor(() => {
      expect(screen.getByText('我的水彩')).toBeInTheDocument()
    })

    const fileInput = container.querySelector('input[type="file"]') as HTMLInputElement
    const file = new File(['# demo'], 'my-style.md', { type: 'text/markdown' })
    fireEvent.change(fileInput, { target: { files: [file] } })

    await waitFor(() => {
      expect(screen.getByRole('button', { name: '自动重命名导入' })).toBeInTheDocument()
      expect(screen.getByRole('button', { name: '覆盖自定义项' })).toBeInTheDocument()
    })

    fireEvent.click(screen.getByRole('button', { name: '自动重命名导入' }))
    await waitFor(() => {
      expect(importSpy).toHaveBeenLastCalledWith(file, { kind: 'mode', conflict: 'rename' })
    })
  })

  it('PromptsAndSkillsTab toggles enforceChineseThinking via updatePromptConfig', async () => {
    vi.spyOn(api, 'getPromptConfig').mockResolvedValue(BASE_CONFIG)
    vi.spyOn(api, 'listSkills').mockResolvedValue({ skills: SAMPLE_SKILLS })
    const updateSpy = vi.spyOn(api, 'updatePromptConfig').mockResolvedValue({
      ...BASE_CONFIG,
      enforceChineseThinking: false,
    })

    render(<PromptsAndSkillsTab />)
    const toggle = await screen.findByLabelText('强制思考链使用简体中文') as HTMLInputElement
    expect(toggle.checked).toBe(true)

    fireEvent.click(toggle)
    await waitFor(() => {
      expect(updateSpy).toHaveBeenCalledWith({ enforceChineseThinking: false })
      expect(toggle.checked).toBe(false)
    })
  })

  it('PromptsAndSkillsTab keeps checkbox state and shows error banner if enforceChineseThinking update fails', async () => {
    vi.spyOn(api, 'getPromptConfig').mockResolvedValue(BASE_CONFIG)
    vi.spyOn(api, 'listSkills').mockResolvedValue({ skills: SAMPLE_SKILLS })
    vi.spyOn(api, 'updatePromptConfig').mockRejectedValue(new Error('保存失败'))

    render(<PromptsAndSkillsTab />)
    const toggle = await screen.findByLabelText('强制思考链使用简体中文') as HTMLInputElement
    expect(toggle.checked).toBe(true)

    fireEvent.click(toggle)
    await waitFor(() => {
      expect(screen.getByText('保存失败')).toBeInTheDocument()
      expect(toggle.checked).toBe(true)
    })
  })
})
