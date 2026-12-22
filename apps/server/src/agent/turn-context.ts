import { eq } from 'drizzle-orm'
import type { ToolSpec } from 'agent-comfyui-workbench-core'
import type { AtelierSseEvent, ContextCompactionSummary, LlmProviderId, LlmThinkingLevel } from '@atelier/shared'
import type { AssetsService } from '../assets/assets.service.js'
import type { AtelierDb } from '../database/database.module.js'
import { conversations } from '../database/schema.js'
import type { ConversationModeSnapshot } from '../database/schema.js'
import type { SamplingTurnKind } from '../llm/llm-sampling.js'
import type { LlmToolDef } from '../llm/llm.types.js'
import type { MaterialsService } from '../materials/materials.service.js'
import type { MemoryService } from '../memory/memory.service.js'
import type { PipelinesService } from '../pipelines/pipelines.service.js'
import { MODE_CREATOR_ID } from '../prompts/builtin-catalog.js'
import type { PromptsService } from '../prompts/prompts.service.js'
import type { RagSearchService } from '../rag/rag-search.service.js'
import type { VlmCritiqueService } from '../vision/vlm-critique.service.js'
import type { WorkbenchService } from '../workbench/workbench.service.js'
import { buildSystemPrompt } from './agent-prompts.js'
import { createAskUserTool } from './ask-user-tool.js'
import { createAtelierNativeTools, wrapCoreMaterialTool } from './atelier-tools.js'
import type { SequencedMessage } from './context-compactor.js'
import type { InteractionGateService } from './interaction-gate.service.js'
import { createMemoryTools } from './memory-tools.js'
import { createPipelineTools } from './pipeline-tools.js'
import { createReadSkillTool, createSaveCreativeModeTool } from './skill-tools.js'
import type { SessionToolGroup } from './tool-loader.js'

export interface StepToolResolver {
  getActiveToolDefs: () => LlmToolDef[]
  resolveTool: (name: string) => ToolSpec | undefined
  allowDeliverNotice: boolean
  onStepComplete?: () => Promise<void>
  onRunRegistered?: (promptId: string) => void
}

export interface ExecuteModelLoopOpts {
  conversationId: string
  contextEpoch: number
  turnKind: SamplingTurnKind
  provider: LlmProviderId
  model: string
  thinkingLevel?: LlmThinkingLevel
  systemPrompt: string
  rawHistory: SequencedMessage[]
  compactBeforeSeq: number
  compactSummary?: ContextCompactionSummary | null
  placeholderAssistantId: string
  maxSteps: number
  toolResolver: StepToolResolver
  emit: (event: AtelierSseEvent) => void
  signal: AbortSignal
}

export interface PreparedTurnPromptContext {
  systemPrompt: string
  extraGroups: SessionToolGroup[]
  frozenModeSnapshot: ConversationModeSnapshot | null
}

export function assembleAgentTools(opts: {
  workbench: WorkbenchService
  assets?: AssetsService
  materials?: MaterialsService
  ragSearch?: RagSearchService
  vision?: VlmCritiqueService
  prompts?: PromptsService
  pipelines?: PipelinesService
  memory?: MemoryService
  activeModeSnapshot?: ConversationModeSnapshot | null
  allowMaterialize: boolean
  preferredVisionTarget?: { provider: LlmProviderId; model: string }
  interactionGate?: InteractionGateService
  askUserEmit?: (event: AtelierSseEvent) => void
}): ToolSpec[] {
  const coreTools = opts.workbench
    .getTools()
    .map(t => wrapCoreMaterialTool(t, opts.materials, opts.workbench))
  return [
    ...coreTools,
    ...createAtelierNativeTools({
      ...(opts.assets ? { assets: opts.assets } : {}),
      ...(opts.materials ? { materials: opts.materials } : {}),
      ...(opts.ragSearch ? { ragSearch: opts.ragSearch } : {}),
      ...(opts.vision ? { vision: opts.vision, preferredVisionTarget: opts.preferredVisionTarget } : {}),
      allowMaterialize: opts.allowMaterialize,
    }),
    ...(opts.interactionGate && opts.askUserEmit
      ? [createAskUserTool({ interactionGate: opts.interactionGate, emit: opts.askUserEmit })]
      : []),
    ...(opts.prompts
      ? [createReadSkillTool(opts.prompts, opts.activeModeSnapshot), createSaveCreativeModeTool(opts.prompts)]
      : []),
    ...(opts.pipelines ? createPipelineTools(opts.pipelines) : []),
    ...(opts.memory ? createMemoryTools(opts.memory) : []),
  ]
}

export async function persistConversationStatePatch(
  db: AtelierDb,
  conversationId: string,
  patch: { enabledToolGroups?: SessionToolGroup[]; compactBeforeSeq?: number; contextEpoch?: number },
): Promise<void> {
  if (!patch.enabledToolGroups && patch.compactBeforeSeq === undefined && patch.contextEpoch === undefined) return
  await db
    .update(conversations)
    .set({
      ...(patch.enabledToolGroups ? { enabledToolGroups: patch.enabledToolGroups } : {}),
      ...(patch.compactBeforeSeq !== undefined ? { compactBeforeSeq: patch.compactBeforeSeq } : {}),
      ...(patch.contextEpoch !== undefined ? { contextEpoch: patch.contextEpoch } : {}),
    })
    .where(eq(conversations.id, conversationId))
}

export async function prepareTurnPromptContext(opts: {
  prompts?: PromptsService
  pipelines?: PipelinesService
  memory?: MemoryService
  conversationId?: string
  modeId: string
  existingSnapshot: ConversationModeSnapshot | null
  freezeSnapshot: boolean
}): Promise<PreparedTurnPromptContext> {
  const extraGroups: SessionToolGroup[] = []
  if (opts.modeId === MODE_CREATOR_ID) {
    extraGroups.push('mode_creator')
  }
  if (opts.conversationId) {
    if (await opts.pipelines?.hasForConversation(opts.conversationId)) extraGroups.push('pipeline')
    if (await opts.memory?.hasForConversation(opts.conversationId)) extraGroups.push('memory')
  }

  if (!opts.prompts) {
    return {
      systemPrompt: buildSystemPrompt(),
      extraGroups,
      frozenModeSnapshot: opts.existingSnapshot,
    }
  }

  const frozenModeSnapshot = opts.existingSnapshot
    ?? (opts.freezeSnapshot ? await opts.prompts.resolveModeSnapshot(opts.modeId) : null)

  if (
    (await opts.prompts.hasOnDemandGeneralSkills())
    || (await opts.prompts.hasReadableReferencesForSession(frozenModeSnapshot))
  ) {
    extraGroups.push('skill_read')
  }

  const systemPrompt = await opts.prompts.assembleSystemPrompt({
    modeId: opts.modeId,
    modeSnapshot: frozenModeSnapshot,
  })

  return {
    systemPrompt,
    extraGroups,
    frozenModeSnapshot,
  }
}
