import assert from 'node:assert/strict'
import http from 'node:http'
import { test } from 'node:test'
import { ThinkingLevel } from '@google/genai'
import { BadRequestException } from '@nestjs/common'
import type { MessageDto } from '@atelier/shared'
import { parseChatRequest } from '../src/chat/chat-request.js'
import { DeepSeekAdapter } from '../src/llm/deepseek.adapter.js'
import { resolveSamplingForStep } from '../src/llm/llm-sampling.js'
import {
  buildDeepSeekThinkingFields,
  buildGeminiThinkingConfig,
  isDeepSeekExplicitThinkingEnabled,
  parseThinkingLevel,
} from '../src/llm/llm-thinking.js'

function userMsg(text: string): MessageDto {
  return {
    id: 'm1',
    conversationId: 'c1',
    role: 'user',
    parts: [{ type: 'text', text }],
    tokenUsage: null,
    createdAt: '2026-12-22T00:00:00.000Z',
  }
}

test('buildGeminiThinkingConfig maps all Gemini 4 thinkingLevel tiers without legacy thinkingBudget', () => {
  assert.equal(buildGeminiThinkingConfig(undefined), undefined)
  assert.equal(buildGeminiThinkingConfig('auto'), undefined)
  assert.deepEqual(buildGeminiThinkingConfig('off'), {
    includeThoughts: false,
    thinkingLevel: ThinkingLevel.MINIMAL,
  })
  assert.deepEqual(buildGeminiThinkingConfig('low'), {
    includeThoughts: true,
    thinkingLevel: ThinkingLevel.LOW,
  })
  assert.deepEqual(buildGeminiThinkingConfig('medium'), {
    includeThoughts: true,
    thinkingLevel: ThinkingLevel.MEDIUM,
  })
  assert.deepEqual(buildGeminiThinkingConfig('high'), {
    includeThoughts: true,
    thinkingLevel: ThinkingLevel.HIGH,
  })
  assert.deepEqual(buildGeminiThinkingConfig('max'), {
    includeThoughts: true,
    thinkingLevel: ThinkingLevel.XHIGH,
  })
  for (const lvl of ['off', 'low', 'medium', 'high', 'max'] as const) {
    const cfg = buildGeminiThinkingConfig(lvl)
    assert.ok(cfg && !('thinkingBudget' in cfg))
  }
})

test('buildDeepSeekThinkingFields maps DeepSeek 4 native thinking + reasoning_effort and normalizes medium to high', () => {
  assert.deepEqual(buildDeepSeekThinkingFields(undefined), {})
  assert.deepEqual(buildDeepSeekThinkingFields('auto'), {})
  assert.deepEqual(buildDeepSeekThinkingFields('off'), { thinking: { type: 'disabled' } })
  assert.deepEqual(buildDeepSeekThinkingFields('low'), {
    thinking: { type: 'enabled' },
    reasoning_effort: 'low',
  })
  assert.deepEqual(buildDeepSeekThinkingFields('medium'), {
    thinking: { type: 'enabled' },
    reasoning_effort: 'high',
  })
  assert.deepEqual(buildDeepSeekThinkingFields('high'), {
    thinking: { type: 'enabled' },
    reasoning_effort: 'high',
  })
  assert.deepEqual(buildDeepSeekThinkingFields('max'), {
    thinking: { type: 'enabled' },
    reasoning_effort: 'max',
  })
  assert.equal(parseThinkingLevel('invalid'), 'auto')
  assert.equal(parseThinkingLevel('max'), 'max')
  assert.equal(isDeepSeekExplicitThinkingEnabled('off'), false)
  assert.equal(isDeepSeekExplicitThinkingEnabled('auto'), false)
  assert.equal(isDeepSeekExplicitThinkingEnabled('high'), true)
})

test('resolveSamplingForStep skips sampling on DeepSeek 4 explicit thinking mode and preserves it when thinking is off', () => {
  const withThinking = resolveSamplingForStep({
    preset: 'auto',
    provider: 'deepseek',
    model: 'deepseek-v4-pro',
    turnKind: 'user',
    step: 0,
    history: [userMsg('画一个雨夜霓虹少女')],
    thinkingLevel: 'high',
  })
  assert.equal(withThinking.params, undefined)

  const withOff = resolveSamplingForStep({
    preset: 'auto',
    provider: 'deepseek',
    model: 'deepseek-v4-pro',
    turnKind: 'user',
    step: 0,
    history: [userMsg('画一个雨夜霓虹少女')],
    thinkingLevel: 'off',
  })
  assert.equal(withOff.params?.temperature, 0.9)

  const geminiThinking = resolveSamplingForStep({
    preset: 'auto',
    provider: 'gemini',
    model: 'gemini-2.5-pro',
    turnKind: 'user',
    step: 0,
    history: [userMsg('画一个雨夜霓虹少女')],
    thinkingLevel: 'high',
  })
  assert.equal(geminiThinking.params?.temperature, 0.9)
})

test('parseChatRequest accepts valid thinkingLevel and rejects invalid values', () => {
  const ok = parseChatRequest({ text: 'hello', thinkingLevel: 'max' })
  assert.equal(ok.thinkingLevel, 'max')
  assert.throws(
    () => parseChatRequest({ text: 'hello', thinkingLevel: 'ultra' }),
    BadRequestException,
  )
})

test('DeepSeekAdapter sends DS4 thinking fields and caches 400 fallback when upstream rejects thinking params', async () => {
  const seenBodies: Array<Record<string, unknown>> = []
  let rejectThinking = true
  const server = http.createServer((req, res) => {
    if (req.method === 'POST' && req.url === '/chat/completions') {
      let raw = ''
      req.on('data', chunk => { raw += String(chunk) })
      req.on('end', () => {
        const body = JSON.parse(raw) as Record<string, unknown>
        seenBodies.push(body)
        if (rejectThinking && ('thinking' in body || 'reasoning_effort' in body)) {
          res.writeHead(400, { 'content-type': 'application/json' })
          res.end(JSON.stringify({ error: { message: 'Unknown parameter: reasoning_effort' } }))
          return
        }
        res.writeHead(200, { 'content-type': 'text/event-stream' })
        res.write(`data: ${JSON.stringify({ choices: [{ delta: { content: 'ok' } }] })}\n\n`)
        res.write('data: [DONE]\n\n')
        res.end()
      })
      return
    }
    res.writeHead(404)
    res.end()
  })

  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', () => resolve()))
  const addr = server.address()
  assert.ok(addr && typeof addr === 'object')
  const baseUrl = `http://127.0.0.1:${addr.port}`

  try {
    const adapter = new DeepSeekAdapter()
    const runOnce = async (model: string, level: 'max' | 'low') => {
      const out: string[] = []
      for await (const c of adapter.streamTurn({
        model,
        systemPrompt: 'sys',
        history: [userMsg('hi')],
        tools: [],
        signal: new AbortController().signal,
        apiKey: 'k',
        baseUrl,
        thinkingLevel: level,
      })) {
        if (c.type === 'text_delta') out.push(c.delta)
      }
      return out.join('')
    }

    // First call hits 400 with thinking fields ('max' -> 'high' -> dropped), caches unsupported tiers.
    assert.equal(await runOnce('relay-model', 'max'), 'ok')
    assert.equal(seenBodies.length, 3)
    assert.deepEqual(seenBodies[0]?.thinking, { type: 'enabled' })
    assert.equal(seenBodies[0]?.reasoning_effort, 'max')
    assert.equal(seenBodies[1]?.reasoning_effort, 'high')
    assert.equal('thinking' in seenBodies[2]!, false)
    assert.equal('reasoning_effort' in seenBodies[2]!, false)

    // Repeat 'max' call to same model skips thinking fields immediately due to per-tier cache.
    assert.equal(await runOnce('relay-model', 'max'), 'ok')
    assert.equal(seenBodies.length, 4)
    assert.equal('thinking' in seenBodies[3]!, false)

    // Different tier ('low') is NOT poisoned by 'max' rejection when upstream accepts 'low'.
    rejectThinking = false
    assert.equal(await runOnce('relay-model', 'low'), 'ok')
    assert.equal(seenBodies.length, 5)
    assert.deepEqual(seenBodies[4]?.thinking, { type: 'enabled' })
    assert.equal(seenBodies[4]?.reasoning_effort, 'low')

    // Different model that supports DS4 sends thinking fields cleanly.
    assert.equal(await runOnce('deepseek-v4-pro', 'low'), 'ok')
    assert.equal(seenBodies.length, 6)
    assert.deepEqual(seenBodies[5]?.thinking, { type: 'enabled' })
    assert.equal(seenBodies[5]?.reasoning_effort, 'low')
  } finally {
    await new Promise<void>(resolve => server.close(() => resolve()))
  }
})

test('DeepSeekAdapter downgrades max -> high and caches downgrade, and ignores reasoning_content 400 errors', async () => {
  const seenBodies: Array<Record<string, unknown>> = []
  let mode: 'reject_max_only' | 'missing_reasoning_content' = 'reject_max_only'
  const server = http.createServer((req, res) => {
    if (req.method === 'POST' && req.url === '/chat/completions') {
      let raw = ''
      req.on('data', chunk => { raw += String(chunk) })
      req.on('end', () => {
        const body = JSON.parse(raw) as Record<string, unknown>
        seenBodies.push(body)
        if (mode === 'reject_max_only' && body.reasoning_effort === 'max') {
          res.writeHead(400, { 'content-type': 'application/json' })
          res.end(JSON.stringify({ error: { message: 'Invalid reasoning_effort: max' } }))
          return
        }
        if (mode === 'missing_reasoning_content') {
          res.writeHead(400, { 'content-type': 'application/json' })
          res.end(JSON.stringify({ error: { message: 'Missing reasoning_content field in assistant message' } }))
          return
        }
        res.writeHead(200, { 'content-type': 'text/event-stream' })
        res.write(`data: ${JSON.stringify({ choices: [{ delta: { content: 'ok' } }] })}\n\n`)
        res.write('data: [DONE]\n\n')
        res.end()
      })
      return
    }
    res.writeHead(404)
    res.end()
  })

  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', () => resolve()))
  const addr = server.address()
  assert.ok(addr && typeof addr === 'object')
  const baseUrl = `http://127.0.0.1:${addr.port}`

  try {
    const adapter = new DeepSeekAdapter()
    const run = async (model: string, level: 'max' | 'high') => {
      const out: string[] = []
      for await (const c of adapter.streamTurn({
        model,
        systemPrompt: 'sys',
        history: [userMsg('hi')],
        tools: [],
        signal: new AbortController().signal,
        apiKey: 'k',
        baseUrl,
        thinkingLevel: level,
      })) {
        if (c.type === 'text_delta') out.push(c.delta)
      }
      return out.join('')
    }

    // First 'max' hits 400 and downgrades to 'high'
    assert.equal(await run('ds4-flash', 'max'), 'ok')
    assert.equal(seenBodies[0]?.reasoning_effort, 'max')
    assert.equal(seenBodies[1]?.reasoning_effort, 'high')

    // Second 'max' goes straight to 'high' from maxDowngradeCache (only 1 request)
    assert.equal(await run('ds4-flash', 'max'), 'ok')
    assert.equal(seenBodies.length, 3)
    assert.equal(seenBodies[2]?.reasoning_effort, 'high')

    // Missing reasoning_content 400 must NOT trigger thinking-strip retry
    mode = 'missing_reasoning_content'
    await assert.rejects(() => run('ds4-pro', 'high'), /Missing reasoning_content/)
    assert.equal(seenBodies.length, 4)
  } finally {
    await new Promise<void>(resolve => server.close(() => resolve()))
  }
})
