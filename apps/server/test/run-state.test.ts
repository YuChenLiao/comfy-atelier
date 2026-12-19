import assert from 'node:assert/strict'
import { test } from 'node:test'
import type { RunState } from '@atelier/shared'
import { canApplyRunState, isRunSubmissionCall, TERMINAL_RUN_STATES } from '../src/workbench/run-state.js'

const ALL_STATES: RunState[] = ['queued', 'running', 'done', 'failed', 'cancelled', 'unknown']

test('TERMINAL_RUN_STATES contains done, failed, cancelled only', () => {
  assert.deepEqual([...TERMINAL_RUN_STATES].sort(), ['cancelled', 'done', 'failed'])
})

test('canApplyRunState enforces monotonic state transitions across all 6x6 combinations', () => {
  const expected: Record<RunState, Record<RunState, boolean>> = {
    queued:    { queued: true,  running: true,  done: true,  failed: true,  cancelled: true,  unknown: true },
    running:   { queued: false, running: true,  done: true,  failed: true,  cancelled: true,  unknown: true },
    unknown:   { queued: true,  running: true,  done: true,  failed: true,  cancelled: true,  unknown: true },
    done:      { queued: false, running: false, done: true,  failed: false, cancelled: false, unknown: false },
    failed:    { queued: false, running: false, done: false, failed: true,  cancelled: false, unknown: false },
    cancelled: { queued: false, running: false, done: true,  failed: false, cancelled: true,  unknown: false },
  }

  for (const current of ALL_STATES) {
    for (const next of ALL_STATES) {
      assert.equal(
        canApplyRunState(current, next),
        expected[current][next],
        `canApplyRunState(${current} -> ${next}) should be ${expected[current][next]}`,
      )
    }
  }
})

test('isRunSubmissionCall distinguishes new submissions from comfyui_run resume polls', () => {
  assert.equal(isRunSubmissionCall('comfyui_run', { workflow: { id: 'wf1' } }), true)
  assert.equal(isRunSubmissionCall('comfyui_run', { promptId: '   ', workflow: { id: 'wf1' } }), true)
  assert.equal(isRunSubmissionCall('comfyui_run', { promptId: 'pid-123' }), false)
  assert.equal(isRunSubmissionCall('comfyui_run', { promptId: 'pid-123', wait: false }), false)
  assert.equal(isRunSubmissionCall('comfyui_rerun', { promptId: 'pid-123' }), true)
  assert.equal(isRunSubmissionCall('comfyui_run_batch', { runs: [] }), true)
  assert.equal(isRunSubmissionCall('comfyui_runs', {}), false)
})
