import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { AdvancePipelineInput, PipelineRunDto, WorkflowListItemDto } from '@atelier/shared'
import { PipelineCard } from './PipelineCard.js'

afterEach(() => {
  cleanup()
})

const WORKFLOWS: WorkflowListItemDto[] = [
  {
    workflowId: 'upscale_2x',
    title: '2x 高清超分',
    description: '',
    undescribed: false,
    hasSkill: false,
    model: '4x-UltraSharp',
    modelKind: 'upscaler',
    otherModels: [],
    inputKinds: ['image'],
    inputCount: 2,
    imageSlots: ['input_image'],
    audioSlots: [],
    basicCount: 2,
    outputs: [{ kind: 'image', count: 1 }],
    nodes: 4,
    workflowHash: 'h1',
    enabled: true,
    presets: [],
  },
]

const SAMPLE_PIPELINE: PipelineRunDto = {
  id: 'pipe-1',
  conversationId: 'conv-1',
  title: '雨夜少女 · 4张草图流水线',
  status: 'awaiting_pick',
  pickMode: 'manual',
  draftWorkflowId: 't2i_draft',
  draftCount: 2,
  draftVars: { prompt: '1girl, rain' },
  draftPromptIds: ['p-1', 'p-2'],
  candidates: [
    { promptId: 'p-1', artifactIndex: 0, path: '/tmp/d1.png', width: 512, height: 512, seed: '101', vlmScore: 7.5 },
    { promptId: 'p-2', artifactIndex: 0, path: '/tmp/d2.png', width: 512, height: 512, seed: '202', vlmScore: 8.8, vlmSummary: '光影层次极佳' },
  ],
  pickedPromptId: null,
  pickedArtifactIndex: null,
  pickedAssetId: null,
  pickedPath: null,
  refine: { mode: 'deterministic', workflowId: 'upscale_2x' },
  refinePromptId: null,
  refineArtifacts: [],
  error: null,
  createdAt: '2026-12-22T00:00:00.000Z',
  updatedAt: '2026-12-22T00:00:00.000Z',
  finishedAt: null,
}

describe('PipelineCard', () => {
  it('renders 3-step stepper, defaults to highest-scored candidate, supports switching refine modes and cancelling', async () => {
    const onAdvance = vi.fn<(id: string, input: AdvancePipelineInput) => Promise<void>>().mockResolvedValue(undefined)
    const onCancel = vi.fn<(id: string) => Promise<void>>().mockResolvedValue(undefined)

    render(
      <PipelineCard
        pipeline={SAMPLE_PIPELINE}
        workflows={WORKFLOWS}
        runsByPromptId={new Map()}
        onAdvance={onAdvance}
        onCancel={onCancel}
      />,
    )

    expect(screen.getByText('雨夜少女 · 4张草图流水线')).toBeTruthy()
    expect(screen.getByText(/① 抽样 Draft \(2\/2\)/)).toBeTruthy()
    expect(screen.getByText('8.8 分')).toBeTruthy()

    // Click candidate #1 and submit in deterministic mode
    fireEvent.click(screen.getByAltText('候选图 #1'))
    fireEvent.click(screen.getByRole('button', { name: /精修选中图/ }))
    await waitFor(() => expect(onAdvance).toHaveBeenCalledTimes(1))
    expect(onAdvance).toHaveBeenLastCalledWith('pipe-1', {
      promptId: 'p-1',
      artifactIndex: 0,
      refineMode: 'deterministic',
      refineWorkflowId: 'upscale_2x',
    })

    // Switch to Agent refine mode, enter instruction, and submit
    fireEvent.click(screen.getByRole('button', { name: /交由 Agent 决策精修/ }))
    fireEvent.change(screen.getByPlaceholderText(/补充精修要求/), { target: { value: '提亮眼神光再 2x 超分' } })
    fireEvent.click(screen.getByRole('button', { name: /发给 Agent 精修/ }))
    await waitFor(() => expect(onAdvance).toHaveBeenCalledTimes(2))
    expect(onAdvance).toHaveBeenLastCalledWith('pipe-1', {
      promptId: 'p-1',
      artifactIndex: 0,
      refineMode: 'agent',
      instruction: '提亮眼神光再 2x 超分',
    })

    // Cancel pipeline
    fireEvent.click(screen.getByRole('button', { name: '取消流水线' }))
    await waitFor(() => expect(onCancel).toHaveBeenCalledWith('pipe-1'))
  })

  it('auto-selects highest VLM candidate after scoring->awaiting_pick, excludes T2I workflows, and surfaces cancel errors inline', async () => {
    const onAdvance = vi.fn<(id: string, input: AdvancePipelineInput) => Promise<void>>().mockResolvedValue(undefined)
    const onCancel = vi.fn<(id: string) => Promise<void>>().mockRejectedValue(new Error('网络中断'))
    const t2iOnly: WorkflowListItemDto[] = [
      { ...WORKFLOWS[0]!, workflowId: 't2i_only', title: '纯文生图', imageSlots: [] },
    ]
    const scoringPipe: PipelineRunDto = {
      ...SAMPLE_PIPELINE,
      status: 'scoring',
      candidates: [
        { promptId: 'p-1', artifactIndex: 0, path: '/tmp/d1.png', width: 512, height: 512 },
        { promptId: 'p-2', artifactIndex: 0, path: '/tmp/d2.png', width: 512, height: 512 },
      ],
    }

    const { rerender } = render(
      <PipelineCard
        pipeline={scoringPipe}
        workflows={t2iOnly}
        runsByPromptId={new Map()}
        onAdvance={onAdvance}
        onCancel={onCancel}
      />,
    )

    // Transition scoring -> awaiting_pick with p-2 scoring higher (8.8 > 7.5)
    rerender(
      <PipelineCard
        pipeline={{ ...SAMPLE_PIPELINE, refine: { mode: 'agent' } }}
        workflows={t2iOnly}
        runsByPromptId={new Map()}
        onAdvance={onAdvance}
        onCancel={onCancel}
      />,
    )

    // Should auto-select p-2 (highest VLM score) rather than sticking on p-1
    fireEvent.click(screen.getByRole('button', { name: /发给 Agent 精修/ }))
    await waitFor(() => expect(onAdvance).toHaveBeenCalledTimes(1))
    expect(onAdvance).toHaveBeenLastCalledWith('pipe-1', {
      promptId: 'p-2',
      artifactIndex: 0,
      refineMode: 'agent',
    })

    // Deterministic dropdown must NOT show T2I workflow with 0 imageSlots
    fireEvent.click(screen.getByRole('button', { name: /预设工作流直跑/ }))
    expect(screen.queryByText(/纯文生图/)).toBeNull()

    // Cancel failure is caught and rendered inline
    fireEvent.click(screen.getByRole('button', { name: '取消流水线' }))
    await waitFor(() => expect(screen.getByText('网络中断')).toBeTruthy())
  })
})
