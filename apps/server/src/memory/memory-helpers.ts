import fs from 'node:fs'
import { BadRequestException, ForbiddenException } from '@nestjs/common'
import { eq } from 'drizzle-orm'
import type { MemoryProposalDto, SkillReferenceDto } from '@atelier/shared'
import type { AssetsService } from '../assets/assets.service.js'
import type { AtelierDb } from '../database/database.module.js'
import { assets as assetsTable, generationRuns } from '../database/schema.js'
import type { memoryProposals } from '../database/schema.js'
import { normalizeAndValidateReferences, normalizeReferencePath } from '../prompts/skill-bundle.js'
import { resolveAuthorizedRunArtifactImage } from '../vision/vlm-critique-helpers.js'
import type { WorkbenchService } from '../workbench/workbench.service.js'

export const WORKFLOW_SKILL_MAX_BYTES = 16 * 1024
export const MATERIAL_PROMPT_MAX_LEN = 8000

export function readOptionalStringEdit(raw: unknown, fieldName: string, maxLen?: number): string | undefined {
  if (raw === undefined) return undefined
  if (typeof raw !== 'string') {
    throw new BadRequestException(`字段 ${fieldName} 必须为字符串`)
  }
  const trimmed = raw.trim()
  return maxLen !== undefined ? trimmed.slice(0, maxLen) : trimmed
}

export function validateApproveEdits(edits: unknown): void {
  if (edits === undefined) return
  if (edits === null || typeof edits !== 'object' || Array.isArray(edits)) {
    throw new BadRequestException('审批参数必须为 JSON 对象')
  }
  const e = edits as Record<string, unknown>
  if (e.mode !== undefined && e.mode !== 'append' && e.mode !== 'replace') {
    throw new BadRequestException('mode 必须为 append 或 replace')
  }
  if (e.forceOverwrite !== undefined && typeof e.forceOverwrite !== 'boolean') {
    throw new BadRequestException('forceOverwrite 必须为布尔值')
  }
  if (e.adult !== undefined && typeof e.adult !== 'boolean') {
    throw new BadRequestException('adult 必须为布尔值')
  }
  if (e.taxonomy !== undefined && !Array.isArray(e.taxonomy)) {
    throw new BadRequestException('taxonomy 必须为字符串数组')
  }
  if (e.tags !== undefined && !Array.isArray(e.tags)) {
    throw new BadRequestException('tags 必须为字符串数组')
  }
}

function readVarPromptFallback(vars: Record<string, unknown> | undefined, keys: string[]): string | undefined {
  if (!vars) return undefined
  for (const key of keys) {
    const val = vars[key]
    if (typeof val === 'string' && val.trim()) return val.trim()
  }
  return undefined
}

export function toMemoryProposalDto(row: typeof memoryProposals.$inferSelect): MemoryProposalDto {
  return {
    id: row.id,
    conversationId: row.conversationId,
    targetType: row.targetType,
    status: row.status,
    title: row.title,
    rationale: row.rationale,
    payload: row.payload,
    appliedResult: row.appliedResult ?? null,
    error: row.error ?? null,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
    resolvedAt: row.resolvedAt ? row.resolvedAt.toISOString() : null,
  }
}

export function mergeWorkflowSkillContent(existing: string, content: string, mode: 'append' | 'replace'): string {
  const cleanContent = content.trim()
  if (!cleanContent) throw new BadRequestException('写入内容不能为空')
  if (mode === 'replace') return cleanContent
  const cleanExisting = existing.trim()
  return cleanExisting ? `${cleanExisting}\n\n${cleanContent}` : cleanContent
}

export function assertWorkflowSkillBytes(finalContent: string): void {
  // workbench-core appends a trailing newline before checking 16384 UTF-8 bytes
  const withTrailingNewline = finalContent.endsWith('\n') ? finalContent : `${finalContent}\n`
  const bytes = Buffer.byteLength(withTrailingNewline, 'utf8')
  if (bytes > WORKFLOW_SKILL_MAX_BYTES) {
    throw new BadRequestException(
      `合并后的工作流 Skill 大小（${bytes} 字节）超过 16 KB 上限，请精简内容或改用 replace 模式`,
    )
  }
}

export function buildExistingPreview(existing: string, maxChars = 600): string {
  const trimmed = existing.trim()
  if (trimmed.length <= maxChars) return trimmed
  return `…${trimmed.slice(-maxChars)}`
}

export function cleanStringList(raw: unknown, maxItems: number, maxLen = 64): string[] {
  if (!Array.isArray(raw)) return []
  const seen = new Set<string>()
  const out: string[] = []
  for (const item of raw) {
    if (typeof item !== 'string') continue
    const clean = item.trim().slice(0, maxLen)
    if (!clean) continue
    const key = clean.toLowerCase()
    if (seen.has(key)) continue
    seen.add(key)
    out.push(clean)
    if (out.length >= maxItems) break
  }
  return out
}

export function upsertSkillReferenceList(
  existingRefs: readonly SkillReferenceDto[],
  opts: { referencePath: string; description: string; content: string },
): { nextRefs: SkillReferenceDto[]; normPath: string; existedBefore: boolean } {
  const cleanedPrefix = opts.referencePath
    .trim()
    .replace(/\\/g, '/')
    .replace(/^\/+/, '')
    .replace(/^references\//i, 'references/')
  const normPath = normalizeReferencePath(cleanedPrefix)
  const lower = normPath.toLowerCase()
  const idx = existingRefs.findIndex(r => r.path.toLowerCase() === lower)
  const nextEntry: SkillReferenceDto = {
    path: normPath,
    description: opts.description.trim().slice(0, 200),
    content: opts.content.trim(),
  }
  const combined = idx >= 0
    ? existingRefs.map((r, i) => (i === idx ? nextEntry : r))
    : [...existingRefs, nextEntry]
  const validated = normalizeAndValidateReferences(combined)
  return { nextRefs: validated, normPath, existedBefore: idx >= 0 }
}

export async function resolveProposalImageTarget(
  deps: { db: AtelierDb; workbench: WorkbenchService; assets?: AssetsService },
  opts: { assetId?: string; promptId?: string; artifactIndex?: number; ensureIngested?: boolean },
): Promise<{ assetId?: string; promptId?: string; artifactIndex?: number; imagePath?: string; positivePrompt?: string; negativePrompt?: string }> {
  const assetId = typeof opts.assetId === 'string' && opts.assetId.trim() ? opts.assetId.trim() : undefined
  const promptId = typeof opts.promptId === 'string' && opts.promptId.trim() ? opts.promptId.trim() : undefined
  const artifactIndex = typeof opts.artifactIndex === 'number' && Number.isFinite(opts.artifactIndex)
    ? Math.max(0, Math.floor(opts.artifactIndex))
    : 0

  if (assetId) {
    if (!deps.assets) throw new BadRequestException('资产服务未就绪')
    const asset = await deps.assets.getById(assetId)
    if (asset.trashedAt) throw new BadRequestException('引用的资产已移入回收站，拒绝转存')
    if (asset.kind !== 'image') throw new BadRequestException('仅支持将图像资产存为个人素材')
    if (!deps.workbench.isAuthorizedPath(asset.filePath)) {
      throw new ForbiddenException('拒绝读取未授权路径内的图像')
    }
    if (!fs.existsSync(asset.filePath)) {
      throw new BadRequestException('资产源文件已不存在，无法转存参考图')
    }
    return {
      assetId: asset.id,
      ...(asset.promptId ? { promptId: asset.promptId } : {}),
      imagePath: asset.filePath,
      positivePrompt: asset.positivePrompt || undefined,
      negativePrompt: asset.negativePrompt || undefined,
    }
  }

  if (promptId) {
    const resolved = await resolveAuthorizedRunArtifactImage(
      { workbench: deps.workbench, assets: deps.assets },
      { promptId, artifactIndex, preferAssetsLookup: true, requireFileExists: true },
    )
    if (!resolved.ok) {
      if (resolved.status === 403) throw new ForbiddenException(resolved.message)
      throw new BadRequestException(resolved.message)
    }
    if (!fs.existsSync(resolved.filePath)) {
      throw new BadRequestException('任务产物文件已不存在，无法转存参考图')
    }
    let resolvedAssetId = resolved.assetId
    if (!resolvedAssetId && opts.ensureIngested && deps.assets) {
      const [runRow] = await deps.db.select().from(generationRuns).where(eq(generationRuns.promptId, promptId))
      if (runRow) {
        await deps.assets.ingestFromRun(runRow).catch(() => undefined)
        const list = await deps.assets.listByPromptId(promptId).catch(() => [])
        const exact = list.find(a => a.filePath === resolved.filePath)
        resolvedAssetId = exact?.id
      }
      if (!resolvedAssetId) {
        const [byPath] = await deps.db.select().from(assetsTable).where(eq(assetsTable.filePath, resolved.filePath))
        if (byPath) {
          if (byPath.trashedAt) throw new BadRequestException('关联资产已移入回收站，拒绝转存')
          resolvedAssetId = byPath.id
        }
      }
    }
    const positivePrompt = resolved.positivePrompt
      ?? readVarPromptFallback(resolved.vars, ['prompt', 'positivePrompt', 'positive_prompt'])
    const negativePrompt = resolved.negativePrompt
      ?? readVarPromptFallback(resolved.vars, ['negative', 'negativePrompt', 'negative_prompt'])
    return {
      ...(resolvedAssetId ? { assetId: resolvedAssetId } : {}),
      promptId,
      artifactIndex,
      imagePath: resolved.filePath,
      positivePrompt,
      negativePrompt,
    }
  }

  return {}
}
