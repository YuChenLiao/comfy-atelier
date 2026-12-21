import type { AssetItemDto, RunArtifact } from '@atelier/shared'
import { api } from '../../api/client.js'

const RETRY_DELAYS_MS = [250, 500]

function sleep(ms: number): Promise<void> {
  return new Promise(resolve => {
    setTimeout(resolve, ms)
  })
}

function baseName(filePath: string): string {
  return filePath.split(/[\\/]/).pop() ?? filePath
}

function matchArtifactAsset(list: readonly AssetItemDto[], artifactPath: string): AssetItemDto | undefined {
  const exact = list.find(a => a.filePath === artifactPath)
  if (exact) return exact
  if (list.length === 1 && list[0]!.fileName === baseName(artifactPath)) {
    return list[0]
  }
  return undefined
}

async function listAssetsWithRetry(
  promptId: string,
  expectedPaths: ReadonlySet<string>,
): Promise<AssetItemDto[]> {
  for (let attempt = 0; attempt <= RETRY_DELAYS_MS.length; attempt += 1) {
    try {
      const res = await api.listAssetsByPromptId(promptId)
      const allMatched = [...expectedPaths].every(p => Boolean(matchArtifactAsset(res.items, p)))
      if (allMatched || attempt === RETRY_DELAYS_MS.length) {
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

  const pathsByPromptId = new Map<string, Set<string>>()
  for (const item of items) {
    let set = pathsByPromptId.get(item.promptId)
    if (!set) {
      set = new Set()
      pathsByPromptId.set(item.promptId, set)
    }
    set.add(item.artifact.path)
  }

  const settled = await Promise.all(
    [...pathsByPromptId.entries()].map(async ([pid, expected]) => [pid, await listAssetsWithRetry(pid, expected)] as const),
  )
  const byPromptId = new Map<string, AssetItemDto[]>(settled)

  const seenAssetIds = new Set<string>()
  const assets: AssetItemDto[] = []
  let missingCount = 0

  for (const item of items) {
    const list = byPromptId.get(item.promptId) ?? []
    const matched = matchArtifactAsset(list, item.artifact.path)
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
