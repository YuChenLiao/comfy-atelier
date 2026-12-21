import fs from 'node:fs/promises'
import sharp from 'sharp'

export const MAX_VISION_EDGE = 1024
export const MAX_VISION_INPUT_BYTES = 50 * 1024 * 1024
export const SAFE_SHARP_OPTIONS = {
  failOn: 'error' as const,
  limitInputPixels: 100_000_000,
} as const
const MAX_CACHE_ENTRIES = 64

export async function readOrientedImageDimensions(
  input: string | Buffer,
): Promise<{ width: number; height: number } | null> {
  try {
    const meta = await sharp(input, SAFE_SHARP_OPTIONS).metadata()
    if (!meta.width || !meta.height) return null
    const swapped = typeof meta.orientation === 'number' && meta.orientation >= 5 && meta.orientation <= 8
    return {
      width: swapped ? meta.height : meta.width,
      height: swapped ? meta.width : meta.height,
    }
  } catch {
    return null
  }
}

export interface PreparedVisionImage {
  mimeType: string
  data: string
  width: number
  height: number
}

const cache = new Map<string, PreparedVisionImage>()

function setCached(key: string, value: PreparedVisionImage): void {
  if (cache.has(key)) cache.delete(key)
  cache.set(key, value)
  if (cache.size > MAX_CACHE_ENTRIES) {
    const oldest = cache.keys().next().value
    if (oldest !== undefined) cache.delete(oldest)
  }
}

export async function prepareVisionImageFromBuffer(buf: Buffer): Promise<PreparedVisionImage | null> {
  if (!buf || buf.length === 0 || buf.length > MAX_VISION_INPUT_BYTES) return null
  try {
    const { data, info } = await sharp(buf, SAFE_SHARP_OPTIONS)
      .rotate()
      .resize({
        width: MAX_VISION_EDGE,
        height: MAX_VISION_EDGE,
        fit: 'inside',
        withoutEnlargement: true,
      })
      .webp({ quality: 82 })
      .toBuffer({ resolveWithObject: true })

    return {
      mimeType: 'image/webp',
      data: data.toString('base64'),
      width: info.width,
      height: info.height,
    }
  } catch {
    return null
  }
}

export async function prepareVisionImageFromFile(filePath: string): Promise<PreparedVisionImage | null> {
  try {
    const stat = await fs.stat(filePath)
    if (!stat.isFile() || stat.size <= 0 || stat.size > MAX_VISION_INPUT_BYTES) return null
    const key = `${filePath}:${stat.mtimeMs}:${stat.size}`
    const hit = cache.get(key)
    if (hit) {
      // Refresh LRU position
      setCached(key, hit)
      return hit
    }

    const buf = await fs.readFile(filePath)
    const prepared = await prepareVisionImageFromBuffer(buf)
    if (prepared) setCached(key, prepared)
    return prepared
  } catch {
    return null
  }
}
