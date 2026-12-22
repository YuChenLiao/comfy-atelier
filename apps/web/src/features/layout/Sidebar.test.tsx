import '@testing-library/jest-dom/vitest'
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { ConversationDto } from '@atelier/shared'
import { Sidebar } from './Sidebar.js'

afterEach(() => {
  cleanup()
  vi.restoreAllMocks()
})

const CONVS: ConversationDto[] = [
  {
    id: 'c-1',
    title: '白发少女精修',
    provider: 'deepseek',
    model: 'deepseek-chat',
    modeId: 'free',
    modeName: '自由创作',
    contextEpoch: 0,
    pinned: false,
    createdAt: '2026-12-20T00:00:00Z',
    updatedAt: '2026-12-21T00:00:00Z',
  },
  {
    id: 'c-2',
    title: '赛博朋克雨夜',
    provider: 'gemini',
    model: 'gemini-4',
    modeId: 'portrait',
    modeName: '人像摄影',
    contextEpoch: 0,
    pinned: true,
    createdAt: '2026-12-19T00:00:00Z',
    updatedAt: '2026-12-20T00:00:00Z',
  },
]

describe('Sidebar search, pin, and inline rename', () => {
  it('renders pinned conversations in pinned section and filters by search query', () => {
    const onTogglePin = vi.fn()
    render(
      <Sidebar
        conversations={CONVS}
        activeId="c-1"
        onSelect={() => {}}
        onCreate={() => {}}
        onDelete={() => {}}
        onTogglePin={onTogglePin}
        onOpenSettings={() => {}}
      />,
    )

    expect(screen.getByText('已置顶')).toBeInTheDocument()
    expect(screen.getByText('全部对话')).toBeInTheDocument()

    // Toggle pin on c-2
    fireEvent.click(screen.getByRole('button', { name: '取消置顶' }))
    expect(onTogglePin).toHaveBeenCalledWith('c-2', false)

    // Search filters list
    const search = screen.getByLabelText('搜索对话')
    fireEvent.change(search, { target: { value: '赛博' } })
    expect(screen.getByText('赛博朋克雨夜')).toBeInTheDocument()
    expect(screen.queryByText('白发少女精修')).not.toBeInTheDocument()

    // No matches shows empty state and clear button
    fireEvent.change(search, { target: { value: '不存在的标题' } })
    expect(screen.getByText('未找到匹配的对话')).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: '清空搜索条件' }))
    expect(screen.getByText('白发少女精修')).toBeInTheDocument()
  })

  it('supports inline rename via button & double-click with Enter save and Escape cancel', () => {
    const onRename = vi.fn().mockResolvedValue(true)
    render(
      <Sidebar
        conversations={[CONVS[0]!]}
        activeId="c-1"
        onSelect={() => {}}
        onCreate={() => {}}
        onDelete={() => {}}
        onRename={onRename}
        onOpenSettings={() => {}}
      />,
    )

    // Start rename via button, then Escape cancels without calling onRename
    fireEvent.click(screen.getByRole('button', { name: '重命名对话' }))
    const input1 = screen.getByLabelText('编辑对话标题')
    fireEvent.change(input1, { target: { value: '临时改动' } })
    fireEvent.keyDown(input1, { key: 'Escape' })
    expect(onRename).not.toHaveBeenCalled()
    expect(screen.queryByLabelText('编辑对话标题')).not.toBeInTheDocument()

    // Double-click title -> Enter + immediate blur commits only once (no double-submit)
    fireEvent.doubleClick(screen.getByText('白发少女精修'))
    const input2 = screen.getByLabelText('编辑对话标题')
    fireEvent.change(input2, { target: { value: '  新标题名称  ' } })
    fireEvent.keyDown(input2, { key: 'Enter' })
    fireEvent.blur(input2)
    expect(onRename).toHaveBeenCalledTimes(1)
    expect(onRename).toHaveBeenCalledWith('c-1', '新标题名称')
  })
})
