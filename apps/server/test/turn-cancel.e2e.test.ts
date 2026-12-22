import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { after, before, test } from 'node:test'
import { PGlite } from '@electric-sql/pglite'
import { drizzle } from 'drizzle-orm/pglite'
import { asc, eq } from 'drizzle-orm'
import type { AtelierSseEvent, MessagePart, ToolResultPart } from '@atelier/shared'
import type { ToolSpec } from 'agent-comfyui-workbench-core'
import * as schema from '../src/database/schema.js'
import type { AtelierDb } from '../src/database/database.module.js'
import { AgentLoopService } from '../src/agent/agent-loop.service.js'
import { ConversationTurnLock } from '../src/agent/conversation-turn-lock.service.js'
import type { LlmRouterService } from '../src/llm/llm-router.service.js'
import type { LlmStreamChunk } from '../src/llm/llm.types.js'
import type { SettingsService } from '../src/settings/settings.service.js'
import type { WorkbenchService } from '../src/workbench/workbench.service.js'

const DDL = `
CREATE TABLE IF NOT EXISTS conversations (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  title text NOT NULL DEFAULT '新画室对话',
  provider text NOT NULL DEFAULT 'deepseek',
  model text NOT NULL DEFAULT 'deepseek-chat',
  thinking_level text NOT NULL DEFAULT 'auto',
  mode_id text NOT NULL DEFAULT 'free',
  mode_snapshot jsonb,
  toolset text NOT NULL DEFAULT 'lite',
  enabled_tool_groups jsonb NOT NULL DEFAULT '[]'::jsonb,
  compact_before_seq bigint NOT NULL DEFAULT 0,
  context_epoch integer NOT NULL DEFAULT 0,
  compact_summary jsonb,
  pinned boolean NOT NULL DEFAULT false,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE IF NOT EXISTS messages (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  seq bigserial NOT NULL,
  conversation_id uuid NOT NULL REFERENCES conversations(id) ON DELETE CASCADE,
  role text NOT NULL,
  parts jsonb NOT NULL DEFAULT '[]'::jsonb,
  token_usage jsonb,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE IF NOT EXISTS generation_runs (
  prompt_id text PRIMARY KEY,
  conversation_id uuid NOT NULL REFERENCES conversations(id) ON DELETE CASCADE,
  message_id uuid,
  tool_call_id text,
  workflow_id text NOT NULL DEFAULT '',
  workflow_hash text,
  state text NOT NULL DEFAULT 'queued',
  vars jsonb NOT NULL DEFAULT '{}'::jsonb,
  artifacts jsonb NOT NULL DEFAULT '[]'::jsonb,
  starred boolean NOT NULL DEFAULT false,
  error jsonb,
  parent_prompt_id text,
  parent_asset_id uuid,
  submitted_at timestamptz NOT NULL DEFAULT now(),
  finished_at timestamptz
);
`

let tempDir: string
let client: PGlite
let db: AtelierDb

before(async () => {
  tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'atelier-turn-cancel-'))
  client = new PGlite()
  await client.waitReady
  await client.exec(DDL)
  db = drizzle(client, { schema })
})

after(async () => {
  if (client) await client.close()
  if (tempDir) fs.rmSync(tempDir, { recursive: true, force: true })
})

function makeSettingsStub(): SettingsService {
  return {
    resolve: async () => ({
      defaultProvider: 'deepseek',
      defaultModel: 'fake-model',
      deepseekApiKey: 'k',
      deepseekBaseUrl: 'http://127.0.0.1:9',
      geminiApiKey: '',
      geminiBaseUrl: '',
    }),
  } as unknown as SettingsService
}

function makeWorkbenchStub(tools: ToolSpec[]): WorkbenchService {
  return {
    outputDir: tempDir,
    getTools: () => tools,
    isAuthorizedPath: () => true,
    resolveUpload: () => undefined,
  } as unknown as WorkbenchService
}

test('aborting during a multi-tool batch closes all remaining tool_calls with cancelled tool_results', async () => {
  const [conv] = await db.insert(schema.conversations).values({ title: 'cancel-batch' }).returning()
  const ac = new AbortController()
  const executed: string[] = []

  const tools: ToolSpec[] = [
    {
      name: 'tool_first',
      description: 'first tool',
      parameters: { type: 'object', properties: {} },
      execute: async (_args, exec) => {
        executed.push('tool_first')
        // Trigger abort while tool_first is running
        ac.abort()
        assert.equal(exec?.signal?.aborted, true)
        return { ok: true, value: 'first-done' }
      },
    },
    {
      name: 'tool_second',
      description: 'second tool',
      parameters: { type: 'object', properties: {} },
      execute: async () => {
        executed.push('tool_second')
        return { ok: true }
      },
    },
  ]

  let capturedNextHistory: Array<{ role: string; parts: MessagePart[] }> = []
  let llmCallCount = 0
  const llmStub = {
    async *streamTurn(_provider: string, input: { history: Array<{ role: string; parts: MessagePart[] }> }): AsyncGenerator<LlmStreamChunk> {
      llmCallCount += 1
      if (llmCallCount === 1) {
        yield { type: 'tool_call', callId: 'call-1', name: 'tool_first', args: {} }
        yield { type: 'tool_call', callId: 'call-2', name: 'tool_second', args: {} }
        return
      }
      capturedNextHistory = input.history
      yield { type: 'text_delta', delta: 'recovered' }
    },
  } as unknown as LlmRouterService

  const agent = new AgentLoopService(
    db,
    llmStub,
    makeSettingsStub(),
    makeWorkbenchStub(tools),
    new ConversationTurnLock(),
  )

  const events: AtelierSseEvent[] = []
  await agent.runTurn(conv!.id, { text: 'run two tools' }, ev => events.push(ev), ac.signal)

  assert.deepEqual(executed, ['tool_first'])
  assert.equal(events.filter(e => e.type === 'turn_end').length, 1)

  const rows = await db
    .select()
    .from(schema.messages)
    .where(eq(schema.messages.conversationId, conv!.id))
    .orderBy(asc(schema.messages.createdAt))
  const toolMsg = rows.find(r => r.role === 'tool')
  assert.ok(toolMsg, 'expected a persisted tool message')
  const toolParts = toolMsg.parts.filter((p): p is ToolResultPart => p.type === 'tool_result')
  assert.deepEqual(toolParts.map(p => p.callId), ['call-1', 'call-2'])
  assert.equal(toolParts[0]?.isError, false)
  assert.equal(toolParts[1]?.isError, true)
  assert.equal((toolParts[1]?.result as { code?: string }).code, 'cancelled')

  // Next turn sees paired assistant tool_calls + tool results
  await agent.runTurn(conv!.id, { text: 'continue' }, () => {}, new AbortController().signal)
  const assistantHistoryMsg = capturedNextHistory.find(m => m.role === 'assistant')
  const toolHistoryMsg = capturedNextHistory.find(m => m.role === 'tool')
  assert.ok(assistantHistoryMsg && toolHistoryMsg)
  const callIds = assistantHistoryMsg.parts.filter(p => p.type === 'tool_call').map(p => p.callId)
  const resultIds = toolHistoryMsg.parts.filter(p => p.type === 'tool_result').map(p => p.callId)
  assert.deepEqual(resultIds, callIds)
})

test('aborting right after LLM emits tool_call during streaming still closes dangling tool_calls', async () => {
  const [conv] = await db.insert(schema.conversations).values({ title: 'cancel-during-stream' }).returning()
  const ac = new AbortController()
  let toolRan = false

  const tools: ToolSpec[] = [
    {
      name: 'tool_never',
      description: 'never',
      parameters: { type: 'object', properties: {} },
      execute: async () => {
        toolRan = true
        return { ok: true }
      },
    },
  ]

  const llmStub = {
    async *streamTurn(): AsyncGenerator<LlmStreamChunk> {
      yield { type: 'tool_call', callId: 'stream-call-1', name: 'tool_never', args: {} }
      ac.abort()
    },
  } as unknown as LlmRouterService

  const agent = new AgentLoopService(
    db,
    llmStub,
    makeSettingsStub(),
    makeWorkbenchStub(tools),
    new ConversationTurnLock(),
  )

  await agent.runTurn(conv!.id, { text: 'abort mid stream' }, () => {}, ac.signal)
  assert.equal(toolRan, false)

  const rows = await db
    .select()
    .from(schema.messages)
    .where(eq(schema.messages.conversationId, conv!.id))
  const assistantMsg = rows.find(r => r.role === 'assistant')
  assert.ok(assistantMsg)
  const callIds = assistantMsg.parts.filter(p => p.type === 'tool_call').map(p => p.callId)
  const toolMsg = rows.find(r => r.role === 'tool')
  assert.ok(toolMsg, 'expected cancelled tool_result message for stream-aborted tool_call')
  const resultIds = toolMsg.parts.filter(p => p.type === 'tool_result').map(p => p.callId)
  assert.deepEqual(resultIds, callIds)
})

test('tool exception still writes tool_result and continues batch unless aborted', async () => {
  const [conv] = await db.insert(schema.conversations).values({ title: 'tool-throws' }).returning()
  const executed: string[] = []
  const tools: ToolSpec[] = [
    {
      name: 'tool_fail',
      description: 'throws',
      parameters: { type: 'object', properties: {} },
      execute: async () => {
        executed.push('tool_fail')
        throw new Error('boom')
      },
    },
    {
      name: 'tool_ok',
      description: 'succeeds',
      parameters: { type: 'object', properties: {} },
      execute: async () => {
        executed.push('tool_ok')
        return { ok: true, data: 42 }
      },
    },
  ]

  let step = 0
  const llmStub = {
    async *streamTurn(): AsyncGenerator<LlmStreamChunk> {
      step += 1
      if (step === 1) {
        yield { type: 'tool_call', callId: 'err-1', name: 'tool_fail', args: {} }
        yield { type: 'tool_call', callId: 'ok-2', name: 'tool_ok', args: {} }
      } else {
        yield { type: 'text_delta', delta: 'done' }
      }
    },
  } as unknown as LlmRouterService

  const agent = new AgentLoopService(
    db,
    llmStub,
    makeSettingsStub(),
    makeWorkbenchStub(tools),
    new ConversationTurnLock(),
  )

  await agent.runTurn(conv!.id, { text: 'test error' }, () => {}, new AbortController().signal)
  assert.deepEqual(executed, ['tool_fail', 'tool_ok'])

  const rows = await db
    .select()
    .from(schema.messages)
    .where(eq(schema.messages.conversationId, conv!.id))
    .orderBy(asc(schema.messages.seq))
  const toolMsg = rows.find(r => r.role === 'tool')
  assert.ok(toolMsg)
  const parts = toolMsg.parts.filter((p): p is ToolResultPart => p.type === 'tool_result')
  assert.deepEqual(parts.map(p => p.callId), ['err-1', 'ok-2'])
  assert.equal(parts[0]?.isError, true)
  assert.equal(parts[1]?.isError, false)
})
