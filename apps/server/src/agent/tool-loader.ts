import type { ToolSpec } from 'agent-comfyui-workbench-core'
import type { MessagePart } from '@atelier/shared'

export type DynamicToolGroup = 'edit' | 'materials' | 'pipeline' | 'memory'
export type AutoToolGroup = 'asset_inspect' | 'material_inspect' | 'skill_read' | 'mode_creator'
export type SessionToolGroup = DynamicToolGroup | AutoToolGroup

export const BASE_TOOL_NAMES = [
  'comfyui_workflow',
  'comfyui_run',
  'comfyui_run_batch',
  'comfyui_runs',
  'comfyui_rerun',
  'atelier_knowledge_search',
  'atelier_critique_image',
  'atelier_ask_user',
] as const

const DYNAMIC_GROUPS: readonly DynamicToolGroup[] = ['edit', 'materials', 'pipeline', 'memory']

export const GROUP_TOOL_NAMES: Record<SessionToolGroup, readonly string[]> = {
  edit: ['comfyui_workflow_edit', 'comfyui_node_search', 'comfyui_doctor'],
  materials: [
    'comfyui_material',
    'comfyui_character',
    'comfyui_costume',
    'comfyui_pose',
    'comfyui_compose',
    'danbooru_lookup',
    'danbooru_sync',
  ],
  pipeline: ['atelier_start_pipeline', 'atelier_get_pipeline', 'atelier_cancel_pipeline'],
  memory: ['atelier_propose_memory_update'],
  asset_inspect: ['atelier_inspect_asset'],
  material_inspect: ['atelier_inspect_material'],
  skill_read: ['atelier_read_skill'],
  mode_creator: ['atelier_save_creative_mode'],
}

const ALL_GROUPS: readonly SessionToolGroup[] = [
  'edit',
  'materials',
  'pipeline',
  'memory',
  'asset_inspect',
  'material_inspect',
  'skill_read',
  'mode_creator',
]

const VALID_GROUP_SET = new Set<string>(ALL_GROUPS)

const TOOL_TO_GROUP = new Map<string, SessionToolGroup>()
for (const group of ALL_GROUPS) {
  for (const name of GROUP_TOOL_NAMES[group]) {
    TOOL_TO_GROUP.set(name, group)
  }
}

const KNOWN_CORE_NAMES = new Set<string>([
  ...BASE_TOOL_NAMES,
  ...TOOL_TO_GROUP.keys(),
])

export const ENABLE_TOOLS_NAME = 'atelier_enable_tools'

export function parseStoredToolGroups(raw: unknown): SessionToolGroup[] {
  if (!Array.isArray(raw)) return []
  const seen = new Set<SessionToolGroup>()
  const out: SessionToolGroup[] = []
  for (const item of raw) {
    if (typeof item === 'string' && VALID_GROUP_SET.has(item)) {
      const group = item as SessionToolGroup
      if (!seen.has(group)) {
        seen.add(group)
        out.push(group)
      }
    }
  }
  return out
}

export function detectRequiredGroupsFromHistory(
  rows: ReadonlyArray<{ parts: MessagePart[] }>,
): SessionToolGroup[] {
  const seen = new Set<SessionToolGroup>()
  const out: SessionToolGroup[] = []
  const add = (group: SessionToolGroup): void => {
    if (!seen.has(group)) {
      seen.add(group)
      out.push(group)
    }
  }

  for (const row of rows) {
    for (const part of row.parts) {
      if (part.type === 'asset_ref' || (part.type === 'region_edit' && part.assetId)) {
        add('asset_inspect')
      } else if (part.type === 'material_ref') {
        add('material_inspect')
      } else if (part.type === 'tool_call') {
        const owner = TOOL_TO_GROUP.get(part.name)
        if (owner) add(owner)
      }
    }
  }
  return out
}

export interface SessionToolLoader {
  getActiveTools: () => ToolSpec[]
  getActiveToolDefs: () => Array<{ name: string; description: string; parameters: Record<string, unknown> }>
  getTool: (name: string) => ToolSpec | undefined
  resolveToolForExecution: (name: string) => ToolSpec | undefined
  enableGroups: (groups: readonly SessionToolGroup[]) => SessionToolGroup[]
  getEnabledGroups: () => SessionToolGroup[]
  drainDirtyGroups: () => SessionToolGroup[] | null
}

export function createSessionToolLoader(
  allTools: readonly ToolSpec[],
  initialGroups: readonly SessionToolGroup[] = [],
): SessionToolLoader {
  const byName = new Map(allTools.map(t => [t.name, t]))
  const enabledOrder: SessionToolGroup[] = []
  const enabledSet = new Set<SessionToolGroup>()
  let dirty = false

  for (const group of initialGroups) {
    if (VALID_GROUP_SET.has(group) && !enabledSet.has(group)) {
      enabledSet.add(group)
      enabledOrder.push(group)
    }
  }

  const hasDynamicTools = DYNAMIC_GROUPS.some(group =>
    GROUP_TOOL_NAMES[group].some(name => byName.has(name)),
  )

  const enableGroups = (groups: readonly SessionToolGroup[]): SessionToolGroup[] => {
    const added: SessionToolGroup[] = []
    for (const group of groups) {
      if (VALID_GROUP_SET.has(group) && !enabledSet.has(group)) {
        enabledSet.add(group)
        enabledOrder.push(group)
        added.push(group)
        dirty = true
      }
    }
    return added
  }

  const enableMetaTool: ToolSpec = {
    name: ENABLE_TOOLS_NAME,
    description:
      '按需加载额外 ComfyUI 扩展工具组（会话内单调追加，保持前缀缓存稳定）。可用分组：'
      + 'edit（修改工作流节点、搜索节点与环境诊断 comfyui_workflow_edit / comfyui_node_search / comfyui_doctor）、'
      + 'materials（画风/角色/服饰/姿态/Danbooru 标签与提示词拼装素材库）、'
      + 'pipeline（多阶段创作流水线 Draft→Pick→Refine/Upscale 编排工具 atelier_start_pipeline / atelier_get_pipeline / atelier_cancel_pipeline）、'
      + 'memory（需用户确认的记忆沉淀提案工具 atelier_propose_memory_update，用于写回工作流 Skill、技能参考文档或 OC 个人素材）。调用后下一步即可直接使用对应工具。',
    parameters: {
      type: 'object',
      additionalProperties: false,
      required: ['groups'],
      properties: {
        groups: {
          type: 'array',
          items: {
            type: 'string',
            enum: ['edit', 'materials', 'pipeline', 'memory'],
          },
          description: '需要启用的工具分组列表',
        },
      },
    },
    execute: async args => {
      const rawGroups = Array.isArray(args.groups) ? args.groups : []
      const validGroups: DynamicToolGroup[] = []
      const newlyAddedTools: string[] = []

      for (const item of rawGroups) {
        if (item === 'edit' || item === 'materials' || item === 'pipeline' || item === 'memory') {
          const group: DynamicToolGroup = item
          validGroups.push(group)
          const added = enableGroups([group])
          if (added.length > 0) {
            for (const toolName of GROUP_TOOL_NAMES[group]) {
              if (byName.has(toolName)) newlyAddedTools.push(toolName)
            }
          }
        }
      }

      if (validGroups.length === 0) {
        return {
          ok: false,
          code: 'invalid_groups',
          message: '请至少提供一个有效分组：edit、materials、pipeline 或 memory。',
        }
      }

      return {
        ok: true,
        enabledGroups: [...enabledOrder],
        newlyAddedTools,
        hint: newlyAddedTools.length > 0
          ? `已加载工具：${newlyAddedTools.join(', ')}，现在可以直接调用它们。`
          : '请求的分组已处于启用状态，可直接调用相关工具。',
      }
    },
  }

  // Strict append-only ordering for KV Prefix Cache stability:
  // 1. Fixed Base 7 core tools (incl. batch, knowledge_search & critique_image)
  // 2. Fixed slot 8 meta-tool (never removed once dynamic tools exist)
  // 3. Any unknown custom tools (test stubs)
  // 4. Enabled groups in exact activation order, fixed order inside each group
  const computeActiveTools = (): ToolSpec[] => {
    const list: ToolSpec[] = []
    const pushed = new Set<string>()
    const pushTool = (tool: ToolSpec | undefined): void => {
      if (!tool || pushed.has(tool.name)) return
      pushed.add(tool.name)
      list.push(tool)
    }

    for (const name of BASE_TOOL_NAMES) {
      pushTool(byName.get(name))
    }

    if (hasDynamicTools) {
      pushTool(enableMetaTool)
    }

    for (const tool of allTools) {
      if (!KNOWN_CORE_NAMES.has(tool.name)) {
        pushTool(tool)
      }
    }

    for (const group of enabledOrder) {
      for (const name of GROUP_TOOL_NAMES[group]) {
        pushTool(byName.get(name))
      }
    }

    return list
  }

  return {
    getActiveTools: computeActiveTools,
    getActiveToolDefs: () =>
      computeActiveTools().map(t => ({
        name: t.name,
        description: t.description,
        parameters: t.parameters as Record<string, unknown>,
      })),
    getTool: (name: string) => {
      if (name === ENABLE_TOOLS_NAME && hasDynamicTools) return enableMetaTool
      return computeActiveTools().find(t => t.name === name)
    },
    resolveToolForExecution: (name: string) => {
      if (name === ENABLE_TOOLS_NAME && hasDynamicTools) return enableMetaTool
      const tool = byName.get(name)
      if (!tool) return undefined
      const owner = TOOL_TO_GROUP.get(name)
      if (owner) enableGroups([owner])
      return tool
    },
    enableGroups,
    getEnabledGroups: () => [...enabledOrder],
    drainDirtyGroups: () => {
      if (!dirty) return null
      dirty = false
      return [...enabledOrder]
    },
  }
}
