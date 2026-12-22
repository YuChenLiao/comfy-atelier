import { PERSONAL_PACK_ID } from 'agent-comfyui-workbench-core/materials'
import type { ContextCompactionSummary, MessageDto, MessagePart } from '@atelier/shared'

export type SequencedMessage = MessageDto & { seq: number }

export interface CompactionOptions {
  keepRecentUserTurns?: number
  toolResultCompactChars?: number
  imageEstimatedChars?: number
  advanceReclaimableChars?: number
  advanceMinMessages?: number
}

export const DEFAULT_COMPACTION_OPTIONS = {
  keepRecentUserTurns: 2,
  toolResultCompactChars: 1200,
  imageEstimatedChars: 4000,
  advanceReclaimableChars: 12_000,
  advanceMinMessages: 16,
} as const

function serializedResultLength(result: unknown): number {
  if (typeof result === 'string') return result.length
  try {
    return JSON.stringify(result ?? {}).length
  } catch {
    return 0
  }
}

function isRealUserMessage(row: { role: string; parts: MessagePart[] }): boolean {
  return row.role === 'user' && row.parts.some(p => p.type !== 'notice')
}

function findKeepWindowStartIndex(
  rows: ReadonlyArray<{ role: string; parts: MessagePart[] }>,
  keepRecentUserTurns: number,
): number {
  const turnStarts: number[] = []
  for (let i = 0; i < rows.length; i += 1) {
    const currentIsReal = isRealUserMessage(rows[i]!)
    const prevIsReal = i > 0 && isRealUserMessage(rows[i - 1]!)
    if (currentIsReal && !prevIsReal) {
      turnStarts.push(i)
    }
  }
  if (turnStarts.length <= keepRecentUserTurns) return 0
  return turnStarts[turnStarts.length - keepRecentUserTurns]!
}

function estimateReclaimableWeight(
  rowsInRange: ReadonlyArray<{ parts: MessagePart[] }>,
  toolResultCompactChars: number,
  imageEstimatedChars: number,
): number {
  let weight = 0
  for (const row of rowsInRange) {
    for (const part of row.parts) {
      if (part.type === 'tool_result') {
        const len = serializedResultLength(part.result)
        if (len > toolResultCompactChars) weight += len
      } else if (part.type === 'image') {
        weight += imageEstimatedChars
      } else if (part.type === 'asset_ref' && part.kind === 'image') {
        weight += imageEstimatedChars
      } else if (part.type === 'region_edit') {
        weight += imageEstimatedChars
      } else if (part.type === 'skill_invoke' && part.body.length > toolResultCompactChars) {
        weight += part.body.length
      } else if (
        part.type === 'material_ref'
        && part.kind === 'entry'
        && part.packId === PERSONAL_PACK_ID
        && part.hasImage
        && !part.crop
      ) {
        weight += imageEstimatedChars
      }
    }
  }
  return weight
}

export function computeNextCompactWatermark(
  rows: ReadonlyArray<SequencedMessage>,
  currentCompactBeforeSeq: number,
  opts?: CompactionOptions,
): number {
  const keepRecentUserTurns = opts?.keepRecentUserTurns ?? DEFAULT_COMPACTION_OPTIONS.keepRecentUserTurns
  const toolResultCompactChars = opts?.toolResultCompactChars ?? DEFAULT_COMPACTION_OPTIONS.toolResultCompactChars
  const imageEstimatedChars = opts?.imageEstimatedChars ?? DEFAULT_COMPACTION_OPTIONS.imageEstimatedChars
  const advanceReclaimableChars = opts?.advanceReclaimableChars ?? DEFAULT_COMPACTION_OPTIONS.advanceReclaimableChars
  const advanceMinMessages = opts?.advanceMinMessages ?? DEFAULT_COMPACTION_OPTIONS.advanceMinMessages

  const keepStart = findKeepWindowStartIndex(rows, keepRecentUserTurns)
  if (keepStart <= 0) return currentCompactBeforeSeq

  const candidateSeq = Number(rows[keepStart - 1]!.seq)
  if (!Number.isFinite(candidateSeq) || candidateSeq <= currentCompactBeforeSeq) {
    return currentCompactBeforeSeq
  }

  const rangeRows = rows.filter(r => {
    const seq = Number(r.seq)
    return seq > currentCompactBeforeSeq && seq <= candidateSeq
  })
  const reclaimable = estimateReclaimableWeight(rangeRows, toolResultCompactChars, imageEstimatedChars)

  if (
    reclaimable >= advanceReclaimableChars
    || (rangeRows.length >= advanceMinMessages && reclaimable > 0)
  ) {
    return candidateSeq
  }
  return currentCompactBeforeSeq
}

function summarizeToolResult(
  toolName: string,
  result: unknown,
  isError: boolean | undefined,
  originalChars: number,
): Record<string, unknown> {
  const summary: Record<string, unknown> = {
    _compacted: true,
    tool: toolName,
  }

  if (typeof result === 'string') {
    summary.ok = !isError
    summary.preview = result.slice(0, 200)
  } else if (result && typeof result === 'object' && !Array.isArray(result)) {
    const rec = result as Record<string, unknown>
    summary.ok = typeof rec.ok === 'boolean' ? rec.ok : !isError
    if (typeof rec.code === 'string') summary.code = rec.code
    if (typeof rec.promptId === 'string') summary.promptId = rec.promptId
    if (Array.isArray(rec.promptIds)) {
      summary.promptIds = rec.promptIds.filter((v): v is string => typeof v === 'string').slice(0, 12)
    }
    if (typeof rec.workflowId === 'string') summary.workflowId = rec.workflowId
    if (typeof rec.assetId === 'string') summary.assetId = rec.assetId
    if (typeof rec.ref === 'string') summary.ref = rec.ref
    if (typeof rec.count === 'number') summary.count = rec.count
    if (typeof rec.total === 'number') summary.total = rec.total
    if (Array.isArray(rec.enabledGroups)) {
      summary.enabledGroups = rec.enabledGroups.filter((v): v is string => typeof v === 'string')
    }
    if (Array.isArray(rec.newlyAddedTools)) {
      summary.newlyAddedTools = rec.newlyAddedTools.filter((v): v is string => typeof v === 'string')
    }
    if (typeof rec.message === 'string') summary.message = rec.message.slice(0, 200)
    if (typeof rec.error === 'string') summary.error = rec.error.slice(0, 200)
    if (toolName === 'atelier_critique_image') {
      if (typeof rec.shortCircuited === 'boolean') summary.shortCircuited = rec.shortCircuited
      const prog = rec.programmatic as Record<string, unknown> | undefined
      if (prog && typeof prog.verdict === 'string') summary.verdict = prog.verdict
      const vlm = rec.vlm as Record<string, unknown> | undefined
      if (vlm && typeof vlm.overallScore === 'number') summary.overallScore = vlm.overallScore
    }
  } else {
    summary.ok = !isError
  }

  summary.originalChars = originalChars
  summary.note = '早期工具输出已折叠以节省上下文；如需完整详情请重新调用该工具。'
  return summary
}

export function findManualCompactCutoffSeq(
  rows: ReadonlyArray<SequencedMessage>,
  keepRecentUserTurns = 1,
): { upToSeq: number; compactedCount: number } | null {
  const keepStart = findKeepWindowStartIndex(rows, keepRecentUserTurns)
  if (keepStart <= 0) return null
  const upToSeq = Number(rows[keepStart - 1]!.seq)
  if (!Number.isFinite(upToSeq) || upToSeq <= 0) return null
  return { upToSeq, compactedCount: keepStart }
}

export function projectHistoryForLlm(
  rows: ReadonlyArray<SequencedMessage>,
  compactBeforeSeq: number,
  opts?: Pick<CompactionOptions, 'toolResultCompactChars'> & {
    compactSummary?: ContextCompactionSummary | null
  },
): {
  history: MessageDto[]
  compactedMessageIds: Set<string>
} {
  const toolResultCompactChars = opts?.toolResultCompactChars ?? DEFAULT_COMPACTION_OPTIONS.toolResultCompactChars
  const summary = opts?.compactSummary && opts.compactSummary.upToSeq > 0 ? opts.compactSummary : null
  const compactedMessageIds = new Set<string>()
  const history: MessageDto[] = []

  if (summary && rows.length > 0) {
    const convId = rows[0]!.conversationId
    history.push({
      id: `compact-summary-${summary.upToSeq}`,
      conversationId: convId,
      role: 'user',
      parts: [
        {
          type: 'text',
          text: `[早期对话结构化总结 · 已压缩前 ${summary.compactedMessageCount} 条历史消息]\n\n${summary.summary}`,
        },
      ],
      tokenUsage: null,
      createdAt: summary.createdAt,
    })
  }

  for (const row of rows) {
    const { seq, ...dto } = row
    const numSeq = Number(seq)
    if (summary && numSeq <= summary.upToSeq) {
      compactedMessageIds.add(dto.id)
      continue
    }
    if (compactBeforeSeq > 0 && numSeq <= compactBeforeSeq) {
      compactedMessageIds.add(dto.id)
      const projectedParts = dto.parts.map((part): MessagePart => {
        if (part.type === 'skill_invoke' && part.body.length > toolResultCompactChars) {
          return {
            type: 'text',
            text: `[已调用技能 /${part.skillId}（${part.name}，正文已折叠以节省上下文）]`,
          }
        }
        if (part.type !== 'tool_result') return part
        const len = serializedResultLength(part.result)
        if (len <= toolResultCompactChars) return part
        return {
          ...part,
          result: summarizeToolResult(part.name, part.result, part.isError, len),
        }
      })
      history.push({ ...dto, parts: projectedParts })
    } else {
      history.push(dto)
    }
  }

  return { history, compactedMessageIds }
}
