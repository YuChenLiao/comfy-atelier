import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import zlib from 'node:zlib'
import { test } from 'node:test'
import { PGlite } from '@electric-sql/pglite'
import { drizzle } from 'drizzle-orm/pglite'
import { eq } from 'drizzle-orm'
import { BadRequestException, ConflictException, Logger } from '@nestjs/common'
import type { AtelierSseEvent } from '@atelier/shared'
import * as schema from '../src/database/schema.js'
import type { AtelierDb } from '../src/database/database.module.js'
import { ConversationEventBus } from '../src/events/conversation-event-bus.service.js'
import { executeInterruptRunningRuns } from '../src/workbench/run-actions.js'
import { getServiceStats, summarizeGpu } from '../src/workbench/service-control.js'
import type { WorkbenchService } from '../src/workbench/workbench.service.js'
import { WorkflowsService } from '../src/workflows/workflows.service.js'

const SAMPLE_API_WORKFLOW = {
  '1': {
    class_type: 'CheckpointLoaderSimple',
    inputs: { ckpt_name: 'sdxl_base.safetensors' },
  },
  '2': {
    class_type: 'CLIPTextEncode',
    inputs: { text: 'a serene forest', clip: ['1', 1] },
  },
  '3': {
    class_type: 'KSampler',
    inputs: {
      seed: 123,
      steps: 20,
      cfg: 7,
      sampler_name: 'euler',
      scheduler: 'normal',
      denoise: 1,
      model: ['1', 0],
      positive: ['2', 0],
      negative: ['2', 0],
      latent_image: ['4', 0],
    },
  },
  '4': {
    class_type: 'EmptyLatentImage',
    inputs: { width: 1024, height: 1024, batch_size: 1 },
  },
  '5': {
    class_type: 'VAEDecode',
    inputs: { samples: ['3', 0], vae: ['1', 2] },
  },
  '6': {
    class_type: 'SaveImage',
    inputs: { filename_prefix: 'atelier', images: ['5', 0] },
  },
}

function makePngWithTextChunk(keyword: string, text: string): Buffer {
  const crcTable = new Uint32Array(256)
  for (let i = 0; i < 256; i += 1) {
    let c = i
    for (let k = 0; k < 8; k += 1) c = (c & 1) ? (0xedb88320 ^ (c >>> 1)) : (c >>> 1)
    crcTable[i] = c >>> 0
  }
  const crc32 = (buf: Buffer): number => {
    let c = 0xffffffff
    for (let i = 0; i < buf.length; i += 1) c = crcTable[(c ^ buf[i]!) & 0xff]! ^ (c >>> 8)
    return (c ^ 0xffffffff) >>> 0
  }
  const chunk = (type: string, data: Buffer): Buffer => {
    const typeBuf = Buffer.from(type, 'ascii')
    const len = Buffer.alloc(4)
    len.writeUInt32BE(data.length, 0)
    const crc = Buffer.alloc(4)
    crc.writeUInt32BE(crc32(Buffer.concat([typeBuf, data])), 0)
    return Buffer.concat([len, typeBuf, data, crc])
  }
  const sig = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])
  const ihdr = Buffer.alloc(13)
  ihdr.writeUInt32BE(1, 0)
  ihdr.writeUInt32BE(1, 4)
  ihdr[8] = 8
  ihdr[9] = 2
  const idat = zlib.deflateSync(Buffer.from([0, 255, 0, 0]))
  const tEXt = Buffer.concat([Buffer.from(keyword, 'latin1'), Buffer.from([0]), Buffer.from(text, 'utf8')])
  return Buffer.concat([
    sig,
    chunk('IHDR', ihdr),
    chunk('tEXt', tEXt),
    chunk('IDAT', idat),
    chunk('IEND', Buffer.alloc(0)),
  ])
}

function makeFakeWorkbench(workflowsDir: string, overrides?: {
  mode?: 'local' | 'cloud'
  localService?: boolean
  state?: string
  systemStats?: () => Promise<unknown>
  recheckExternal?: () => Promise<void>
}): WorkbenchService {
  const fake = {
    getActiveCloudName: () => (overrides?.mode === 'cloud' ? 'My Cloud' : undefined),
    runtime: {
      workflowsDir,
      driver: {
        mode: overrides?.mode ?? 'local',
        capabilities: {
          graphEdit: true,
          localService: overrides?.localService ?? true,
          wsPreview: true,
          workflowBundle: true,
          objectInfo: true,
        },
        nodes: {
          objectInfo: async () => ({}),
          systemStats: overrides?.systemStats ?? (async () => ({
            devices: [{ name: 'RTX 4090', vram_total: 24_000, vram_free: 6_000 }],
          })),
          status: () => ({ state: overrides?.state ?? 'external', managed: false, baseUrl: 'http://127.0.0.1:8188' }),
          recheckExternal: overrides?.recheckExternal ?? (async () => {}),
          start: async () => {},
          stop: () => false,
          doctor: async () => ({ ok: true, items: [] }),
        },
        runs: {
          list: () => [],
          free: async () => {},
          interrupt: async () => true,
        },
        workflows: {
          remove: (id: string) => {
            const p = path.join(workflowsDir, `${id}.json`)
            if (!fs.existsSync(p)) return false
            for (const ext of ['.json', '.meta.json', '.schema.json', '.skill.md']) {
              try { fs.unlinkSync(path.join(workflowsDir, `${id}${ext}`)) } catch { /* ignore */ }
            }
            return true
          },
          audit: async () => ({ ok: true, healthy: 1, total: 1, dead: [], degraded: [] }),
          bootstrap: async () => ({ created: [], skipped: [] }),
        },
      },
    },
  }
  return fake as unknown as WorkbenchService
}

test('WorkflowsService supports JSON/PNG import, overwrite 409, skill optimistic lock, bundle round-trip, and rejects traversal', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'atelier-wf-test-'))
  try {
    const svc = new WorkflowsService(makeFakeWorkbench(dir))

    // 1. Path traversal blocked on every :id operation
    await assert.rejects(() => svc.getDetail('../secret'), BadRequestException)
    assert.throws(() => svc.update('../secret', { enabled: false }), BadRequestException)
    assert.throws(() => svc.exportBundle('../secret'), BadRequestException)
    assert.throws(() => svc.remove('../secret'), BadRequestException)

    // 2. Import JSON & duplicate 409 & overwrite
    const imported = await svc.importWorkflow({
      body: { name: 'forest_t2i', workflow: SAMPLE_API_WORKFLOW },
    })
    assert.equal(imported.workflowId, 'forest_t2i')
    assert.equal(imported.replaced, false)

    await assert.rejects(
      () => svc.importWorkflow({ body: { name: 'forest_t2i', workflow: SAMPLE_API_WORKFLOW } }),
      ConflictException,
    )
    const replaced = await svc.importWorkflow({
      body: { name: 'forest_t2i', workflow: SAMPLE_API_WORKFLOW, overwrite: true },
    })
    assert.equal(replaced.replaced, true)

    // 3. List & non-blocking detail
    const listed = await svc.list()
    assert.equal(listed.workflows.length, 1)
    assert.equal(listed.workflows[0]?.workflowId, 'forest_t2i')
    assert.equal('cloud' in listed.workflows[0]!, false)

    const detail = await svc.getDetail('forest_t2i')
    assert.equal(detail.workflowId, 'forest_t2i')
    assert.equal(detail.hasSkill, false)

    // 4. Update meta & skill optimistic concurrency
    const u1 = svc.update('forest_t2i', {
      title: '森林文生图',
      description: '测试备注',
      enabled: false,
      skill: '# 森林\n- 使用 20 步',
    })
    assert.equal(u1.title, '森林文生图')
    assert.equal(u1.enabled, false)
    assert.equal(u1.hasSkill, true)
    assert.ok(u1.skillHash)

    assert.throws(
      () => svc.update('forest_t2i', { skill: '# 冲突', expectSkillHash: 'stale-hash' }),
      ConflictException,
    )

    // 5. PNG import (extracts `prompt` chunk) + rejects invalid PNG bytes
    const pngBuf = makePngWithTextChunk('prompt', JSON.stringify(SAMPLE_API_WORKFLOW))
    const pngImported = await svc.importWorkflow({
      file: { buffer: pngBuf, originalname: 'from_png.png', mimetype: 'image/png' },
      body: { name: 'from_png' },
    })
    assert.equal(pngImported.workflowId, 'from_png')
    assert.equal(pngImported.source, 'png-api')

    await assert.rejects(
      () => svc.importWorkflow({
        file: { buffer: Buffer.from('not-a-png'), originalname: 'fake.png', mimetype: 'image/png' },
      }),
      BadRequestException,
    )

    // 6. Export .cwb.zip -> preview -> import under new id with prototype-key stripping
    const exported = svc.exportBundle('forest_t2i')
    assert.ok(exported.buffer.length > 0)
    const preview = await svc.importBundle({ buffer: exported.buffer, preview: '1' })
    assert.equal('manifest' in preview, true)

    const reimported = await svc.importBundle({
      buffer: exported.buffer,
      workflowId: 'forest_copy',
      modelMap: JSON.parse('{"__proto__":{"polluted":true},"sdxl_base.safetensors":"sdxl_base.safetensors"}'),
    })
    assert.equal('workflowId' in reimported && reimported.workflowId, 'forest_copy')
    assert.equal(({} as Record<string, unknown>).polluted, undefined)

    // 7. Delete workflow
    const deleted = svc.remove('forest_copy')
    assert.equal(deleted.ok, true)
    assert.equal(fs.existsSync(path.join(dir, 'forest_copy.json')), false)
  } finally {
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

test('summarizeGpu and getServiceStats skip redundant recheckExternal on healthy cloud/local', async () => {
  assert.deepEqual(summarizeGpu({ devices: [{ name: 'GPU0', vram_total: 1000, vram_free: 250 }] }), [
    { name: 'GPU0', vramTotal: 1000, vramFree: 250, vramUsedPct: 75 },
  ])
  assert.deepEqual(summarizeGpu({ devices: [{ name: 'Bad', vram_total: 1000 }] }), [])

  let recheckCalls = 0
  const cloudStats = await getServiceStats(makeFakeWorkbench(os.tmpdir(), {
    mode: 'cloud',
    localService: false,
    state: 'external',
    recheckExternal: async () => { recheckCalls += 1 },
  }))
  assert.equal(cloudStats.activeCloudName, 'My Cloud')
  assert.equal(recheckCalls, 0)

  const deadLocalStats = await getServiceStats(makeFakeWorkbench(os.tmpdir(), {
    mode: 'local',
    localService: true,
    state: 'external',
    systemStats: async () => { throw new Error('offline') },
    recheckExternal: async () => { recheckCalls += 1 },
  }))
  assert.equal(deadLocalStats.ok, true)
  assert.equal(recheckCalls, 1)
})

test('executeInterruptRunningRuns cancels PG generation_runs and emits run_updated with previewDropped', async () => {
  const client = new PGlite()
  await client.waitReady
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
  `)
  const db: AtelierDb = drizzle(client, { schema })
  try {
    const [conv] = await db.insert(schema.conversations).values({ title: 'interrupt-test' }).returning()
    await db.insert(schema.generationRuns).values({
      promptId: 'p-int-1',
      conversationId: conv!.id,
      workflowId: 'flux',
      state: 'running',
    })

    const eventBus = new ConversationEventBus()
    const events: AtelierSseEvent[] = []
    eventBus.subscribeListener(conv!.id, ev => events.push(ev))

    const memStates = new Map<string, { state: string }>()
    memStates.set('p-int-1', { state: 'running' })
    const fakeWb = {
      getRunStatus: async (pid: string) => ({ promptId: pid, state: memStates.get(pid)?.state ?? 'cancelled' }),
      runtime: {
        driver: {
          capabilities: { objectInfo: true },
          runs: {
            list: () => [{ promptId: 'p-int-1', state: 'running' }],
            interrupt: async () => true,
            recordUpdate: (pid: string, patch: { state: string }) => {
              memStates.set(pid, { state: patch.state })
            },
          },
        },
      },
    } as unknown as WorkbenchService

    const res = await executeInterruptRunningRuns({
      db,
      workbench: fakeWb,
      eventBus,
      logger: new Logger('Test'),
      syncOnce: async () => {},
      applyMemToRow: async () => false,
      registerCallConversation: () => {},
      unregisterCallConversation: () => {},
      onRunRegistered: async () => {},
    })

    assert.equal(res.ok, true)
    assert.equal(res.cancelledCount, 1)
    const [row] = await db.select().from(schema.generationRuns).where(eq(schema.generationRuns.promptId, 'p-int-1'))
    assert.equal(row?.state, 'cancelled')
    assert.equal(events.length, 1)
    assert.equal(events[0]?.type, 'run_updated')
    if (events[0]?.type === 'run_updated') {
      assert.equal(events[0].previewDropped, true)
    }
    eventBus.onModuleDestroy()
  } finally {
    await client.close()
  }
})
