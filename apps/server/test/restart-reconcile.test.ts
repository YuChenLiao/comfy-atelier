import assert from 'node:assert/strict'
import { after, before, test } from 'node:test'
import { PGlite } from '@electric-sql/pglite'
import { drizzle } from 'drizzle-orm/pglite'
import { eq } from 'drizzle-orm'
import * as schema from '../src/database/schema.js'
import type { AtelierDb } from '../src/database/database.module.js'
import { RunSyncService } from '../src/workbench/run-sync.service.js'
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
  const [conv] = await db.insert(schema.conversations).values({ title: 'restart-test' }).returning()
  convId = conv!.id
})

after(async () => {
  if (client) await client.close()
})

test('reconcileOnStartup marks both missing-mem and stale-mem active runs as unknown with unconfirmed_after_restart and null finishedAt', async () => {
  await db.insert(schema.generationRuns).values([
    { promptId: 'missing-queued', conversationId: convId, workflowId: 'wf', state: 'queued' },
    { promptId: 'stale-running', conversationId: convId, workflowId: 'wf', state: 'running' },
    { promptId: 'mem-done', conversationId: convId, workflowId: 'wf', state: 'running' },
  ])

  const memMap = new Map<string, Record<string, unknown>>([
    // Simulates @cwb/core RunRegistry.load() marking active records as { state: 'unknown', stale: true }
    ['stale-running', { state: 'unknown', stale: true }],
    ['mem-done', { state: 'done', artifacts: [{ path: '/out/m.png' }], finishedAt: 1700000001000 }],
  ])

  const wb = {
    runtime: { driver: { runs: { get: (id: string) => memMap.get(id) } } },
  } as unknown as WorkbenchService

  const sync = new RunSyncService(db, wb)
  await sync.reconcileOnStartup()
  // Idempotent second call
  await sync.reconcileOnStartup()

  const [rMissing] = await db.select().from(schema.generationRuns).where(eq(schema.generationRuns.promptId, 'missing-queued'))
  const [rStale] = await db.select().from(schema.generationRuns).where(eq(schema.generationRuns.promptId, 'stale-running'))
  const [rDone] = await db.select().from(schema.generationRuns).where(eq(schema.generationRuns.promptId, 'mem-done'))

  assert.equal(rMissing?.state, 'unknown')
  assert.equal(rMissing?.error?.code, 'unconfirmed_after_restart')
  assert.equal(rMissing?.finishedAt, null)

  assert.equal(rStale?.state, 'unknown')
  assert.equal(rStale?.error?.code, 'unconfirmed_after_restart')
  assert.equal(rStale?.finishedAt, null)

  assert.equal(rDone?.state, 'done')
  assert.equal(rDone?.artifacts[0]?.path, '/out/m.png')
})
