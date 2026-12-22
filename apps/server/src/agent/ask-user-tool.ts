import crypto from 'node:crypto'
import type { ToolSpec } from 'agent-comfyui-workbench-core'
import type { AskUserOption, AskUserQuestionItem, AtelierSseEvent } from '@atelier/shared'
import type { InteractionGateService } from './interaction-gate.service.js'

export const ASK_USER_TOOL_NAME = 'atelier_ask_user'
const FORBIDDEN_IDS = new Set(['__proto__', 'constructor', 'prototype'])

function normalizeQuestions(raw: unknown): AskUserQuestionItem[] {
  if (!Array.isArray(raw) || raw.length === 0) {
    throw new Error('questions 必须是非空数组（1–4 题）')
  }
  const out: AskUserQuestionItem[] = []
  const seenIds = new Set<string>()
  for (let i = 0; i < Math.min(4, raw.length); i += 1) {
    const item = raw[i]
    if (!item || typeof item !== 'object' || Array.isArray(item)) continue
    const obj = item as Record<string, unknown>
    const question = typeof obj.question === 'string' ? obj.question.trim().slice(0, 240) : ''
    if (!question) continue
    const rawOptions = Array.isArray(obj.options) ? obj.options : []
    const options: AskUserOption[] = []
    for (const opt of rawOptions.slice(0, 6)) {
      if (typeof opt === 'string' && opt.trim()) {
        options.push({ label: opt.trim().slice(0, 80) })
      } else if (opt && typeof opt === 'object' && !Array.isArray(opt)) {
        const o = opt as Record<string, unknown>
        const label = typeof o.label === 'string' ? o.label.trim().slice(0, 80) : ''
        if (!label) continue
        const description = typeof o.description === 'string' && o.description.trim()
          ? o.description.trim().slice(0, 160)
          : undefined
        options.push({
          label,
          ...(description ? { description } : {}),
          ...(o.recommended === true ? { recommended: true } : {}),
        })
      }
    }
    if (options.length < 2) continue
    let id = typeof obj.id === 'string' && obj.id.trim()
      ? obj.id.trim().slice(0, 40)
      : `q${i + 1}`
    if (FORBIDDEN_IDS.has(id) || seenIds.has(id)) id = `q${i + 1}_${seenIds.size + 1}`
    seenIds.add(id)
    out.push({
      id,
      question,
      options,
      ...(obj.multiSelect === true ? { multiSelect: true } : {}),
      allowCustom: obj.allowCustom !== false,
    })
  }
  if (out.length === 0) {
    throw new Error('至少需要 1 个包含 2–6 个有效选项的问题')
  }
  return out
}

export function createAskUserTool(opts: {
  interactionGate: InteractionGateService
  emit: (event: AtelierSseEvent) => void
}): ToolSpec {
  const { interactionGate, emit } = opts
  return {
    name: ASK_USER_TOOL_NAME,
    description:
      '向用户弹出结构化选项卡片以快速确认创作偏好（1–4 题，每题 2–6 个清晰选项，支持单选/多选与自定义补充）。'
      + '当用户需求存在关键歧义（如画幅比例、风格倾向、工作流选择、是否走批量或精修）时优先调用，避免在纯文本里列冗长问卷。',
    parameters: {
      type: 'object',
      additionalProperties: false,
      required: ['questions'],
      properties: {
        title: {
          type: 'string',
          description: '卡片标题（可选，简短 4–16 字，例如「确认本次生图偏好」）',
        },
        questions: {
          type: 'array',
          minItems: 1,
          maxItems: 4,
          items: {
            type: 'object',
            required: ['question', 'options'],
            properties: {
              id: { type: 'string', description: '问题短 ID（如 ratio / style）' },
              question: { type: 'string', description: '简洁明了的问题描述' },
              multiSelect: { type: 'boolean', description: '是否允许多选，默认 false' },
              allowCustom: { type: 'boolean', description: '是否允许用户自由补充，默认 true' },
              options: {
                type: 'array',
                minItems: 2,
                maxItems: 6,
                items: {
                  type: 'object',
                  required: ['label'],
                  properties: {
                    label: { type: 'string', description: '选项名称' },
                    description: { type: 'string', description: '选项补充说明（可选）' },
                    recommended: { type: 'boolean', description: '是否为推荐项' },
                  },
                },
              },
            },
          },
        },
      },
    },
    execute: async (args, ctx) => {
      let questions: AskUserQuestionItem[]
      try {
        questions = normalizeQuestions(args.questions)
      } catch (err) {
        return { ok: false, code: 'invalid_questions', message: err instanceof Error ? err.message : String(err) }
      }
      const title = typeof args.title === 'string' && args.title.trim()
        ? args.title.trim().slice(0, 80)
        : undefined
      const sessionId = ctx?.sessionId?.trim()
      if (!sessionId) {
        return { ok: false, code: 'missing_session', message: '缺少会话上下文，无法弹出交互提问卡。' }
      }
      const interactionId = crypto.randomUUID()
      const outcome = await interactionGate.requestInteraction({
        interaction: {
          id: interactionId,
          kind: 'ask_user',
          conversationId: sessionId,
          callId: ctx?.callId ?? interactionId,
          ...(title ? { title } : {}),
          questions,
          createdAt: new Date().toISOString(),
        },
        signal: ctx?.signal ?? new AbortController().signal,
        emit,
      })

      if (outcome.status === 'aborted') {
        return { ok: false, code: 'aborted', message: '会话已中止，未能获取用户回答。' }
      }
      if (outcome.status === 'timeout') {
        return { ok: false, code: 'timeout', message: '等待用户选择超时，请采用合理默认方案或等待用户再次发消息。' }
      }
      if (outcome.payload.kind !== 'ask_user' || outcome.payload.cancelled) {
        return {
          ok: false,
          code: 'user_cancelled',
          message: '用户跳过了此次选择，请根据已有上下文采用合理默认方案或简短确认后继续。',
        }
      }

      const rawAnswers = outcome.payload.answers ?? {}
      const formatted = questions.map(q => {
        const entry = Object.prototype.hasOwnProperty.call(rawAnswers, q.id) ? rawAnswers[q.id] : undefined
        return {
          id: q.id,
          question: q.question,
          selected: entry?.selected ?? [],
          ...(entry?.customText ? { customText: entry.customText } : {}),
        }
      })
      return {
        ok: true,
        status: 'answered',
        answers: formatted,
      }
    },
  }
}
