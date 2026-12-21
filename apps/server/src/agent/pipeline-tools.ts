import type { ToolSpec } from 'agent-comfyui-workbench-core'
import type { PipelinePickMode, PipelineRefineMode } from '@atelier/shared'
import type { PipelinesService } from '../pipelines/pipelines.service.js'

export const START_PIPELINE_TOOL_NAME = 'atelier_start_pipeline'
export const GET_PIPELINE_TOOL_NAME = 'atelier_get_pipeline'
export const CANCEL_PIPELINE_TOOL_NAME = 'atelier_cancel_pipeline'

export function createPipelineTools(pipelines: PipelinesService): ToolSpec[] {
  return [
    {
      name: START_PIPELINE_TOOL_NAME,
      description:
        '启动多阶段创作流水线（Draft 抽样 → Pick 挑图 → Refine/Upscale 精修/超分）。'
        + '支持 manual（抽样后暂停由用户点选）或 auto_vlm（VLM 自动打分初筛）；'
        + '精修模式支持 deterministic（预设精修工作流直跑）或 agent（挑图后交回 Agent 决策精修），用户也可在选图卡片里随时切换。'
        + '调用后立即异步返回流水线 ID，前端卡片会实时展示进度与选图面板，请直接简短告知用户已启动并结束本回合。',
      parameters: {
        type: 'object',
        additionalProperties: false,
        required: ['draftWorkflowId'],
        properties: {
          title: {
            type: 'string',
            description: '流水线简短标题（如「雨夜少女 · 4张草图+2x超分」）',
          },
          draftWorkflowId: {
            type: 'string',
            description: '草图阶段使用的工作流 ID（必须为已启用工作流）',
          },
          draftCount: {
            type: 'integer',
            minimum: 1,
            maximum: 8,
            description: '草图抽样张数（默认 4，范围 1–8）',
          },
          draftVars: {
            type: 'object',
            description: '草图工作流共享变量（如 prompt、negative_prompt、width、height；种子会自动为每张图随机化）',
          },
          pickMode: {
            type: 'string',
            enum: ['manual', 'auto_vlm'],
            description: '挑图方式：manual（人工点选，默认）或 auto_vlm（VLM 自动初筛）',
          },
          refineMode: {
            type: 'string',
            enum: ['deterministic', 'agent'],
            description: '精修方式：deterministic（预设精修工作流直跑）或 agent（交回 Agent 决策精修）',
          },
          refineWorkflowId: {
            type: 'string',
            description: '可选：预设精修/超分工作流 ID（deterministic 模式必填，也可留空等用户选图时指定）',
          },
          refineImageVarKey: {
            type: 'string',
            description: '可选：精修工作流的图像输入槽位名（留空时自动从 type=image 槽位推断）',
          },
          refineVars: {
            type: 'object',
            description: '可选：精修阶段的附加变量覆盖（如 denoise、upscale_by）',
          },
          refineInstruction: {
            type: 'string',
            description: '可选：精修目标说明（agent 模式会作为精修指令传给 Agent）',
          },
          draftSkillAck: {
            type: 'string',
            description: '可选：阅读草图工作流 Skill 后获得的 skillAck 令牌',
          },
          refineSkillAck: {
            type: 'string',
            description: '可选：阅读精修工作流 Skill 后获得的 skillAck 令牌',
          },
        },
      },
      execute: async (args, exec) => {
        const conversationId = typeof exec?.sessionId === 'string' ? exec.sessionId.trim() : ''
        if (!conversationId) {
          return { ok: false, code: 'missing_session', message: '缺少会话标识，无法创建流水线' }
        }
        const draftWorkflowId = typeof args.draftWorkflowId === 'string' ? args.draftWorkflowId.trim() : ''
        const draftCount = typeof args.draftCount === 'number' && Number.isFinite(args.draftCount)
          ? Math.floor(args.draftCount)
          : 4
        const pickMode: PipelinePickMode = args.pickMode === 'auto_vlm' ? 'auto_vlm' : 'manual'
        const refineMode: PipelineRefineMode = args.refineMode === 'agent' ? 'agent' : 'deterministic'
        try {
          const pipeline = await pipelines.startPipeline(
            {
              conversationId,
              ...(typeof args.title === 'string' && args.title.trim() ? { title: args.title.trim() } : {}),
              draftWorkflowId,
              draftCount,
              ...(args.draftVars && typeof args.draftVars === 'object' && !Array.isArray(args.draftVars)
                ? { draftVars: args.draftVars as Record<string, unknown> }
                : {}),
              pickMode,
              refine: {
                mode: refineMode,
                ...(typeof args.refineWorkflowId === 'string' && args.refineWorkflowId.trim()
                  ? { workflowId: args.refineWorkflowId.trim() }
                  : {}),
                ...(typeof args.refineImageVarKey === 'string' && args.refineImageVarKey.trim()
                  ? { imageVarKey: args.refineImageVarKey.trim() }
                  : {}),
                ...(args.refineVars && typeof args.refineVars === 'object' && !Array.isArray(args.refineVars)
                  ? { vars: args.refineVars as Record<string, unknown> }
                  : {}),
                ...(typeof args.refineInstruction === 'string' && args.refineInstruction.trim()
                  ? { instruction: args.refineInstruction.trim() }
                  : {}),
              },
            },
            {
              source: 'tool',
              ...(typeof exec?.contextEpoch === 'number' ? { contextEpoch: exec.contextEpoch } : {}),
              ...(typeof args.draftSkillAck === 'string' && args.draftSkillAck.trim()
                ? { draftSkillAck: args.draftSkillAck.trim() }
                : {}),
              ...(typeof args.refineSkillAck === 'string' && args.refineSkillAck.trim()
                ? { refineSkillAck: args.refineSkillAck.trim() }
                : {}),
            },
          )
          return {
            ok: true,
            pipelineId: pipeline.id,
            pipeline,
            hint: '流水线已启动，前端流水线卡片会实时展示草图进度、选图与精修阶段。请简短告知用户并结束本回合，严禁空等或重复提交。',
          }
        } catch (err) {
          return {
            ok: false,
            code: 'start_pipeline_failed',
            message: err instanceof Error ? err.message : String(err),
          }
        }
      },
    },
    {
      name: GET_PIPELINE_TOOL_NAME,
      description: '查询当前会话中指定流水线的最新状态、候选图与精修产物。',
      parameters: {
        type: 'object',
        additionalProperties: false,
        required: ['pipelineId'],
        properties: {
          pipelineId: { type: 'string', description: '流水线 UUID' },
        },
      },
      execute: async (args, exec) => {
        const conversationId = typeof exec?.sessionId === 'string' ? exec.sessionId.trim() : ''
        if (!conversationId) {
          return { ok: false, code: 'missing_session', message: '缺少会话标识，无法查询流水线' }
        }
        const pipelineId = typeof args.pipelineId === 'string' ? args.pipelineId.trim() : ''
        try {
          const pipeline = await pipelines.getById(pipelineId)
          if (pipeline.conversationId !== conversationId) {
            return { ok: false, code: 'forbidden', message: '无权访问其他会话的流水线' }
          }
          return { ok: true, pipeline }
        } catch (err) {
          return { ok: false, code: 'pipeline_not_found', message: err instanceof Error ? err.message : String(err) }
        }
      },
    },
    {
      name: CANCEL_PIPELINE_TOOL_NAME,
      description: '取消当前会话中正在运行的流水线及其未完成的草图/精修任务。',
      parameters: {
        type: 'object',
        additionalProperties: false,
        required: ['pipelineId'],
        properties: {
          pipelineId: { type: 'string', description: '流水线 UUID' },
        },
      },
      execute: async (args, exec) => {
        const conversationId = typeof exec?.sessionId === 'string' ? exec.sessionId.trim() : ''
        if (!conversationId) {
          return { ok: false, code: 'missing_session', message: '缺少会话标识，无法取消流水线' }
        }
        const pipelineId = typeof args.pipelineId === 'string' ? args.pipelineId.trim() : ''
        try {
          const existing = await pipelines.getById(pipelineId)
          if (existing.conversationId !== conversationId) {
            return { ok: false, code: 'forbidden', message: '无权取消其他会话的流水线' }
          }
          const pipeline = await pipelines.cancelPipeline(pipelineId)
          return { ok: true, pipeline }
        } catch (err) {
          return { ok: false, code: 'cancel_pipeline_failed', message: err instanceof Error ? err.message : String(err) }
        }
      },
    },
  ]
}
