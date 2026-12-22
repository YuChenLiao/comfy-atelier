import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { test } from 'node:test'
import { PGlite } from '@electric-sql/pglite'
import { drizzle } from 'drizzle-orm/pglite'
import { eq } from 'drizzle-orm'
import sharp from 'sharp'
import type { ToolSpec } from 'agent-comfyui-workbench-core'
import type { AtelierSseEvent, WorkflowSurfaceDto } from '@atelier/shared'
import * as schema from '../src/database/schema.js'
import type { AtelierDb } from '../src/database/database.module.js'
import type { ConversationEventBus } from '../src/events/conversation-event-bus.service.js'
import { ConversationTurnLock } from '../src/agent/conversation-turn-lock.service.js'
import { createPipelineTools } from '../src/agent/pipeline-tools.js'
import { PipelinesService } from '../src/pipelines/pipelines.service.js'
import type { PipelineAgentBridge, PipelineAgentRefineRequest } from '../src/pipelines/pipelines.service.js'
import type { VlmCritiqueService } from '../src/vision/vlm-critique.service.js'
import type { RunSyncService } from '../src/workbench/run-sync.service.js'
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
CREATE TABLE pipeline_runs (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  conversation_id uuid NOT NULL REFERENCES conversations(id) ON DELETE CASCADE,
  title text NOT NULL DEFAULT '多阶段创作流水线',
  status text NOT NULL DEFAULT 'drafting',
  pick_mode text NOT NULL DEFAULT 'manual',
  draft_workflow_id text NOT NULL,
  draft_count integer NOT NULL DEFAULT 4,
  draft_vars jsonb NOT NULL DEFAULT '{}'::jsonb,
  draft_prompt_ids jsonb NOT NULL DEFAULT '[]'::jsonb,
  candidates jsonb NOT NULL DEFAULT '[]'::jsonb,
  picked_prompt_id text,
  picked_artifact_index integer,
  picked_asset_id uuid,
  picked_path text,
  refine_config jsonb NOT NULL DEFAULT '{"mode":"deterministic"}'::jsonb,
  refine_prompt_id text,
  refine_artifacts jsonb NOT NULL DEFAULT '[]'::jsonb,
  error text,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  finished_at timestamptz
);
`

async function makePng(filePath: string, r = 120, g = 140, b = 160): Promise<void> {
  await sharp({ create: { width: 64, height: 64, channels: 3, background: { r, g, b } } }).png().toFile(filePath)
}

function makeSurface(
  workflowId: string,
  inputs: WorkflowSurfaceDto['inputs'],
  enabled = true,
): WorkflowSurfaceDto {
  return {
    workflowId,
    title: workflowId,
    description: '',
    enabled,
    workflowHash: `hash-${workflowId}`,
    inputs,
    outputs: [{ kind: 'image', count: 1 }],
    meta: { nodeCount: 5 },
    presets: [],
    hasSkill: false,
    skill: '',
    skillHash: '',
  }
}

function createHarness(db: AtelierDb, tmpDir: string) {
  const events: AtelierSseEvent[] = []
  const settledListeners = new Set<(row: typeof schema.generationRuns.$inferSelect) => Promise<void>>()
  const memRuns = new Map<string, { state: string; artifacts?: Array<{ path: string; width?: number; height?: number }> }>()
  const markedSkillSessions: Array<{ sessionId: string; workflowId: string }> = []
  const seenRunCalls: Array<{ tool: string; args: Record<string, unknown>; sessionId?: string }> = []
  const cancelledRuns: string[] = []
  let seq = 0

  const surfaces = new Map<string, WorkflowSurfaceDto>([
    ['t2i_draft', makeSurface('t2i_draft', [
      { name: 'prompt', type: 'string', group: 'basic', required: true },
      { name: 'seed', type: 'number', group: 'basic', required: false },
      { name: 'ref_image', type: 'image', group: 'advanced', required: false },
    ])],
    ['upscale_2x', makeSurface('upscale_2x', [
      { name: 'mask', type: 'mask', group: 'basic', required: false },
      { name: 'input_image', type: 'image', group: 'basic', required: true },
      { name: 'denoise', type: 'number', group: 'basic', required: false },
    ])],
    ['mask_only', makeSurface('mask_only', [
      { name: 'mask', type: 'mask', group: 'basic', required: true },
    ])],
  ])

  const tools: ToolSpec[] = [
    {
      name: 'comfyui_run',
      description: 'run',
      parameters: { type: 'object', properties: {} },
      execute: async (args, exec) => {
        seq += 1
        const pid = `p-${seq}`
        seenRunCalls.push({ tool: 'comfyui_run', args, sessionId: exec?.sessionId })
        memRuns.set(pid, { state: 'queued' })
        return { ok: true, promptId: pid, effectiveVars: args.vars ?? {} }
      },
    },
    {
      name: 'comfyui_run_batch',
      description: 'batch',
      parameters: { type: 'object', properties: {} },
      execute: async (args, exec) => {
        seenRunCalls.push({ tool: 'comfyui_run_batch', args, sessionId: exec?.sessionId })
        const rawRuns = Array.isArray(args.runs) ? (args.runs as Array<{ vars?: Record<string, unknown> }>) : []
        const sharedVars = (args.vars ?? {}) as Record<string, unknown>
        const promptIds: string[] = []
        const results: Array<{ promptId: string; effectiveVars: Record<string, unknown> }> = []
        for (const item of rawRuns) {
          seq += 1
          const pid = `p-${seq}`
          promptIds.push(pid)
          memRuns.set(pid, { state: 'queued' })
          results.push({ promptId: pid, effectiveVars: { ...sharedVars, ...(item.vars ?? {}) } })
        }
        return { ok: true, promptIds, results }
      },
    },
  ]

  const workbench = {
    outputDir: tmpDir,
    getTools: () => tools,
    isAuthorizedPath: (p: string) => p.startsWith(tmpDir),
    getRunStatus: async (pid: string) => {
      const [row] = await db.select().from(schema.generationRuns).where(eq(schema.generationRuns.promptId, pid))
      if (!row) return null
      return { promptId: pid, state: row.state, workflowId: row.workflowId, vars: row.vars, artifacts: row.artifacts }
    },
    runtime: {
      workflowsDir: '',
      skillGate: {
        markRead: (sessionId: string, workflowId: string) => {
          markedSkillSessions.push({ sessionId, workflowId })
        },
      },
      driver: { runs: { get: (pid: string) => memRuns.get(pid) } },
    },
  } as unknown as WorkbenchService

  const runSync = {
    registerCallConversation: () => {},
    unregisterCallConversation: () => {},
    onRunRegistered: async () => {},
    whenStartupReconciled: async () => {},
    onRunSettled: (fn: (row: typeof schema.generationRuns.$inferSelect) => Promise<void>) => {
      settledListeners.add(fn)
      return () => { settledListeners.delete(fn) }
    },
    cancelRun: async (pid: string) => {
      cancelledRuns.push(pid)
      return null
    },
  } as unknown as RunSyncService

  const workflows = {
    getDetail: async (id: string) => {
      const s = surfaces.get(id)
      if (!s) throw new Error(`找不到工作流：${id}`)
      return s
    },
  } as unknown as WorkflowsService

  const eventBus = {
    publish: (_cid: string, ev: AtelierSseEvent) => { events.push(ev) },
  } as unknown as ConversationEventBus

  const settleRun = async (
    promptId: string,
    state: 'done' | 'failed' | 'cancelled' | 'unknown',
    artifacts: Array<{ path: string; width?: number; height?: number }> = [],
  ) => {
    const [updated] = await db
      .update(schema.generationRuns)
      .set({ state, artifacts, finishedAt: state === 'unknown' ? null : new Date() })
      .where(eq(schema.generationRuns.promptId, promptId))
      .returning()
    if (updated) {
      for (const fn of settledListeners) await fn(updated)
    }
  }

  return { workbench, runSync, workflows, eventBus, events, markedSkillSessions, seenRunCalls, cancelledRuns, settleRun }
}

test('PipelinesService manual+deterministic full lifecycle, SkillReadGate isolation, random seeds, Sidecar intersection & security guards', async () => {
  const client = new PGlite()
  await client.exec(DDL)
  const db = drizzle(client, { schema }) as unknown as AtelierDb
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'atelier-pipe-'))

  try {
    const [conv] = await db.insert(schema.conversations).values({ title: 'pipe-det' }).returning()
    const h = createHarness(db, tmpDir)
    const svc = new PipelinesService(db, h.workbench, h.runSync, h.workflows, undefined, undefined, h.eventBus)
    svc.onModuleInit()

    // Security: unauthorized local path in draftVars rejected with 403
    await assert.rejects(
      () => svc.startPipeline({
        conversationId: conv!.id,
        draftWorkflowId: 't2i_draft',
        draftCount: 2,
        draftVars: { prompt: '1girl', ref_image: '/etc/passwd' },
      }),
      /未授权/,
    )

    // Start 2-draft manual pipeline
    const started = await svc.startPipeline({
      conversationId: conv!.id,
      draftWorkflowId: 't2i_draft',
      draftCount: 2,
      draftVars: { prompt: '1girl, rainy neon street' },
      pickMode: 'manual',
      refine: { mode: 'deterministic', workflowId: 'upscale_2x', vars: { denoise: 0.35 } },
    })
    assert.equal(started.status, 'drafting')
    assert.equal(started.draftPromptIds.length, 2)
    // SkillReadGate used synthetic sessionId, never raw conversationId
    assert.ok(h.markedSkillSessions[0]?.sessionId.startsWith('pipeline:'))
    // Batch call passed runs with distinct random seeds
    const batchArgs = h.seenRunCalls[0]?.args as { runs: Array<{ vars: { seed: number } }> }
    assert.equal(batchArgs.runs.length, 2)
    assert.notEqual(batchArgs.runs[0]!.vars.seed, batchArgs.runs[1]!.vars.seed)

    // Partial failure: draft 1 fails, draft 2 succeeds -> transitions cleanly to awaiting_pick
    const img2 = path.join(tmpDir, 'draft2.png')
    await makePng(img2)
    await h.settleRun(started.draftPromptIds[0]!, 'failed')
    assert.equal((await svc.getById(started.id)).status, 'drafting')
    await h.settleRun(started.draftPromptIds[1]!, 'done', [{ path: img2, width: 64, height: 64 }])

    const awaiting = await svc.getById(started.id)
    assert.equal(awaiting.status, 'awaiting_pick')
    assert.equal(awaiting.candidates.length, 1)
    assert.equal(awaiting.candidates[0]?.path, img2)

    // Security: pickedPromptId outside draftPromptIds rejected; mask_only workflow rejected without mutating status
    await assert.rejects(() => svc.advancePipeline(started.id, { promptId: 'foreign-prompt' }), /不属于/)
    await assert.rejects(
      () => svc.advancePipeline(started.id, { promptId: started.draftPromptIds[1]!, refineWorkflowId: 'mask_only' }),
      /image/,
    )
    assert.equal((await svc.getById(started.id)).status, 'awaiting_pick')

    // Advance with deterministic upscale_2x: auto-picks input_image (NOT mask!), does not inject unknown prompt slot, enforces pickedPath last
    const refining = await svc.advancePipeline(started.id, {
      promptId: started.draftPromptIds[1]!,
      refineMode: 'deterministic',
      refineWorkflowId: 'upscale_2x',
      refineVars: { denoise: 0.4, input_image: img2 },
    })
    assert.equal(refining.status, 'refining')
    assert.ok(refining.refinePromptId)
    const refCall = h.seenRunCalls[1]!
    const refVars = refCall.args.vars as Record<string, unknown>
    assert.equal(refVars.input_image, img2)
    assert.equal(refVars.denoise, 0.4)
    assert.equal('prompt' in refVars, false)

    // Settle refine run -> done
    const refinedImg = path.join(tmpDir, 'refined.png')
    await makePng(refinedImg)
    await h.settleRun(refining.refinePromptId!, 'done', [{ path: refinedImg, width: 128, height: 128 }])
    const donePipe = await svc.getById(started.id)
    assert.equal(donePipe.status, 'done')
    assert.equal(donePipe.refineArtifacts[0]?.path, refinedImg)

    svc.onModuleDestroy()
  } finally {
    await client.close()
    fs.rmSync(tmpDir, { recursive: true, force: true })
  }
})

test('PipelinesService manual+agent override (409 busy, handoff & no-run revert), auto_vlm scoring/fallback, cancel & startup recovery', async () => {
  const client = new PGlite()
  await client.exec(DDL)
  const db = drizzle(client, { schema }) as unknown as AtelierDb
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'atelier-pipe-vlm-'))

  try {
    const [conv] = await db.insert(schema.conversations).values({ title: 'pipe-agent' }).returning()
    const h = createHarness(db, tmpDir)
    let vlmMode: 'score' | 'degraded' | 'slow-abort' = 'score'
    let abortObserved = false
    const fakeVision = {
      critiqueImage: async ({ promptId, signal }: { promptId?: string; signal?: AbortSignal }) => {
        if (vlmMode === 'slow-abort') {
          await new Promise<void>((_, reject) => {
            signal?.addEventListener('abort', () => {
              abortObserved = true
              reject(new Error('aborted'))
            })
          })
        }
        if (vlmMode === 'degraded') {
          return {
            ok: true,
            programmatic: { verdict: 'pass', flags: [] },
            shortCircuited: false,
            degradedReason: 'VLM 不可用',
            tookMs: 1,
          }
        }
        return {
          ok: true,
          programmatic: { verdict: 'pass', flags: [] },
          vlm: { overallScore: promptId === 'p-2' ? 9.2 : 6.5, matchesPrompt: true, summary: 'good', defects: [], suggestedTweaks: [] },
          shortCircuited: false,
          tookMs: 5,
        }
      },
    } as unknown as VlmCritiqueService

    let locked = false
    let capturedRefineReq: PipelineAgentRefineRequest | null = null
    const bridge: PipelineAgentBridge = {
      isLocked: () => locked,
      tryAcquire: () => {
        if (locked) return null
        locked = true
        return () => { locked = false }
      },
      onLockRelease: () => () => {},
      runRefineTurn: req => { capturedRefineReq = req },
    }

    const svc = new PipelinesService(db, h.workbench, h.runSync, h.workflows, undefined, fakeVision, h.eventBus)
    svc.registerAgentBridge(bridge)
    svc.onModuleInit()

    // 1. auto_vlm scores 2 drafts, picks p-2 (9.2) and auto-advances into deterministic upscale_2x
    const autoPipe = await svc.startPipeline({
      conversationId: conv!.id,
      draftWorkflowId: 't2i_draft',
      draftCount: 2,
      pickMode: 'auto_vlm',
      refine: { mode: 'deterministic', workflowId: 'upscale_2x' },
    })
    const img1 = path.join(tmpDir, 'a1.png')
    const img2 = path.join(tmpDir, 'a2.png')
    await makePng(img1)
    await makePng(img2)
    await h.settleRun(autoPipe.draftPromptIds[0]!, 'done', [{ path: img1, width: 64, height: 64 }])
    await h.settleRun(autoPipe.draftPromptIds[1]!, 'done', [{ path: img2, width: 64, height: 64 }])
    await new Promise(r => setTimeout(r, 30))

    const afterAuto = await svc.getById(autoPipe.id)
    assert.equal(afterAuto.status, 'refining')
    assert.equal(afterAuto.pickedPromptId, autoPipe.draftPromptIds[1])

    // 2. auto_vlm with all VLM degraded falls back cleanly to awaiting_pick
    vlmMode = 'degraded'
    const degPipe = await svc.startPipeline({
      conversationId: conv!.id,
      draftWorkflowId: 't2i_draft',
      draftCount: 1,
      pickMode: 'auto_vlm',
      refine: { mode: 'deterministic', workflowId: 'upscale_2x' },
    })
    await h.settleRun(degPipe.draftPromptIds[0]!, 'done', [{ path: img1, width: 64, height: 64 }])
    await new Promise(r => setTimeout(r, 30))
    const afterDeg = await svc.getById(degPipe.id)
    assert.equal(afterDeg.status, 'awaiting_pick')

    // 3. User switches degPipe to 'agent' mode: 409 when locked, succeeds when free, reverts to awaiting_pick if Agent submits no run
    locked = true
    await assert.rejects(
      () => svc.advancePipeline(degPipe.id, { promptId: degPipe.draftPromptIds[0]!, refineMode: 'agent', instruction: '提亮眼神光' }),
      /正在生成回复/,
    )
    locked = false
    const agentRefining = await svc.advancePipeline(degPipe.id, {
      promptId: degPipe.draftPromptIds[0]!,
      refineMode: 'agent',
      instruction: '提亮眼神光',
    })
    assert.equal(agentRefining.status, 'refining')
    assert.ok(capturedRefineReq !== null)
    const req = capturedRefineReq as PipelineAgentRefineRequest
    req.releaseLock()
    await req.onFinished({})
    assert.equal((await svc.getById(degPipe.id)).status, 'awaiting_pick')

    // 4. Cancel during scoring aborts VLM and marks cancelled
    vlmMode = 'slow-abort'
    const cancelPipe = await svc.startPipeline({
      conversationId: conv!.id,
      draftWorkflowId: 't2i_draft',
      draftCount: 1,
      pickMode: 'auto_vlm',
      refine: { mode: 'agent' },
    })
    const settlePromise = h.settleRun(cancelPipe.draftPromptIds[0]!, 'done', [{ path: img1, width: 64, height: 64 }])
    await new Promise(r => setTimeout(r, 20))
    const cancelled = await svc.cancelPipeline(cancelPipe.id)
    await settlePromise
    assert.equal(cancelled.status, 'cancelled')
    assert.equal(abortObserved, true)

    // 5. Startup reconciliation reverts refining-without-promptId back to awaiting_pick
    await db
      .update(schema.pipelineRuns)
      .set({ status: 'refining', refinePromptId: null })
      .where(eq(schema.pipelineRuns.id, degPipe.id))
    await svc.reconcilePipelinesOnStartup()
    assert.equal((await svc.getById(degPipe.id)).status, 'awaiting_pick')

    svc.onModuleDestroy()
  } finally {
    await client.close()
    fs.rmSync(tmpDir, { recursive: true, force: true })
  }
})

test('M5-A review regressions: unified abort/turnId, unknown draft preservation, discardConversation aborts scoring, tool sessionId & SkillReadGate, bare-file 403 & strict validation', async () => {
  const client = new PGlite()
  await client.exec(DDL)
  const db = drizzle(client, { schema }) as unknown as AtelierDb
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'atelier-pipe-reg-'))

  try {
    const [conv] = await db.insert(schema.conversations).values({ title: 'pipe-reg' }).returning()
    const [otherConv] = await db.insert(schema.conversations).values({ title: 'other' }).returning()
    const h = createHarness(db, tmpDir)
    const turnLock = new ConversationTurnLock()
    let scoringAborted = false

    const fakeVision = {
      critiqueImage: async ({ signal }: { signal?: AbortSignal }) => {
        await new Promise<void>((_, reject) => {
          signal?.addEventListener('abort', () => {
            scoringAborted = true
            reject(new Error('aborted'))
          })
        })
        throw new Error('unreachable')
      },
    } as unknown as VlmCritiqueService

    let gateAllowed = false
    ;(h.workbench.runtime as unknown as { skillGate: Record<string, unknown> }).skillGate.check = () => (
      gateAllowed
        ? { allowed: true }
        : { allowed: false, code: 'workflow_skill_unread', message: '请先阅读 Skill' }
    )

    let activeRefineReq: PipelineAgentRefineRequest | null = null
    const svc = new PipelinesService(db, h.workbench, h.runSync, h.workflows, undefined, fakeVision, h.eventBus)
    svc.registerAgentBridge({
      isLocked: cid => turnLock.isLocked(cid),
      tryAcquire: (cid, turnId, abortController) => turnLock.tryAcquire(cid, { turnId, source: 'pipeline', abortController }),
      onLockRelease: listener => turnLock.onRelease(listener),
      runRefineTurn: req => { activeRefineReq = req },
    })
    svc.onModuleInit()

    // 1. Strict validation: non-string title, invalid pickMode, invalid refineMode, bare CWD file package.json
    await assert.rejects(
      () => svc.startPipeline({ conversationId: conv!.id, draftWorkflowId: 't2i_draft', title: 123 as unknown as string }),
      /字符串/,
    )
    await assert.rejects(
      () => svc.startPipeline({ conversationId: conv!.id, draftWorkflowId: 't2i_draft', pickMode: 'bogus' as 'manual' }),
      /挑图模式/,
    )
    await assert.rejects(
      () => svc.startPipeline({ conversationId: conv!.id, draftWorkflowId: 't2i_draft', refine: { mode: 'bogus' as 'agent' } }),
      /精修模式/,
    )
    await assert.rejects(
      () => svc.startPipeline({ conversationId: conv!.id, draftWorkflowId: 't2i_draft', draftVars: { ref_image: 'package.json' } }),
      /未授权/,
    )

    // 2. createPipelineTools: SkillReadGate blocks unread tool pipeline; get/cancel fail closed without sessionId
    const pTools = createPipelineTools(svc)
    const startTool = pTools.find(t => t.name === 'atelier_start_pipeline')!
    const getTool = pTools.find(t => t.name === 'atelier_get_pipeline')!
    const cancelTool = pTools.find(t => t.name === 'atelier_cancel_pipeline')!

    const blockedStart = (await startTool.execute(
      { draftWorkflowId: 't2i_draft', draftCount: 1 },
      { callId: 'c1', sessionId: conv!.id },
    )) as { ok: boolean; message?: string }
    assert.equal(blockedStart.ok, false)
    assert.match(blockedStart.message ?? '', /Skill/)

    const noSessGet = (await getTool.execute({ pipelineId: conv!.id }, { callId: 'c2' })) as { ok: boolean; code?: string }
    assert.equal(noSessGet.ok, false)
    assert.equal(noSessGet.code, 'missing_session')
    const noSessCancel = (await cancelTool.execute({ pipelineId: conv!.id }, { callId: 'c3' })) as { ok: boolean; code?: string }
    assert.equal(noSessCancel.ok, false)
    assert.equal(noSessCancel.code, 'missing_session')

    // 3. 'unknown' draft does NOT prematurely fail pipeline on restart; subsequent 'done' advances cleanly
    const unknownPipe = await svc.startPipeline({
      conversationId: conv!.id,
      draftWorkflowId: 't2i_draft',
      draftCount: 1,
      pickMode: 'manual',
      refine: { mode: 'agent' },
    })
    await h.settleRun(unknownPipe.draftPromptIds[0]!, 'unknown')
    assert.equal((await svc.getById(unknownPipe.id)).status, 'drafting')

    const img = path.join(tmpDir, 'u1.png')
    await makePng(img)
    await h.settleRun(unknownPipe.draftPromptIds[0]!, 'done', [{ path: img, width: 64, height: 64 }])
    assert.equal((await svc.getById(unknownPipe.id)).status, 'awaiting_pick')

    // Cross-conversation getTool denied
    const crossGet = (await getTool.execute({ pipelineId: unknownPipe.id }, { callId: 'c4', sessionId: otherConv!.id })) as { ok: boolean; code?: string }
    assert.equal(crossGet.ok, false)
    assert.equal(crossGet.code, 'forbidden')

    // 4. Unified turnId + AbortController: turnLock.abort(convId) aborts active agent refine signal, and late attachRefineRun on cancelled pipeline cancels the late run
    await svc.advancePipeline(unknownPipe.id, { promptId: unknownPipe.draftPromptIds[0]!, refineMode: 'agent' })
    assert.ok(activeRefineReq !== null)
    const activeTurn = turnLock.getActiveTurn(conv!.id)
    assert.equal(activeTurn?.turnId, (activeRefineReq as PipelineAgentRefineRequest).turnId)
    assert.equal(turnLock.abort(conv!.id), true)
    assert.equal((activeRefineReq as PipelineAgentRefineRequest).signal.aborted, true)
    await svc.cancelPipeline(unknownPipe.id)
    await svc.attachRefineRun(unknownPipe.id, 'late-orphan-run')
    assert.ok(h.cancelledRuns.includes('late-orphan-run'))
    ;(activeRefineReq as PipelineAgentRefineRequest).releaseLock()

    // 5. discardConversation aborts in-flight VLM scoring
    const scorePipe = await svc.startPipeline({
      conversationId: conv!.id,
      draftWorkflowId: 't2i_draft',
      draftCount: 1,
      pickMode: 'auto_vlm',
      refine: { mode: 'agent' },
    })
    await h.settleRun(scorePipe.draftPromptIds[0]!, 'done', [{ path: img, width: 64, height: 64 }])
    await new Promise(r => setTimeout(r, 20))
    svc.discardConversation(conv!.id)
    await new Promise(r => setTimeout(r, 20))
    assert.equal(scoringAborted, true)

    svc.onModuleDestroy()
  } finally {
    await client.close()
    fs.rmSync(tmpDir, { recursive: true, force: true })
  }
})
