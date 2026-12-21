import '@testing-library/jest-dom/vitest'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { CloudProfilesStateDto, RunConfigDto, ServiceStatsDto } from '@atelier/shared'
import { api } from '../../api/client.js'
import { RightPanelSlot, ServiceStatusPopover } from '../layout/index.js'
import { CloudProfileModal } from './CloudProfileModal.js'
import { ComputePanel } from './ComputePanel.js'

const BASE_CAPS = {
  graphEdit: true,
  localService: true,
  wsPreview: true,
  workflowBundle: true,
  objectInfo: true,
}

const SAMPLE_PROFILES: CloudProfilesStateDto = {
  activeProfileId: null,
  mode: 'local',
  capabilities: BASE_CAPS,
  activeCloud: null,
  profiles: [
    {
      id: 'rh-1',
      name: 'RunningHub 主力',
      provider: 'runninghub',
      endpoint: 'https://www.runninghub.cn',
      authMode: 'env',
      apiKeyEnv: 'RUNNINGHUB_API_KEY',
      hasApiKey: true,
      apiKeyMasked: '••••1234',
      apiPrefix: '',
      authHeader: 'Authorization',
      authScheme: 'Bearer',
      wsTokenParam: '',
      runninghub: { defaultAppId: 'app-99', pollIntervalMs: 2000 },
      updatedAt: '2026-12-21T00:00:00.000Z',
    },
  ],
}

const SAMPLE_RUN_CONFIG: RunConfigDto = {
  progressStream: true,
  progressStreamSource: 'config',
  runWait: 'async',
  runWaitSource: 'config',
  runWaitMaxMs: 1_800_000,
  reactiveFollowup: 'done-only',
  autoCritiqueRetry: false,
}

const SAMPLE_STATS: ServiceStatsDto = {
  ok: true,
  mode: 'local',
  capabilities: BASE_CAPS,
  service: { state: 'external', managed: false, baseUrl: 'http://127.0.0.1:8188' },
  gpu: [],
  active: [],
}

beforeEach(() => {
  vi.restoreAllMocks()
})

afterEach(() => {
  cleanup()
})

describe('M4-D ComputePanel, ServiceStatusPopover quick-switch, RightPanelSlot & RunningHub WorkflowCard', () => {
  it('renders run-config controls and persists progressStream / runWait / reactiveFollowup updates', async () => {
    vi.spyOn(api, 'getCloudProfiles').mockResolvedValue(SAMPLE_PROFILES)
    vi.spyOn(api, 'getRunConfig').mockResolvedValue(SAMPLE_RUN_CONFIG)
    const updateSpy = vi.spyOn(api, 'updateRunConfig').mockImplementation(async patch => ({
      ...SAMPLE_RUN_CONFIG,
      ...(typeof patch.progressStream === 'boolean' ? { progressStream: patch.progressStream, progressStreamSource: 'toggle' } : {}),
      ...(patch.runWait ? { runWait: patch.runWait, runWaitSource: 'toggle' } : {}),
      ...(patch.reactiveFollowup ? { reactiveFollowup: patch.reactiveFollowup } : {}),
      ...(typeof patch.autoCritiqueRetry === 'boolean' ? { autoCritiqueRetry: patch.autoCritiqueRetry } : {}),
    }))
    const syncSpy = vi.fn()

    render(
      <ComputePanel
        expanded={false}
        onToggleExpand={() => {}}
        onRunConfigSettingsSync={syncSpy}
      />,
    )

    expect(await screen.findByText('精确进度（WebSocket）')).toBeInTheDocument()
    expect(screen.getByText('出图后同步等结果')).toBeInTheDocument()
    expect(screen.getByText('后台出图完成后提醒对话')).toBeInTheDocument()
    expect(screen.getByText(/出图异常时自动审图并微调重跑/)).toBeInTheDocument()

    fireEvent.click(screen.getByRole('switch', { name: '出图后同步等结果' }))
    await waitFor(() => expect(updateSpy).toHaveBeenCalledWith({ runWait: 'sync' }))

    fireEvent.click(screen.getByRole('button', { name: '成功与失败' }))
    await waitFor(() => expect(updateSpy).toHaveBeenCalledWith({ reactiveFollowup: 'all' }))
    expect(syncSpy).toHaveBeenCalledWith({ reactiveFollowup: 'all', autoCritiqueRetry: false })
  })

  it('hot-switches to cloud profile and supports test & 2-step delete', async () => {
    vi.spyOn(api, 'getCloudProfiles').mockResolvedValue(SAMPLE_PROFILES)
    vi.spyOn(api, 'getRunConfig').mockResolvedValue(SAMPLE_RUN_CONFIG)
    const activateSpy = vi.spyOn(api, 'activateCloudProfile').mockResolvedValue({
      ...SAMPLE_PROFILES,
      activeProfileId: 'rh-1',
      mode: 'cloud',
      capabilities: { ...BASE_CAPS, localService: false, objectInfo: false, wsPreview: false },
      activeCloud: { id: 'rh-1', name: 'RunningHub 主力', provider: 'runninghub' },
    })
    const testSpy = vi.spyOn(api, 'testCloudProfile').mockResolvedValue({
      ok: true,
      latencyMs: 42,
      provider: 'runninghub',
      detail: 'RunningHub 账户接口连通正常',
    })
    const deleteSpy = vi.spyOn(api, 'deleteCloudProfile').mockResolvedValue({
      ...SAMPLE_PROFILES,
      profiles: [],
      deleted: true,
      resetToLocal: true,
    })
    const changedSpy = vi.fn()

    render(
      <ComputePanel
        expanded={false}
        onToggleExpand={() => {}}
        onComputeChanged={changedSpy}
      />,
    )

    expect(await screen.findByText('RunningHub 主力')).toBeInTheDocument()

    fireEvent.click(screen.getByRole('button', { name: '测试' }))
    expect(await screen.findByText(/RunningHub 账户接口连通正常/)).toBeInTheDocument()
    expect(testSpy).toHaveBeenCalledWith({ profileId: 'rh-1' })

    fireEvent.click(screen.getByRole('button', { name: '切换' }))
    await waitFor(() => expect(activateSpy).toHaveBeenCalledWith('rh-1'))
    expect(changedSpy).toHaveBeenCalled()

    fireEvent.click(screen.getByRole('button', { name: '删除' }))
    fireEvent.click(screen.getByRole('button', { name: '确认删除' }))
    await waitFor(() => expect(deleteSpy).toHaveBeenCalledWith('rh-1'))
  })

  it('supports 1-click compute switching and opening runtime config panel from ServiceStatusPopover', async () => {
    vi.spyOn(api, 'getServiceStats').mockResolvedValue(SAMPLE_STATS)
    vi.spyOn(api, 'getCloudProfiles').mockResolvedValue(SAMPLE_PROFILES)
    const activateSpy = vi.spyOn(api, 'activateCloudProfile').mockResolvedValue({
      ...SAMPLE_PROFILES,
      activeProfileId: 'rh-1',
      mode: 'cloud',
      activeCloud: { id: 'rh-1', name: 'RunningHub 主力', provider: 'runninghub' },
    })
    const openComputeSpy = vi.fn()
    const changedSpy = vi.fn()

    render(
      <ServiceStatusPopover
        onRunDoctor={() => {}}
        onOpenComputePanel={openComputeSpy}
        onComputeChanged={changedSpy}
      />,
    )

    expect(await screen.findByText('快速切换算力')).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: /RunningHub 主力/ }))
    await waitFor(() => expect(activateSpy).toHaveBeenCalledWith('rh-1'))
    expect(changedSpy).toHaveBeenCalled()

    fireEvent.click(screen.getByRole('button', { name: /打开运行配置/ }))
    expect(openComputeSpy).toHaveBeenCalled()
  })

  it('renders 5 tabs including 运行配置 in RightPanelSlot', () => {
    render(
      <RightPanelSlot
        workbench={null}
        runsCount={0}
        activeTab="compute"
        computeSlot={<div>运行配置内容</div>}
        onClose={() => {}}
      />,
    )
    expect(screen.getByRole('button', { name: '运行配置' })).toBeInTheDocument()
    expect(screen.getByText('运行配置内容')).toBeInTheDocument()
  })

  it('does not close CloudProfileModal when clicking backdrop, only via close button', () => {
    const onClose = vi.fn()
    render(
      <CloudProfileModal
        profile={null}
        presetProvider="comfy-cloud"
        onClose={onClose}
        onSaved={() => {}}
      />,
    )
    const backdrop = screen.getByRole('dialog', { name: '新建云端档案' })
    fireEvent.click(backdrop)
    expect(onClose).not.toHaveBeenCalled()

    fireEvent.click(screen.getByRole('button', { name: '关闭弹窗' }))
    expect(onClose).toHaveBeenCalledTimes(1)
  })
})
