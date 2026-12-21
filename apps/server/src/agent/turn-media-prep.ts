import type { MessageDto } from '@atelier/shared'
import { prepareVisionImageFromFile } from '../vision/image-preprocessor.js'

const MAX_INLINE_IMAGES_PER_TURN = 8

/**
 * Pre-scales authorized, non-compacted user images (`image` and `asset_ref`)
 * into <=1024px WebP base64 payloads so both DeepSeek 4.1 (OpenAI-compat) and
 * Gemini adapters can run synchronously with bounded vision token cost.
 */
export async function prepareHistoryInlineImages(
  history: readonly MessageDto[],
  compactedMessageIds: ReadonlySet<string>,
): Promise<Map<string, { mimeType: string; data: string }>> {
  const paths: string[] = []
  const seen = new Set<string>()

  // Scan newest -> oldest so recent turns always win the cap
  for (let i = history.length - 1; i >= 0 && paths.length < MAX_INLINE_IMAGES_PER_TURN; i -= 1) {
    const msg = history[i]!
    if (msg.role !== 'user' || compactedMessageIds.has(msg.id)) continue
    for (const part of msg.parts) {
      if (paths.length >= MAX_INLINE_IMAGES_PER_TURN) break
      if (part.type === 'image') {
        const isImg = !part.mime || part.mime.startsWith('image/')
        if (isImg && part.path && !seen.has(part.path)) {
          seen.add(part.path)
          paths.push(part.path)
        }
      } else if (part.type === 'asset_ref' && part.kind === 'image') {
        if (part.path && !seen.has(part.path)) {
          seen.add(part.path)
          paths.push(part.path)
        }
      } else if (part.type === 'region_edit') {
        if (part.annotatedPath && !seen.has(part.annotatedPath)) {
          seen.add(part.annotatedPath)
          paths.push(part.annotatedPath)
        }
      }
    }
  }

  const map = new Map<string, { mimeType: string; data: string }>()
  if (paths.length === 0) return map

  const results = await Promise.all(
    paths.map(async filePath => ({
      filePath,
      prepared: await prepareVisionImageFromFile(filePath),
    })),
  )
  for (const item of results) {
    if (item.prepared) {
      map.set(item.filePath, { mimeType: item.prepared.mimeType, data: item.prepared.data })
    }
  }
  return map
}
