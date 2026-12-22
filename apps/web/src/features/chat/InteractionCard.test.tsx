import '@testing-library/jest-dom/vitest'
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { createRef } from 'react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { AskUserInteractionDto, ToolApprovalInteractionDto } from '@atelier/shared'
import { ComposerToolbar } from './ComposerToolbar.js'
import { InteractionCard } from './InteractionCard.js'

afterEach(() => {
  cleanup()
  vi.restoreAllMocks()
})

describe('M7-A InteractionCard & ApprovalMode selector', () => {
  it('handles ask_user single-select, multi-select, custom text, submit, and skip', async () => {
    const onRespond = vi.fn().mockResolvedValue(true)
    const interaction: AskUserInteractionDto = {
      id: 'ask-1',
      kind: 'ask_user',
      conversationId: 'c1',
      callId: 'call-1',
      title: '确认本次创作偏好',
      questions: [
        {
          id: 'ratio',
          question: '画幅比例',
          options: [
            { label: '竖屏 2:3', recommended: true },
            { label: '横屏 16:9' },
          ],
        },
        {
          id: 'tags',
          question: '附加氛围',
          multiSelect: true,
          options: [
            { label: '柔光' },
            { label: '雨夜霓虹' },
          ],
        },
      ],
      createdAt: '2026-12-22T00:00:00Z',
    }

    render(<InteractionCard interaction={interaction} onRespond={onRespond} />)
    const submitBtn = screen.getByRole('button', { name: '提交选择' })
    expect(submitBtn).toBeDisabled()

    fireEvent.click(screen.getByRole('button', { name: /竖屏 2:3/ }))
    fireEvent.click(screen.getByRole('button', { name: '柔光' }))
    fireEvent.click(screen.getByRole('button', { name: '雨夜霓虹' }))
    fireEvent.change(screen.getByLabelText('画幅比例 自定义补充'), { target: { value: '电影感构图' } })
    expect(submitBtn).toBeEnabled()

    await act(async () => {
      fireEvent.click(submitBtn)
      await Promise.resolve()
    })

    expect(onRespond).toHaveBeenCalledWith('ask-1', {
      kind: 'ask_user',
      cancelled: false,
      answers: {
        ratio: { selected: ['竖屏 2:3'], customText: '电影感构图' },
        tags: { selected: ['柔光', '雨夜霓虹'] },
      },
    }, 'c1')
  })

  it('handles tool_approval JSON editing validation, approve with editedArgs, and reject with reason', async () => {
    const onRespond = vi.fn().mockResolvedValue(true)
    const interaction: ToolApprovalInteractionDto = {
      id: 'app-1',
      kind: 'tool_approval',
      conversationId: 'c1',
      callId: 'call-2',
      toolName: 'comfyui_run_batch',
      riskLevel: 'high',
      reason: '批量生图任务（高算力消耗）',
      summary: '批量运行工作流 t2i · 4 组变体',
      args: { workflowId: 't2i', count: 4 },
      createdAt: '2026-12-22T00:00:00Z',
    }

    render(<InteractionCard interaction={interaction} onRespond={onRespond} />)
    fireEvent.click(screen.getByRole('button', { name: /查看 \/ 修改参数 JSON/ }))

    const editor = screen.getByLabelText('编辑工具参数 JSON')
    // Invalid JSON disables approve and shows alert
    fireEvent.change(editor, { target: { value: '{ invalid' } })
    expect(screen.getByRole('alert')).toHaveTextContent('JSON 语法错误')
    expect(screen.getByRole('button', { name: /批准/ })).toBeDisabled()

    // Valid edited JSON enables approve and submits editedArgs
    fireEvent.change(editor, { target: { value: '{"workflowId":"t2i","count":2}' } })
    const approveBtn = screen.getByRole('button', { name: '批准并应用修改' })
    expect(approveBtn).toBeEnabled()

    await act(async () => {
      fireEvent.click(approveBtn)
      await Promise.resolve()
    })
    expect(onRespond).toHaveBeenCalledWith('app-1', {
      kind: 'tool_approval',
      decision: 'approve',
      editedArgs: { workflowId: 't2i', count: 2 },
    }, 'c1')

    // Reject with reason
    fireEvent.change(screen.getByLabelText('拒绝原因'), { target: { value: '云端太贵先换本地' } })
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: '拒绝' }))
      await Promise.resolve()
    })
    expect(onRespond).toHaveBeenLastCalledWith('app-1', {
      kind: 'tool_approval',
      decision: 'reject',
      reason: '云端太贵先换本地',
    }, 'c1')
  })

  it('switches approvalMode in ComposerToolbar', () => {
    const onApprovalModeChange = vi.fn()
    render(
      <ComposerToolbar
        fileRef={createRef<HTMLInputElement | null>()}
        uploading={false}
        isStreaming={false}
        hasAnyContent={false}
        models={[]}
        approvalMode="expensive_only"
        onFilesSelected={() => {}}
        onApprovalModeChange={onApprovalModeChange}
        onSubmit={() => {}}
        onStop={() => {}}
      />,
    )

    const select = screen.getByLabelText('审批模式')
    expect(select).toHaveValue('expensive_only')
    fireEvent.change(select, { target: { value: 'strict' } })
    expect(onApprovalModeChange).toHaveBeenCalledWith('strict')
  })

  it('renders rememberForSession button for scoped approvals and hides it for budgetGuardrail', async () => {
    const onRespond = vi.fn().mockResolvedValue(true)
    const scopedInteraction: ToolApprovalInteractionDto = {
      id: 'app-scope',
      kind: 'tool_approval',
      conversationId: 'c1',
      callId: 'call-s1',
      toolName: 'comfyui_run_batch',
      riskLevel: 'high',
      reason: '批量生图任务',
      summary: '批量运行 4 组',
      args: { workflowId: 't2i', count: 4 },
      scopeKey: 'comfyui_run_batch:local',
      scopeLabel: '本机 · comfyui_run_batch',
      createdAt: '2026-12-22T00:00:00Z',
    }

    const { rerender } = render(<InteractionCard interaction={scopedInteraction} onRespond={onRespond} />)
    const rememberBtn = screen.getByRole('button', { name: '本会话始终允许' })
    await act(async () => {
      fireEvent.click(rememberBtn)
      await Promise.resolve()
    })
    expect(onRespond).toHaveBeenCalledWith('app-scope', {
      kind: 'tool_approval',
      decision: 'approve',
      rememberForSession: true,
    }, 'c1')

    rerender(
      <InteractionCard
        interaction={{ ...scopedInteraction, id: 'app-budget', budgetGuardrail: true }}
        onRespond={onRespond}
      />,
    )
    expect(screen.getByText('超出预算护栏')).toBeInTheDocument()
    expect(screen.getByText(/已触发预算护栏/)).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: '本会话始终允许' })).not.toBeInTheDocument()
  })

  it('disables rememberForSession on invalid JSON, sends editedArgs+rememberForSession, and guards double-click', async () => {
    let resolveRespond!: (ok: boolean) => void
    const onRespond = vi.fn().mockImplementation(
      () => new Promise<boolean>(resolve => { resolveRespond = resolve }),
    )
    const interaction: ToolApprovalInteractionDto = {
      id: 'app-edit-scope',
      kind: 'tool_approval',
      conversationId: 'c1',
      callId: 'call-es',
      toolName: 'comfyui_run_batch',
      riskLevel: 'high',
      reason: '批量生图任务',
      summary: '批量运行 4 组',
      args: { workflowId: 't2i', count: 4 },
      scopeKey: 'comfyui_run_batch@local',
      scopeLabel: '本会话始终允许：本机 comfyui_run_batch',
      createdAt: '2026-12-22T00:00:00Z',
    }

    render(<InteractionCard interaction={interaction} onRespond={onRespond} />)
    expect(screen.getByText('本会话始终允许：本机 comfyui_run_batch')).toBeInTheDocument()

    fireEvent.click(screen.getByRole('button', { name: /查看 \/ 修改参数 JSON/ }))
    const editor = screen.getByLabelText('编辑工具参数 JSON')
    fireEvent.change(editor, { target: { value: '{ broken' } })
    expect(editor).toHaveAttribute('aria-invalid', 'true')
    expect(screen.getByRole('button', { name: '本会话始终允许' })).toBeDisabled()

    fireEvent.change(editor, { target: { value: '{"workflowId":"t2i","count":2}' } })
    const rememberEditBtn = screen.getByRole('button', { name: '应用修改并本会话允许' })
    expect(rememberEditBtn).toBeEnabled()

    // Rapid double click triggers onRespond only once
    fireEvent.click(rememberEditBtn)
    fireEvent.click(rememberEditBtn)
    expect(onRespond).toHaveBeenCalledTimes(1)
    expect(onRespond).toHaveBeenCalledWith('app-edit-scope', {
      kind: 'tool_approval',
      decision: 'approve',
      rememberForSession: true,
      editedArgs: { workflowId: 't2i', count: 2 },
    }, 'c1')

    await act(async () => {
      resolveRespond(true)
      await Promise.resolve()
    })
  })
})
