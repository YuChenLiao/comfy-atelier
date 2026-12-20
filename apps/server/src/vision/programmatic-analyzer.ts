import fs from 'node:fs/promises'
import sharp from 'sharp'
import type { Metadata, OutputInfo, Stats } from 'sharp'
import type {
  ProgrammaticCritiqueReport,
  ProgrammaticImageFlag,
  ProgrammaticImageMetrics,
  ProgrammaticVerdict,
} from '@atelier/shared'
import { MAX_VISION_INPUT_BYTES } from './image-preprocessor.js'

export interface ProgrammaticIqaPlugin {
  name: string
  analyze: (input: {
    filePath?: string
    buffer: Buffer
    metrics: ProgrammaticImageMetrics
  }) => Promise<{ score: number; flags?: ProgrammaticImageFlag[] }>
}

export interface ProgrammaticAnalyzeInput {
  filePath?: string
  buffer?: Buffer
  expectedWidth?: number
  expectedHeight?: number
  plugins?: readonly ProgrammaticIqaPlugin[]
}

function round(val: number, digits = 3): number {
  const factor = 10 ** digits
  return Math.round(val * factor) / factor
}

function toHex(r: number, g: number, b: number): string {
  const byte = (n: number) => Math.max(0, Math.min(255, Math.round(n))).toString(16).padStart(2, '0')
  return `#${byte(r)}${byte(g)}${byte(b)}`
}

export async function analyzeImageProgrammatically(
  input: ProgrammaticAnalyzeInput,
): Promise<ProgrammaticCritiqueReport> {
  let buffer: Buffer
  try {
    if (input.buffer) {
      buffer = input.buffer
    } else if (input.filePath) {
      const stat = await fs.stat(input.filePath)
      if (!stat.isFile() || stat.size <= 0 || stat.size > MAX_VISION_INPUT_BYTES) {
        return {
          verdict: 'fail',
          metrics: null,
          flags: [{ code: 'corrupt_file', severity: 'fail', message: '图像文件不存在、为空或超出 50MB 限制' }],
        }
      }
      buffer = await fs.readFile(input.filePath)
    } else {
      return {
        verdict: 'fail',
        metrics: null,
        flags: [{ code: 'corrupt_file', severity: 'fail', message: '未提供图像数据' }],
      }
    }
  } catch {
    return {
      verdict: 'fail',
      metrics: null,
      flags: [{ code: 'corrupt_file', severity: 'fail', message: '无法读取图像文件' }],
    }
  }

  let meta: Metadata
  let stats: Stats
  let rawPixels: Buffer
  let rawInfo: OutputInfo
  try {
    const base = sharp(buffer, { failOn: 'error', limitInputPixels: 100_000_000 })
    ;[meta, stats] = await Promise.all([base.metadata(), base.stats()])
    const sampled = await sharp(buffer, { failOn: 'error', limitInputPixels: 100_000_000 })
      .resize({ width: 256, height: 256, fit: 'inside', withoutEnlargement: true })
      .removeAlpha()
      .toColorspace('srgb')
      .raw()
      .toBuffer({ resolveWithObject: true })
    rawPixels = sampled.data
    rawInfo = sampled.info
  } catch {
    return {
      verdict: 'fail',
      metrics: null,
      flags: [{ code: 'corrupt_file', severity: 'fail', message: '图像文件损坏或格式无法解码' }],
    }
  }

  const width = meta.width ?? rawInfo.width
  const height = meta.height ?? rawInfo.height
  const chR = stats.channels[0]
  const chG = stats.channels[1] ?? chR
  const chB = stats.channels[2] ?? chR

  const meanLuma = chR && chG && chB
    ? 0.299 * chR.mean + 0.587 * chG.mean + 0.114 * chB.mean
    : 0
  const contrastStdev = chR && chG && chB
    ? 0.299 * chR.stdev + 0.587 * chG.stdev + 0.114 * chB.stdev
    : 0

  const channels = rawInfo.channels || 3
  const pixelCount = Math.max(1, Math.floor(rawPixels.length / channels))
  let highlightClip = 0
  let shadowClip = 0
  let oversaturated = 0

  for (let i = 0; i + 2 < rawPixels.length; i += channels) {
    const r = rawPixels[i]!
    const g = rawPixels[i + 1]!
    const b = rawPixels[i + 2]!
    const luma = 0.299 * r + 0.587 * g + 0.114 * b
    if (luma >= 250) highlightClip += 1
    if (luma <= 5) shadowClip += 1
    const maxC = Math.max(r, g, b)
    const minC = Math.min(r, g, b)
    const sat = maxC > 0 ? (maxC - minC) / maxC : 0
    if (sat > 0.92 && maxC > 220) oversaturated += 1
  }

  const highlightClipRatio = highlightClip / pixelCount
  const shadowClipRatio = shadowClip / pixelCount
  const oversaturatedRatio = oversaturated / pixelCount
  const actualAspect = height > 0 ? width / height : 1
  const expectedAspect = input.expectedWidth && input.expectedHeight && input.expectedHeight > 0
    ? input.expectedWidth / input.expectedHeight
    : undefined

  const metrics: ProgrammaticImageMetrics = {
    width,
    height,
    format: meta.format ?? 'unknown',
    bytes: buffer.length,
    entropy: round(stats.entropy ?? 0, 3),
    sharpness: round(stats.sharpness ?? 0, 3),
    meanLuma: round(meanLuma, 2),
    contrastStdev: round(contrastStdev, 2),
    highlightClipRatio: round(highlightClipRatio, 4),
    shadowClipRatio: round(shadowClipRatio, 4),
    oversaturatedRatio: round(oversaturatedRatio, 4),
    isOpaque: stats.isOpaque,
    ...(stats.dominant ? { dominantHex: toHex(stats.dominant.r, stats.dominant.g, stats.dominant.b) } : {}),
    ...(expectedAspect !== undefined ? { expectedAspect: round(expectedAspect, 3) } : {}),
    actualAspect: round(actualAspect, 3),
  }

  const flags: ProgrammaticImageFlag[] = []
  let isSolidFailure = false

  if (shadowClipRatio >= 0.96 && contrastStdev < 6) {
    isSolidFailure = true
    flags.push({ code: 'pure_black', severity: 'fail', message: '疑似 VAE NaN / 全黑废图（几乎全图死黑）' })
  } else if (highlightClipRatio >= 0.96 && contrastStdev < 6) {
    isSolidFailure = true
    flags.push({ code: 'pure_white', severity: 'fail', message: '疑似全白过曝废图（几乎全图纯白）' })
  } else if (metrics.entropy < 1.2 && contrastStdev < 8) {
    isSolidFailure = true
    flags.push({ code: 'blank_or_flat', severity: 'fail', message: '画面几乎为纯色或空白，缺乏有效结构' })
  }

  if (!isSolidFailure) {
    if (width < 256 || height < 256) {
      flags.push({ code: 'low_resolution', severity: 'warn', message: `分辨率偏低 (${width}×${height})` })
    }
    if (metrics.sharpness < 3.0) {
      flags.push({ code: 'low_sharpness', severity: 'warn', message: `清晰度偏低（sharpness=${metrics.sharpness}），可能存在糊焦或未收敛` })
    }
    if (highlightClipRatio > 0.25) {
      flags.push({ code: 'overexposed', severity: 'warn', message: `高光过曝占比偏高（${Math.round(highlightClipRatio * 100)}%）` })
    }
    if (shadowClipRatio > 0.45) {
      flags.push({ code: 'underexposed', severity: 'warn', message: `暗部死黑占比偏高（${Math.round(shadowClipRatio * 100)}%）` })
    }
    if (contrastStdev < 22) {
      flags.push({ code: 'low_contrast', severity: 'warn', message: `画面对比度偏低（stdev=${metrics.contrastStdev}），可能发灰发闷` })
    }
    if (oversaturatedRatio > 0.35) {
      flags.push({ code: 'oversaturated', severity: 'warn', message: `高饱和过冲区域过多（${Math.round(oversaturatedRatio * 100)}%），可能存在 CFG 过高导致的油炸伪影` })
    }
  }

  if (expectedAspect !== undefined && Math.abs(actualAspect - expectedAspect) / expectedAspect > 0.18) {
    flags.push({
      code: 'aspect_mismatch',
      severity: 'warn',
      message: `实际比例 ${metrics.actualAspect} 与预期比例 ${metrics.expectedAspect} 偏差较大`,
    })
  }

  let pluginScores: Record<string, number> | undefined
  if (input.plugins && input.plugins.length > 0) {
    pluginScores = {}
    for (const plugin of input.plugins) {
      try {
        const res = await plugin.analyze({
          ...(input.filePath ? { filePath: input.filePath } : {}),
          buffer,
          metrics,
        })
        pluginScores[plugin.name] = res.score
        if (res.flags?.length) flags.push(...res.flags)
      } catch {
        // Plugin failure never breaks core deterministic analysis
      }
    }
  }

  const verdict: ProgrammaticVerdict = flags.some(f => f.severity === 'fail')
    ? 'fail'
    : flags.some(f => f.severity === 'warn')
      ? 'warn'
      : 'pass'

  return {
    verdict,
    metrics,
    flags,
    ...(pluginScores && Object.keys(pluginScores).length > 0 ? { pluginScores } : {}),
  }
}
