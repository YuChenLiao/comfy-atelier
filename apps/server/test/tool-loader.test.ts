import assert from 'node:assert/strict'
import { test } from 'node:test'
import { PGlite } from '@electric-sql/pglite'
import { drizzle } from 'drizzle-orm/pglite'
import { eq } from 'drizzle-orm'
import type { ToolSpec } from 'agent-comfyui-workbench-core'
import * as schema from '../src/database/schema.js'
import type { AtelierDb } from '../src/database/database.module.js'
import { AgentLoopService } from '../src/agent/agent-loop.service.js'
import { buildSystemPrompt } from '../src/agent/agent-prompts.js'
import { ConversationTurnLock } from '../src/agent/conversation-turn-lock.service.js'
import {
  createSessionToolLoader,
  detectRequiredGroupsFromHistory,
  ENABLE_TOOLS_NAME,
} from '../src/agent/tool-loader.js'
import type { AssetsService } from '../src/assets/assets.service.js'
import type { LlmRouterService } from '../src/llm/llm-router.service.js'
import type { LlmStreamChunk } from '../src/llm/llm.types.js'
import type { SettingsService } from '../src/settings/settings.service.js'
import type { WorkbenchService } from '../src/workbench/workbench.service.js'

function fakeTool(name: string): ToolSpec {
  return {
    name,
    description: `tool ${name}`,
    parameters: { type: 'object', properties: {} },
    execute: async () => ({ ok: true, tool: name }),
  }
}

const ALL_TOOLS: ToolSpec[] = [
  'comfyui_doctor',
  'comfyui_workflow',
  'comfyui_run',
  'comfyui_runs',
  'comfyui_rerun',
  'comfyui_run_batch',
  'comfyui_workflow_edit',
  'comfyui_node_search',
  'comfyui_material',
  'comfyui_character',
  'comfyui_costume',
  'comfyui_pose',
  'comfyui_compose',
  'danbooru_lookup',
  'danbooru_sync',
  'atelier_inspect_asset',
  'atelier_inspect_material',
].map(fakeTool)

const CONV_DDL = `
  CREATE TABLE conversations (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    title text NOT NULL DEFAULT '新画室对话',
    provider text NOT NULL DEFAULT 'deepseek',
    model text NOT NULL DEFAULT 'deepseek-chat',
    toolset text NOT NULL DEFAULT 'lite',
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
`

test('buildSystemPrompt strips mandatory first-step comfyui_doctor line from core guide', () => {
  const prompt = buildSystemPrompt()
  assert.equal(prompt.includes('先用 `comfyui_doctor'), false)
  assert.match(prompt, /常规生图直接用/)
  assert.match(prompt, /后台任务通知/)
})

test('createSessionToolLoader exposes minimal 5 tools and appends enabled groups strictly at tail', async () => {
  const loader = createSessionToolLoader(ALL_TOOLS)
  const initial = loader.getActiveToolDefs().map(t => t.name)
  assert.deepEqual(initial, [
    'comfyui_workflow',
    'comfyui_run',
    'comfyui_runs',
    'comfyui_rerun',
    ENABLE_TOOLS_NAME,
  ])
  assert.equal(loader.getTool('comfyui_doctor'), undefined)
  assert.equal(loader.getTool('atelier_inspect_asset'), undefined)
  assert.equal(loader.getTool('atelier_inspect_material'), undefined)

  const enabler = loader.getTool(ENABLE_TOOLS_NAME)!
  // Mount materials first, then edit (which includes comfyui_doctor at index 0 of ALL_TOOLS)
  const res1 = (await enabler.execute({ groups: ['materials'] }, { callId: 'c1' })) as {
    ok: boolean
    enabledGroups: string[]
    newlyAddedTools: string[]
  }
  assert.equal(res1.ok, true)
  assert.deepEqual(res1.enabledGroups, ['materials'])
  assert.equal(res1.newlyAddedTools.includes('comfyui_character'), true)
  const afterMaterials = loader.getActiveToolDefs().map(t => t.name)
  assert.equal(afterMaterials[4], ENABLE_TOOLS_NAME)

  await enabler.execute({ groups: ['edit'] }, { callId: 'c2' })
  const afterEdit = loader.getActiveToolDefs().map(t => t.name)
  // Strict append-only prefix preservation: earlier tools stay at exact same indices
  assert.deepEqual(afterEdit.slice(0, afterMaterials.length), afterMaterials)
  assert.equal(afterEdit[4], ENABLE_TOOLS_NAME)
  assert.equal(afterEdit.includes('comfyui_doctor'), true)
  assert.equal(afterEdit.includes('comfyui_workflow_edit'), true)

  // Enabling final group keeps atelier_enable_tools permanently in slot 5
  await enabler.execute({ groups: ['batch'] }, { callId: 'c3' })
  const finalNames = loader.getActiveToolDefs().map(t => t.name)
  assert.deepEqual(finalNames.slice(0, afterEdit.length), afterEdit)
  assert.equal(finalNames[4], ENABLE_TOOLS_NAME)
  assert.equal(finalNames.includes('comfyui_run_batch'), true)
})

test('createSessionToolLoader rejects invalid groups gracefully', async () => {
  const loader = createSessionToolLoader(ALL_TOOLS)
  const enabler = loader.getTool(ENABLE_TOOLS_NAME)!
  const res = (await enabler.execute({ groups: ['unknown'] }, { callId: 'c-bad' })) as { ok: boolean; code?: string }
  assert.equal(res.ok, false)
  assert.equal(res.code, 'invalid_groups')
})

test('detectRequiredGroupsFromHistory detects asset/material refs and legacy tool_calls', () => {
  const groups = detectRequiredGroupsFromHistory([
    {
      parts: [
        {
          type: 'asset_ref',
          assetId: 'a1',
          path: 'D:\\out\\a.png',
          name: 'a.png',
          mime: 'image/png',
          kind: 'image',
          width: 512,
          height: 512,
        },
        {
          type: 'material_ref',
          ref: 'personal:m1',
          packId: 'personal',
          packName: '我的素材库',
          kind: 'entry',
          name: 'm1',
          hasImage: false,
        },
        { type: 'tool_call', callId: 'tc1', name: 'comfyui_doctor', args: {} },
      ],
    },
  ])
  assert.deepEqual(groups, ['asset_inspect', 'material_inspect', 'edit'])
})

test('AgentLoopService persists session tool groups monotonically across turns and auto-mounts asset_inspect at step 0', async () => {
  const client = new PGlite()
  await client.waitReady
  await client.exec(CONV_DDL)
  const db: AtelierDb = drizzle(client, { schema })
  try {
    const [conv] = await db.insert(schema.conversations).values({ title: 'monotonic-tools' }).returning()
    const seenToolSets: string[][] = []
    let callCount = 0
    const llmStub = {
      async *streamTurn(_provider: string, input: { tools: Array<{ name: string }> }): AsyncGenerator<LlmStreamChunk> {
        seenToolSets.push(input.tools.map(t => t.name))
        callCount += 1
        if (callCount === 1) {
          yield { type: 'tool_call', callId: 'en-1', name: ENABLE_TOOLS_NAME, args: { groups: ['materials'] } }
        } else {
          yield { type: 'text_delta', delta: 'ok' }
        }
      },
    } as unknown as LlmRouterService

    const settingsStub = {
      resolve: async () => ({
        defaultProvider: 'deepseek',
        defaultModel: 'fake',
        deepseekApiKey: 'k',
        deepseekBaseUrl: 'http://127.0.0.1:9',
        geminiApiKey: '',
        geminiBaseUrl: '',
      }),
    } as unknown as SettingsService

    const wbStub = {
      outputDir: '/tmp',
      getTools: () => ALL_TOOLS.filter(t => !t.name.startsWith('atelier_')),
      isAuthorizedPath: () => true,
      resolveUpload: () => undefined,
    } as unknown as WorkbenchService

    let assetExists = true
    const fakeAssets = {
      resolveActiveByIds: async (ids: string[]) => ids.map(id => ({
        id,
        filePath: '/tmp/a.png',
        fileName: 'a.png',
        mime: 'image/png',
        kind: 'image' as const,
        width: 512,
        height: 512,
        workflowId: 'wf',
        seed: '1',
        positivePrompt: 'cat',
      })),
      inspectAsset: async () => {
        if (!assetExists) throw new Error('deleted')
        return { ok: true }
      },
    } as unknown as AssetsService

    const agent = new AgentLoopService(
      db, llmStub, settingsStub, wbStub, new ConversationTurnLock(),
      undefined, undefined, undefined, fakeAssets,
    )

    // Turn 1: enables materials via meta-tool
    await agent.runTurn(conv!.id, { text: 'find a character' }, () => {}, new AbortController().signal)
    assert.equal(seenToolSets.length, 2)
    assert.equal(seenToolSets[0]?.includes('comfyui_character'), false)
    assert.equal(seenToolSets[1]?.includes('comfyui_character'), true)

    // Turn 2: references an asset -> auto-mounts asset_inspect at step 0 AND retains materials from Turn 1
    await agent.runTurn(
      conv!.id,
      { text: 'remix this', assetIds: ['11111111-1111-4111-8111-111111111111'] },
      () => {},
      new AbortController().signal,
    )
    assert.equal(seenToolSets.length, 3)
    const turn2 = seenToolSets[2]!
    assert.deepEqual(turn2.slice(0, seenToolSets[1]!.length), seenToolSets[1])
    assert.equal(turn2.includes('atelier_inspect_asset'), true)

    // Turn 3: even after asset is deleted, asset_inspect and materials remain monotonically mounted
    assetExists = false
    await agent.runTurn(conv!.id, { text: 'continue' }, () => {}, new AbortController().signal)
    assert.equal(seenToolSets.length, 4)
    assert.deepEqual(seenToolSets[3], turn2)

    const [persisted] = await db.select().from(schema.conversations).where(eq(schema.conversations.id, conv!.id))
    assert.deepEqual(persisted?.enabledToolGroups, ['materials', 'asset_inspect'])
  } finally {
    await client.close()
  }
})
