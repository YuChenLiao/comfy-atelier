import type { ToolSpec } from 'agent-comfyui-workbench-core'
import type { AssetsService } from '../assets/assets.service.js'

export const INSPECT_ASSET_TOOL_NAME = 'atelier_inspect_asset'

export function createAtelierNativeTools(assets?: AssetsService): ToolSpec[] {
  if (!assets) return []
  return [
    {
      name: INSPECT_ASSET_TOOL_NAME,
      description:
        '查询用户在对话中引用的画室资产完整参数（完整正向/负向提示词、全部变量 vars、工作流 ID、底模、种子、尺寸、LoRA 与授权本地路径）。'
        + '当消息中出现 `[引用资产 assetId=...]` 且需要复刻、微调提示词或查看完整参数时调用此工具。',
      parameters: {
        type: 'object',
        additionalProperties: false,
        required: ['assetId'],
        properties: {
          assetId: {
            type: 'string',
            description: '引用资产的 UUID（来自消息中的 assetId 字段）',
          },
        },
      },
      execute: async args => {
        const assetId = typeof args.assetId === 'string' ? args.assetId.trim() : ''
        if (!assetId) {
          return { ok: false, code: 'invalid_asset_id', message: '请提供有效的 assetId（UUID）' }
        }
        try {
          return await assets.inspectAsset(assetId)
        } catch (err) {
          return {
            ok: false,
            code: 'asset_not_found',
            message: err instanceof Error ? err.message : String(err),
          }
        }
      },
    },
  ]
}
