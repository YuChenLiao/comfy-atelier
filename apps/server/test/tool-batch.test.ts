import assert from 'node:assert/strict'
import { test } from 'node:test'
import { buildCancelledToolResults } from '../src/agent/tool-batch.js'

test('buildCancelledToolResults returns cancelled results for unhandled calls in original order', () => {
  const calls = [
    { callId: 'c1', name: 'tool_a' },
    { callId: 'c2', name: 'tool_b' },
    { callId: 'c3', name: 'tool_c' },
  ]
  const handled = new Set(['c1'])
  const results = buildCancelledToolResults(calls, handled, 'turn aborted')
  assert.equal(results.length, 2)
  assert.deepEqual(results, [
    {
      type: 'tool_result',
      callId: 'c2',
      name: 'tool_b',
      isError: true,
      result: { ok: false, code: 'cancelled', message: 'turn aborted' },
    },
    {
      type: 'tool_result',
      callId: 'c3',
      name: 'tool_c',
      isError: true,
      result: { ok: false, code: 'cancelled', message: 'turn aborted' },
    },
  ])
})

test('buildCancelledToolResults returns empty array when all calls are already handled', () => {
  const calls = [
    { callId: 'c1', name: 'tool_a' },
    { callId: 'c2', name: 'tool_b' },
  ]
  const handled = new Set(['c1', 'c2'])
  assert.deepEqual(buildCancelledToolResults(calls, handled, 'turn aborted'), [])
})
