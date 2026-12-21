import {
  BadRequestException,
  ConflictException,
  Inject,
  Injectable,
  NotFoundException,
  Optional,
} from '@nestjs/common'
import { and, desc, eq } from 'drizzle-orm'
import { isMaterialRole } from 'agent-comfyui-workbench-core/materials'
import type { MaterialRole } from 'agent-comfyui-workbench-core/materials'
import type {
  ApproveMemoryProposalInput,
  MemoryProposalAppliedResult,
  MemoryProposalDto,
  MemoryProposalPayload,
  MemoryProposalTargetType,
} from '@atelier/shared'
import { AssetsService } from '../assets/assets.service.js'
import { DRIZZLE } from '../database/database.module.js'
import type { AtelierDb } from '../database/database.module.js'
import { conversations, memoryProposals } from '../database/schema.js'
import { ConversationEventBus } from '../events/conversation-event-bus.service.js'
import { assertUuid } from '../http-security.js'
import { MaterialsService } from '../materials/materials.service.js'
import { PromptsService } from '../prompts/prompts.service.js'
import { WorkbenchService } from '../workbench/workbench.service.js'
import { WorkflowsService } from '../workflows/workflows.service.js'
import {
  assertWorkflowSkillBytes,
  buildExistingPreview,
  cleanStringList,
  MATERIAL_PROMPT_MAX_LEN,
  mergeWorkflowSkillContent,
  readOptionalStringEdit,
  resolveProposalImageTarget,
  toMemoryProposalDto,
  upsertSkillReferenceList,
  validateApproveEdits,
} from './memory-helpers.js'

export interface CreateMemoryProposalInput {
  conversationId: string
  targetType: MemoryProposalTargetType
  title?: string
  rationale?: string
  // workflow_skill
  workflowId?: string
  mode?: 'append' | 'replace'
  content?: string
  // skill_reference
  skillId?: string
  referencePath?: string
  referenceDescription?: string
  // personal_material
  assetId?: string
  promptId?: string
  artifactIndex?: number
  name?: string
  role?: string
  en?: string
  taxonomy?: string[]
  tags?: string[]
  prompt?: string
  negativePrompt?: string
  description?: string
  adult?: boolean
}

@Injectable()
export class MemoryService {
  private readonly queues = new Map<string, Promise<void>>()

  constructor(
    @Inject(DRIZZLE) private readonly db: AtelierDb,
    @Inject(WorkbenchService) private readonly workbench: WorkbenchService,
    @Inject(WorkflowsService) private readonly workflows: WorkflowsService,
    @Optional() @Inject(PromptsService) private readonly prompts?: PromptsService,
    @Optional() @Inject(MaterialsService) private readonly materials?: MaterialsService,
    @Optional() @Inject(AssetsService) private readonly assets?: AssetsService,
    @Optional() @Inject(ConversationEventBus) private readonly eventBus?: ConversationEventBus,
  ) {}

  private serialize<T>(proposalId: string, fn: () => Promise<T>): Promise<T> {
    const prev = this.queues.get(proposalId) ?? Promise.resolve()
    const run = prev.catch(() => undefined).then(fn)
    const tail = run.then(() => undefined, () => undefined)
    this.queues.set(proposalId, tail)
    void tail.finally(() => {
      if (this.queues.get(proposalId) === tail) this.queues.delete(proposalId)
    })
    return run
  }

  private publish(row: typeof memoryProposals.$inferSelect): MemoryProposalDto {
    const dto = toMemoryProposalDto(row)
    this.eventBus?.publish(row.conversationId, {
      type: 'memory_proposal_updated',
      conversationId: row.conversationId,
      proposal: dto,
    })
    return dto
  }

  async listByConversation(conversationId: string): Promise<MemoryProposalDto[]> {
    assertUuid(conversationId, 'conversationId')
    const rows = await this.db
      .select()
      .from(memoryProposals)
      .where(eq(memoryProposals.conversationId, conversationId))
      .orderBy(desc(memoryProposals.createdAt))
      .limit(100)
    return rows.map(toMemoryProposalDto)
  }

  async hasForConversation(conversationId: string): Promise<boolean> {
    const rows = await this.db
      .select({ id: memoryProposals.id })
      .from(memoryProposals)
      .where(eq(memoryProposals.conversationId, conversationId))
      .limit(1)
    return rows.length > 0
  }

  async getById(proposalId: string): Promise<MemoryProposalDto> {
    assertUuid(proposalId, 'proposalId')
    const [row] = await this.db.select().from(memoryProposals).where(eq(memoryProposals.id, proposalId))
    if (!row) throw new NotFoundException(`找不到记忆提案：${proposalId}`)
    return toMemoryProposalDto(row)
  }

  async createProposal(input: CreateMemoryProposalInput): Promise<MemoryProposalDto> {
    assertUuid(input?.conversationId, 'conversationId')
    const [conv] = await this.db
      .select({ id: conversations.id })
      .from(conversations)
      .where(eq(conversations.id, input.conversationId))
    if (!conv) throw new NotFoundException('会话不存在')

    const rationale = typeof input.rationale === 'string' ? input.rationale.trim().slice(0, 800) : ''
    let payload: MemoryProposalPayload
    let defaultTitle: string

    if (input.targetType === 'workflow_skill') {
      const workflowId = typeof input.workflowId === 'string' ? input.workflowId.trim() : ''
      if (!workflowId) throw new BadRequestException('workflow_skill 提案必须指定 workflowId')
      const mode: 'append' | 'replace' = input.mode === 'replace' ? 'replace' : 'append'
      const content = typeof input.content === 'string' ? input.content.trim() : ''
      if (!content) throw new BadRequestException('workflow_skill 提案的 content 不能为空')

      const snap = this.workflows.getSkillSnapshot(workflowId)
      const merged = mergeWorkflowSkillContent(snap.skill, content, mode)
      assertWorkflowSkillBytes(merged)

      payload = {
        targetType: 'workflow_skill',
        workflowId: snap.workflowId,
        workflowTitle: snap.title || snap.workflowId,
        mode,
        content,
        baseSkillHash: snap.skillHash,
        existingPreview: buildExistingPreview(snap.skill),
      }
      defaultTitle = `沉淀工作流经验：${snap.title || snap.workflowId}`
    } else if (input.targetType === 'skill_reference') {
      if (!this.prompts) throw new BadRequestException('提示词技能服务未就绪')
      const skillId = typeof input.skillId === 'string' ? input.skillId.trim() : ''
      if (!skillId) throw new BadRequestException('skill_reference 提案必须指定 skillId')
      const skill = await this.prompts.getSkill(skillId)
      if (!skill) throw new NotFoundException(`找不到技能或创作模式：${skillId}`)
      if (skill.trust !== 'user' || skill.hidden === true) {
        throw new BadRequestException(`「${skill.name}」为内置只读条目，请先复制为自定义条目后再添加参考文档`)
      }
      const referencePath = typeof input.referencePath === 'string' ? input.referencePath.trim() : ''
      const content = typeof input.content === 'string' ? input.content.trim() : ''
      if (!referencePath || !content) throw new BadRequestException('必须提供 referencePath 与非空 content')
      const referenceDescription = typeof input.referenceDescription === 'string'
        ? input.referenceDescription.trim().slice(0, 200)
        : ''
      const { normPath, existedBefore } = upsertSkillReferenceList(skill.references, {
        referencePath,
        description: referenceDescription,
        content,
      })

      payload = {
        targetType: 'skill_reference',
        skillId: skill.id,
        skillName: skill.name,
        skillKind: skill.kind,
        referencePath: normPath,
        referenceDescription,
        content,
        existedBefore,
      }
      defaultTitle = `${existedBefore ? '更新' : '新增'}参考文档：${skill.name} / ${normPath}`
    } else if (input.targetType === 'personal_material') {
      if (!this.materials) throw new BadRequestException('素材库服务未就绪')
      const name = typeof input.name === 'string' ? input.name.trim().slice(0, 80) : ''
      if (!name) throw new BadRequestException('personal_material 提案必须指定名称 name')
      const roleRaw = typeof input.role === 'string' && input.role.trim() ? input.role.trim() : 'character'
      if (!isMaterialRole(roleRaw)) throw new BadRequestException(`无效的素材分类 role：${roleRaw}`)
      const role = roleRaw as MaterialRole

      const resolvedImg = await resolveProposalImageTarget(
        { db: this.db, workbench: this.workbench, assets: this.assets },
        { assetId: input.assetId, promptId: input.promptId, artifactIndex: input.artifactIndex },
      )
      const prompt = ((typeof input.prompt === 'string' ? input.prompt.trim() : '') || resolvedImg.positivePrompt || '').slice(0, MATERIAL_PROMPT_MAX_LEN)
      const negativePrompt = ((typeof input.negativePrompt === 'string' ? input.negativePrompt.trim() : '') || resolvedImg.negativePrompt || '').slice(0, MATERIAL_PROMPT_MAX_LEN)
      const description = typeof input.description === 'string' ? input.description.trim().slice(0, 1000) : ''
      if (!resolvedImg.imagePath && !prompt && !description) {
        throw new BadRequestException('纯文本素材提案必须至少包含 prompt 或 description')
      }

      const defaultTax = role === 'character' ? ['原创角色', 'OC'] : ['默认分类']
      const taxonomy = cleanStringList(input.taxonomy, 2, 32)
      const tags = cleanStringList(input.tags, 16, 40)
      const en = typeof input.en === 'string' && input.en.trim() ? input.en.trim().slice(0, 80) : undefined

      let duplicateNameWarning: string | undefined
      try {
        const hits = this.materials.search({ pack: 'personal', query: name, limit: 10 })
        if (hits.items.some(it => it.name.trim().toLowerCase() === name.toLowerCase())) {
          duplicateNameWarning = `个人素材库中已存在名为「${name}」的条目，确认后将新建一条独立素材`
        }
      } catch {
        // Non-blocking check
      }

      payload = {
        targetType: 'personal_material',
        ...(resolvedImg.assetId ? { assetId: resolvedImg.assetId } : {}),
        ...(resolvedImg.promptId ? { promptId: resolvedImg.promptId } : {}),
        ...(resolvedImg.artifactIndex !== undefined ? { artifactIndex: resolvedImg.artifactIndex } : {}),
        ...(resolvedImg.imagePath ? { imagePath: resolvedImg.imagePath } : {}),
        name,
        role,
        ...(en ? { en } : {}),
        taxonomy: taxonomy.length > 0 ? taxonomy : defaultTax,
        tags,
        prompt,
        negativePrompt,
        description,
        ...(input.adult === true ? { adult: true } : {}),
        ...(duplicateNameWarning ? { duplicateNameWarning } : {}),
      }
      defaultTitle = `沉淀个人素材：${name}`
    } else {
      throw new BadRequestException(`不支持的提案类型：${String(input.targetType)}`)
    }

    const title = (typeof input.title === 'string' && input.title.trim() ? input.title.trim() : defaultTitle).slice(0, 120)
    const [inserted] = await this.db
      .insert(memoryProposals)
      .values({
        conversationId: input.conversationId,
        targetType: input.targetType,
        status: 'pending',
        title,
        rationale,
        payload,
      })
      .returning()

    return this.publish(inserted!)
  }

  async approveProposal(proposalId: string, edits?: ApproveMemoryProposalInput): Promise<MemoryProposalDto> {
    assertUuid(proposalId, 'proposalId')
    return this.serialize(proposalId, () => this.approveUnlocked(proposalId, edits))
  }

  private async approveUnlocked(proposalId: string, edits?: ApproveMemoryProposalInput): Promise<MemoryProposalDto> {
    const [row] = await this.db.select().from(memoryProposals).where(eq(memoryProposals.id, proposalId))
    if (!row) throw new NotFoundException(`找不到记忆提案：${proposalId}`)
    if (row.status !== 'pending') {
      throw new ConflictException(`该提案已处于 ${row.status} 状态，不可重复审批`)
    }
    validateApproveEdits(edits)

    const claimProposal = async (): Promise<typeof memoryProposals.$inferSelect> => {
      const now = new Date()
      const [claimed] = await this.db
        .update(memoryProposals)
        .set({ status: 'applied', error: null, updatedAt: now, resolvedAt: now })
        .where(and(eq(memoryProposals.id, proposalId), eq(memoryProposals.status, 'pending')))
        .returning()
      if (!claimed) throw new ConflictException('提案状态已变更，请刷新重试')
      return claimed
    }

    const revertClaim = async (err: unknown): Promise<void> => {
      const msg = (err instanceof Error ? err.message : String(err)).slice(0, 500)
      await this.db
        .update(memoryProposals)
        .set({ status: 'pending', resolvedAt: null, error: msg, updatedAt: new Date() })
        .where(eq(memoryProposals.id, proposalId))
        .catch(() => undefined)
    }

    let claimed: typeof memoryProposals.$inferSelect
    let nextPayload: MemoryProposalPayload = row.payload
    let appliedResult: MemoryProposalAppliedResult

    if (row.payload.targetType === 'workflow_skill') {
      const p = row.payload
      const mode: 'append' | 'replace' = edits?.mode ?? p.mode
      const editedContent = readOptionalStringEdit(edits?.content, 'content')
      const content = editedContent !== undefined ? editedContent : p.content
      if (!content) throw new BadRequestException('写入内容不能为空')

      const snap = this.workflows.getSkillSnapshot(p.workflowId)
      if (!edits?.forceOverwrite && snap.skillHash !== p.baseSkillHash) {
        throw new ConflictException({
          ok: false,
          error: 'skill_hash_mismatch',
          currentSkillHash: snap.skillHash,
          currentSkillPreview: buildExistingPreview(snap.skill, 800),
          message: `工作流「${snap.title || snap.workflowId}」的 Skill 在提案创建后已变更，请核对最新内容或选择强制覆盖`,
        })
      }

      const finalSkill = mergeWorkflowSkillContent(snap.skill, content, mode)
      assertWorkflowSkillBytes(finalSkill)

      claimed = await claimProposal()
      try {
        this.workflows.update(p.workflowId, {
          skill: finalSkill,
          ...(!edits?.forceOverwrite && p.baseSkillHash !== '' ? { expectSkillHash: p.baseSkillHash } : {}),
        })
      } catch (err) {
        await revertClaim(err)
        throw err
      }
      nextPayload = { ...p, mode, content }
      appliedResult = {
        workflowId: p.workflowId,
        message: `已写入工作流「${snap.title || p.workflowId}」Skill，并已触发知识库增量重索引`,
      }
    } else if (row.payload.targetType === 'skill_reference') {
      if (!this.prompts) throw new BadRequestException('提示词技能服务未就绪')
      const p = row.payload
      const editedContent = readOptionalStringEdit(edits?.content, 'content')
      const editedDesc = readOptionalStringEdit(edits?.referenceDescription, 'referenceDescription', 200)
      const content = editedContent !== undefined ? editedContent : p.content
      const referenceDescription = editedDesc !== undefined ? editedDesc : p.referenceDescription
      if (!content) throw new BadRequestException('参考文档内容不能为空')

      const preSkill = await this.prompts.getSkill(p.skillId)
      if (!preSkill) throw new NotFoundException(`目标技能已不存在：${p.skillId}`)
      if (preSkill.trust !== 'user' || preSkill.hidden === true) {
        throw new BadRequestException('目标为内置只读条目，不可写入参考文档')
      }
      // Validate path/content/limits before claiming
      upsertSkillReferenceList(preSkill.references, {
        referencePath: p.referencePath,
        description: referenceDescription,
        content,
      })

      claimed = await claimProposal()
      try {
        const result = await this.serialize(`skill:${p.skillId}`, async () => {
          const freshSkill = await this.prompts!.getSkill(p.skillId)
          if (!freshSkill) throw new NotFoundException(`目标技能已不存在：${p.skillId}`)
          if (freshSkill.trust !== 'user' || freshSkill.hidden === true) {
            throw new BadRequestException('目标为内置只读条目，不可写入参考文档')
          }
          const { nextRefs, normPath } = upsertSkillReferenceList(freshSkill.references, {
            referencePath: p.referencePath,
            description: referenceDescription,
            content,
          })
          await this.prompts!.updateSkill(freshSkill.id, { references: nextRefs })
          return { skill: freshSkill, normPath }
        })
        nextPayload = { ...p, referencePath: result.normPath, referenceDescription, content }
        appliedResult = {
          skillId: result.skill.id,
          referencePath: result.normPath,
          message: result.skill.kind === 'mode'
            ? `已写入创作模式「${result.skill.name}」参考文档 ${result.normPath}（新建对话后生效）`
            : `已写入通用技能「${result.skill.name}」参考文档 ${result.normPath}`,
        }
      } catch (err) {
        await revertClaim(err)
        throw err
      }
    } else {
      if (!this.materials) throw new BadRequestException('素材库服务未就绪')
      const p = row.payload
      const editedName = readOptionalStringEdit(edits?.name, 'name', 80)
      const name = editedName !== undefined ? editedName : p.name
      if (!name) throw new BadRequestException('素材名称不能为空')
      const roleRaw = edits?.role ?? p.role
      if (!isMaterialRole(roleRaw)) throw new BadRequestException(`无效的素材分类 role：${String(roleRaw)}`)
      const role = roleRaw as MaterialRole
      const editedEn = readOptionalStringEdit(edits?.en, 'en', 80)
      const en = editedEn !== undefined ? editedEn : (p.en ?? '')
      const taxonomy = edits?.taxonomy !== undefined ? cleanStringList(edits.taxonomy, 2, 32) : p.taxonomy
      const finalTaxonomy = taxonomy.length > 0 ? taxonomy : (role === 'character' ? ['原创角色', 'OC'] : ['默认分类'])
      const tags = edits?.tags !== undefined ? cleanStringList(edits.tags, 16, 40) : p.tags
      const editedPrompt = readOptionalStringEdit(edits?.prompt, 'prompt', MATERIAL_PROMPT_MAX_LEN)
      const prompt = editedPrompt !== undefined ? editedPrompt : p.prompt.slice(0, MATERIAL_PROMPT_MAX_LEN)
      const editedNeg = readOptionalStringEdit(edits?.negativePrompt, 'negativePrompt', MATERIAL_PROMPT_MAX_LEN)
      const negativePrompt = editedNeg !== undefined ? editedNeg : p.negativePrompt.slice(0, MATERIAL_PROMPT_MAX_LEN)
      const editedDesc = readOptionalStringEdit(edits?.description, 'description', 1000)
      const description = editedDesc !== undefined ? editedDesc : p.description
      const adult = edits?.adult !== undefined ? edits.adult : Boolean(p.adult)

      const resolvedImg = await resolveProposalImageTarget(
        { db: this.db, workbench: this.workbench, assets: this.assets },
        { assetId: p.assetId, promptId: p.promptId, artifactIndex: p.artifactIndex, ensureIngested: true },
      )
      if ((p.assetId || p.promptId) && !resolvedImg.assetId) {
        throw new BadRequestException('无法将关联成图入库为资产，请稍后重试或从资产库手动保存')
      }
      if (!resolvedImg.assetId && !prompt && !description) {
        throw new BadRequestException('纯文本素材必须至少包含 prompt 或 description')
      }

      claimed = await claimProposal()
      let created: { entry: { id: string; ref: string } }
      try {
        created = await this.materials.createPersonalEntry({
          name,
          role,
          ...(en ? { en } : {}),
          taxonomy: finalTaxonomy,
          tags,
          prompt,
          negativePrompt,
          description,
          adult,
          ...(resolvedImg.assetId
            ? { fromAssetId: resolvedImg.assetId, fromAssetSlot: 'default', fromAssetLabel: '参考图' }
            : {}),
        })
      } catch (err) {
        await revertClaim(err)
        throw err
      }
      const { en: _prevEn, ...restP } = p
      void _prevEn
      nextPayload = {
        ...restP,
        ...(resolvedImg.assetId ? { assetId: resolvedImg.assetId } : {}),
        ...(resolvedImg.imagePath ? { imagePath: resolvedImg.imagePath } : {}),
        name,
        role,
        ...(en ? { en } : {}),
        taxonomy: finalTaxonomy,
        tags,
        prompt,
        negativePrompt,
        description,
        adult,
      }
      appliedResult = {
        materialId: created.entry.id,
        materialRef: created.entry.ref,
        message: `已保存为个人素材「${name}」（${created.entry.ref}），并已触发知识库增量重索引`,
      }
    }

    const [finalRow] = await this.db
      .update(memoryProposals)
      .set({
        payload: nextPayload,
        appliedResult,
        error: null,
        updatedAt: new Date(),
      })
      .where(eq(memoryProposals.id, proposalId))
      .returning()
    return this.publish(finalRow ?? claimed)
  }

  async rejectProposal(proposalId: string): Promise<MemoryProposalDto> {
    assertUuid(proposalId, 'proposalId')
    return this.serialize(proposalId, async () => {
      const [row] = await this.db.select().from(memoryProposals).where(eq(memoryProposals.id, proposalId))
      if (!row) throw new NotFoundException(`找不到记忆提案：${proposalId}`)
      if (row.status !== 'pending') return toMemoryProposalDto(row)
      const now = new Date()
      const [updated] = await this.db
        .update(memoryProposals)
        .set({ status: 'rejected', error: null, updatedAt: now, resolvedAt: now })
        .where(and(eq(memoryProposals.id, proposalId), eq(memoryProposals.status, 'pending')))
        .returning()
      if (!updated) {
        const [fresh] = await this.db.select().from(memoryProposals).where(eq(memoryProposals.id, proposalId))
        return toMemoryProposalDto(fresh ?? row)
      }
      return this.publish(updated)
    })
  }
}
