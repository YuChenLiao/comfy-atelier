import { describe, expect, it } from 'vitest'
import { fireEvent, render, screen } from '@testing-library/react'
import type { ToolResultPart } from '@atelier/shared'
import { CritiqueResultCard, parseCritiqueToolResult } from './CritiqueResultCard.js'

describe('CritiqueResultCard', () => {
  it('parses valid atelier_critique_image result and renders collapsed summary + expanded VLM details', () => {
    const part: ToolResultPart = {
      type: 'tool_result',
      callId: 'call-crit-1',
      name: 'atelier_critique_image',
      result: {
        ok: true,
        assetId: 'asset-1',
        programmatic: {
          verdict: 'warn',
          metrics: {
            width: 1024,
            height: 1536,
            format: 'png',
            bytes: 512000,
            entropy: 6.8,
            sharpness: 38.5,
            meanLuma: 132.4,
            contrastStdev: 52.1,
            highlightClipRatio: 0.02,
            shadowClipRatio: 0.01,
            oversaturatedRatio: 0.12,
            isOpaque: true,
            actualAspect: 0.667,
          },
          flags: [
            { code: 'oversaturated', severity: 'warn', message: '局部像素过饱和，疑似 CFG 偏高' },
          ],
        },
        shortCircuited: false,
        vlmProvider: 'deepseek',
        vlmModel: 'deepseek-chat',
        vlm: {
          overallScore: 7,
          matchesPrompt: true,
          summary: '主体构图优秀，但右手细节略显粘连。',
          defects: [
            { area: 'hands', severity: 'major', description: '右手手指融合' },
          ],
          suggestedTweaks: [
            { param: 'cfg', suggestion: '降低至 5.5，缓解过饱和与局部伪影' },
          ],
        },
        tookMs: 842,
      },
    }

    const parsed = parseCritiqueToolResult(part)
    expect(parsed).not.toBeNull()

    render(<CritiqueResultCard critique={parsed!} />)

    // Collapsed by default
    expect(screen.getByText('视觉审图')).toBeTruthy()
    expect(screen.getByText('预警')).toBeTruthy()
    expect(screen.getByText('7/10')).toBeTruthy()
    expect(screen.getByText('842ms')).toBeTruthy()
    expect(screen.queryByText(/右手手指融合/)).toBeNull()

    // Expand
    fireEvent.click(screen.getByRole('button'))
    expect(screen.getByText('1024×1536')).toBeTruthy()
    expect(screen.getByText(/疑似 CFG 偏高/)).toBeTruthy()
    expect(screen.getByText(/右手手指融合/)).toBeTruthy()
    expect(screen.getByText('cfg')).toBeTruthy()
    expect(screen.getByText(/降低至 5.5/)).toBeTruthy()
  })

  it('renders short-circuited fail banner for pure-black images', () => {
    const part: ToolResultPart = {
      type: 'tool_result',
      callId: 'call-crit-2',
      name: 'atelier_critique_image',
      result: {
        ok: true,
        assetId: 'black-1',
        programmatic: {
          verdict: 'fail',
          metrics: {
            width: 512,
            height: 512,
            format: 'png',
            bytes: 1200,
            entropy: 0,
            sharpness: 0,
            meanLuma: 0,
            contrastStdev: 0,
            highlightClipRatio: 0,
            shadowClipRatio: 1,
            oversaturatedRatio: 0,
            isOpaque: true,
            actualAspect: 1,
          },
          flags: [{ code: 'pure_black', severity: 'fail', message: '图像接近纯黑（疑似 VAE NaN）' }],
        },
        shortCircuited: true,
        tookMs: 14,
      },
    }

    const parsed = parseCritiqueToolResult(part)
    expect(parsed).not.toBeNull()

    render(<CritiqueResultCard critique={parsed!} defaultOpen />)
    expect(screen.getByText('废图拦截')).toBeTruthy()
    expect(screen.getByText(/0 VLM Token/)).toBeTruthy()
    expect(screen.getByText(/自动短路跳过 VLM 调用/)).toBeTruthy()
  })

  it('safely handles malformed nested arrays/objects without crashing on expand', () => {
    const part: ToolResultPart = {
      type: 'tool_result',
      callId: 'call-crit-malformed',
      name: 'atelier_critique_image',
      result: {
        ok: true,
        programmatic: { verdict: 'pass', metrics: null, flags: null },
        shortCircuited: false,
        vlm: { overallScore: 8, summary: '正常', defects: null, suggestedTweaks: 'invalid' },
        degradedReason: 'should hide when vlm present',
        tookMs: 50,
      },
    }
    const parsed = parseCritiqueToolResult(part)
    expect(parsed).not.toBeNull()
    render(<CritiqueResultCard critique={parsed!} defaultOpen />)
    expect(screen.getByText('正常')).toBeTruthy()
    expect(screen.queryByText(/should hide/)).toBeNull()
  })
})
