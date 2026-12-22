import type { AssetItemDto, WorkflowListItemDto } from '@atelier/shared'
import type { MaterialRefSelection } from '../materials/index.js'

export type MentionCategory = 'all' | 'asset' | 'material' | 'workflow'

export interface MentionTriggerMatch {
  start: number
  end: number
  rawQuery: string
  category: MentionCategory
  query: string
}

export type MentionCandidate =
  | {
      kind: 'asset'
      key: string
      label: string
      sublabel: string
      thumbUrl: string
      asset: AssetItemDto
    }
  | {
      kind: 'material'
      key: string
      label: string
      sublabel: string
      thumbUrl?: string
      selection: MaterialRefSelection
    }
  | {
      kind: 'workflow'
      key: string
      label: string
      sublabel: string
      workflow: WorkflowListItemDto
    }

const PREFIX_CATEGORY_MAP: Record<string, MentionCategory> = {
  资产: 'asset',
  asset: 'asset',
  assets: 'asset',
  素材: 'material',
  material: 'material',
  materials: 'material',
  工作流: 'workflow',
  workflow: 'workflow',
  workflows: 'workflow',
  wf: 'workflow',
}

export function detectMentionTrigger(text: string, caret: number): MentionTriggerMatch | null {
  const before = text.slice(0, caret)
  // Skip inside fenced code blocks (odd number of ``` occurrences before caret)
  const fenceCount = (before.match(/```/g) ?? []).length
  if (fenceCount % 2 === 1) return null

  const match = before.match(/(?:^|[\s，。、；：！？（【「『([])@([^\s@]*)$/)
  if (!match) return null
  const rawQuery = match[1] ?? ''
  const start = caret - rawQuery.length - 1
  const sepIdx = rawQuery.search(/[:：]/)
  if (sepIdx > 0) {
    const prefix = rawQuery.slice(0, sepIdx).trim().toLowerCase()
    const mapped = PREFIX_CATEGORY_MAP[prefix]
    if (mapped) {
      return {
        start,
        end: caret,
        rawQuery,
        category: mapped,
        query: rawQuery.slice(sepIdx + 1).trim(),
      }
    }
  }
  return {
    start,
    end: caret,
    rawQuery,
    category: 'all',
    query: rawQuery.trim(),
  }
}

export function filterWorkflowsForMention(
  workflows: readonly WorkflowListItemDto[],
  query: string,
  limit = 6,
): WorkflowListItemDto[] {
  const enabledWorkflows = workflows.filter(w => w.enabled !== false)
  const q = query.trim().toLowerCase()
  const matched = q
    ? enabledWorkflows.filter(w => {
        const hay = [
          w.workflowId,
          w.title ?? '',
          w.description ?? '',
          w.model ?? '',
          w.modelKind ?? '',
          ...(w.presets ?? []),
        ].join(' ').toLowerCase()
        return hay.includes(q)
      })
    : [...enabledWorkflows]

  const sorted = matched.sort((a, b) => {
    if (q) {
      const aPre = a.workflowId.toLowerCase().startsWith(q) || (a.title ?? '').toLowerCase().startsWith(q) ? 0 : 1
      const bPre = b.workflowId.toLowerCase().startsWith(q) || (b.title ?? '').toLowerCase().startsWith(q) ? 0 : 1
      if (aPre !== bPre) return aPre - bPre
    }
    return a.workflowId.localeCompare(b.workflowId)
  })
  return sorted.slice(0, limit)
}
