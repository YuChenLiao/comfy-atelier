import type { ToolSpec } from 'agent-comfyui-workbench-core'
import type { ToolsetMode } from '@atelier/shared'

export type DynamicToolGroup = 'batch' | 'edit' | 'materials'

const BASE_TOOL_NAMES = new Set<string>([
  'comfyui_doctor',
  'comfyui_workflow',
  'comfyui_run',
  'comfyui_runs',
  'comfyui_rerun',
  'atelier_inspect_asset',
  'atelier_inspect_material',
])

const GROUP_TOOL_NAMES: Record<DynamicToolGroup, readonly string[]> = {
  batch: ['comfyui_run_batch'],
  edit: ['comfyui_workflow_edit', 'comfyui_node_search'],
  materials: [
    'comfyui_material',
    'comfyui_character',
    'comfyui_costume',
    'comfyui_pose',
    'comfyui_compose',
    'danbooru_lookup',
    'danbooru_sync',
  ],
}

export const ENABLE_TOOLS_NAME = 'atelier_enable_tools'

export interface TurnToolSession {
  getActiveTools: () => ToolSpec[]
  getActiveToolDefs: () => Array<{ name: string; description: string; parameters: Record<string, unknown> }>
  getTool: (name: string) => ToolSpec | undefined
  resolveToolForExecution: (name: string) => ToolSpec | undefined
  getEnabledGroups: () => DynamicToolGroup[]
}

export function createTurnToolSession(
  allTools: readonly ToolSpec[],
  initialMode: ToolsetMode = 'lite',
): TurnToolSession {
  const byName = new Map(allTools.map(t => [t.name, t]))
  const enabledGroups = new Set<DynamicToolGroup>()

  if (initialMode === 'core') {
    enabledGroups.add('batch')
    enabledGroups.add('edit')
  } else if (initialMode === 'full') {
    enabledGroups.add('batch')
    enabledGroups.add('edit')
    enabledGroups.add('materials')
  }

  const availableGroupList = (Object.keys(GROUP_TOOL_NAMES) as DynamicToolGroup[]).filter(group =>
    GROUP_TOOL_NAMES[group].some(name => byName.has(name)),
  )

  const enableMetaTool: ToolSpec = {
    name: ENABLE_TOOLS_NAME,
    description:
      '按需加载额外 ComfyUI 扩展工具组（减少上下文开销）。可用分组：'
      + 'batch（批量出图与参数网格 comfyui_run_batch）、'
      + 'edit（修改工作流节点与搜索节点 comfyui_workflow_edit / comfyui_node_search）、'
      + 'materials（画风/角色/服饰/姿态/Danbooru 标签与提示词拼装素材库）。调用后下一步即可直接使用对应工具。',
    parameters: {
      type: 'object',
      additionalProperties: false,
      required: ['groups'],
      properties: {
        groups: {
          type: 'array',
          items: {
            type: 'string',
            enum: ['batch', 'edit', 'materials'],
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
        if (item === 'batch' || item === 'edit' || item === 'materials') {
          const group: DynamicToolGroup = item
          validGroups.push(group)
          if (!enabledGroups.has(group)) {
            enabledGroups.add(group)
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
          message: '请至少提供一个有效分组：batch、edit 或 materials。',
        }
      }

      return {
        ok: true,
        enabledGroups: [...enabledGroups],
        newlyAddedTools,
        hint: newlyAddedTools.length > 0
          ? `已加载工具：${newlyAddedTools.join(', ')}，现在可以直接调用它们。`
          : '请求的分组已处于启用状态，可直接调用相关工具。',
      }
    },
  }

  const computeActiveTools = (): ToolSpec[] => {
    const allowed = new Set<string>(BASE_TOOL_NAMES)
    for (const group of enabledGroups) {
      for (const name of GROUP_TOOL_NAMES[group]) {
        allowed.add(name)
      }
    }
    const list: ToolSpec[] = []
    for (const tool of allTools) {
      if (allowed.has(tool.name)) list.push(tool)
    }
    // Keep any extra non-core custom tools in tests/stubs visible too
    const knownCoreNames = new Set<string>([
      ...BASE_TOOL_NAMES,
      ...GROUP_TOOL_NAMES.batch,
      ...GROUP_TOOL_NAMES.edit,
      ...GROUP_TOOL_NAMES.materials,
    ])
    for (const tool of allTools) {
      if (!knownCoreNames.has(tool.name)) list.push(tool)
    }

    const hasUnloadedGroups = availableGroupList.some(g => !enabledGroups.has(g))
    if (hasUnloadedGroups) {
      list.push(enableMetaTool)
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
      if (name === ENABLE_TOOLS_NAME) return enableMetaTool
      return computeActiveTools().find(t => t.name === name)
    },
    resolveToolForExecution: (name: string) => {
      if (name === ENABLE_TOOLS_NAME) return enableMetaTool
      const tool = byName.get(name)
      if (!tool) return undefined
      for (const group of Object.keys(GROUP_TOOL_NAMES) as DynamicToolGroup[]) {
        if (GROUP_TOOL_NAMES[group].includes(name)) enabledGroups.add(group)
      }
      return tool
    },
    getEnabledGroups: () => [...enabledGroups],
  }
}
