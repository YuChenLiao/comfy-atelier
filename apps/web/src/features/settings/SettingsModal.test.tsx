import '@testing-library/jest-dom/vitest'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { DiscoverModelsResult, PublicSettings } from '@atelier/shared'
import { api } from '../../api/client.js'
import { SettingsModal } from './SettingsModal.js'

afterEach(() => {
  cleanup()
  vi.restoreAllMocks()
})

const SETTINGS: PublicSettings = {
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
      hasApiKey: true,
      apiKeyHint: '••••2222',
      baseUrl: 'https://generativelanguage.googleapis.com',
      source: 'db',
    },
  },
  database: { driver: 'pglite', pgvector: true, pgTrgm: true },
}

describe('SettingsModal model discovery race guard', () => {
  it('ignores stale deepseek discovery results arriving after switching to gemini', async () => {
    let resolveDeepSeek!: (val: DiscoverModelsResult) => void
    const deepSeekPromise = new Promise<DiscoverModelsResult>(r => {
      resolveDeepSeek = r
    })

    vi.spyOn(api, 'discoverModels').mockImplementation(input => {
      if (input.provider === 'deepseek') return deepSeekPromise
      return Promise.resolve({
        ok: true,
        models: [{ id: 'gemini-2.5-pro', label: 'Gemini 2.5 Pro', provider: 'gemini' }],
      })
    })

    render(<SettingsModal settings={SETTINGS} onClose={vi.fn()} onSaved={vi.fn()} />)

    // Trigger deepseek discover immediately
    fireEvent.click(screen.getByRole('button', { name: /拉取模型/ }))

    // Switch protocol to gemini and trigger gemini discover immediately
    const protocolSelect = screen.getByLabelText('接口协议')
    fireEvent.change(protocolSelect, { target: { value: 'gemini' } })
    fireEvent.click(screen.getByRole('button', { name: /拉取模型/ }))

    await screen.findByText('Gemini 2.5 Pro (gemini-2.5-pro)')

    // Now resolve the stale deepseek request — must NOT overwrite gemini's model list
    resolveDeepSeek({
      ok: true,
      models: [{ id: 'stale-deepseek-model', label: 'stale-deepseek-model', provider: 'deepseek' }],
    })
    await new Promise(resolve => setTimeout(resolve, 25))

    await waitFor(() => {
      expect(screen.getByText('Gemini 2.5 Pro (gemini-2.5-pro)')).toBeInTheDocument()
      expect(screen.queryByText('stale-deepseek-model')).not.toBeInTheDocument()
    })
  })

  it('renders provider-aware defaultThinkingLevel options and submits selection on save', async () => {
    vi.spyOn(api, 'discoverModels').mockResolvedValue({ ok: true, models: [] })
    const updateSpy = vi.spyOn(api, 'updateSettings').mockResolvedValue({
      ...SETTINGS,
      defaultProvider: 'gemini',
      defaultThinkingLevel: 'medium',
    })
    const onSaved = vi.fn()

    render(<SettingsModal settings={SETTINGS} onClose={vi.fn()} onSaved={onSaved} />)

    // DeepSeek 4 omits 'medium'
    const thinkingSelect = screen.getByLabelText('默认思考等级') as HTMLSelectElement
    expect([...thinkingSelect.options].map(o => o.value)).toEqual(['auto', 'off', 'low', 'high', 'max'])

    // Switching to Gemini 4 exposes 'medium'
    fireEvent.change(screen.getByLabelText('接口协议'), { target: { value: 'gemini' } })
    expect([...thinkingSelect.options].map(o => o.value)).toEqual(['auto', 'off', 'low', 'medium', 'high', 'max'])

    fireEvent.change(thinkingSelect, { target: { value: 'medium' } })
    fireEvent.click(screen.getByRole('button', { name: /保存设置/ }))

    await waitFor(() => {
      expect(updateSpy).toHaveBeenCalledWith(expect.objectContaining({
        defaultProvider: 'gemini',
        defaultThinkingLevel: 'medium',
      }))
      expect(onSaved).toHaveBeenCalled()
    })
  })

  it('normalizes medium -> high when switching from Gemini to DeepSeek via preset button', () => {
    vi.spyOn(api, 'discoverModels').mockResolvedValue({ ok: true, models: [] })
    render(
      <SettingsModal
        settings={{ ...SETTINGS, defaultProvider: 'gemini', defaultThinkingLevel: 'medium' }}
        onClose={vi.fn()}
        onSaved={vi.fn()}
      />,
    )
    const thinkingSelect = screen.getByLabelText('默认思考等级') as HTMLSelectElement
    expect(thinkingSelect.value).toBe('medium')

    fireEvent.click(screen.getByRole('button', { name: 'DeepSeek' }))
    expect(thinkingSelect.value).toBe('high')

    // Switching back to Gemini stays 'high' (normalized state, not stale 'medium')
    fireEvent.click(screen.getByRole('button', { name: 'Gemini' }))
    expect(thinkingSelect.value).toBe('high')
  })

  it('supports creating, switching, and saving multiple OpenAI-compatible profiles including keyless local Ollama', async () => {
    const discoverSpy = vi.spyOn(api, 'discoverModels').mockResolvedValue({
      ok: true,
      models: [{ id: 'qwen2.5:14b', label: 'qwen2.5:14b', provider: 'deepseek' }],
    })
    const updateSpy = vi.spyOn(api, 'updateSettings').mockResolvedValue({
      ...SETTINGS,
      defaultModel: 'qwen2.5:14b',
    })
    const onSaved = vi.fn()

    render(<SettingsModal settings={SETTINGS} onClose={vi.fn()} onSaved={onSaved} />)

    // Create a new OpenAI-compatible profile (defaults to local Ollama loopback keyless)
    fireEvent.click(screen.getByRole('button', { name: /新建配置/ }))
    const nameInput = screen.getByLabelText('配置名称') as HTMLInputElement
    fireEvent.change(nameInput, { target: { value: 'Ollama 本地' } })

    // Discover button should be enabled even without an API key on loopback URL
    const discoverBtn = screen.getByRole('button', { name: /拉取模型/ })
    expect(discoverBtn).not.toBeDisabled()
    fireEvent.click(discoverBtn)

    await screen.findByText('qwen2.5:14b')
    expect(discoverSpy).toHaveBeenCalledWith(
      expect.objectContaining({
        provider: 'deepseek',
        baseUrl: 'http://127.0.0.1:11434/v1',
        allowNoKey: true,
      }),
      expect.any(AbortSignal),
    )

    fireEvent.click(screen.getByRole('button', { name: /保存设置/ }))
    await waitFor(() => {
      expect(updateSpy).toHaveBeenCalledWith(expect.objectContaining({
        defaultProvider: 'deepseek',
        defaultModel: 'qwen2.5:14b',
        openaiProfiles: expect.arrayContaining([
          expect.objectContaining({ id: 'default', baseUrl: 'https://api.deepseek.com' }),
          expect.objectContaining({ name: 'Ollama 本地', baseUrl: 'http://127.0.0.1:11434/v1', allowNoKey: true }),
        ]),
      }))
      expect(onSaved).toHaveBeenCalled()
    })
  })

  it('does not overwrite OpenAI profile defaultModel when saving as Gemini, and resets clearApiKey when leaving Ollama preset', async () => {
    vi.spyOn(api, 'discoverModels').mockResolvedValue({ ok: true, models: [] })
    const updateSpy = vi.spyOn(api, 'updateSettings').mockResolvedValue({
      ...SETTINGS,
      defaultProvider: 'gemini',
      defaultModel: 'gemini-2.5-pro',
    })

    render(<SettingsModal settings={SETTINGS} onClose={vi.fn()} onSaved={vi.fn()} />)

    // Switch to Ollama preset (sets clearApiKey: true) then back to DeepSeek preset (must reset clearApiKey: false)
    fireEvent.click(screen.getByRole('button', { name: 'Ollama (本地)' }))
    fireEvent.click(screen.getByRole('button', { name: 'DeepSeek' }))

    // Switch to Gemini, set gemini model, and save
    fireEvent.change(screen.getByLabelText('接口协议'), { target: { value: 'gemini' } })
    fireEvent.change(screen.getByLabelText('默认模型'), { target: { value: 'gemini-2.5-pro' } })
    fireEvent.click(screen.getByRole('button', { name: /保存设置/ }))

    await waitFor(() => {
      expect(updateSpy).toHaveBeenCalledWith(expect.objectContaining({
        defaultProvider: 'gemini',
        defaultModel: 'gemini-2.5-pro',
        openaiProfiles: [
          expect.objectContaining({
            id: 'default',
            baseUrl: 'https://api.deepseek.com',
            defaultModel: 'deepseek-chat',
          }),
        ],
      }))
      const payload = updateSpy.mock.calls[0]![0]
      expect(payload.openaiProfiles?.[0]?.clearApiKey).toBeUndefined()
    })
  })
})
