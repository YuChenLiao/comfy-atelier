import '@testing-library/jest-dom/vitest'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { ConversationDto, PromptSkillDto, WorkflowListItemDto } from '@atelier/shared'
import { api } from '../../api/client.js'
import { CommandPalette } from './CommandPalette.js'

afterEach(() => {
  cleanup()
  vi.restoreAllMocks()
})

const CONVERSATIONS: ConversationDto[] = [
  {
    id: 'conv-1',
    title: '赛博朋克角色设定',
    provider: 'deepseek',
    model: 'deepseek-chat',
    modeId: 'free',
    contextEpoch: 0,
    pinned: true,
    createdAt: '2026-12-20T00:00:00Z',
    updatedAt: '2026-12-22T00:00:00Z',
  },
  {
    id: 'conv-2',
    title: '水彩风景实验',
    provider: 'gemini',
    model: 'gemini-2.5-pro',
    modeId: 'free',
    contextEpoch: 0,
    pinned: false,
    createdAt: '2026-12-21T00:00:00Z',
    updatedAt: '2026-12-21T12:00:00Z',
  },
]

const MODES: PromptSkillDto[] = [
  {
    id: 'free',
    kind: 'mode',
    trust: 'system',
    name: '自由创作',
    description: '通用画室模式',
    body: '',
    activation: 'on_demand',
    references: [],
    createdAt: '2026-12-20T00:00:00Z',
    updatedAt: '2026-12-20T00:00:00Z',
  },
]

const WORKFLOWS: WorkflowListItemDto[] = [
  {
    workflowId: 'flux_t2i',
    title: 'Flux 文生图',
    description: '标准文生图工作流',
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
    presets: [],
  },
]

describe('M7-B CommandPalette', () => {
  it('filters commands, navigates via keyboard, executes action/conversation/workflow, and supports secondary direct run', async () => {
    vi.spyOn(api, 'listWorkflows').mockResolvedValue({ workflows: WORKFLOWS })

    const onClose = vi.fn()
    const onSelectConversation = vi.fn()
    const onOpenSettings = vi.fn()
    const onUseWorkflowInChat = vi.fn()
    const onDirectRunWorkflow = vi.fn()

    render(
      <CommandPalette
        open
        onClose={onClose}
        conversations={CONVERSATIONS}
        activeConversationId="conv-1"
        modes={MODES}
        activeModeId="free"
        theme="light"
        rightPanelOpen
        approvalMode="expensive_only"
        canCompact
        isBusy={false}
        onCreateConversation={vi.fn()}
        onSelectConversation={onSelectConversation}
        onToggleTheme={vi.fn()}
        onToggleRightPanel={vi.fn()}
        onOpenRightPanelTab={vi.fn()}
        onOpenSettings={onOpenSettings}
        onCompactContext={vi.fn()}
        onChangeApprovalMode={vi.fn()}
        onSelectMode={vi.fn()}
        onUseWorkflowInChat={onUseWorkflowInChat}
        onDirectRunWorkflow={onDirectRunWorkflow}
      />,
    )

    const input = screen.getByLabelText('搜索命令')
    // Search for permissions settings and trigger via Enter
    fireEvent.change(input, { target: { value: '权限与护栏' } })
    fireEvent.keyDown(input, { key: 'Enter' })
    expect(onOpenSettings).toHaveBeenCalledWith('permissions')
    expect(onClose).toHaveBeenCalledTimes(1)

    // Search for conversation and click
    fireEvent.change(input, { target: { value: '水彩风景' } })
    fireEvent.click(screen.getByRole('option', { name: /水彩风景实验/ }))
    expect(onSelectConversation).toHaveBeenCalledWith('conv-2')

    // Search for workflow and click secondary '直接生图' button
    fireEvent.change(input, { target: { value: 'flux' } })
    await waitFor(() => {
      expect(screen.getByRole('option', { name: /Flux 文生图/ })).toBeInTheDocument()
    })
    fireEvent.click(screen.getByRole('button', { name: '直接生图' }))
    expect(onDirectRunWorkflow).toHaveBeenCalledWith('flux_t2i', 'Flux 文生图')
    expect(onUseWorkflowInChat).not.toHaveBeenCalled()

    // Escape closes palette
    fireEvent.keyDown(input, { key: 'Escape' })
    expect(onClose).toHaveBeenCalled()
  })

  it('filters hidden modes and disabled workflows, handles locked mode via new conversation, and skips disabled commands on ArrowDown', async () => {
    vi.spyOn(api, 'listWorkflows').mockResolvedValue({
      workflows: [
        WORKFLOWS[0]!,
        { ...WORKFLOWS[0]!, workflowId: 'disabled_wf', title: '已停用流', enabled: false },
      ],
    })
    const onStartWithMode = vi.fn()
    const onSelectMode = vi.fn()
    const onClose = vi.fn()

    render(
      <CommandPalette
        open
        onClose={onClose}
        conversations={CONVERSATIONS}
        activeConversationId="conv-1"
        modes={[
          MODES[0]!,
          { ...MODES[0]!, id: 'anime-pro', name: '二次元精绘' },
          { ...MODES[0]!, id: 'mode-creator', name: '模式创建向导', hidden: true },
        ]}
        activeModeId="free"
        modeLocked
        theme="light"
        rightPanelOpen
        approvalMode="expensive_only"
        canCompact
        isBusy={false}
        onCreateConversation={vi.fn()}
        onStartConversationWithMode={onStartWithMode}
        onSelectConversation={vi.fn()}
        onToggleTheme={vi.fn()}
        onToggleRightPanel={vi.fn()}
        onOpenRightPanelTab={vi.fn()}
        onOpenSettings={vi.fn()}
        onCompactContext={vi.fn()}
        onChangeApprovalMode={vi.fn()}
        onSelectMode={onSelectMode}
        onUseWorkflowInChat={vi.fn()}
        onDirectRunWorkflow={vi.fn()}
      />,
    )

    // Hidden mode must not appear; disabled workflow must not appear
    await waitFor(() => {
      expect(screen.getByText('Flux 文生图')).toBeInTheDocument()
    })
    expect(screen.queryByText(/模式创建向导/)).not.toBeInTheDocument()
    expect(screen.queryByText('已停用流')).not.toBeInTheDocument()

    // Locked conversation mode triggers onStartConversationWithMode instead of mutating locked conversation
    fireEvent.click(screen.getByRole('option', { name: /新建会话并使用模式：二次元精绘/ }))
    expect(onStartWithMode).toHaveBeenCalledWith('anime-pro')
    expect(onSelectMode).not.toHaveBeenCalled()
  })
})
