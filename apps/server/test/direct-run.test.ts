import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { test } from 'node:test'
import { PGlite } from '@electric-sql/pglite'
import { drizzle } from 'drizzle-orm/pglite'
import { BadRequestException, ForbiddenException, NotFoundException } from '@nestjs/common'
import type { ToolSpec } from 'agent-comfyui-workbench-core'
import type { AtelierDb } from '../src/database/database.module.js'
import * as schema from '../src/database/schema.js'
import { executeDirectRun } from '../src/workbench/direct-run.js'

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
`

function createTempWorkflowDir(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'atelier-direct-run-'))
  const wfJson = {
    '1': { class_type: 'CheckpointLoaderSimple', inputs: { ckpt_name: 'demo.safetensors' } },
    '2': { class_type: 'CLIPTextEncode', inputs: { text: '1girl', clip: ['1', 1] } },
    '3': { class_type: 'LoadImage', inputs: { image: 'example.png' } },
    '4': {
      class_type: 'KSampler',
      inputs: {
        model: ['1', 0],
        positive: ['2', 0],
        negative: ['2', 0],
        latent_image: ['3', 0],
        seed: 42,
        steps: 20,
        cfg: 7,
      },
    },
  }
  const wfSchema = {
    workflowId: 'demo-t2i',
    title: '演示生图',
    description: 'test',
    enabled: true,
    workflowHash: 'hash-demo-1',
    inputs: [
      { name: 'positive', type: 'text', group: 'basic', required: false, default: '1girl' },
      { name: 'seed', type: 'seed', group: 'basic', required: false, default: 42 },
      { name: 'steps', type: 'integer', group: 'advanced', required: false, default: 20 },
      { name: 'ref_image', type: 'image', group: 'basic', required: false },
    ],
    outputs: [{ kind: 'image', count: 1 }],
    models: [],
    meta: { nodeCount: 4 },
  }
  fs.writeFileSync(path.join(dir, 'demo-t2i.json'), JSON.stringify(wfJson), 'utf8')
  fs.writeFileSync(path.join(dir, 'demo-t2i.schema.json'), JSON.stringify(wfSchema), 'utf8')
  return dir
}

test('executeDirectRun submits silent 0-token runs, randomizes seeds for count>1, and enforces media path security', async () => {
  const client = new PGlite()
  await client.waitReady
  await client.exec(DDL)
  const db = drizzle(client, { schema }) as unknown as AtelierDb
  const workflowsDir = createTempWorkflowDir()
  const authorizedFile = path.join(workflowsDir, 'authorized.png')
  fs.writeFileSync(authorizedFile, 'ok')

  const executedCalls: Array<{ args: Record<string, unknown>; ctx: Record<string, unknown> }> = []
  let seq = 0
  const fakeRunTool: ToolSpec = {
    name: 'comfyui_run',
    description: 'run',
    parameters: { type: 'object', properties: {} },
    execute: async (args, ctx) => {
      seq += 1
      executedCalls.push({ args: args as Record<string, unknown>, ctx: ctx as Record<string, unknown> })
      return {
        ok: true,
        promptId: `direct-pid-${seq}`,
        workflowHash: 'hash-demo-1',
        effective: (args as { vars?: Record<string, unknown> }).vars ?? {},
        artifacts: [],
      }
    },
  }

  const workbench = {
    runtime: { workflowsDir, driver: { runs: { get: () => undefined } } },
    outputDir: workflowsDir,
    getTools: () => [fakeRunTool],
    resolveUpload: (id: string) => (id === 'up-1' ? { id: 'up-1', path: authorizedFile, name: 'authorized.png', mime: 'image/png', size: 2 } : undefined),
    isAuthorizedPath: (p: string) => path.resolve(p) === path.resolve(authorizedFile),
  }

  const deps = {
    db,
    workbench: workbench as never,
    registerCallConversation: () => {},
    unregisterCallConversation: () => {},
    onRunRegistered: async () => {},
  }

  try {
    // 1. Auto-creates conversation, resolves uploadId, runs count=2 with distinct random seeds, never passes deliverNotice
    const res = await executeDirectRun(deps, {
      workflowId: 'demo-t2i',
      vars: { positive: 'silver hair', seed: 42, image: 'up-1' },
      count: 2,
      seedMode: 'keep',
      sourcePromptId: 'orig-1',
    })
    assert.equal(res.createdConversation, true)
    assert.equal(res.runs.length, 2)
    assert.equal(res.runs[0]?.toolCallId, 'direct:orig-1')
    assert.equal(executedCalls.length, 2)
    assert.equal('deliverNotice' in executedCalls[0]!.ctx, false)
    assert.equal((executedCalls[0]!.args.vars as Record<string, unknown>).image, authorizedFile)
    // First run keeps seed=42 because seedMode='keep', second run gets randomized
    assert.equal((executedCalls[0]!.args.vars as Record<string, unknown>).seed, 42)
    assert.notEqual((executedCalls[1]!.args.vars as Record<string, unknown>).seed, 42)

    // 2. Plain remote filename without path separators passes through
    const remoteRes = await executeDirectRun(deps, {
      workflowId: 'demo-t2i',
      conversationId: res.conversationId,
      vars: { positive: 'cyberpunk', image: 'example.png' },
      seedMode: 'random',
    })
    assert.equal(remoteRes.createdConversation, false)
    assert.equal(remoteRes.conversationId, res.conversationId)
    assert.equal((executedCalls[2]!.args.vars as Record<string, unknown>).image, 'example.png')

    // 3. Rejects unauthorized local path in image slot
    await assert.rejects(
      () => executeDirectRun(deps, {
        workflowId: 'demo-t2i',
        vars: { image: path.join(os.tmpdir(), 'secret.png') },
      }),
      ForbiddenException,
    )

    // 4. Rejects invalid workflowId, count, seedMode, non-string conversationId, missing workflow
    await assert.rejects(() => executeDirectRun(deps, { workflowId: '../bad', vars: {} }), BadRequestException)
    await assert.rejects(() => executeDirectRun(deps, { workflowId: 'demo-t2i', vars: {}, count: 5 }), BadRequestException)
    await assert.rejects(() => executeDirectRun(deps, { workflowId: 'demo-t2i', vars: {}, seedMode: 'bad' }), BadRequestException)
    await assert.rejects(() => executeDirectRun(deps, { workflowId: 'demo-t2i', vars: {}, conversationId: 123 }), BadRequestException)
    await assert.rejects(() => executeDirectRun(deps, { workflowId: 'nonexistent', vars: {} }), NotFoundException)

    // 5. Mask slot path authorization + uploadId resolution + orphan conversation cleanup on failure
    const inpaintJson = {
      '1': { class_type: 'LoadImageMask', inputs: { image: 'mask.png', channel: 'alpha' } },
      '2': { class_type: 'SaveImage', inputs: { images: ['1', 0] } },
    }
    fs.writeFileSync(path.join(workflowsDir, 'demo-mask.json'), JSON.stringify(inpaintJson), 'utf8')
    await assert.rejects(
      () => executeDirectRun(deps, {
        workflowId: 'demo-mask',
        vars: { image: path.join(os.tmpdir(), 'leak-mask.png') },
      }),
      ForbiddenException,
    )

    // Failing on run 0 cleans up auto-created conversation (no orphan row)
    const convsBefore = await db.select().from(schema.conversations)
    const failTool: ToolSpec = {
      name: 'comfyui_run',
      description: 'fail',
      parameters: { type: 'object', properties: {} },
      execute: async () => ({ ok: false, error: 'boom' }),
    }
    await assert.rejects(
      () => executeDirectRun(
        { ...deps, workbench: { ...workbench, getTools: () => [failTool] } as never },
        { workflowId: 'demo-t2i', vars: { positive: 'test' } },
      ),
      BadRequestException,
    )
    const convsAfter = await db.select().from(schema.conversations)
    assert.equal(convsAfter.length, convsBefore.length)

    // Disabled workflow is rejected upfront
    fs.writeFileSync(path.join(workflowsDir, 'demo-t2i.meta.json'), JSON.stringify({ enabled: false }), 'utf8')
    await assert.rejects(
      () => executeDirectRun(deps, { workflowId: 'demo-t2i', vars: {} }),
      BadRequestException,
    )
  } finally {
    await client.close()
    fs.rmSync(workflowsDir, { recursive: true, force: true })
  }
})
