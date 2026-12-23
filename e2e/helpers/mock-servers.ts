import http from 'node:http'
import { makeSolidPng } from './png-fixture.js'

const FETCH_FORBIDDEN_PORTS = new Set([
  1, 7, 9, 11, 13, 15, 17, 19, 20, 21, 22, 23, 25, 37, 42, 43, 53, 69, 77, 79, 87, 95,
  101, 102, 103, 104, 109, 110, 111, 113, 115, 117, 119, 123, 135, 137, 139, 143, 161,
  179, 389, 427, 465, 512, 513, 514, 515, 526, 530, 531, 532, 540, 548, 554, 556, 563,
  587, 601, 636, 989, 990, 993, 995, 1719, 1720, 1723, 2049, 3659, 4045, 4190, 5060,
  5061, 6000, 6566, 6665, 6666, 6667, 6668, 6669, 6697, 10080,
])

export function isFetchForbiddenPort(port: number): boolean {
  return FETCH_FORBIDDEN_PORTS.has(port)
}

export async function listenSafeLoopback(server: http.Server): Promise<{ port: number; url: string }> {
  for (let attempt = 0; attempt < 8; attempt += 1) {
    await new Promise<void>((resolve, reject) => {
      server.once('error', reject)
      server.listen(0, '127.0.0.1', () => {
        server.removeListener('error', reject)
        resolve()
      })
    })
    const addr = server.address()
    if (addr && typeof addr === 'object' && !isFetchForbiddenPort(addr.port)) {
      return { port: addr.port, url: `http://127.0.0.1:${addr.port}` }
    }
    await closeHttpServer(server)
  }
  throw new Error('Failed to bind a fetch-safe loopback port after 8 attempts')
}

async function closeHttpServer(server: http.Server): Promise<void> {
  await new Promise<void>(resolve => {
    server.close(() => resolve())
    server.closeAllConnections?.()
  })
}

async function readBody(req: http.IncomingMessage): Promise<string> {
  const chunks: Buffer[] = []
  for await (const chunk of req) {
    chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk))
  }
  return Buffer.concat(chunks).toString('utf8')
}

function writeJson(res: http.ServerResponse, status: number, payload: unknown): void {
  res.writeHead(status, { 'content-type': 'application/json' })
  res.end(JSON.stringify(payload))
}

const OBJECT_INFO_FIXTURE = {
  CheckpointLoaderSimple: {
    input: { required: { ckpt_name: [['e2e-base.safetensors']] } },
    output: ['MODEL', 'CLIP', 'VAE'],
    output_name: ['MODEL', 'CLIP', 'VAE'],
    name: 'CheckpointLoaderSimple',
    display_name: 'Load Checkpoint',
    category: 'loaders',
  },
  CLIPTextEncode: {
    input: { required: { text: ['STRING', { multiline: true }], clip: ['CLIP'] } },
    output: ['CONDITIONING'],
    output_name: ['CONDITIONING'],
    name: 'CLIPTextEncode',
    display_name: 'CLIP Text Encode (Prompt)',
    category: 'conditioning',
  },
  EmptyLatentImage: {
    input: {
      required: {
        width: ['INT', { default: 512, min: 16, max: 4096, step: 8 }],
        height: ['INT', { default: 512, min: 16, max: 4096, step: 8 }],
        batch_size: ['INT', { default: 1, min: 1, max: 64 }],
      },
    },
    output: ['LATENT'],
    output_name: ['LATENT'],
    name: 'EmptyLatentImage',
    display_name: 'Empty Latent Image',
    category: 'latent',
  },
  KSampler: {
    input: {
      required: {
        model: ['MODEL'],
        seed: ['INT', { default: 0, min: 0, max: 0xffffffffffffffff }],
        steps: ['INT', { default: 20, min: 1, max: 100 }],
        cfg: ['FLOAT', { default: 7.0, min: 0.0, max: 30.0 }],
        sampler_name: [['euler', 'dpmpp_2m']],
        scheduler: [['normal', 'karras']],
        positive: ['CONDITIONING'],
        negative: ['CONDITIONING'],
        latent_image: ['LATENT'],
        denoise: ['FLOAT', { default: 1.0, min: 0.0, max: 1.0 }],
      },
    },
    output: ['LATENT'],
    output_name: ['LATENT'],
    name: 'KSampler',
    display_name: 'KSampler',
    category: 'sampling',
  },
  VAEDecode: {
    input: { required: { samples: ['LATENT'], vae: ['VAE'] } },
    output: ['IMAGE'],
    output_name: ['IMAGE'],
    name: 'VAEDecode',
    display_name: 'VAE Decode',
    category: 'latent',
  },
  SaveImage: {
    input: { required: { images: ['IMAGE'], filename_prefix: ['STRING', { default: 'ComfyUI' }] } },
    output: [],
    output_name: [],
    name: 'SaveImage',
    display_name: 'Save Image',
    category: 'image',
  },
}

const PALETTE: ReadonlyArray<readonly [number, number, number]> = [
  [52, 130, 210],
  [218, 92, 74],
  [76, 175, 118],
  [164, 98, 214],
  [224, 168, 56],
  [64, 184, 196],
]

export interface MockComfyPromptCall {
  promptId: string
  filename: string
  body: Record<string, unknown>
}

export interface MockComfyServer {
  url: string
  promptCalls: MockComfyPromptCall[]
  reset: () => void
  close: () => Promise<void>
}

export async function startMockComfyServer(): Promise<MockComfyServer> {
  let seq = 0
  const promptCalls: MockComfyPromptCall[] = []
  const history = new Map<string, Record<string, unknown>>()
  const imageBuffers = new Map<string, Buffer>()

  const server = http.createServer(async (req, res) => {
    try {
      const parsedUrl = new URL(req.url ?? '/', 'http://127.0.0.1')
      const pathname = parsedUrl.pathname

      if (req.method === 'GET' && pathname === '/system_stats') {
        writeJson(res, 200, {
          system: { os: 'e2e-mock', comfyui_version: '0.3.0', python_version: '3.12.0' },
          devices: [{ name: 'mock-gpu', type: 'cuda', vram_total: 8589934592, vram_free: 6442450944 }],
        })
        return
      }

      if (req.method === 'GET' && (pathname === '/object_info' || pathname.startsWith('/object_info/'))) {
        const nodeName = pathname.startsWith('/object_info/') ? decodeURIComponent(pathname.slice('/object_info/'.length)) : ''
        if (nodeName) {
          const schema = (OBJECT_INFO_FIXTURE as Record<string, unknown>)[nodeName]
          writeJson(res, 200, schema ? { [nodeName]: schema } : {})
        } else {
          writeJson(res, 200, OBJECT_INFO_FIXTURE)
        }
        return
      }

      if (req.method === 'GET' && pathname === '/queue') {
        writeJson(res, 200, { queue_running: [], queue_pending: [] })
        return
      }

      if (req.method === 'POST' && pathname === '/prompt') {
        const raw = await readBody(req)
        const body = raw ? (JSON.parse(raw) as Record<string, unknown>) : {}
        seq += 1
        const promptId = `e2e-prompt-${seq}`
        const filename = `e2e_${seq}.png`
        const [r, g, b] = PALETTE[(seq - 1) % PALETTE.length]!
        imageBuffers.set(filename, makeSolidPng(r, g, b, 128, 128))
        promptCalls.push({ promptId, filename, body })
        history.set(promptId, {
          prompt: [seq, promptId, body.prompt ?? {}, {}, ['7']],
          outputs: {
            '7': {
              images: [{ filename, subfolder: '', type: 'output' }],
            },
          },
          status: {
            status_str: 'success',
            completed: true,
            messages: [],
          },
        })
        writeJson(res, 200, { prompt_id: promptId, number: seq, node_errors: {} })
        return
      }

      if (req.method === 'GET' && pathname === '/history') {
        writeJson(res, 200, Object.fromEntries(history.entries()))
        return
      }

      if (req.method === 'GET' && pathname.startsWith('/history/')) {
        const promptId = decodeURIComponent(pathname.slice('/history/'.length))
        const entry = history.get(promptId)
        writeJson(res, 200, entry ? { [promptId]: entry } : {})
        return
      }

      if (req.method === 'GET' && pathname === '/view') {
        const filename = parsedUrl.searchParams.get('filename') ?? ''
        const buf = imageBuffers.get(filename)
        if (!buf) {
          writeJson(res, 404, { error: `Unknown image ${filename}` })
          return
        }
        res.writeHead(200, {
          'content-type': 'image/png',
          'content-length': String(buf.length),
        })
        res.end(buf)
        return
      }

      if (req.method === 'POST' && pathname === '/upload/image') {
        await readBody(req)
        writeJson(res, 200, { name: `uploaded_${Date.now()}.png`, subfolder: '', type: 'input' })
        return
      }

      if (req.method === 'POST' && pathname === '/interrupt') {
        await readBody(req)
        writeJson(res, 200, {})
        return
      }

      writeJson(res, 404, { error: `MockComfy unhandled ${req.method} ${pathname}` })
    } catch (err) {
      if (!res.headersSent) {
        writeJson(res, 500, { error: err instanceof Error ? err.message : String(err) })
      } else if (!res.writableEnded) {
        res.end()
      }
    }
  })

  const { url } = await listenSafeLoopback(server)
  return {
    url,
    promptCalls,
    reset() {
      promptCalls.length = 0
    },
    async close() {
      await closeHttpServer(server)
    },
  }
}

export interface RecordedLlmRequest {
  url: string
  body: {
    model?: string
    messages?: Array<{ role: string; content?: unknown; tool_calls?: unknown; tool_call_id?: string }>
    tools?: unknown[]
    [key: string]: unknown
  }
}

export interface GatedStreamHandle {
  started: Promise<void>
  release: () => void
}

type ScriptedLlmItem =
  | { kind: 'text'; text: string }
  | { kind: 'tool_call'; callId: string; name: string; args: Record<string, unknown> }
  | {
      kind: 'gated_text'
      initialChunk: string
      finalChunk: string
      onStarted: () => void
      gate: Promise<void>
      release: () => void
    }

export interface MockLlmServer {
  url: string
  requests: RecordedLlmRequest[]
  readonly unexpectedCalls: number
  readonly pendingCount: number
  enqueueText: (text: string) => void
  enqueueToolCall: (name: string, args: Record<string, unknown>, callId?: string) => void
  enqueueGatedText: (initialChunk: string, finalChunk: string) => GatedStreamHandle
  reset: () => void
  close: () => Promise<void>
}

export async function startMockLlmServer(): Promise<MockLlmServer> {
  const requests: RecordedLlmRequest[] = []
  const queue: ScriptedLlmItem[] = []
  const activeGateReleases = new Set<() => void>()
  let callCounter = 0
  let unexpectedCalls = 0

  const flushActiveGates = (): void => {
    for (const release of activeGateReleases) {
      release()
    }
    activeGateReleases.clear()
  }

  const writeSseUsageAndDone = (res: http.ServerResponse): void => {
    res.write(
      `data: ${JSON.stringify({
        choices: [{ delta: {}, finish_reason: 'stop' }],
        usage: { prompt_tokens: 120, completion_tokens: 32, total_tokens: 152 },
      })}\n\n`,
    )
    res.write('data: [DONE]\n\n')
    res.end()
  }

  const server = http.createServer(async (req, res) => {
    try {
      const pathname = new URL(req.url ?? '/', 'http://127.0.0.1').pathname

      if (req.method === 'GET' && (pathname === '/models' || pathname === '/v1/models')) {
        writeJson(res, 200, {
          object: 'list',
          data: [{ id: 'e2e-model', object: 'model', owned_by: 'e2e-mock' }],
        })
        return
      }

      if (req.method === 'POST' && (pathname === '/chat/completions' || pathname === '/v1/chat/completions')) {
        const raw = await readBody(req)
        const body = raw ? (JSON.parse(raw) as RecordedLlmRequest['body']) : {}
        requests.push({ url: pathname, body })

        const next = queue.shift()
        res.writeHead(200, {
          'content-type': 'text/event-stream; charset=utf-8',
          'cache-control': 'no-cache',
          connection: 'keep-alive',
        })

        if (!next) {
          unexpectedCalls += 1
          res.write(`data: ${JSON.stringify({ choices: [{ delta: { content: '__UNEXPECTED_LLM_CALL__' } }] })}\n\n`)
          writeSseUsageAndDone(res)
          return
        }

        if (next.kind === 'text') {
          res.write(`data: ${JSON.stringify({ choices: [{ delta: { content: next.text } }] })}\n\n`)
          writeSseUsageAndDone(res)
          return
        }

        if (next.kind === 'tool_call') {
          res.write(
            `data: ${JSON.stringify({
              choices: [{
                delta: {
                  tool_calls: [{
                    index: 0,
                    id: next.callId,
                    type: 'function',
                    function: {
                      name: next.name,
                      arguments: JSON.stringify(next.args),
                    },
                  }],
                },
              }],
            })}\n\n`,
          )
          res.write(
            `data: ${JSON.stringify({
              choices: [{ delta: {}, finish_reason: 'tool_calls' }],
              usage: { prompt_tokens: 100, completion_tokens: 24, total_tokens: 124 },
            })}\n\n`,
          )
          res.write('data: [DONE]\n\n')
          res.end()
          return
        }

        // gated_text: stream initial chunk, hold until released or response socket closes
        res.write(`data: ${JSON.stringify({ choices: [{ delta: { content: next.initialChunk } }] })}\n\n`)
        activeGateReleases.add(next.release)
        next.onStarted()

        let closed = false
        let resolveClose!: () => void
        const closedPromise = new Promise<void>(resolve => { resolveClose = resolve })
        const onResClose = (): void => {
          if (!res.writableEnded) closed = true
          resolveClose()
        }
        res.once('close', onResClose)
        try {
          await Promise.race([next.gate, closedPromise])
        } finally {
          res.removeListener('close', onResClose)
          activeGateReleases.delete(next.release)
        }

        if (!closed && !res.writableEnded) {
          if (next.finalChunk) {
            res.write(`data: ${JSON.stringify({ choices: [{ delta: { content: next.finalChunk } }] })}\n\n`)
          }
          writeSseUsageAndDone(res)
        }
        return
      }

      writeJson(res, 404, { error: `MockLlm unhandled ${req.method} ${pathname}` })
    } catch (err) {
      if (!res.headersSent) {
        writeJson(res, 500, { error: err instanceof Error ? err.message : String(err) })
      } else if (!res.writableEnded) {
        res.end()
      }
    }
  })

  const { url } = await listenSafeLoopback(server)
  return {
    url,
    requests,
    get unexpectedCalls() {
      return unexpectedCalls
    },
    get pendingCount() {
      return queue.length
    },
    enqueueText(text: string) {
      queue.push({ kind: 'text', text })
    },
    enqueueToolCall(name: string, args: Record<string, unknown>, callId?: string) {
      callCounter += 1
      queue.push({ kind: 'tool_call', callId: callId ?? `call_e2e_${callCounter}`, name, args })
    },
    enqueueGatedText(initialChunk: string, finalChunk: string): GatedStreamHandle {
      let resolveStarted!: () => void
      let resolveGate!: () => void
      const started = new Promise<void>(resolve => { resolveStarted = resolve })
      const gate = new Promise<void>(resolve => { resolveGate = resolve })
      queue.push({
        kind: 'gated_text',
        initialChunk,
        finalChunk,
        onStarted: resolveStarted,
        gate,
        release: resolveGate,
      })
      return {
        started,
        release: resolveGate,
      }
    },
    reset() {
      flushActiveGates()
      requests.length = 0
      queue.length = 0
      unexpectedCalls = 0
    },
    async close() {
      flushActiveGates()
      await closeHttpServer(server)
    },
  }
}
