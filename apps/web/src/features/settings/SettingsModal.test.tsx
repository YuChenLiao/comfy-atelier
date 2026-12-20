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
  defaultToolset: 'lite',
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
        models: [{ id: 'gemini-carbon', label: 'Gemini Carbon', provider: 'gemini' }],
      })
    })

    render(<SettingsModal settings={SETTINGS} onClose={vi.fn()} onSaved={vi.fn()} />)

    // Trigger deepseek discover immediately
    fireEvent.click(screen.getByRole('button', { name: /拉取模型/ }))

    // Switch protocol to gemini and trigger gemini discover immediately
    const protocolSelect = screen.getByLabelText('接口协议')
    fireEvent.change(protocolSelect, { target: { value: 'gemini' } })
    fireEvent.click(screen.getByRole('button', { name: /拉取模型/ }))

    await screen.findByText('Gemini Carbon (gemini-carbon)')

    // Now resolve the stale deepseek request — must NOT overwrite gemini's model list
    resolveDeepSeek({
      ok: true,
      models: [{ id: 'stale-deepseek-model', label: 'stale-deepseek-model', provider: 'deepseek' }],
    })
    await new Promise(resolve => setTimeout(resolve, 25))

    await waitFor(() => {
      expect(screen.getByText('Gemini Carbon (gemini-carbon)')).toBeInTheDocument()
      expect(screen.queryByText('stale-deepseek-model')).not.toBeInTheDocument()
    })
  })
})
