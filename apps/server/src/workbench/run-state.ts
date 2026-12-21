import type { RunArtifact, RunState } from '@atelier/shared'

export const TERMINAL_RUN_STATES = new Set<RunState>(['done', 'failed', 'cancelled'])

export function canApplyRunState(current: RunState, next: RunState): boolean {
  if (current === next) return true
  if (current === 'done') return false
  if (current === 'failed' || current === 'cancelled') return next === 'done'
  if (current === 'running' && next === 'queued') return false
  // current is 'queued', 'running' (non-queued next), or 'unknown'
  return true
}

export function isRunSubmissionCall(toolName: string, args: Record<string, unknown>): boolean {
  if (toolName === 'comfyui_rerun' || toolName === 'comfyui_run_batch') return true
  if (toolName !== 'comfyui_run') return false
  const promptId = args.promptId
  return typeof promptId !== 'string' || promptId.trim() === ''
}

export interface ExtractedSubmittedRun {
  promptId: string
  workflowId: string
  workflowHash: string | null
  vars: Record<string, unknown>
  artifacts: RunArtifact[]
}

export function normalizeRunArtifacts(raw: unknown): RunArtifact[] {
  if (!Array.isArray(raw)) return []
  const out: RunArtifact[] = []
  for (const item of raw) {
    if (typeof item === 'string' && item.trim() !== '') {
      out.push({ path: item.trim() })
    } else if (item && typeof item === 'object' && typeof (item as { path?: unknown }).path === 'string') {
      const rec = item as { path: string; bytes?: unknown; width?: unknown; height?: unknown }
      out.push({
        path: rec.path,
        ...(typeof rec.bytes === 'number' ? { bytes: rec.bytes } : {}),
        ...(typeof rec.width === 'number' ? { width: rec.width } : {}),
        ...(typeof rec.height === 'number' ? { height: rec.height } : {}),
      })
    }
  }
  return out
}

function pickRecord(value: unknown): Record<string, unknown> | undefined {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : undefined
}

export function extractSubmittedRuns(
  toolName: string,
  args: Record<string, unknown>,
  result: unknown,
): ExtractedSubmittedRun[] {
  if (!isRunSubmissionCall(toolName, args)) return []
  const bag = pickRecord(result)
  if (!bag) return []

  const wfArg = pickRecord(args.workflow)?.id
  const fallbackWfId = typeof bag.workflowId === 'string' && bag.workflowId !== ''
    ? bag.workflowId
    : typeof wfArg === 'string' ? wfArg : ''
  const fallbackWfHash = typeof bag.workflowHash === 'string' ? bag.workflowHash : null
  const fallbackVars = pickRecord(bag.effectiveVars)
    ?? pickRecord(bag.effective)
    ?? pickRecord(args.vars)
    ?? {}
  const topArtifacts = normalizeRunArtifacts(bag.artifacts)

  const seen = new Set<string>()
  const out: ExtractedSubmittedRun[] = []

  if (Array.isArray(bag.results)) {
    for (const rawItem of bag.results) {
      const item = pickRecord(rawItem)
      const pid = typeof item?.promptId === 'string' ? item.promptId.trim() : ''
      if (!pid || seen.has(pid)) continue
      seen.add(pid)
      const itemWfId = typeof item?.workflowId === 'string' && item.workflowId !== ''
        ? item.workflowId
        : fallbackWfId
      const itemWfHash = typeof item?.workflowHash === 'string'
        ? item.workflowHash
        : fallbackWfHash
      const itemVars = pickRecord(item?.effectiveVars)
        ?? pickRecord(item?.effective)
        ?? pickRecord(item?.vars)
        ?? fallbackVars
      const itemArtifacts = normalizeRunArtifacts(item?.artifacts)
      out.push({
        promptId: pid,
        workflowId: itemWfId,
        workflowHash: itemWfHash,
        vars: itemVars,
        artifacts: itemArtifacts,
      })
    }
  }

  if (typeof bag.promptId === 'string' && bag.promptId.trim() !== '') {
    const pid = bag.promptId.trim()
    if (!seen.has(pid)) {
      seen.add(pid)
      out.push({
        promptId: pid,
        workflowId: fallbackWfId,
        workflowHash: fallbackWfHash,
        vars: fallbackVars,
        artifacts: topArtifacts,
      })
    }
  }

  if (Array.isArray(bag.promptIds)) {
    for (const rawPid of bag.promptIds) {
      const pid = typeof rawPid === 'string' ? rawPid.trim() : ''
      if (!pid || seen.has(pid)) continue
      seen.add(pid)
      out.push({
        promptId: pid,
        workflowId: fallbackWfId,
        workflowHash: fallbackWfHash,
        vars: fallbackVars,
        artifacts: [],
      })
    }
  }

  return out
}

export function artifactsEqual(a: readonly RunArtifact[] | null | undefined, b: readonly RunArtifact[]): boolean {
  const left = a ?? []
  if (left.length !== b.length) return false
  for (let i = 0; i < left.length; i += 1) {
    const la = left[i]!
    const lb = b[i]!
    if (la.path !== lb.path || la.bytes !== lb.bytes || la.width !== lb.width || la.height !== lb.height) {
      return false
    }
  }
  return true
}

export function errorEqual(
  a: { code?: string; message?: string; kind?: string } | null | undefined,
  b: { code?: string; message?: string; kind?: string } | null | undefined,
): boolean {
  if (!a && !b) return true
  if (!a || !b) return false
  return a.code === b.code && a.message === b.message && a.kind === b.kind
}

export function setBounded<K, V>(map: Map<K, V>, key: K, value: V, maxSize: number): void {
  if (map.has(key)) map.delete(key)
  map.set(key, value)
  while (map.size > maxSize) {
    const oldest = map.keys().next().value as K | undefined
    if (oldest === undefined) break
    map.delete(oldest)
  }
}
