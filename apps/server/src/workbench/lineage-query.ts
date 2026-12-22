import { asc, eq, inArray, or } from 'drizzle-orm'
import type { GenerationLineageResponse, LineageNodeDto } from '@atelier/shared'
import type { AtelierDb } from '../database/database.module.js'
import { assets, generationRuns } from '../database/schema.js'

export interface LineageQueryOptions {
  anchorAssetId?: string | null
  maxDepth?: number
  isAuthorizedPath?: (filePath: string) => boolean
}

function sanitizePath(raw: string | null | undefined, isAuthorizedPath?: (p: string) => boolean): string | null {
  if (!raw) return null
  if (isAuthorizedPath && !isAuthorizedPath(raw)) return null
  return raw
}

function pickSeedFromVars(vars: Record<string, unknown> | null | undefined): string | undefined {
  if (!vars) return undefined
  for (const key of ['seed', 'noise_seed', 'random_seed']) {
    const val = vars[key]
    if (typeof val === 'number' || (typeof val === 'string' && val.trim() !== '')) {
      return String(val)
    }
  }
  return undefined
}

async function resolveActiveAssetsByPrompt(
  db: AtelierDb,
  promptIds: string[],
): Promise<Map<string, Array<{ id: string; filePath: string; seed: string }>>> {
  const map = new Map<string, Array<{ id: string; filePath: string; seed: string }>>()
  if (promptIds.length === 0) return map
  const rows = await db
    .select({
      id: assets.id,
      promptId: assets.promptId,
      filePath: assets.filePath,
      seed: assets.seed,
      trashedAt: assets.trashedAt,
    })
    .from(assets)
    .where(inArray(assets.promptId, promptIds))
    .orderBy(asc(assets.createdAt))
  for (const r of rows) {
    if (!r.promptId || r.trashedAt !== null) continue
    const list = map.get(r.promptId)
    const entry = { id: r.id, filePath: r.filePath, seed: r.seed }
    if (list) list.push(entry)
    else map.set(r.promptId, [entry])
  }
  return map
}

function buildRunNode(
  run: typeof generationRuns.$inferSelect,
  assetInfo: { id: string; filePath: string; seed: string } | undefined,
  relation: LineageNodeDto['relation'],
  isAuthorizedPath?: (p: string) => boolean,
): LineageNodeDto {
  const seed = assetInfo?.seed || pickSeedFromVars(run.vars)
  const rawPath = assetInfo?.filePath ?? run.artifacts[0]?.path ?? null
  return {
    promptId: run.promptId,
    assetId: assetInfo?.id ?? null,
    filePath: sanitizePath(rawPath, isAuthorizedPath),
    workflowId: run.workflowId,
    ...(seed ? { seed } : {}),
    state: run.state,
    createdAt: run.submittedAt.toISOString(),
    relation,
  }
}

function buildAssetNode(
  assetRow: typeof assets.$inferSelect,
  relation: LineageNodeDto['relation'],
  isAuthorizedPath?: (p: string) => boolean,
): LineageNodeDto {
  return {
    promptId: assetRow.promptId ?? null,
    assetId: assetRow.id,
    filePath: sanitizePath(assetRow.filePath, isAuthorizedPath),
    workflowId: assetRow.workflowId,
    ...(assetRow.seed ? { seed: assetRow.seed } : {}),
    state: 'done',
    createdAt: assetRow.createdAt.toISOString(),
    relation,
  }
}

async function walkAncestors(
  db: AtelierDb,
  startParentPromptId: string | null,
  startParentAssetId: string | null,
  visitedPrompts: Set<string>,
  visitedAssets: Set<string>,
  maxDepth: number,
  isAuthorizedPath?: (p: string) => boolean,
): Promise<LineageNodeDto[]> {
  const nodes: LineageNodeDto[] = []
  let nextPromptId = startParentPromptId
  let nextAssetId = startParentAssetId

  while ((nextPromptId || nextAssetId) && nodes.length < maxDepth) {
    if (nextPromptId && !visitedPrompts.has(nextPromptId)) {
      visitedPrompts.add(nextPromptId)
      const [parentRun] = await db
        .select()
        .from(generationRuns)
        .where(eq(generationRuns.promptId, nextPromptId))
      if (parentRun) {
        const activeAssets = await resolveActiveAssetsByPrompt(db, [parentRun.promptId])
        const primary = activeAssets.get(parentRun.promptId)?.[0]
        if (primary) visitedAssets.add(primary.id)
        nodes.unshift(buildRunNode(parentRun, primary, 'ancestor', isAuthorizedPath))
        nextPromptId = parentRun.parentPromptId
        nextAssetId = parentRun.parentAssetId
        continue
      }
      nextPromptId = null
    }
    if (nextAssetId && !visitedAssets.has(nextAssetId)) {
      visitedAssets.add(nextAssetId)
      const [parentAsset] = await db
        .select()
        .from(assets)
        .where(eq(assets.id, nextAssetId))
      if (parentAsset && parentAsset.trashedAt === null) {
        if (parentAsset.promptId) visitedPrompts.add(parentAsset.promptId)
        nodes.unshift(buildAssetNode(parentAsset, 'ancestor', isAuthorizedPath))
        nextPromptId = parentAsset.parentPromptId
        nextAssetId = parentAsset.parentAssetId
        continue
      }
      break
    }
    break
  }
  return nodes
}

export async function queryRunLineage(
  db: AtelierDb,
  promptId: string,
  opts?: LineageQueryOptions,
): Promise<GenerationLineageResponse> {
  const maxDepth = opts?.maxDepth ?? 12
  const anchorAssetId = opts?.anchorAssetId ?? null
  const [currentRun] = await db
    .select()
    .from(generationRuns)
    .where(eq(generationRuns.promptId, promptId))

  if (!currentRun) {
    return { anchorPromptId: promptId, anchorAssetId, ancestors: [], current: null, children: [] }
  }

  const currentAssetsMap = await resolveActiveAssetsByPrompt(db, [currentRun.promptId])
  const currentRunAssets = currentAssetsMap.get(currentRun.promptId) ?? []
  const runAssetIds = currentRunAssets.map(a => a.id)
  if (anchorAssetId && !runAssetIds.includes(anchorAssetId)) runAssetIds.push(anchorAssetId)

  const visitedPrompts = new Set<string>([currentRun.promptId])
  const visitedAssets = new Set<string>(runAssetIds)
  const ancestors = await walkAncestors(
    db,
    currentRun.parentPromptId,
    currentRun.parentAssetId,
    visitedPrompts,
    visitedAssets,
    maxDepth,
    opts?.isAuthorizedPath,
  )

  const childWhere = runAssetIds.length > 0
    ? or(eq(generationRuns.parentPromptId, promptId), inArray(generationRuns.parentAssetId, runAssetIds))
    : eq(generationRuns.parentPromptId, promptId)
  const rawChildren = await db
    .select()
    .from(generationRuns)
    .where(childWhere)
    .orderBy(asc(generationRuns.submittedAt))
    .limit(24)
  const childRows = rawChildren.filter(c => c.promptId !== currentRun.promptId)

  const childAssetsMap = await resolveActiveAssetsByPrompt(db, childRows.map(r => r.promptId))
  const matchedCurrentAsset = anchorAssetId
    ? currentRunAssets.find(a => a.id === anchorAssetId) ?? currentRunAssets[0]
    : currentRunAssets[0]

  const current = buildRunNode(currentRun, matchedCurrentAsset, 'current', opts?.isAuthorizedPath)
  const children = childRows.map(r => buildRunNode(r, childAssetsMap.get(r.promptId)?.[0], 'child', opts?.isAuthorizedPath))

  return {
    anchorPromptId: currentRun.promptId,
    anchorAssetId: current.assetId ?? anchorAssetId,
    ancestors,
    current,
    children,
  }
}

export async function queryAssetLineage(
  db: AtelierDb,
  assetId: string,
  opts?: { maxDepth?: number; isAuthorizedPath?: (p: string) => boolean },
): Promise<GenerationLineageResponse> {
  const maxDepth = opts?.maxDepth ?? 12
  const [assetRow] = await db
    .select()
    .from(assets)
    .where(eq(assets.id, assetId))
  if (!assetRow || assetRow.trashedAt !== null) {
    return { anchorPromptId: null, anchorAssetId: assetId, ancestors: [], current: null, children: [] }
  }
  if (assetRow.promptId) {
    return queryRunLineage(db, assetRow.promptId, {
      anchorAssetId: assetRow.id,
      maxDepth,
      isAuthorizedPath: opts?.isAuthorizedPath,
    })
  }
  const visitedPrompts = new Set<string>()
  const visitedAssets = new Set<string>([assetRow.id])
  const ancestors = await walkAncestors(
    db,
    assetRow.parentPromptId,
    assetRow.parentAssetId,
    visitedPrompts,
    visitedAssets,
    maxDepth,
    opts?.isAuthorizedPath,
  )
  const childRuns = await db
    .select()
    .from(generationRuns)
    .where(eq(generationRuns.parentAssetId, assetId))
    .orderBy(asc(generationRuns.submittedAt))
    .limit(24)
  const childAssetsMap = await resolveActiveAssetsByPrompt(db, childRuns.map(c => c.promptId))
  const current = buildAssetNode(assetRow, 'current', opts?.isAuthorizedPath)
  return {
    anchorPromptId: null,
    anchorAssetId: assetRow.id,
    ancestors,
    current,
    children: childRuns.map(r => buildRunNode(r, childAssetsMap.get(r.promptId)?.[0], 'child', opts?.isAuthorizedPath)),
  }
}
