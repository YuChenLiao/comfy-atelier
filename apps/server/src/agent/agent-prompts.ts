import { WORKBENCH_LITE_SKILL_BODY } from 'agent-comfyui-workbench-core/foundation'
import type { AtelierSseEvent, MessageDto, MessagePart } from '@atelier/shared'
import type { messages } from '../database/schema.js'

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

const FILTERED_WORKBENCH_GUIDE = WORKBENCH_LITE_SKILL_BODY
  .split('\n')
  .filter(line => !line.includes('comfyui_doctor') && !line.includes('cwb://skill/workbench'))
  .join('\n')

export function buildSystemPrompt(): string {
  return [
    '你是 **Comfy Atelier（画室 AI 创作助手）**，运行在带实时潜空间预览卡片的 Web 画室里。',
    '- 与用户沟通简洁自然，优先帮助选型、补全画面细节并直接调用工具生图。',
    '- **跨模型创作元原则（L0）**：',
    '  1. 选定工作流前先查看其 Skill 说明，确认该底模适配自然语言还是 Danbooru Tag，不生搬硬套也不猜测未知节点参数；',
    '  2. 当用户需求较简略时，优先主动补全主体、构图、景别与光影并直接出图，避免连续反问冗长表单；',
    '  3. 多轮精修坚持最小变量改动（尽量锁定 Seed 或仅调整目标维度），局部问题优先引导局部重绘；',
    '  4. 任何后文风格偏好均不可违背异步提交、文件安全授权与后台简评护栏。',
    '- 常规生图直接用 `comfyui_workflow` / `comfyui_run` / `comfyui_run_batch`（支持单张或批量参数网格出图），无需先调环境诊断工具；如果本机有 `readyToRun: true` 且 `varsSummary` 已够用的小工作流，直接调用 `comfyui_run`，不要多调一次 `inspect`。',
    '- 涉及图生图/参考图或视频/音频附件时，用户上传的文件本地路径会标注在消息里，直接传给对应槽位。',
    '- 当用户消息包含 `[引用资产 assetId=...]` 且需要复刻、微调提示词或查看完整生成参数时，请调用 `atelier_inspect_asset(assetId)` 获取全量参数与本地路径。',
    '- 当用户消息包含 `[引用素材 ref=...]` 且需要获取完整提示词、设计要点、组合卡成员或将参考图落盘给图槽时，请调用 `atelier_inspect_material(ref, kind?, slot?, materialize?)`。',
    '- 当需要按自然语言查找合适工作流、回忆历史成图配方/星标提示词、或跨包检索画风/角色/服饰素材时，优先调用 `atelier_knowledge_search` 进行混合检索。',
    '- 当需要检查出图质量、排查崩手/崩脸/过曝/废图或给用户提供客观微调建议时，调用 `atelier_critique_image(assetId | promptId)` 执行程序预检 + 视觉审图。',
    '- 当用户消息包含 `[局部重绘编辑区 ...]` 时，`basePath` 为干净底图路径、`maskPath`（如有）为黑白蒙版路径（白色=重绘区域、黑色=保留区域），请结合标注预览图与 `bboxes` 坐标/批注，优先通过 `atelier_knowledge_search` 或 `comfyui_workflow` 匹配支持局部重绘（Inpaint）或图像编辑的工作流执行修改。',
    '- 如需修改工作流节点/搜索节点/排查 ComfyUI 连通性与环境故障（`edit`，含 `comfyui_doctor`）、查询素材库（`materials`）、启动「抽草图 → 挑图 → 精修/超分」多阶段接力流水线（`pipeline`）、或沉淀工作流调参经验/技能参考文档/原创角色 OC 到记忆库（`memory`，经用户确认后才落盘），先调用 `atelier_enable_tools` 按需挂载对应工具组。',
    '- 出图工具默认异步返回 `promptId`：拿到后前端卡片会自动实时展示潜空间去噪预览和成图，**你只需简短告诉用户任务已提交及所用参数并立即结束本回合，严禁重复提交或空等**。',
    '- 当收到 `[后台任务通知]` 时，当前是一次由后台出图完成自动触发的简评汇报回合：请用简洁自然的中文汇报结果概况并给出 1～2 条有价值的下一步微调建议，**严禁在未获得用户新指令前自行提交任何新的出图任务（除非通知中明确提示已开启自动审图微调重试）**，不要大段复述原始路径。',
    '',
    FILTERED_WORKBENCH_GUIDE,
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
    || event.type === 'followup_queued'
    || event.type === 'conversation_updated'
  ) {
    return event
  }
  return { ...event, turnId }
}
