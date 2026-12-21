import { and, desc, eq } from 'drizzle-orm'
import type { ToolSpec } from 'agent-comfyui-workbench-core'
import type { AtelierDb } from '../database/database.module.js'
import { generationRuns } from '../database/schema.js'
import type { LlmToolDef } from '../llm/llm.types.js'
import { REACTIVE_ALLOWED_TOOLS } from './agent-prompts.js'
import { CRITIQUE_IMAGE_TOOL_NAME } from './critique-tool.js'
import type { SessionToolLoader } from './tool-loader.js'

export const MAX_AUTO_CRITIQUE_RETRIES = 2
export const REACTIVE_RETRY_MAX_STEPS = 4
const REACTIVE_RETRY_GENERATION_TOOLS: ReadonlySet<string> = new Set([
  'comfyui_run',
  'comfyui_rerun',
])

const MAX_TRACKED_CONVERSATIONS = 1000

export class ReactiveRetryTracker {
  private readonly counts = new Map<string, number>()

  reset(conversationId: string): void {
    this.counts.delete(conversationId)
  }

  remaining(conversationId: string): number {
    const used = this.counts.get(conversationId) ?? 0
    return Math.max(0, MAX_AUTO_CRITIQUE_RETRIES - used)
  }

  consume(conversationId: string): number {
    const next = (this.counts.get(conversationId) ?? 0) + 1
    if (this.counts.has(conversationId)) this.counts.delete(conversationId)
    this.counts.set(conversationId, next)
    while (this.counts.size > MAX_TRACKED_CONVERSATIONS) {
      const oldest = this.counts.keys().next().value
      if (oldest === undefined) break
      this.counts.delete(oldest)
    }
    return Math.max(0, MAX_AUTO_CRITIQUE_RETRIES - next)
  }
}

export async function enrichNoticeWithLatestPromptIds(
  db: AtelierDb,
  conversationId: string,
  noticeText: string,
): Promise<string> {
  if (/promptId[:=\s]/i.test(noticeText)) return noticeText
  try {
    const rows = await db
      .select({ promptId: generationRuns.promptId, workflowId: generationRuns.workflowId })
      .from(generationRuns)
      .where(and(eq(generationRuns.conversationId, conversationId), eq(generationRuns.state, 'done')))
      .orderBy(desc(generationRuns.finishedAt), desc(generationRuns.submittedAt))
      .limit(3)
    if (rows.length === 0) return noticeText
    const refs = rows.map(r => `${r.promptId}${r.workflowId ? `(${r.workflowId})` : ''}`).join(', ')
    return `${noticeText}\n[最近完成任务 promptId: ${refs}]`
  } catch {
    return noticeText
  }
}

export async function formatReactiveNoticeText(
  db: AtelierDb,
  conversationId: string,
  noticeText: string,
  remainingRetries: number,
): Promise<string> {
  const enriched = await enrichNoticeWithLatestPromptIds(db, conversationId, noticeText)
  if (remainingRetries <= 0) return enriched
  return `${enriched}\n[自动审图微调已启用 · 剩余重试次数：${remainingRetries}；请先调用 atelier_critique_image，仅在发现明显崩坏或废图时才可微调提交最多 1 次 comfyui_run / comfyui_rerun]`
}

export interface ReactiveStepResolver {
  getActiveToolDefs: () => LlmToolDef[]
  resolveTool: (name: string) => ToolSpec | undefined
  allowDeliverNotice: boolean
}

export function buildReactiveToolResolver(opts: {
  reactiveAllTools: readonly ToolSpec[]
  reactiveToolSession: SessionToolLoader
  allowAutoRetry: boolean
  onGenerationCommitted: () => void
}): ReactiveStepResolver {
  const { reactiveAllTools, reactiveToolSession, allowAutoRetry, onGenerationCommitted } = opts
  const byName = new Map(reactiveAllTools.map(t => [t.name, t]))

  if (!allowAutoRetry) {
    return {
      getActiveToolDefs: () => reactiveToolSession.getActiveToolDefs(),
      resolveTool: name => (REACTIVE_ALLOWED_TOOLS.has(name) ? byName.get(name) : undefined),
      allowDeliverNotice: false,
    }
  }

  let critiqueCalled = false
  let generationCalls = 0

  return {
    getActiveToolDefs: () => reactiveToolSession.getActiveToolDefs(),
    allowDeliverNotice: true,
    resolveTool: (name: string): ToolSpec | undefined => {
      if (REACTIVE_ALLOWED_TOOLS.has(name)) {
        const spec = byName.get(name)
        if (!spec) return undefined
        if (name === CRITIQUE_IMAGE_TOOL_NAME) {
          return {
            ...spec,
            execute: async (args, exec) => {
              const res = await spec.execute(args, exec)
              const failed = res && typeof res === 'object' && (res as { ok?: unknown }).ok === false
              if (!failed) critiqueCalled = true
              return res
            },
          }
        }
        return spec
      }

      if (REACTIVE_RETRY_GENERATION_TOOLS.has(name)) {
        const spec = byName.get(name)
        if (!spec) return undefined
        return {
          ...spec,
          execute: async (args, exec) => {
            if (!critiqueCalled || generationCalls >= 1) {
              return {
                ok: false,
                code: 'reactive_retry_gate',
                message: !critiqueCalled
                  ? '自动重试前必须先调用 atelier_critique_image 完成审图确认存在缺陷。'
                  : '单次自动审图回合最多提交 1 次微调重跑，请结束本回合等待结果。',
              }
            }
            const res = await spec.execute(args, exec)
            const failed = res && typeof res === 'object' && (res as { ok?: unknown }).ok === false
            if (!failed) {
              generationCalls += 1
              onGenerationCommitted()
            }
            return res
          },
        }
      }

      return undefined
    },
  }
}
