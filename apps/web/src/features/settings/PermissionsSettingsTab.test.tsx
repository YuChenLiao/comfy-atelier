import '@testing-library/jest-dom/vitest'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { PublicSettings } from '@atelier/shared'
import { api } from '../../api/client.js'
import { SettingsModal } from './SettingsModal.js'

afterEach(() => {
  cleanup()
  vi.restoreAllMocks()
})

const BASE_SETTINGS: PublicSettings = {
  defaultProvider: 'deepseek',
  defaultModel: 'deepseek-chat',
  reactiveFollowup: 'done-only',
  approvalMode: 'expensive_only',
  permissions: {
    rules: [],
    guardrails: {
      maxBatchSize: 12,
      maxCloudRunsPerTurn: 4,
      maxToolStepsPerTurn: 10,
    },
  },
  providers: {
    deepseek: {
      id: 'deepseek',
      hasApiKey: true,
      apiKeyHint: '••••1111',
      baseUrl: 'https://api.deepseek.com',
      source: 'db',
    },
    gemini: {
      id: 'gemini',
      hasApiKey: false,
      apiKeyHint: '',
      baseUrl: 'https://generativelanguage.googleapis.com',
      source: 'none',
    },
  },
  database: { driver: 'pglite', pgvector: true, pgTrgm: true },
}

describe('SettingsModal Permissions & Guardrails tab', () => {
  it('adds preset and custom rules, edits guardrails, and persists approvalMode + permissions', async () => {
    const updateSpy = vi.spyOn(api, 'updateSettings').mockImplementation(async patch => ({
      ...BASE_SETTINGS,
      approvalMode: patch.approvalMode ?? BASE_SETTINGS.approvalMode,
      permissions: patch.permissions ?? BASE_SETTINGS.permissions,
    }))
    const onSaved = vi.fn()
    const onClose = vi.fn()

    render(
      <SettingsModal
        settings={BASE_SETTINGS}
        initialTab="permissions"
        onClose={onClose}
        onSaved={onSaved}
      />,
    )

    // Switch approval mode to strict
    fireEvent.click(screen.getByRole('button', { name: /严格审批/ }))

    // Edit guardrail maxBatchSize
    fireEvent.change(screen.getByLabelText('单次批量提醒阈值'), { target: { value: '6' } })

    // Add quick preset rule
    fireEvent.click(screen.getByRole('button', { name: '+ 禁止云端生图' }))
    expect(screen.getByText('禁止云端自动生图')).toBeInTheDocument()

    // Add custom rule
    fireEvent.change(screen.getByLabelText('规则子动作'), { target: { value: 'delete' } })
    fireEvent.change(screen.getByLabelText('规则备注'), { target: { value: '二次确认删除' } })
    fireEvent.change(screen.getByLabelText('规则决策'), { target: { value: 'ask' } })
    fireEvent.click(screen.getByRole('button', { name: /添加规则/ }))
    expect(screen.getByText('二次确认删除')).toBeInTheDocument()

    // Save
    fireEvent.click(screen.getByRole('button', { name: /保存设置/ }))

    await waitFor(() => {
      expect(updateSpy).toHaveBeenCalledWith(expect.objectContaining({
        approvalMode: 'strict',
        permissions: expect.objectContaining({
          guardrails: expect.objectContaining({ maxBatchSize: 6 }),
          rules: expect.arrayContaining([
            expect.objectContaining({ tool: 'comfyui_run', computeMode: 'cloud', decision: 'deny' }),
            expect.objectContaining({ action: 'delete', decision: 'ask', note: '二次确认删除' }),
          ]),
        }),
      }))
    })
    expect(onSaved).toHaveBeenCalled()
    expect(onClose).toHaveBeenCalled()
  })

  it('supports multi-digit guardrail typing, inline action validation, duplicate preset guard, rule deletion, and session scope clearing', async () => {
    vi.spyOn(api, 'getSessionPermissions').mockResolvedValue({ scopes: ['comfyui_run_batch@local'] })
    const clearSpy = vi.spyOn(api, 'clearSessionPermissions').mockResolvedValue({ ok: true, cleared: 1 })
    const updateSpy = vi.spyOn(api, 'updateSettings').mockImplementation(async patch => ({
      ...BASE_SETTINGS,
      permissions: patch.permissions ?? BASE_SETTINGS.permissions,
    }))

    render(
      <SettingsModal
        settings={BASE_SETTINGS}
        initialTab="permissions"
        activeConversationId="conv-123"
        onClose={vi.fn()}
        onSaved={vi.fn()}
      />,
    )

    // Session scopes loaded & revocable
    expect(await screen.findByText('comfyui_run_batch@local')).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: /清除本会话临时授权/ }))
    await waitFor(() => {
      expect(clearSpy).toHaveBeenCalledWith('conv-123')
      expect(screen.getByText('已清除 1 条本会话临时授权')).toBeInTheDocument()
    })

    // Multi-digit typing on maxToolStepsPerTurn (min=2): clearing then typing "1" then "15" must NOT snap to 25
    const stepsInput = screen.getByLabelText('单回合最大工具步数') as HTMLInputElement
    fireEvent.change(stepsInput, { target: { value: '' } })
    expect(stepsInput.value).toBe('')
    fireEvent.change(stepsInput, { target: { value: '1' } })
    expect(stepsInput.value).toBe('1')
    fireEvent.change(stepsInput, { target: { value: '15' } })
    expect(stepsInput.value).toBe('15')
    fireEvent.blur(stepsInput)
    expect(stepsInput.value).toBe('15')

    // Invalid action shows inline error and disables add button
    fireEvent.change(screen.getByLabelText('规则子动作'), { target: { value: '非法 动作!' } })
    expect(screen.getByRole('alert')).toHaveTextContent('子动作仅允许')
    expect(screen.getByRole('button', { name: /添加规则/ })).toBeDisabled()
    fireEvent.change(screen.getByLabelText('规则子动作'), { target: { value: '' } })

    // Duplicate preset becomes disabled after adding once, and deleting re-enables it
    const presetBtn = screen.getByRole('button', { name: '+ 禁止云端生图' })
    fireEvent.click(presetBtn)
    expect(screen.getByRole('button', { name: /禁止云端生图（已添加）/ })).toBeDisabled()
    fireEvent.click(screen.getByRole('button', { name: /删除规则 comfyui_run/ }))
    expect(screen.getByRole('button', { name: '+ 禁止云端生图' })).toBeEnabled()

    // Save only submits permissions (with maxToolStepsPerTurn = 15)
    fireEvent.click(screen.getByRole('button', { name: /保存设置/ }))
    await waitFor(() => {
      expect(updateSpy).toHaveBeenCalledWith(expect.objectContaining({
        permissions: expect.objectContaining({
          guardrails: expect.objectContaining({ maxToolStepsPerTurn: 15 }),
        }),
      }))
    })
  })
})
