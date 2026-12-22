import '@testing-library/jest-dom/vitest'
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { ContextCompactionSummary, MessageDto } from '@atelier/shared'
import { ChatTimeline } from './ChatTimeline.js'
import { Composer } from './Composer.js'
import { UserMessageBubble } from './UserMessageBubble.js'

afterEach(() => {
  cleanup()
  vi.restoreAllMocks()
})

const USER_MSG: MessageDto = {
  id: 'u-1',
  conversationId: 'c-1',
  role: 'user',
  parts: [{ type: 'text', text: '画一个雨夜霓虹少女' }],
  createdAt: '2026-12-22T00:00:00.000Z',
}

const ASSISTANT_MSG: MessageDto = {
  id: 'a-1',
  conversationId: 'c-1',
  role: 'assistant',
  parts: [{ type: 'text', text: '已为你提交草图' }],
  tokenUsage: { promptTokens: 12500, completionTokens: 400, totalTokens: 12900 },
  createdAt: '2026-12-22T00:00:05.000Z',
}

describe('M6-B Conversation Actions & Context UI', () => {
  it('UserMessageBubble supports inline edit & resend, retry, and fork actions', () => {
    const onEditResend = vi.fn()
    const onRegenerate = vi.fn()
    const onFork = vi.fn()

    render(
      <UserMessageBubble
        message={USER_MSG}
        onEditResend={onEditResend}
        onRegenerate={onRegenerate}
        onFork={onFork}
      />,
    )

    fireEvent.click(screen.getByRole('button', { name: '重试此轮' }))
    expect(onRegenerate).toHaveBeenCalledWith('u-1')

    fireEvent.click(screen.getByRole('button', { name: '从此分叉' }))
    expect(onFork).toHaveBeenCalledWith('u-1')

    fireEvent.click(screen.getByRole('button', { name: '编辑重发' }))
    const editor = screen.getByLabelText('编辑消息内容') as HTMLTextAreaElement
    expect(editor.value).toBe('画一个雨夜霓虹少女')
    fireEvent.change(editor, { target: { value: '画一个晴空海边少女' } })
    fireEvent.click(screen.getByRole('button', { name: /保存重发/ }))
    expect(onEditResend).toHaveBeenCalledWith('u-1', '画一个晴空海边少女')
  })

  it('ChatTimeline renders collapsible compactSummary banner and assistant regenerate/fork actions', () => {
    Element.prototype.scrollIntoView = vi.fn()
    const summary: ContextCompactionSummary = {
      upToSeq: 4,
      compactedMessageCount: 4,
      summary: '### 创作目标与核心主题\n- 赛璐璐银发少女',
      createdAt: '2026-12-22T00:00:00.000Z',
    }
    const onRegenerate = vi.fn()
    const onFork = vi.fn()

    render(
      <ChatTimeline
        messages={[USER_MSG, ASSISTANT_MSG]}
        runsByPromptId={new Map()}
        streamingText=""
        streamingReasoning=""
        activeToolCalls={[]}
        isStreaming={false}
        compactSummary={summary}
        onOpenLightbox={vi.fn()}
        onRerun={vi.fn()}
        onStarToggle={vi.fn()}
        onSuggestionClick={vi.fn()}
        onRegenerate={onRegenerate}
        onFork={onFork}
      />,
    )

    const bannerBtn = screen.getByRole('button', { name: /已通过 LLM 结构化压缩前 4 条历史消息/ })
    expect(screen.queryByText(/赛璐璐银发少女/)).not.toBeInTheDocument()
    fireEvent.click(bannerBtn)
    expect(screen.getByText(/赛璐璐银发少女/)).toBeInTheDocument()

    fireEvent.click(screen.getByRole('button', { name: '重新生成' }))
    expect(onRegenerate).toHaveBeenCalled()

    const forkButtons = screen.getAllByRole('button', { name: '从此分叉' })
    fireEvent.click(forkButtons[forkButtons.length - 1]!)
    expect(onFork).toHaveBeenCalledWith('a-1')
  })

  it('Composer renders context token pill and manual compact button', () => {
    const onCompactContext = vi.fn()
    render(
      <Composer
        isStreaming={false}
        onSend={vi.fn()}
        onStop={vi.fn()}
        contextInfo={{
          latestPromptTokens: 18400,
          totalTokens: 24000,
          messageCount: 6,
          compactedCount: 2,
          canCompact: true,
        }}
        onCompactContext={onCompactContext}
      />,
    )

    expect(screen.getByText(/18\.4k tok/)).toBeInTheDocument()
    expect(screen.getByText(/压缩 2/)).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: '压缩上下文' }))
    expect(onCompactContext).toHaveBeenCalledTimes(1)
  })
})
