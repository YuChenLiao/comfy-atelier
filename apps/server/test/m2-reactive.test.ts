import assert from 'node:assert/strict'
import { test } from 'node:test'
import { PGlite } from '@electric-sql/pglite'
import { drizzle } from 'drizzle-orm/pglite'
import { asc, eq } from 'drizzle-orm'
import type { AtelierSseEvent, MessageDto, ReactiveFollowupMode, ToolResultPart } from '@atelier/shared'
import type { RunRegistryEvent, ToolSpec } from 'agent-comfyui-workbench-core'
import * as schema from '../src/database/schema.js'
import type { AtelierDb, DatabaseMeta } from '../src/database/database.module.js'
import { AgentLoopService } from '../src/agent/agent-loop.service.js'
import { REACTIVE_ALLOWED_TOOLS } from '../src/agent/agent-prompts.js'
import { ConversationTurnLock } from '../src/agent/conversation-turn-lock.service.js'
import { FollowupQueueService } from '../src/agent/followup-queue.service.js'
import { ConversationEventBus } from '../src/events/conversation-event-bus.service.js'
import { buildDeepSeekMessages } from '../src/llm/deepseek.adapter.js'
import { buildGeminiContents } from '../src/llm/gemini.adapter.js'
import type { LlmRouterService } from '../src/llm/llm-router.service.js'
import type { LlmStreamChunk } from '../src/llm/llm.types.js'
import { SettingsService } from '../src/settings/settings.service.js'
import { RunSyncService } from '../src/workbench/run-sync.service.js'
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
CREATE TABLE generation_runs (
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
CREATE TABLE app_settings (
  key text PRIMARY KEY,
  value jsonb NOT NULL,
  updated_at timestamptz NOT NULL DEFAULT now()
);
`

async function createTestDb(): Promise<{ db: AtelierDb; close: () => Promise<void> }> {
  const client = new PGlite()
  await client.exec(DDL)
  const db = drizzle(client, { schema }) as unknown as AtelierDb
  return { db, close: () => client.close() }
}

test('REACTIVE_ALLOWED_TOOLS allows read-only atelier_knowledge_search and atelier_critique_image', () => {
  assert.equal(REACTIVE_ALLOWED_TOOLS.has('atelier_knowledge_search'), true)
  assert.equal(REACTIVE_ALLOWED_TOOLS.has('atelier_critique_image'), true)
})

test('buildDeepSeekMessages and buildGeminiContents map NoticePart and merge adjacent user turns', () => {
  const history: MessageDto[] = [
    {
      id: 'm1',
      conversationId: 'c1',
      role: 'user',
      parts: [{ type: 'text', text: '画一只猫' }],
      createdAt: '2026-01-01T00:00:00.000Z',
    },
    {
      id: 'm2',
      conversationId: 'c1',
      role: 'user',
      parts: [{ type: 'notice', text: '工作流 flux 出图完成' }],
      createdAt: '2026-01-01T00:00:01.000Z',
    },
    {
      id: 'm3',
      conversationId: 'c1',
      role: 'assistant',
      parts: [{ type: 'tool_call', callId: 'tc1', name: 'comfyui_runs', args: {} }],
      createdAt: '2026-01-01T00:00:02.000Z',
    },
    {
      id: 'm4',
      conversationId: 'c1',
      role: 'tool',
      parts: [{ type: 'tool_result', callId: 'tc1', name: 'comfyui_runs', result: { ok: true } }],
      createdAt: '2026-01-01T00:00:03.000Z',
    },
    {
      id: 'm5',
      conversationId: 'c1',
      role: 'user',
      parts: [{ type: 'notice', text: '第二批出图完成' }],
      createdAt: '2026-01-01T00:00:04.000Z',
    },
  ]

  const ds = buildDeepSeekMessages('sys', history)
  assert.equal(ds[0]?.role, 'system')
  assert.equal(ds[1]?.role, 'user')
  assert.equal(typeof ds[1]?.content, 'string')
  assert.match(ds[1]!.content as string, /画一只猫/)
  assert.match(ds[1]!.content as string, /\[后台任务通知\]\n工作流 flux 出图完成/)
  assert.equal(ds[2]?.role, 'assistant')
  assert.equal(ds[3]?.role, 'tool')
  assert.equal(ds[4]?.role, 'user')
  assert.equal(typeof ds[4]?.content, 'string')
  assert.match(ds[4]!.content as string, /第二批出图完成/)

  const gm = buildGeminiContents(history)
  // No two consecutive entries in Gemini contents may share role === 'user'
  for (let i = 1; i < gm.length; i += 1) {
    assert.notEqual(
      gm[i - 1]?.role === 'user' && gm[i]?.role === 'user',
      true,
      `Found consecutive user turns at index ${i - 1} and ${i}`,
    )
  }
  assert.equal(gm.length, 3) // [user(m1+m2), model(m3), user(tool_result m4 + notice m5)]
  assert.equal(gm[0]?.parts?.length, 2)
  assert.equal(gm[2]?.parts?.length, 2)
})

test('SettingsService persists reactiveFollowup and keeps synchronous cache in sync', async () => {
  const { db, close } = await createTestDb()
  try {
    const dbMeta: DatabaseMeta = { driver: 'pglite', pgvector: true, pgTrgm: true, close: async () => {} }
    const settings = new SettingsService(db, dbMeta)
    await settings.onModuleInit()
    assert.equal(settings.getReactiveFollowupSync(), 'done-only')

    const updatedOff = await settings.update({ reactiveFollowup: 'off' })
    assert.equal(updatedOff.reactiveFollowup, 'off')
    assert.equal(settings.getReactiveFollowupSync(), 'off')

    const updatedAll = await settings.update({ reactiveFollowup: 'all' })
    assert.equal(updatedAll.reactiveFollowup, 'all')
    assert.equal(settings.getReactiveFollowupSync(), 'all')
  } finally {
    await close()
  }
})

test('RunSyncService fans out preview/progress without DB writes and handles early submit race', async () => {
  const { db, close } = await createTestDb()
  try {
    const [conv] = await db.insert(schema.conversations).values({ title: 'sync-test' }).returning()
    const eventBus = new ConversationEventBus()
    const events: AtelierSseEvent[] = []
    eventBus.subscribeListener(conv!.id, ev => events.push(ev))

    let listener: ((ev: RunRegistryEvent) => void) | undefined
    const memMap = new Map<string, Record<string, unknown>>()
    let previewSeq = 0

    const fakeWb = {
      outputDir: 'C:\\tmp',
      isAuthorizedPath: () => true,
      getTools: () => [],
      getRunStatus: async () => null,
      runtime: {
        runs: {
          subscribe: (fn: (ev: RunRegistryEvent) => void) => {
            listener = fn
            return () => { listener = undefined }
          },
        },
        driver: {
          runs: {
            get: (pid: string) => memMap.get(pid),
            preview: (pid: string) => (previewSeq > 0 && memMap.has(pid) ? { mime: 'image/jpeg', bytes: new Uint8Array([1]), seq: previewSeq } : undefined),
          },
        },
      },
    } as unknown as WorkbenchService

    const runSync = new RunSyncService(db, fakeWb, eventBus)
    await runSync.onModuleInit()

    // Simulate spec.execute() emitting submit/done BEFORE DB INSERT completes
    runSync.registerCallConversation('call-early', conv!.id)
    const doneRec = {
      promptId: 'p-early',
      workflowId: 'wf-1',
      callId: 'call-early',
      seq: 1,
      state: 'done',
      submittedAt: Date.now(),
      finishedAt: Date.now(),
      artifacts: [{ path: '/out/fast.png', bytes: 100 }],
    }
    memMap.set('p-early', doneRec)
    listener?.({ kind: 'submit', promptId: 'p-early', record: doneRec as never })

    // Now DB insert arrives with initial queued state, followed by onRunRegistered
    await db.insert(schema.generationRuns).values({
      promptId: 'p-early',
      conversationId: conv!.id,
      workflowId: 'wf-1',
      state: 'queued',
    })
    await runSync.onRunRegistered('p-early', conv!.id)

    const [row] = await db.select().from(schema.generationRuns).where(eq(schema.generationRuns.promptId, 'p-early'))
    assert.equal(row?.state, 'done')
    assert.equal(row?.artifacts.length, 1)
    assert.ok(events.some(e => e.type === 'run_updated' && e.run.promptId === 'p-early' && e.run.state === 'done'))

    // Preview dropped event must emit previewDropped: true immediately without touching DB
    previewSeq = 3
    listener?.({ kind: 'preview_dropped', promptId: 'p-early' })
    const droppedEv = events.find(e => e.type === 'run_updated' && e.previewDropped === true)
    assert.ok(droppedEv)

    runSync.onModuleDestroy()
    eventBus.onModuleDestroy()
  } finally {
    await close()
  }
})

test('FollowupQueue coalesces notices while busy, enforces read-only whitelist, and supports abort', async () => {
  const { db, close } = await createTestDb()
  try {
    const [conv] = await db.insert(schema.conversations).values({ title: '新画室对话' }).returning()
    const eventBus = new ConversationEventBus()
    const busEvents: AtelierSseEvent[] = []
    eventBus.subscribeListener(conv!.id, ev => busEvents.push(ev))

    let followupMode: ReactiveFollowupMode = 'done-only'
    const fakeSettings = {
      getReactiveFollowupSync: () => followupMode,
      resolve: async () => ({
        defaultProvider: 'deepseek' as const,
        defaultModel: 'deepseek-chat',
        reactiveFollowup: followupMode,
        deepseekApiKey: 'k',
        deepseekBaseUrl: 'https://api.deepseek.com',
        geminiApiKey: '',
        geminiBaseUrl: '',
      }),
    } as unknown as SettingsService

    let runToolCalled = false
    const fakeTools: ToolSpec[] = [
      {
        name: 'comfyui_run',
        description: 'run',
        parameters: { type: 'object', properties: {} },
        execute: async () => {
          runToolCalled = true
          return { ok: true, promptId: 'should-never-run' }
        },
      },
      {
        name: 'comfyui_runs',
        description: 'runs',
        parameters: { type: 'object', properties: {} },
        execute: async () => ({ ok: true, runs: [] }),
      },
    ]

    const fakeWb = {
      outputDir: 'C:\\tmp',
      isAuthorizedPath: () => true,
      getTools: () => fakeTools,
      resolveUpload: () => undefined,
      runtime: { driver: { runs: { get: () => undefined } } },
    } as unknown as WorkbenchService

    let llmCalls = 0
    let capturedReactiveSystem = ''
    let capturedReactiveTools: string[] = []
    const fakeLlm = {
      async *streamTurn(_provider: string, input: { systemPrompt: string; history: MessageDto[]; tools: Array<{ name: string }>; signal: AbortSignal }): AsyncIterable<LlmStreamChunk> {
        llmCalls += 1
        capturedReactiveSystem = input.systemPrompt
        capturedReactiveTools = input.tools.map(t => t.name)
        // Prefix Cache alignment: reactive turn carries the exact same system prompt and tools list as user turns
        assert.equal(input.tools.some(t => t.name === 'comfyui_run'), true)
        assert.equal(input.tools.some(t => t.name === 'comfyui_runs'), true)

        if (llmCalls === 1) {
          // Model tries to sneakily call comfyui_run AND atelier_enable_tools despite read-only guard
          yield { type: 'tool_call', callId: 'rogue-1', name: 'comfyui_run', args: {} }
          yield { type: 'tool_call', callId: 'rogue-2', name: 'atelier_enable_tools', args: { groups: ['edit'] } }
          return
        }
        yield { type: 'text_delta', delta: '后台 3 张图都已完成！' }
      },
    } as unknown as LlmRouterService

    const turnLock = new ConversationTurnLock()
    const queue = new FollowupQueueService(turnLock, fakeSettings, eventBus)
    queue.setDebounceMs(10)
    const loop = new AgentLoopService(db, fakeLlm, fakeSettings, fakeWb, turnLock, eventBus, undefined, queue)
    loop.onModuleInit()

    // 1. Hold lock to simulate active user turn; enqueue 3 notices while busy
    const release = turnLock.tryAcquire(conv!.id, { turnId: 'user-turn-1', source: 'user' })!
    queue.enqueue(conv!.id, '图 1 完成')
    queue.enqueue(conv!.id, '图 2 完成')
    queue.enqueue(conv!.id, '图 3 完成')
    assert.equal(queue.pendingCount(conv!.id), 3)
    assert.equal(llmCalls, 0)

    // Emit user turn_end before releasing lock (matching AgentLoopService invariant)
    eventBus.publish(conv!.id, { type: 'turn_end', conversationId: conv!.id, turnId: 'user-turn-1' })
    release()

    // Wait for reactive turn to drain & finish
    for (let i = 0; i < 40; i += 1) {
      if (busEvents.some(e => e.type === 'turn_end' && e.turnId !== 'user-turn-1')) break
      await new Promise(r => setTimeout(r, 25))
    }

    // All 3 notices merged into a single reactive turn (2 LLM steps due to blocked rogue tool call)
    assert.equal(runToolCalled, false, 'Reactive turn must block comfyui_run execution')
    const turnStarts = busEvents.filter(e => e.type === 'turn_start')
    assert.equal(turnStarts.length, 1)
    assert.equal(turnStarts[0]?.type === 'turn_start' && turnStarts[0].source, 'reactive')

    const userEndIdx = busEvents.findIndex(e => e.type === 'turn_end' && e.turnId === 'user-turn-1')
    const reactiveStartIdx = busEvents.findIndex(e => e.type === 'turn_start')
    assert.ok(userEndIdx >= 0 && reactiveStartIdx > userEndIdx, 'Reactive turn_start must come after user turn_end')

    const msgs = await db.select().from(schema.messages).where(eq(schema.messages.conversationId, conv!.id)).orderBy(asc(schema.messages.seq))
    assert.equal(msgs[0]?.parts[0]?.type, 'notice')
    assert.match((msgs[0]?.parts[0] as { text: string }).text, /图 1 完成[\s\S]*图 2 完成[\s\S]*图 3 完成/)

    const toolMsg = msgs.find(m => m.role === 'tool')
    const toolResults = (toolMsg?.parts ?? []).filter(p => p.type === 'tool_result') as ToolResultPart[]
    assert.equal(toolResults.length, 2)
    assert.equal(toolResults[0]?.isError, true)
    assert.equal((toolResults[0]?.result as { code?: string })?.code, 'tool_not_allowed')
    assert.equal(toolResults[1]?.isError, true)
    assert.equal((toolResults[1]?.result as { code?: string })?.code, 'tool_not_allowed')

    // Reactive turn must NOT overwrite default title, enabled_tool_groups, or compact_before_seq
    const [convAfter] = await db.select().from(schema.conversations).where(eq(schema.conversations.id, conv!.id))
    assert.equal(convAfter?.title, '新画室对话')
    assert.deepEqual(convAfter?.enabledToolGroups, [])
    assert.equal(Number(convAfter?.compactBeforeSeq), 0)
    assert.ok(capturedReactiveSystem.includes('后台任务通知'))
    assert.equal(capturedReactiveTools.includes('comfyui_run'), true)

    // 2. When reactiveFollowup === 'off', enqueue is a no-op
    followupMode = 'off'
    const callsBefore = llmCalls
    queue.enqueue(conv!.id, '静默通知')
    await new Promise(r => setTimeout(r, 40))
    assert.equal(llmCalls, callsBefore)

    // 3. Abort during an active reactive turn via turnLock.abort
    followupMode = 'done-only'
    let abortObserved = false
    const slowLlm = {
      async *streamTurn(_p: string, input: { signal: AbortSignal }): AsyncIterable<LlmStreamChunk> {
        yield { type: 'text_delta', delta: '正在汇报...' }
        await new Promise<void>(resolve => {
          if (input.signal.aborted) {
            abortObserved = true
            resolve()
            return
          }
          input.signal.addEventListener('abort', () => {
            abortObserved = true
            resolve()
          }, { once: true })
        })
      },
    } as unknown as LlmRouterService
    const slowLoop = new AgentLoopService(db, slowLlm, fakeSettings, fakeWb, turnLock, eventBus, undefined, queue)
    const reactivePromise = slowLoop.runReactiveTurn(conv!.id, '长汇报测试')
    await new Promise(r => setTimeout(r, 20))
    assert.equal(turnLock.getActiveTurn(conv!.id)?.source, 'reactive')
    assert.equal(turnLock.abort(conv!.id), true)
    await reactivePromise
    assert.equal(abortObserved, true)
    assert.equal(turnLock.isLocked(conv!.id), false)

    queue.onModuleDestroy()
    eventBus.onModuleDestroy()
  } finally {
    await close()
  }
})
