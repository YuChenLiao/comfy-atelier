import { afterEach, describe, expect, it, vi } from 'vitest'
import { ApiError, requestJson } from './http.js'

afterEach(() => {
  vi.restoreAllMocks()
})

describe('requestJson & ApiError', () => {
  it('returns parsed JSON on 2xx responses', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(
      new Response(JSON.stringify({ ok: true, count: 2 }), { status: 200 }),
    ))
    const res = await requestJson<{ ok: boolean; count: number }>('/api/demo')
    expect(res).toEqual({ ok: true, count: 2 })
  })

  it('unwraps NestJS JSON { message } string into ApiError with status and data', async () => {
    const payload = { statusCode: 400, message: '字段 id 必须是合法 UUID', error: 'Bad Request' }
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(
      new Response(JSON.stringify(payload), { status: 400 }),
    ))

    await expect(requestJson('/api/conversations/bad')).rejects.toMatchObject({
      name: 'ApiError',
      status: 400,
      message: '字段 id 必须是合法 UUID',
      data: payload,
    })
  })

  it('joins NestJS validation { message: string[] } into ApiError', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(
      new Response(JSON.stringify({ message: ['field A required', 'field B invalid'] }), { status: 422 }),
    ))

    try {
      await requestJson('/api/validate')
      expect.unreachable()
    } catch (err) {
      expect(err).toBeInstanceOf(ApiError)
      expect((err as ApiError).status).toBe(422)
      expect((err as ApiError).message).toBe('field A required; field B invalid')
    }
  })

  it('falls back to { error } or plain text when message is absent', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(
      new Response(JSON.stringify({ error: 'already-exists', workflowId: 'wf_1' }), { status: 409 }),
    ))

    await expect(requestJson('/api/workflows/import')).rejects.toMatchObject({
      status: 409,
      message: 'already-exists',
      data: { error: 'already-exists', workflowId: 'wf_1' },
    })
  })
})
