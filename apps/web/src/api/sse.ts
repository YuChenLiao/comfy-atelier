import type { AtelierSseEvent, ChatRequestInput, RegenerateTurnInput } from '@atelier/shared'

export class StreamInterruptedError extends Error {
  constructor(message = '流式响应提前中断，未收到回合结束信号') {
    super(message)
    this.name = 'StreamInterruptedError'
  }
}

async function readSseTurnStream(
  url: string,
  payload: unknown,
  onEvent: (event: AtelierSseEvent) => void,
  signal: AbortSignal,
): Promise<void> {
  const res = await fetch(url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload),
    signal,
  })
  if (!res.ok || !res.body) {
    const text = await res.text().catch(() => '')
    throw new Error(text || `流式请求失败 (HTTP ${res.status})`)
  }

  const reader = res.body.getReader()
  const decoder = new TextDecoder()
  let buffer = ''
  let sawTurnEnd = false

  const emitChunk = (chunk: string): void => {
    const lines = chunk.split(/\r?\n/)
    for (const line of lines) {
      if (!line.startsWith('data:')) continue
      const raw = line.slice(5).trim()
      if (!raw) continue
      try {
        const parsed = JSON.parse(raw) as AtelierSseEvent
        if (parsed.type === 'turn_end') sawTurnEnd = true
        onEvent(parsed)
      } catch {
        // ignore malformed SSE frame
      }
    }
  }

  while (true) {
    const { value, done } = await reader.read()
    if (done) break
    buffer += decoder.decode(value, { stream: true })
    const chunks = buffer.split(/\r?\n\r?\n/)
    buffer = chunks.pop() ?? ''

    for (const chunk of chunks) {
      emitChunk(chunk)
    }
  }

  buffer += decoder.decode()
  if (buffer.trim() !== '') {
    for (const chunk of buffer.split(/\r?\n\r?\n/)) {
      emitChunk(chunk)
    }
  }

  if (!sawTurnEnd && !signal.aborted) {
    throw new StreamInterruptedError()
  }
}

export function streamChatTurn(
  conversationId: string,
  input: ChatRequestInput,
  onEvent: (event: AtelierSseEvent) => void,
  signal: AbortSignal,
): Promise<void> {
  return readSseTurnStream(
    `/api/conversations/${encodeURIComponent(conversationId)}/chat`,
    input,
    onEvent,
    signal,
  )
}

export function streamRegenerateTurn(
  conversationId: string,
  input: RegenerateTurnInput,
  onEvent: (event: AtelierSseEvent) => void,
  signal: AbortSignal,
): Promise<void> {
  return readSseTurnStream(
    `/api/conversations/${encodeURIComponent(conversationId)}/regenerate`,
    input,
    onEvent,
    signal,
  )
}
