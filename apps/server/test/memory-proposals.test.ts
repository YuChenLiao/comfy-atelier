import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { test } from 'node:test'
import { BadRequestException, ConflictException, ForbiddenException } from '@nestjs/common'
import { PGlite } from '@electric-sql/pglite'
import { drizzle } from 'drizzle-orm/pglite'
import type { AtelierSseEvent, PromptSkillDto, SkillReferenceDto } from '@atelier/shared'
import * as schema from '../src/database/schema.js'
import type { AtelierDb } from '../src/database/database.module.js'
import type { AssetsService } from '../src/assets/assets.service.js'
import type { ConversationEventBus } from '../src/events/conversation-event-bus.service.js'
import type { MaterialsService } from '../src/materials/materials.service.js'
import { MemoryService } from '../src/memory/memory.service.js'
import { createMemoryTools } from '../src/agent/memory-tools.js'
import type { PromptsService } from '../src/prompts/prompts.service.js'
import type { WorkbenchService } from '../src/workbench/workbench.service.js'
import type { WorkflowsService } from '../src/workflows/workflows.service.js'

const DDL = `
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
CREATE TABLE assets (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  file_path text NOT NULL UNIQUE,
  file_name text NOT NULL,
  kind text NOT NULL DEFAULT 'image',
  mime text NOT NULL DEFAULT 'image/png',
  bytes bigint,
  width integer,
  height integer,
  prompt_id text,
  conversation_id uuid,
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
CREATE TABLE memory_proposals (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  conversation_id uuid NOT NULL REFERENCES conversations(id) ON DELETE CASCADE,
  target_type text NOT NULL,
  status text NOT NULL DEFAULT 'pending',
  title text NOT NULL,
  rationale text NOT NULL DEFAULT '',
  payload jsonb NOT NULL,
  applied_result jsonb,
  error text,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  resolved_at timestamptz
);
`

interface TestHarness {
  db: AtelierDb
  client: PGlite
  convId: string
  events: AtelierSseEvent[]
  workflowSkillMap: Map<string, { title: string; skill: string; skillHash: string }>
  skillsMap: Map<string, PromptSkillDto>
  createdMaterials: Array<Record<string, unknown>>
  existingPersonalNames: string[]
  service: MemoryService
  tmpDir: string
}

async function setupHarness(): Promise<TestHarness> {
  const client = new PGlite()
  await client.exec(DDL)
  const db = drizzle(client, { schema }) as unknown as AtelierDb
  const [conv] = await db.insert(schema.conversations).values({ title: '测试对话' }).returning()
  const convId = conv!.id

  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'atelier-mem-test-'))
  const events: AtelierSseEvent[] = []
  const eventBus = {
    publish: (_cid: string, ev: AtelierSseEvent) => {
      events.push(ev)
    },
  } as unknown as ConversationEventBus

  const workflowSkillMap = new Map<string, { title: string; skill: string; skillHash: string }>([
    ['wf_cel', { title: '赛璐璐生图', skill: '# 赛璐璐\n初始经验\n', skillHash: 'h-init' }],
    ['wf_empty', { title: '空白经验流', skill: '', skillHash: '' }],
  ])

  const workflows = {
    getSkillSnapshot: (id: string) => {
      const entry = workflowSkillMap.get(id)
      if (!entry) throw new Error(`workflow not found: ${id}`)
      return { workflowId: id, title: entry.title, skill: entry.skill, skillHash: entry.skillHash }
    },
    update: (id: string, input: { skill?: string; expectSkillHash?: string }) => {
      const entry = workflowSkillMap.get(id)
      if (!entry) throw new Error(`workflow not found: ${id}`)
      if (input.expectSkillHash && input.expectSkillHash !== entry.skillHash) {
        throw new ConflictException('expectSkillHash mismatch')
      }
      entry.skill = input.skill ?? entry.skill
      entry.skillHash = `h-${Date.now()}-${Math.random()}`
    },
  } as unknown as WorkflowsService

  const skillsMap = new Map<string, PromptSkillDto>([
    [
      'builtin-free',
      {
        id: 'builtin-free',
        kind: 'mode',
        trust: 'system',
        name: '自由创作',
        description: '',
        body: '',
        activation: 'on_demand',
        references: [],
        createdAt: '2026-12-22T00:00:00.000Z',
        updatedAt: '2026-12-22T00:00:00.000Z',
      },
    ],
    [
      'user-mode-oc',
      {
        id: 'user-mode-oc',
        kind: 'mode',
        trust: 'user',
        name: 'OC 企划模式',
        description: '原创角色绘制',
        body: '# OC Mode',
        activation: 'on_demand',
        references: [{ path: 'references/style.md', description: '旧说明', content: 'old content' }],
        createdAt: '2026-12-22T00:00:00.000Z',
        updatedAt: '2026-12-22T00:00:00.000Z',
      },
    ],
  ])

  const prompts = {
    getSkill: async (id: string) => skillsMap.get(id) ?? null,
    updateSkill: async (id: string, input: { references?: SkillReferenceDto[] }) => {
      const s = skillsMap.get(id)
      if (!s) throw new Error('not found')
      if (input.references) s.references = input.references
      return s
    },
  } as unknown as PromptsService

  const createdMaterials: Array<Record<string, unknown>> = []
  const existingPersonalNames: string[] = ['已有角色A']
  const materials = {
    search: (opts: { pack?: string; query?: string }) => ({
      items: existingPersonalNames
        .filter(n => !opts.query || n.toLowerCase().includes(opts.query.toLowerCase()))
        .map((name, idx) => ({ id: `m-${idx}`, ref: `personal:${idx}`, name })),
      total: existingPersonalNames.length,
    }),
    createPersonalEntry: async (metadata: Record<string, unknown>) => {
      createdMaterials.push(metadata)
      return {
        entry: {
          id: `pm-${createdMaterials.length}`,
          ref: `personal:pm-${createdMaterials.length}`,
          name: String(metadata.name ?? ''),
        },
      }
    },
  } as unknown as MaterialsService

  const assets = {
    getById: async (id: string) => {
      const { eq } = await import('drizzle-orm')
      const [row] = await db.select().from(schema.assets).where(eq(schema.assets.id, id))
      if (!row) throw new Error(`asset not found: ${id}`)
      return row
    },
    listByPromptId: async (promptId: string) => {
      const { eq } = await import('drizzle-orm')
      return db.select().from(schema.assets).where(eq(schema.assets.promptId, promptId))
    },
    ingestFromRun: async (run: { promptId: string; conversationId: string; workflowId: string; vars: Record<string, unknown>; artifacts: Array<{ path: string }> }) => {
      const { eq } = await import('drizzle-orm')
      for (const art of run.artifacts) {
        const [existing] = await db.select().from(schema.assets).where(eq(schema.assets.filePath, art.path))
        if (!existing) {
          await db.insert(schema.assets).values({
            filePath: art.path,
            fileName: path.basename(art.path),
            kind: 'image',
            mime: 'image/png',
            promptId: run.promptId,
            conversationId: run.conversationId,
            workflowId: run.workflowId,
            positivePrompt: String(run.vars.prompt ?? ''),
            negativePrompt: String(run.vars.negative ?? ''),
            vars: run.vars,
          })
        }
      }
    },
  } as unknown as AssetsService

  const workbench = {
    isAuthorizedPath: (filePath: string) => path.resolve(filePath).startsWith(path.resolve(tmpDir)),
    getRunStatus: async (promptId: string) => {
      const { eq } = await import('drizzle-orm')
      const [row] = await db.select().from(schema.generationRuns).where(eq(schema.generationRuns.promptId, promptId))
      if (!row) return null
      return {
        promptId: row.promptId,
        state: row.state,
        workflowId: row.workflowId,
        vars: row.vars,
        artifacts: row.artifacts,
      }
    },
  } as unknown as WorkbenchService

  const service = new MemoryService(db, workbench, workflows, prompts, materials, assets, eventBus)

  return {
    db,
    client,
    convId,
    events,
    workflowSkillMap,
    skillsMap,
    createdMaterials,
    existingPersonalNames,
    service,
    tmpDir,
  }
}

test('workflow_skill: append, replace, empty-hash 409 conflict & forceOverwrite, and 16KB UTF-8 limit', async () => {
  const h = await setupHarness()
  try {
    // 1. Append to existing skill
    const p1 = await h.service.createProposal({
      conversationId: h.convId,
      targetType: 'workflow_skill',
      workflowId: 'wf_cel',
      mode: 'append',
      content: '## 调参心得\nCFG 保持 3.5',
      rationale: '本次测试收敛',
    })
    assert.equal(p1.status, 'pending')
    assert.equal(h.events.at(-1)?.type, 'memory_proposal_updated')

    const applied1 = await h.service.approveProposal(p1.id, { content: '## 调参心得\nCFG 保持 3.2' })
    assert.equal(applied1.status, 'applied')
    assert.ok(h.workflowSkillMap.get('wf_cel')!.skill.includes('初始经验'))
    assert.ok(h.workflowSkillMap.get('wf_cel')!.skill.includes('CFG 保持 3.2'))

    // 2. Empty initial baseSkillHash -> external write -> 409 skill_hash_mismatch -> forceOverwrite succeeds
    const p2 = await h.service.createProposal({
      conversationId: h.convId,
      targetType: 'workflow_skill',
      workflowId: 'wf_empty',
      mode: 'replace',
      content: '# 首次写入经验',
    })
    assert.equal(p2.payload.targetType, 'workflow_skill')
    assert.equal(p2.payload.baseSkillHash, '')

    // Simulate external skill creation while proposal is pending
    h.workflowSkillMap.get('wf_empty')!.skill = '# 外部先写的经验\n'
    h.workflowSkillMap.get('wf_empty')!.skillHash = 'h-external'

    await assert.rejects(
      () => h.service.approveProposal(p2.id, {}),
      (err: unknown) => {
        assert.ok(err instanceof ConflictException)
        const resp = err.getResponse() as Record<string, unknown>
        assert.equal(resp.error, 'skill_hash_mismatch')
        assert.equal(resp.currentSkillHash, 'h-external')
        return true
      },
    )

    const forced = await h.service.approveProposal(p2.id, { forceOverwrite: true })
    assert.equal(forced.status, 'applied')
    assert.equal(h.workflowSkillMap.get('wf_empty')!.skill.trim(), '# 首次写入经验')

    // 3. 16KB UTF-8 byte limit rejection (CJK 3 bytes each)
    const oversized = '中'.repeat(6000) // 18000 bytes > 16384
    await assert.rejects(
      () => h.service.createProposal({
        conversationId: h.convId,
        targetType: 'workflow_skill',
        workflowId: 'wf_cel',
        mode: 'replace',
        content: oversized,
      }),
      BadRequestException,
    )
  } finally {
    await h.client.close()
    fs.rmSync(h.tmpDir, { recursive: true, force: true })
  }
})

test('skill_reference: rejects builtin skill, upserts case-insensitively, and notes new conversation for mode', async () => {
  const h = await setupHarness()
  try {
    await assert.rejects(
      () => h.service.createProposal({
        conversationId: h.convId,
        targetType: 'skill_reference',
        skillId: 'builtin-free',
        referencePath: 'references/tips.md',
        content: 'should fail',
      }),
      BadRequestException,
    )

    const p = await h.service.createProposal({
      conversationId: h.convId,
      targetType: 'skill_reference',
      skillId: 'user-mode-oc',
      referencePath: 'References/Style.md',
      referenceDescription: '画风规范',
      content: '# 新画风规范',
    })
    assert.equal(p.payload.targetType, 'skill_reference')
    assert.equal(p.payload.existedBefore, true)

    const applied = await h.service.approveProposal(p.id, {})
    assert.equal(applied.status, 'applied')
    assert.ok(applied.appliedResult?.message.includes('新建对话后生效'))
    const refs = h.skillsMap.get('user-mode-oc')!.references ?? []
    assert.equal(refs.length, 1)
    assert.equal(refs[0]!.content, '# 新画风规范')
  } finally {
    await h.client.close()
    fs.rmSync(h.tmpDir, { recursive: true, force: true })
  }
})

test('personal_material: auto-ingests promptId by exact filePath, guards trashed assets, supports prompt-only, warns duplicate names', async () => {
  const h = await setupHarness()
  try {
    // 1. Run with 2 artifacts, not yet in assets table -> auto-ingest selects exact index 1
    // Minimal valid 1x1 PNG bytes so magic-byte verification passes
    const PNG_1X1 = Buffer.from(
      'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+ip1sAAAAASUVORK5CYII=',
      'base64',
    )
    const img0 = path.join(h.tmpDir, 'out_0.png')
    const img1 = path.join(h.tmpDir, 'out_1.png')
    fs.writeFileSync(img0, PNG_1X1)
    fs.writeFileSync(img1, PNG_1X1)

    await h.db.insert(schema.generationRuns).values({
      promptId: 'run-auto-1',
      conversationId: h.convId,
      workflowId: 'wf_cel',
      state: 'done',
      vars: { prompt: '1girl, silver hair, red eyes', negative: 'bad hands' },
      artifacts: [
        { path: img0, kind: 'image' },
        { path: img1, kind: 'image' },
      ],
    })

    const p1 = await h.service.createProposal({
      conversationId: h.convId,
      targetType: 'personal_material',
      promptId: 'run-auto-1',
      artifactIndex: 1,
      name: '已有角色A',
      role: 'character',
    })
    assert.equal(p1.payload.targetType, 'personal_material')
    assert.deepEqual(p1.payload.taxonomy, ['原创角色', 'OC'])
    assert.ok(p1.payload.duplicateNameWarning?.includes('已有角色A'))

    const applied1 = await h.service.approveProposal(p1.id, {})
    assert.equal(applied1.status, 'applied')
    assert.equal(h.createdMaterials.length, 1)
    assert.ok(typeof h.createdMaterials[0]!.fromAssetId === 'string')

    // Verify the linked asset matches img1, not img0
    const allAssets = await h.db.select().from(schema.assets)
    const linked = allAssets.find(a => a.id === h.createdMaterials[0]!.fromAssetId)
    assert.equal(linked?.filePath, img1)

    // 2. Trashed asset rejected
    const [trashed] = await h.db.insert(schema.assets).values({
      filePath: path.join(h.tmpDir, 'trashed.png'),
      fileName: 'trashed.png',
      trashedAt: new Date(),
    }).returning()
    await assert.rejects(
      () => h.service.createProposal({
        conversationId: h.convId,
        targetType: 'personal_material',
        assetId: trashed!.id,
        name: '已删图',
      }),
      BadRequestException,
    )

    // 2b. Unauthorized path asset rejected with ForbiddenException
    const [unauth] = await h.db.insert(schema.assets).values({
      filePath: path.join(os.tmpdir(), 'outside-authorized-root.png'),
      fileName: 'outside-authorized-root.png',
    }).returning()
    await assert.rejects(
      () => h.service.createProposal({
        conversationId: h.convId,
        targetType: 'personal_material',
        assetId: unauth!.id,
        name: '越权图',
      }),
      ForbiddenException,
    )

    // 3. Prompt-only material (no image) succeeds
    const pText = await h.service.createProposal({
      conversationId: h.convId,
      targetType: 'personal_material',
      name: '纯词角色设定',
      role: 'character',
      prompt: '1girl, twin tails, cyber jacket',
    })
    const appliedText = await h.service.approveProposal(pText.id, {})
    assert.equal(appliedText.status, 'applied')
    assert.equal(h.createdMaterials.length, 2)
    assert.equal(h.createdMaterials[1]!.fromAssetId, undefined)
  } finally {
    await h.client.close()
    fs.rmSync(h.tmpDir, { recursive: true, force: true })
  }
})

test('concurrent approve/reject serialization & tool missing sessionId rejection', async () => {
  const h = await setupHarness()
  try {
    const p = await h.service.createProposal({
      conversationId: h.convId,
      targetType: 'personal_material',
      name: '并发测试角色',
      prompt: '1girl, blue eyes',
    })

    const [approveRes, approveDupRes, rejectRes] = await Promise.allSettled([
      h.service.approveProposal(p.id, {}),
      h.service.approveProposal(p.id, {}),
      h.service.rejectProposal(p.id),
    ])
    assert.equal(approveRes.status, 'fulfilled')
    assert.equal(approveDupRes.status, 'rejected')
    assert.ok((approveDupRes as PromiseRejectedResult).reason instanceof ConflictException)
    assert.equal(rejectRes.status, 'fulfilled')
    assert.equal((rejectRes as PromiseFulfilledResult<{ status: string }>).value.status, 'applied')
    assert.equal(h.createdMaterials.length, 1)

    // Tool rejects missing sessionId
    const [tool] = createMemoryTools(h.service)
    const out = await tool!.execute({ targetType: 'workflow_skill', workflowId: 'wf_cel', content: 'x' }, {})
    const parsed = out as { ok: boolean; code?: string; message?: string }
    assert.equal(parsed.ok, false)
    assert.equal(parsed.code, 'missing_session')
    assert.ok(parsed.message?.includes('会话标识'))
  } finally {
    await h.client.close()
    fs.rmSync(h.tmpDir, { recursive: true, force: true })
  }
})

test('M5-B review regressions: approve validation, 16KB on approve, same-skillId lock, Windows/slash refs, filePath fallback, and reject happy path', async () => {
  const h = await setupHarness()
  try {
    // 1. 16KB UTF-8 limit enforced on approveProposal edited content
    const pWf = await h.service.createProposal({
      conversationId: h.convId,
      targetType: 'workflow_skill',
      workflowId: 'wf_cel',
      mode: 'append',
      content: '短经验',
    })
    await assert.rejects(
      () => h.service.approveProposal(pWf.id, { content: '中'.repeat(6000) }),
      BadRequestException,
    )
    // Non-string content rejected with 400 (not 500 TypeError)
    await assert.rejects(
      () => h.service.approveProposal(pWf.id, { content: null as unknown as string }),
      BadRequestException,
    )

    // 2. Concurrent skill_reference approvals on the same skillId preserve BOTH references
    const pRefA = await h.service.createProposal({
      conversationId: h.convId,
      targetType: 'skill_reference',
      skillId: 'user-mode-oc',
      referencePath: '/References\\Style.md',
      content: '# 覆盖后的 Style',
    })
    assert.equal(pRefA.payload.targetType, 'skill_reference')
    assert.equal(pRefA.payload.existedBefore, true)

    const pRefB = await h.service.createProposal({
      conversationId: h.convId,
      targetType: 'skill_reference',
      skillId: 'user-mode-oc',
      referencePath: 'references/lighting.md',
      content: '# 新增 Lighting',
    })
    await Promise.all([
      h.service.approveProposal(pRefA.id, {}),
      h.service.approveProposal(pRefB.id, {}),
    ])
    const refs = h.skillsMap.get('user-mode-oc')!.references
    assert.equal(refs.length, 2)
    assert.ok(refs.some(r => r.path.toLowerCase() === 'references/style.md' && r.content === '# 覆盖后的 Style'))
    assert.ok(refs.some(r => r.path === 'references/lighting.md' && r.content === '# 新增 Lighting'))

    // 3. Text-only material: clearing prompt+description on approve rejected (400); clearing en removes en from nextPayload
    const pMat = await h.service.createProposal({
      conversationId: h.convId,
      targetType: 'personal_material',
      name: '文本角色',
      en: 'OldEnglishName',
      prompt: '1girl, silver hair',
      description: '旧设定',
    })
    await assert.rejects(
      () => h.service.approveProposal(pMat.id, { prompt: '', description: '' }),
      BadRequestException,
    )
    await assert.rejects(
      () => h.service.approveProposal(pMat.id, { en: 123 as unknown as string }),
      BadRequestException,
    )
    const appliedMat = await h.service.approveProposal(pMat.id, { en: '', taxonomy: [] })
    assert.equal(appliedMat.payload.targetType, 'personal_material')
    assert.equal(appliedMat.payload.en, undefined)
    assert.deepEqual(appliedMat.payload.taxonomy, ['原创角色', 'OC'])

    // 4. promptId auto-ingest fallback by filePath when asset already exists under different/null promptId + vars.prompt fallback
    const PNG_1X1 = Buffer.from(
      'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+ip1sAAAAASUVORK5CYII=',
      'base64',
    )
    const prePath = path.join(h.tmpDir, 'pre_existing.png')
    fs.writeFileSync(prePath, PNG_1X1)
    const [preAsset] = await h.db.insert(schema.assets).values({
      filePath: prePath,
      fileName: 'pre_existing.png',
      promptId: null,
    }).returning()
    await h.db.insert(schema.generationRuns).values({
      promptId: 'run-conflict-path',
      conversationId: h.convId,
      workflowId: 'wf_cel',
      state: 'done',
      vars: { prompt: '1girl, fallback vars prompt', negative: 'lowres' },
      artifacts: [{ path: prePath, kind: 'image' }],
    })
    const pConflictPath = await h.service.createProposal({
      conversationId: h.convId,
      targetType: 'personal_material',
      promptId: 'run-conflict-path',
      name: '复用路径角色',
    })
    assert.equal(pConflictPath.payload.targetType, 'personal_material')
    assert.equal(pConflictPath.payload.prompt, '1girl, fallback vars prompt')
    const appliedConflict = await h.service.approveProposal(pConflictPath.id, {})
    assert.equal(appliedConflict.payload.targetType, 'personal_material')
    assert.equal(appliedConflict.payload.assetId, preAsset!.id)

    // 5. rejectProposal happy path -> subsequent approve throws 409; invalid UUID throws 400
    const pRej = await h.service.createProposal({
      conversationId: h.convId,
      targetType: 'personal_material',
      name: '待忽略角色',
      prompt: '1girl',
    })
    const rejected = await h.service.rejectProposal(pRej.id)
    assert.equal(rejected.status, 'rejected')
    await assert.rejects(() => h.service.approveProposal(pRej.id, {}), ConflictException)
    await assert.rejects(() => h.service.rejectProposal('not-a-uuid'), BadRequestException)
  } finally {
    await h.client.close()
    fs.rmSync(h.tmpDir, { recursive: true, force: true })
  }
})
