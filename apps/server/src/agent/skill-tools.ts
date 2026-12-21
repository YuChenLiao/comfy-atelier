import type { ToolSpec } from 'agent-comfyui-workbench-core'
import type { PromptsService } from '../prompts/prompts.service.js'

export function createReadSkillTool(prompts: PromptsService): ToolSpec {
  return {
    name: 'atelier_read_skill',
    description:
      '按需读取指定通用创作技能（L2）的完整正文。仅用于读取 L2 按需目录中列出的技能；若用户消息已附带对应 <skill_content> 则无需重复调用。',
    parameters: {
      type: 'object',
      additionalProperties: false,
      required: ['skillId'],
      properties: {
        skillId: {
          type: 'string',
          description: '通用技能 ID（slug），来自系统提示词中的按需技能目录',
        },
      },
    },
    execute: async args => {
      const skillId = typeof args.skillId === 'string' ? args.skillId.trim() : ''
      if (!skillId) {
        return { ok: false, error: 'skillId 不能为空' }
      }
      const skill = await prompts.getSkill(skillId)
      if (!skill || skill.kind !== 'general' || skill.activation === 'off') {
        return { ok: false, error: `找不到已启用的通用技能：${skillId}` }
      }
      return {
        ok: true,
        id: skill.id,
        name: skill.name,
        description: skill.description,
        body: skill.body,
      }
    },
  }
}

export function createSaveCreativeModeTool(prompts: PromptsService): ToolSpec {
  return {
    name: 'atelier_save_creative_mode',
    description:
      '保存一份自定义「创作模式（Creative Mode）」。仅在模式共创向导会话中使用；严禁覆盖内置模式或通用技能。',
    parameters: {
      type: 'object',
      additionalProperties: false,
      required: ['id', 'name', 'body'],
      properties: {
        id: {
          type: 'string',
          description: '模式唯一 slug ID（小写字母、数字和连字符，例如 cel-watercolor）',
        },
        name: {
          type: 'string',
          description: '模式显示名称（1–60 字符）',
        },
        description: {
          type: 'string',
          description: '一句话简介（≤ 240 字符），用于在模式列表中快速识别',
        },
        body: {
          type: 'string',
          description: '模式指令正文（Markdown，建议 300–800 字，上限 16000 字符）',
        },
        overwrite: {
          type: 'boolean',
          description: '是否覆盖已存在的同名自定义创作模式（默认 false；严禁覆盖内置模式或通用技能）',
        },
      },
    },
    execute: async args => {
      const id = typeof args.id === 'string' ? args.id.trim().toLowerCase() : ''
      const name = typeof args.name === 'string' ? args.name.trim() : ''
      const description = typeof args.description === 'string' ? args.description.trim() : ''
      const body = typeof args.body === 'string' ? args.body.trim() : ''
      const overwrite = args.overwrite === true

      try {
        const existing = id ? await prompts.getSkill(id) : null
        if (existing) {
          if (!overwrite) {
            return {
              ok: false,
              code: 'already_exists',
              error: `ID「${id}」已存在；请更换新 ID，或征得用户确认后传 overwrite: true 覆盖自定义模式。`,
            }
          }
          if (existing.trust !== 'user' || existing.kind !== 'mode') {
            return {
              ok: false,
              code: 'forbidden_overwrite',
              error: `ID「${id}」为内置条目或非创作模式，严禁覆盖，请更换新 ID。`,
            }
          }
          const updated = await prompts.updateSkill(id, { name, description, body })
          return {
            ok: true,
            replaced: true,
            mode: { id: updated.id, name: updated.name, description: updated.description },
            hint: `已更新自定义创作模式「${updated.name}」(${updated.id})。`,
          }
        }

        const created = await prompts.createSkill({
          id,
          kind: 'mode',
          name,
          description,
          body,
        })
        return {
          ok: true,
          replaced: false,
          mode: { id: created.id, name: created.name, description: created.description },
          hint: `已创建自定义创作模式「${created.name}」(${created.id})，用户可直接点击「用此模式新建对话」开始使用。`,
        }
      } catch (err) {
        return {
          ok: false,
          error: err instanceof Error ? err.message : String(err),
        }
      }
    },
  }
}
