import '@testing-library/jest-dom/vitest'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { ConversationDto, MessageDto, PublicSettings } from '@atelier/shared'
import { App } from './App.js'
import { api } from './api/client.js'

const SETTINGS: PublicSettings = {
  defaultProvider: 'deepseek',
  defaultModel: 'deepseek-chat',
  defaultToolset: 'lite',
  providers: {
    deepseek: { id: 'deepseek', hasApiKey: true, apiKeyHint: '••••1234', baseUrl: 'https://api.deepseek.com', source: 'env' },
    gemini: { id: 'gemini', hasApiKey: false, apiKeyHint: '', baseUrl: 'https://generativelanguage.googleapis.com', source: 'none' },
  },
  database: { driver: 'pglite', pgvector: true, pgTrgm: true },
}

const CONV_A: ConversationDto = {
  id: 'conv-a',
  title: '会话 A',
  provider: 'deepseek',
  model: 'deepseek-chat',
  toolset: 'lite',
  contextEpoch: 0,
  createdAt: '2026-01-01T00:00:00.000Z',
  updatedAt: '2026-01-01T00:00:00.000Z',
}

const CONV_B: ConversationDto = {
  id: 'conv-b',
  title: '会话 B',
  provider: 'deepseek',
  model: 'deepseek-chat',
  toolset: 'lite',
  contextEpoch: 0,
  createdAt: '2026-01-01T00:01:00.000Z',
  updatedAt: '2026-01-01T00:01:00.000Z',
}

function makeMsg(id: string, conversationId: string, text: string): MessageDto {
  return {
    id,
    conversationId,
    role: 'user',
    parts: [{ type: 'text', text }],
    createdAt: '2026-01-01T00:00:00.000Z',
  }
}

beforeEach(() => {
  Element.prototype.scrollIntoView = vi.fn()
  vi.spyOn(api, 'getSettings').mockResolvedValue(SETTINGS)
  vi.spyOn(api, 'listModels').mockResolvedValue({ models: [] })
  vi.spyOn(api, 'getWorkbenchStatus').mockResolvedValue({
    ok: true,
    mode: 'local',
    serviceState: 'ready',
    baseUrl: 'http://127.0.0.1:8188',
    workflowCount: 1,
    enabledWorkflowCount: 1,
    activeRuns: 0,
    capabilities: { graphEdit: true, localService: true, wsPreview: true, workflowBundle: true, objectInfo: true },
  })
})

afterEach(() => {
  cleanup()
  vi.restoreAllMocks()
})

describe('App scheduling and stale conversation guards', () => {
  it('does not let a slow conversation A response overwrite conversation B after rapid switching', async () => {
    vi.spyOn(api, 'listConversations').mockResolvedValue({ conversations: [CONV_A, CONV_B] })

    let resolveA!: (val: { conversation: ConversationDto; messages: MessageDto[]; runs: [] }) => void
    const promiseA = new Promise<{ conversation: ConversationDto; messages: MessageDto[]; runs: [] }>(r => {
      resolveA = r
    })

    vi.spyOn(api, 'getConversation').mockImplementation((id: string) => {
      if (id === 'conv-a') return promiseA
      return Promise.resolve({
        conversation: CONV_B,
        messages: [makeMsg('m-b', 'conv-b', '来自会话 B 的消息')],
        runs: [],
      })
    })

    render(<App />)

    // Wait for sidebar to show both conversations
    const btnB = await screen.findByText('会话 B')
    // Switch to B while A is still pending
    fireEvent.click(btnB)

    await screen.findByText('来自会话 B 的消息')

    // Now resolve stale A response and wait a tick for any erroneous state update
    resolveA({
      conversation: CONV_A,
      messages: [makeMsg('m-a', 'conv-a', '迟到的会话 A 消息')],
      runs: [],
    })
    await new Promise(resolve => setTimeout(resolve, 25))

    await waitFor(() => {
      expect(screen.getByText('来自会话 B 的消息')).toBeInTheDocument()
      expect(screen.queryByText('迟到的会话 A 消息')).not.toBeInTheDocument()
    })
  })
})
