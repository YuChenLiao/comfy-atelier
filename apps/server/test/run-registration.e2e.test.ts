import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { after, before, test } from 'node:test'
import { PGlite } from '@electric-sql/pglite'
import { drizzle } from 'drizzle-orm/pglite'
import { eq } from 'drizzle-orm'
import type { AtelierSseEvent } from '@atelier/shared'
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
  tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'atelier-run-reg-'))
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

function makeWorkbenchStub(tools: ToolSpec[], memRuns = new Map<string, { state: string }>()): WorkbenchService {
  return {
    outputDir: tempDir,
    runtime: {
      driver: {
        runs: {
          get: (id: string) => memRuns.get(id),
        },
      },
    },
    getTools: () => tools,
    isAuthorizedPath: () => true,
    resolveUpload: () => undefined,
  } as unknown as WorkbenchService
}

test('comfyui_run({ promptId }) resume poll does not re-register or regress a done run back to queued', async () => {
  const [conv] = await db.insert(schema.conversations).values({ title: 'resume-no-regress' }).returning()
  await db.insert(schema.generationRuns).values({
    promptId: 'pid-done',
    conversationId: conv!.id,
    workflowId: 'wf-1',
    state: 'done',
    artifacts: [{ path: '/out/done.png', width: 512, height: 512 }],
    finishedAt: new Date(),
  })

  const tools: ToolSpec[] = [
    {
      name: 'comfyui_run',
      description: 'run or resume',
      parameters: { type: 'object', properties: {} },
      execute: async () => ({ ok: true, promptId: 'pid-done', pending: true }),
    },
  ]

  let step = 0
  const llmStub = {
    async *streamTurn(): AsyncGenerator<LlmStreamChunk> {
      step += 1
      if (step === 1) {
        yield { type: 'tool_call', callId: 'c1', name: 'comfyui_run', args: { promptId: 'pid-done' } }
      } else {
        yield { type: 'text_delta', delta: 'checked' }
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

  const events: AtelierSseEvent[] = []
  await agent.runTurn(conv!.id, { text: 'check status' }, ev => events.push(ev), new AbortController().signal)

  assert.equal(events.some(e => e.type === 'run_registered'), false)
  const [row] = await db.select().from(schema.generationRuns).where(eq(schema.generationRuns.promptId, 'pid-done'))
  assert.equal(row?.state, 'done')
  assert.equal(row?.artifacts.length, 1)
})

test('duplicate promptId submission never regresses existing done/failed/running state in DB', async () => {
  const [conv] = await db.insert(schema.conversations).values({ title: 'dup-prompt' }).returning()
  await db.insert(schema.generationRuns).values([
    {
      promptId: 'pid-dup-done',
      conversationId: conv!.id,
      workflowId: 'wf-1',
      state: 'done',
      artifacts: [{ path: '/out/1.png' }],
      finishedAt: new Date(),
    },
    {
      promptId: 'pid-dup-running',
      conversationId: conv!.id,
      workflowId: 'wf-1',
      state: 'running',
      artifacts: [],
    },
  ])

  const tools: ToolSpec[] = [
    {
      name: 'comfyui_run',
      description: 'run',
      parameters: { type: 'object', properties: {} },
      execute: async args => ({
        ok: true,
        promptId: (args as { tag?: string }).tag === 'done' ? 'pid-dup-done' : 'pid-dup-running',
      }),
    },
  ]

  let step = 0
  const llmStub = {
    async *streamTurn(): AsyncGenerator<LlmStreamChunk> {
      step += 1
      if (step === 1) {
        yield { type: 'tool_call', callId: 'c1', name: 'comfyui_run', args: { workflow: { id: 'wf-1' }, tag: 'done' } }
        yield { type: 'tool_call', callId: 'c2', name: 'comfyui_run', args: { workflow: { id: 'wf-1' }, tag: 'running' } }
      } else {
        yield { type: 'text_delta', delta: 'ok' }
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

  await agent.runTurn(conv!.id, { text: 'dup submit' }, () => {}, new AbortController().signal)

  const [doneRow] = await db.select().from(schema.generationRuns).where(eq(schema.generationRuns.promptId, 'pid-dup-done'))
  const [runningRow] = await db.select().from(schema.generationRuns).where(eq(schema.generationRuns.promptId, 'pid-dup-running'))
  assert.equal(doneRow?.state, 'done')
  assert.equal(doneRow?.artifacts.length, 1)
  assert.equal(runningRow?.state, 'running')
})

test('comfyui_run_batch persists per-item effectiveVars, workflowId, and string[] artifacts', async () => {
  const [conv] = await db.insert(schema.conversations).values({ title: 'batch-vars' }).returning()
  const tools: ToolSpec[] = [
    {
      name: 'comfyui_run_batch',
      description: 'batch',
      parameters: { type: 'object', properties: {} },
      execute: async () => ({
        ok: true,
        results: [
          {
            index: 0,
            ok: true,
            promptId: 'batch-p1',
            workflowId: 'wf-a',
            effectiveVars: { prompt: 'cat', seed: 11, cfg: 5 },
            artifacts: ['/out/batch-1.png'],
          },
          {
            index: 1,
            ok: true,
            promptId: 'batch-p2',
            workflowId: 'wf-a',
            effectiveVars: { prompt: 'cat', seed: 22, cfg: 7 },
            pending: true,
          },
          {
            index: 2,
            ok: true,
            promptId: 'batch-p3',
            workflowId: 'wf-b',
            effectiveVars: { prompt: 'dog', seed: 33, cfg: 8 },
            artifacts: ['/out/batch-3a.png', '/out/batch-3b.png'],
          },
        ],
      }),
    },
  ]

  let step = 0
  const llmStub = {
    async *streamTurn(): AsyncGenerator<LlmStreamChunk> {
      step += 1
      if (step === 1) {
        yield {
          type: 'tool_call',
          callId: 'batch-call-1',
          name: 'comfyui_run_batch',
          args: { workflow: { id: 'wf-a' }, grid: { cfg: [5, 7, 8] } },
        }
      } else {
        yield { type: 'text_delta', delta: 'batch submitted' }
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

  await agent.runTurn(conv!.id, { text: 'run batch' }, () => {}, new AbortController().signal)

  const [r1] = await db.select().from(schema.generationRuns).where(eq(schema.generationRuns.promptId, 'batch-p1'))
  const [r2] = await db.select().from(schema.generationRuns).where(eq(schema.generationRuns.promptId, 'batch-p2'))
  const [r3] = await db.select().from(schema.generationRuns).where(eq(schema.generationRuns.promptId, 'batch-p3'))

  assert.equal(r1?.workflowId, 'wf-a')
  assert.deepEqual(r1?.vars, { prompt: 'cat', seed: 11, cfg: 5 })
  assert.equal(r1?.state, 'done')
  assert.deepEqual(r1?.artifacts, [{ path: '/out/batch-1.png' }])

  assert.equal(r2?.workflowId, 'wf-a')
  assert.deepEqual(r2?.vars, { prompt: 'cat', seed: 22, cfg: 7 })
  assert.equal(r2?.state, 'queued')
  assert.deepEqual(r2?.artifacts, [])

  assert.equal(r3?.workflowId, 'wf-b')
  assert.deepEqual(r3?.vars, { prompt: 'dog', seed: 33, cfg: 8 })
  assert.equal(r3?.state, 'done')
  assert.deepEqual(r3?.artifacts, [{ path: '/out/batch-3a.png' }, { path: '/out/batch-3b.png' }])
})
