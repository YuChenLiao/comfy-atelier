import assert from 'node:assert/strict'
import http from 'node:http'
import { test } from 'node:test'
import { PGlite } from '@electric-sql/pglite'
import { drizzle } from 'drizzle-orm/pglite'
import { asc, eq } from 'drizzle-orm'
import type { ReasoningPart, ToolResultPart } from '@atelier/shared'
import type { ToolSpec } from 'agent-comfyui-workbench-core'
import * as schema from '../src/database/schema.js'
import type { AtelierDb } from '../src/database/database.module.js'
import { AgentLoopService } from '../src/agent/agent-loop.service.js'
import { ConversationTurnLock } from '../src/agent/conversation-turn-lock.service.js'
import { DeepSeekAdapter } from '../src/llm/deepseek.adapter.js'
import type { LlmRouterService } from '../src/llm/llm-router.service.js'
import type { LlmStreamChunk } from '../src/llm/llm.types.js'
import type { SettingsService } from '../src/settings/settings.service.js'
import type { WorkbenchService } from '../src/workbench/workbench.service.js'

const DDL = `
CREATE TABLE conversations (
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
CREATE TABLE messages (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  seq bigserial NOT NULL,
  conversation_id uuid NOT NULL REFERENCES conversations(id) ON DELETE CASCADE,
  role text NOT NULL,
  parts jsonb NOT NULL DEFAULT '[]'::jsonb,
  token_usage jsonb,
  created_at timestamptz NOT NULL DEFAULT now()
);
`

test('DeepSeekAdapter reports parseError on malformed or non-object tool JSON instead of silently degrading to {}', async () => {
  const server = http.createServer((req, res) => {
    if (req.method === 'POST' && req.url === '/chat/completions') {
      res.writeHead(200, { 'content-type': 'text/event-stream' })
      res.write(
        `data: ${JSON.stringify({
          choices: [
            {
              delta: {
                tool_calls: [
                  { index: 0, id: 'bad-json-1', function: { name: 'comfyui_run', arguments: '{"workflow":' } },
                  { index: 1, id: 'non-obj-2', function: { name: 'comfyui_runs', arguments: '[1,2,3]' } },
                ],
              },
            },
          ],
        })}\n\n`,
      )
      res.write('data: [DONE]\n\n')
      res.end()
      return
    }
    res.writeHead(404)
    res.end()
  })

  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', () => resolve()))
  const addr = server.address()
  assert.ok(addr && typeof addr === 'object')
  const baseUrl = `http://127.0.0.1:${addr.port}`

  try {
    const adapter = new DeepSeekAdapter()
    const chunks: LlmStreamChunk[] = []
    for await (const c of adapter.streamTurn({
      model: 'deepseek-chat',
      systemPrompt: 'sys',
      history: [],
      tools: [],
      signal: new AbortController().signal,
      apiKey: 'test-key',
      baseUrl,
    })) {
      chunks.push(c)
    }

    const calls = chunks.filter(c => c.type === 'tool_call')
    assert.equal(calls.length, 2)
    assert.equal(calls[0]?.callId, 'bad-json-1')
    assert.ok(calls[0]?.parseError)
    assert.equal(calls[0]?.rawArguments, '{"workflow":')
    assert.equal(calls[1]?.callId, 'non-obj-2')
    assert.match(calls[1]?.parseError ?? '', /JSON 对象/)
  } finally {
    await new Promise<void>(resolve => server.close(() => resolve()))
  }
})

test('AgentLoopService preserves per-part Gemini thoughtSignatures and rejects malformed tool args without executing the tool', async () => {
  const client = new PGlite()
  await client.waitReady
  await client.exec(DDL)
  const db: AtelierDb = drizzle(client, { schema })

  try {
    const [conv] = await db.insert(schema.conversations).values({ title: 'edge-cases' }).returning()
    let toolExecuted = false
    const tools: ToolSpec[] = [
      {
        name: 'comfyui_run',
        description: 'run',
        parameters: { type: 'object', properties: {} },
        execute: async () => {
          toolExecuted = true
          return { ok: true }
        },
      },
    ]

    let step = 0
    const llmStub = {
      async *streamTurn(): AsyncGenerator<LlmStreamChunk> {
        step += 1
        if (step === 1) {
          yield { type: 'reasoning_delta', delta: 'first thought' }
          yield { type: 'reasoning_signature', thoughtSignature: 'sig-part-1' }
          yield { type: 'reasoning_delta', delta: 'second thought' }
          yield { type: 'reasoning_signature', thoughtSignature: 'sig-part-2' }
          yield {
            type: 'tool_call',
            callId: 'call-bad-json',
            name: 'comfyui_run',
            args: {},
            thoughtSignature: 'sig-tool-1',
            parseError: 'Unexpected end of JSON input',
            rawArguments: '{"workflow":',
          }
        } else {
          yield { type: 'text_delta', delta: 'fixed' }
        }
      },
    } as unknown as LlmRouterService

    const settingsStub = {
      resolve: async () => ({
        defaultProvider: 'gemini',
        defaultModel: 'gemini-2.5-pro',
        deepseekApiKey: '',
        deepseekBaseUrl: '',
        geminiApiKey: 'k',
        geminiBaseUrl: '',
      }),
    } as unknown as SettingsService

    const wbStub = {
      outputDir: '/tmp',
      getTools: () => tools,
      isAuthorizedPath: () => true,
      resolveUpload: () => undefined,
    } as unknown as WorkbenchService

    const agent = new AgentLoopService(db, llmStub, settingsStub, wbStub, new ConversationTurnLock())
    await agent.runTurn(conv!.id, { text: 'test' }, () => {}, new AbortController().signal)

    // Tool must NOT execute when JSON arguments failed to parse
    assert.equal(toolExecuted, false)

    const rows = await db
      .select()
      .from(schema.messages)
      .where(eq(schema.messages.conversationId, conv!.id))
      .orderBy(asc(schema.messages.seq))

    const asst = rows.find(r => r.role === 'assistant')
    assert.ok(asst)
    const reasonings = asst.parts.filter((p): p is ReasoningPart => p.type === 'reasoning')
    assert.equal(reasonings.length, 2)
    assert.deepEqual(reasonings[0], { type: 'reasoning', text: 'first thought', thoughtSignature: 'sig-part-1' })
    assert.deepEqual(reasonings[1], { type: 'reasoning', text: 'second thought', thoughtSignature: 'sig-part-2' })

    const toolMsg = rows.find(r => r.role === 'tool')
    assert.ok(toolMsg)
    const toolRes = toolMsg.parts.find((p): p is ToolResultPart => p.type === 'tool_result')
    assert.equal(toolRes?.isError, true)
    assert.equal((toolRes?.result as { code?: string }).code, 'invalid_tool_arguments')
  } finally {
    await client.close()
  }
})
