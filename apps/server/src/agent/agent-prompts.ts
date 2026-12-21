import type { AtelierSseEvent, MessageDto, MessagePart } from '@atelier/shared'
import type { messages } from '../database/schema.js'
export { buildSystemPrompt } from '../prompts/core-system-prompt.js'

export const REACTIVE_ALLOWED_TOOLS: ReadonlySet<string> = new Set([
  'comfyui_runs',
  'comfyui_workflow',
  'comfyui_doctor',
  'atelier_inspect_asset',
  'atelier_inspect_material',
  'atelier_knowledge_search',
  'atelier_critique_image',
  'atelier_read_skill',
])

export function toMessageDto(row: typeof messages.$inferSelect): MessageDto {
  return {
    id: row.id,
    conversationId: row.conversationId,
    role: row.role,
    parts: row.parts,
    tokenUsage: row.tokenUsage ?? null,
    createdAt: row.createdAt.toISOString(),
  }
}

export function deriveTitle(text: string): string {
  const clean = text.replace(/\s+/g, ' ').trim()
  if (!clean) return '新画室对话'
  const cps = [...clean]
  return cps.length <= 24 ? clean : `${cps.slice(0, 24).join('')}…`
}

export function sanitizeHistoryMedia(
  history: MessageDto[],
  isAuthorized: (filePath: string) => boolean,
): MessageDto[] {
  return history.map(message => ({
    ...message,
    parts: message.parts.map((part): MessagePart => {
      if (part.type === 'image' && !isAuthorized(part.path)) {
        return { type: 'text', text: '[参考图不可用：未通过本机文件授权，已省略]' }
      }
      if (part.type === 'asset_ref' && !isAuthorized(part.path)) {
        return { type: 'text', text: '[引用资产已移除或未授权，已省略]' }
      }
      if (part.type === 'region_edit') {
        const baseOk = isAuthorized(part.basePath)
        const annOk = isAuthorized(part.annotatedPath)
        const maskOk = !part.maskPath || isAuthorized(part.maskPath)
        if (!baseOk || !annOk || !maskOk) {
          return { type: 'text', text: '[局部重绘区域不可用：文件已移除或未通过授权，已省略]' }
        }
      }
      return part
    }),
  }))
}

export const sanitizeHistoryImages = sanitizeHistoryMedia

export function buildAssistantMessageParts(
  reasoningSegments: ReadonlyArray<{ text: string; thoughtSignature?: string }>,
  textAcc: string,
  pendingCalls: ReadonlyArray<{ callId: string; name: string; args: Record<string, unknown>; thoughtSignature?: string }>,
): MessagePart[] {
  const parts: MessagePart[] = []
  for (const seg of reasoningSegments) {
    if (seg.text !== '' || seg.thoughtSignature) {
      parts.push({
        type: 'reasoning',
        text: seg.text,
        ...(seg.thoughtSignature ? { thoughtSignature: seg.thoughtSignature } : {}),
      })
    }
  }
  if (textAcc !== '') parts.push({ type: 'text', text: textAcc })
  for (const call of pendingCalls) {
    parts.push({
      type: 'tool_call',
      callId: call.callId,
      name: call.name,
      args: call.args,
      ...(call.thoughtSignature ? { thoughtSignature: call.thoughtSignature } : {}),
    })
  }
  return parts
}

export function stampTurnId(event: AtelierSseEvent, turnId: string): AtelierSseEvent {
  if (
    event.type === 'connected'
    || event.type === 'run_updated'
    || event.type === 'asset_created'
    || event.type === 'pipeline_updated'
    || event.type === 'memory_proposal_updated'
    || event.type === 'job_updated'
    || event.type === 'followup_queued'
    || event.type === 'conversation_updated'
  ) {
    return event
  }
  return { ...event, turnId }
}
