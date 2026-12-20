import { WORKBENCH_LITE_SKILL_BODY, WORKBENCH_SKILL_BODY } from 'agent-comfyui-workbench-core/foundation'
import type { AtelierSseEvent, MessageDto, MessagePart, ToolsetMode } from '@atelier/shared'
import type { messages } from '../database/schema.js'

export const REACTIVE_ALLOWED_TOOLS: ReadonlySet<string> = new Set([
  'comfyui_runs',
  'comfyui_workflow',
  'comfyui_doctor',
  'atelier_inspect_asset',
  'atelier_inspect_material',
])

export function buildSystemPrompt(toolset: ToolsetMode): string {
  const guide = toolset === 'lite' ? WORKBENCH_LITE_SKILL_BODY : WORKBENCH_SKILL_BODY
  return [
    '你是 **Comfy Atelier（画室 AI 创作助手）**，运行在带实时潜空间预览卡片的 Web 画室里。',
    '- 与用户沟通简洁自然，优先帮助选型、补全画面细节并直接调用工具生图。',
    '- 如果本机有 `readyToRun: true` 且 `varsSummary` 已够用的小工作流，直接调用 `comfyui_run`，不要多调一次 `inspect`。',
    '- 涉及图生图/参考图或视频/音频附件时，用户上传的文件本地路径会标注在消息里，直接传给对应槽位。',
    '- 当用户消息包含 `[引用资产 assetId=...]` 且需要复刻、微调提示词或查看完整生成参数时，请调用 `atelier_inspect_asset(assetId)` 获取全量参数与本地路径。',
    '- 当用户消息包含 `[引用素材 ref=...]` 且需要获取完整提示词、设计要点、组合卡成员或将参考图落盘给图槽时，请调用 `atelier_inspect_material(ref, kind?, slot?, materialize?)`。',
    '- 如需批量参数网格出图（`batch`）、修改工作流节点或搜索节点（`edit`）、或查询角色/服饰/姿态/画风/Danbooru 标签素材库（`materials`），先调用 `atelier_enable_tools` 按需挂载对应工具组。',
    '- 出图工具默认异步返回 `promptId`：拿到后前端卡片会自动实时展示潜空间去噪预览和成图，**你只需简短告诉用户任务已提交及所用参数并立即结束本回合，严禁重复提交或空等**。',
    '',
    guide,
  ].join('\n')
}

export function buildReactiveSystemPrompt(): string {
  return [
    '你是 **Comfy Atelier（画室 AI 创作助手）**。',
    '当前是一次由**后台出图任务完成**自动触发的简评汇报回合：',
    '- 请用简洁、自然的中文向用户汇报本次出图结果（成功/失败概况、核心产出信息），并给出 1～2 条有价值的下一步微调建议（例如换种、调整构图、光影或高清放大）。',
    '- **严禁在未获得用户新指令前自行提交任何新的出图任务**；当前仅开放只读查询能力。',
    '- 不要重复大段复述原始路径列表，保持简明易读。',
  ].join('\n')
}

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
      return part
    }),
  }))
}

export const sanitizeHistoryImages = sanitizeHistoryMedia

export function stampTurnId(event: AtelierSseEvent, turnId: string): AtelierSseEvent {
  if (
    event.type === 'connected'
    || event.type === 'run_updated'
    || event.type === 'asset_created'
    || event.type === 'followup_queued'
    || event.type === 'conversation_updated'
  ) {
    return event
  }
  return { ...event, turnId }
}
