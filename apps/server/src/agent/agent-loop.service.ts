import crypto from 'node:crypto'
import { Inject, Injectable, Logger } from '@nestjs/common'
import { asc, eq } from 'drizzle-orm'
import { WORKBENCH_LITE_SKILL_BODY, WORKBENCH_SKILL_BODY } from 'agent-comfyui-workbench-core/foundation'
import type {
  AtelierSseEvent,
  ChatRequestInput,
  GenerationRunDto,
  ImageRefPart,
  LlmProviderId,
  MessageDto,
  MessagePart,
  RunArtifact,
  RunState,
  ToolsetMode,
} from '@atelier/shared'
import { DRIZZLE } from '../database/database.module.js'
import type { AtelierDb } from '../database/database.module.js'
import { conversations, generationRuns, messages } from '../database/schema.js'
import { LlmRouterService } from '../llm/llm-router.service.js'
import { SettingsService } from '../settings/settings.service.js'
import { WorkbenchService } from '../workbench/workbench.service.js'
import { isRunSubmissionCall } from '../workbench/run-state.js'
import { ConversationTurnLock } from './conversation-turn-lock.service.js'
import { buildCancelledToolResults } from './tool-batch.js'

const MAX_TOOL_STEPS = 10

function buildSystemPrompt(toolset: ToolsetMode): string {
  const guide = toolset === 'lite' ? WORKBENCH_LITE_SKILL_BODY : WORKBENCH_SKILL_BODY
  return [
    '你是 **Comfy Atelier（画室 AI 创作助手）**，运行在带实时潜空间预览卡片的 Web 画室里。',
    '- 与用户沟通简洁自然，优先帮助选型、补全画面细节并直接调用工具生图。',
    '- 如果本机有 `readyToRun: true` 且 `varsSummary` 已够用的小工作流，直接调用 `comfyui_run`，不要多调一次 `inspect`。',
    '- 涉及图生图/参考图时，用户上传的图片本地路径会标注在消息里，直接传给对应槽位。',
    '- 出图工具默认异步返回 `promptId`：拿到后前端卡片会自动轮询并实时展示潜空间去噪预览和成图，**你只需简短告诉用户任务已提交及所用参数并立即结束本回合，严禁重复提交或空等**。',
    '',
    guide,
  ].join('\n')
}

function toMessageDto(row: typeof messages.$inferSelect): MessageDto {
  return {
    id: row.id,
    conversationId: row.conversationId,
    role: row.role,
    parts: row.parts,
    tokenUsage: row.tokenUsage ?? null,
    createdAt: row.createdAt.toISOString(),
  }
}

function extractPromptIds(toolName: string, result: unknown): string[] {
  if (!['comfyui_run', 'comfyui_rerun', 'comfyui_run_batch'].includes(toolName)) return []
  if (result === null || typeof result !== 'object') return []
  const bag = result as Record<string, unknown>
  const ids: string[] = []
  if (typeof bag.promptId === 'string' && bag.promptId.trim() !== '') {
    ids.push(bag.promptId.trim())
  }
  if (Array.isArray(bag.promptIds)) {
    for (const item of bag.promptIds) {
      if (typeof item === 'string' && item.trim() !== '' && !ids.includes(item.trim())) {
        ids.push(item.trim())
      }
    }
  }
  if (Array.isArray(bag.results)) {
    for (const r of bag.results) {
      if (r && typeof r === 'object' && typeof (r as { promptId?: unknown }).promptId === 'string') {
        const pid = String((r as { promptId: string }).promptId).trim()
        if (pid !== '' && !ids.includes(pid)) ids.push(pid)
      }
    }
  }
  return ids
}

function deriveTitle(text: string): string {
  const clean = text.replace(/\s+/g, ' ').trim()
  if (!clean) return '新画室对话'
  const cps = [...clean]
  return cps.length <= 24 ? clean : `${cps.slice(0, 24).join('')}…`
}

function sanitizeHistoryImages(history: MessageDto[], isAuthorized: (filePath: string) => boolean): MessageDto[] {
  return history.map(message => ({
    ...message,
    parts: message.parts.map((part): MessagePart => {
      if (part.type === 'image' && !isAuthorized(part.path)) {
        return { type: 'text', text: '[参考图不可用：未通过本机文件授权，已省略]' }
      }
      return part
    }),
  }))
}

@Injectable()
export class AgentLoopService {
  private readonly logger = new Logger('AgentLoopService')

  constructor(
    @Inject(DRIZZLE) private readonly db: AtelierDb,
    @Inject(LlmRouterService) private readonly llm: LlmRouterService,
    @Inject(SettingsService) private readonly settings: SettingsService,
    @Inject(WorkbenchService) private readonly workbench: WorkbenchService,
    @Inject(ConversationTurnLock) private readonly turnLock: ConversationTurnLock,
  ) {}

  async runTurn(
    conversationId: string,
    input: ChatRequestInput,
    emit: (event: AtelierSseEvent) => void,
    signal: AbortSignal,
  ): Promise<void> {
    let terminalSent = false
    const emitTerminal = (aborted?: boolean): void => {
      if (terminalSent) return
      terminalSent = true
      emit({ type: 'turn_end', conversationId, ...(aborted ? { aborted: true } : {}) })
    }

    const releaseLock = this.turnLock.tryAcquire(conversationId)
    if (!releaseLock) {
      emit({
        type: 'turn_error',
        code: 'turn_in_progress',
        message: '当前会话已有进行中的对话回合，请等待完成或先停止后再发送。',
      })
      emitTerminal()
      return
    }

    try {
      const [conv] = await this.db
        .select()
        .from(conversations)
        .where(eq(conversations.id, conversationId))
      if (!conv) {
        emit({ type: 'turn_error', message: `找不到会话：${conversationId}`, code: 'conversation_not_found' })
        emitTerminal()
        return
      }

      const cfg = await this.settings.resolve()
      const provider: LlmProviderId = input.provider ?? conv.provider ?? cfg.defaultProvider
      const model: string = input.model?.trim() || conv.model || cfg.defaultModel
      const toolset: ToolsetMode = input.toolset ?? conv.toolset ?? cfg.defaultToolset

      // Resolve opaque upload ids before mutating the conversation. A caller
      // cannot reference a filesystem path directly.
      const resolvedImages: ImageRefPart[] = []
      if (input.images !== undefined) {
        if (!Array.isArray(input.images)) {
          emit({ type: 'turn_error', message: '参考图参数格式无效，请重新上传。', code: 'invalid_upload' })
          emitTerminal()
          return
        }
        for (const image of input.images) {
          const uploadId = image && typeof image === 'object' ? (image as { uploadId?: unknown }).uploadId : undefined
          const upload = typeof uploadId === 'string' ? this.workbench.resolveUpload(uploadId) : undefined
          if (!upload) {
            emit({ type: 'turn_error', message: '参考图上传凭证无效或已过期，请重新上传。', code: 'invalid_upload' })
            emitTerminal()
            return
          }
          resolvedImages.push({ type: 'image', path: upload.path, name: upload.name, mime: upload.mime })
        }
      }

      // 同步会话选型变更
      const shouldAutoTitle = conv.title === '新画室对话' && input.text.trim() !== ''
      const nextTitle = shouldAutoTitle ? deriveTitle(input.text) : conv.title
      await this.db
        .update(conversations)
        .set({
          provider,
          model,
          toolset,
          title: nextTitle,
          updatedAt: new Date(),
        })
        .where(eq(conversations.id, conversationId))
      if (shouldAutoTitle) {
        emit({ type: 'conversation_updated', conversationId, title: nextTitle })
      }

      // 1. 落库用户消息
      const userParts: MessagePart[] = []
      if (input.text.trim() !== '') userParts.push({ type: 'text', text: input.text.trim() })
      for (const image of resolvedImages) userParts.push(image)
      const [userRow] = await this.db
        .insert(messages)
        .values({ conversationId, role: 'user', parts: userParts })
        .returning()
      const userMessage = toMessageDto(userRow!)

      const placeholderAssistantId = crypto.randomUUID()
      emit({ type: 'turn_start', conversationId, userMessage, assistantMessageId: placeholderAssistantId })

      // 2. 加载完整历史消息
      const historyRows = await this.db
        .select()
        .from(messages)
        .where(eq(messages.conversationId, conversationId))
        .orderBy(asc(messages.seq))
      const history = sanitizeHistoryImages(
        historyRows.map(toMessageDto),
        filePath => this.workbench.isAuthorizedPath(filePath),
      )

      const tools = this.workbench.getTools(toolset)
      const toolMap = new Map(tools.map(t => [t.name, t]))
      const toolDefs = tools.map(t => ({
        name: t.name,
        description: t.description,
        parameters: t.parameters,
      }))
      const systemPrompt = buildSystemPrompt(toolset)

      let completedNaturally = false
      for (let step = 0; step < MAX_TOOL_STEPS; step += 1) {
        if (signal.aborted) break

        const assistantId = step === 0 ? placeholderAssistantId : crypto.randomUUID()
        let textAcc = ''
        let reasoningAcc = ''
        let reasoningSig: string | undefined
        const pendingCalls: Array<{
          callId: string
          name: string
          args: Record<string, unknown>
          thoughtSignature?: string
        }> = []
        let usage: { promptTokens?: number; completionTokens?: number; totalTokens?: number } | undefined

        for await (const chunk of this.llm.streamTurn(provider, {
          model,
          systemPrompt,
          history,
          tools: toolDefs,
          signal,
        })) {
          if (signal.aborted) break
          if (chunk.type === 'reasoning_delta') {
            reasoningAcc += chunk.delta
            emit({ type: 'reasoning_delta', messageId: assistantId, delta: chunk.delta })
          } else if (chunk.type === 'reasoning_signature') {
            reasoningSig = chunk.thoughtSignature
          } else if (chunk.type === 'text_delta') {
            textAcc += chunk.delta
            emit({ type: 'text_delta', messageId: assistantId, delta: chunk.delta })
          } else if (chunk.type === 'tool_call') {
            pendingCalls.push({
              callId: chunk.callId,
              name: chunk.name,
              args: chunk.args,
              ...(chunk.thoughtSignature ? { thoughtSignature: chunk.thoughtSignature } : {}),
            })
          } else if (chunk.type === 'usage') {
            usage = {
              promptTokens: chunk.promptTokens,
              completionTokens: chunk.completionTokens,
              totalTokens: chunk.totalTokens,
            }
          }
        }

        // 组装并落库 assistant 消息
        const assistantParts: MessagePart[] = []
        if (reasoningAcc !== '') {
          assistantParts.push({
            type: 'reasoning',
            text: reasoningAcc,
            ...(reasoningSig ? { thoughtSignature: reasoningSig } : {}),
          })
        }
        if (textAcc !== '') assistantParts.push({ type: 'text', text: textAcc })
        for (const call of pendingCalls) {
          assistantParts.push({
            type: 'tool_call',
            callId: call.callId,
            name: call.name,
            args: call.args,
            ...(call.thoughtSignature ? { thoughtSignature: call.thoughtSignature } : {}),
          })
        }

        if (assistantParts.length > 0) {
          const [aRow] = await this.db
            .insert(messages)
            .values({
              id: assistantId,
              conversationId,
              role: 'assistant',
              parts: assistantParts,
              tokenUsage: usage ?? null,
            })
            .returning()
          const aDto = toMessageDto(aRow!)
          history.push(aDto)
          emit({ type: 'message_committed', message: aDto })
        }

        if (pendingCalls.length === 0) {
          if (!signal.aborted) completedNaturally = true
          break
        }

        // 执行本轮工具调用（即使流式阶段刚发生 abort，也必须为已落库的 tool_calls 补齐取消结果）
        const toolResultParts: MessagePart[] = []
        const handledCallIds = new Set<string>()
        for (const call of pendingCalls) {
          if (signal.aborted) break
          emit({ type: 'tool_call_start', messageId: assistantId, callId: call.callId, name: call.name, args: call.args })

          const spec = toolMap.get(call.name)
          let result: unknown
          let isError = false
          if (!spec) {
            isError = true
            result = { ok: false, message: `未知工具：${call.name}` }
          } else {
            try {
              result = await spec.execute(call.args, {
                callId: call.callId,
                sessionId: conversationId,
                contextEpoch: conv.contextEpoch,
                outputDir: this.workbench.outputDir,
                signal,
                onProgress: progress => {
                  emit({ type: 'tool_progress', messageId: assistantId, callId: call.callId, name: call.name, progress })
                },
              })
              if (result && typeof result === 'object' && (result as { ok?: unknown }).ok === false) {
                isError = true
              }
            } catch (err) {
              isError = true
              result = { ok: false, message: err instanceof Error ? err.message : String(err) }
            }
          }

          const isSubmission = isRunSubmissionCall(call.name, call.args)
          const promptIds = isSubmission ? extractPromptIds(call.name, result) : []
          emit({
            type: 'tool_call_end',
            messageId: assistantId,
            callId: call.callId,
            name: call.name,
            result,
            isError,
            ...(promptIds.length > 0 ? { promptIds } : {}),
          })

          // 拦截新提交的出图 promptId 立即登记 PG generation_runs 并推送给前端卡片
          if (promptIds.length > 0) {
            const wfArg = (call.args.workflow && typeof call.args.workflow === 'object')
              ? (call.args.workflow as { id?: unknown }).id
              : undefined
            const bag = (result && typeof result === 'object') ? (result as Record<string, unknown>) : {}
            const wfId = typeof bag.workflowId === 'string' && bag.workflowId !== ''
              ? bag.workflowId
              : typeof wfArg === 'string' ? wfArg : ''
            const wfHash = typeof bag.workflowHash === 'string' ? bag.workflowHash : null
            const vars = (bag.effective && typeof bag.effective === 'object' && !Array.isArray(bag.effective))
              ? (bag.effective as Record<string, unknown>)
              : (call.args.vars && typeof call.args.vars === 'object' && !Array.isArray(call.args.vars))
                ? (call.args.vars as Record<string, unknown>)
                : {}
            const artifacts: RunArtifact[] = Array.isArray(bag.artifacts)
              ? (bag.artifacts as Array<Record<string, unknown>>)
                  .filter(a => a && typeof a.path === 'string')
                  .map(a => ({
                    path: String(a.path),
                    ...(typeof a.bytes === 'number' ? { bytes: a.bytes } : {}),
                    ...(typeof a.width === 'number' ? { width: a.width } : {}),
                    ...(typeof a.height === 'number' ? { height: a.height } : {}),
                  }))
              : []

            for (const pid of promptIds) {
              const memState = this.workbench.runtime?.driver?.runs?.get(pid)?.state as RunState | undefined
              const initialState: RunState = memState ?? (artifacts.length > 0 ? 'done' : 'queued')
              const inserted = await this.db
                .insert(generationRuns)
                .values({
                  promptId: pid,
                  conversationId,
                  messageId: assistantId,
                  toolCallId: call.callId,
                  workflowId: wfId,
                  workflowHash: wfHash,
                  state: initialState,
                  vars,
                  artifacts,
                  finishedAt: initialState === 'done' ? new Date() : null,
                })
                .onConflictDoNothing({ target: generationRuns.promptId })
                .returning()

              let runRow = inserted[0]
              if (!runRow) {
                const existing = await this.db
                  .select()
                  .from(generationRuns)
                  .where(eq(generationRuns.promptId, pid))
                runRow = existing[0]
              }

              if (runRow) {
                const runDto: GenerationRunDto = {
                  promptId: runRow.promptId,
                  conversationId: runRow.conversationId,
                  messageId: runRow.messageId,
                  toolCallId: runRow.toolCallId,
                  workflowId: runRow.workflowId,
                  workflowHash: runRow.workflowHash,
                  state: runRow.state,
                  vars: runRow.vars,
                  artifacts: runRow.artifacts,
                  starred: runRow.starred,
                  error: runRow.error ?? null,
                  submittedAt: runRow.submittedAt.toISOString(),
                  finishedAt: runRow.finishedAt ? runRow.finishedAt.toISOString() : null,
                }
                emit({ type: 'run_registered', run: runDto })
              }
            }
          }

          handledCallIds.add(call.callId)
          toolResultParts.push({
            type: 'tool_result',
            callId: call.callId,
            name: call.name,
            result,
            isError,
            ...(promptIds.length > 0 ? { promptIds } : {}),
          })
        }

        if (handledCallIds.size < pendingCalls.length) {
          toolResultParts.push(...buildCancelledToolResults(pendingCalls, handledCallIds))
        }

        if (toolResultParts.length > 0) {
          const [tRow] = await this.db
            .insert(messages)
            .values({
              conversationId,
              role: 'tool',
              parts: toolResultParts,
            })
            .returning()
          const tDto = toMessageDto(tRow!)
          history.push(tDto)
          emit({ type: 'message_committed', message: tDto })
        }

        if (signal.aborted) break
      }

      if (!signal.aborted && !completedNaturally) {
        emit({
          type: 'turn_error',
          code: 'max_tool_steps',
          message: `本回合已达到最大工具调用步数上限（${MAX_TOOL_STEPS} 步），已停止继续执行。`,
        })
      }
      emitTerminal(signal.aborted)
    } catch (err) {
      if (signal.aborted) {
        emitTerminal(true)
        return
      }
      const message = err instanceof Error ? err.message : String(err)
      this.logger.error(`Turn failed (${conversationId}): ${message}`)
      emit({ type: 'turn_error', message })
      emitTerminal(false)
    } finally {
      releaseLock()
      emitTerminal(signal.aborted)
    }
  }
}
