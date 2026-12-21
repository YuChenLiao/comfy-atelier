import path from 'node:path'
import { MIME_BY_EXT as CORE_MIME_BY_EXT } from 'agent-comfyui-workbench-core/assets'

export const MAX_GEMINI_INLINE_BYTES = 4 * 1024 * 1024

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
