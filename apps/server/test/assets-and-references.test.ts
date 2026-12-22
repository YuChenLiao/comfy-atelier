import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { test } from 'node:test'
import { PGlite } from '@electric-sql/pglite'
import { drizzle } from 'drizzle-orm/pglite'
import { asc, eq } from 'drizzle-orm'
import type { AssetRefPart, AtelierSseEvent, MessageDto, ToolResultPart } from '@atelier/shared'
import type { ToolSpec } from 'agent-comfyui-workbench-core'
import * as schema from '../src/database/schema.js'
import type { AtelierDb } from '../src/database/database.module.js'
import { AgentLoopService } from '../src/agent/agent-loop.service.js'
import { sanitizeHistoryMedia } from '../src/agent/agent-prompts.js'
import { ConversationTurnLock } from '../src/agent/conversation-turn-lock.service.js'
import { AssetsService } from '../src/assets/assets.service.js'
import { parseChatRequest } from '../src/chat/chat-request.js'
import { ConversationEventBus } from '../src/events/conversation-event-bus.service.js'
import { buildDeepSeekMessages } from '../src/llm/deepseek.adapter.js'
import type { LlmRouterService } from '../src/llm/llm-router.service.js'
import type { LlmStreamChunk } from '../src/llm/llm.types.js'
import type { SettingsService } from '../src/settings/settings.service.js'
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
`

async function createTestDb(): Promise<{ db: AtelierDb; close: () => Promise<void> }> {
  const client = new PGlite()
  await client.exec(DDL)
  const db = drizzle(client, { schema }) as unknown as AtelierDb
  return { db, close: () => client.close() }
}

test('parseChatRequest validates assetIds UUIDs and allows asset-only turns', () => {
  const validId = '11111111-1111-4111-8111-111111111111'
  const parsed = parseChatRequest({ text: '', assetIds: [validId, validId] })
  assert.deepEqual(parsed.assetIds, [validId])

  assert.throws(() => parseChatRequest({ text: 'hi', assetIds: ['not-a-uuid'] }))
  assert.throws(() => parseChatRequest({
    text: 'hi',
    assetIds: Array.from({ length: 9 }, (_, i) => `11111111-1111-4111-8111-11111111111${i}`),
  }))
})

test('AssetsService auto-ingests done runs (including initial-done), filters via PG, handles favorite & trash safely', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'atelier-assets-'))
  const img1 = path.join(tmpDir, 'portrait.png')
  const img2 = path.join(tmpDir, 'landscape.png')
  fs.writeFileSync(img1, Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))
  fs.writeFileSync(img2, Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))

  const { db, close } = await createTestDb()
  try {
    const [conv] = await db.insert(schema.conversations).values({ title: 'assets-conv' }).returning()
    const eventBus = new ConversationEventBus()
    const broadcasted: AtelierSseEvent[] = []
    eventBus.subscribeListener('other-conv', ev => broadcasted.push(ev))

    const fakeWb = {
      outputDir: tmpDir,
      isAuthorizedPath: (p: string) => fs.existsSync(p) && path.resolve(p).startsWith(path.resolve(tmpDir)),
      getTools: () => [],
      runtime: {
        runs: { subscribe: () => () => {} },
        driver: { runs: { get: () => undefined, preview: () => undefined } },
      },
    } as unknown as WorkbenchService

    const runSync = new RunSyncService(db, fakeWb, eventBus)
    const assetsService = new AssetsService(db, fakeWb, runSync, eventBus)
    assetsService.onModuleInit()

    // Insert a run that is ALREADY done at INSERT time (P0-1 initial-done race)
    await db.insert(schema.generationRuns).values({
      promptId: 'p-batch-1',
      conversationId: conv!.id,
      workflowId: 'flux_t2i',
      state: 'done',
      vars: {
        prompt: '1girl, white hair, sakura',
        negative_prompt: 'blurry',
        seed: 20261124,
        checkpoint: 'flux_dev.safetensors',
      },
      artifacts: [
        { path: img1, width: 1024, height: 1536 },
        { path: img2, width: 1536, height: 1024 },
      ],
    })
    await runSync.onRunRegistered('p-batch-1', conv!.id)
    // Wait briefly for async onRunDone listener
    for (let i = 0; i < 20; i += 1) {
      const check = await assetsService.list()
      if (check.total === 2) break
      await new Promise(r => setTimeout(r, 15))
    }

    const all = await assetsService.list()
    assert.equal(all.total, 2)
    assert.deepEqual(all.workflows, ['flux_t2i'])
    assert.deepEqual(all.checkpoints, ['flux_dev.safetensors'])
    // Broadcast reached a subscriber on a DIFFERENT conversation
    assert.equal(broadcasted.filter(e => e.type === 'asset_created').length, 2)

    const portraits = await assetsService.list({ aspect: 'portrait' })
    assert.equal(portraits.total, 1)
    assert.equal(portraits.items[0]?.fileName, 'portrait.png')
    assert.equal(portraits.items[0]?.positivePrompt, '1girl, white hair, sakura')
    assert.equal(portraits.items[0]?.seed, '20261124')

    const a1 = portraits.items[0]!
    const a2 = (await assetsService.list({ aspect: 'landscape' })).items[0]!

    // One-to-many favorite sync with generation_runs.starred
    await assetsService.setFavorite(a1.id, true)
    await assetsService.setFavorite(a2.id, true)
    let [runRow] = await db.select().from(schema.generationRuns).where(eq(schema.generationRuns.promptId, 'p-batch-1'))
    assert.equal(runRow?.starred, true)

    // Unfavoriting only a1 keeps run.starred === true because a2 is still favorited
    await assetsService.setFavorite(a1.id, false)
    ;[runRow] = await db.select().from(schema.generationRuns).where(eq(schema.generationRuns.promptId, 'p-batch-1'))
    assert.equal(runRow?.starred, true)

    await assetsService.setFavorite(a2.id, false)
    ;[runRow] = await db.select().from(schema.generationRuns).where(eq(schema.generationRuns.promptId, 'p-batch-1'))
    assert.equal(runRow?.starred, false)

    // Trash -> permanent delete guard (cannot delete active asset directly)
    await assert.rejects(() => assetsService.deletePermanent(a1.id))
    await assetsService.trashMany([a1.id])
    assert.equal((await assetsService.list()).total, 1)
    assert.equal((await assetsService.listTrash()).total, 1)

    // Even if disk file was manually deleted (ENOENT), permanent delete succeeds without 403 deadlock
    fs.unlinkSync(img1)
    await assetsService.deletePermanent(a1.id)
    assert.equal((await assetsService.listTrash()).total, 0)

    runSync.onModuleDestroy()
    eventBus.onModuleDestroy()
  } finally {
    await close()
    fs.rmSync(tmpDir, { recursive: true, force: true })
  }
})

test('AgentLoopService resolves assetIds to AssetRefPart, sanitizes stale history refs, and exposes atelier_inspect_asset', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'atelier-ref-'))
  const img = path.join(tmpDir, 'hero.png')
  fs.writeFileSync(img, Buffer.from([0x89, 0x50, 0x4e, 0x47]))

  const { db, close } = await createTestDb()
  try {
    const [conv] = await db.insert(schema.conversations).values({ title: 'ref-conv' }).returning()
    const fakeWb = {
      outputDir: tmpDir,
      isAuthorizedPath: (p: string) => fs.existsSync(p) && path.resolve(p).startsWith(path.resolve(tmpDir)),
      getTools: (): ToolSpec[] => [],
      resolveUpload: () => undefined,
      runtime: {
        runs: { subscribe: () => () => {} },
        driver: { runs: { get: () => undefined, preview: () => undefined } },
      },
    } as unknown as WorkbenchService

    const runSync = new RunSyncService(db, fakeWb)
    const assetsService = new AssetsService(db, fakeWb, runSync)

    const [assetRow] = await db.insert(schema.assets).values({
      filePath: img,
      fileName: 'hero.png',
      kind: 'image',
      mime: 'image/png',
      width: 1024,
      height: 1536,
      workflowId: 'flux_t2i',
      checkpoint: 'flux.safetensors',
      positivePrompt: '1girl, silver hair, detailed dress',
      negativePrompt: 'lowres, bad hands',
      seed: '998877',
      vars: { prompt: '1girl, silver hair, detailed dress', steps: 28, cfg: 6.5 },
    }).returning()

    const fakeSettings = {
      resolve: async () => ({
        defaultProvider: 'deepseek' as const,
        defaultModel: 'deepseek-chat',
        reactiveFollowup: 'off' as const,
        deepseekApiKey: 'k',
        deepseekBaseUrl: 'https://api.deepseek.com',
        geminiApiKey: '',
        geminiBaseUrl: '',
      }),
    } as unknown as SettingsService

    let step = 0
    const seenToolNames: string[] = []
    const fakeLlm = {
      async *streamTurn(_p: string, input: { history: MessageDto[]; tools: Array<{ name: string }> }): AsyncIterable<LlmStreamChunk> {
        step += 1
        if (step === 1) {
          seenToolNames.push(...input.tools.map(t => t.name))
          const dsMsgs = buildDeepSeekMessages('sys', input.history)
          const firstUserContent = typeof dsMsgs[1]?.content === 'string' ? dsMsgs[1].content : ''
          assert.match(firstUserContent, new RegExp(`assetId=${assetRow!.id}`))
          assert.match(firstUserContent, /atelier_inspect_asset/)
          yield { type: 'tool_call', callId: 'insp-1', name: 'atelier_inspect_asset', args: { assetId: assetRow!.id } }
          return
        }
        yield { type: 'text_delta', delta: '已读取原图完整参数，准备修改发色。' }
      },
    } as unknown as LlmRouterService

    const loop = new AgentLoopService(db, fakeLlm, fakeSettings, fakeWb, new ConversationTurnLock(), undefined, runSync, undefined, assetsService)
    const events: AtelierSseEvent[] = []
    await loop.runTurn(
      conv!.id,
      { text: '把发色改成金色', assetIds: [assetRow!.id] },
      ev => events.push(ev),
      new AbortController().signal,
    )

    assert.ok(seenToolNames.includes('atelier_inspect_asset'))
    const msgs = await db.select().from(schema.messages).where(eq(schema.messages.conversationId, conv!.id)).orderBy(asc(schema.messages.seq))
    const userAssetPart = msgs[0]?.parts.find((p): p is AssetRefPart => p.type === 'asset_ref')
    assert.equal(userAssetPart?.assetId, assetRow!.id)

    const toolMsg = msgs.find(m => m.role === 'tool')
    const toolResult = toolMsg?.parts[0] as ToolResultPart | undefined
    assert.equal(toolResult?.isError, false)
    assert.equal((toolResult?.result as { positivePrompt?: string })?.positivePrompt, '1girl, silver hair, detailed dress')
    assert.equal((toolResult?.result as { vars?: { steps?: number } })?.vars?.steps, 28)

    // History sanitization must redact asset_ref once file is removed/unauthorized
    fs.unlinkSync(img)
    const sanitized = sanitizeHistoryMedia(
      [{ id: 'h1', conversationId: conv!.id, role: 'user', parts: [userAssetPart!], createdAt: '2026-01-01T00:00:00Z' }],
      p => fakeWb.isAuthorizedPath(p),
    )
    assert.equal(sanitized[0]?.parts[0]?.type, 'text')
    assert.match((sanitized[0]?.parts[0] as { text: string }).text, /已省略/)
  } finally {
    await close()
    fs.rmSync(tmpDir, { recursive: true, force: true })
  }
})
