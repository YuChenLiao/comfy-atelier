import '@testing-library/jest-dom/vitest'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { AtelierSseEvent, ConversationDto, MessageDto, PublicSettings } from '@atelier/shared'
import { App } from './App.js'
import { api } from './api/client.js'
import * as sseModule from './api/sse.js'
import { resetDomainVersions } from './state/query-cache.js'
import { resetWorkbenchUiState } from './state/workbench-ui-store.js'

const SETTINGS: PublicSettings = {
  defaultProvider: 'deepseek',
  defaultModel: 'deepseek-chat',
  reactiveFollowup: 'done-only',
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
  modeId: 'free',
  contextEpoch: 0,
  createdAt: '2026-01-01T00:00:00.000Z',
  updatedAt: '2026-01-01T00:00:00.000Z',
}

const CONV_B: ConversationDto = {
  id: 'conv-b',
  title: '会话 B',
  provider: 'deepseek',
  model: 'deepseek-chat',
  modeId: 'free',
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
  vi.spyOn(api, 'getPromptConfig').mockResolvedValue({
    systemPrompt: '',
    defaultModeId: 'free',
    showModePicker: true,
    enforceChineseThinking: true,
    effectiveDefaultModeId: 'free',
    corePrinciplesPreview: '',
    builtinSkillActivations: {},
  })
  vi.spyOn(api, 'listSkills').mockResolvedValue({ skills: [] })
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
  localStorage.clear()
  resetWorkbenchUiState()
  resetDomainVersions()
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

  it('isolates streaming output per conversation and allows switching between A and B during streaming', async () => {
    vi.spyOn(api, 'listConversations').mockResolvedValue({ conversations: [CONV_A, CONV_B] })
    vi.spyOn(api, 'getConversation').mockImplementation(async (id: string) => {
      if (id === 'conv-a') {
        return { conversation: CONV_A, messages: [makeMsg('m-a0', 'conv-a', 'A 历史消息')], runs: [] }
      }
      return { conversation: CONV_B, messages: [makeMsg('m-b0', 'conv-b', 'B 历史消息')], runs: [] }
    })

    let emitA!: (ev: AtelierSseEvent) => void
    let finishStreamA!: () => void
    vi.spyOn(sseModule, 'streamChatTurn').mockImplementation((_cid, _input, onEvent) => {
      emitA = onEvent
      return new Promise<void>(resolve => {
        finishStreamA = resolve
      })
    })

    render(<App />)
    await screen.findByText('A 历史消息')

    // Start streaming in conversation A
    const textarea = screen.getByPlaceholderText(/描述你想创作的内容/)
    fireEvent.change(textarea, { target: { value: '帮 A 画一张图' } })
    fireEvent.keyDown(textarea, { key: 'Enter', shiftKey: false })

    await waitFor(() => {
      expect(emitA).toBeDefined()
    })

    emitA({
      type: 'turn_start',
      conversationId: 'conv-a',
      userMessage: makeMsg('m-a1', 'conv-a', '帮 A 画一张图'),
      assistantMessageId: 'asst-a1',
    })
    emitA({ type: 'text_delta', messageId: 'asst-a1', delta: '会话 A 实时流式内容' })
    await screen.findByText('会话 A 实时流式内容')

    // Switch to conversation B while A is still streaming
    fireEvent.click(screen.getByText('会话 B'))
    await screen.findByText('B 历史消息')

    // Emit more deltas for A while viewing B — must NOT leak into B
    emitA({ type: 'text_delta', messageId: 'asst-a1', delta: '（后台追加）' })
    await waitFor(() => {
      expect(screen.queryByText(/会话 A 实时流式内容/)).not.toBeInTheDocument()
      expect(screen.getByText('B 历史消息')).toBeInTheDocument()
    })

    // Switch back to A — live accumulated streaming text is still visible!
    fireEvent.click(screen.getByText('会话 A'))
    await screen.findByText('会话 A 实时流式内容（后台追加）')

    emitA({ type: 'turn_end', conversationId: 'conv-a' })
    finishStreamA()
  })
})
