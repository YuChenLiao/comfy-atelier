import assert from 'node:assert/strict'
import { test } from 'node:test'
import { PGlite } from '@electric-sql/pglite'
import { drizzle } from 'drizzle-orm/pglite'
import { BadRequestException, ConflictException, ForbiddenException } from '@nestjs/common'
import type { MessageDto } from '@atelier/shared'
import { buildSystemPrompt, REACTIVE_ALLOWED_TOOLS } from '../src/agent/agent-prompts.js'
import { computeNextCompactWatermark, projectHistoryForLlm } from '../src/agent/context-compactor.js'
import { ConversationTurnLock } from '../src/agent/conversation-turn-lock.service.js'
import { createReadSkillTool, createSaveCreativeModeTool } from '../src/agent/skill-tools.js'
import { createSessionToolLoader } from '../src/agent/tool-loader.js'
import { ConversationsController } from '../src/chat/conversations.controller.js'
import type { AtelierDb } from '../src/database/database.module.js'
import * as schema from '../src/database/schema.js'
import { MODE_CREATOR_ID } from '../src/prompts/builtin-catalog.js'
import { PromptsService } from '../src/prompts/prompts.service.js'

const TEST_DDL = `
CREATE TABLE conversations (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  title text NOT NULL DEFAULT '新画室对话',
  provider text NOT NULL DEFAULT 'deepseek',
  model text NOT NULL DEFAULT 'deepseek-chat',
  mode_id text NOT NULL DEFAULT 'free',
  mode_snapshot jsonb,
  enabled_tool_groups jsonb NOT NULL DEFAULT '[]'::jsonb,
  compact_before_seq bigint NOT NULL DEFAULT 0,
  context_epoch integer NOT NULL DEFAULT 0,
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
CREATE TABLE app_settings (
  key text PRIMARY KEY,
  value jsonb NOT NULL,
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE prompt_skills (
  id text PRIMARY KEY,
  kind text NOT NULL,
  name text NOT NULL,
  description text NOT NULL DEFAULT '',
  body text NOT NULL DEFAULT '',
  activation text NOT NULL DEFAULT 'on_demand',
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
`

async function createDb(): Promise<{ db: AtelierDb; close: () => Promise<void> }> {
  const client = new PGlite()
  await client.exec(TEST_DDL)
  const db = drizzle(client, { schema }) as unknown as AtelierDb
  return { db, close: () => client.close() }
}

test('4-layer prompt assembly strips MCP/doctor lines, sorts L2 deterministically, and honors frozen modeSnapshot', async () => {
  const { db, close } = await createDb()
  try {
    const prompts = new PromptsService(db)
    const l0 = buildSystemPrompt()
    assert.ok(!l0.includes('cwb://skill/workbench'))
    assert.ok(!l0.includes('先用 `comfyui_doctor`'))

    await prompts.updateConfig({ systemPrompt: '默认简洁回复，偏电影感。' })
    await prompts.createSkill({
      id: 'zeta-rule',
      kind: 'general',
      name: 'Zeta 规则',
      description: '后排常驻',
      body: 'ZETA BODY',
      activation: 'pinned',
    })
    await prompts.createSkill({
      id: 'alpha-rule',
      kind: 'general',
      name: 'Alpha 规则',
      description: '前排常驻',
      body: 'ALPHA BODY',
      activation: 'pinned',
    })
    await prompts.createSkill({
      id: 'beta-demand',
      kind: 'general',
      name: 'Beta 按需',
      description: '需要时读取',
      body: 'BETA BODY',
      activation: 'on_demand',
    })

    const assembled = await prompts.assembleSystemPrompt({ modeId: 'anime-illustration' })
    const idxL0 = assembled.indexOf('跨模型创作元原则（L0）')
    const idxL1 = assembled.indexOf('用户自定义画室系统提示词（L1）')
    const idxAlpha = assembled.indexOf('### [alpha-rule]')
    const idxZeta = assembled.indexOf('### [zeta-rule]')
    const idxOnDemand = assembled.indexOf('- `beta-demand`')
    const idxL3 = assembled.indexOf('## 当前创作模式：动漫插画（L3 · anime-illustration）')
    assert.ok(idxL0 >= 0 && idxL1 > idxL0)
    assert.ok(idxAlpha > idxL1 && idxZeta > idxAlpha && idxOnDemand > idxZeta && idxL3 > idxOnDemand)

    // Frozen snapshot survives custom mode edits/deletions
    const customMode = await prompts.createSkill({
      id: 'my-watercolor',
      kind: 'mode',
      name: '水彩风',
      description: '测试',
      body: 'ORIGINAL WATERCOLOR BODY',
    })
    const snapshot = await prompts.resolveModeSnapshot(customMode.id)
    await prompts.deleteSkill(customMode.id)
    const frozenPrompt = await prompts.assembleSystemPrompt({ modeId: customMode.id, modeSnapshot: snapshot })
    assert.ok(frozenPrompt.includes('ORIGINAL WATERCOLOR BODY'))
  } finally {
    await close()
  }
})

test('strict mode lock: blank conversation can switch modeId, non-empty conversation rejects with 409, and showModePicker=false forces free', async () => {
  const { db, close } = await createDb()
  try {
    const prompts = new PromptsService(db)
    const turnLock = new ConversationTurnLock()
    const controller = new ConversationsController(
      db,
      { resolve: async () => ({ defaultProvider: 'deepseek', defaultModel: 'deepseek-chat' }) } as never,
      turnLock,
      {} as never,
      { discard: () => {} } as never,
      undefined,
      prompts,
    )

    await prompts.updateConfig({ defaultModeId: 'anime-illustration', showModePicker: false })
    const convHidden = await controller.create({})
    assert.equal(convHidden.modeId, 'free')

    await prompts.updateConfig({ showModePicker: true })
    const conv = await controller.create({})
    assert.equal(conv.modeId, 'anime-illustration')
    assert.equal(conv.modeName, '动漫插画')

    // Blank conversation can switch mode
    const switched = await controller.update(conv.id, { modeId: 'realistic-portrait' })
    assert.equal(switched.modeId, 'realistic-portrait')
    assert.equal(switched.modeName, '写实人像摄影')

    // Active turn lock blocks mode switch
    const release = turnLock.tryAcquire(conv.id)
    assert.ok(release)
    await assert.rejects(() => controller.update(conv.id, { modeId: 'batch-explore' }), ConflictException)
    release()

    // Once first message exists, mode switch is strictly locked (409)
    await db.insert(schema.messages).values({
      conversationId: conv.id,
      role: 'user',
      parts: [{ type: 'text', text: 'hello' }],
    })
    await assert.rejects(() => controller.update(conv.id, { modeId: 'batch-explore' }), ConflictException)

    // Invalid modeId returns 400
    await assert.rejects(() => controller.create({ modeId: 'no-such-mode' }), BadRequestException)
  } finally {
    await close()
  }
})

test('duplicate, delete default fallback, cross-kind single-PK collision, and builtin guards', async () => {
  const { db, close } = await createDb()
  try {
    const prompts = new PromptsService(db)
    await assert.rejects(() => prompts.updateSkill('anime-illustration', { body: 'hack' }), ForbiddenException)
    await assert.rejects(() => prompts.deleteSkill('anime-illustration'), ForbiddenException)

    const dup = await prompts.duplicateSkill('anime-illustration', { id: 'my-anime', name: '我的动漫' })
    assert.equal(dup.trust, 'user')
    assert.equal(dup.kind, 'mode')

    // Cross-kind collision with existing mode ID rejected with 409
    await assert.rejects(
      () => prompts.createSkill({ id: 'my-anime', kind: 'general', name: '冲突', body: 'x' }),
      ConflictException,
    )

    // Deleting active default mode falls back to 'free'
    await prompts.updateConfig({ defaultModeId: 'my-anime' })
    const del = await prompts.deleteSkill('my-anime')
    assert.equal(del.resetDefaultMode, true)
    const cfg = await prompts.getConfig()
    assert.equal(cfg.defaultModeId, 'free')
  } finally {
    await close()
  }
})

test('/skill-id parser handles CJK boundaries, ignores code blocks/URLs, caps at 4, and compactor reclaims large skill_invoke', async () => {
  const { db, close } = await createDb()
  try {
    const prompts = new PromptsService(db)
    await prompts.createSkill({
      id: 'cjk-skill',
      kind: 'general',
      name: '中文触发测试',
      body: 'X'.repeat(5000),
      activation: 'on_demand',
    })

    const text = [
      '请先看 https://example.com/cjk-skill/path 不要误触发',
      '```txt',
      '/quality-checklist',
      '```',
      '/cjk-skill，帮我画一张图，顺便带 /quality-checklist和重复的 /cjk-skill',
    ].join('\n')

    const parts = await prompts.resolveSlashSkills(text)
    assert.deepEqual(parts.map(p => p.skillId), ['cjk-skill', 'quality-checklist'])

    // Compactor reclaims large skill_invoke bodies
    const makeMsg = (seq: number, role: 'user' | 'assistant', msgParts: MessageDto['parts']) => ({
      id: `m-${seq}`,
      conversationId: 'c1',
      role,
      parts: msgParts,
      createdAt: '2026-01-01T00:00:00Z',
      seq,
    })
    const rows = [
      makeMsg(1, 'user', [{ type: 'text', text: 't1' }, { type: 'skill_invoke', skillId: 'cjk-skill', name: '中文触发测试', body: 'A'.repeat(15000) }]),
      makeMsg(2, 'assistant', [{ type: 'text', text: 'r1' }]),
      makeMsg(3, 'user', [{ type: 'text', text: 't2' }]),
      makeMsg(4, 'assistant', [{ type: 'text', text: 'r2' }]),
      makeMsg(5, 'user', [{ type: 'text', text: 't3' }]),
    ]
    const watermark = computeNextCompactWatermark(rows, 0)
    assert.equal(watermark, 2)
    const { history } = projectHistoryForLlm(rows, watermark)
    const compactedPart = history[0]!.parts[1]!
    assert.equal(compactedPart.type, 'text')
    assert.ok(compactedPart.type === 'text' && compactedPart.text.includes('已折叠'))
  } finally {
    await close()
  }
})

test('tool security: mode_creator cannot be enabled via atelier_enable_tools and overwrite guards general skills & builtins', async () => {
  const { db, close } = await createDb()
  try {
    const prompts = new PromptsService(db)
    const readTool = createReadSkillTool(prompts)
    const saveTool = createSaveCreativeModeTool(prompts)

    assert.equal(REACTIVE_ALLOWED_TOOLS.has('atelier_read_skill'), true)
    assert.equal(REACTIVE_ALLOWED_TOOLS.has('atelier_save_creative_mode'), false)

    const loader = createSessionToolLoader([
      { name: 'comfyui_workflow', description: '', parameters: {}, execute: async () => ({}) },
      { name: 'comfyui_workflow_edit', description: '', parameters: {}, execute: async () => ({}) },
      readTool,
      saveTool,
    ])
    // Neither skill tool leaks into default active tools
    assert.equal(loader.getActiveTools().some(t => t.name === 'atelier_save_creative_mode'), false)
    assert.equal(loader.getActiveTools().some(t => t.name === 'atelier_read_skill'), false)

    // atelier_enable_tools rejects mode_creator
    const enableMeta = loader.getTool('atelier_enable_tools')!
    const res = await enableMeta.execute({ groups: ['mode_creator', 'skill_read'] }, {} as never) as { ok: boolean }
    assert.equal(res.ok, false)
    assert.equal(loader.getActiveTools().some(t => t.name === 'atelier_save_creative_mode'), false)

    // Save mode tool creates valid mode, refuses overwriting builtin or general skill
    await prompts.createSkill({ id: 'user-gen', kind: 'general', name: '普通技能', body: 'gen' })
    const blockedBuiltin = await saveTool.execute({ id: MODE_CREATOR_ID, name: 'x', body: 'y', overwrite: true }, {} as never) as { ok: boolean; code?: string }
    assert.equal(blockedBuiltin.ok, false)
    assert.equal(blockedBuiltin.code, 'forbidden_overwrite')

    const blockedGeneral = await saveTool.execute({ id: 'user-gen', name: 'x', body: 'y', overwrite: true }, {} as never) as { ok: boolean; code?: string }
    assert.equal(blockedGeneral.ok, false)
    assert.equal(blockedGeneral.code, 'forbidden_overwrite')

    const saved = await saveTool.execute({ id: 'cel-art', name: '赛璐璐', description: 'desc', body: 'rules' }, {} as never) as { ok: boolean; mode?: { id: string } }
    assert.equal(saved.ok, true)
    assert.equal(saved.mode?.id, 'cel-art')
  } finally {
    await close()
  }
})
