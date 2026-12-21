import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { ApproveMemoryProposalInput, MemoryProposalDto } from '@atelier/shared'
import { ApiError } from '../../api/client.js'
import { extractSmartTagsFromPrompt } from '../materials/index.js'
import { MemoryProposalCard } from './MemoryProposalCard.js'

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
})

describe('extractSmartTagsFromPrompt', () => {
  it('strips LoRA syntax, weights, quality stopwords, deduplicates, and appends workflowId', () => {
    const prompt = 'masterpiece, best quality, score_9, <lora:cel_v2:0.75>, (white_hair:1.2), red eyes, WHITE HAIR, [school uniform], absurdres'
    const tags = extractSmartTagsFromPrompt(prompt, { workflowId: 'wf_cel', maxTags: 6 })
    expect(tags).toEqual(['white hair', 'red eyes', 'school uniform', 'wf_cel'])
  })
})
