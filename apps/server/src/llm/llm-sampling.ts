import type {
  LlmProviderId,
  LlmSamplingParams,
  LlmSamplingPreset,
  LlmSamplingStage,
  LlmThinkingLevel,
  MessageDto,
} from '@atelier/shared'
import { isDeepSeekExplicitThinkingEnabled } from './llm-thinking.js'

export type SamplingTurnKind = 'user' | 'reactive' | 'refine'

const REASONING_ONLY_OPENAI_RE =
  /(?:^|[/:-])(o1|o3|o4)(?:$|[-/.:])|deepseek-reasoner|(?:^|[-/])r1(?:$|[-/.:])/i

const SUMMARIZE_TOOLS = new Set<string>([
  'comfyui_run',
  'comfyui_run_batch',
  'comfyui_rerun',
  'atelier_critique_image',
  'atelier_start_pipeline',
  'atelier_propose_memory_update',
])

const PROMPT_CRAFT_TOOLS = new Set<string>([
  'comfyui_workflow',
  'atelier_inspect_material',
  'atelier_knowledge_search',
  'atelier_read_skill',
])

export function isReasoningOnlySamplingModel(provider: LlmProviderId, model: string): boolean {
  if (provider === 'gemini') return false
  return REASONING_ONLY_OPENAI_RE.test(model.trim())
}

export function classifySamplingStage(opts: {
  turnKind: SamplingTurnKind
  step: number
  history: readonly MessageDto[]
}): LlmSamplingStage {
  const last = opts.history[opts.history.length - 1]

  if (opts.turnKind === 'reactive') {
    if (last?.role === 'tool') {
      const results = last.parts.filter(p => p.type === 'tool_result')
      if (results.some(r => r.isError || r.name === 'atelier_critique_image')) {
        return 'orchestrate'
      }
    } else if (last?.role === 'user') {
      const hasFailNotice = last.parts.some(
        p => p.type === 'notice' && /失败|异常|error|failed/i.test(p.text),
      )
      if (hasFailNotice) return 'orchestrate'
    }
    return 'reactive'
  }

  if (opts.turnKind === 'refine') {
    if (last?.role === 'tool') {
      const results = last.parts.filter(p => p.type === 'tool_result')
      const hasRun = results.some(r => !r.isError && (r.name === 'comfyui_run' || r.name === 'comfyui_rerun'))
      if (hasRun && !results.some(r => r.isError)) return 'summarize'
    }
    return 'refine'
  }

  // User turn
  if (last?.role === 'tool') {
    const results = last.parts.filter(p => p.type === 'tool_result')
    if (results.some(r => r.isError)) return 'orchestrate'
    if (results.some(r => SUMMARIZE_TOOLS.has(r.name))) return 'summarize'
    if (results.some(r => PROMPT_CRAFT_TOOLS.has(r.name))) return 'prompt_craft'
    return 'orchestrate'
  }

  if (last?.role === 'user') {
    const hasPrecisionRef = last.parts.some(p => p.type === 'region_edit' || p.type === 'asset_ref')
    if (hasPrecisionRef) return 'orchestrate'
  }
  return 'prompt_craft'
}

function preciseParamsFor(provider: LlmProviderId): LlmSamplingParams {
  return provider === 'gemini'
    ? { temperature: 0.35, topP: 0.9 }
    : { temperature: 0.25, topP: 0.85 }
}

export function resolveSamplingForStep(opts: {
  preset: LlmSamplingPreset
  provider: LlmProviderId
  model: string
  turnKind: SamplingTurnKind
  step: number
  history: readonly MessageDto[]
  thinkingLevel?: LlmThinkingLevel
}): { stage: LlmSamplingStage; params?: LlmSamplingParams } {
  const stage = classifySamplingStage({
    turnKind: opts.turnKind,
    step: opts.step,
    history: opts.history,
  })

  if (
    opts.preset === 'provider_default'
    || isReasoningOnlySamplingModel(opts.provider, opts.model)
    || (opts.provider === 'deepseek' && isDeepSeekExplicitThinkingEnabled(opts.thinkingLevel))
  ) {
    return { stage }
  }
  if (opts.preset === 'precise') {
    return { stage, params: preciseParamsFor(opts.provider) }
  }
  if (opts.preset === 'balanced') {
    return { stage, params: { temperature: 0.65, topP: 0.92 } }
  }
  if (opts.preset === 'creative') {
    return { stage, params: { temperature: 0.95, topP: 0.95 } }
  }

  // 'auto' staged orchestration
  if (stage === 'orchestrate' || stage === 'refine') {
    return { stage, params: preciseParamsFor(opts.provider) }
  }
  if (stage === 'prompt_craft') {
    return { stage, params: { temperature: 0.9, topP: 0.95 } }
  }
  return { stage, params: { temperature: 0.6, topP: 0.92 } }
}
