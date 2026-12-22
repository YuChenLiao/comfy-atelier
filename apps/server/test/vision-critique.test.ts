import assert from 'node:assert/strict'
import fs from 'node:fs'
import http from 'node:http'
import os from 'node:os'
import path from 'node:path'
import { test } from 'node:test'
import { PGlite } from '@electric-sql/pglite'
import { drizzle } from 'drizzle-orm/pglite'
import { eq } from 'drizzle-orm'
import sharp from 'sharp'
import type { ToolSpec } from 'agent-comfyui-workbench-core'
import type { AtelierSseEvent, LlmProviderId } from '@atelier/shared'
import * as schema from '../src/database/schema.js'
import type { AtelierDb } from '../src/database/database.module.js'
import { AgentLoopService } from '../src/agent/agent-loop.service.js'
import { ConversationTurnLock } from '../src/agent/conversation-turn-lock.service.js'
import { buildReactiveToolResolver } from '../src/agent/reactive-retry.js'
import { createSessionToolLoader } from '../src/agent/tool-loader.js'
import type { AssetsService } from '../src/assets/assets.service.js'
import { DeepSeekAdapter } from '../src/llm/deepseek.adapter.js'
import { buildGeminiContents } from '../src/llm/gemini.adapter.js'
import type { LlmRouterService } from '../src/llm/llm-router.service.js'
import { formatNoticeText } from '../src/llm/llm.types.js'
import type { LlmStreamChunk } from '../src/llm/llm.types.js'
import type { SettingsService } from '../src/settings/settings.service.js'
import { analyzeImageProgrammatically } from '../src/vision/programmatic-analyzer.js'
import { parseVlmJson } from '../src/vision/vlm-critique-helpers.js'
import { VlmCritiqueService } from '../src/vision/vlm-critique.service.js'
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
`

async function makeSolidPng(filePath: string, r: number, g: number, b: number, size = 512): Promise<void> {
  await sharp({
    create: { width: size, height: size, channels: 3, background: { r, g, b } },
  }).png().toFile(filePath)
}

async function makeTexturedPng(filePath: string, width = 512, height = 512): Promise<void> {
  const buf = Buffer.alloc(width * height * 3)
  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      const idx = (y * width + x) * 3
      const fine = ((x >> 1) ^ (y >> 1)) & 1
      const base = fine ? 175 : 75
      const mod = Math.round(35 * Math.sin(x * 0.09 + y * 0.04) * Math.cos(y * 0.07))
      const luma = Math.max(35, Math.min(220, base + mod))
      buf[idx] = Math.min(225, luma + 8)
      buf[idx + 1] = luma
      buf[idx + 2] = Math.max(30, luma - 8)
    }
  }
  await sharp(buf, { raw: { width, height, channels: 3 } }).png().toFile(filePath)
}

function makeFakeSettings(overrides?: Partial<{
  deepseekApiKey: string
  deepseekBaseUrl: string
  geminiApiKey: string
  geminiBaseUrl: string
  autoCritiqueRetry: boolean
}>): SettingsService {
  return {
    resolve: async () => ({
      defaultProvider: 'deepseek' as LlmProviderId,
      defaultModel: 'deepseek-chat',
      defaultToolset: 'lite',
      reactiveFollowup: 'done-only',
      autoCritiqueRetry: overrides?.autoCritiqueRetry ?? false,
      deepseekApiKey: overrides?.deepseekApiKey ?? 'sk-test',
      deepseekBaseUrl: overrides?.deepseekBaseUrl ?? 'https://api.deepseek.com',
      geminiApiKey: overrides?.geminiApiKey ?? '',
      geminiBaseUrl: overrides?.geminiBaseUrl ?? 'https://generativelanguage.googleapis.com',
    }),
  } as unknown as SettingsService
}

test('Stage 1 programmatic analyzer short-circuits pure-black and pure-white images with 0 VLM calls', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'atelier-vision-'))
  try {
    const blackPath = path.join(tmpDir, 'black.png')
    const whitePath = path.join(tmpDir, 'white.png')
    await makeSolidPng(blackPath, 0, 0, 0)
    await makeSolidPng(whitePath, 255, 255, 255)

    let vlmCalls = 0
    const fakeAssets = {
      getById: async (id: string) => ({
        id,
        filePath: id === 'a-black' ? blackPath : whitePath,
        kind: 'image',
        trashedAt: null,
        filename: id === 'a-black' ? 'black.png' : 'white.png',
        workflowId: 't2i',
        positivePrompt: '1girl',
        negativePrompt: 'bad quality',
        vars: {},
      }),
    } as unknown as AssetsService
    const fakeWb = {
      isAuthorizedPath: (p: string) => p.startsWith(tmpDir),
    } as unknown as WorkbenchService

    const svc = new VlmCritiqueService(makeFakeSettings(), fakeWb, fakeAssets)
    svc.setOverrideVlmCaller(async () => {
      vlmCalls += 1
      return {
        report: { overallScore: 5, matchesPrompt: false, summary: 'should not run', defects: [], suggestedTweaks: [] },
        provider: 'deepseek',
        model: 'deepseek-chat',
      }
    })

    const blackRes = await svc.critiqueImage({ assetId: 'a-black' })
    assert.equal(blackRes.ok, true)
    assert.equal(blackRes.programmatic.verdict, 'fail')
    assert.equal(blackRes.shortCircuited, true)
    assert.ok(blackRes.programmatic.flags.some(f => f.code === 'pure_black'))
    assert.equal(vlmCalls, 0)

    const whiteRes = await svc.critiqueImage({ assetId: 'a-white' })
    assert.equal(whiteRes.ok, true)
    assert.equal(whiteRes.programmatic.verdict, 'fail')
    assert.equal(whiteRes.shortCircuited, true)
    assert.ok(whiteRes.programmatic.flags.some(f => f.code === 'pure_white'))
    assert.equal(vlmCalls, 0)
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true })
  }
})

test('Stage 1 passes high-texture image and Stage 2 VLM receives <=1024px WebP and returns structured critique', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'atelier-vision-tex-'))
  try {
    const texPath = path.join(tmpDir, 'textured.png')
    await makeTexturedPng(texPath, 1400, 1400)

    const mismatchReport = await analyzeImageProgrammatically({ filePath: texPath, expectedWidth: 1024, expectedHeight: 512 })
    assert.ok(mismatchReport.flags.some(f => f.code === 'aspect_mismatch'))

    let capturedMime = ''
    let capturedMaxDim = 0
    const fakeAssets = {
      getById: async () => ({
        id: 'a-tex',
        filePath: texPath,
        kind: 'image',
        trashedAt: null,
        filename: 'textured.png',
        workflowId: 't2i_anime',
        positivePrompt: '1girl, sakura',
        negativePrompt: 'lowres',
        vars: { cfg: 6.5 },
      }),
    } as unknown as AssetsService
    const fakeWb = {
      isAuthorizedPath: (p: string) => p.startsWith(tmpDir),
    } as unknown as WorkbenchService

    const svc = new VlmCritiqueService(makeFakeSettings(), fakeWb, fakeAssets)
    svc.setOverrideVlmCaller(async ({ image }) => {
      capturedMime = image.mimeType
      capturedMaxDim = Math.max(image.width, image.height)
      return {
        report: {
          overallScore: 8,
          matchesPrompt: true,
          summary: '整体构图清晰，细节完整',
          defects: [{ area: 'hands', severity: 'minor', description: '左手指节略显僵硬' }],
          suggestedTweaks: [{ param: 'cfg', suggestion: '从 6.5 降至 5.5，减少局部过锐伪影' }],
        },
        provider: 'deepseek',
        model: 'deepseek-chat',
      }
    })

    const res = await svc.critiqueImage({ assetId: 'a-tex' })
    assert.equal(res.ok, true)
    assert.equal(res.shortCircuited, false)
    assert.equal(res.programmatic.verdict, 'pass')
    assert.ok((res.programmatic.metrics?.sharpness ?? 0) > 0)
    assert.ok((res.programmatic.metrics?.entropy ?? 0) > 1)
    assert.equal(capturedMime, 'image/webp')
    assert.ok(capturedMaxDim <= 1024)
    assert.equal(res.vlm?.overallScore, 8)
    assert.equal(res.vlm?.defects.length, 1)
    assert.equal(res.vlm?.suggestedTweaks[0]?.param, 'cfg')
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true })
  }
})

test('VlmCritiqueService degrades gracefully to Stage 1 when OpenAI returns HTTP 400 and no Gemini key is configured', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'atelier-vision-fb-'))
  const server = http.createServer((_req, res) => {
    res.writeHead(400, { 'content-type': 'application/json' })
    res.end(JSON.stringify({ error: { message: 'unknown variant `image_url`' } }))
  })
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve))
  const port = (server.address() as { port: number }).port
  const baseUrl = `http://127.0.0.1:${port}`

  try {
    const texPath = path.join(tmpDir, 'tex.png')
    await makeTexturedPng(texPath, 512, 512)
    const fakeAssets = {
      getById: async () => ({
        id: 'a-1',
        filePath: texPath,
        kind: 'image',
        trashedAt: null,
        filename: 'tex.png',
        workflowId: 't2i',
        vars: {},
      }),
    } as unknown as AssetsService
    const fakeWb = { isAuthorizedPath: (p: string) => p.startsWith(tmpDir) } as unknown as WorkbenchService

    const svcNoGemini = new VlmCritiqueService(
      makeFakeSettings({ deepseekBaseUrl: baseUrl, geminiApiKey: '' }),
      fakeWb,
      fakeAssets,
    )
    const degRes = await svcNoGemini.critiqueImage({ assetId: 'a-1' })
    assert.equal(degRes.ok, true)
    assert.equal(degRes.vlm, undefined)
    assert.match(degRes.degradedReason ?? '', /400|image_url/i)
  } finally {
    server.close()
    fs.rmSync(tmpDir, { recursive: true, force: true })
  }
})

test('VlmCritiqueService rejects trashed or unauthorized asset paths', async () => {
  const fakeAssets = {
    getById: async (id: string) => {
      if (id === 'trashed') {
        return { id, filePath: '/tmp/a.png', kind: 'image', trashedAt: '2026-01-01T00:00:00Z', filename: 'a.png', vars: {} }
      }
      return { id, filePath: '/etc/passwd', kind: 'image', trashedAt: null, filename: 'passwd', vars: {} }
    },
  } as unknown as AssetsService
  const fakeWb = { isAuthorizedPath: () => false } as unknown as WorkbenchService
  const svc = new VlmCritiqueService(makeFakeSettings(), fakeWb, fakeAssets)

  await assert.rejects(() => svc.critiqueImage({ assetId: 'trashed' }), /回收站/)
  await assert.rejects(() => svc.critiqueImage({ assetId: 'unauth' }), /未授权/)
})

test('DeepSeekAdapter auto-retries as text-only and caches unsupported vision model on HTTP 400', async () => {
  const seenRequests: Array<{ hasImageUrl: boolean }> = []
  const server = http.createServer((req, res) => {
    const chunks: Buffer[] = []
    req.on('data', c => chunks.push(c as Buffer))
    req.on('end', () => {
      const body = JSON.parse(Buffer.concat(chunks).toString('utf8')) as {
        messages: Array<{ content: unknown }>
      }
      const hasImageUrl = body.messages.some(
        m => Array.isArray(m.content) && m.content.some((p: { type?: string }) => p.type === 'image_url'),
      )
      seenRequests.push({ hasImageUrl })
      if (hasImageUrl) {
        res.writeHead(400, { 'content-type': 'application/json' })
        res.end(JSON.stringify({ error: { message: 'unknown variant `image_url`' } }))
        return
      }
      res.writeHead(200, { 'content-type': 'text/event-stream' })
      res.write('data: {"choices":[{"delta":{"content":"纯文本降级成功"}}]}\n\n')
      res.write('data: [DONE]\n\n')
      res.end()
    })
  })

  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve))
  const port = (server.address() as { port: number }).port
  const baseUrl = `http://127.0.0.1:${port}`

  try {
    const adapter = new DeepSeekAdapter()
    const history = [
      {
        id: 'u1',
        conversationId: 'c1',
        role: 'user' as const,
        createdAt: '2026-01-01T00:00:00.000Z',
        parts: [
          { type: 'image' as const, path: '/tmp/ref.png', mime: 'image/png', name: 'ref.png' },
          { type: 'text' as const, text: '看看这张图' },
        ],
      },
    ]
    const inlineImageMap = new Map([['/tmp/ref.png', { mimeType: 'image/webp', data: 'QUJD' }]])

    let out1 = ''
    for await (const chunk of adapter.streamTurn({
      model: 'text-only-model',
      apiKey: 'sk-test',
      baseUrl,
      systemPrompt: 'sys',
      history,
      tools: [],
      inlineImageMap,
      signal: new AbortController().signal,
    })) {
      if (chunk.type === 'text_delta') out1 += chunk.delta
    }
    assert.equal(out1, '纯文本降级成功')
    assert.deepEqual(seenRequests, [{ hasImageUrl: true }, { hasImageUrl: false }])

    // Second call uses cached text-only capability directly (only 1 request, no image_url)
    let out2 = ''
    for await (const chunk of adapter.streamTurn({
      model: 'text-only-model',
      apiKey: 'sk-test',
      baseUrl,
      systemPrompt: 'sys',
      history,
      tools: [],
      inlineImageMap,
      signal: new AbortController().signal,
    })) {
      if (chunk.type === 'text_delta') out2 += chunk.delta
    }
    assert.equal(out2, '纯文本降级成功')
    assert.equal(seenRequests.length, 3)
    assert.equal(seenRequests[2]?.hasImageUrl, false)
  } finally {
    server.close()
  }
})

test('AgentLoopService enforces autoCritiqueRetry gate, max 2 retries, blocks batch, resets on user turn, and bumps context_epoch', async () => {
  const client = new PGlite()
  await client.exec(DDL)
  const db = drizzle(client, { schema }) as unknown as AtelierDb

  try {
    const [conv] = await db.insert(schema.conversations).values({ title: 'auto-retry' }).returning()

    let runCallCount = 0
    const fakeTools: ToolSpec[] = [
      {
        name: 'comfyui_run',
        description: 'run',
        parameters: { type: 'object', properties: {} },
        execute: async () => {
          runCallCount += 1
          return { ok: true, promptId: `retry-p-${runCallCount}` }
        },
      },
      {
        name: 'comfyui_run_batch',
        description: 'batch',
        parameters: { type: 'object', properties: {} },
        execute: async () => ({ ok: true, promptIds: ['b1', 'b2'] }),
      },
      {
        name: 'comfyui_runs',
        description: 'runs',
        parameters: { type: 'object', properties: {} },
        execute: async () => ({ ok: true, runs: [] }),
      },
    ]
    const fakeWb = {
      getTools: () => fakeTools,
      isAuthorizedPath: () => true,
    } as unknown as WorkbenchService

    const fakeVision = {
      critiqueImage: async () => ({
        ok: true,
        programmatic: {
          verdict: 'fail',
          metrics: { width: 512, height: 512, format: 'png', bytes: 100, entropy: 0, sharpness: 0, meanLuma: 0, contrastStdev: 0, highlightClipRatio: 0, shadowClipRatio: 1, oversaturatedRatio: 0, isOpaque: true, actualAspect: 1 },
          flags: [{ code: 'pure_black', severity: 'fail', message: '全黑废图' }],
        },
        shortCircuited: true,
        tookMs: 5,
      }),
    } as unknown as VlmCritiqueService

    let scenario = 'skip-critique'
    let stepInTurn = 0
    const fakeLlm = {
      async *streamTurn(): AsyncIterable<LlmStreamChunk> {
        stepInTurn += 1
        if (scenario === 'skip-critique') {
          if (stepInTurn === 1) {
            yield { type: 'tool_call', callId: 'c-run-early', name: 'comfyui_run', args: {} }
            yield { type: 'tool_call', callId: 'c-batch', name: 'comfyui_run_batch', args: {} }
            return
          }
          if (stepInTurn === 2) {
            yield { type: 'tool_call', callId: 'c-crit', name: 'atelier_critique_image', args: { assetId: 'a1' } }
            return
          }
          if (stepInTurn === 3) {
            yield { type: 'tool_call', callId: 'c-run-ok', name: 'comfyui_run', args: {} }
            yield { type: 'tool_call', callId: 'c-run-2nd', name: 'comfyui_run', args: {} }
            return
          }
          yield { type: 'text_delta', delta: '已自动重试第 1 次' }
          return
        }
        if (scenario === 'retry-2') {
          if (stepInTurn === 1) {
            yield { type: 'tool_call', callId: 'c-crit-2', name: 'atelier_critique_image', args: { assetId: 'a2' } }
            return
          }
          if (stepInTurn === 2) {
            yield { type: 'tool_call', callId: 'c-run-ok-2', name: 'comfyui_run', args: {} }
            return
          }
          yield { type: 'text_delta', delta: '已自动重试第 2 次' }
          return
        }
        if (scenario === 'retry-3-exhausted') {
          if (stepInTurn === 1) {
            yield { type: 'tool_call', callId: 'c-run-3', name: 'comfyui_run', args: {} }
            return
          }
          yield { type: 'text_delta', delta: '已达重试上限' }
          return
        }
        yield { type: 'text_delta', delta: '用户新回合完成' }
      },
    } as unknown as LlmRouterService

    const loop = new AgentLoopService(
      db,
      fakeLlm,
      makeFakeSettings({ autoCritiqueRetry: true }),
      fakeWb,
      new ConversationTurnLock(),
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      fakeVision,
    )

    stepInTurn = 0
    await loop.runReactiveTurn(conv!.id, '任务 p1 完成')
    assert.equal(runCallCount, 1)

    scenario = 'retry-2'
    stepInTurn = 0
    await loop.runReactiveTurn(conv!.id, '任务 p2 完成')
    assert.equal(runCallCount, 2)

    scenario = 'retry-3-exhausted'
    stepInTurn = 0
    await loop.runReactiveTurn(conv!.id, '任务 p3 完成')
    assert.equal(runCallCount, 2)

    // Seed an old turn with a heavy tool_result (>12_000 chars) + 2 recent user/assistant pairs to trigger watermark advance
    await db.insert(schema.messages).values([
      { conversationId: conv!.id, role: 'user', parts: [{ type: 'text', text: '旧回合 1' }] },
      { conversationId: conv!.id, role: 'assistant', parts: [{ type: 'tool_call', callId: 'big-1', name: 'comfyui_runs', args: {} }] },
      { conversationId: conv!.id, role: 'tool', parts: [{ type: 'tool_result', callId: 'big-1', name: 'comfyui_runs', result: { ok: true, blob: 'x'.repeat(13_000) } }] },
      { conversationId: conv!.id, role: 'assistant', parts: [{ type: 'text', text: '旧回复 1' }] },
      { conversationId: conv!.id, role: 'user', parts: [{ type: 'text', text: '近期回合 1' }] },
      { conversationId: conv!.id, role: 'assistant', parts: [{ type: 'text', text: '近期回复 1' }] },
      { conversationId: conv!.id, role: 'user', parts: [{ type: 'text', text: '近期回合 2' }] },
      { conversationId: conv!.id, role: 'assistant', parts: [{ type: 'text', text: '近期回复 2' }] },
    ])

    scenario = 'user-turn'
    stepInTurn = 0
    const events: AtelierSseEvent[] = []
    await loop.runTurn(conv!.id, { text: '开始新的一轮创作' }, e => events.push(e), new AbortController().signal)

    const [afterConv] = await db.select().from(schema.conversations).where(eq(schema.conversations.id, conv!.id))
    assert.ok((afterConv?.compactBeforeSeq ?? 0) > 0)
    assert.equal(afterConv?.contextEpoch, 1)

    scenario = 'retry-2'
    stepInTurn = 0
    await loop.runReactiveTurn(conv!.id, '任务 p4 完成')
    assert.equal(runCallCount, 3)
  } finally {
    await client.close()
  }
})

test('M4-A review regressions: formatNoticeText, DeepSeek 400 non-poisoning, Gemini empty map, gray+alpha/RGBA, parseVlmJson, trashed promptId, failed critique/run gate', async () => {
  // 1. formatNoticeText omits contradictory "严禁自行提交新任务" when auto-retry tag is present
  const noticeWithRetry = formatNoticeText('出图完成\n[自动审图微调已启用 · 剩余重试次数：2]')
  assert.doesNotMatch(noticeWithRetry, /严禁自行提交新任务/)

  // 2. parseVlmJson strips <think> block and parses string numeric score
  const vlmReport = parseVlmJson('<think>some {braces} here</think>\n{"overallScore":"8.5","matchesPrompt":true,"summary":"清晰"}')
  assert.equal(vlmReport.overallScore, 8.5)
  assert.equal(vlmReport.summary, '清晰')

  // 3. GeminiAdapter with empty inlineImageMap does NOT fall back to fs.readFileSync (e.g. video or >8 images)
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'atelier-reg-'))
  try {
    const fakeImg = path.join(tmpDir, 'clip.mp4')
    fs.writeFileSync(fakeImg, Buffer.from('not-an-image'))
    const gm = buildGeminiContents(
      [
        {
          id: 'u1',
          conversationId: 'c1',
          role: 'user',
          createdAt: '2026-01-01T00:00:00Z',
          parts: [{ type: 'image', path: fakeImg, mime: 'video/mp4', name: 'clip.mp4' }],
        },
      ],
      undefined,
      undefined,
      new Map(),
    )
    assert.equal(gm[0]?.parts?.some(p => 'inlineData' in p), false)

    // 4. programmatic-analyzer handles 2-channel grayscale+alpha & transparent RGBA cutout without distortion
    const grayAlphaBuf = await sharp({
      create: { width: 256, height: 256, channels: 4, background: { r: 40, g: 40, b: 40, alpha: 1 } },
    })
      .toColorspace('b-w')
      .png()
      .toBuffer()
    const grayReport = await analyzeImageProgrammatically({ buffer: grayAlphaBuf })
    assert.ok((grayReport.metrics?.meanLuma ?? 999) < 60, `expected gray meanLuma ~40, got ${grayReport.metrics?.meanLuma}`)

    const cutoutRaw = Buffer.alloc(256 * 256 * 4, 0) // 75% transparent (0,0,0,0)
    for (let y = 0; y < 128; y += 1) {
      for (let x = 0; x < 128; x += 1) {
        const idx = (y * 256 + x) * 4
        cutoutRaw[idx] = 160
        cutoutRaw[idx + 1] = 140
        cutoutRaw[idx + 2] = 120
        cutoutRaw[idx + 3] = 255
      }
    }
    const cutoutPng = await sharp(cutoutRaw, { raw: { width: 256, height: 256, channels: 4 } }).png().toBuffer()
    const cutoutReport = await analyzeImageProgrammatically({ buffer: cutoutPng })
    assert.equal(cutoutReport.flags.some(f => f.code === 'pure_black' || f.code === 'underexposed'), false)

    // 5. VlmCritiqueService.critiqueImage({ promptId }) rejects trashed assets
    const trashedAssets = {
      listAllByPromptId: async () => [{ id: 'a-t', filePath: fakeImg, kind: 'image', trashedAt: '2026-01-01T00:00:00Z', vars: {} }],
      listByPromptId: async () => [],
    } as unknown as AssetsService
    const wbStub = { isAuthorizedPath: () => true, getRunStatus: async () => ({ promptId: 'p-t', state: 'done', artifacts: [{ path: fakeImg }] }) } as unknown as WorkbenchService
    const vlmSvc = new VlmCritiqueService(makeFakeSettings(), wbStub, trashedAssets)
    await assert.rejects(() => vlmSvc.critiqueImage({ promptId: 'p-t' }), /回收站/)
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true })
  }

  // 6. DeepSeekAdapter does NOT poison visionUnsupportedCache when text-only fallback also fails with 400
  let reqCount = 0
  let sawImageOnSecondCall = false
  const server = http.createServer((req, res) => {
    const chunks: Buffer[] = []
    req.on('data', c => chunks.push(c as Buffer))
    req.on('end', () => {
      reqCount += 1
      const body = JSON.parse(Buffer.concat(chunks).toString('utf8')) as { messages: Array<{ content: unknown }> }
      const hasImg = body.messages.some(m => Array.isArray(m.content) && m.content.some((p: { type?: string }) => p.type === 'image_url'))
      if (reqCount === 3) sawImageOnSecondCall = hasImg
      res.writeHead(400, { 'content-type': 'application/json' })
      res.end(JSON.stringify({ error: { message: 'context_length_exceeded' } }))
    })
  })
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve))
  const port = (server.address() as { port: number }).port
  try {
    const adapter = new DeepSeekAdapter()
    const input = {
      model: 'multimodal-model',
      apiKey: 'sk-test',
      baseUrl: `http://127.0.0.1:${port}`,
      systemPrompt: 'sys',
      history: [{ id: 'u1', conversationId: 'c1', role: 'user' as const, createdAt: '2026-01-01T00:00:00Z', parts: [{ type: 'image' as const, path: '/tmp/x.png', mime: 'image/png', name: 'x.png' }] }],
      tools: [],
      inlineImageMap: new Map([['/tmp/x.png', { mimeType: 'image/webp', data: 'QUJD' }]]),
      signal: new AbortController().signal,
    }
    await assert.rejects(async () => { for await (const _ of adapter.streamTurn(input)) { /* drain */ } })
    await assert.rejects(async () => { for await (const _ of adapter.streamTurn(input)) { /* drain */ } })
    assert.equal(sawImageOnSecondCall, true)
  } finally {
    server.close()
  }

  // 7. buildReactiveToolResolver does not unlock on failed critique or burn budget on failed run
  let committed = 0
  let failRunOnce = true
  const tools: ToolSpec[] = [
    { name: 'atelier_critique_image', description: 'c', parameters: { type: 'object', properties: {} }, execute: async (a) => (a.ok ? { ok: true } : { ok: false }) },
    { name: 'comfyui_run', description: 'r', parameters: { type: 'object', properties: {} }, execute: async () => (failRunOnce ? ((failRunOnce = false), { ok: false }) : { ok: true, promptId: 'p-ok' }) },
  ]
  const resolver = buildReactiveToolResolver({
    reactiveAllTools: tools,
    reactiveToolSession: createSessionToolLoader(tools),
    allowAutoRetry: true,
    onGenerationCommitted: () => { committed += 1 },
  })
  await resolver.resolveTool('atelier_critique_image')!.execute({ ok: false }, { callId: 'c1' })
  const blockedRun = (await resolver.resolveTool('comfyui_run')!.execute({}, { callId: 'c2' })) as { code?: string }
  assert.equal(blockedRun.code, 'reactive_retry_gate')

  await resolver.resolveTool('atelier_critique_image')!.execute({ ok: true }, { callId: 'c3' })
  const failedRun = (await resolver.resolveTool('comfyui_run')!.execute({}, { callId: 'c4' })) as { ok?: boolean }
  assert.equal(failedRun.ok, false)
  assert.equal(committed, 0)

  const okRun = (await resolver.resolveTool('comfyui_run')!.execute({}, { callId: 'c5' })) as { ok?: boolean }
  assert.equal(okRun.ok, true)
  assert.equal(committed, 1)
})

test('VlmCritiqueService omits max_tokens, streams SSE thinking+JSON, parses array JSON content, and diagnoses empty length-truncated reasoning', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'atelier-vision-sse-'))
  let mode: 'sse-thinking' | 'json-array' | 'empty-length' = 'sse-thinking'
  const seenBodies: Array<Record<string, unknown>> = []

  const server = http.createServer((req, res) => {
    const chunks: Buffer[] = []
    req.on('data', c => chunks.push(c as Buffer))
    req.on('end', () => {
      seenBodies.push(JSON.parse(Buffer.concat(chunks).toString('utf8')) as Record<string, unknown>)
      if (mode === 'sse-thinking') {
        res.writeHead(200, { 'content-type': 'text/event-stream; charset=utf-8' })
        res.write('data: {"choices":[{"delta":{"reasoning_content":"先检查构图与光影..."}}]}\n\n')
        res.write('data: {"choices":[{"delta":{"content":"{\\"overallScore\\":8.5,\\"matchesPrompt\\":true,"}}]}\n\n')
        res.write('data: {"choices":[{"delta":{"content":"\\"summary\\":\\"画面清晰自然\\",\\"defects\\":[],\\"suggestedTweaks\\":[]}"},"finish_reason":"stop"}]}\n\n')
        res.write('data: [DONE]\n\n')
        res.end()
        return
      }
      if (mode === 'json-array') {
        res.writeHead(200, { 'content-type': 'application/json' })
        res.end(JSON.stringify({
          choices: [{
            finish_reason: 'stop',
            message: {
              content: [
                { type: 'text', text: '{"overallScore":7,"matchesPrompt":true,"summary":"数组格式解析成功","defects":[],"suggestedTweaks":[]}' },
              ],
            },
          }],
        }))
        return
      }
      res.writeHead(200, { 'content-type': 'text/event-stream' })
      res.write('data: {"choices":[{"delta":{"reasoning_content":"一直在思考..."},"finish_reason":"length"}]}\n\n')
      res.write('data: [DONE]\n\n')
      res.end()
    })
  })
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve))
  const port = (server.address() as { port: number }).port
  const baseUrl = `http://127.0.0.1:${port}`

  try {
    const texPath = path.join(tmpDir, 'tex.png')
    await makeTexturedPng(texPath, 512, 512)
    const fakeAssets = {
      getById: async () => ({
        id: 'a-sse',
        filePath: texPath,
        kind: 'image',
        trashedAt: null,
        filename: 'tex.png',
        workflowId: 't2i',
        vars: {},
      }),
    } as unknown as AssetsService
    const fakeWb = { isAuthorizedPath: (p: string) => p.startsWith(tmpDir) } as unknown as WorkbenchService
    const svc = new VlmCritiqueService(
      makeFakeSettings({ deepseekBaseUrl: baseUrl, geminiApiKey: '' }),
      fakeWb,
      fakeAssets,
    )

    // 1. SSE with reasoning_content + JSON content; verifies no max_tokens and stream: true
    mode = 'sse-thinking'
    const sseRes = await svc.critiqueImage({ assetId: 'a-sse', preferredModel: 'deepseek-flash' })
    assert.equal(sseRes.ok, true)
    assert.equal(sseRes.degradedReason, undefined)
    assert.equal(sseRes.vlm?.overallScore, 8.5)
    assert.equal(sseRes.vlm?.summary, '画面清晰自然')
    assert.equal(seenBodies[0]?.stream, true)
    assert.equal('max_tokens' in (seenBodies[0] ?? {}), false)

    // 2. Non-streaming JSON response with array-typed message.content
    mode = 'json-array'
    const arrRes = await svc.critiqueImage({ assetId: 'a-sse', preferredModel: 'deepseek-flash' })
    assert.equal(arrRes.ok, true)
    assert.equal(arrRes.degradedReason, undefined)
    assert.equal(arrRes.vlm?.overallScore, 7)
    assert.equal(arrRes.vlm?.summary, '数组格式解析成功')

    // 3. Empty content with reasoning_content + finish_reason: length surfaces clear diagnostic
    mode = 'empty-length'
    const emptyRes = await svc.critiqueImage({ assetId: 'a-sse', preferredModel: 'deepseek-flash' })
    assert.equal(emptyRes.ok, true)
    assert.equal(emptyRes.vlm, undefined)
    assert.match(emptyRes.degradedReason ?? '', /finish_reason=length/)
  } finally {
    server.close()
    fs.rmSync(tmpDir, { recursive: true, force: true })
  }
})
