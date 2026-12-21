import type { AssetItemDto, RunArtifact } from '@atelier/shared'
import { api } from '../../api/client.js'

const RETRY_DELAYS_MS = [250, 500]

function sleep(ms: number): Promise<void> {
  return new Promise(resolve => {
    setTimeout(resolve, ms)
  })
}

async function listAssetsWithRetry(promptId: string): Promise<AssetItemDto[]> {
  for (let attempt = 0; attempt <= RETRY_DELAYS_MS.length; attempt += 1) {
    try {
      const res = await api.listAssetsByPromptId(promptId)
      if (res.items.length > 0 || attempt === RETRY_DELAYS_MS.length) {
        return res.items
      }
    } catch {
      if (attempt === RETRY_DELAYS_MS.length) return []
    }
    await sleep(RETRY_DELAYS_MS[attempt]!)
  }
  return []
}

export interface ResolvedBatchAssets {
  assets: AssetItemDto[]
  missingCount: number
}

export async function resolveRunArtifactsToAssets(
  items: ReadonlyArray<{ promptId: string; artifact: RunArtifact }>,
): Promise<ResolvedBatchAssets> {
  if (items.length === 0) return { assets: [], missingCount: 0 }

  const uniquePromptIds = [...new Set(items.map(i => i.promptId))]
  const settled = await Promise.all(
    uniquePromptIds.map(async pid => [pid, await listAssetsWithRetry(pid)] as const),
  )
  const byPromptId = new Map<string, AssetItemDto[]>(settled)

  const seenAssetIds = new Set<string>()
  const assets: AssetItemDto[] = []
  let missingCount = 0

  for (const item of items) {
    const list = byPromptId.get(item.promptId) ?? []
    const matched = list.find(a => a.filePath === item.artifact.path) ?? list[0]
    if (!matched) {
      missingCount += 1
      continue
    }
    if (!seenAssetIds.has(matched.id)) {
      seenAssetIds.add(matched.id)
      assets.push(matched)
    }
  }

  return { assets, missingCount }
}
