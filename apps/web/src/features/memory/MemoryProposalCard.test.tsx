import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { ApproveMemoryProposalInput, MemoryProposalDto, ToolResultPart } from '@atelier/shared'
import { ApiError } from '../../api/client.js'
import { extractMemoryProposalFromToolResult } from '../chat/index.js'
import { extractSmartTagsFromPrompt } from '../materials/index.js'
import { MemoryProposalCard, parseMemoryProposalToolResult } from './index.js'

afterEach(() => {
  cleanup()
})

const WF_PROPOSAL: MemoryProposalDto = {
  id: 'prop-wf-1',
  conversationId: 'conv-1',
  targetType: 'workflow_skill',
  status: 'pending',
  title: '沉淀工作流经验：赛璐璐生图',
  rationale: '本次测试收敛出最佳 CFG 与步数',
  payload: {
    targetType: 'workflow_skill',
    workflowId: 'wf_cel',
    workflowTitle: '赛璐璐生图',
    mode: 'append',
    content: '## 调参经验\nCFG 3.5，30 步效果最稳',
    baseSkillHash: 'hash-1',
    existingPreview: '# 原有经验尾部',
  },
  appliedResult: null,
  error: null,
  createdAt: '2026-12-22T00:00:00.000Z',
  updatedAt: '2026-12-22T00:00:00.000Z',
  resolvedAt: null,
}

const REF_PROPOSAL: MemoryProposalDto = {
  id: 'prop-ref-1',
  conversationId: 'conv-1',
  targetType: 'skill_reference',
  status: 'pending',
  title: '新增参考文档：OC 企划 / references/lighting.md',
  rationale: '总结夜景打光词表',
  payload: {
    targetType: 'skill_reference',
    skillId: 'mode-oc',
    skillName: 'OC 企划',
    skillKind: 'mode',
    referencePath: 'references/lighting.md',
    referenceDescription: '夜景打光词表',
    content: '# 夜景打光\nrim light, neon reflection',
    existedBefore: false,
  },
  appliedResult: null,
  error: null,
  createdAt: '2026-12-22T00:00:00.000Z',
  updatedAt: '2026-12-22T00:00:00.000Z',
  resolvedAt: null,
}

const MAT_PROPOSAL: MemoryProposalDto = {
  id: 'prop-mat-1',
  conversationId: 'conv-1',
  targetType: 'personal_material',
  status: 'pending',
  title: '沉淀个人素材：白发少女 OC',
  rationale: '角色定稿',
  payload: {
    targetType: 'personal_material',
    assetId: 'asset-1',
    name: '白发少女 OC',
    role: 'character',
    taxonomy: ['原创角色', 'OC'],
    tags: ['white hair', 'red eyes'],
    prompt: '1girl, white hair, red eyes, school uniform',
    negativePrompt: 'bad hands',
    description: '主角团一号角色',
    duplicateNameWarning: '个人素材库中已存在同名条目',
  },
  appliedResult: null,
  error: null,
  createdAt: '2026-12-22T00:00:00.000Z',
  updatedAt: '2026-12-22T00:00:00.000Z',
  resolvedAt: null,
}

describe('MemoryProposalCard', () => {
  it('renders workflow_skill card, supports inline editing before approval, and handles 409 forceOverwrite', async () => {
    const onApprove = vi.fn<(id: string, input: ApproveMemoryProposalInput) => Promise<void>>()
      .mockRejectedValueOnce(new ApiError(409, '工作流 Skill 在提案创建后已变更', {
        error: 'skill_hash_mismatch',
        currentSkillPreview: '# 远端最新 Skill 内容',
      }))
      .mockResolvedValueOnce(undefined)
    const onReject = vi.fn<(id: string) => Promise<void>>().mockResolvedValue(undefined)

    render(<MemoryProposalCard proposal={WF_PROPOSAL} onApprove={onApprove} onReject={onReject} />)

    expect(screen.getByText('沉淀工作流经验：赛璐璐生图')).toBeTruthy()
    expect(screen.getByText('工作流调参经验')).toBeTruthy()

    // Inline edit
    fireEvent.click(screen.getByRole('button', { name: /编辑后再确认/ }))
    const textarea = screen.getByLabelText('编辑工作流经验内容')
    fireEvent.change(textarea, { target: { value: '## 修改后的经验\nCFG 3.0' } })

    // Approve -> triggers 409 conflict
    fireEvent.click(screen.getByRole('button', { name: '确认写入' }))
    await waitFor(() => expect(screen.getByText('工作流 Skill 在提案创建后已变更')).toBeTruthy())
    expect(screen.getByText('# 远端最新 Skill 内容')).toBeTruthy()
    expect(onApprove).toHaveBeenNthCalledWith(1, 'prop-wf-1', {
      content: '## 修改后的经验\nCFG 3.0',
      mode: 'append',
    })

    // Click force overwrite
    fireEvent.click(screen.getByRole('button', { name: '强制覆盖写入' }))
    await waitFor(() => expect(onApprove).toHaveBeenCalledTimes(2))
    expect(onApprove).toHaveBeenNthCalledWith(2, 'prop-wf-1', {
      content: '## 修改后的经验\nCFG 3.0',
      mode: 'append',
      forceOverwrite: true,
    })
  })

  it('renders skill_reference and personal_material cards and handles reject', async () => {
    const onApprove = vi.fn<(id: string, input: ApproveMemoryProposalInput) => Promise<void>>().mockResolvedValue(undefined)
    const onReject = vi.fn<(id: string) => Promise<void>>().mockResolvedValue(undefined)

    const { rerender } = render(
      <MemoryProposalCard proposal={REF_PROPOSAL} onApprove={onApprove} onReject={onReject} />,
    )
    expect(screen.getByText('技能参考文档')).toBeTruthy()
    expect(screen.getByText('references/lighting.md')).toBeTruthy()

    rerender(<MemoryProposalCard proposal={MAT_PROPOSAL} onApprove={onApprove} onReject={onReject} />)
    expect(screen.getByText('个人素材 / OC')).toBeTruthy()
    expect(screen.getByText('白发少女 OC')).toBeTruthy()
    expect(screen.getByText('个人素材库中已存在同名条目')).toBeTruthy()

    fireEvent.click(screen.getByRole('button', { name: '忽略' }))
    await waitFor(() => expect(onReject).toHaveBeenCalledWith('prop-mat-1'))
  })

  it('shows edited draft in preview after toggling "完成编辑预览", supports revert, en/adult edit, isSnapshot guard, and terminal state cleanup', async () => {
    const onApprove = vi.fn<(id: string, input: ApproveMemoryProposalInput) => Promise<void>>().mockResolvedValue(undefined)
    const onReject = vi.fn<(id: string) => Promise<void>>().mockResolvedValue(undefined)

    const { rerender } = render(
      <MemoryProposalCard proposal={MAT_PROPOSAL} onApprove={onApprove} onReject={onReject} />,
    )

    // Edit en & adult, collapse editor back to preview
    fireEvent.click(screen.getByRole('button', { name: /编辑后再确认/ }))
    fireEvent.change(screen.getByLabelText('编辑素材名称'), { target: { value: '银发红瞳 OC' } })
    fireEvent.change(screen.getByLabelText('编辑英文名'), { target: { value: 'SilverGirl' } })
    fireEvent.click(screen.getByLabelText('标记为成人向'))
    fireEvent.click(screen.getByRole('button', { name: /完成编辑预览/ }))

    // Preview must reflect edited draft & show 已修改 badge
    expect(screen.getByText('已修改')).toBeTruthy()
    expect(screen.getByText('银发红瞳 OC')).toBeTruthy()
    expect(screen.getByText('SilverGirl')).toBeTruthy()
    expect(screen.getByText('成人向')).toBeTruthy()

    // Revert button restores original payload
    fireEvent.click(screen.getByRole('button', { name: '还原' }))
    expect(screen.getByText('白发少女 OC')).toBeTruthy()
    expect(screen.queryByText('已修改')).toBeNull()

    // isSnapshot disables controls
    rerender(<MemoryProposalCard proposal={MAT_PROPOSAL} isSnapshot onApprove={onApprove} onReject={onReject} />)
    expect((screen.getByRole('button', { name: '确认写入' }) as HTMLButtonElement).disabled).toBe(true)
    expect((screen.getByRole('button', { name: '忽略' }) as HTMLButtonElement).disabled).toBe(true)

    // Terminal applied state hides action buttons and shows appliedResult.message
    rerender(
      <MemoryProposalCard
        proposal={{
          ...MAT_PROPOSAL,
          status: 'applied',
          appliedResult: { materialId: 'm1', materialRef: 'personal:m1', message: '已保存为个人素材' },
        }}
        onApprove={onApprove}
        onReject={onReject}
      />,
    )
    expect(screen.queryByRole('button', { name: '确认写入' })).toBeNull()
    expect(screen.getByText('已保存为个人素材')).toBeTruthy()
  })
})

describe('memory proposal parsers & extractSmartTagsFromPrompt', () => {
  it('parses tool_result and enforces conversationId match', () => {
    const part: ToolResultPart = {
      type: 'tool_result',
      callId: 'c1',
      name: 'atelier_propose_memory_update',
      result: { ok: true, proposalId: WF_PROPOSAL.id, proposal: WF_PROPOSAL },
    }
    expect(parseMemoryProposalToolResult(part)?.proposalId).toBe('prop-wf-1')
    expect(extractMemoryProposalFromToolResult(part.name, part.result, 'conv-1')?.id).toBe('prop-wf-1')
    expect(extractMemoryProposalFromToolResult(part.name, part.result, 'other-conv')).toBeNull()
  })

  it('strips LoRA syntax, escaped parens, weights, quality stopwords, deduplicates, and reserves slot for workflowId', () => {
    const prompt = 'masterpiece, best quality, score_9, <lora:cel_v2:0.75>, hatsune_miku_\\(vocaloid\\), (white_hair:1.2), red eyes, WHITE HAIR, [school uniform], blue sky, starry night, absurdres'
    const tags = extractSmartTagsFromPrompt(prompt, { workflowId: 'wf_cel', maxTags: 5 })
    expect(tags).toEqual(['hatsune miku vocaloid', 'white hair', 'red eyes', 'school uniform', 'wf_cel'])
  })
})
