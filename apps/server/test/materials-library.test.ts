import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { test } from 'node:test'
import { PGlite } from '@electric-sql/pglite'
import { drizzle } from 'drizzle-orm/pglite'
import { asc, eq } from 'drizzle-orm'
import { createMaterialRegistry, readZip } from 'agent-comfyui-workbench-core/materials'
import type { MaterialPackFile, MaterialPackProvider } from 'agent-comfyui-workbench-core/materials'
import type { ToolSpec } from 'agent-comfyui-workbench-core'
import type { AtelierSseEvent, MaterialRefPart, MessageDto, ToolResultPart } from '@atelier/shared'
import * as schema from '../src/database/schema.js'
import type { AtelierDb } from '../src/database/database.module.js'
import { AgentLoopService } from '../src/agent/agent-loop.service.js'
import { wrapCoreMaterialTool } from '../src/agent/atelier-tools.js'
import { ConversationTurnLock } from '../src/agent/conversation-turn-lock.service.js'
import { parseChatRequest } from '../src/chat/chat-request.js'
import { buildDeepSeekMessages } from '../src/llm/deepseek.adapter.js'
import { buildGeminiContents } from '../src/llm/gemini.adapter.js'
import type { LlmRouterService } from '../src/llm/llm-router.service.js'
import type { LlmStreamChunk } from '../src/llm/llm.types.js'
import { MaterialsService } from '../src/materials/materials.service.js'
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
CREATE TABLE material_entries (
  id text PRIMARY KEY,
  role text NOT NULL DEFAULT 'character',
  name text NOT NULL,
  en text,
  subtitle text,
  description text,
  taxonomy jsonb NOT NULL DEFAULT '["默认分类"]'::jsonb,
  tags jsonb NOT NULL DEFAULT '[]'::jsonb,
  prompt text,
  negative_prompt text,
  adult boolean NOT NULL DEFAULT false,
  media jsonb NOT NULL DEFAULT '[]'::jsonb,
  extra jsonb NOT NULL DEFAULT '{}'::jsonb,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE material_collections (
  id text PRIMARY KEY,
  name text NOT NULL,
  description text,
  palette text,
  refs jsonb NOT NULL DEFAULT '[]'::jsonb,
  prompt text,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
`

// Minimal valid 48-byte PNG header + payload passing >= 32 bytes & magic bytes check
const VALID_PNG = Buffer.concat([
  Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
  Buffer.alloc(48, 0x01),
])

async function createTestDb(): Promise<{ db: AtelierDb; close: () => Promise<void> }> {
  const client = new PGlite()
  await client.exec(DDL)
  const db = drizzle(client, { schema }) as unknown as AtelierDb
  return { db, close: () => client.close() }
}

test('parseChatRequest validates materialRefs and allows material-only turns', () => {
  const parsed = parseChatRequest({
    text: '',
    materialRefs: [
      { ref: 'personal:oc_01', kind: 'entry', slot: 'turnaround' },
      { ref: 'personal:oc_01', kind: 'entry', slot: 'turnaround' },
      { ref: 'atlas:col_1', kind: 'collection' },
    ],
  })
  assert.equal(parsed.materialRefs?.length, 2)
  assert.throws(() => parseChatRequest({ text: 'hi', materialRefs: [{ ref: '../escape' }] }))
  assert.throws(() => parseChatRequest({ text: 'hi', materialRefs: [{ ref: 'personal:a', path: '/etc/passwd' } as never] }))
})

test('MaterialsService persists personal entries/collections in PG, severs legacy driver personal(), and round-trips dsh ZIP cleanly', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'atelier-mats-'))
  const dirA = path.join(tmpDir, 'a')
  const dirB = path.join(tmpDir, 'b')
  const uploadsDir = path.join(tmpDir, 'uploads')
  fs.mkdirSync(uploadsDir, { recursive: true })

  const prevEnv = process.env.ATELIER_MATERIALS_DIR
  const { db: dbA, close: closeA } = await createTestDb()
  const { db: dbB, close: closeB } = await createTestDb()

  try {
    // Prepare mock registry with a sprite-sheet atlas entry + legacy driver.materials.personal()
    const registryA = createMaterialRegistry()
    const atlasProvider: MaterialPackProvider = {
      id: 'atlas',
      manifest: () => ({
        id: 'atlas',
        name: '外观图鉴',
        version: '1',
        kind: 'remote',
        writable: false,
        defaultRole: 'style',
        count: 1,
        adultCount: 0,
        safeCount: 1,
        collectionCount: 0,
        roles: { style: 1 },
        facets: [],
      }),
      search: () => ({ items: [], total: 0 }),
      get: id => (id === 'XG001' ? {
        id: 'XG001',
        role: 'style',
        name: '赛博朋克',
        en: 'cyberpunk',
        taxonomy: ['画风'],
        tags: ['neon'],
        prompt: 'cyberpunk, neon lighting',
        media: [{
          slot: 'main',
          label: '主图',
          thumb: 'sheets/s1.webp',
          full: 'sheets/s1.webp',
          crop: { kind: 'grid', col: 0, row: 0, cols: 3, rows: 3 },
        }],
      } : undefined),
      fetchImage: async () => ({ buffer: VALID_PNG, mediaType: 'image/png', from: 'memory' }),
      materialize: async () => ({ file: '', mediaType: 'image/png' }),
    }
    registryA.register(atlasProvider)

    let legacyPersonalCalled = false
    const fakeWbA = {
      uploadsDir,
      outputDir: tmpDir,
      isAuthorizedPath: (p: string) => fs.existsSync(p) && path.resolve(p).startsWith(path.resolve(tmpDir)),
      getTools: () => [],
      runtime: {
        materialRegistry: registryA,
        driver: {
          materials: {
            personal: () => {
              legacyPersonalCalled = true
              return {}
            },
          },
        },
      },
    } as unknown as WorkbenchService

    process.env.ATELIER_MATERIALS_DIR = dirA
    const svcA = new MaterialsService(dbA, fakeWbA)
    await svcA.onModuleInit()

    // P0-1: Legacy driver.materials.personal() must be severed
    assert.equal(fakeWbA.runtime.driver.materials.personal(), undefined)
    assert.equal(legacyPersonalCalled, false)

    // Create personal entry with image + collection
    const created = await svcA.createPersonalEntry({
      id: 'oc_sakura',
      role: 'character',
      name: '白发少女',
      en: 'white_hair_girl',
      prompt: '1girl, white hair, red eyes, sakura',
      tags: ['OC', '白发'],
      images: [{ slot: 'turnaround', label: '三视图', buffer: VALID_PNG }],
    })
    assert.equal(created.entry.ref, 'personal:oc_sakura')
    assert.equal(created.entry.media.length, 1)
    assert.equal(created.entry.media[0]?.full, 'images/oc_sakura/turnaround.png')

    await svcA.upsertPersonalCollection({
      id: 'col_spring',
      name: '樱花搭配',
      refs: ['personal:oc_sakura', 'atlas:XG001'],
      prompt: 'spring theme',
    })

    // Atlas sprite sheet collect -> must save as prompt-only card (no uncut sprite sheet copied)
    const fromAtlas = await svcA.createPersonalEntry({
      name: '赛博朋克备份',
      role: 'style',
      prompt: 'cyberpunk, neon lighting',
      fromMaterialRef: 'atlas:XG001',
    })
    assert.equal(fromAtlas.entry.media.length, 0)
    assert.match(fromAtlas.note ?? '', /拼图板/)

    // Export dsh-compatible ZIP and inspect pack.json for strict null/adult stripping
    const zipBuf = svcA.exportPersonalZip()
    const unpacked = readZip(zipBuf)
    const packEntry = unpacked.find(e => e.name === 'pack.json')
    assert.ok(packEntry)
    const packJson = JSON.parse(packEntry!.data.toString('utf8')) as MaterialPackFile
    assert.equal(packJson.schema, 'cwb-material-pack/v1')
    assert.equal(packJson.id, 'personal')
    const exportedOc = packJson.entries.find(e => e.id === 'oc_sakura')
    assert.ok(exportedOc)
    assert.equal('negativePrompt' in exportedOc!, false, 'null optional fields must be stripped for dsh compatibility')
    assert.equal('adult' in exportedOc!, false, 'adult=false must be omitted for dsh compatibility')
    assert.ok(unpacked.some(e => e.name === 'images/oc_sakura/turnaround.png'))

    // Round-trip import into clean instance B (merge, then rename mode)
    const registryB = createMaterialRegistry()
    const fakeWbB = {
      uploadsDir,
      outputDir: tmpDir,
      isAuthorizedPath: () => true,
      getTools: () => [],
      runtime: { materialRegistry: registryB, driver: { materials: {} } },
    } as unknown as WorkbenchService

    process.env.ATELIER_MATERIALS_DIR = dirB
    const svcB = new MaterialsService(dbB, fakeWbB)
    await svcB.onModuleInit()

    const firstImport = await svcB.importPersonalBundle(zipBuf, 'merge')
    assert.equal(firstImport.added, 2)
    assert.equal(firstImport.collectionsAdded, 1)
    assert.equal(svcB.getEntry('personal:oc_sakura').prompt, '1girl, white hair, red eyes, sakura')

    // Importing again with rename mode renames conflicting IDs and rewrites collection refs
    const renameImport = await svcB.importPersonalBundle(zipBuf, 'rename')
    assert.equal(renameImport.renamed, 2)
    assert.equal(renameImport.added, 2)
    assert.equal(renameImport.collectionsAdded, 1)
    const colsB = svcB.listCollections({ pack: 'personal' }).items
    assert.equal(colsB.length, 2)
    const renamedCol = colsB.find(c => c.id !== 'col_spring')
    assert.ok(renamedCol)
    assert.notEqual(renamedCol!.refs[0], 'personal:oc_sakura')
    assert.ok(renamedCol!.refs[0]?.startsWith('personal:mat_'))

    // Inspect atlas sprite sheet with materialize: true -> must refuse uncut sprite sheet
    const atlasInspect = await svcA.inspectMaterial({ ref: 'atlas:XG001', materialize: true, allowMaterialize: true })
    assert.equal(atlasInspect.materialized, false)
    assert.equal(atlasInspect.isSpriteSheet, true)

    // Inspect personal entry with allowMaterialize: false (Reactive) -> must refuse writing to disk
    const reactiveInspect = await svcA.inspectMaterial({ ref: 'personal:oc_sakura', materialize: true, allowMaterialize: false })
    assert.equal(reactiveInspect.materialized, false)

    // Inspect personal entry with allowMaterialize: true (User) -> materializes into uploadsDir/materials
    const userInspect = await svcA.inspectMaterial({ ref: 'personal:oc_sakura', slot: 'turnaround', materialize: true, allowMaterialize: true })
    assert.equal(userInspect.materialized, true)
    assert.ok(userInspect.localPath && fs.existsSync(userInspect.localPath))
    assert.ok(path.resolve(userInspect.localPath!).startsWith(path.resolve(uploadsDir)))

    // wrapCoreMaterialTool redirects create action to PG MaterialsService
    const stubCoreTool: ToolSpec = {
      name: 'comfyui_material',
      description: 'mat',
      parameters: { type: 'object', properties: {} },
      execute: async () => ({ ok: true, fromCoreRead: true }),
    }
    const wrapped = wrapCoreMaterialTool(stubCoreTool, svcA, fakeWbA)
    const writeRes = await wrapped.execute({ action: 'create', id: 'via_tool_1', role: 'prompt', name: '工具创建', prompt: 'masterpiece' }) as { ok?: boolean }
    assert.equal(writeRes.ok, true)
    assert.equal(svcA.getEntry('personal:via_tool_1').name, '工具创建')

    svcA.onModuleDestroy()
    svcB.onModuleDestroy()
  } finally {
    if (prevEnv === undefined) delete process.env.ATELIER_MATERIALS_DIR
    else process.env.ATELIER_MATERIALS_DIR = prevEnv
    await closeA()
    await closeB()
    fs.rmSync(tmpDir, { recursive: true, force: true })
  }
})

test('AgentLoopService resolves MaterialRefPart, injects memory-only Gemini image, and exposes atelier_inspect_material', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'atelier-mat-loop-'))
  const uploadsDir = path.join(tmpDir, 'uploads')
  fs.mkdirSync(uploadsDir, { recursive: true })
  const prevEnv = process.env.ATELIER_MATERIALS_DIR
  process.env.ATELIER_MATERIALS_DIR = path.join(tmpDir, 'personal')

  const { db, close } = await createTestDb()
  try {
    const [conv] = await db.insert(schema.conversations).values({ title: 'mat-conv' }).returning()
    const registry = createMaterialRegistry()
    const fakeWb = {
      uploadsDir,
      outputDir: tmpDir,
      isAuthorizedPath: () => true,
      getTools: (): ToolSpec[] => [],
      resolveUpload: () => undefined,
      runtime: { materialRegistry: registry, driver: { runs: { get: () => undefined }, materials: {} } },
    } as unknown as WorkbenchService

    const mats = new MaterialsService(db, fakeWb)
    await mats.onModuleInit()
    await mats.createPersonalEntry({
      id: 'oc_1',
      role: 'character',
      name: '红瞳少女',
      prompt: '1girl, crimson eyes, twin tails',
      images: [{ slot: 'front', label: '正面', buffer: VALID_PNG }],
    })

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
    let sawResolvedImage = false
    const fakeLlm = {
      async *streamTurn(
        _p: string,
        input: {
          history: MessageDto[]
          tools: Array<{ name: string }>
          resolvedMaterialImages?: ReadonlyMap<string, { mimeType: string; data: string }>
        },
      ): AsyncIterable<LlmStreamChunk> {
        step += 1
        if (step === 1) {
          assert.ok(input.tools.some(t => t.name === 'atelier_inspect_material'))
          sawResolvedImage = Boolean(input.resolvedMaterialImages?.get('personal:oc_1#front'))
          const ds = buildDeepSeekMessages('sys', input.history)
          const dsContent = typeof ds[1]?.content === 'string' ? ds[1].content : ''
          assert.match(dsContent, /ref=personal:oc_1/)
          const gm = buildGeminiContents(input.history, input.resolvedMaterialImages)
          assert.ok(gm[0]?.parts?.some(p => 'inlineData' in p))
          yield { type: 'tool_call', callId: 'm-1', name: 'atelier_inspect_material', args: { ref: 'personal:oc_1', slot: 'front' } }
          return
        }
        yield { type: 'text_delta', delta: '已读取角色素材参数。' }
      },
    } as unknown as LlmRouterService

    const loop = new AgentLoopService(db, fakeLlm, fakeSettings, fakeWb, new ConversationTurnLock(), undefined, undefined, undefined, undefined, mats)
    const events: AtelierSseEvent[] = []
    await loop.runTurn(
      conv!.id,
      { text: '用这个角色画一张海边插画', materialRefs: [{ ref: 'personal:oc_1', kind: 'entry', slot: 'front' }] },
      ev => events.push(ev),
      new AbortController().signal,
    )

    assert.equal(sawResolvedImage, true)
    const msgs = await db.select().from(schema.messages).where(eq(schema.messages.conversationId, conv!.id)).orderBy(asc(schema.messages.seq))
    const matPart = msgs[0]?.parts.find((p): p is MaterialRefPart => p.type === 'material_ref')
    assert.equal(matPart?.ref, 'personal:oc_1')
    assert.equal('path' in (matPart as unknown as Record<string, unknown>), false, 'MaterialRefPart must not persist local paths')

    const toolMsg = msgs.find(m => m.role === 'tool')
    const toolRes = toolMsg?.parts[0] as ToolResultPart | undefined
    assert.equal(toolRes?.isError, false)
    assert.equal((toolRes?.result as { prompt?: string })?.prompt, '1girl, crimson eyes, twin tails')

    mats.onModuleDestroy()
  } finally {
    if (prevEnv === undefined) delete process.env.ATELIER_MATERIALS_DIR
    else process.env.ATELIER_MATERIALS_DIR = prevEnv
    await close()
    fs.rmSync(tmpDir, { recursive: true, force: true })
  }
})
