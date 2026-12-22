import { describe, expect, it, vi } from 'vitest'
import { hasActiveMaskCommands, normalizeDragRect, renderMaskCommandsToCtx } from './mask-canvas-utils.js'
import type { MaskCommand } from './mask-canvas-utils.js'

describe('mask-canvas-utils', () => {
  it('normalizes drag rects, clamps to [0,1], and rejects tiny accidental clicks', () => {
    expect(normalizeDragRect({ x: 0.5, y: 0.5 }, { x: 0.502, y: 0.502 })).toBeNull()
    expect(normalizeDragRect({ x: 0.8, y: 0.9 }, { x: -0.2, y: 0.1 })).toEqual({
      x: 0,
      y: 0.1,
      w: 0.8,
      h: 0.8,
    })
    const edge = normalizeDragRect({ x: 0.00005, y: 0.00005 }, { x: 1, y: 1 })
    expect(edge).not.toBeNull()
    expect(edge!.x + edge!.w).toBeLessThanOrEqual(1)
    expect(edge!.y + edge!.h).toBeLessThanOrEqual(1)
  })

  it('detects active mask commands accurately', () => {
    expect(hasActiveMaskCommands([])).toBe(false)
    expect(hasActiveMaskCommands([{ kind: 'stroke', mode: 'eraser', radiusRatio: 0.05, points: [{ x: 0.5, y: 0.5 }] }])).toBe(false)
    expect(hasActiveMaskCommands([{ kind: 'stroke', mode: 'brush', radiusRatio: 0.05, points: [{ x: 0.5, y: 0.5 }] }])).toBe(true)
    expect(hasActiveMaskCommands([{ kind: 'fill_boxes', boxes: [{ x: 0.1, y: 0.1, w: 0.2, h: 0.2 }] }])).toBe(true)
    expect(hasActiveMaskCommands([{ kind: 'invert' }])).toBe(true)
  })

  it('replays brush, xor invert, eraser, and fill_boxes commands in exact order onto CanvasRenderingContext2D', () => {
    const ops: string[] = []
    const ctx = {
      globalCompositeOperation: 'source-over',
      fillStyle: '',
      strokeStyle: '',
      lineCap: 'butt',
      lineJoin: 'miter',
      lineWidth: 1,
      clearRect: vi.fn(),
      save: vi.fn(),
      restore: vi.fn(),
      beginPath: vi.fn(),
      arc: vi.fn(),
      moveTo: vi.fn(),
      lineTo: vi.fn(),
      fill: vi.fn(() => { ops.push(`fill:${ctx.globalCompositeOperation}`) }),
      stroke: vi.fn(() => { ops.push(`stroke:${ctx.globalCompositeOperation}`) }),
      fillRect: vi.fn(() => { ops.push(`fillRect:${ctx.globalCompositeOperation}`) }),
    } as unknown as CanvasRenderingContext2D

    const commands: MaskCommand[] = [
      { kind: 'stroke', mode: 'brush', radiusRatio: 0.05, points: [{ x: 0.2, y: 0.2 }, { x: 0.4, y: 0.4 }] },
      { kind: 'invert' },
      { kind: 'stroke', mode: 'eraser', radiusRatio: 0.05, points: [{ x: 0.5, y: 0.5 }] },
      { kind: 'fill_boxes', boxes: [{ x: 0.1, y: 0.1, w: 0.3, h: 0.3 }] },
    ]
    renderMaskCommandsToCtx(ctx, 200, 200, commands)

    expect(ops).toEqual([
      'stroke:source-over',
      'fillRect:xor',
      'fill:destination-out',
      'fillRect:source-over',
    ])
  })
})
