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

const SETTINGS_WITH_EMB: PublicSettings = {
  defaultProvider: 'deepseek',
  defaultModel: 'deepseek-chat',
  reactiveFollowup: 'done-only',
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
  embedding: {
    provider: 'openai-compat',
    model: 'text-embedding-3-small',
    dtype: 'q8',
    baseUrl: 'https://api.siliconflow.cn/v1',
    hasApiKey: true,
    apiKeyHint: '••••9999',
    dimensions: 768,
  },
}

describe('SettingsModal Embedding tab', () => {
  it('enforces P0 URL+Key paired binding and submits embedding patch on save', async () => {
    vi.spyOn(api, 'discoverModels').mockResolvedValue({ ok: true, models: [] })
    const updateSpy = vi.spyOn(api, 'updateSettings').mockResolvedValue(SETTINGS_WITH_EMB)
    const onSaved = vi.fn()
    const onClose = vi.fn()

    render(
      <SettingsModal
        settings={SETTINGS_WITH_EMB}
        initialTab="embedding"
        onClose={onClose}
        onSaved={onSaved}
      />,
    )

    const saveBtn = screen.getByRole('button', { name: /保存设置/ })
    expect(saveBtn).not.toBeDisabled()

    // Changing Base URL while a key is already saved MUST disable Save until a new key is entered
    fireEvent.change(screen.getByLabelText('Embedding Base URL'), {
      target: { value: 'https://api.new-relay.example.com/v1' },
    })
    expect(saveBtn).toBeDisabled()

    // Supplying a fresh paired API Key re-enables Save and submits both URL and Key
    fireEvent.change(screen.getByLabelText('Embedding API Key'), {
      target: { value: 'sk-fresh-key' },
    })
    expect(saveBtn).not.toBeDisabled()

    fireEvent.click(saveBtn)
    await waitFor(() => {
      expect(updateSpy).toHaveBeenCalledWith(expect.objectContaining({
        embedding: expect.objectContaining({
          provider: 'openai-compat',
          baseUrl: 'https://api.new-relay.example.com/v1',
          apiKey: 'sk-fresh-key',
        }),
      }))
    })
    expect(onSaved).toHaveBeenCalledTimes(1)
  })

  it('does not auto-discover LLM models when opened on embedding tab, blocks orphan key, and preserves hfMirror', async () => {
    const discoverSpy = vi.spyOn(api, 'discoverModels').mockResolvedValue({ ok: true, models: [] })
    const updateSpy = vi.spyOn(api, 'updateSettings').mockResolvedValue(SETTINGS_WITH_EMB)

    render(
      <SettingsModal
        settings={SETTINGS_WITH_EMB}
        initialTab="embedding"
        onClose={vi.fn()}
        onSaved={vi.fn()}
      />,
    )

    // Wait past the 550ms debounce — discoverModels must NOT be called on embedding tab
    await new Promise(resolve => setTimeout(resolve, 620))
    expect(discoverSpy).not.toHaveBeenCalled()

    const saveBtn = screen.getByRole('button', { name: /保存设置/ })
    // Clearing Base URL while key is saved must disable Save
    fireEvent.change(screen.getByLabelText('Embedding Base URL'), { target: { value: '' } })
    expect(saveBtn).toBeDisabled()

    // Checking clearApiKey re-enables Save and sends both apiKey: null and baseUrl: null without touching hfMirror
    fireEvent.click(screen.getByRole('checkbox'))
    expect(saveBtn).not.toBeDisabled()
    fireEvent.click(saveBtn)

    await waitFor(() => {
      expect(updateSpy).toHaveBeenCalledTimes(1)
    })
    const sent = updateSpy.mock.calls[0]?.[0]
    expect(sent?.embedding?.apiKey).toBeNull()
    expect(sent?.embedding?.baseUrl).toBeNull()
    expect('hfMirror' in (sent?.embedding ?? {})).toBe(false)
  })
})
