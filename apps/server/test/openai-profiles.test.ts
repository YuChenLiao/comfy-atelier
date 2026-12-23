import assert from 'node:assert/strict'
import fs from 'node:fs'
import http from 'node:http'
import os from 'node:os'
import path from 'node:path'
import { after, before, test } from 'node:test'
import { NestFactory } from '@nestjs/core'
import type { NestExpressApplication } from '@nestjs/platform-express'
import { AppModule } from '../src/app.module.js'
import { LlmRouterService } from '../src/llm/llm-router.service.js'
import { SettingsService } from '../src/settings/settings.service.js'

interface CapturedCall {
  method: string
  url: string
  authorization: string | null
}

let app: NestExpressApplication
let settings: SettingsService
let router: LlmRouterService
let tempDir: string
let ollamaMock: http.Server
let remoteMock: http.Server
let ollamaUrl: string
let remoteUrl: string
const ollamaCalls: CapturedCall[] = []
const remoteCalls: CapturedCall[] = []

async function listenLoopback(server: http.Server): Promise<string> {
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject)
    server.listen(0, '127.0.0.1', () => resolve())
  })
  const addr = server.address()
  assert.ok(addr && typeof addr === 'object')
  return `http://127.0.0.1:${addr.port}`
}

before(async () => {
  tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'atelier-oai-profiles-'))
  delete process.env.DATABASE_URL
  delete process.env.GEMINI_API_KEY
  delete process.env.DEEPSEEK_API_KEY
  delete process.env.DEEPSEEK_BASE_URL
  process.env.PGLITE_DATA_DIR = path.join(tempDir, 'pg')
  process.env.CWB_PLUGIN_DIR = path.join(tempDir, 'plugin')
  process.env.ATELIER_RAG_AUTO_SYNC = '0'

  ollamaMock = http.createServer((req, res) => {
    ollamaCalls.push({
      method: req.method ?? '',
      url: req.url ?? '',
      authorization: req.headers.authorization ?? null,
    })
    if (req.method === 'GET' && (req.url === '/v1/models' || req.url === '/models')) {
      res.writeHead(200, { 'content-type': 'application/json' })
      res.end(JSON.stringify({ data: [{ id: 'qwen2.5:14b' }, { id: 'llama3.3:latest' }] }))
      return
    }
    if (req.method === 'POST' && (req.url === '/v1/chat/completions' || req.url === '/chat/completions')) {
      res.writeHead(200, { 'content-type': 'text/event-stream' })
      res.write(`data: ${JSON.stringify({ choices: [{ delta: { content: 'ollama-ok' } }] })}\n\n`)
      res.write('data: [DONE]\n\n')
      res.end()
      return
    }
    res.writeHead(404)
    res.end()
  })

  remoteMock = http.createServer((req, res) => {
    remoteCalls.push({
      method: req.method ?? '',
      url: req.url ?? '',
      authorization: req.headers.authorization ?? null,
    })
    if (req.method === 'GET' && (req.url === '/models' || req.url === '/v1/models')) {
      res.writeHead(200, { 'content-type': 'application/json' })
      res.end(JSON.stringify({ data: [{ id: 'custom-remote-model' }] }))
      return
    }
    res.writeHead(404)
    res.end()
  })

  ollamaUrl = `${await listenLoopback(ollamaMock)}/v1`
  remoteUrl = await listenLoopback(remoteMock)

  app = await NestFactory.create<NestExpressApplication>(AppModule, { logger: false })
  await app.init()
  settings = app.get(SettingsService)
  router = app.get(LlmRouterService)
})

after(async () => {
  await app?.close()
  await new Promise<void>(resolve => {
    ollamaMock?.close(() => resolve())
    ollamaMock?.closeAllConnections?.()
  })
  await new Promise<void>(resolve => {
    remoteMock?.close(() => resolve())
    remoteMock?.closeAllConnections?.()
  })
  if (tempDir) fs.rmSync(tempDir, { recursive: true, force: true })
})

test('multi-profile CRUD preserves independent keys, enforces per-profile URL+Key binding, and rejects remote allowNoKey', async () => {
  const saved = await settings.update({
    defaultProvider: 'deepseek',
    defaultModel: 'custom-remote-model',
    openaiProfiles: [
      {
        id: 'prof_remote',
        name: 'Custom Relay',
        baseUrl: remoteUrl,
        apiKey: 'sk-remote-secret-1111',
        defaultModel: 'custom-remote-model',
      },
      {
        id: 'prof_ollama',
        name: 'Ollama (本地)',
        baseUrl: ollamaUrl,
        allowNoKey: true,
        defaultModel: 'qwen2.5:14b',
      },
    ],
    activeOpenaiProfileId: 'prof_remote',
  })

  assert.equal(saved.activeOpenaiProfileId, 'prof_remote')
  assert.equal(saved.openaiProfiles?.length, 2)
  assert.equal(saved.providers.deepseek.hasApiKey, true)
  assert.equal(saved.providers.deepseek.baseUrl, remoteUrl)

  // Reject changing URL of prof_remote without a fresh key or clearApiKey
  await assert.rejects(
    () => settings.update({
      openaiProfiles: [
        { id: 'prof_remote', name: 'Custom Relay', baseUrl: 'https://openrouter.ai/api/v1' },
        { id: 'prof_ollama', name: 'Ollama (本地)', baseUrl: ollamaUrl, allowNoKey: true },
      ],
      activeOpenaiProfileId: 'prof_remote',
    }),
    /更换 Base URL 时必须同时填写新的 API Key/,
  )

  // Reject allowNoKey on non-loopback HTTPS URL
  await assert.rejects(
    () => settings.update({
      openaiProfiles: [
        { id: 'prof_https', name: 'OpenRouter', baseUrl: 'https://openrouter.ai/api/v1', allowNoKey: true },
      ],
      activeOpenaiProfileId: 'prof_https',
    }),
    /仅本机回环地址/,
  )

  // Switching active profile to Ollama preserves prof_remote's saved key
  const switched = await settings.update({ activeOpenaiProfileId: 'prof_ollama' })
  assert.equal(switched.activeOpenaiProfileId, 'prof_ollama')
  assert.equal(switched.providers.deepseek.baseUrl, ollamaUrl)
  assert.equal(switched.providers.deepseek.hasApiKey, false)
  const remoteSummary = switched.openaiProfiles?.find(p => p.id === 'prof_remote')
  assert.equal(remoteSummary?.hasApiKey, true)

  // P0 regression: combining activeOpenaiProfileId + deepseekBaseUrl must validate against switchedProfile's key/URL
  await assert.rejects(
    () => settings.update({
      activeOpenaiProfileId: 'prof_remote',
      deepseekBaseUrl: 'https://openrouter.ai/api/v1',
    }),
    /更换 Base URL 时必须同时填写新的 API Key/,
  )
})

test('local Ollama loopback supports keyless discovery and streaming without Authorization header and never leaks remote key', async () => {
  ollamaCalls.length = 0

  // Security check: probing loopback Ollama URL with prof_remote profileId MUST NOT leak prof_remote's saved key
  const probe = await router.discoverModels({
    provider: 'deepseek',
    profileId: 'prof_remote',
    baseUrl: ollamaUrl,
    allowNoKey: true,
  })
  assert.equal(probe.ok, true)
  assert.deepEqual(probe.models.map(m => m.id), ['qwen2.5:14b', 'llama3.3:latest'])
  assert.equal(ollamaCalls.at(-1)?.authorization, null)

  // Keyless streaming turn against active prof_ollama profile
  const chunks: string[] = []
  for await (const ch of router.streamTurn('deepseek', {
    model: 'qwen2.5:14b',
    systemPrompt: 'sys',
    history: [{ id: 'm1', conversationId: 'c1', role: 'user', parts: [{ type: 'text', text: 'hi' }], createdAt: new Date().toISOString() }],
    tools: [],
    signal: new AbortController().signal,
  })) {
    if (ch.type === 'text_delta') chunks.push(ch.delta)
  }
  assert.equal(chunks.join(''), 'ollama-ok')
  const chatCall = ollamaCalls.find(c => c.method === 'POST' && c.url.includes('/chat/completions'))
  assert.ok(chatCall)
  assert.equal(chatCall.authorization, null)
})
