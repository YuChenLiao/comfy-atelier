import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'
import { PGlite } from '@electric-sql/pglite'
import { drizzle } from 'drizzle-orm/pglite'
import { eq } from 'drizzle-orm'
import * as schema from '../src/database/schema.js'
import type { AtelierDb } from '../src/database/database.module.js'
import { ConversationsController } from '../src/chat/conversations.controller.js'
import { AssetsService } from '../src/assets/assets.service.js'
import { buildStoreZip, crc32, sanitizeZipEntryName, stripPngMetadata } from '../src/assets/asset-zip-export.js'
import { ConversationTurnLock } from '../src/agent/conversation-turn-lock.service.js'
import { FollowupQueueService } from '../src/agent/followup-queue.service.js'
import type { SettingsService } from '../src/settings/settings.service.js'
import type { RunSyncService } from '../src/workbench/run-sync.service.js'
import type { WorkbenchService } from '../src/workbench/workbench.service.js'

function makePngChunk(type: string, data: Buffer): Buffer {
  const typeBuf = Buffer.from(type, 'ascii')
  const lenBuf = Buffer.alloc(4)
  lenBuf.writeUInt32BE(data.length, 0)
  const crcBuf = Buffer.alloc(4)
  crcBuf.writeUInt32BE(crc32(Buffer.concat([typeBuf, data])), 0)
  return Buffer.concat([lenBuf, typeBuf, data, crcBuf])
}

function makeSyntheticComfyPng(): Buffer {
  const sig = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])
  const ihdr = makePngChunk('IHDR', Buffer.alloc(13))
  const textPrompt = makePngChunk('tEXt', Buffer.from('prompt\0{"1":{"class_type":"KSampler"}}', 'latin1'))
  const itxtWorkflow = makePngChunk('iTXt', Buffer.from('workflow\0\0\0\0\0{"nodes":[]}', 'utf8'))
  const idat = makePngChunk('IDAT', Buffer.from([0x78, 0x9c, 0x03, 0x00, 0x00, 0x00, 0x00, 0x01]))
  const iend = makePngChunk('IEND', Buffer.alloc(0))
  return Buffer.concat([sig, ihdr, textPrompt, itxtWorkflow, idat, iend])
}

async function createTestDb(): Promise<{ pg: PGlite; db: AtelierDb }> {
  const pg = new PGlite()
  await pg.exec(`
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
  return { pg, db: drizzle(pg, { schema }) as unknown as AtelierDb }
}

test('stripPngMetadata removes tEXt/iTXt chunks losslessly while preserving IHDR/IDAT/IEND', () => {
  const original = makeSyntheticComfyPng()
  assert.ok(original.includes(Buffer.from('KSampler')))
  assert.ok(original.includes(Buffer.from('workflow')))

  const stripped = stripPngMetadata(original)
  assert.equal(stripped.includes(Buffer.from('tEXt')), false)
  assert.equal(stripped.includes(Buffer.from('iTXt')), false)
  assert.equal(stripped.includes(Buffer.from('KSampler')), false)
  assert.ok(stripped.includes(Buffer.from('IHDR')))
  assert.ok(stripped.includes(Buffer.from('IDAT')))
  assert.ok(stripped.includes(Buffer.from('IEND')))
  assert.ok(stripped.length < original.length)

  // Non-PNG buffers pass through untouched
  const nonPng = Buffer.from('not a png file')
  assert.equal(stripPngMetadata(nonPng).equals(nonPng), true)
})

test('buildStoreZip and sanitizeZipEntryName build valid UTF-8 ZIP archives without path traversal or reserved Windows names', () => {
  const used = new Set<string>()
  const n1 = sanitizeZipEntryName('../../evil/樱花.png', used)
  const n2 = sanitizeZipEntryName('樱花.png', used)
  const n3 = sanitizeZipEntryName('CON.png', used)
  assert.equal(n1, '樱花.png')
  assert.equal(n2, '樱花 (2).png')
  assert.equal(n3, '_CON.png')

  const payload = Buffer.from('hello-zip-world')
  const zip = buildStoreZip([{ name: n1, data: payload }])
  // Local file header signature PK\x03\x04
  assert.equal(zip.readUInt32LE(0), 0x04034b50)
  // UTF-8 general purpose bit flag (bit 11 = 0x0800)
  assert.equal(zip.readUInt16LE(6), 0x0800)
  // EOCD signature PK\x05\x06 at tail
  assert.equal(zip.readUInt32LE(zip.length - 22), 0x06054b50)
  assert.ok(zip.includes(payload))
})

test('ConversationsController supports pin sorting, rename validation, updatedAt preservation, and ?q search', async () => {
  const { pg, db } = await createTestDb()
  try {
    const fakeSettings = {
      resolve: async () => ({ defaultProvider: 'deepseek', defaultModel: 'deepseek-chat', defaultThinkingLevel: 'auto' }),
    } as unknown as SettingsService
    const fakeWorkbench = { runtime: null } as unknown as WorkbenchService
    const turnLock = new ConversationTurnLock()
    const controller = new ConversationsController(
      db,
      fakeSettings,
      turnLock,
      fakeWorkbench,
      new FollowupQueueService(turnLock),
    )

    const c1 = await controller.create({ title: '旧的樱花立绘' })
    await db.update(schema.conversations).set({ updatedAt: new Date('2026-01-01T00:00:00Z') }).where(eq(schema.conversations.id, c1.id))
    const c2 = await controller.create({ title: '最新赛博夜景' })
    await db.update(schema.conversations).set({ updatedAt: new Date('2026-01-02T00:00:00Z') }).where(eq(schema.conversations.id, c2.id))

    // Initial order: c2 (newer) before c1 (older)
    const before = await controller.list()
    assert.deepEqual(before.conversations.map(c => c.id), [c2.id, c1.id])

    // Pin c1 -> floats above c2
    const pinnedC1 = await controller.update(c1.id, { pinned: true })
    assert.equal(pinnedC1.pinned, true)
    const afterPin = await controller.list()
    assert.deepEqual(afterPin.conversations.map(c => c.id), [c1.id, c2.id])

    // Unpin c1 -> updatedAt was preserved, so c2 returns to top
    await controller.update(c1.id, { pinned: false })
    const afterUnpin = await controller.list()
    assert.deepEqual(afterUnpin.conversations.map(c => c.id), [c2.id, c1.id])

    // Rename c1 succeeds; empty title rejected
    const renamed = await controller.update(c1.id, { title: '  白发少女精修  ' })
    assert.equal(renamed.title, '白发少女精修')
    await assert.rejects(() => controller.update(c1.id, { title: '   ' }), /会话标题不能为空/)

    // Empty PATCH {} is a safe no-op (must not crash Drizzle .set({}))
    const noop = await controller.update(c1.id, {})
    assert.equal(noop.title, '白发少女精修')

    // Search ?q filters case-insensitively (and handles duplicate array query params)
    const searchRes = await controller.list('赛博')
    assert.deepEqual(searchRes.conversations.map(c => c.id), [c2.id])
    const arraySearchRes = await controller.list(['赛博', '其他'])
    assert.deepEqual(arraySearchRes.conversations.map(c => c.id), [c2.id])
  } finally {
    await pg.close()
  }
})

test('AssetsService batch favorite syncs generation_runs.starred and exportZip supports optional PNG metadata stripping', async () => {
  const { pg, db } = await createTestDb()
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'atelier-m6d-zip-'))
  try {
    const file1 = path.join(tmpDir, 'img_one.png')
    const file2 = path.join(tmpDir, 'img_two.png')
    const pngBuf = makeSyntheticComfyPng()
    fs.writeFileSync(file1, pngBuf)
    fs.writeFileSync(file2, pngBuf)

    const [conv] = await db.insert(schema.conversations).values({ title: 'zip test' }).returning()
    await db.insert(schema.generationRuns).values({
      promptId: 'run-batch-1',
      conversationId: conv!.id,
      workflowId: 't2i',
      state: 'done',
      starred: false,
    })

    const [a1, a2] = await db.insert(schema.assets).values([
      { filePath: file1, fileName: 'img_one.png', kind: 'image', mime: 'image/png', promptId: 'run-batch-1', conversationId: conv!.id },
      { filePath: file2, fileName: 'img_two.png', kind: 'image', mime: 'image/png', promptId: 'run-batch-1', conversationId: conv!.id },
    ]).returning()

    const fakeWorkbench = {
      isAuthorizedPath: (p: string) => path.resolve(p).startsWith(path.resolve(tmpDir)),
    } as unknown as WorkbenchService
    const fakeRunSync = { onRunDone: () => {} } as unknown as RunSyncService
    const service = new AssetsService(db, fakeWorkbench, fakeRunSync)

    // Batch favorite both -> run becomes starred
    const favRes = await service.setFavoriteMany([a1!.id, a2!.id], true)
    assert.deepEqual(favRes, { updated: 2, favorite: true })
    const [runFav] = await db.select().from(schema.generationRuns).where(eq(schema.generationRuns.promptId, 'run-batch-1'))
    assert.equal(runFav?.starred, true)

    // Partial unfavorite (only a1) -> run stays starred because a2 is still favorite
    await service.setFavoriteMany([a1!.id], false)
    const [runPartial] = await db.select().from(schema.generationRuns).where(eq(schema.generationRuns.promptId, 'run-batch-1'))
    assert.equal(runPartial?.starred, true)

    // Unfavorite remaining a2 -> run becomes unstarred
    await service.setFavoriteMany([a2!.id], false)
    const [runCleared] = await db.select().from(schema.generationRuns).where(eq(schema.generationRuns.promptId, 'run-batch-1'))
    assert.equal(runCleared?.starred, false)

    // Export ZIP without stripping -> ComfyUI prompt metadata remains inside ZIP
    const rawZip = await service.exportZip([a1!.id, a2!.id], false)
    assert.equal(rawZip.exportedCount, 2)
    assert.equal(rawZip.buffer.includes(Buffer.from('KSampler')), true)

    // Export ZIP with stripMetadata=true -> ComfyUI tEXt/iTXt metadata is removed
    const cleanZip = await service.exportZip([a1!.id, a2!.id], true)
    assert.equal(cleanZip.exportedCount, 2)
    assert.equal(cleanZip.buffer.includes(Buffer.from('KSampler')), false)
    assert.equal(cleanZip.buffer.includes(Buffer.from('IHDR')), true)
    assert.ok(cleanZip.filename.endsWith('-clean.zip'))
  } finally {
    await pg.close()
    fs.rmSync(tmpDir, { recursive: true, force: true })
  }
})
