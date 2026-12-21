import '@testing-library/jest-dom/vitest'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { WorkbenchStatusDto, WorkflowListItemDto, WorkflowSurfaceDto } from '@atelier/shared'
import { api } from '../../api/client.js'
import { TopStatusBar } from '../layout/index.js'
import { groupWorkflows, resolveExpanded, TAIL_LABEL, WorkflowCard } from './index.js'

afterEach(() => {
  cleanup()
  vi.restoreAllMocks()
})

const SAMPLE_WF: WorkflowListItemDto = {
  workflowId: 'flux_cel',
  title: '赛璐璐文生图',
  description: '动漫风格主模板',
  undescribed: false,
  hasSkill: true,
  skillSummary: '推荐 24 步',
  model: 'checkpoints\\flux_dev.safetensors',
  modelKind: 'checkpoint',
  otherModels: [],
  inputKinds: ['text', 'image'],
  inputCount: 3,
  imageSlots: ['image'],
  audioSlots: [],
  basicCount: 2,
  outputs: [{ kind: 'image', count: 1 }],
  nodes: 12,
  workflowHash: 'abc123',
  enabled: true,
  presets: ['anime'],
}

const SAMPLE_DETAIL: WorkflowSurfaceDto = {
  workflowId: 'flux_cel',
  title: '赛璐璐文生图',
  description: '动漫风格主模板',
  enabled: true,
  workflowHash: 'abc123',
  inputs: [
    { name: 'prompt', type: 'text', group: 'basic', required: true },
    { name: 'steps', type: 'number', group: 'advanced', required: false, default: 24 },
  ],
  outputs: [{ kind: 'image', count: 1 }],
  meta: { nodeCount: 12 },
  presets: ['anime'],
  hasSkill: true,
  skill: '# 赛璐璐\n- 推荐 24 步',
  skillHash: 'h1',
}

describe('Workflows grouping, WorkflowCard, and TopStatusBar popover', () => {
  it('groups checkpoint/diffusion models, normalizes slashes, puts upscalers in tail, and force-expands on filter', () => {
    const upscaler: WorkflowListItemDto = {
      ...SAMPLE_WF,
      workflowId: 'upscale_4x',
      title: '高清放大',
      model: '4x-UltraSharp.pth',
      modelKind: 'upscale',
      imageSlots: ['image'],
    }
    const posixTwin: WorkflowListItemDto = {
      ...SAMPLE_WF,
      workflowId: 'flux_twin',
      title: '双胞胎模板',
      model: 'checkpoints/flux_dev.safetensors',
    }

    const groups = groupWorkflows([upscaler, SAMPLE_WF, posixTwin])
    assertGroupsOrder(groups)

    const filtered = groupWorkflows([upscaler, SAMPLE_WF, posixTwin], { query: '高清' })
    expect(filtered).toHaveLength(1)
    expect(filtered[0]?.tail).toBe(true)
    const expanded = resolveExpanded(filtered, {}, true)
    expect(expanded[filtered[0]!.key]).toBe(true)
  })

  it('renders WorkflowCard without run settings or cloud fields and fires onUseInChat', () => {
    const onUseInChat = vi.fn()
    const onEnabled = vi.fn()

    render(
      <WorkflowCard
        item={SAMPLE_WF}
        saving={false}
        audit={null}
        open
        detail={SAMPLE_DETAIL}
        onToggleOpen={() => {}}
        onEnabled={onEnabled}
        onSave={() => {}}
        onRemovePreset={() => {}}
        onUseInChat={onUseInChat}
        onRemove={() => {}}
      />,
    )

    expect(screen.getByText('prompt')).toBeInTheDocument()
    expect(screen.queryByText(/RunningHub/i)).not.toBeInTheDocument()
    expect(screen.queryByText(/进度推送/)).not.toBeInTheDocument()
    expect(screen.queryByText(/同步等待/)).not.toBeInTheDocument()

    fireEvent.click(screen.getByRole('button', { name: '加入对话' }))
    expect(onUseInChat).toHaveBeenCalledWith('flux_cel')

    fireEvent.click(screen.getByRole('switch'))
    expect(onEnabled).toHaveBeenCalledWith(false)
  })

  it('opens ServiceStatusPopover from TopStatusBar pill and triggers DoctorModal without run settings', async () => {
    vi.spyOn(api, 'getServiceStats').mockResolvedValue({
      ok: true,
      mode: 'local',
      capabilities: { graphEdit: true, localService: true, wsPreview: true, workflowBundle: true, objectInfo: true },
      service: { state: 'ready', managed: true, baseUrl: 'http://127.0.0.1:8188' },
      gpu: [{ name: 'RTX 4090', vramTotal: 24_000, vramFree: 12_000, vramUsedPct: 50 }],
      active: [],
    })
    vi.spyOn(api, 'fetchDoctorReport').mockResolvedValue({
      ok: true,
      items: [{ id: 'svc', level: 'ok', title: '服务连通', detail: '127.0.0.1:8188 在线' }],
    })

    const wb: WorkbenchStatusDto = {
      ok: true,
      mode: 'local',
      serviceState: 'ready',
      baseUrl: 'http://127.0.0.1:8188',
      serviceManaged: true,
      workflowCount: 3,
      enabledWorkflowCount: 2,
      activeRuns: 0,
      capabilities: { graphEdit: true, localService: true, wsPreview: true, workflowBundle: true, objectInfo: true },
    }

    render(
      <TopStatusBar
        workbench={wb}
        theme="light"
        rightPanelOpen={false}
        onToggleTheme={() => {}}
        onToggleRightPanel={() => {}}
      />,
    )

    fireEvent.click(screen.getByRole('button', { name: /本机 ComfyUI/ }))
    await waitFor(() => expect(screen.getByText(/显存 50%/)).toBeInTheDocument())
    expect(screen.queryByText(/运行设置/)).not.toBeInTheDocument()
    expect(screen.getByRole('button', { name: '停止服务' })).toBeInTheDocument()

    fireEvent.click(screen.getByRole('button', { name: '环境自检' }))
    await waitFor(() => expect(screen.getByText('服务连通')).toBeInTheDocument())
  })

  it('edits RunningHub cloud binding on WorkflowCard when runninghubMode is active', () => {
    const onSave = vi.fn()
    render(
      <WorkflowCard
        item={{
          workflowId: 'wf-rh',
          title: 'RH 模板',
          description: '测试',
          undescribed: false,
          hasSkill: false,
          model: '',
          modelKind: '',
          otherModels: [],
          inputKinds: ['string'],
          inputCount: 1,
          imageSlots: [],
          audioSlots: [],
          basicCount: 1,
          outputs: [{ kind: 'image', count: 1 }],
          nodes: 4,
          workflowHash: 'h1',
          enabled: true,
          presets: [],
        }}
        saving={false}
        audit={null}
        open
        runninghubMode
        onToggleOpen={() => {}}
        onEnabled={() => {}}
        onSave={onSave}
        onRemovePreset={() => {}}
        onUseInChat={() => {}}
        onRemove={() => {}}
      />,
    )

    fireEvent.change(screen.getByLabelText('RunningHub WebApp ID'), { target: { value: 'app-777' } })
    fireEvent.change(screen.getByLabelText('RunningHub Workflow ID'), { target: { value: 'wf-888' } })
    fireEvent.click(screen.getByRole('button', { name: /保存/ }))
    expect(onSave).toHaveBeenCalledWith(expect.objectContaining({
      cloud: { provider: 'runninghub', webappId: 'app-777', workflowId: 'wf-888' },
    }))
  })
})

function assertGroupsOrder(groups: ReturnType<typeof groupWorkflows>) {
  expect(groups).toHaveLength(2)
  expect(groups[0]?.label).toBe('flux_dev')
  expect(groups[0]?.items).toHaveLength(2)
  expect(groups[1]?.label).toBe(TAIL_LABEL)
  expect(groups[1]?.tail).toBe(true)
}
