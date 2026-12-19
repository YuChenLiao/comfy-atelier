import assert from 'node:assert/strict'
import { test } from 'node:test'
import type { GenerationRunDto } from '@atelier/shared'
import { nextPollDelayMs, RUN_POLL_STOP_STATES, shouldAutoPollInitial } from '../src/features/runs/run-poll-policy.ts'

test('RUN_POLL_STOP_STATES includes unknown as well as terminal states', () => {
  assert.equal(RUN_POLL_STOP_STATES.has('done'), true)
  assert.equal(RUN_POLL_STOP_STATES.has('failed'), true)
  assert.equal(RUN_POLL_STOP_STATES.has('cancelled'), true)
  assert.equal(RUN_POLL_STOP_STATES.has('unknown'), true)
  assert.equal(RUN_POLL_STOP_STATES.has('queued'), false)
  assert.equal(RUN_POLL_STOP_STATES.has('running'), false)
})

test('nextPollDelayMs backs off exponentially and caps with null', () => {
  assert.equal(nextPollDelayMs(0), 1500)
  assert.equal(nextPollDelayMs(1), 2000)
  assert.equal(nextPollDelayMs(2), 4000)
  assert.equal(nextPollDelayMs(3), 8000)
  assert.equal(nextPollDelayMs(4), 15000)
  assert.equal(nextPollDelayMs(5), null)
  assert.equal(nextPollDelayMs(10), null)
})

test('shouldAutoPollInitial skips failed, cancelled, unknown, and done-with-artifacts', () => {
  const base: GenerationRunDto = {
    promptId: 'p1',
    conversationId: 'c1',
    messageId: null,
    toolCallId: null,
    workflowId: 'wf',
    workflowHash: null,
    state: 'queued',
    vars: {},
    artifacts: [],
    starred: false,
    error: null,
    submittedAt: '2026-01-01T00:00:00.000Z',
    finishedAt: null,
  }
  assert.equal(shouldAutoPollInitial(undefined), true)
  assert.equal(shouldAutoPollInitial({ ...base, state: 'queued' }), true)
  assert.equal(shouldAutoPollInitial({ ...base, state: 'running' }), true)
  assert.equal(shouldAutoPollInitial({ ...base, state: 'done', artifacts: [] }), true)
  assert.equal(shouldAutoPollInitial({ ...base, state: 'done', artifacts: [{ path: '/a.png' }] }), false)
  assert.equal(shouldAutoPollInitial({ ...base, state: 'failed' }), false)
  assert.equal(shouldAutoPollInitial({ ...base, state: 'cancelled' }), false)
  assert.equal(shouldAutoPollInitial({ ...base, state: 'unknown' }), false)
})
