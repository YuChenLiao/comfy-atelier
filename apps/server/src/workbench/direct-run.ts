import crypto from 'node:crypto'
import path from 'node:path'
import { BadRequestException, ForbiddenException, NotFoundException } from '@nestjs/common'
import { eq } from 'drizzle-orm'
import {
  getSharedSkillReadGate,
  isSafeWorkflowId,
  normalizedPresets,
  readEntry,
} from 'agent-comfyui-workbench-core/workflow'
import type { DirectRunResult, GenerationRunDto } from '@atelier/shared'
import type { AtelierDb } from '../database/database.module.js'
import { assets, conversations } from '../database/schema.js'
import type { ConversationEventBus } from '../events/conversation-event-bus.service.js'
import { assertUuid } from '../http-security.js'
import { upsertAndRegisterRun } from './run-persistence.js'
import { normalizeRunArtifacts } from './run-state.js'
import type { WorkbenchService } from './workbench.service.js'

const MAX_DIRECT_RUN_COUNT = 4
const SEED_NAME_RE = /(?:^|_)seed(?:_\d+)?$|^(?:noise_seed|random_seed|refiner_seed)(?:_\d+)?$/i
const MEDIA_SLOT_TYPES = new Set(['image', 'mask', 'audio', 'video'])

export interface DirectRunDeps {
  db: AtelierDb
  workbench: WorkbenchService
  eventBus?: ConversationEventBus
  registerCallConversation: (callId: string, conversationId: string) => void
  unregisterCallConversation: (callId: string) => void
  onRunRegistered: (promptId: string, conversationId: string) => Promise<void>
}

function hasPathSyntax(raw: string): boolean {
  return raw.includes('/') || raw.includes('\\') || raw.includes('..') || /^[a-zA-Z]:/.test(raw)
}

function randomSeedInt(): number {
  return Math.floor(Math.random() * 2_147_483_647)
}

export async function executeDirectRun(
  deps: DirectRunDeps,
  rawInput: unknown,
): Promise<DirectRunResult> {
  if (!rawInput || typeof rawInput !== 'object' || Array.isArray(rawInput)) {
    throw new BadRequestException('请求体必须是 JSON 对象')
  }
  const body = rawInput as Record<string, unknown>

  const workflowId = typeof body.workflowId === 'string' ? body.workflowId.trim() : ''
  if (!workflowId || !isSafeWorkflowId(workflowId)) {
    throw new BadRequestException(`工作流 ID 非法：${workflowId || '(空)'}`)
  }

  if (!body.vars || typeof body.vars !== 'object' || Array.isArray(body.vars)) {
    throw new BadRequestException('字段 vars 必须是对象')
  }

  let count = 1
  if (body.count !== undefined) {
    if (typeof body.count !== 'number' || !Number.isInteger(body.count) || body.count < 1 || body.count > MAX_DIRECT_RUN_COUNT) {
      throw new BadRequestException(`字段 count 必须是 1..${MAX_DIRECT_RUN_COUNT} 的整数`)
    }
    count = body.count
  }

  let seedMode: 'keep' | 'random' = count > 1 ? 'random' : 'keep'
  if (body.seedMode !== undefined) {
    if (body.seedMode !== 'keep' && body.seedMode !== 'random') {
      throw new BadRequestException('字段 seedMode 仅支持 keep 或 random')
    }
    seedMode = body.seedMode
  }

  let preset: string | undefined
  if (body.preset !== undefined) {
    if (typeof body.preset !== 'string' || body.preset.trim().length > 128) {
      throw new BadRequestException('字段 preset 格式无效')
    }
    const clean = body.preset.trim()
    if (clean !== '') preset = clean
  }

  if (body.conversationId !== undefined && body.conversationId !== null && typeof body.conversationId !== 'string') {
    throw new BadRequestException('字段 conversationId 必须是字符串')
  }

  if (body.sourcePromptId !== undefined && body.sourcePromptId !== null) {
    if (typeof body.sourcePromptId !== 'string' || body.sourcePromptId.trim().length > 128) {
      throw new BadRequestException('字段 sourcePromptId 格式无效')
    }
  }
  let sourcePromptId = typeof body.sourcePromptId === 'string' ? body.sourcePromptId.trim() : ''
  const rawSourceAssetId = typeof body.sourceAssetId === 'string' ? body.sourceAssetId.trim() : ''
  const sourceAssetId = rawSourceAssetId ? assertUuid(rawSourceAssetId, 'sourceAssetId') : ''
  if (sourceAssetId && !sourcePromptId) {
    const [srcAsset] = await deps.db
      .select({ promptId: assets.promptId })
      .from(assets)
      .where(eq(assets.id, sourceAssetId))
    if (srcAsset?.promptId) sourcePromptId = srcAsset.promptId
  }

  const entry = readEntry(deps.workbench.runtime.workflowsDir, workflowId)
  if (!entry) {
    throw new NotFoundException(`找不到工作流：${workflowId}`)
  }
  if (entry.surface.enabled === false) {
    throw new BadRequestException(`工作流「${entry.surface.title || workflowId}」已停用，请先在工作流面板启用`)
  }

  const presetsMap = normalizedPresets(entry.meta?.presets)
  const presetBaseVars = preset ? presetsMap[preset] : undefined

  const mediaSlots = new Set<string>()
  const seedSlots = new Set<string>()
  for (const slot of entry.surface.inputs) {
    if (MEDIA_SLOT_TYPES.has(slot.type)) mediaSlots.add(slot.name)
    if (SEED_NAME_RE.test(slot.name)) seedSlots.add(slot.name)
  }

  const sanitizedVars: Record<string, unknown> = {}
  for (const [key, value] of Object.entries(body.vars as Record<string, unknown>)) {
    if (value === undefined) continue
    if (mediaSlots.has(key) && typeof value === 'string') {
      const trimmed = value.trim()
      if (trimmed === '') continue
      const upload = deps.workbench.resolveUpload(trimmed)
      if (upload) {
        sanitizedVars[key] = upload.path
      } else if (hasPathSyntax(trimmed)) {
        const resolved = path.resolve(trimmed)
        if (!deps.workbench.isAuthorizedPath(resolved)) {
          throw new ForbiddenException(`槽位 ${key} 的文件路径未通过授权校验`)
        }
        sanitizedVars[key] = resolved
      } else {
        sanitizedVars[key] = trimmed
      }
      continue
    }
    sanitizedVars[key] = value
  }

  const runTool = deps.workbench.getTools().find(t => t.name === 'comfyui_run')
  if (!runTool) {
    throw new BadRequestException('当前运行环境未就绪，缺少 comfyui_run 工具')
  }

  let targetConversationId: string | undefined
  let createdConversation = false
  if (typeof body.conversationId === 'string' && body.conversationId.trim() !== '') {
    const cid = assertUuid(body.conversationId.trim(), 'conversationId')
    const [found] = await deps.db
      .select({ id: conversations.id })
      .from(conversations)
      .where(eq(conversations.id, cid))
    if (found) targetConversationId = found.id
  }
  if (!targetConversationId) {
    const title = `直出 · ${entry.surface.title || workflowId}`.slice(0, 40)
    const [created] = await deps.db
      .insert(conversations)
      .values({ title })
      .returning()
    targetConversationId = created!.id
    createdConversation = true
  }

  // Human-driven direct runs bypass LLM skill-reading gate cleanly.
  const skillGate = (deps.workbench.runtime as { skillGate?: { markRead: (sid: string | undefined, wid: string, hash?: string) => void } }).skillGate
    ?? getSharedSkillReadGate()
  skillGate?.markRead(targetConversationId, workflowId, entry.skill?.hash)

  const toolCallTag = sourcePromptId
    ? `direct:${sourcePromptId}`
    : sourceAssetId
      ? `direct:asset:${sourceAssetId}`
      : `direct:${workflowId}`
  const runs: GenerationRunDto[] = []
  let partialError: string | undefined

  const cleanupOrphanConversation = async (): Promise<void> => {
    if (createdConversation && runs.length === 0 && targetConversationId) {
      await deps.db.delete(conversations).where(eq(conversations.id, targetConversationId)).catch(() => {})
    }
  }

  for (let i = 0; i < count; i += 1) {
    const runVars: Record<string, unknown> = { ...sanitizedVars }
    if (seedMode === 'random' || i > 0) {
      const seed = randomSeedInt()
      for (const slotName of seedSlots) {
        runVars[slotName] = seed
      }
      for (const key of Object.keys(runVars)) {
        if (SEED_NAME_RE.test(key)) runVars[key] = seed
      }
    }

    const randSuffix = crypto.randomBytes(4).toString('hex')
    const callId = `direct-${workflowId.slice(0, 16)}-${Date.now()}-${randSuffix}-${i}`
    deps.registerCallConversation(callId, targetConversationId)
    let toolResult: unknown
    try {
      // 0-token direct run intentionally omits deliverNotice so it never wakes LLM.
      toolResult = await runTool.execute(
        {
          workflow: {
            id: workflowId,
            ...(entry.skill?.ack ? { skillAck: entry.skill.ack } : {}),
          },
          vars: runVars,
          ...(preset ? { preset } : {}),
          wait: false,
        },
        {
          callId,
          sessionId: targetConversationId,
          outputDir: deps.workbench.outputDir,
        },
      )
    } catch (err) {
      const reason = err instanceof Error ? err.message : String(err)
      if (runs.length === 0) {
        await cleanupOrphanConversation()
        throw new BadRequestException(reason)
      }
      partialError = reason
      break
    } finally {
      deps.unregisterCallConversation(callId)
    }

    const bag = toolResult && typeof toolResult === 'object' ? (toolResult as Record<string, unknown>) : {}
    const promptId = typeof bag.promptId === 'string' ? bag.promptId.trim() : ''
    if (!promptId || bag.ok === false) {
      const reason = typeof bag.error === 'string'
        ? bag.error
        : typeof bag.message === 'string'
          ? bag.message
          : '参数直出提交失败'
      if (runs.length === 0) {
        await cleanupOrphanConversation()
        throw new BadRequestException(reason)
      }
      partialError = reason
      break
    }

    const fallbackMergedVars = presetBaseVars ? { ...presetBaseVars, ...runVars } : runVars
    const effectiveVars = (bag.effective && typeof bag.effective === 'object' && !Array.isArray(bag.effective))
      ? (bag.effective as Record<string, unknown>)
      : (bag.effectiveVars && typeof bag.effectiveVars === 'object' && !Array.isArray(bag.effectiveVars))
        ? (bag.effectiveVars as Record<string, unknown>)
        : fallbackMergedVars
    const workflowHash = typeof bag.workflowHash === 'string' && bag.workflowHash !== ''
      ? bag.workflowHash
      : entry.surface.workflowHash
    const artifacts = normalizeRunArtifacts(bag.artifacts)

    const dto = await upsertAndRegisterRun(
      {
        db: deps.db,
        workbench: deps.workbench,
        emit: deps.eventBus ? ev => deps.eventBus!.publish(targetConversationId, ev) : undefined,
        onRunRegistered: deps.onRunRegistered,
      },
      {
        promptId,
        conversationId: targetConversationId,
        messageId: null,
        toolCallId: toolCallTag,
        workflowId,
        workflowHash,
        vars: effectiveVars,
        artifacts,
        ...(sourcePromptId ? { parentPromptId: sourcePromptId } : {}),
        ...(sourceAssetId ? { parentAssetId: sourceAssetId } : {}),
      },
    )
    if (dto) runs.push(dto)
  }

  return {
    runs,
    conversationId: targetConversationId,
    createdConversation,
    ...(partialError ? { partialError } : {}),
  }
}
