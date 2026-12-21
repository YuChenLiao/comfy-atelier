import { describe, expect, it } from 'vitest'
import type { RunStatusDto, ToolResultPart } from '@atelier/shared'
import { computeBatchVarDiffs, inferMediaKind, parseBatchToolResult } from './batch-grid.js'

describe('batch-grid parser & diff engine', () => {
  it('detects 2D X/Y grid in row-major order and separates shared vs varying params', () => {
    const part: ToolResultPart = {
      type: 'tool_result',
      callId: 'c-2d',
      name: 'comfyui_run_batch',
      promptIds: ['p0', 'p1', 'p2', 'p3'],
      result: {
        ok: true,
        submitted: 4,
        failed: 0,
        results: [
          { index: 0, ok: true, promptId: 'p0', workflowId: 't2i', effectiveVars: { prompt: 'sakura', cfg: 5, sampler_name: 'euler', seed: 101 } },
          { index: 1, ok: true, promptId: 'p1', workflowId: 't2i', effectiveVars: { prompt: 'sakura', cfg: 5, sampler_name: 'dpmpp_2m', seed: 102 } },
          { index: 2, ok: true, promptId: 'p2', workflowId: 't2i', effectiveVars: { prompt: 'sakura', cfg: 7, sampler_name: 'euler', seed: 103 } },
          { index: 3, ok: true, promptId: 'p3', workflowId: 't2i', effectiveVars: { prompt: 'sakura', cfg: 7, sampler_name: 'dpmpp_2m', seed: 104 } },
        ],
      },
    }
    const args = {
      workflow: { id: 't2i' },
      vars: { prompt: 'sakura' },
      grid: { cfg: [5, 7], sampler_name: ['euler', 'dpmpp_2m'] },
    }

    const parsed = parseBatchToolResult(part, args)
    expect(parsed).not.toBeNull()
    expect(parsed!.matrix).not.toBeNull()
    expect(parsed!.matrix!.rowKey).toBe('cfg')
    expect(parsed!.matrix!.colKey).toBe('sampler_name')
    expect(parsed!.matrix!.rowValues).toEqual(['5', '7'])
    expect(parsed!.matrix!.colValues).toEqual(['euler', 'dpmpp_2m'])
    expect(parsed!.matrix!.gridIndexAt(1, 0)).toBe(2)

    const diffs = computeBatchVarDiffs(parsed!.slots, new Map<string, RunStatusDto>(), parsed!.gridKeys)
    expect(diffs.uniformWorkflowId).toBe('t2i')
    expect(diffs.sharedVars).toEqual({ prompt: 'sakura' })
    const slot0Chips = diffs.diffChipsByIndex.get(0) ?? []
    expect(slot0Chips.map(c => c.key)).toEqual(['cfg', 'sampler_name', 'seed'])
  })

  it('gives runs[] precedence over grid and disables 2D matrix when both are passed', () => {
    const part: ToolResultPart = {
      type: 'tool_result',
      callId: 'c-both',
      name: 'comfyui_run_batch',
      promptIds: ['p0', 'p1', 'p2', 'p3'],
      result: {
        ok: true,
        results: [0, 1, 2, 3].map(i => ({ index: i, ok: true, promptId: `p${i}`, effectiveVars: { seed: i } })),
      },
    }
    const parsed = parseBatchToolResult(part, {
      runs: [{ vars: { seed: 0 } }, { vars: { seed: 1 } }, { vars: { seed: 2 } }, { vars: { seed: 3 } }],
      grid: { cfg: [5, 7], steps: [20, 30] },
    })
    expect(parsed).not.toBeNull()
    expect(parsed!.matrix).toBeNull()
  })

  it('falls back to flat grid for 3D grids and keeps all varying keys in diff chips', () => {
    const part: ToolResultPart = {
      type: 'tool_result',
      callId: 'c-3d',
      name: 'comfyui_run_batch',
      promptIds: ['p0', 'p1', 'p2', 'p3', 'p4', 'p5', 'p6', 'p7'],
      result: {
        ok: true,
        results: Array.from({ length: 8 }, (_, i) => ({
          index: i,
          ok: true,
          promptId: `p${i}`,
          effectiveVars: { a: i >> 2, b: (i >> 1) & 1, c: i & 1 },
        })),
      },
    }
    const parsed = parseBatchToolResult(part, { grid: { a: [0, 1], b: [0, 1], c: [0, 1] } })
    expect(parsed).not.toBeNull()
    expect(parsed!.matrix).toBeNull()
    const diffs = computeBatchVarDiffs(parsed!.slots, new Map(), parsed!.gridKeys)
    expect((diffs.diffChipsByIndex.get(0) ?? []).map(c => c.key)).toEqual(['a', 'b', 'c'])
  })

  it('handles aborted batch with sparse index values without misaligning matrix', () => {
    const part: ToolResultPart = {
      type: 'tool_result',
      callId: 'c-abort',
      name: 'comfyui_run_batch',
      promptIds: ['p0', 'p2'],
      result: {
        ok: true,
        aborted: true,
        submitted: 2,
        failed: 0,
        results: [
          { index: 2, ok: true, promptId: 'p2', effectiveVars: { cfg: 7 } },
          { index: 0, ok: true, promptId: 'p0', effectiveVars: { cfg: 5 } },
        ],
      },
    }
    const parsed = parseBatchToolResult(part, { grid: { cfg: [5, 7], steps: [20, 30] } })
    expect(parsed).not.toBeNull()
    expect(parsed!.aborted).toBe(true)
    expect(parsed!.matrix).toBeNull()
    expect(parsed!.totalExpected).toBe(4)
    expect(parsed!.slots.map(s => s.index)).toEqual([0, 2])
  })

  it('parses all-failed batches (0 promptIds) and reconstructs intended vars for failed cells', () => {
    const part: ToolResultPart = {
      type: 'tool_result',
      callId: 'c-fail',
      name: 'comfyui_run_batch',
      isError: true,
      result: {
        ok: false,
        submitted: 0,
        failed: 2,
        results: [
          { index: 0, ok: false, error: 'VRAM OOM' },
          { index: 1, ok: false, error: 'Missing LoRA' },
        ],
      },
    }
    const parsed = parseBatchToolResult(part, {
      workflow: { id: 'sdxl' },
      vars: { prompt: 'cyberpunk' },
      runs: [{ vars: { cfg: 5 } }, { vars: { cfg: 9 } }],
    })
    expect(parsed).not.toBeNull()
    expect(parsed!.consumedPromptIds).toEqual([])
    expect(parsed!.slots[0]?.vars).toEqual({ prompt: 'cyberpunk', cfg: 5 })
    expect(parsed!.slots[1]?.vars).toEqual({ prompt: 'cyberpunk', cfg: 9 })
    expect(parsed!.slots[0]?.error).toBe('VRAM OOM')
  })

  it('tracks mixed workflows, truncates long prompt diffs, and reconciles orphan promptIds', () => {
    const longPromptA = 'masterpiece, ultra detailed anime portrait in golden hour lighting with cherry blossoms'
    const longPromptB = 'cinematic rain neon street with cyberpunk reflections and wet asphalt at midnight'
    const part: ToolResultPart = {
      type: 'tool_result',
      callId: 'c-mix',
      name: 'comfyui_run_batch',
      promptIds: ['p0', 'p1-post-err'],
      result: {
        ok: true,
        submitted: 1,
        failed: 1,
        results: [
          { index: 0, ok: true, promptId: 'p0', workflowId: 'wf-a', effectiveVars: { prompt: longPromptA } },
          { index: 1, ok: false, workflowId: 'wf-b', error: 'wait timeout' },
        ],
      },
    }
    const parsed = parseBatchToolResult(part, {
      runs: [
        { workflow: { id: 'wf-a' }, vars: { prompt: longPromptA } },
        { workflow: { id: 'wf-b' }, vars: { prompt: longPromptB } },
      ],
    })
    expect(parsed).not.toBeNull()
    expect(parsed!.consumedPromptIds).toEqual(['p0', 'p1-post-err'])
    expect(parsed!.slots[1]?.promptId).toBe('p1-post-err')

    const diffs = computeBatchVarDiffs(parsed!.slots, new Map())
    expect(diffs.uniformWorkflowId).toBeNull()
    const slot0Chips = diffs.diffChipsByIndex.get(0) ?? []
    const promptChip = slot0Chips.find(c => c.key === 'prompt')
    expect(slot0Chips.some(c => c.key === 'workflow' && c.value === 'wf-a')).toBe(true)
    expect(promptChip).toBeDefined()
    expect(promptChip!.value.length).toBeLessThanOrEqual(28)
    expect(promptChip!.fullValue).toBe(longPromptA)
  })

  it('returns null for single-slot batches and pre-validation errors without results[]', () => {
    expect(
      parseBatchToolResult({
        type: 'tool_result',
        callId: 'c-1',
        name: 'comfyui_run_batch',
        promptIds: ['p0'],
        result: { ok: true, results: [{ index: 0, ok: true, promptId: 'p0' }] },
      }),
    ).toBeNull()

    expect(
      parseBatchToolResult({
        type: 'tool_result',
        callId: 'c-err',
        name: 'comfyui_run_batch',
        isError: true,
        result: { ok: false, error: '一次最多提交 20 条' },
      }),
    ).toBeNull()

    expect(inferMediaKind({ path: '/out/clip.mp4' })).toBe('video')
    expect(inferMediaKind({ path: '/out/bgm.wav' })).toBe('audio')
    expect(inferMediaKind({ path: '/out/img.png' })).toBe('image')
  })

  it('does not misbind orphan promptId when multiple failed slots lack promptId, and ignores missing defaults on failed slots in diffs', () => {
    const part: ToolResultPart = {
      type: 'tool_result',
      callId: 'c-multi-fail',
      name: 'comfyui_run_batch',
      promptIds: ['p0', 'p1', 'p3-orphan'],
      result: {
        ok: true,
        submitted: 2,
        failed: 2,
        results: [
          { index: 0, ok: true, promptId: 'p0', workflowId: 't2i', effectiveVars: { prompt: 'cat', cfg: 5, steps: 20, scheduler: 'normal' } },
          { index: 1, ok: true, promptId: 'p1', workflowId: 't2i', effectiveVars: { prompt: 'cat', cfg: 7, steps: 20, scheduler: 'normal' } },
          { index: 2, ok: false, error: 'pre-submit invalid' },
          { index: 3, ok: false, error: 'post-submit wait timeout' },
        ],
      },
    }
    const parsed = parseBatchToolResult(part, {
      vars: { prompt: 'cat' },
      runs: [{ vars: { cfg: 5 } }, { vars: { cfg: 7 } }, { vars: { cfg: 9 } }, { vars: { cfg: 11 } }],
    })
    expect(parsed).not.toBeNull()
    // Ambiguous 2 failed slots without promptId -> p3-orphan appended rather than misbound to slot 2
    expect(parsed!.slots.find(s => s.index === 2)?.promptId).toBeUndefined()
    expect(parsed!.consumedPromptIds).toContain('p3-orphan')

    // Missing workflow defaults (steps, scheduler) on failed slots must NOT eject them from sharedVars
    const diffs = computeBatchVarDiffs(parsed!.slots.slice(0, 4), new Map())
    expect(diffs.sharedVars).toEqual({ prompt: 'cat', steps: 20, scheduler: 'normal' })
    expect((diffs.diffChipsByIndex.get(0) ?? []).map(c => c.key)).toEqual(['cfg'])
  })
})
