import type { ReactNode } from 'react'
import { Compass, Sparkles } from 'lucide-react'
import type {
  AdvancePipelineInput,
  ApproveMemoryProposalInput,
  GenerationRunDto,
  MemoryProposalDto,
  MessageDto,
  PipelineRunDto,
  RunArtifact,
  RunStatusDto,
  WorkflowListItemDto,
} from '@atelier/shared'
import { MemoryProposalCard, parseMemoryProposalToolResult } from '../memory/index.js'
import { parsePipelineToolResult, PipelineCard } from '../pipelines/index.js'
import { BatchGridCard, GenerationRunCard } from '../runs/index.js'
import type { BatchAddToChatOutcome, BatchLightboxItem, DirectRunDraft, ParsedBatchResult } from '../runs/index.js'
import { CritiqueResultCard, parseCritiqueToolResult } from './CritiqueResultCard.js'
import { parseRagToolResult, RagCitationsDrawer } from './RagCitationsDrawer.js'

interface ToolMessageBlockProps {
  message: MessageDto
  toolCallQueryById: ReadonlyMap<string, string>
  parsedBatchByCallId: ReadonlyMap<string, ParsedBatchResult>
  runsByPromptId: ReadonlyMap<string, GenerationRunDto>
  liveStatusByPromptId?: ReadonlyMap<string, RunStatusDto>
  sseConnected?: boolean
  disabled?: boolean
  onOpenLightbox: (artifact: RunArtifact, run: RunStatusDto) => void
  onOpenBatchLightbox?: (items: BatchLightboxItem[], initialIndex: number) => void
  onRerun: (artifact: RunArtifact, promptId: string) => void
  onDirectRun?: (draft: DirectRunDraft) => void
  onStarToggle: (promptId: string, starred: boolean) => Promise<boolean> | boolean | void
  onAddRunArtifactToChat?: (promptId: string, artifact: RunArtifact) => void
  onAddBatchToChat?: (items: Array<{ promptId: string; artifact: RunArtifact }>) => Promise<BatchAddToChatOutcome>
  onUseWorkflow?: (workflowId: string) => void
  onOpenAssetById?: (assetId: string) => void
  onOpenMaterialByRef?: (ref: string, kind: 'entry' | 'collection') => void
  onStartConversationWithMode?: (modeId: string) => void
  pipelinesById?: ReadonlyMap<string, PipelineRunDto>
  workflows?: readonly WorkflowListItemDto[]
  onAdvancePipeline?: (pipelineId: string, input: AdvancePipelineInput) => Promise<void>
  onCancelPipeline?: (pipelineId: string) => Promise<void>
  memoryProposalsById?: ReadonlyMap<string, MemoryProposalDto>
  onApproveMemoryProposal?: (proposalId: string, input: ApproveMemoryProposalInput) => Promise<void>
  onRejectMemoryProposal?: (proposalId: string) => Promise<void>
}

export function ToolMessageBlock({
  message,
  toolCallQueryById,
  parsedBatchByCallId,
  runsByPromptId,
  liveStatusByPromptId,
  sseConnected,
  disabled,
  onOpenLightbox,
  onOpenBatchLightbox,
  onRerun,
  onDirectRun,
  onStarToggle,
  onAddRunArtifactToChat,
  onAddBatchToChat,
  onUseWorkflow,
  onOpenAssetById,
  onOpenMaterialByRef,
  onStartConversationWithMode,
  pipelinesById,
  workflows,
  onAdvancePipeline,
  onCancelPipeline,
  memoryProposalsById,
  onApproveMemoryProposal,
  onRejectMemoryProposal,
}: ToolMessageBlockProps) {
  const blocks: ReactNode[] = []

  for (const part of message.parts) {
    if (part.type !== 'tool_result') continue

    const parsedRag = parseRagToolResult(part)
    if (parsedRag) {
      blocks.push(
        <RagCitationsDrawer
          key={`rag-${part.callId}`}
          citation={parsedRag}
          query={toolCallQueryById.get(parsedRag.callId)}
          onUseWorkflow={onUseWorkflow}
          onOpenAssetById={onOpenAssetById}
          onOpenMaterialByRef={onOpenMaterialByRef}
        />,
      )
    }

    const parsedCritique = parseCritiqueToolResult(part)
    if (parsedCritique) {
      blocks.push(<CritiqueResultCard key={`critique-${part.callId}`} critique={parsedCritique} />)
    }

    if (
      part.name === 'atelier_save_creative_mode'
      && !part.isError
      && part.result
      && typeof part.result === 'object'
    ) {
      const rec = part.result as { ok?: boolean; mode?: { id?: string; name?: string; description?: string }; replaced?: boolean }
      if (rec.ok && rec.mode?.id) {
        const savedModeId = rec.mode.id
        const savedModeName = rec.mode.name || savedModeId
        blocks.push(
          <div
            key={`saved-mode-${part.callId}`}
            className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-[var(--at-accent-border)] bg-[var(--at-accent-soft)]/50 px-3 py-2 text-xs"
          >
            <div className="flex min-w-0 items-center gap-2">
              <Compass className="h-4 w-4 shrink-0 text-[var(--at-accent)]" />
              <div className="min-w-0">
                <div className="font-medium text-[var(--at-ink)]">
                  {rec.replaced ? '已更新创作模式：' : '已保存创作模式：'}{savedModeName}
                </div>
                <div className="truncate font-mono text-[10px] text-[var(--at-ink-muted)]">{savedModeId}</div>
              </div>
            </div>
            {onStartConversationWithMode && (
              <button
                type="button"
                onClick={() => onStartConversationWithMode(savedModeId)}
                className="inline-flex shrink-0 items-center gap-1 rounded-lg bg-[var(--at-accent)] px-2.5 py-1 text-[11px] font-medium text-[var(--at-accent-fg)] hover:bg-[var(--at-accent-hover)]"
              >
                <Sparkles className="h-3 w-3" />
                用此模式新建对话
              </button>
            )}
          </div>,
        )
      }
    }

    const parsedProposal = parseMemoryProposalToolResult(part)
    if (parsedProposal && onApproveMemoryProposal && onRejectMemoryProposal) {
      const hydrated = memoryProposalsById?.get(parsedProposal.proposalId)
      const liveProposal = hydrated ?? parsedProposal.snapshot
      if (liveProposal) {
        blocks.push(
          <MemoryProposalCard
            key={`memory-proposal-${part.callId}-${liveProposal.id}`}
            proposal={liveProposal}
            busy={disabled}
            isSnapshot={!hydrated}
            onApprove={onApproveMemoryProposal}
            onReject={onRejectMemoryProposal}
          />,
        )
        continue
      }
    }

    const parsedPipeline = parsePipelineToolResult(part)
    if (parsedPipeline && onAdvancePipeline && onCancelPipeline) {
      const hydrated = pipelinesById?.get(parsedPipeline.pipelineId)
      const livePipeline = hydrated ?? parsedPipeline.snapshot
      if (livePipeline) {
        blocks.push(
          <PipelineCard
            key={`pipeline-${part.callId}-${livePipeline.id}`}
            pipeline={livePipeline}
            workflows={workflows ?? []}
            runsByPromptId={runsByPromptId}
            liveStatusByPromptId={liveStatusByPromptId}
            busy={disabled}
            isSnapshot={!hydrated}
            onAdvance={onAdvancePipeline}
            onCancel={onCancelPipeline}
            onOpenLightbox={onOpenLightbox}
          />,
        )
        continue
      }
    }

    const parsedBatch = parsedBatchByCallId.get(part.callId)
    if (parsedBatch) {
      blocks.push(
        <BatchGridCard
          key={`batch-${part.callId}`}
          batch={parsedBatch}
          runsByPromptId={runsByPromptId}
          liveStatusByPromptId={liveStatusByPromptId}
          sseConnected={sseConnected}
          disabled={disabled}
          onOpenLightbox={onOpenLightbox}
          onOpenBatchLightbox={onOpenBatchLightbox}
          onRerun={onRerun}
          onStarToggle={onStarToggle}
          onAddSingleToChat={onAddRunArtifactToChat}
          onAddBatchToChat={onAddBatchToChat}
        />,
      )
      continue
    }

    if (part.promptIds && part.promptIds.length > 0) {
      for (const pid of part.promptIds) {
        blocks.push(
          <GenerationRunCard
            key={`run-${part.callId}-${pid}`}
            promptId={pid}
            initialRun={runsByPromptId.get(pid)}
            liveStatus={liveStatusByPromptId?.get(pid)}
            sseConnected={sseConnected}
            disabled={disabled}
            onOpenLightbox={onOpenLightbox}
            onRerun={onRerun}
            onDirectRun={onDirectRun}
            onStarToggle={onStarToggle}
            onAddToChat={onAddRunArtifactToChat}
          />,
        )
      }
    }
  }

  if (blocks.length === 0) return null
  return <div className="pl-10">{blocks}</div>
}
