import path from 'node:path'
import { MIME_BY_EXT as CORE_MIME_BY_EXT } from 'agent-comfyui-workbench-core/assets'

export const MIME_BY_EXT: Readonly<Record<string, string>> = {
  ...CORE_MIME_BY_EXT,
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.gif': 'image/gif',
  '.bmp': 'image/bmp',
  '.avif': 'image/avif',
  '.mp4': 'video/mp4',
  '.webm': 'video/webm',
  '.mp3': 'audio/mpeg',
  '.wav': 'audio/wav',
  '.flac': 'audio/flac',
  '.ogg': 'audio/ogg',
}

export function mimeFromPath(filePath: string, fallback = 'application/octet-stream'): string {
  const ext = path.extname(filePath).toLowerCase()
  return MIME_BY_EXT[ext] ?? fallback
}

export interface DetectedMediaType {
  mime: string
  ext:
    | '.png'
    | '.jpg'
    | '.webp'
    | '.gif'
    | '.bmp'
    | '.avif'
    | '.mp4'
    | '.webm'
    | '.wav'
    | '.mp3'
    | '.flac'
    | '.ogg'
  kind: 'image' | 'video' | 'audio'
}

export type DetectedImageType = DetectedMediaType

function startsWith(bytes: Uint8Array, signature: readonly number[]): boolean {
  return bytes.length >= signature.length && signature.every((value, index) => bytes[index] === value)
}

const MP4_BRANDS = new Set(['isom', 'iso2', 'iso5', 'iso6', 'mp41', 'mp42', 'M4V ', 'qt  ', 'avc1', 'hev1', 'hvc1'])

/**
 * Identify uploaded media (image / video / audio) strictly from magic bytes
 * rather than trusting the filename or client-supplied MIME type.
 */
export function detectMediaType(bytes: Uint8Array): DetectedMediaType | null {
  // Images
  if (startsWith(bytes, [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])) {
    return { mime: 'image/png', ext: '.png', kind: 'image' }
  }
  if (startsWith(bytes, [0xff, 0xd8, 0xff])) {
    return { mime: 'image/jpeg', ext: '.jpg', kind: 'image' }
  }
  if (startsWith(bytes, [0x47, 0x49, 0x46, 0x38, 0x37, 0x61]) || startsWith(bytes, [0x47, 0x49, 0x46, 0x38, 0x39, 0x61])) {
    return { mime: 'image/gif', ext: '.gif', kind: 'image' }
  }
  if (startsWith(bytes, [0x52, 0x49, 0x46, 0x46]) && startsWith(bytes.subarray(8), [0x57, 0x45, 0x42, 0x50])) {
    return { mime: 'image/webp', ext: '.webp', kind: 'image' }
  }
  if (startsWith(bytes, [0x42, 0x4d])) {
    return { mime: 'image/bmp', ext: '.bmp', kind: 'image' }
  }
  if (bytes.length >= 12 && startsWith(bytes.subarray(4), [0x66, 0x74, 0x79, 0x70])) {
    const brand = Buffer.from(bytes.subarray(8, 12)).toString('ascii')
    if (brand === 'avif' || brand === 'avis') {
      return { mime: 'image/avif', ext: '.avif', kind: 'image' }
    }
    if (MP4_BRANDS.has(brand)) {
      return { mime: 'video/mp4', ext: '.mp4', kind: 'video' }
    }
  }

  // Video: WebM / Matroska (EBML header)
  if (startsWith(bytes, [0x1a, 0x45, 0xdf, 0xa3])) {
    return { mime: 'video/webm', ext: '.webm', kind: 'video' }
  }

  // Audio: WAV (RIFF....WAVE), FLAC, OGG, MP3 (ID3 or MPEG frame sync)
  if (startsWith(bytes, [0x52, 0x49, 0x46, 0x46]) && startsWith(bytes.subarray(8), [0x57, 0x41, 0x56, 0x45])) {
    return { mime: 'audio/wav', ext: '.wav', kind: 'audio' }
  }
  if (startsWith(bytes, [0x66, 0x4c, 0x61, 0x43])) {
    return { mime: 'audio/flac', ext: '.flac', kind: 'audio' }
  }
  if (startsWith(bytes, [0x4f, 0x67, 0x67, 0x53])) {
    return { mime: 'audio/ogg', ext: '.ogg', kind: 'audio' }
  }
  if (
    startsWith(bytes, [0x49, 0x44, 0x33])
    || (bytes.length >= 2 && bytes[0] === 0xff && (bytes[1] === 0xfb || bytes[1] === 0xf3 || bytes[1] === 0xf2))
  ) {
    return { mime: 'audio/mpeg', ext: '.mp3', kind: 'audio' }
  }

  return null
}

export function detectImageType(bytes: Uint8Array): DetectedMediaType | null {
  const detected = detectMediaType(bytes)
  return detected?.kind === 'image' ? detected : null
}
