import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Inject,
  Injectable,
  NotFoundException,
} from '@nestjs/common'
import { desc, eq } from 'drizzle-orm'
import type {
  CreateSkillInput,
  DuplicateSkillInput,
  PromptConfigDto,
  PromptConfigUpdateInput,
  PromptSkillDto,
  SkillActivation,
  SkillImportConflictMode,
  SkillImportResultDto,
  SkillInvokePart,
  SkillKind,
  UpdateSkillInput,
} from '@atelier/shared'
import { buildSystemPrompt } from './core-system-prompt.js'
import { DRIZZLE } from '../database/database.module.js'
import type { AtelierDb } from '../database/database.module.js'
import { appSettings, promptSkills } from '../database/schema.js'
import type { ConversationModeSnapshot } from '../database/schema.js'
import {
  BUILTIN_BY_ID,
  BUILTIN_GENERAL_SKILLS,
  BUILTIN_MODES,
  DEFAULT_MODE_ID,
  isValidSkillActivation,
  MAX_CUSTOM_SKILLS,
  MAX_SYSTEM_PROMPT_CHARS,
  MODE_CREATOR_ID,
} from './builtin-catalog.js'
import { assembleFourLayerSystemPrompt, resolveSlashSkillsFromList } from './prompt-assembly.js'
import {
  assertValidSkillSlug,
  exportSkillToMarkdown,
  exportSkillToZip,
  normalizeAndValidateReferences,
  parseUploadedSkillFile,
  slugifySkillName,
  validateSkillFields,
} from './skill-bundle.js'

const PROMPTS_SETTINGS_KEY = 'prompts'

interface StoredPromptsConfig {
  systemPrompt?: string
  defaultModeId?: string
  showModePicker?: boolean
  enforceChineseThinking?: boolean
  builtinSkillActivations?: Record<string, SkillActivation>
}

function rowToSkillDto(row: typeof promptSkills.$inferSelect): PromptSkillDto {
  return {
    id: row.id,
    kind: row.kind,
    trust: 'user',
    name: row.name,
    description: row.description,
    body: row.body,
    activation: row.activation,
    references: Array.isArray(row.references) ? row.references : [],
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
  }
}

@Injectable()
export class PromptsService {
  constructor(@Inject(DRIZZLE) private readonly db: AtelierDb) {}

  private async readStoredConfig(): Promise<StoredPromptsConfig> {
    const [row] = await this.db
      .select()
      .from(appSettings)
      .where(eq(appSettings.key, PROMPTS_SETTINGS_KEY))
    if (!row || !row.value || typeof row.value !== 'object' || Array.isArray(row.value)) {
      return {}
    }
    return row.value as StoredPromptsConfig
  }

  private async writeStoredConfig(next: StoredPromptsConfig): Promise<void> {
    await this.db
      .insert(appSettings)
      .values({ key: PROMPTS_SETTINGS_KEY, value: next, updatedAt: new Date() })
      .onConflictDoUpdate({
        target: appSettings.key,
        set: { value: next, updatedAt: new Date() },
      })
  }

  private normalizeBuiltinActivations(raw?: Record<string, SkillActivation>): Record<string, SkillActivation> {
    const out: Record<string, SkillActivation> = {}
    for (const item of BUILTIN_GENERAL_SKILLS) {
      const override = raw?.[item.id]
      out[item.id] = isValidSkillActivation(override) ? override : item.activation
    }
    return out
  }

  async getConfig(): Promise<PromptConfigDto> {
    const stored = await this.readStoredConfig()
    const showModePicker = typeof stored.showModePicker === 'boolean' ? stored.showModePicker : true
    const enforceChineseThinking = typeof stored.enforceChineseThinking === 'boolean' ? stored.enforceChineseThinking : true
    const rawDefault = typeof stored.defaultModeId === 'string' && stored.defaultModeId.trim() !== ''
      ? stored.defaultModeId.trim()
      : DEFAULT_MODE_ID
    const resolvedDefault = (await this.isValidSelectableMode(rawDefault)) ? rawDefault : DEFAULT_MODE_ID
    return {
      systemPrompt: typeof stored.systemPrompt === 'string' ? stored.systemPrompt : '',
      defaultModeId: resolvedDefault,
      showModePicker,
      enforceChineseThinking,
      effectiveDefaultModeId: showModePicker ? resolvedDefault : DEFAULT_MODE_ID,
      corePrinciplesPreview: buildSystemPrompt(),
      builtinSkillActivations: this.normalizeBuiltinActivations(stored.builtinSkillActivations),
    }
  }

  async getEffectiveDefaultModeId(): Promise<string> {
    const cfg = await this.getConfig()
    return cfg.effectiveDefaultModeId
  }

  async updateConfig(patch: PromptConfigUpdateInput): Promise<PromptConfigDto> {
    const stored = await this.readStoredConfig()
    const next: StoredPromptsConfig = {
      ...stored,
      builtinSkillActivations: { ...this.normalizeBuiltinActivations(stored.builtinSkillActivations) },
    }

    if (patch.systemPrompt !== undefined) {
      if (typeof patch.systemPrompt !== 'string') {
        throw new BadRequestException('systemPrompt 必须是字符串')
      }
      if (patch.systemPrompt.length > MAX_SYSTEM_PROMPT_CHARS) {
        throw new BadRequestException(`系统提示词长度不能超过 ${MAX_SYSTEM_PROMPT_CHARS} 字符`)
      }
      next.systemPrompt = patch.systemPrompt
    }

    if (patch.showModePicker !== undefined) {
      if (typeof patch.showModePicker !== 'boolean') {
        throw new BadRequestException('showModePicker 必须是布尔值')
      }
      next.showModePicker = patch.showModePicker
    }

    if (patch.enforceChineseThinking !== undefined) {
      if (typeof patch.enforceChineseThinking !== 'boolean') {
        throw new BadRequestException('enforceChineseThinking 必须是布尔值')
      }
      next.enforceChineseThinking = patch.enforceChineseThinking
    }

    if (patch.defaultModeId !== undefined) {
      const candidate = typeof patch.defaultModeId === 'string' ? patch.defaultModeId.trim() : ''
      if (!(await this.isValidSelectableMode(candidate))) {
        throw new BadRequestException(`无效的默认创作模式：${candidate || '(空)'}`)
      }
      next.defaultModeId = candidate
    }

    if (patch.builtinSkillActivations !== undefined) {
      for (const [id, act] of Object.entries(patch.builtinSkillActivations)) {
        const builtin = BUILTIN_BY_ID.get(id)
        if (!builtin || builtin.kind !== 'general') {
          throw new BadRequestException(`未知的内置通用技能：${id}`)
        }
        if (!isValidSkillActivation(act)) {
          throw new BadRequestException(`无效的技能激活状态：${String(act)}`)
        }
        next.builtinSkillActivations![id] = act
      }
    }

    await this.writeStoredConfig(next)
    return this.getConfig()
  }

  async listSkills(kind?: SkillKind): Promise<PromptSkillDto[]> {
    const stored = await this.readStoredConfig()
    const builtinActs = this.normalizeBuiltinActivations(stored.builtinSkillActivations)

    const builtins: PromptSkillDto[] = []
    if (!kind || kind === 'mode') {
      builtins.push(...BUILTIN_MODES)
    }
    if (!kind || kind === 'general') {
      builtins.push(
        ...BUILTIN_GENERAL_SKILLS.map(item => ({
          ...item,
          activation: builtinActs[item.id] ?? item.activation,
        })),
      )
    }

    const dbRows = kind
      ? await this.db
          .select()
          .from(promptSkills)
          .where(eq(promptSkills.kind, kind))
          .orderBy(desc(promptSkills.createdAt))
      : await this.db
          .select()
          .from(promptSkills)
          .orderBy(desc(promptSkills.createdAt))

    return [...builtins, ...dbRows.map(rowToSkillDto)]
  }

  async getSkill(id: string): Promise<PromptSkillDto | null> {
    const clean = id.trim()
    if (!clean) return null
    const builtin = BUILTIN_BY_ID.get(clean)
    if (builtin) {
      if (builtin.kind === 'general') {
        const stored = await this.readStoredConfig()
        const acts = this.normalizeBuiltinActivations(stored.builtinSkillActivations)
        return { ...builtin, activation: acts[builtin.id] ?? builtin.activation }
      }
      return builtin
    }
    const [row] = await this.db.select().from(promptSkills).where(eq(promptSkills.id, clean))
    return row ? rowToSkillDto(row) : null
  }

  async isValidModeId(modeId: string): Promise<boolean> {
    const skill = await this.getSkill(modeId)
    return Boolean(skill && skill.kind === 'mode')
  }

  async isValidSelectableMode(modeId: string): Promise<boolean> {
    if (modeId === MODE_CREATOR_ID) return false
    return this.isValidModeId(modeId)
  }

  async resolveModeSnapshot(modeId: string): Promise<ConversationModeSnapshot> {
    const found = await this.getSkill(modeId)
    if (found && found.kind === 'mode') {
      return {
        id: found.id,
        name: found.name,
        description: found.description,
        body: found.body,
        references: found.references,
      }
    }
    const fallback = BUILTIN_BY_ID.get(DEFAULT_MODE_ID)!
    return {
      id: fallback.id,
      name: fallback.name,
      description: fallback.description,
      body: fallback.body,
      references: fallback.references,
    }
  }

  async createSkill(input: CreateSkillInput): Promise<PromptSkillDto> {
    if (input.kind !== 'general' && input.kind !== 'mode') {
      throw new BadRequestException('kind 必须是 general 或 mode')
    }
    const name = typeof input.name === 'string' ? input.name.trim() : ''
    const description = typeof input.description === 'string' ? input.description.trim() : ''
    const body = typeof input.body === 'string' ? input.body.trim() : ''
    validateSkillFields({ name, description, body })

    const id = input.id !== undefined && input.id.trim() !== ''
      ? assertValidSkillSlug(input.id)
      : slugifySkillName(name)

    if (BUILTIN_BY_ID.has(id)) {
      throw new ConflictException(`ID「${id}」已被内置条目占用，请更换其他 ID`)
    }
    const [existing] = await this.db.select({ id: promptSkills.id }).from(promptSkills).where(eq(promptSkills.id, id))
    if (existing) {
      throw new ConflictException(`ID「${id}」已存在，请更换其他 ID`)
    }

    const allCustom = await this.db.select({ id: promptSkills.id }).from(promptSkills)
    if (allCustom.length >= MAX_CUSTOM_SKILLS) {
      throw new BadRequestException(`自定义技能与模式总数已达上限（${MAX_CUSTOM_SKILLS} 条）`)
    }

    const activation: SkillActivation = input.kind === 'mode'
      ? 'pinned'
      : isValidSkillActivation(input.activation)
        ? input.activation
        : 'on_demand'
    const references = normalizeAndValidateReferences(input.references)

    const now = new Date()
    const [row] = await this.db
      .insert(promptSkills)
      .values({ id, kind: input.kind, name, description, body, activation, references, createdAt: now, updatedAt: now })
      .returning()
    return rowToSkillDto(row!)
  }

  async updateSkill(id: string, patch: UpdateSkillInput): Promise<PromptSkillDto> {
    const clean = id.trim()
    const builtin = BUILTIN_BY_ID.get(clean)
    if (builtin) {
      if (
        builtin.kind === 'general'
        && patch.activation !== undefined
        && patch.name === undefined
        && patch.description === undefined
        && patch.body === undefined
      ) {
        if (!isValidSkillActivation(patch.activation)) {
          throw new BadRequestException(`无效的技能激活状态：${String(patch.activation)}`)
        }
        await this.updateConfig({ builtinSkillActivations: { [clean]: patch.activation } })
        return (await this.getSkill(clean))!
      }
      throw new ForbiddenException('内置条目为只读，无法修改正文；如需自定义请先复制')
    }

    const [existing] = await this.db.select().from(promptSkills).where(eq(promptSkills.id, clean))
    if (!existing) throw new NotFoundException(`找不到技能或模式：${clean}`)

    const nextName = patch.name !== undefined ? patch.name.trim() : existing.name
    const nextDesc = patch.description !== undefined ? patch.description.trim() : existing.description
    const nextBody = patch.body !== undefined ? patch.body.trim() : existing.body
    validateSkillFields({ name: nextName, description: nextDesc, body: nextBody })

    const nextActivation = patch.activation !== undefined
      ? (() => {
          if (!isValidSkillActivation(patch.activation)) {
            throw new BadRequestException(`无效的技能激活状态：${String(patch.activation)}`)
          }
          return existing.kind === 'mode' ? 'pinned' : patch.activation
        })()
      : existing.activation
    const nextReferences = patch.references !== undefined
      ? normalizeAndValidateReferences(patch.references)
      : existing.references

    const [updated] = await this.db
      .update(promptSkills)
      .set({
        name: nextName,
        description: nextDesc,
        body: nextBody,
        activation: nextActivation,
        references: nextReferences,
        updatedAt: new Date(),
      })
      .where(eq(promptSkills.id, clean))
      .returning()
    return rowToSkillDto(updated!)
  }

  async duplicateSkill(sourceId: string, input: DuplicateSkillInput): Promise<PromptSkillDto> {
    const source = await this.getSkill(sourceId)
    if (!source || source.hidden) {
      throw new NotFoundException(`找不到可复制的来源：${sourceId}`)
    }
    const newId = assertValidSkillSlug(input.id)
    const newName = input.name?.trim() || `${source.name} (副本)`
    return this.createSkill({
      id: newId,
      kind: source.kind,
      name: newName,
      description: source.description,
      body: source.body,
      activation: source.kind === 'mode' ? 'pinned' : source.activation,
      references: source.references,
    })
  }

  async deleteSkill(id: string): Promise<{ ok: true; resetDefaultMode: boolean }> {
    const clean = id.trim()
    if (BUILTIN_BY_ID.has(clean)) {
      throw new ForbiddenException('内置条目不可删除')
    }
    const [existing] = await this.db.select().from(promptSkills).where(eq(promptSkills.id, clean))
    if (!existing) throw new NotFoundException(`找不到技能或模式：${clean}`)

    await this.db.delete(promptSkills).where(eq(promptSkills.id, clean))

    let resetDefaultMode = false
    if (existing.kind === 'mode') {
      const stored = await this.readStoredConfig()
      if (stored.defaultModeId === clean) {
        await this.writeStoredConfig({ ...stored, defaultModeId: DEFAULT_MODE_ID })
        resetDefaultMode = true
      }
    }
    return { ok: true, resetDefaultMode }
  }

  async exportSkill(id: string, format?: 'zip' | 'md'): Promise<{
    filename: string
    contentType: string
    buffer: Buffer
  }> {
    const skill = await this.getSkill(id)
    if (!skill || skill.hidden) {
      throw new NotFoundException(`找不到可导出的技能或模式：${id}`)
    }
    const useZip = format === 'zip' || (format !== 'md' && skill.references.length > 0)
    return useZip ? exportSkillToZip(skill) : exportSkillToMarkdown(skill)
  }

  async importSkillFile(
    file: { buffer: Buffer; originalname?: string },
    opts?: { defaultKind?: SkillKind; conflict?: SkillImportConflictMode },
  ): Promise<SkillImportResultDto> {
    const fallbackKind: SkillKind = opts?.defaultKind === 'mode' ? 'mode' : 'general'
    const conflict: SkillImportConflictMode = opts?.conflict ?? 'fail'
    const parsed = parseUploadedSkillFile(file, fallbackKind)
    const desiredId = parsed.id ?? slugifySkillName(parsed.name)
    const fields = {
      name: parsed.name,
      description: parsed.description,
      body: parsed.body,
      activation: parsed.activation,
      references: parsed.references,
    }

    const existing = await this.getSkill(desiredId)
    if (!existing) {
      const created = await this.createSkill({ id: desiredId, kind: parsed.kind, ...fields })
      return { skill: created, replaced: false, importedReferences: created.references.length }
    }

    if (conflict === 'overwrite') {
      if (existing.trust !== 'user' || existing.kind !== parsed.kind) {
        throw new ForbiddenException(`ID「${desiredId}」为内置只读条目或类型不匹配，不可覆盖`)
      }
      const updated = await this.updateSkill(desiredId, fields)
      return { skill: updated, replaced: true, importedReferences: updated.references.length }
    }

    if (conflict === 'rename') {
      let suffix = 2
      let candidate = ''
      while (suffix < 200) {
        const base = desiredId.slice(0, 48 - String(suffix).length - 1).replace(/-+$/, '') || 'skill'
        candidate = `${base}-${suffix}`
        if (!(await this.getSkill(candidate))) break
        suffix += 1
      }
      const created = await this.createSkill({ id: candidate, kind: parsed.kind, ...fields })
      return { skill: created, replaced: false, renamedFrom: desiredId, importedReferences: created.references.length }
    }

    throw new ConflictException({
      code: 'already_exists',
      existingId: existing.id,
      existingTrust: existing.trust,
      existingKind: existing.kind,
      resolvedKind: parsed.kind,
      message: `ID「${existing.id}」已存在（${existing.trust === 'system' ? '内置只读' : '自定义'}），请选择自动重命名或覆盖`,
    })
  }

  async hasOnDemandGeneralSkills(): Promise<boolean> {
    const skills = await this.listSkills('general')
    return skills.some(s => s.activation === 'on_demand')
  }

  async hasReadableReferencesForSession(modeSnapshot?: ConversationModeSnapshot | null): Promise<boolean> {
    if (modeSnapshot?.references && modeSnapshot.references.length > 0) return true
    const general = await this.listSkills('general')
    return general.some(s => s.activation !== 'off' && s.references.length > 0)
  }

  async assembleSystemPrompt(opts: {
    modeId: string
    modeSnapshot?: ConversationModeSnapshot | null
  }): Promise<string> {
    const [cfg, generalSkills, mode] = await Promise.all([
      this.getConfig(),
      this.listSkills('general'),
      opts.modeSnapshot ? Promise.resolve(opts.modeSnapshot) : this.resolveModeSnapshot(opts.modeId),
    ])
    return assembleFourLayerSystemPrompt({
      systemPromptL1: cfg.systemPrompt,
      generalSkills,
      mode,
      enforceChineseThinking: cfg.enforceChineseThinking,
    })
  }

  async resolveSlashSkills(text: string): Promise<SkillInvokePart[]> {
    if (!text || !text.includes('/')) return []
    const generalSkills = await this.listSkills('general')
    return resolveSlashSkillsFromList(text, generalSkills)
  }
}
