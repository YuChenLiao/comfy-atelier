import assert from 'node:assert/strict'
import fs from 'node:fs'
import http from 'node:http'
import os from 'node:os'
import path from 'node:path'
import { after, before, test } from 'node:test'
import { NestFactory } from '@nestjs/core'
import type { NestExpressApplication } from '@nestjs/platform-express'
import { AppModule } from '../src/app.module.js'
import { ConversationTurnLock } from '../src/agent/conversation-turn-lock.service.js'
import { applyHttpSecurity } from '../src/http-security.js'

let app: NestExpressApplication
let baseUrl: string
let tempDir: string
let upstream: http.Server
let upstreamCalls = 0
let releaseFirstTurn: (() => void) | null = null
let firstTurnStarted: (() => void) | null = null
let holdNextTurn = false

function parseSseEvents(raw: string): Array<{ type: string; code?: string; message?: string }> {
  const out: Array<{ type: string; code?: string; message?: string }> = []
  for (const chunk of raw.split(/\r?\n\r?\n/)) {
    for (const line of chunk.split(/\r?\n/)) {
      if (!line.startsWith('data:')) continue
      const data = line.slice(5).trim()
      if (!data) continue
      out.push(JSON.parse(data) as { type: string; code?: string; message?: string })
    }
  }
  return out
}

before(async () => {
  tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'atelier-turn-lock-'))
  delete process.env.DATABASE_URL
  delete process.env.GEMINI_API_KEY
  process.env.PGLITE_DATA_DIR = path.join(tempDir, 'pg')
  process.env.CWB_PLUGIN_DIR = path.join(tempDir, 'plugin')
  process.env.DEEPSEEK_API_KEY = 'test-lock-key'
  process.env.DEFAULT_PROVIDER = 'deepseek'
  process.env.DEFAULT_MODEL = 'fake-model'

  upstream = http.createServer(async (req, res) => {
    if (req.method === 'POST' && req.url === '/chat/completions') {
      upstreamCalls += 1
      res.writeHead(200, { 'content-type': 'text/event-stream' })
      res.write(`data: ${JSON.stringify({ choices: [{ delta: { content: 'hello ' } }] })}\n\n`)
      if (holdNextTurn) {
        holdNextTurn = false
        firstTurnStarted?.()
        await new Promise<void>(resolve => {
          releaseFirstTurn = resolve
        })
      }
      res.write(`data: ${JSON.stringify({ choices: [{ delta: { content: 'world' } }] })}\n\n`)
      res.write('data: [DONE]\n\n')
      res.end()
      return
    }
    res.writeHead(404)
    res.end()
  })

  await new Promise<void>((resolve, reject) => {
    upstream.once('error', reject)
    upstream.listen(0, '127.0.0.1', () => resolve())
  })
  const addr = upstream.address()
  assert.ok(addr && typeof addr === 'object')
  process.env.DEEPSEEK_BASE_URL = `http://127.0.0.1:${addr.port}`
  process.env.ATELIER_RAG_AUTO_SYNC = '0'

  app = await NestFactory.create<NestExpressApplication>(AppModule, { logger: false })
  applyHttpSecurity(app)
  await app.listen(0, '127.0.0.1')
  const appAddr = app.getHttpServer().address()
  assert.ok(appAddr && typeof appAddr === 'object')
  baseUrl = `http://127.0.0.1:${appAddr.port}`
})

after(async () => {
  releaseFirstTurn?.()
  if (app) await app.close()
  if (upstream) await new Promise<void>(resolve => upstream.close(() => resolve()))
  if (tempDir) fs.rmSync(tempDir, { recursive: true, force: true })
})

test('ConversationTurnLock enforces per-conversation mutual exclusion and idempotent release', () => {
  const lock = new ConversationTurnLock()
  assert.equal(lock.isLocked('c1'), false)
  const release1 = lock.tryAcquire('c1')
  assert.ok(release1)
  assert.equal(lock.isLocked('c1'), true)
  assert.equal(lock.tryAcquire('c1'), null)
  assert.ok(lock.tryAcquire('c2'))

  release1()
  release1() // idempotent
  assert.equal(lock.isLocked('c1'), false)
  const release2 = lock.tryAcquire('c1')
  assert.ok(release2)
  release2()
})

test('concurrent /chat on the same conversation rejects the second turn with turn_in_progress and blocks DELETE with 409', async () => {
  const conv = (await (
    await fetch(`${baseUrl}/api/conversations`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: '{}',
    })
  ).json()) as { id: string }

  const beforeCalls = upstreamCalls
  holdNextTurn = true
  const startedPromise = new Promise<void>(resolve => {
    firstTurnStarted = resolve
  })

  const firstPromise = fetch(`${baseUrl}/api/conversations/${conv.id}/chat`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ text: 'first turn', provider: 'deepseek' }),
  })

  await startedPromise

  // Second concurrent turn on same conversation must be rejected immediately
  const secondRes = await fetch(`${baseUrl}/api/conversations/${conv.id}/chat`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ text: 'second turn', provider: 'deepseek' }),
  })
  const secondEvents = parseSseEvents(await secondRes.text())
  assert.equal(secondEvents.some(e => e.type === 'turn_error' && e.code === 'turn_in_progress'), true)
  assert.equal(secondEvents.filter(e => e.type === 'turn_end').length, 1)

  // Deleting an active conversation must return 409
  const delRes = await fetch(`${baseUrl}/api/conversations/${conv.id}`, { method: 'DELETE' })
  assert.equal(delRes.status, 409)

  // Release first turn
  releaseFirstTurn?.()
  const firstRes = await firstPromise
  const firstEvents = parseSseEvents(await firstRes.text())
  assert.equal(firstEvents.filter(e => e.type === 'turn_end').length, 1)

  // Only one upstream call happened and DB only has first turn's 2 messages
  assert.equal(upstreamCalls, beforeCalls + 1)
  const detail = (await (await fetch(`${baseUrl}/api/conversations/${conv.id}`)).json()) as {
    messages: Array<{ role: string }>
  }
  assert.equal(detail.messages.length, 2)
  assert.equal(detail.messages[0]?.role, 'user')
  assert.equal(detail.messages[1]?.role, 'assistant')
})

test('two different conversations can run /chat concurrently', async () => {
  const convA = (await (
    await fetch(`${baseUrl}/api/conversations`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: '{}',
    })
  ).json()) as { id: string }
  const convB = (await (
    await fetch(`${baseUrl}/api/conversations`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: '{}',
    })
  ).json()) as { id: string }

  holdNextTurn = true
  const startedPromise = new Promise<void>(resolve => {
    firstTurnStarted = resolve
  })

  const resAPromise = fetch(`${baseUrl}/api/conversations/${convA.id}/chat`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ text: 'hello A', provider: 'deepseek' }),
  })

  await startedPromise

  // convB should finish immediately while convA is still held
  const resB = await fetch(`${baseUrl}/api/conversations/${convB.id}/chat`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ text: 'hello B', provider: 'deepseek' }),
  })
  const eventsB = parseSseEvents(await resB.text())
  assert.equal(eventsB.some(e => e.type === 'turn_error'), false)
  assert.equal(eventsB.filter(e => e.type === 'turn_end').length, 1)

  releaseFirstTurn?.()
  const resA = await resAPromise
  const eventsA = parseSseEvents(await resA.text())
  assert.equal(eventsA.filter(e => e.type === 'turn_end').length, 1)
})
