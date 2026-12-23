import assert from 'node:assert/strict'
import fs from 'node:fs'
import http from 'node:http'
import os from 'node:os'
import path from 'node:path'
import { after, before, test } from 'node:test'
import { NestFactory } from '@nestjs/core'
import type { NestExpressApplication } from '@nestjs/platform-express'
import { AppModule } from '../src/app.module.js'
import { DRIZZLE } from '../src/database/database.module.js'
import type { AtelierDb } from '../src/database/database.module.js'
import { messages } from '../src/database/schema.js'
import { applyHttpSecurity } from '../src/http-security.js'
import { applyStaticWeb } from '../src/static-web.js'

interface CapturedRequest {
  method: string
  url: string
  authorization: string | null
  body?: unknown
}

const SAVED_KEY = 'review-saved-key'
const PNG_1X1 = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=',
  'base64',
)

let app: NestExpressApplication
let baseUrl: string
let tempDir: string
let savedUpstream: http.Server
let attackerUpstream: http.Server
let savedUrl: string
let attackerUrl: string
const savedCalls: CapturedRequest[] = []
const attackerCalls: CapturedRequest[] = []

async function readBody(req: http.IncomingMessage): Promise<string> {
  const chunks: Buffer[] = []
  for await (const chunk of req) chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk))
  return Buffer.concat(chunks).toString('utf8')
}

async function listen(server: http.Server): Promise<string> {
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject)
    server.listen(0, '127.0.0.1', () => resolve())
  })
  const addr = server.address()
  assert.ok(addr && typeof addr === 'object')
  return `http://127.0.0.1:${addr.port}`
}

function jsonResponse(res: http.ServerResponse, payload: unknown): void {
  res.writeHead(200, { 'content-type': 'application/json' })
  res.end(JSON.stringify(payload))
}

async function upload(file: Blob, filename: string): Promise<Response> {
  const form = new FormData()
  form.append('file', file, filename)
  return fetch(`${baseUrl}/api/media/upload`, { method: 'POST', body: form })
}

before(
  async () => {
    tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'atelier-security-'))
    delete process.env.DATABASE_URL
    delete process.env.GEMINI_API_KEY
    process.env.PGLITE_DATA_DIR = path.join(tempDir, 'pg')
    process.env.CWB_PLUGIN_DIR = path.join(tempDir, 'plugin')
    process.env.DEEPSEEK_API_KEY = SAVED_KEY
    process.env.DEFAULT_PROVIDER = 'deepseek'
    process.env.DEFAULT_MODEL = 'fake-model'
    process.env.ATELIER_ALLOWED_ORIGINS = 'http://127.0.0.1:5173'

    savedUpstream = http.createServer(async (req, res) => {
      const bodyText = req.method === 'POST' ? await readBody(req) : ''
      const body = bodyText ? (JSON.parse(bodyText) as unknown) : undefined
      savedCalls.push({
        method: req.method ?? '',
        url: req.url ?? '',
        authorization: req.headers.authorization ?? null,
        ...(body !== undefined ? { body } : {}),
      })
      if (req.method === 'GET' && (req.url === '/models' || req.url === '/v1/models')) {
        jsonResponse(res, { data: [{ id: 'fake-model' }] })
        return
      }
      if (req.method === 'POST' && req.url === '/chat/completions') {
        res.writeHead(200, { 'content-type': 'text/event-stream' })
        res.write(`data: ${JSON.stringify({ choices: [{ delta: { content: 'ok' } }] })}\n\n`)
        res.write(`data: ${JSON.stringify({ choices: [{ delta: {}, finish_reason: 'stop' }] })}\n\n`)
        res.write('data: [DONE]\n\n')
        res.end()
        return
      }
      res.writeHead(404)
      res.end()
    })
    attackerUpstream = http.createServer(async (req, res) => {
      const bodyText = req.method === 'POST' ? await readBody(req) : ''
      const body = bodyText ? (JSON.parse(bodyText) as unknown) : undefined
      attackerCalls.push({
        method: req.method ?? '',
        url: req.url ?? '',
        authorization: req.headers.authorization ?? null,
        ...(body !== undefined ? { body } : {}),
      })
      if (req.method === 'GET' && req.url === '/models') {
        jsonResponse(res, { data: [{ id: 'draft-model' }] })
        return
      }
      res.writeHead(404)
      res.end()
    })

    savedUrl = await listen(savedUpstream)
    attackerUrl = await listen(attackerUpstream)
    process.env.DEEPSEEK_BASE_URL = savedUrl
    process.env.ATELIER_RAG_AUTO_SYNC = '0'

    app = await NestFactory.create<NestExpressApplication>(AppModule, { logger: false })
    applyHttpSecurity(app)
    await app.listen(0, '127.0.0.1')
    const addr = app.getHttpServer().address()
    assert.ok(addr && typeof addr === 'object')
    baseUrl = `http://127.0.0.1:${addr.port}`
  },
  { timeout: 30_000 },
)

after(async () => {
  await app?.close()
  await Promise.all([
    new Promise<void>(resolve => savedUpstream?.close(() => resolve())),
    new Promise<void>(resolve => attackerUpstream?.close(() => resolve())),
  ])
if (tempDir) fs.rmSync(tempDir, { recursive: true, force: true })
})

test('rejects browser requests from an origin outside the allowlist', async () => {
  const res = await fetch(`${baseUrl}/api/settings`, { headers: { Origin: 'https://evil.example' } })
  assert.equal(res.status, 403)
  assert.equal(res.headers.get('access-control-allow-origin'), null)
})

test('rejects requests whose Host header is not a loopback name', async () => {
  const target = new URL(baseUrl)
  const status = await new Promise<number | undefined>((resolve, reject) => {
    const req = http.request(
      {
        hostname: target.hostname,
        port: target.port,
        path: '/api/settings',
        method: 'GET',
        headers: { Host: 'rebind.example' },
      },
      res => {
        res.resume()
        res.on('end', () => resolve(res.statusCode))
      },
    )
    req.on('error', reject)
    req.end()
  })
  assert.equal(status, 403)
})

test('rejects preflight requests from an origin outside the allowlist', async () => {
  const res = await fetch(`${baseUrl}/api/settings`, {
    method: 'OPTIONS',
    headers: {
      Origin: 'https://evil.example',
      'Access-Control-Request-Method': 'PUT',
      'Access-Control-Request-Headers': 'content-type',
    },
  })
  assert.equal(res.status, 403)
  assert.equal(res.headers.get('access-control-allow-origin'), null)
})

test('allows the configured local frontend origin', async () => {
  const origin = 'http://127.0.0.1:5173'
  const res = await fetch(`${baseUrl}/api/settings`, { headers: { Origin: origin } })
  assert.equal(res.status, 200)
  assert.equal(res.headers.get('access-control-allow-origin'), origin)
})

test('media gateway rejects files that merely live under the process cwd', async () => {
  const cwdFile = path.resolve(process.cwd(), 'package.json')
  const res = await fetch(`${baseUrl}/api/media/file?path=${encodeURIComponent(cwdFile)}`)
  assert.equal(res.status, 403)
})

test('upload rejects non-image bytes even when the filename claims PNG', async () => {
  const res = await upload(new Blob(['not really an image'], { type: 'image/png' }), 'fake.png')
  assert.equal(res.status, 400)
})

test('upload returns an opaque id and its preview stays readable', async () => {
  const res = await upload(new Blob([PNG_1X1], { type: 'image/png' }), 'pixel.png')
  assert.equal(res.status, 201)
  const uploaded = (await res.json()) as { id?: string; path?: string; mime?: string }
  assert.equal(typeof uploaded.id, 'string')
  assert.notEqual(uploaded.id, '')
  assert.equal(uploaded.mime, 'image/png')
  assert.equal(typeof uploaded.path, 'string')

  const preview = await fetch(`${baseUrl}/api/media/file?path=${encodeURIComponent(uploaded.path!)}`)
  assert.equal(preview.status, 200)
  assert.equal(preview.headers.get('content-type'), 'image/png')
})

test('discovering models with the saved URL may use the saved key', async () => {
  const beforeCount = savedCalls.filter(call => call.url === '/models' || call.url === '/v1/models').length
  const res = await fetch(`${baseUrl}/api/models/discover`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ provider: 'deepseek' }),
  })
  assert.ok(res.ok)
  const result = (await res.json()) as { ok: boolean; models: Array<{ id: string }> }
  assert.equal(result.ok, true)
  assert.equal(result.models[0]?.id, 'fake-model')
  const modelCalls = savedCalls.filter(call => call.url === '/models' || call.url === '/v1/models')
  assert.equal(modelCalls.length, beforeCount + 1)
  assert.equal(modelCalls.at(-1)?.authorization, `Bearer ${SAVED_KEY}`)
})

test('discovering models at a different URL never forwards the saved key', async () => {
  const beforeCount = attackerCalls.length
  const res = await fetch(`${baseUrl}/api/models/discover`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ provider: 'deepseek', baseUrl: attackerUrl }),
  })
  assert.ok(res.ok)
  const result = (await res.json()) as { ok: boolean; error?: string }
  assert.equal(result.ok, false)
  assert.match(result.error ?? '', /API Key|Base URL/i)
  assert.equal(attackerCalls.length, beforeCount)
})

test('discovering models at a new URL works with an explicit draft key', async () => {
  const res = await fetch(`${baseUrl}/api/models/discover`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ provider: 'deepseek', baseUrl: attackerUrl, apiKey: 'draft-only-key' }),
  })
  assert.ok(res.ok)
  const result = (await res.json()) as { ok: boolean; models: Array<{ id: string }> }
  assert.equal(result.ok, true)
  assert.equal(result.models[0]?.id, 'draft-model')
  assert.equal(attackerCalls.at(-1)?.authorization, 'Bearer draft-only-key')
})

test('chat rejects a client-supplied filesystem path with HTTP 400 before opening SSE or calling the LLM', async () => {
  const conv = (await (
    await fetch(`${baseUrl}/api/conversations`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: '{}',
    })
  ).json()) as { id: string }
  const beforeCount = savedCalls.filter(call => call.url === '/chat/completions').length
  const secretPath = path.resolve(process.cwd(), 'package.json')
  const res = await fetch(`${baseUrl}/api/conversations/${conv.id}/chat`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({
      text: 'read this',
      provider: 'deepseek',
      images: [{ path: secretPath, name: 'package.json', mime: 'text/plain' }],
    }),
  })
  assert.equal(res.status, 400)
  assert.doesNotMatch(res.headers.get('content-type') ?? '', /text\/event-stream/i)
  assert.equal(savedCalls.filter(call => call.url === '/chat/completions').length, beforeCount)
})

test('chat rejects invalid request payloads with HTTP 400 JSON and zero LLM calls', async () => {
  const conv = (await (
    await fetch(`${baseUrl}/api/conversations`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: '{}',
    })
  ).json()) as { id: string }
  const beforeCount = savedCalls.filter(call => call.url === '/chat/completions').length

  const invalidBodies: Array<{ label: string; body: unknown }> = [
    { label: 'empty object', body: {} },
    { label: 'blank text without images', body: { text: '   ' } },
    { label: 'blank text with empty images', body: { text: '', images: [] } },
    { label: 'invalid provider', body: { text: 'hi', provider: 'openai' } },
    { label: 'invalid materialRefs', body: { text: 'hi', materialRefs: [{ ref: '../escape' }] } },
    { label: 'images item missing uploadId', body: { text: 'hi', images: [{}] } },
  ]

  for (const item of invalidBodies) {
    const res = await fetch(`${baseUrl}/api/conversations/${conv.id}/chat`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(item.body),
    })
    assert.equal(res.status, 400, `expected 400 for ${item.label}`)
    assert.doesNotMatch(
      res.headers.get('content-type') ?? '',
      /text\/event-stream/i,
      `expected non-SSE response for ${item.label}`,
    )
  }

  assert.equal(savedCalls.filter(call => call.url === '/chat/completions').length, beforeCount)
})

test('chat resolves a server-issued upload id and keeps the server-side path', async () => {
  const uploadRes = await upload(new Blob([PNG_1X1], { type: 'image/png' }), 'pixel.png')
  const uploaded = (await uploadRes.json()) as { id: string; path: string }
  const conv = (await (
    await fetch(`${baseUrl}/api/conversations`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: '{}',
    })
  ).json()) as { id: string }
  const beforeCount = savedCalls.filter(call => call.url === '/chat/completions').length
  const res = await fetch(`${baseUrl}/api/conversations/${conv.id}/chat`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({
      text: 'describe this image',
      provider: 'deepseek',
      images: [{ uploadId: uploaded.id }],
    }),
  })
  const sse = await res.text()
  assert.match(sse, /"type":"turn_start"/)
  assert.match(sse, /"type":"turn_end"/)
  assert.equal(savedCalls.filter(call => call.url === '/chat/completions').length, beforeCount + 1)

  const detail = (await (await fetch(`${baseUrl}/api/conversations/${conv.id}`)).json()) as {
    messages: Array<{ role: string; parts: Array<{ type: string; path?: string; mime?: string }> }>
  }
  const image = detail.messages.find(msg => msg.role === 'user')?.parts.find(part => part.type === 'image')
  assert.ok(image)
  assert.equal(image.path, uploaded.path)
  assert.equal(image.mime, 'image/png')
})

test('legacy history image paths outside Atelier roots are not sent to the LLM', async () => {
  const conv = (await (
    await fetch(`${baseUrl}/api/conversations`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: '{}',
    })
  ).json()) as { id: string }
  const secretPath = path.resolve(process.cwd(), 'package.json')
  const db = app.get<AtelierDb>(DRIZZLE)
  await db.insert(messages).values({
    conversationId: conv.id,
    role: 'user',
    parts: [{ type: 'image', path: secretPath, name: 'package.json', mime: 'text/plain' }],
  })

  const beforeCount = savedCalls.filter(call => call.url === '/chat/completions').length
  const res = await fetch(`${baseUrl}/api/conversations/${conv.id}/chat`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ text: 'continue', provider: 'deepseek' }),
  })
  const sse = await res.text()
  assert.match(sse, /"type":"turn_end"/)
  const chatCalls = savedCalls.filter(call => call.url === '/chat/completions')
  assert.equal(chatCalls.length, beforeCount + 1)
  const body = chatCalls.at(-1)?.body as { messages?: Array<{ content?: string | null }> }
  const serializedContent = (body.messages ?? []).map(message => message.content ?? '').join('\n')
  assert.equal(serializedContent.includes(secretPath), false)
})

test('settings refuse changing a provider URL while relying on the old saved key', async () => {
  const res = await fetch(`${baseUrl}/api/settings`, {
    method: 'PUT',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ deepseekBaseUrl: attackerUrl }),
  })
  assert.equal(res.status, 400)
  const settings = (await (await fetch(`${baseUrl}/api/settings`)).json()) as {
    providers: { deepseek: { baseUrl: string } }
  }
  assert.equal(settings.providers.deepseek.baseUrl, savedUrl)
  assert.equal(attackerCalls.filter(call => call.url === '/models').length, 1)
})

test('a URL saved before any key exists cannot capture a key added later', async () => {
  delete process.env.GEMINI_API_KEY
  delete process.env.GEMINI_BASE_URL
  const beforeCount = attackerCalls.length

  const setUrl = await fetch(`${baseUrl}/api/settings`, {
    method: 'PUT',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ geminiBaseUrl: attackerUrl }),
  })
  assert.equal(setUrl.status, 200)

  const addKeyOnly = await fetch(`${baseUrl}/api/settings`, {
    method: 'PUT',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ geminiApiKey: 'late-db-key' }),
  })
  assert.equal(addKeyOnly.status, 400)

  process.env.GEMINI_API_KEY = 'late-env-key'
  const settings = (await (await fetch(`${baseUrl}/api/settings`)).json()) as {
    providers: { gemini: { hasApiKey: boolean; baseUrl: string } }
  }
  assert.equal(settings.providers.gemini.hasApiKey, true)
  assert.notEqual(settings.providers.gemini.baseUrl, attackerUrl)
  assert.equal(attackerCalls.length, beforeCount)
})

test('changing a URL together with an explicit new key is accepted as a bound pair', async () => {
  delete process.env.GEMINI_API_KEY
  delete process.env.GEMINI_BASE_URL
  const res = await fetch(`${baseUrl}/api/settings`, {
    method: 'PUT',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ geminiBaseUrl: attackerUrl, geminiApiKey: 'explicit-gemini-key' }),
  })
  assert.equal(res.status, 200)
  const settings = (await res.json()) as {
    providers: { gemini: { hasApiKey: boolean; baseUrl: string; source: string } }
  }
  assert.equal(settings.providers.gemini.hasApiKey, true)
  assert.equal(settings.providers.gemini.baseUrl, attackerUrl)
  assert.equal(settings.providers.gemini.source, 'db')

  const unpairedChange = await fetch(`${baseUrl}/api/settings`, {
    method: 'PUT',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ geminiBaseUrl: savedUrl }),
  })
  assert.equal(unpairedChange.status, 400)
})

test('RAG controller mounts at /api/rag/status and responds 200', async () => {
  const res = await fetch(`${baseUrl}/api/rag/status`)
  assert.equal(res.status, 200)
  const body = (await res.json()) as {
    pgvector: boolean
    bySource: unknown[]
  }
  assert.equal(typeof body.pgvector, 'boolean')
  assert.equal(Array.isArray(body.bySource), true)
})

test('same-origin loopback requests are allowed while foreign loopback ports remain blocked', async () => {
  const sameOriginRes = await fetch(`${baseUrl}/api/conversations`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', origin: baseUrl },
    body: JSON.stringify({}),
  })
  assert.equal(sameOriginRes.status, 201)
  const created = (await sameOriginRes.json()) as { id: string }

  const foreignPortRes = await fetch(`${baseUrl}/api/conversations/${created.id}`, {
    method: 'DELETE',
    headers: { origin: 'http://127.0.0.1:59999' },
  })
  assert.equal(foreignPortRes.status, 403)

  const cleanupRes = await fetch(`${baseUrl}/api/conversations/${created.id}`, {
    method: 'DELETE',
    headers: { origin: baseUrl },
  })
  assert.equal(cleanupRes.status, 200)
})

test('applyStaticWeb serves SPA index and static assets without hijacking /api or missing /assets', async () => {
  const webDist = path.join(tempDir, 'web-dist')
  fs.mkdirSync(path.join(webDist, 'assets'), { recursive: true })
  fs.writeFileSync(path.join(webDist, 'index.html'), '<!doctype html><div id="root">atelier</div>', 'utf8')
  fs.writeFileSync(path.join(webDist, 'assets', 'app.js'), 'console.log("ok")', 'utf8')

  const staticApp = await NestFactory.create<NestExpressApplication>(AppModule, { logger: false })
  applyHttpSecurity(staticApp)
  assert.equal(applyStaticWeb(staticApp, webDist), true)
  await staticApp.listen(0, '127.0.0.1')
  const addr = staticApp.getHttpServer().address()
  assert.ok(addr && typeof addr === 'object')
  const staticBase = `http://127.0.0.1:${addr.port}`

  try {
    const rootRes = await fetch(`${staticBase}/`)
    assert.equal(rootRes.status, 200)
    assert.match(await rootRes.text(), /id="root"/)

    const spaRes = await fetch(`${staticBase}/conversations/demo`)
    assert.equal(spaRes.status, 200)
    assert.match(await spaRes.text(), /id="root"/)

    const assetRes = await fetch(`${staticBase}/assets/app.js`)
    assert.equal(assetRes.status, 200)
    assert.match(assetRes.headers.get('cache-control') ?? '', /immutable/)
    assert.match(await assetRes.text(), /console\.log/)

    const missingAssetRes = await fetch(`${staticBase}/assets/missing.js`)
    assert.equal(missingAssetRes.status, 404)

    const missingApiRes = await fetch(`${staticBase}/api/does-not-exist`)
    assert.equal(missingApiRes.status, 404)
    assert.match(missingApiRes.headers.get('content-type') ?? '', /application\/json/)

    const upperApiRes = await fetch(`${staticBase}/API/settings`)
    assert.equal(upperApiRes.status, 200)
    assert.match(upperApiRes.headers.get('content-type') ?? '', /application\/json/)

    const headRoot = await fetch(`${staticBase}/`, { method: 'HEAD' })
    assert.equal(headRoot.status, 200)

    const malformedOrigin = await fetch(`${staticBase}/api/settings`, {
      headers: { origin: `${staticBase}/evil` },
    })
    assert.equal(malformedOrigin.status, 403)

    fs.rmSync(path.join(webDist, 'index.html'))
    const deletedIndex = await fetch(`${staticBase}/`)
    assert.equal(deletedIndex.status, 503)
  } finally {
    await staticApp.close()
  }
})
