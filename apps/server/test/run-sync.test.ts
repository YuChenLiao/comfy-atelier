import assert from 'node:assert/strict'
import { after, before, test } from 'node:test'
import { PGlite } from '@electric-sql/pglite'
import { drizzle } from 'drizzle-orm/pglite'
import { eq } from 'drizzle-orm'
import { RunRegistry } from 'agent-comfyui-workbench-core'
import type { ToolSpec } from 'agent-comfyui-workbench-core'
import * as schema from '../src/database/schema.js'
import type { AtelierDb } from '../src/database/database.module.js'
import { RunSyncService } from '../src/workbench/run-sync.service.js'
import { WorkbenchService } from '../src/workbench/workbench.service.js'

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

let client: PGlite
let db: AtelierDb
let convId: string

before(async () => {
  client = new PGlite()
  await client.waitReady
  await client.exec(DDL)
  db = drizzle(client, { schema })
  const [conv] = await db.insert(schema.conversations).values({ title: 'sync-test' }).returning()
  convId = conv!.id
})

after(async () => {
  if (client) await client.close()
})

function makeWorkbench(
  memMap: Map<string, Record<string, unknown>>,
  tools: ToolSpec[] = [],
  outputDir = '/atelier/output',
): WorkbenchService {
  const wb = Object.create(WorkbenchService.prototype) as WorkbenchService
  Object.defineProperty(wb, 'db', { value: db, writable: true })
  Object.defineProperty(wb, 'outputDir', { get: () => outputDir })
  Object.defineProperty(wb, 'runtime', {
    value: {
      driver: {
        runs: {
          get: (id: string) => memMap.get(id),
          preview: () => undefined,
        },
      },
    },
    writable: true,
  })
  wb.getTools = () => tools
  return wb
}

test('syncOnce updates DB from memory without GET /status and clears error when recovering unknown -> running', async () => {
  await db.insert(schema.generationRuns).values([
    { promptId: 'sync-1', conversationId: convId, workflowId: 'wf', state: 'running', artifacts: [] },
    {
      promptId: 'sync-2',
      conversationId: convId,
      workflowId: 'wf',
      state: 'unknown',
      error: { code: 'unconfirmed_after_restart', message: 'restart' },
      finishedAt: new Date(),
    },
    {
      promptId: 'sync-done',
      conversationId: convId,
      workflowId: 'wf',
      state: 'done',
      artifacts: [{ path: '/out/keep.png' }],
      finishedAt: new Date(),
    },
  ])

  const memMap = new Map<string, Record<string, unknown>>([
    ['sync-1', { state: 'done', artifacts: [{ path: '/out/1.png', width: 512, height: 512 }], finishedAt: 1700000000000 }],
    ['sync-2', { state: 'running' }],
    ['sync-done', { state: 'queued' }],
  ])

  const sync = new RunSyncService(db, makeWorkbench(memMap))
  await sync.syncOnce()

  const [r1] = await db.select().from(schema.generationRuns).where(eq(schema.generationRuns.promptId, 'sync-1'))
  const [r2] = await db.select().from(schema.generationRuns).where(eq(schema.generationRuns.promptId, 'sync-2'))
  const [rDone] = await db.select().from(schema.generationRuns).where(eq(schema.generationRuns.promptId, 'sync-done'))

  assert.equal(r1?.state, 'done')
  assert.equal(r1?.artifacts.length, 1)
  assert.equal(r1?.finishedAt?.getTime(), 1700000000000)

  assert.equal(r2?.state, 'running')
  assert.equal(r2?.error, null)
  assert.equal(r2?.finishedAt, null)

  assert.equal(rDone?.state, 'done')
  assert.equal(rDone?.artifacts[0]?.path, '/out/keep.png')
})

test('WorkbenchService.getRunStatus is strictly read-only and does not write to DB', async () => {
  await db.insert(schema.generationRuns).values({
    promptId: 'readonly-1',
    conversationId: convId,
    workflowId: 'wf',
    state: 'queued',
    artifacts: [],
  })

  const memMap = new Map<string, Record<string, unknown>>([
    ['readonly-1', { state: 'done', artifacts: [{ path: '/out/ro.png' }], finishedAt: Date.now() }],
  ])

  const wb = makeWorkbench(memMap)
  const dto = await wb.getRunStatus('readonly-1')
  assert.equal(dto?.state, 'done')

  const [row] = await db.select().from(schema.generationRuns).where(eq(schema.generationRuns.promptId, 'readonly-1'))
  assert.equal(row?.state, 'queued')
})

test('recheckRun skips terminal runs, passes outputDir, and converges unknown -> done even when mem is missing', async () => {
  await db.insert(schema.generationRuns).values([
    {
      promptId: 'recheck-done',
      conversationId: convId,
      workflowId: 'wf',
      state: 'done',
      artifacts: [{ path: '/out/already.png' }],
      finishedAt: new Date(),
    },
    {
      promptId: 'recheck-unknown-evicted',
      conversationId: convId,
      workflowId: 'wf',
      state: 'unknown',
      error: { code: 'unconfirmed_after_restart', message: 'restart' },
    },
  ])

  const calls: Array<{ args: unknown; outputDir?: string }> = []
  const tools: ToolSpec[] = [
    {
      name: 'comfyui_run',
      description: 'run',
      parameters: { type: 'object', properties: {} },
      execute: async (args, exec) => {
        calls.push({ args, outputDir: exec?.outputDir })
        return {
          ok: true,
          promptId: 'recheck-unknown-evicted',
          artifacts: [{ path: '/atelier/output/recovered.png', width: 1024, height: 1024 }],
        }
      },
    },
  ]

  // memMap intentionally empty (evicted / missing from runs.json)
  const memMap = new Map<string, Record<string, unknown>>()
  const sync = new RunSyncService(db, makeWorkbench(memMap, tools, '/atelier/output'))

  // 1. Missing promptId returns null
  assert.equal(await sync.recheckRun('does-not-exist'), null)

  // 2. Terminal run does NOT invoke comfyui_run
  const doneStatus = await sync.recheckRun('recheck-done')
  assert.equal(doneStatus?.state, 'done')
  assert.equal(calls.length, 0)

  // 3. Unknown run invokes comfyui_run with { promptId, wait: false } and outputDir, and updates DB even without mem
  const recovered = await sync.recheckRun('recheck-unknown-evicted')
  assert.equal(calls.length, 1)
  assert.deepEqual(calls[0]?.args, { promptId: 'recheck-unknown-evicted', wait: false })
  assert.equal(calls[0]?.outputDir, '/atelier/output')
  assert.equal(recovered?.state, 'done')
  assert.equal(recovered?.artifacts?.[0]?.path, '/atelier/output/recovered.png')

  const [dbRow] = await db
    .select()
    .from(schema.generationRuns)
    .where(eq(schema.generationRuns.promptId, 'recheck-unknown-evicted'))
  assert.equal(dbRow?.state, 'done')
  assert.equal(dbRow?.artifacts[0]?.path, '/atelier/output/recovered.png')
})

test('RunSyncService starts and cleans up its periodic interval on module lifecycle', async () => {
  const sync = new RunSyncService(db, makeWorkbench(new Map()))
  await sync.onModuleInit()
  sync.onModuleDestroy()
  sync.onModuleDestroy() // idempotent
})

test('cancelRun cancels active runs via driver, marks DB cancelled, and is idempotent on terminal runs', async () => {
  await db.insert(schema.generationRuns).values([
    { promptId: 'cancel-active', conversationId: convId, workflowId: 'wf', state: 'running', artifacts: [] },
    {
      promptId: 'cancel-done',
      conversationId: convId,
      workflowId: 'wf',
      state: 'done',
      artifacts: [{ path: '/out/done.png' }],
      finishedAt: new Date(),
    },
  ])

  const cancelledIds: string[] = []
  const memMap = new Map<string, Record<string, unknown>>([
    ['cancel-active', { state: 'running' }],
    ['cancel-done', { state: 'done', artifacts: [{ path: '/out/done.png' }] }],
  ])

  const wb = makeWorkbench(memMap)
  const runsObj = (wb.runtime as unknown as { driver: { runs: Record<string, unknown> } }).driver.runs
  runsObj.cancel = async (pid: string) => {
    cancelledIds.push(pid)
    return true
  }
  runsObj.recordUpdate = (pid: string, patch: Record<string, unknown>) => {
    const cur = memMap.get(pid)
    if (cur) Object.assign(cur, patch)
  }

  const sync = new RunSyncService(db, wb)
  assert.equal(await sync.cancelRun('cancel-missing'), null)

  // Terminal run is not cancelled
  const doneRes = await sync.cancelRun('cancel-done')
  assert.equal(doneRes?.state, 'done')
  assert.deepEqual(cancelledIds, [])

  // Active run is cancelled in driver, mem, and DB
  const activeRes = await sync.cancelRun('cancel-active')
  assert.deepEqual(cancelledIds, ['cancel-active'])
  assert.equal(activeRes?.state, 'cancelled')

  const [dbRow] = await db.select().from(schema.generationRuns).where(eq(schema.generationRuns.promptId, 'cancel-active'))
  assert.equal(dbRow?.state, 'cancelled')
  assert.ok(dbRow?.finishedAt instanceof Date)
})

test('rerunFromRun invokes comfyui_rerun deterministically with zero LLM calls and persists new run in same conversation', async () => {
  await db.insert(schema.generationRuns).values({
    promptId: 'rerun-src-1',
    conversationId: convId,
    workflowId: 'wf-sdxl',
    workflowHash: 'hash-1',
    state: 'done',
    vars: { prompt: 'sakura girl', seed: 100 },
    artifacts: [{ path: '/atelier/output/src-1.png', width: 1024, height: 1024 }],
    finishedAt: new Date(),
  })

  const calls: Array<{ name: string; args: unknown; outputDir?: string }> = []
  const tools: ToolSpec[] = [
    {
      name: 'comfyui_rerun',
      description: 'rerun',
      parameters: { type: 'object', properties: {} },
      execute: async (args, exec) => {
        calls.push({ name: 'comfyui_rerun', args, outputDir: exec?.outputDir })
        return {
          ok: true,
          promptId: 'rerun-child-1',
          workflowId: 'wf-sdxl',
          effectiveVars: { prompt: 'sakura girl', seed: 98765 },
        }
      },
    },
  ]

  const memMap = new Map<string, Record<string, unknown>>([
    ['rerun-child-1', { state: 'queued' }],
  ])
  const wb = makeWorkbench(memMap, tools, '/atelier/output')
  wb.isAuthorizedPath = () => false

  const sync = new RunSyncService(db, wb)
  assert.equal(await sync.rerunFromRun('rerun-missing'), null)

  // Rejects unauthorized arbitrary path not belonging to source run
  await assert.rejects(
    () => sync.rerunFromRun('rerun-src-1', { artifactPath: '/etc/passwd' }),
    /授权/,
  )

  const created = await sync.rerunFromRun('rerun-src-1', { artifactPath: '/atelier/output/src-1.png' })
  assert.ok(created)
  assert.equal(created.promptId, 'rerun-child-1')
  assert.equal(created.conversationId, convId)
  assert.equal(created.toolCallId, 'rerun:rerun-src-1')
  assert.equal(created.state, 'queued')
  assert.deepEqual(created.vars, { prompt: 'sakura girl', seed: 98765 })
  assert.equal(calls.length, 1)
  assert.deepEqual(calls[0]?.args, { from: '/atelier/output/src-1.png', seed: 'random', wait: false })
  assert.equal(calls[0]?.outputDir, '/atelier/output')

  const [dbRow] = await db.select().from(schema.generationRuns).where(eq(schema.generationRuns.promptId, 'rerun-child-1'))
  assert.equal(dbRow?.conversationId, convId)
  assert.equal(dbRow?.toolCallId, 'rerun:rerun-src-1')
})

test('RunSyncService subscribes to @cwb/core RunRegistry events and converges DB immediately without timer ticks', async () => {
  const registry = new RunRegistry()
  registry.submit('evt-run-1', 'wf-evt')
  await db.insert(schema.generationRuns).values({
    promptId: 'evt-run-1',
    conversationId: convId,
    workflowId: 'wf-evt',
    state: 'queued',
    artifacts: [],
  })

  const wb = Object.create(WorkbenchService.prototype) as WorkbenchService
  Object.defineProperty(wb, 'db', { value: db, writable: true })
  Object.defineProperty(wb, 'outputDir', { get: () => '/atelier/output' })
  Object.defineProperty(wb, 'runtime', {
    value: {
      runs: registry,
      driver: {
        runs: {
          get: (id: string) => registry.get(id),
          preview: (id: string) => registry.preview(id),
        },
      },
    },
    writable: true,
  })

  const sync = new RunSyncService(db, wb)
  await sync.onModuleInit()
  try {
    registry.update('evt-run-1', {
      state: 'done',
      finishedAt: 1700000099000,
      artifacts: [{ path: '/atelier/output/evt.png', bytes: 1024, width: 512, height: 512 }],
    })

    // Allow microtask / async DB write triggered by synchronous subscribe event to flush
    for (let i = 0; i < 20; i += 1) {
      const [row] = await db.select().from(schema.generationRuns).where(eq(schema.generationRuns.promptId, 'evt-run-1'))
      if (row?.state === 'done') break
      await new Promise(resolve => setTimeout(resolve, 10))
    }

    const [row] = await db.select().from(schema.generationRuns).where(eq(schema.generationRuns.promptId, 'evt-run-1'))
    assert.equal(row?.state, 'done')
    assert.equal(row?.artifacts[0]?.path, '/atelier/output/evt.png')
    assert.equal(row?.finishedAt?.getTime(), 1700000099000)
  } finally {
    sync.onModuleDestroy()
  }
})
