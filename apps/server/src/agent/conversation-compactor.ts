import { BadRequestException, ConflictException, NotFoundException, RequestTimeoutException } from '@nestjs/common'
import { eq } from 'drizzle-orm'
import type {
  CompactConversationResult,
  ContextCompactionSummary,
  ConversationDto,
  LlmProviderId,
  MessageDto,
} from '@atelier/shared'
import type { AtelierDb } from '../database/database.module.js'
import { conversations } from '../database/schema.js'
import type { ConversationEventBus } from '../events/conversation-event-bus.service.js'
import type { LlmRouterService } from '../llm/llm-router.service.js'
import { parseThinkingLevel } from '../llm/llm-thinking.js'
import { DEFAULT_MODE_ID } from '../prompts/builtin-catalog.js'
import type { SettingsService } from '../settings/settings.service.js'
import { findManualCompactCutoffSeq, projectHistoryForLlm } from './context-compactor.js'
import type { SequencedMessage } from './context-compactor.js'
import type { ConversationTurnLock } from './conversation-turn-lock.service.js'

const MAX_TRANSCRIPT_CHARS = 32_000
const COMPACT_TIMEOUT_MS = 60_000

const COMPACTION_SYSTEM_PROMPT = [
  '你是 Comfy Atelier 画室对话上下文压缩助手。',
  '请将给定的早期画室对话记录压缩成一份**高密度、结构化的简体中文摘要**，用于替代被折叠的历史消息继续指导后续生图与精修。',
  '必须严格输出以下 5 个 Markdown 小节（若某节暂无内容可写「无」），不要输出多余寒暄：',
  '',
  '### 创作目标与核心主题',
  '- 概括用户的核心创作意图、角色/场景设定与风格基调。',
  '',
  '### 已确认的视觉与提示词决策',
  '- 保留已确认的画风、构图、关键正/负提示词要点，以及已验证有效的参数（工作流、尺寸、步数、CFG、LoRA、Seed 等）。',
  '',
  '### 关键资产与素材引用',
  '- 逐条保留仍可能被复用的精确标识符：`assetId`、`promptId`、`workflowId`、素材 `ref`（严禁编造或修改 ID）。',
  '',
  '### 已排除的方向与避坑点',
  '- 记录用户明确否定过的画风/构图或曾踩过的参数/工作流报错教训。',
  '',
  '### 当前进度与下一步待办',
  '- 简述当前阶段成果与尚未完成的微调方向。',
].join('\n')

function toConversationDto(row: typeof conversations.$inferSelect): ConversationDto {
  const modeId = row.modeId || DEFAULT_MODE_ID
  return {
    id: row.id,
    title: row.title,
    provider: row.provider,
    model: row.model,
    thinkingLevel: parseThinkingLevel(row.thinkingLevel),
    modeId,
    modeName: row.modeSnapshot?.name ?? modeId,
    contextEpoch: row.contextEpoch,
    compactSummary: row.compactSummary ?? null,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
  }
}

function formatMessageForTranscript(msg: MessageDto): string {
  const lines: string[] = []
  for (const part of msg.parts) {
    if (part.type === 'text' && part.text.trim() !== '') {
      lines.push(part.text.trim())
    } else if (part.type === 'notice' && part.text.trim() !== '') {
      lines.push(`[后台通知] ${part.text.trim().slice(0, 300)}`)
    } else if (part.type === 'asset_ref') {
      lines.push(`[引用资产 assetId=${part.assetId} workflow=${part.workflowId ?? ''} seed=${part.seed ?? ''} 摘要=${part.promptSummary ?? ''}]`)
    } else if (part.type === 'material_ref') {
      lines.push(`[引用素材 ref=${part.ref} name=${part.name} kind=${part.kind}]`)
    } else if (part.type === 'image') {
      lines.push(`[上传参考图 ${part.name || part.path}]`)
    } else if (part.type === 'region_edit') {
      lines.push(`[局部重绘 mode=${part.mode} assetId=${part.assetId ?? ''} bboxes=${part.bboxes.length}]`)
    } else if (part.type === 'skill_invoke') {
      lines.push(`[触发技能 /${part.skillId} (${part.name})]`)
    } else if (part.type === 'tool_call') {
      const argPreview = JSON.stringify(part.args ?? {}).slice(0, 1200)
      lines.push(`[调用工具 ${part.name}] ${argPreview}`)
    } else if (part.type === 'tool_result') {
      const pidTag = part.promptIds && part.promptIds.length > 0 ? ` promptIds=${part.promptIds.join(',')}` : ''
      const resText = typeof part.result === 'string'
        ? part.result.slice(0, 600)
        : JSON.stringify(part.result ?? {}).slice(0, 600)
      lines.push(`[工具结果 ${part.name}${part.isError ? ' ERROR' : ''}${pidTag}] ${resText}`)
    }
  }
  if (lines.length === 0) return ''
  return `[${msg.role.toUpperCase()}]\n${lines.join('\n')}`
}

export interface CompactionDeps {
  db: AtelierDb
  llm: LlmRouterService
  settings: SettingsService
  turnLock: ConversationTurnLock
  eventBus?: ConversationEventBus
  loadRawHistory: (conversationId: string) => Promise<SequencedMessage[]>
}

export async function executeStructuredCompaction(
  deps: CompactionDeps,
  conversationId: string,
): Promise<CompactConversationResult> {
  const abortController = new AbortController()
  // Omit turnId/source so SSE /events does not report compaction as an active streaming turn.
  const releaseLock = deps.turnLock.tryAcquire(conversationId, { abortController })
  if (!releaseLock) {
    throw new ConflictException('当前会话正在进行对话，请等待完成后再压缩上下文')
  }

  const timer = setTimeout(() => abortController.abort(), COMPACT_TIMEOUT_MS)
  timer.unref?.()

  try {
    const [conv] = await deps.db.select().from(conversations).where(eq(conversations.id, conversationId))
    if (!conv) throw new NotFoundException(`找不到会话：${conversationId}`)

    const rawHistory = await deps.loadRawHistory(conversationId)
    const cutoff = findManualCompactCutoffSeq(rawHistory, 1)
    const prevUpTo = conv.compactSummary?.upToSeq ?? 0

    if (!cutoff || cutoff.upToSeq <= prevUpTo) {
      return {
        compacted: false,
        conversation: toConversationDto(conv),
        reason: '当前对话轮次较精简，暂无可压缩的早期历史消息',
      }
    }

    // Project messages up to cutoff with prior summary + aggressive tool folding so summarizer stays bounded
    const sliceToCompact = rawHistory.filter(r => Number(r.seq) <= cutoff.upToSeq)
    const { history: projected } = projectHistoryForLlm(sliceToCompact, cutoff.upToSeq, {
      compactSummary: conv.compactSummary ?? null,
    })

    const transcriptParts = projected.map(formatMessageForTranscript).filter(Boolean)
    const hasPriorSummary = Boolean(conv.compactSummary && projected[0]?.id.startsWith('compact-summary-'))
    const headerPart = hasPriorSummary ? transcriptParts[0] ?? '' : ''
    const restText = (hasPriorSummary ? transcriptParts.slice(1) : transcriptParts).join('\n\n')
    let transcript = headerPart ? `${headerPart}\n\n${restText}` : restText
    if (transcript.length > MAX_TRANSCRIPT_CHARS) {
      const budget = Math.max(2000, MAX_TRANSCRIPT_CHARS - headerPart.length - 64)
      const tail = restText.slice(-budget)
      transcript = headerPart
        ? `${headerPart}\n\n[...更早部分已截断...]\n\n${tail}`
        : `[...更早部分已截断...]\n\n${tail}`
    }

    const cfg = await deps.settings.resolve()
    const provider: LlmProviderId = conv.provider ?? cfg.defaultProvider
    const model = conv.model || cfg.defaultModel

    let summaryAcc = ''
    for await (const chunk of deps.llm.streamTurn(provider, {
      model,
      systemPrompt: COMPACTION_SYSTEM_PROMPT,
      history: [
        {
          id: `compact-req-${cutoff.upToSeq}`,
          conversationId,
          role: 'user',
          parts: [{ type: 'text', text: `请对以下画室对话历史生成结构化上下文总结：\n\n${transcript}` }],
          tokenUsage: null,
          createdAt: new Date().toISOString(),
        },
      ],
      tools: [],
      signal: abortController.signal,
      thinkingLevel: 'off',
      sampling: { temperature: 0.2, topP: 0.9 },
    })) {
      if (chunk.type === 'text_delta') summaryAcc += chunk.delta
    }

    if (abortController.signal.aborted) {
      throw new RequestTimeoutException('上下文压缩已中止或超时，请稍后重试')
    }

    const cleanSummary = summaryAcc.trim()
    if (!cleanSummary) {
      throw new BadRequestException('模型未返回有效的压缩总结，请稍后重试')
    }

    const summary: ContextCompactionSummary = {
      upToSeq: cutoff.upToSeq,
      compactedMessageCount: cutoff.compactedCount,
      summary: cleanSummary.slice(0, 12_000),
      createdAt: new Date().toISOString(),
    }

    const nextCompactBeforeSeq = Math.max(Number(conv.compactBeforeSeq ?? 0), cutoff.upToSeq)
    const [updated] = await deps.db
      .update(conversations)
      .set({
        compactSummary: summary,
        compactBeforeSeq: nextCompactBeforeSeq,
        contextEpoch: conv.contextEpoch + 1,
        updatedAt: new Date(),
      })
      .where(eq(conversations.id, conversationId))
      .returning()

    const dto = toConversationDto(updated!)
    deps.eventBus?.publish(conversationId, {
      type: 'conversation_updated',
      conversationId,
      title: dto.title,
    })

    return {
      compacted: true,
      conversation: dto,
      summary,
    }
  } finally {
    clearTimeout(timer)
    releaseLock()
  }
}
