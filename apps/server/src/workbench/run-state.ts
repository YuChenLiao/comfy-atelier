import type { RunState } from '@atelier/shared'

export const TERMINAL_RUN_STATES = new Set<RunState>(['done', 'failed', 'cancelled'])

export function canApplyRunState(current: RunState, next: RunState): boolean {
  if (current === next) return true
  if (current === 'done' || current === 'failed') return false
  if (current === 'cancelled') return next === 'done'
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
