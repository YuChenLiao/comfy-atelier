import type { RunArtifact, RunStatusDto, ToolResultPart } from '@atelier/shared'

export interface BatchSlot {
  index: number
  ok: boolean
  promptId?: string
  workflowId?: string
  vars: Record<string, unknown>
  error?: string
  notes?: string[]
  initialArtifacts?: RunArtifact[]
}

export interface BatchMatrixSpec {
  rowKey: string
  colKey: string
  rowValues: string[]
  colValues: string[]
  gridIndexAt: (r: number, c: number) => number
}

export interface ParsedBatchResult {
  callId: string
  totalExpected: number
  submitted: number
  failed: number
  aborted: boolean
  slots: BatchSlot[]
  consumedPromptIds: string[]
  matrix: BatchMatrixSpec | null
  gridKeys: string[]
}

export interface BatchDiffChip {
  key: string
  label: string
  value: string
  fullValue: string
}

export interface BatchVarDiffResult {
  sharedVars: Record<string, unknown>
  uniformWorkflowId: string | null
  diffChipsByIndex: Map<number, BatchDiffChip[]>
}

export interface BatchArtifactTarget {
  promptId: string
  artifact: RunArtifact
  run: RunStatusDto
  slotIndex: number
}

export interface BatchLightboxItem {
  promptId: string
  artifact: RunArtifact
  fallbackRun: RunStatusDto
}

const VIDEO_EXT_RE = /\.(mp4|webm|mov|mkv)$/i
const AUDIO_EXT_RE = /\.(wav|mp3|flac|ogg|m4a)$/i

const KEY_LABELS: Record<string, string> = {
  seed: 'Seed',
  noise_seed: 'Seed',
  random_seed: 'Seed',
  cfg: 'CFG',
  steps: '步数',
  sampler_name: '采样器',
  sampler: '采样器',
  scheduler: '调度器',
  denoise: '重绘幅',
  width: '宽',
  height: '高',
  prompt: '提示词',
  positive: '提示词',
  positive_prompt: '提示词',
  negative: '负向',
  negative_prompt: '负向',
  checkpoint: '底模',
  ckpt_name: '底模',
  workflow: '工作流',
}

const PRIORITY_KEYS = [
  'workflow',
  'seed',
  'noise_seed',
  'random_seed',
  'cfg',
  'steps',
  'sampler_name',
  'sampler',
  'scheduler',
  'denoise',
]

function isPlainObject(v: unknown): v is Record<string, unknown> {
  return v !== null && typeof v === 'object' && !Array.isArray(v)
}

export function inferMediaKind(artifact: RunArtifact): 'image' | 'video' | 'audio' {
  if (artifact.kind === 'video' || artifact.kind === 'audio' || artifact.kind === 'image') {
    return artifact.kind
  }
  if (VIDEO_EXT_RE.test(artifact.path)) return 'video'
  if (AUDIO_EXT_RE.test(artifact.path)) return 'audio'
  return 'image'
}

export function formatAxisValue(val: unknown): string {
  if (val === null || val === undefined) return '—'
  if (typeof val === 'string') return val.trim() || '""'
  if (typeof val === 'number' || typeof val === 'boolean') return String(val)
  try {
    return JSON.stringify(val)
  } catch {
    return String(val)
  }
}

function truncateText(text: string, maxLen = 28): string {
  if (text.length <= maxLen) return text
  return `${text.slice(0, maxLen - 1)}…`
}

function stableStringify(val: unknown): string {
  if (val === undefined) return '__undefined__'
  if (val === null || typeof val !== 'object') return JSON.stringify(val)
  if (Array.isArray(val)) return `[${val.map(stableStringify).join(',')}]`
  const entries = Object.entries(val as Record<string, unknown>).sort(([a], [b]) => a.localeCompare(b))
  return `{${entries.map(([k, v]) => `${JSON.stringify(k)}:${stableStringify(v)}`).join(',')}}`
}

export function expandBatchGrid(
  grid: Record<string, unknown>,
  limit = 20,
): Array<Record<string, unknown>> | null {
  const keys = Object.keys(grid)
  if (keys.length === 0) return null
  let combos: Array<Record<string, unknown>> = [{}]
  for (const key of keys) {
    const values = grid[key]
    if (!Array.isArray(values) || values.length === 0) return null
    const next: Array<Record<string, unknown>> = []
    for (const combo of combos) {
      for (const value of values) {
        next.push({ ...combo, [key]: value })
        if (next.length > limit) return null
      }
    }
    combos = next
  }
  return combos
}

function normalizeArtifactsList(raw: unknown): RunArtifact[] {
  if (!Array.isArray(raw)) return []
  const out: RunArtifact[] = []
  for (const item of raw) {
    if (typeof item === 'string' && item.trim()) {
      out.push({ path: item.trim() })
    } else if (isPlainObject(item) && typeof item.path === 'string' && item.path.trim()) {
      out.push({
        path: item.path.trim(),
        ...(typeof item.bytes === 'number' ? { bytes: item.bytes } : {}),
        ...(typeof item.width === 'number' ? { width: item.width } : {}),
        ...(typeof item.height === 'number' ? { height: item.height } : {}),
        ...(item.kind === 'image' || item.kind === 'video' || item.kind === 'audio' ? { kind: item.kind } : {}),
      })
    }
  }
  return out
}

function reconstructIntendedVars(
  index: number,
  sharedVars: Record<string, unknown>,
  runsArg: unknown[] | null,
  expandedGrid: Array<Record<string, unknown>> | null,
): Record<string, unknown> {
  if (runsArg && index >= 0 && index < runsArg.length) {
    const item = runsArg[index]
    const itemVars = isPlainObject(item) && isPlainObject(item.vars) ? item.vars : {}
    return { ...sharedVars, ...itemVars }
  }
  if (expandedGrid && index >= 0 && index < expandedGrid.length) {
    return { ...sharedVars, ...expandedGrid[index]! }
  }
  return { ...sharedVars }
}

function reconstructIntendedWorkflowId(
  index: number,
  toolCallArgs: Record<string, unknown> | undefined,
  runsArg: unknown[] | null,
): string | undefined {
  if (runsArg && index >= 0 && index < runsArg.length) {
    const item = runsArg[index]
    if (isPlainObject(item) && isPlainObject(item.workflow) && typeof item.workflow.id === 'string' && item.workflow.id.trim()) {
      return item.workflow.id.trim()
    }
  }
  if (toolCallArgs && isPlainObject(toolCallArgs.workflow) && typeof toolCallArgs.workflow.id === 'string' && toolCallArgs.workflow.id.trim()) {
    return toolCallArgs.workflow.id.trim()
  }
  return undefined
}

export function parseBatchToolResult(
  part: ToolResultPart,
  toolCallArgs?: Record<string, unknown>,
): ParsedBatchResult | null {
  const resultObj = isPlainObject(part.result) ? part.result : null
  const rawResults = resultObj && Array.isArray(resultObj.results) ? resultObj.results : null
  const partPromptIds = Array.isArray(part.promptIds)
    ? part.promptIds.filter((x): x is string => typeof x === 'string' && x.trim() !== '')
    : []

  const isBatchTool = part.name === 'comfyui_run_batch'
  if (isBatchTool) {
    if ((!rawResults || rawResults.length < 2) && partPromptIds.length < 2) return null
  } else if (partPromptIds.length < 2) {
    return null
  }

  const sharedVars = toolCallArgs && isPlainObject(toolCallArgs.vars) ? toolCallArgs.vars : {}
  const runsArg = toolCallArgs && Array.isArray(toolCallArgs.runs) && toolCallArgs.runs.length > 0
    ? toolCallArgs.runs
    : null
  const gridArg = !runsArg && toolCallArgs && isPlainObject(toolCallArgs.grid) ? toolCallArgs.grid : null
  const expandedGrid = gridArg ? expandBatchGrid(gridArg, 20) : null
  const gridKeys = gridArg ? Object.keys(gridArg) : []
  const aborted = Boolean(resultObj?.aborted)

  const slots: BatchSlot[] = []
  const seenPromptIds = new Set<string>()

  if (rawResults && rawResults.length > 0) {
    for (let pos = 0; pos < rawResults.length; pos += 1) {
      const item = rawResults[pos]
      if (!isPlainObject(item)) continue
      const index = typeof item.index === 'number' && Number.isInteger(item.index) && item.index >= 0
        ? item.index
        : pos
      const ok = item.ok === true
      const promptId = typeof item.promptId === 'string' && item.promptId.trim() ? item.promptId.trim() : undefined
      if (promptId) seenPromptIds.add(promptId)

      const rawVars = isPlainObject(item.effectiveVars)
        ? item.effectiveVars
        : isPlainObject(item.effective)
          ? item.effective
          : isPlainObject(item.vars)
            ? item.vars
            : reconstructIntendedVars(index, sharedVars, runsArg, expandedGrid)

      const workflowId = typeof item.workflowId === 'string' && item.workflowId.trim()
        ? item.workflowId.trim()
        : reconstructIntendedWorkflowId(index, toolCallArgs, runsArg)

      const initialArtifacts = normalizeArtifactsList(item.artifacts)
      const notes = Array.isArray(item.notes)
        ? item.notes.filter((n): n is string => typeof n === 'string' && n.trim() !== '')
        : undefined
      const error = typeof item.error === 'string' && item.error.trim()
        ? item.error.trim()
        : !ok
          ? '任务提交失败'
          : undefined

      slots.push({
        index,
        ok,
        ...(promptId ? { promptId } : {}),
        ...(workflowId ? { workflowId } : {}),
        vars: rawVars,
        ...(error ? { error } : {}),
        ...(notes && notes.length > 0 ? { notes } : {}),
        ...(initialArtifacts.length > 0 ? { initialArtifacts } : {}),
      })
    }
    slots.sort((a, b) => a.index - b.index)
  }

  // Reconcile part.promptIds (only bind 1:1 to a failed slot when unambiguous; otherwise append)
  const unmatchedPids = partPromptIds.filter(pid => !seenPromptIds.has(pid))
  const failedWithoutPid = slots.filter(s => !s.ok && !s.promptId)
  if (unmatchedPids.length === 1 && failedWithoutPid.length === 1) {
    const pid = unmatchedPids[0]!
    seenPromptIds.add(pid)
    failedWithoutPid[0]!.promptId = pid
  } else {
    for (const pid of unmatchedPids) {
      seenPromptIds.add(pid)
      const nextIndex = slots.length > 0 ? Math.max(...slots.map(s => s.index)) + 1 : 0
      const wfId = reconstructIntendedWorkflowId(nextIndex, toolCallArgs, runsArg)
      slots.push({
        index: nextIndex,
        ok: true,
        promptId: pid,
        ...(wfId ? { workflowId: wfId } : {}),
        vars: reconstructIntendedVars(nextIndex, sharedVars, runsArg, expandedGrid),
      })
    }
  }

  if (slots.length < 2) return null

  const consumedPromptIds = [...seenPromptIds]
  const totalExpected = runsArg
    ? runsArg.length
    : expandedGrid
      ? expandedGrid.length
      : slots.length
  const submitted = typeof resultObj?.submitted === 'number'
    ? resultObj.submitted
    : slots.filter(s => s.ok).length
  const failed = typeof resultObj?.failed === 'number'
    ? resultObj.failed
    : slots.filter(s => !s.ok).length

  // Strict 2D X/Y matrix detection
  let matrix: BatchMatrixSpec | null = null
  if (!runsArg && !aborted && gridArg && gridKeys.length === 2) {
    const [rowKey, colKey] = gridKeys as [string, string]
    const rawRowVals = gridArg[rowKey]
    const rawColVals = gridArg[colKey]
    if (
      Array.isArray(rawRowVals)
      && Array.isArray(rawColVals)
      && rawRowVals.length >= 2
      && rawColVals.length >= 2
      && rawRowVals.length * rawColVals.length === slots.length
      && slots.every((s, idx) => s.index === idx)
    ) {
      const cols = rawColVals.length
      matrix = {
        rowKey,
        colKey,
        rowValues: rawRowVals.map(formatAxisValue),
        colValues: rawColVals.map(formatAxisValue),
        gridIndexAt: (r: number, c: number) => r * cols + c,
      }
    }
  }

  return {
    callId: part.callId,
    totalExpected,
    submitted,
    failed,
    aborted,
    slots,
    consumedPromptIds,
    matrix,
    gridKeys,
  }
}

export function computeBatchVarDiffs(
  slots: readonly BatchSlot[],
  statusByPromptId: ReadonlyMap<string, RunStatusDto>,
  priorityKeys: readonly string[] = [],
): BatchVarDiffResult {
  const effectiveByIndex = new Map<number, Record<string, unknown>>()
  const workflowByIndex = new Map<number, string>()
  const allKeys = new Set<string>()

  for (const slot of slots) {
    const live = slot.promptId ? statusByPromptId.get(slot.promptId) : undefined
    const vars = live?.vars && Object.keys(live.vars).length > 0 ? live.vars : slot.vars
    effectiveByIndex.set(slot.index, vars)
    for (const k of Object.keys(vars)) allKeys.add(k)
    const wf = live?.workflowId || slot.workflowId || ''
    if (wf) workflowByIndex.set(slot.index, wf)
  }

  const uniqueWorkflows = new Set([...workflowByIndex.values()].filter(Boolean))
  const uniformWorkflowId = uniqueWorkflows.size === 1 ? [...uniqueWorkflows][0]! : null
  const workflowVaries = uniqueWorkflows.size > 1

  const sharedVars: Record<string, unknown> = {}
  const varyingKeys: string[] = []

  const succeededCount = slots.filter(s => s.ok).length
  const ignoreMissingOnFailed = succeededCount >= 2

  for (const key of allKeys) {
    const serialized = new Set<string>()
    let sampleVal: unknown
    for (const slot of slots) {
      const vars = effectiveByIndex.get(slot.index) ?? {}
      const val = vars[key]
      if (val === undefined && !slot.ok && ignoreMissingOnFailed) continue
      serialized.add(stableStringify(val))
      if (val !== undefined) sampleVal = val
    }
    if (serialized.size <= 1) {
      if (sampleVal !== undefined) sharedVars[key] = sampleVal
    } else {
      varyingKeys.push(key)
    }
  }

  const orderedPriority = [...priorityKeys, ...PRIORITY_KEYS]
  varyingKeys.sort((a, b) => {
    const ia = orderedPriority.indexOf(a)
    const ib = orderedPriority.indexOf(b)
    if (ia !== -1 && ib !== -1) return ia - ib
    if (ia !== -1) return -1
    if (ib !== -1) return 1
    return a.localeCompare(b)
  })

  const diffChipsByIndex = new Map<number, BatchDiffChip[]>()
  for (const slot of slots) {
    const chips: BatchDiffChip[] = []
    if (workflowVaries) {
      const wf = workflowByIndex.get(slot.index)
      if (wf) {
        chips.push({ key: 'workflow', label: '工作流', value: truncateText(wf, 24), fullValue: wf })
      }
    }
    const vars = effectiveByIndex.get(slot.index) ?? {}
    for (const key of varyingKeys) {
      const val = vars[key]
      if (val === undefined) continue
      const fullValue = formatAxisValue(val)
      chips.push({
        key,
        label: KEY_LABELS[key] ?? key,
        value: truncateText(fullValue, 28),
        fullValue,
      })
    }
    diffChipsByIndex.set(slot.index, chips)
  }

  return { sharedVars, uniformWorkflowId, diffChipsByIndex }
}

export interface BatchAggregateStats {
  done: number
  active: number
  failed: number
  total: number
  avgPct: number
}

export function computeBatchStats(
  slots: readonly BatchSlot[],
  statusByPromptId: ReadonlyMap<string, RunStatusDto>,
): BatchAggregateStats {
  let done = 0
  let active = 0
  let failed = 0
  let pctSum = 0
  for (const slot of slots) {
    if (!slot.ok && !slot.promptId) {
      failed += 1
      continue
    }
    const st = slot.promptId ? statusByPromptId.get(slot.promptId) : undefined
    const state = st?.state ?? 'queued'
    if (state === 'done') {
      done += 1
      pctSum += 100
    } else if (state === 'queued' || state === 'running') {
      active += 1
      if (st?.progress && st.progress.max > 0) {
        pctSum += Math.min(99, Math.round((st.progress.value / st.progress.max) * 100))
      }
    } else {
      failed += 1
    }
  }
  const total = Math.max(1, slots.length)
  return { done, active, failed, total: slots.length, avgPct: Math.round(pctSum / total) }
}
