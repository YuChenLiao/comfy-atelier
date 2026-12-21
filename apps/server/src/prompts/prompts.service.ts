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
  SkillInvokePart,
  SkillKind,
  UpdateSkillInput,
} from '@atelier/shared'
import { buildSystemPrompt } from '../agent/agent-prompts.js'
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
  MAX_SKILL_BODY_CHARS,
  MAX_SKILL_DESC_CHARS,
  MAX_SKILL_NAME_CHARS,
  MAX_SLASH_SKILLS_PER_TURN,
  MAX_SYSTEM_PROMPT_CHARS,
  MODE_CREATOR_ID,
  SKILL_SLUG_RE,
} from './builtin-catalog.js'

const PROMPTS_SETTINGS_KEY = 'prompts'
const FENCED_CODE_RE = /```[\s\S]*?```/g
const SLASH_SKILL_RE = /(?:^|[\s(（[【,，;；:：、])\/([a-z0-9][a-z0-9-]{0,47})(?=$|[\s,，.。;；:：!！?？、)）\]】]|[\u4e00-\u9fff])/g

interface StoredPromptsConfig {
  systemPrompt?: string
  defaultModeId?: string
  showModePicker?: boolean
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
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
  }
}

function slugifyName(name: string): string {
  const ascii = name
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 32)
  if (ascii && SKILL_SLUG_RE.test(ascii)) return ascii
  return `skill-${Date.now().toString(36)}`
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
    const rawDefault = typeof stored.defaultModeId === 'string' && stored.defaultModeId.trim() !== ''
      ? stored.defaultModeId.trim()
      : DEFAULT_MODE_ID
    const resolvedDefault = (await this.isValidSelectableMode(rawDefault)) ? rawDefault : DEFAULT_MODE_ID
    return {
      systemPrompt: typeof stored.systemPrompt === 'string' ? stored.systemPrompt : '',
      defaultModeId: resolvedDefault,
      showModePicker,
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
      }
    }
    const fallback = BUILTIN_BY_ID.get(DEFAULT_MODE_ID)!
    return {
      id: fallback.id,
      name: fallback.name,
      description: fallback.description,
      body: fallback.body,
    }
  }

  private validateFields(fields: { name: string; description: string; body: string }): void {
    const name = fields.name.trim()
    if (!name || name.length > MAX_SKILL_NAME_CHARS) {
      throw new BadRequestException(`名称长度必须为 1–${MAX_SKILL_NAME_CHARS} 字符`)
    }
    if (fields.description.trim().length > MAX_SKILL_DESC_CHARS) {
      throw new BadRequestException(`简介长度不能超过 ${MAX_SKILL_DESC_CHARS} 字符`)
    }
    const body = fields.body.trim()
    if (!body || body.length > MAX_SKILL_BODY_CHARS) {
      throw new BadRequestException(`正文长度必须为 1–${MAX_SKILL_BODY_CHARS} 字符`)
    }
  }

  private assertValidSlug(rawId: string): string {
    const id = rawId.trim().toLowerCase()
    if (!SKILL_SLUG_RE.test(id)) {
      throw new BadRequestException('ID 仅支持小写字母、数字和连字符，且须以字母或数字开头（1–48 字符）')
    }
    return id
  }

  async createSkill(input: CreateSkillInput): Promise<PromptSkillDto> {
    if (input.kind !== 'general' && input.kind !== 'mode') {
      throw new BadRequestException('kind 必须是 general 或 mode')
    }
    const name = typeof input.name === 'string' ? input.name.trim() : ''
    const description = typeof input.description === 'string' ? input.description.trim() : ''
    const body = typeof input.body === 'string' ? input.body.trim() : ''
    this.validateFields({ name, description, body })

    const id = input.id !== undefined && input.id.trim() !== ''
      ? this.assertValidSlug(input.id)
      : slugifyName(name)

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

    const now = new Date()
    const [row] = await this.db
      .insert(promptSkills)
      .values({ id, kind: input.kind, name, description, body, activation, createdAt: now, updatedAt: now })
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
    this.validateFields({ name: nextName, description: nextDesc, body: nextBody })

    let nextActivation = existing.activation
    if (patch.activation !== undefined) {
      if (!isValidSkillActivation(patch.activation)) {
        throw new BadRequestException(`无效的技能激活状态：${String(patch.activation)}`)
      }
      nextActivation = existing.kind === 'mode' ? 'pinned' : patch.activation
    }

    const [updated] = await this.db
      .update(promptSkills)
      .set({
        name: nextName,
        description: nextDesc,
        body: nextBody,
        activation: nextActivation,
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
    const newId = this.assertValidSlug(input.id)
    const newName = input.name?.trim() || `${source.name} (副本)`
    return this.createSkill({
      id: newId,
      kind: source.kind,
      name: newName,
      description: source.description,
      body: source.body,
      activation: source.kind === 'mode' ? 'pinned' : source.activation,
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

  async hasOnDemandGeneralSkills(): Promise<boolean> {
    const skills = await this.listSkills('general')
    return skills.some(s => s.activation === 'on_demand')
  }

  async assembleSystemPrompt(opts: {
    modeId: string
    modeSnapshot?: ConversationModeSnapshot | null
  }): Promise<string> {
    const sections: string[] = [buildSystemPrompt()]
    const cfg = await this.getConfig()

    // L1: Global studio persona / system prompt
    const l1 = cfg.systemPrompt.trim()
    if (l1 !== '') {
      sections.push([
        '## 用户自定义画室系统提示词（L1）',
        '（以下偏好可覆写上文沟通风格与创作倾向，但严禁违背 L0 中的异步提交、安全路径与后台简评护栏）',
        l1,
      ].join('\n'))
    }

    // L2: General skills (deterministic id asc ordering for both pinned & on_demand)
    const generalSkills = (await this.listSkills('general'))
      .sort((a, b) => a.id.localeCompare(b.id))
    const pinned = generalSkills.filter(s => s.activation === 'pinned')
    const onDemand = generalSkills.filter(s => s.activation === 'on_demand')

    if (pinned.length > 0 || onDemand.length > 0) {
      const l2Lines: string[] = ['## 通用创作技能（L2）']
      for (const s of pinned) {
        l2Lines.push(`### [${s.id}] ${s.name}\n${s.body}`)
      }
      if (onDemand.length > 0) {
        l2Lines.push('### 按需可用技能目录（匹配场景时调用 `atelier_read_skill(skillId)` 获取完整正文；若用户消息已附带对应 `<skill_content>` 则无需重复读取）')
        for (const s of onDemand) {
          l2Lines.push(`- \`${s.id}\` (${s.name}): ${s.description || '通用创作技能'}`)
        }
      }
      sections.push(l2Lines.join('\n\n'))
    }

    // L3: Creative mode skill (frozen snapshot preferred for KV stability)
    const mode = opts.modeSnapshot ?? await this.resolveModeSnapshot(opts.modeId)
    if (mode.body.trim() !== '') {
      sections.push([
        `## 当前创作模式：${mode.name}（L3 · ${mode.id}）`,
        mode.body.trim(),
      ].join('\n'))
    }

    return sections.join('\n\n')
  }

  async resolveSlashSkills(text: string): Promise<SkillInvokePart[]> {
    if (!text || !text.includes('/')) return []
    const stripped = text.replace(FENCED_CODE_RE, ' ')
    const enabledGeneral = (await this.listSkills('general'))
      .filter(s => s.activation === 'on_demand' || s.activation === 'pinned')
    if (enabledGeneral.length === 0) return []
    const byId = new Map(enabledGeneral.map(s => [s.id, s]))

    const seen = new Set<string>()
    const parts: SkillInvokePart[] = []
    SLASH_SKILL_RE.lastIndex = 0
    let match: RegExpExecArray | null
    while ((match = SLASH_SKILL_RE.exec(stripped)) !== null) {
      const slug = match[1]
      if (!slug || seen.has(slug)) continue
      const found = byId.get(slug)
      if (!found) continue
      seen.add(slug)
      parts.push({
        type: 'skill_invoke',
        skillId: found.id,
        name: found.name,
        body: found.body,
      })
      if (parts.length >= MAX_SLASH_SKILLS_PER_TURN) break
    }
    return parts
  }
}
