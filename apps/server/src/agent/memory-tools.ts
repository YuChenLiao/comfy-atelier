import type { ToolSpec } from 'agent-comfyui-workbench-core'
import type { MemoryProposalTargetType } from '@atelier/shared'
import type { MemoryService } from '../memory/memory.service.js'

export const PROPOSE_MEMORY_TOOL_NAME = 'atelier_propose_memory_update'

export function createMemoryTools(memory: MemoryService): ToolSpec[] {
  return [
    {
      name: PROPOSE_MEMORY_TOOL_NAME,
      description:
        '提交一份需经用户确认的「记忆沉淀提案」卡片（绝不静默篡改文件）。支持三类持久化目标：'
        + '1) workflow_skill（向工作流 <id>.skill.md 追加或更新调参规律/避坑经验）；'
        + '2) skill_reference（向自定义通用 Skill 或创作模式新增/更新 references/*.md 参考文档）；'
        + '3) personal_material（将满意成图或外观设定沉淀为 OC / 画风 / 个人素材库条目并自动入库 RAG）。'
        + '调用后前端会在聊天流渲染待确认提案卡片（用户可编辑后点击确认写入或忽略）。',
      parameters: {
        type: 'object',
        additionalProperties: false,
        required: ['targetType', 'rationale'],
        properties: {
          targetType: {
            type: 'string',
            enum: ['workflow_skill', 'skill_reference', 'personal_material'],
            description: '记忆沉淀目标类型',
          },
          title: {
            type: 'string',
            description: '提案卡片标题（简短扼要）',
          },
          rationale: {
            type: 'string',
            description: '说明为何值得沉淀这条经验/素材（展示给用户审批参考）',
          },
          workflowId: {
            type: 'string',
            description: '[workflow_skill] 目标工作流 ID',
          },
          mode: {
            type: 'string',
            enum: ['append', 'replace'],
            description: '[workflow_skill] 追加（默认）或全文替换',
          },
          content: {
            type: 'string',
            description: '[workflow_skill / skill_reference] 拟写入的 Markdown 正文内容',
          },
          skillId: {
            type: 'string',
            description: '[skill_reference] 目标自定义通用 Skill 或创作模式 ID（仅支持用户自定义条目）',
          },
          referencePath: {
            type: 'string',
            description: '[skill_reference] 参考文档路径（如 references/lighting-notes.md）',
          },
          referenceDescription: {
            type: 'string',
            description: '[skill_reference] 参考文档简短说明（用于渐进披露索引）',
          },
          assetId: {
            type: 'string',
            description: '[personal_material] 可选：关联的画室资产 UUID',
          },
          promptId: {
            type: 'string',
            description: '[personal_material] 可选：关联的生图任务 promptId（未入库时审批自动补入库）',
          },
          artifactIndex: {
            type: 'integer',
            minimum: 0,
            maximum: 15,
            description: '[personal_material] 可选：多图产物序号（默认 0）',
          },
          name: {
            type: 'string',
            description: '[personal_material] OC / 素材中文名称',
          },
          role: {
            type: 'string',
            enum: ['character', 'pose', 'costume', 'style', 'detail', 'scene', 'prompt', 'other'],
            description: '[personal_material] 素材分类（默认 character）',
          },
          en: {
            type: 'string',
            description: '[personal_material] 可选：英文名或触发词',
          },
          taxonomy: {
            type: 'array',
            items: { type: 'string' },
            description: '[personal_material] 可选：两级分类数组（如 ["原创角色", "OC"]）',
          },
          tags: {
            type: 'array',
            items: { type: 'string' },
            description: '[personal_material] 可选：外观/画风标签数组',
          },
          prompt: {
            type: 'string',
            description: '[personal_material] 正向提示词 / 固定外观 Tag',
          },
          negativePrompt: {
            type: 'string',
            description: '[personal_material] 可选：负向提示词',
          },
          description: {
            type: 'string',
            description: '[personal_material] 可选：设计要点与使用说明',
          },
          adult: {
            type: 'boolean',
            description: '[personal_material] 可选：是否标记为成人内容',
          },
        },
      },
      execute: async (args, exec) => {
        const conversationId = typeof exec?.sessionId === 'string' ? exec.sessionId.trim() : ''
        if (!conversationId) {
          return { ok: false, code: 'missing_session', message: '缺少会话标识，无法提交记忆提案' }
        }
        try {
          const proposal = await memory.createProposal({
            conversationId,
            targetType: args.targetType as MemoryProposalTargetType,
            ...(typeof args.title === 'string' ? { title: args.title } : {}),
            ...(typeof args.rationale === 'string' ? { rationale: args.rationale } : {}),
            ...(typeof args.workflowId === 'string' ? { workflowId: args.workflowId } : {}),
            ...(args.mode === 'replace' || args.mode === 'append' ? { mode: args.mode } : {}),
            ...(typeof args.content === 'string' ? { content: args.content } : {}),
            ...(typeof args.skillId === 'string' ? { skillId: args.skillId } : {}),
            ...(typeof args.referencePath === 'string' ? { referencePath: args.referencePath } : {}),
            ...(typeof args.referenceDescription === 'string' ? { referenceDescription: args.referenceDescription } : {}),
            ...(typeof args.assetId === 'string' ? { assetId: args.assetId } : {}),
            ...(typeof args.promptId === 'string' ? { promptId: args.promptId } : {}),
            ...(typeof args.artifactIndex === 'number' ? { artifactIndex: args.artifactIndex } : {}),
            ...(typeof args.name === 'string' ? { name: args.name } : {}),
            ...(typeof args.role === 'string' ? { role: args.role } : {}),
            ...(typeof args.en === 'string' ? { en: args.en } : {}),
            ...(Array.isArray(args.taxonomy) ? { taxonomy: args.taxonomy as string[] } : {}),
            ...(Array.isArray(args.tags) ? { tags: args.tags as string[] } : {}),
            ...(typeof args.prompt === 'string' ? { prompt: args.prompt } : {}),
            ...(typeof args.negativePrompt === 'string' ? { negativePrompt: args.negativePrompt } : {}),
            ...(typeof args.description === 'string' ? { description: args.description } : {}),
            ...(typeof args.adult === 'boolean' ? { adult: args.adult } : {}),
          })
          return {
            ok: true,
            proposalId: proposal.id,
            proposal,
            hint: '已生成待确认记忆沉淀提案卡片，请简短告知用户可在卡片中预览/编辑并点击「确认写入」或「忽略」。',
          }
        } catch (err) {
          return {
            ok: false,
            code: 'propose_memory_failed',
            message: err instanceof Error ? err.message : String(err),
          }
        }
      },
    },
  ]
}
