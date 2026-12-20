import type { ToolSpec } from 'agent-comfyui-workbench-core'
import type { LlmProviderId } from '@atelier/shared'
import type { VlmCritiqueService } from '../vision/vlm-critique.service.js'

export const CRITIQUE_IMAGE_TOOL_NAME = 'atelier_critique_image'

export function createCritiqueImageTool(
  vision: VlmCritiqueService,
  preferredTarget?: { provider: LlmProviderId; model: string },
): ToolSpec {
  return {
    name: CRITIQUE_IMAGE_TOOL_NAME,
    description:
      '两级视觉审图工具：先运行确定性程序分析（分辨率、清晰度、香农熵、曝光/过饱和、全黑/全白废图短路拦截），'
      + '通过后再调用视觉模型输出结构化缺陷清单与参数微调建议。仅接受 assetId、promptId 或 uploadId，不接受任意本地路径。',
    parameters: {
      type: 'object',
      additionalProperties: false,
      properties: {
        assetId: {
          type: 'string',
          description: '画室资产 UUID（来自引用资产或资产库）',
        },
        promptId: {
          type: 'string',
          description: '生图任务 promptId（优先查入库资产，未入库时自动兜底读取授权产物）',
        },
        uploadId: {
          type: 'string',
          description: '服务端签发的上传图片 uploadId',
        },
        artifactIndex: {
          type: 'integer',
          minimum: 0,
          maximum: 15,
          description: '多图产物时的序号（默认 0）',
        },
        expectedPrompt: {
          type: 'string',
          description: '可选：用于核对画面贴合度的期望提示词（留空则自动读取资产/任务记录）',
        },
        forceVlm: {
          type: 'boolean',
          description: '是否在程序预检判废时仍强制调用视觉模型（默认 false）',
        },
      },
    },
    execute: async (args, exec) => {
      const assetId = typeof args.assetId === 'string' && args.assetId.trim() ? args.assetId.trim() : undefined
      const promptId = typeof args.promptId === 'string' && args.promptId.trim() ? args.promptId.trim() : undefined
      const uploadId = typeof args.uploadId === 'string' && args.uploadId.trim() ? args.uploadId.trim() : undefined
      const artifactIndex = typeof args.artifactIndex === 'number' && Number.isFinite(args.artifactIndex)
        ? Math.max(0, Math.floor(args.artifactIndex))
        : undefined
      const expectedPrompt = typeof args.expectedPrompt === 'string' && args.expectedPrompt.trim()
        ? args.expectedPrompt.trim()
        : undefined
      const forceVlm = args.forceVlm === true

      if (!assetId && !promptId && !uploadId) {
        return { ok: false, code: 'invalid_target', message: '请提供 assetId、promptId 或 uploadId 之一' }
      }

      try {
        return await vision.critiqueImage({
          ...(assetId ? { assetId } : {}),
          ...(promptId ? { promptId } : {}),
          ...(uploadId ? { uploadId } : {}),
          ...(artifactIndex !== undefined ? { artifactIndex } : {}),
          ...(expectedPrompt ? { expectedPrompt } : {}),
          forceVlm,
          ...(preferredTarget ? { preferredProvider: preferredTarget.provider, preferredModel: preferredTarget.model } : {}),
          ...(exec?.signal ? { signal: exec.signal } : {}),
        })
      } catch (err) {
        return {
          ok: false,
          code: 'critique_failed',
          message: err instanceof Error ? err.message : String(err),
        }
      }
    },
  }
}
