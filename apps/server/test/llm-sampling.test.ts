import assert from 'node:assert/strict'
import { test } from 'node:test'
import type { MessageDto } from '@atelier/shared'
import { DeepSeekAdapter } from '../src/llm/deepseek.adapter.js'
import {
  classifySamplingStage,
  isReasoningOnlySamplingModel,
  resolveSamplingForStep,
} from '../src/llm/llm-sampling.js'

function msg(role: MessageDto['role'], parts: MessageDto['parts']): MessageDto {
  return {
    id: `m-${Math.random()}`,
    conversationId: 'c1',
    role,
    parts,
    tokenUsage: null,
    createdAt: '2026-12-22T00:00:00.000Z',
  }
}

test('isReasoningOnlySamplingModel omits OpenAI/DeepSeek reasoning models without false positives on demo1/pro1', () => {
  assert.equal(isReasoningOnlySamplingModel('deepseek', 'deepseek-reasoner'), true)
  assert.equal(isReasoningOnlySamplingModel('deepseek', 'o1'), true)
  assert.equal(isReasoningOnlySamplingModel('deepseek', 'o3-mini'), true)
  assert.equal(isReasoningOnlySamplingModel('deepseek', 'deepseek/deepseek-r1'), true)
  assert.equal(isReasoningOnlySamplingModel('deepseek', 'deepseek-chat'), false)
  assert.equal(isReasoningOnlySamplingModel('deepseek', 'demo1-chat'), false)
  assert.equal(isReasoningOnlySamplingModel('deepseek', 'pro1'), false)
  assert.equal(isReasoningOnlySamplingModel('gemini', 'gemini-2.5-pro'), false)
})

test('classifySamplingStage & resolveSamplingForStep apply multi-tool priority and presets', () => {
  // Step 0 creative request -> prompt_craft
  const s0 = resolveSamplingForStep({
    preset: 'auto',
    provider: 'deepseek',
    model: 'deepseek-chat',
    turnKind: 'user',
    step: 0,
    history: [msg('user', [{ type: 'text', text: '画一个雨夜霓虹少女' }])],
  })
  assert.equal(s0.stage, 'prompt_craft')
  assert.equal(s0.params?.temperature, 0.9)

  // Step 0 with region_edit -> orchestrate (precise)
  const sReg = resolveSamplingForStep({
    preset: 'auto',
    provider: 'deepseek',
    model: 'deepseek-chat',
    turnKind: 'user',
    step: 0,
    history: [
      msg('user', [
        {
          type: 'region_edit',
          mode: 'inpaint',
          basePath: '/tmp/a.png',
          annotatedPath: '/tmp/ann.png',
          width: 512,
          height: 512,
          maskCoverage: 0.2,
          bboxes: [],
        },
      ]),
    ],
  })
  assert.equal(sReg.stage, 'orchestrate')
  assert.equal(sReg.params?.temperature, 0.25)

  // Multi-tool batch priority: isError > summarize > prompt_craft
  assert.equal(
    classifySamplingStage({
      turnKind: 'user',
      step: 1,
      history: [
        msg('tool', [
          { type: 'tool_result', callId: 'c1', name: 'comfyui_run', result: {}, isError: false },
          { type: 'tool_result', callId: 'c2', name: 'comfyui_workflow', result: {}, isError: true },
        ]),
      ],
    }),
    'orchestrate',
  )
  assert.equal(
    classifySamplingStage({
      turnKind: 'user',
      step: 1,
      history: [
        msg('tool', [
          { type: 'tool_result', callId: 'c1', name: 'comfyui_workflow', result: {}, isError: false },
          { type: 'tool_result', callId: 'c2', name: 'comfyui_run', result: {}, isError: false },
        ]),
      ],
    }),
    'summarize',
  )
  assert.equal(
    classifySamplingStage({
      turnKind: 'user',
      step: 1,
      history: [
        msg('tool', [
          { type: 'tool_result', callId: 'c1', name: 'atelier_knowledge_search', result: {}, isError: false },
        ]),
      ],
    }),
    'prompt_craft',
  )

  // Reasoning model omits params even under auto/creative
  const rModel = resolveSamplingForStep({
    preset: 'auto',
    provider: 'deepseek',
    model: 'deepseek-reasoner',
    turnKind: 'user',
    step: 0,
    history: [msg('user', [{ type: 'text', text: 'hi' }])],
  })
  assert.equal(rModel.params, undefined)

  // provider_default omits params
  const pDef = resolveSamplingForStep({
    preset: 'provider_default',
    provider: 'gemini',
    model: 'gemini-2.5-flash',
    turnKind: 'user',
    step: 0,
    history: [msg('user', [{ type: 'text', text: 'hi' }])],
  })
  assert.equal(pDef.params, undefined)

  // Gemini precise uses >=0.35 temperature
  const gPrecise = resolveSamplingForStep({
    preset: 'precise',
    provider: 'gemini',
    model: 'gemini-2.5-flash',
    turnKind: 'refine',
    step: 0,
    history: [msg('user', [{ type: 'text', text: '精修' }])],
  })
  assert.equal(gPrecise.params?.temperature, 0.35)
})

test('DeepSeekAdapter falls back on HTTP 400 sampling rejection, caches unsupported model, and does not misclassify vision 400', async () => {
  const adapter = new DeepSeekAdapter()
  const bodies: Array<Record<string, unknown>> = []
  const origFetch = globalThis.fetch

  try {
    let callCount = 0
    globalThis.fetch = (async (_url: unknown, init?: RequestInit) => {
      callCount += 1
      bodies.push(JSON.parse(String(init?.body ?? '{}')) as Record<string, unknown>)
      if (callCount === 1) {
        return new Response(JSON.stringify({ error: { message: 'temperature is not supported for this model' } }), {
          status: 400,
          headers: { 'Content-Type': 'application/json' },
        })
      }
      const sse = 'data: {"choices":[{"delta":{"content":"ok"}}]}\n\ndata: [DONE]\n\n'
      return new Response(sse, { status: 200, headers: { 'Content-Type': 'text/event-stream' } })
    }) as typeof fetch

    const chunks1: string[] = []
    for await (const c of adapter.streamTurn({
      apiKey: 'sk-test',
      baseUrl: 'https://relay.example.com',
      model: 'custom-strict-model',
      systemPrompt: 'sys',
      history: [msg('user', [{ type: 'text', text: 'hello' }])],
      tools: [],
      signal: new AbortController().signal,
      sampling: { temperature: 0.9, topP: 0.95 },
    })) {
      if (c.type === 'text_delta') chunks1.push(c.delta)
    }

    assert.equal(chunks1.join(''), 'ok')
    assert.equal(callCount, 2)
    assert.equal(bodies[0]!.temperature, 0.9)
    assert.equal(bodies[0]!.top_p, 0.95)
    assert.equal('temperature' in bodies[1]!, false)
    assert.equal('top_p' in bodies[1]!, false)

    // Subsequent call hits samplingUnsupportedCache directly (only 1 fetch, no temperature sent)
    for await (const _ of adapter.streamTurn({
      apiKey: 'sk-test',
      baseUrl: 'https://relay.example.com',
      model: 'custom-strict-model',
      systemPrompt: 'sys',
      history: [msg('user', [{ type: 'text', text: 'second' }])],
      tools: [],
      signal: new AbortController().signal,
      sampling: { temperature: 0.9, topP: 0.95 },
    })) {
      // drain
    }
    assert.equal(callCount, 3)
    assert.equal('temperature' in bodies[2]!, false)
  } finally {
    globalThis.fetch = origFetch
  }
})

test('DeepSeekAdapter dual sampling+vision 400 caches both flags, and HTTP 500 retry reports fresh body', async () => {
  const adapter = new DeepSeekAdapter()
  const bodies: Array<Record<string, unknown>> = []
  const origFetch = globalThis.fetch

  try {
    let callCount = 0
    globalThis.fetch = (async (_url: unknown, init?: RequestInit) => {
      callCount += 1
      bodies.push(JSON.parse(String(init?.body ?? '{}')) as Record<string, unknown>)
      if (callCount === 1) {
        return new Response('temperature is unsupported', { status: 400 })
      }
      if (callCount === 2) {
        return new Response('image_url is not supported', { status: 400 })
      }
      if (callCount === 3 || callCount === 4) {
        return new Response('data: {"choices":[{"delta":{"content":"ok"}}]}\n\ndata: [DONE]\n\n', { status: 200 })
      }
      if (callCount === 5) {
        return new Response('temperature not allowed', { status: 400 })
      }
      return new Response('upstream internal server error', { status: 500 })
    }) as typeof fetch

    const imgMap = new Map([['/tmp/a.png', { mimeType: 'image/webp', data: 'AAAA' }]])
    for await (const _ of adapter.streamTurn({
      apiKey: 'sk-test',
      baseUrl: 'https://dual.example.com',
      model: 'dual-strict',
      systemPrompt: 'sys',
      history: [msg('user', [{ type: 'image', path: '/tmp/a.png', name: 'a.png' }])],
      tools: [],
      signal: new AbortController().signal,
      sampling: { temperature: 0.9, topP: 0.95 },
      inlineImageMap: imgMap,
    })) {
      // drain
    }
    assert.equal(callCount, 3)

    // Next turn should skip BOTH temperature and images in a single fetch
    for await (const _ of adapter.streamTurn({
      apiKey: 'sk-test',
      baseUrl: 'https://dual.example.com',
      model: 'dual-strict',
      systemPrompt: 'sys',
      history: [msg('user', [{ type: 'image', path: '/tmp/a.png', name: 'a.png' }])],
      tools: [],
      signal: new AbortController().signal,
      sampling: { temperature: 0.9, topP: 0.95 },
      inlineImageMap: imgMap,
    })) {
      // drain
    }
    assert.equal(callCount, 4)
    assert.equal('temperature' in bodies[3]!, false)
    assert.equal(Array.isArray((bodies[3]!.messages as Array<{ content: unknown }>)[1]!.content), false)

    // Retry failing with HTTP 500 must report HTTP 500 body, NOT stale 400 body
    await assert.rejects(async () => {
      for await (const _ of adapter.streamTurn({
        apiKey: 'sk-test',
        baseUrl: 'https://err500.example.com',
        model: 'm-500',
        systemPrompt: 'sys',
        history: [msg('user', [{ type: 'text', text: 'hi' }])],
        tools: [],
        signal: new AbortController().signal,
        sampling: { temperature: 0.9, topP: 0.95 },
      })) {
        // drain
      }
    }, /HTTP 500.*upstream internal server error/)

    // reactive & refine stage classification
    assert.equal(
      classifySamplingStage({
        turnKind: 'reactive',
        step: 0,
        history: [msg('user', [{ type: 'notice', text: '任务失败：CUDA OOM' }])],
      }),
      'orchestrate',
    )
    assert.equal(
      classifySamplingStage({
        turnKind: 'reactive',
        step: 0,
        history: [msg('user', [{ type: 'notice', text: '后台出图已完成' }])],
      }),
      'reactive',
    )
    assert.equal(
      classifySamplingStage({
        turnKind: 'refine',
        step: 1,
        history: [msg('tool', [{ type: 'tool_result', callId: 'r1', name: 'comfyui_run', result: {}, isError: false }])],
      }),
      'summarize',
    )
  } finally {
    globalThis.fetch = origFetch
  }
})
