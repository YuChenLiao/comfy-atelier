import assert from 'node:assert/strict'
import test from 'node:test'
import { PGlite } from '@electric-sql/pglite'
import { eq } from 'drizzle-orm'
import { drizzle } from 'drizzle-orm/pglite'
import { AnalyticsService } from '../src/analytics/analytics.service.js'
import { estimateUsageCostUsd } from '../src/analytics/pricing.js'
import type { AtelierDb } from '../src/database/database.module.js'
import * as schema from '../src/database/schema.js'
import { conversations, generationRuns, messages } from '../src/database/schema.js'
import { parseAutoCompactMode, parseAutoCompactThreshold } from '../src/settings/settings-parsers.js'
import { queryRunLineage } from '../src/workbench/lineage-query.js'

async function createTestDb(): Promise<{ db: AtelierDb; close: () => Promise<void> }> {
  const client = new PGlite()
  await client.exec(`
    CREATE TABLE conversations (
      id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      title text NOT NULL DEFAULT '新画室对话',
      provider text NOT NULL DEFAULT 'deepseek',
      model text NOT NULL DEFAULT 'deepseek-chat',
      thinking_level text NOT NULL DEFAULT 'auto',
      mode_id text NOT NULL DEFAULT 'free',
      mode_snapshot jsonb,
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
    CREATE TABLE assets (
      id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      file_path text NOT NULL UNIQUE,
      file_name text NOT NULL,
      kind text NOT NULL DEFAULT 'image',
      mime text NOT NULL DEFAULT 'image/png',
      bytes integer,
      width integer,
      height integer,
      prompt_id text REFERENCES generation_runs(prompt_id) ON DELETE SET NULL,
      conversation_id uuid REFERENCES conversations(id) ON DELETE SET NULL,
      workflow_id text NOT NULL DEFAULT '',
      checkpoint text NOT NULL DEFAULT '',
      positive_prompt text NOT NULL DEFAULT '',
      negative_prompt text NOT NULL DEFAULT '',
      seed text NOT NULL DEFAULT '',
      vars jsonb NOT NULL DEFAULT '{}'::jsonb,
      favorite boolean NOT NULL DEFAULT false,
      trashed_at timestamptz,
      parent_prompt_id text,
      parent_asset_id uuid,
      created_at timestamptz NOT NULL DEFAULT now()
    );
  `)
  const db = drizzle(client, { schema }) as unknown as AtelierDb
  return { db, close: () => client.close() }
}

test('M7-C lineage query walks multi-hop ancestors, handles cycles safely, and lists direct children', async () => {
  const { db, close } = await createTestDb()
  try {
    const [conv] = await db.insert(conversations).values({ title: 'Lineage Test' }).returning()
    const cid = conv!.id

    await db.insert(generationRuns).values([
      { promptId: 'p-root', conversationId: cid, workflowId: 't2i', state: 'done', vars: { seed: 100 }, artifacts: [{ path: '/tmp/root.png' }] },
      { promptId: 'p-mid', conversationId: cid, workflowId: 'i2i', state: 'done', parentPromptId: 'p-root', vars: { seed: 200 }, artifacts: [{ path: '/tmp/mid.png' }] },
      { promptId: 'p-child-1', conversationId: cid, workflowId: 'upscale', state: 'done', parentPromptId: 'p-mid', vars: { seed: 301 }, artifacts: [{ path: '/tmp/c1.png' }] },
      { promptId: 'p-child-2', conversationId: cid, workflowId: 'inpaint', state: 'done', parentPromptId: 'p-mid', vars: { seed: 302 }, artifacts: [{ path: '/tmp/c2.png' }] },
    ])

    const lineage = await queryRunLineage(db, 'p-mid')
    assert.equal(lineage.current?.promptId, 'p-mid')
    assert.deepEqual(lineage.ancestors.map(a => a.promptId), ['p-root'])
    assert.deepEqual(lineage.children.map(c => c.promptId).sort(), ['p-child-1', 'p-child-2'])

    // Cycle safety: point root back to p-mid and ensure termination
    await db.update(generationRuns).set({ parentPromptId: 'p-mid' }).where(eq(generationRuns.promptId, 'p-root'))
    const cyclic = await queryRunLineage(db, 'p-mid', { isAuthorizedPath: p => p.startsWith('/tmp/') })
    assert.deepEqual(cyclic.ancestors.map(a => a.promptId), ['p-root'])
    assert.equal(cyclic.current?.filePath, '/tmp/mid.png')

    // Unauthorized paths are redacted to null
    const redacted = await queryRunLineage(db, 'p-mid', { isAuthorizedPath: () => false })
    assert.equal(redacted.current?.filePath, null)
  } finally {
    await close()
  }
})

test('M7-C AnalyticsService aggregates prompt cache hit rates, per-model breakdown, daily trend, and cost estimation', async () => {
  const { db, close } = await createTestDb()
  try {
    const [dsConv] = await db.insert(conversations).values({
      title: 'DS Conv',
      provider: 'deepseek',
      model: 'deepseek-chat',
    }).returning()
    const [gmConv] = await db.insert(conversations).values({
      title: 'GM Conv',
      provider: 'gemini',
      model: 'gemini-2.5-pro',
    }).returning()

    await db.insert(messages).values([
      {
        conversationId: dsConv!.id,
        role: 'assistant',
        parts: [{ type: 'text', text: 'ok' }],
        tokenUsage: { promptTokens: 10_000, cachedTokens: 8_000, completionTokens: 500, totalTokens: 10_500 },
      },
      {
        conversationId: gmConv!.id,
        role: 'assistant',
        parts: [{ type: 'text', text: 'ok' }],
        tokenUsage: { promptTokens: 20_000, cachedTokens: 10_000, completionTokens: 1_000, totalTokens: 21_000 },
      },
    ])

    const svc = new AnalyticsService(db)
    const dashboard = await svc.getUsageDashboard(14)
    assert.equal(dashboard.rangeDays, 14)
    assert.equal(dashboard.totals.turns, 2)
    assert.equal(dashboard.totals.promptTokens, 30_000)
    assert.equal(dashboard.totals.cachedTokens, 18_000)
    assert.equal(dashboard.totals.cacheHitRate, 0.6)
    assert.equal(dashboard.byModel.length, 2)
    assert.equal(dashboard.byModel[0]?.model, 'gemini-2.5-pro')
    assert.equal(dashboard.daily.length, 1)
    assert.ok(dashboard.totals.estimatedCostUsd > 0)
    assert.ok(dashboard.pricingNote.includes('仅供参考'))

    // Clamps days to [1, 90]
    const clamped = await svc.getUsageDashboard(999)
    assert.equal(clamped.rangeDays, 90)

    // Cost with cache hit is strictly lower than without cache hit
    const noCache = estimateUsageCostUsd('deepseek', 'deepseek-chat', 100_000, 0, 10_000)
    const withCache = estimateUsageCostUsd('deepseek', 'deepseek-chat', 100_000, 80_000, 10_000)
    assert.ok(withCache < noCache)
  } finally {
    await close()
  }
})

test('M7-C auto-compact settings parsers validate and clamp cleanly', () => {
  assert.equal(parseAutoCompactMode('suggest'), 'suggest')
  assert.equal(parseAutoCompactMode('auto'), 'auto')
  assert.equal(parseAutoCompactMode('invalid'), 'suggest')
  assert.equal(parseAutoCompactThreshold(64_000), 64_000)
  assert.equal(parseAutoCompactThreshold(1000), 16_000)
  assert.equal(parseAutoCompactThreshold(999_999), 256_000)
})
