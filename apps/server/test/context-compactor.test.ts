import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { test } from 'node:test'
import {
  computeNextCompactWatermark,
  projectHistoryForLlm,
} from '../src/agent/context-compactor.js'
import type { SequencedMessage } from '../src/agent/context-compactor.js'
import { prepareHistoryMaterialRefs } from '../src/agent/turn-input-resolver.js'
import { buildDeepSeekMessages } from '../src/llm/deepseek.adapter.js'
import { buildGeminiContents } from '../src/llm/gemini.adapter.js'
import type { MaterialsService } from '../src/materials/materials.service.js'

const CREATED = '2026-12-20T00:00:00.000Z'

function makeMsg(seq: number, id: string, role: SequencedMessage['role'], parts: SequencedMessage['parts']): SequencedMessage {
  return { seq, id, conversationId: 'c1', role, parts, createdAt: CREATED }
}

test('computeNextCompactWatermark ignores notice-only messages and stays 0 below threshold', () => {
  const rows: SequencedMessage[] = [
    makeMsg(1, 'u1', 'user', [{ type: 'text', text: 'turn 1' }]),
    makeMsg(2, 'a1', 'assistant', [{ type: 'text', text: 'ok 1' }]),
    makeMsg(3, 'n1', 'user', [{ type: 'notice', text: 'bg done 1' }]),
    makeMsg(4, 'r1', 'assistant', [{ type: 'text', text: 'reported 1' }]),
    makeMsg(5, 'n2', 'user', [{ type: 'notice', text: 'bg done 2' }]),
    makeMsg(6, 'r2', 'assistant', [{ type: 'text', text: 'reported 2' }]),
    makeMsg(7, 'u2', 'user', [{ type: 'text', text: 'turn 2' }]),
  ]
  // Only 2 real user turns exist (u1, u2), even though 4 rows have role === 'user'.
  assert.equal(computeNextCompactWatermark(rows, 0, { advanceReclaimableChars: 1 }), 0)

  // Adding u3 creates 3 real user turns, but without heavy payloads watermark stays 0.
  rows.push(makeMsg(8, 'a2', 'assistant', [{ type: 'text', text: 'ok 2' }]))
  rows.push(makeMsg(9, 'u3', 'user', [{ type: 'text', text: 'turn 3' }]))
  assert.equal(computeNextCompactWatermark(rows, 0), 0)

  // Adding a large tool result inside turn 1 pushes reclaimableChars over threshold and advances to seq 6.
  rows[1] = makeMsg(2, 'a1', 'tool', [{
    type: 'tool_result',
    callId: 'tc-big',
    name: 'comfyui_workflow',
    result: { ok: true, workflowId: 'flux_t2i', blob: 'x'.repeat(13_000) },
  }])
  assert.equal(computeNextCompactWatermark(rows, 0), 6)
})

test('computeNextCompactWatermark counts candidateMessageCount only in uncompacted range', () => {
  const rows: SequencedMessage[] = []
  let seq = 1
  for (let i = 0; i < 9; i += 1) {
    rows.push(makeMsg(seq++, `u-${i}`, 'user', [{ type: 'text', text: `u${i}` }]))
    rows.push(makeMsg(seq++, `a-${i}`, 'assistant', [{ type: 'text', text: `a${i}` }]))
  }
  // Watermark already covers seq <= 12; only 2 messages (13, 14) remain in candidate range.
  rows.push(makeMsg(seq++, 't-new', 'tool', [{
    type: 'tool_result',
    callId: 'tc-new',
    name: 'comfyui_workflow',
    result: { ok: true, blob: 'y'.repeat(1500) },
  }]))
  rows.push(makeMsg(seq++, 'u-last', 'user', [{ type: 'text', text: 'latest' }]))
  // Because rangeRows.length < 16 and reclaimable < 12000, watermark must NOT advance.
  assert.equal(computeNextCompactWatermark(rows, 12), 12)
})

test('projectHistoryForLlm folds large tool_results deterministically without mutating source rows', () => {
  const bigPayload = { ok: true, promptId: 'p-123', workflowId: 'flux', blob: 'z'.repeat(2000) }
  const smallPayload = { ok: true, note: 'small' }
  const rows: SequencedMessage[] = [
    makeMsg(1, 't-big', 'tool', [{ type: 'tool_result', callId: 'c1', name: 'comfyui_workflow', result: bigPayload }]),
    makeMsg(2, 't-small', 'tool', [{ type: 'tool_result', callId: 'c2', name: 'comfyui_runs', result: smallPayload }]),
    makeMsg(3, 't-recent', 'tool', [{ type: 'tool_result', callId: 'c3', name: 'comfyui_workflow', result: bigPayload }]),
  ]

  const { history, compactedMessageIds } = projectHistoryForLlm(rows, 2)
  assert.deepEqual([...compactedMessageIds], ['t-big', 't-small'])

  const folded = (history[0]!.parts[0] as { result: Record<string, unknown> }).result
  assert.equal(folded._compacted, true)
  assert.equal(folded.tool, 'comfyui_workflow')
  assert.equal(folded.ok, true)
  assert.equal(folded.promptId, 'p-123')
  assert.equal(folded.workflowId, 'flux')
  assert.equal(folded.blob, undefined)

  // Small result stays intact; recent result stays intact; original row untouched
  assert.deepEqual((history[1]!.parts[0] as { result: unknown }).result, smallPayload)
  assert.deepEqual((history[2]!.parts[0] as { result: unknown }).result, bigPayload)
  assert.deepEqual((rows[0]!.parts[0] as { result: unknown }).result, bigPayload)
})

test('Gemini strips inlineData for compacted messages even when a recent turn shares the same personal material', () => {
  const tmpFile = path.join(os.tmpdir(), `atelier-compact-${Date.now()}.png`)
  fs.writeFileSync(tmpFile, Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))
  try {
    const sharedMatPart = {
      type: 'material_ref' as const,
      ref: 'personal:hero',
      packId: 'personal',
      packName: '我的素材库',
      kind: 'entry' as const,
      name: 'Hero',
      slot: 'front',
      hasImage: true,
    }
    const rawHistory: SequencedMessage[] = [
      makeMsg(1, 'm-old', 'user', [
        { type: 'image', path: tmpFile, name: 'ref.png', mime: 'image/png' },
        {
          type: 'asset_ref',
          assetId: 'a1',
          path: tmpFile,
          name: 'asset.png',
          mime: 'image/png',
          kind: 'image',
          width: 64,
          height: 64,
        },
        sharedMatPart,
      ]),
      makeMsg(2, 'm-model', 'assistant', [
        { type: 'reasoning', text: 'thinking', thoughtSignature: 'sig-keep-me' },
        { type: 'text', text: 'done' },
      ]),
      makeMsg(3, 'm-new', 'user', [sharedMatPart]),
    ]

    const { history, compactedMessageIds } = projectHistoryForLlm(rawHistory, 1)
    let readCalls = 0
    const fakeMaterials = {
      hasPersonalEntry: () => true,
      resolveAuthorizedPersonalImage: () => {
        readCalls += 1
        return { mimeType: 'image/png', data: 'QUJD' }
      },
    } as unknown as MaterialsService

    const { history: matHistory, resolvedMaterialImages } = prepareHistoryMaterialRefs(
      history,
      fakeMaterials,
      compactedMessageIds,
    )
    assert.equal(readCalls, 1) // Only read once for m-new, NOT for compacted m-old

    const contents = buildGeminiContents(matHistory, resolvedMaterialImages, compactedMessageIds)
    const oldParts = contents[0]?.parts ?? []
    const modelParts = contents[1]?.parts ?? []
    const newParts = contents[2]?.parts ?? []

    // Old compacted message must have ZERO inlineData (even though resolvedMaterialImages holds personal:hero#front)
    assert.equal(oldParts.some(p => 'inlineData' in p), false)
    // Gemini thoughtSignature must stay intact
    assert.equal((modelParts[0] as { thoughtSignature?: string }).thoughtSignature, 'sig-keep-me')
    // Recent message still receives inlineData
    assert.equal(newParts.some(p => 'inlineData' in p), true)
  } finally {
    try { fs.unlinkSync(tmpFile) } catch { /* ignore */ }
  }
})

test('DeepSeek omits reasoning_content from completed prior turns while keeping active tool-loop reasoning', () => {
  const history = [
    {
      id: 'u1', conversationId: 'c1', role: 'user' as const, createdAt: CREATED,
      parts: [{ type: 'text' as const, text: 'turn 1' }],
    },
    {
      id: 'a1', conversationId: 'c1', role: 'assistant' as const, createdAt: CREATED,
      parts: [{ type: 'reasoning' as const, text: 'old thought' }, { type: 'text' as const, text: 'old answer' }],
    },
    {
      id: 'u2', conversationId: 'c1', role: 'user' as const, createdAt: CREATED,
      parts: [{ type: 'text' as const, text: 'turn 2' }],
    },
    {
      id: 'a2', conversationId: 'c1', role: 'assistant' as const, createdAt: CREATED,
      parts: [
        { type: 'reasoning' as const, text: 'active thought' },
        { type: 'tool_call' as const, callId: 'tc1', name: 'comfyui_runs', args: {} },
      ],
    },
  ]

  const ds = buildDeepSeekMessages('sys', history)
  const oldAssistant = ds.find(m => m.role === 'assistant' && m.content === 'old answer')
  const activeAssistant = ds.find(m => m.role === 'assistant' && m.tool_calls?.length === 1)
  assert.equal(oldAssistant?.reasoning_content, undefined)
  assert.equal(activeAssistant?.reasoning_content, 'active thought')
})

test('buildDeepSeekMessages strips image_url for compactedMessageIds while keeping recent user images', () => {
  const inlineImageMap = new Map([
    ['/tmp/old.png', { mimeType: 'image/webp', data: 'T0xE' }],
    ['/tmp/new.png', { mimeType: 'image/webp', data: 'TkVX' }],
  ])
  const history = [
    {
      id: 'u-old',
      conversationId: 'c1',
      role: 'user' as const,
      createdAt: CREATED,
      parts: [
        { type: 'image' as const, path: '/tmp/old.png', mime: 'image/png', name: 'old.png' },
        { type: 'text' as const, text: '看旧图' },
      ],
    },
    {
      id: 'a-old',
      conversationId: 'c1',
      role: 'assistant' as const,
      createdAt: CREATED,
      parts: [{ type: 'text' as const, text: '收到' }],
    },
    {
      id: 'u-new',
      conversationId: 'c1',
      role: 'user' as const,
      createdAt: CREATED,
      parts: [
        { type: 'image' as const, path: '/tmp/new.png', mime: 'image/png', name: 'new.png' },
        { type: 'text' as const, text: '看新图' },
      ],
    },
  ]

  const ds = buildDeepSeekMessages('sys', history, {
    inlineImageMap,
    compactedMessageIds: new Set(['u-old']),
  })
  const oldUser = ds[1]
  const newUser = ds[3]
  assert.equal(typeof oldUser?.content, 'string')
  assert.equal(Array.isArray(newUser?.content), true)
  const parts = newUser!.content as Array<{ type: string; image_url?: { url: string } }>
  assert.equal(parts.some(p => p.type === 'image_url' && p.image_url?.url.startsWith('data:image/webp;base64,')), true)
})
