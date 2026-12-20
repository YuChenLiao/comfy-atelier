import assert from 'node:assert/strict'
import { test } from 'node:test'
import { PGlite } from '@electric-sql/pglite'
import { drizzle } from 'drizzle-orm/pglite'
import type { ToolSpec } from 'agent-comfyui-workbench-core'
import * as schema from '../src/database/schema.js'
import type { AtelierDb } from '../src/database/database.module.js'
import { AgentLoopService } from '../src/agent/agent-loop.service.js'
import { ConversationTurnLock } from '../src/agent/conversation-turn-lock.service.js'
import { createTurnToolSession, ENABLE_TOOLS_NAME } from '../src/agent/tool-loader.js'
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
].map(fakeTool)

test('createTurnToolSession exposes only base 5 tools plus atelier_enable_tools initially', () => {
  const session = createTurnToolSession(ALL_TOOLS, 'lite')
  const names = session.getActiveToolDefs().map(t => t.name)
  assert.deepEqual(names, [
    'comfyui_doctor',
    'comfyui_workflow',
    'comfyui_run',
    'comfyui_runs',
    'comfyui_rerun',
    ENABLE_TOOLS_NAME,
  ])
  assert.equal(session.getTool('comfyui_character'), undefined)
})

test('calling atelier_enable_tools dynamically mounts requested tool groups for subsequent steps', async () => {
  const session = createTurnToolSession(ALL_TOOLS, 'lite')
  const enabler = session.getTool(ENABLE_TOOLS_NAME)
  assert.ok(enabler)

  const res = (await enabler.execute({ groups: ['materials'] }, { callId: 'c1' })) as {
    ok: boolean
    enabledGroups: string[]
    newlyAddedTools: string[]
  }
  assert.equal(res.ok, true)
  assert.deepEqual(res.enabledGroups, ['materials'])
  assert.equal(res.newlyAddedTools.includes('comfyui_character'), true)
  assert.equal(res.newlyAddedTools.includes('danbooru_lookup'), true)

  const afterNames = session.getActiveToolDefs().map(t => t.name)
  assert.equal(afterNames.includes('comfyui_character'), true)
  assert.equal(afterNames.includes('comfyui_run_batch'), false)
  assert.equal(afterNames.includes(ENABLE_TOOLS_NAME), true)

  // Enabling remaining groups hides atelier_enable_tools once everything is loaded
  await enabler.execute({ groups: ['batch', 'edit'] }, { callId: 'c2' })
  const finalNames = session.getActiveToolDefs().map(t => t.name)
  assert.equal(finalNames.includes('comfyui_run_batch'), true)
  assert.equal(finalNames.includes('comfyui_workflow_edit'), true)
  assert.equal(finalNames.includes(ENABLE_TOOLS_NAME), false)
})

test('createTurnToolSession rejects invalid groups gracefully', async () => {
  const session = createTurnToolSession(ALL_TOOLS, 'lite')
  const enabler = session.getTool(ENABLE_TOOLS_NAME)!
  const res = (await enabler.execute({ groups: ['unknown'] }, { callId: 'c3' })) as { ok: boolean; code?: string }
  assert.equal(res.ok, false)
  assert.equal(res.code, 'invalid_groups')
})

test('AgentLoopService injects newly enabled tools on the very next LLM step', async () => {
  const client = new PGlite()
  await client.waitReady
  await client.exec(`
    CREATE TABLE conversations (
      id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      title text NOT NULL DEFAULT '新画室对话',
      provider text NOT NULL DEFAULT 'deepseek',
      model text NOT NULL DEFAULT 'deepseek-chat',
      toolset text NOT NULL DEFAULT 'lite',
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
  `)
  const db: AtelierDb = drizzle(client, { schema })
  try {
    const [conv] = await db.insert(schema.conversations).values({ title: 'lazy-tools' }).returning()
    const seenToolSets: string[][] = []
    let step = 0
    const llmStub = {
      async *streamTurn(_provider: string, input: { tools: Array<{ name: string }> }): AsyncGenerator<LlmStreamChunk> {
        seenToolSets.push(input.tools.map(t => t.name))
        step += 1
        if (step === 1) {
          yield { type: 'tool_call', callId: 'en-1', name: ENABLE_TOOLS_NAME, args: { groups: ['materials'] } }
        } else {
          yield { type: 'text_delta', delta: 'materials ready' }
        }
      },
    } as unknown as LlmRouterService

    const settingsStub = {
      resolve: async () => ({
        defaultProvider: 'deepseek',
        defaultModel: 'fake',
        defaultToolset: 'lite',
        deepseekApiKey: 'k',
        deepseekBaseUrl: 'http://127.0.0.1:9',
        geminiApiKey: '',
        geminiBaseUrl: '',
      }),
    } as unknown as SettingsService

    const wbStub = {
      outputDir: '/tmp',
      getTools: () => ALL_TOOLS,
      isAuthorizedPath: () => true,
      resolveUpload: () => undefined,
    } as unknown as WorkbenchService

    const agent = new AgentLoopService(db, llmStub, settingsStub, wbStub, new ConversationTurnLock())
    await agent.runTurn(conv!.id, { text: 'find a character sheet' }, () => {}, new AbortController().signal)

    assert.equal(seenToolSets.length, 2)
    assert.equal(seenToolSets[0]?.includes('comfyui_character'), false)
    assert.equal(seenToolSets[0]?.includes(ENABLE_TOOLS_NAME), true)
    assert.equal(seenToolSets[1]?.includes('comfyui_character'), true)
    assert.equal(seenToolSets[1]?.includes('danbooru_lookup'), true)
  } finally {
    await client.close()
  }
})
