import { and, eq, inArray, isNull } from 'drizzle-orm'
import type { AtelierDb } from '../database/database.module.js'
import { assets, generationRuns } from '../database/schema.js'
import { assertUuid } from '../http-security.js'

export const MAX_BATCH_ASSET_IDS = 500

export async function setAssetsFavoriteMany(
  db: AtelierDb,
  ids: string[],
  favorite: boolean,
): Promise<{ updated: number; favorite: boolean }> {
  const uniqueIds = [...new Set(ids)].map(id => assertUuid(id, 'ids'))
  if (uniqueIds.length === 0) return { updated: 0, favorite }

  return db.transaction(async tx => {
    const updated = await tx
      .update(assets)
      .set({ favorite })
      .where(and(inArray(assets.id, uniqueIds), isNull(assets.trashedAt)))
      .returning({ id: assets.id, promptId: assets.promptId })

    const promptIds = [...new Set(updated.map(r => r.promptId).filter((p): p is string => Boolean(p)))]
    if (promptIds.length > 0) {
      if (favorite) {
        await tx
          .update(generationRuns)
          .set({ starred: true })
          .where(inArray(generationRuns.promptId, promptIds))
      } else {
        const stillFavRows = await tx
          .select({ promptId: assets.promptId })
          .from(assets)
          .where(and(
            inArray(assets.promptId, promptIds),
            isNull(assets.trashedAt),
            eq(assets.favorite, true),
          ))
        const stillFavSet = new Set(stillFavRows.map(r => r.promptId).filter((p): p is string => Boolean(p)))
        const toUnstar = promptIds.filter(pid => !stillFavSet.has(pid))
        if (toUnstar.length > 0) {
          await tx
            .update(generationRuns)
            .set({ starred: false })
            .where(inArray(generationRuns.promptId, toUnstar))
        }
      }
    }

    return { updated: updated.length, favorite }
  })
}
