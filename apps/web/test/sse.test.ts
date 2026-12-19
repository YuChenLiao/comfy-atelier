import assert from 'node:assert/strict'
import { afterEach, test } from 'node:test'
import type { AtelierSseEvent } from '@atelier/shared'
import { streamChatTurn } from '../src/api/sse.ts'

const originalFetch = globalThis.fetch

afterEach(() => {
  globalThis.fetch = originalFetch
})

function mockSseFetch(chunks: Uint8Array[]): void {
  globalThis.fetch = (async () => {
    const stream = new ReadableStream<Uint8Array>({
      start(controller) {
        for (const chunk of chunks) {
          controller.enqueue(chunk)
        }
        controller.close()
      },
    })
    return new Response(stream, {
      status: 200,
      headers: { 'content-type': 'text/event-stream; charset=utf-8' },
    })
  }) as typeof fetch
}

test('streamChatTurn reassembles events split across chunks and UTF-8 byte boundaries', async () => {
  const enc = new TextEncoder()
  const full = enc.encode(
    `data: ${JSON.stringify({ type: 'text_delta', messageId: 'm1', delta: '你好世界' })}\n\n`
    + `data: ${JSON.stringify({ type: 'turn_end', conversationId: 'c1' })}\n\n`,
  )
  // Split right inside the multi-byte UTF-8 sequence and mid-frame
  const chunks = [full.subarray(0, 48), full.subarray(48, 53), full.subarray(53)]
  mockSseFetch(chunks)

  const events: AtelierSseEvent[] = []
  await streamChatTurn('c1', { text: 'hi' }, ev => events.push(ev), new AbortController().signal)

  assert.equal(events.length, 2)
  assert.deepEqual(events[0], { type: 'text_delta', messageId: 'm1', delta: '你好世界' })
  assert.deepEqual(events[1], { type: 'turn_end', conversationId: 'c1' })
})

test('streamChatTurn parses a final frame without trailing blank line', async () => {
  const enc = new TextEncoder()
  mockSseFetch([
    enc.encode(`data: ${JSON.stringify({ type: 'text_delta', messageId: 'm1', delta: 'ok' })}\n\n`),
    enc.encode(`data: ${JSON.stringify({ type: 'turn_end', conversationId: 'c1' })}`),
  ])

  const events: AtelierSseEvent[] = []
  await streamChatTurn('c1', { text: 'hi' }, ev => events.push(ev), new AbortController().signal)

  assert.equal(events.length, 2)
  assert.equal(events[1]?.type, 'turn_end')
})

test('streamChatTurn rejects with StreamInterruptedError when stream ends without turn_end', async () => {
  const enc = new TextEncoder()
  mockSseFetch([
    enc.encode(`data: ${JSON.stringify({ type: 'text_delta', messageId: 'm1', delta: 'partial' })}\n\n`),
  ])

  const events: AtelierSseEvent[] = []
  await assert.rejects(
    () => streamChatTurn('c1', { text: 'hi' }, ev => events.push(ev), new AbortController().signal),
    (err: unknown) => err instanceof Error && err.name === 'StreamInterruptedError',
  )
  assert.equal(events.length, 1)
})
