import type { WorkflowListItemDto } from '@atelier/shared'

export type WorkflowFilter = 'all' | 'enabled' | 'image' | 'warning' | 'disabled'

export interface WorkflowGroup {
  key: string
  label: string
  kind: string
  items: WorkflowListItemDto[]
  enabledCount: number
  warning: boolean
  tail: boolean
}

const TAIL_KEY = '\u0000tail'
export const TAIL_LABEL = '后处理 / 通用工具'
const WEIGHT_EXT = /\.(safetensors|ckpt|gguf|pt|pth|bin)$/i
const MODEL_KINDS = new Set(['checkpoint', 'diffusion'])

function normalizePath(value: string): string {
  return value.replace(/\\/g, '/').trim().toLowerCase()
}

function labelOf(model: string): string {
  const normalized = model.replace(/\\/g, '/')
  const base = normalized.slice(normalized.lastIndexOf('/') + 1)
  return base.replace(WEIGHT_EXT, '')
}

export function modelGroupOf(item: WorkflowListItemDto): {
  key: string
  label: string
  kind: string
  tail: boolean
} {
  const model = typeof item.model === 'string' ? item.model.trim() : ''
  const kind = typeof item.modelKind === 'string' ? item.modelKind : ''
  if (model === '' || !MODEL_KINDS.has(kind)) {
    return { key: TAIL_KEY, label: TAIL_LABEL, kind: '', tail: true }
  }
  return { key: normalizePath(model), label: labelOf(model), kind, tail: false }
}

function matchesQuery(item: WorkflowListItemDto, query: string): boolean {
  if (query === '') return true
  const haystack = `${item.title} ${item.workflowId} ${item.model} ${item.description}`.toLowerCase()
  return haystack.includes(query)
}

export function matchesFilter(
  item: WorkflowListItemDto,
  filter: WorkflowFilter,
  auditWarnIds?: ReadonlySet<string>,
): boolean {
  if (filter === 'enabled') return item.enabled !== false
  if (filter === 'disabled') return item.enabled === false
  if (filter === 'image') return (item.imageSlots?.length ?? 0) > 0
  if (filter === 'warning') {
    return (item.missingModels?.length ?? 0) > 0 || (auditWarnIds?.has(item.workflowId) ?? false)
  }
  return true
}

export function groupWorkflows(
  items: readonly WorkflowListItemDto[],
  options: { query?: string; filter?: WorkflowFilter; auditWarnIds?: ReadonlySet<string> } = {},
): WorkflowGroup[] {
  const query = (options.query ?? '').trim().toLowerCase()
  const filter = options.filter ?? 'all'
  const auditWarnIds = options.auditWarnIds
  const groups = new Map<string, WorkflowGroup>()

  for (const item of items) {
    if (!matchesFilter(item, filter, auditWarnIds)) continue
    if (!matchesQuery(item, query)) continue
    const shape = modelGroupOf(item)
    const itemWarning = (item.missingModels?.length ?? 0) > 0 || (auditWarnIds?.has(item.workflowId) ?? false)
    const existing = groups.get(shape.key)
    if (!existing) {
      groups.set(shape.key, {
        key: shape.key,
        label: shape.label,
        kind: shape.kind,
        items: [item],
        enabledCount: item.enabled === false ? 0 : 1,
        warning: itemWarning,
        tail: shape.tail,
      })
    } else {
      existing.items.push(item)
      if (item.enabled !== false) existing.enabledCount += 1
      if (itemWarning) existing.warning = true
    }
  }

  return [...groups.values()].sort((a, b) => {
    if (a.tail !== b.tail) return a.tail ? 1 : -1
    if (a.enabledCount !== b.enabledCount) return b.enabledCount - a.enabledCount
    return a.label.localeCompare(b.label)
  })
}

export function resolveExpanded(
  groups: readonly WorkflowGroup[],
  saved: Record<string, boolean>,
  forceExpandAll: boolean,
): Record<string, boolean> {
  const out: Record<string, boolean> = {}
  for (const group of groups) {
    out[group.key] = forceExpandAll ? true : saved[group.key] === true
  }
  return out
}

export function isFiltering(query: string, filter: WorkflowFilter): boolean {
  return query.trim() !== '' || filter !== 'all'
}

export function groupsToExpandForAudit(
  groups: readonly WorkflowGroup[],
  audited: ReadonlySet<string>,
): string[] {
  return groups
    .filter(group => group.items.some(item => audited.has(item.workflowId)))
    .map(group => group.key)
}

export const WORKFLOW_FILTERS: Array<{ value: WorkflowFilter; label: string }> = [
  { value: 'all', label: '全部' },
  { value: 'enabled', label: '已启用' },
  { value: 'image', label: '吃图' },
  { value: 'warning', label: '有告警' },
  { value: 'disabled', label: '已停用' },
]

export function prefKeyOf(group: WorkflowGroup): string {
  return group.tail ? 'atelier-wf-group-tail' : `atelier-wf-group-${group.key}`
}

export function readBoolPref(key: string): boolean {
  try { return localStorage.getItem(key) === '1' } catch { return false }
}

export function writeBoolPref(key: string, val: boolean): void {
  try { localStorage.setItem(key, val ? '1' : '0') } catch { /* ignore */ }
}
