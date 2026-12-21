import type { ReactNode } from 'react'
import type { GenerationRunDto, MessageDto, RunArtifact, RunStatusDto } from '@atelier/shared'
import { BatchGridCard, GenerationRunCard, parseBatchToolResult } from '../runs/index.js'
import type { BatchAddToChatOutcome, BatchLightboxItem } from '../runs/index.js'
import { CritiqueResultCard, parseCritiqueToolResult } from './CritiqueResultCard.js'
import { parseRagToolResult, RagCitationsDrawer } from './RagCitationsDrawer.js'

interface ToolMessageBlockProps {
  message: MessageDto
  toolCallQueryById: ReadonlyMap<string, string>
  toolCallArgsById: ReadonlyMap<string, Record<string, unknown>>
  runsByPromptId: ReadonlyMap<string, GenerationRunDto>
  liveStatusByPromptId?: ReadonlyMap<string, RunStatusDto>
  sseConnected?: boolean
  disabled?: boolean
  onOpenLightbox: (artifact: RunArtifact, run: RunStatusDto) => void
  onOpenBatchLightbox?: (items: BatchLightboxItem[], initialIndex: number) => void
  onRerun: (artifact: RunArtifact, promptId: string) => void
  onStarToggle: (promptId: string, starred: boolean) => void | Promise<void>
  onAddRunArtifactToChat?: (promptId: string, artifact: RunArtifact) => void
  onAddBatchToChat?: (items: Array<{ promptId: string; artifact: RunArtifact }>) => Promise<BatchAddToChatOutcome>
  onUseWorkflow?: (workflowId: string) => void
  onOpenAssetById?: (assetId: string) => void
  onOpenMaterialByRef?: (ref: string, kind: 'entry' | 'collection') => void
}

export function ToolMessageBlock({
  message,
  toolCallQueryById,
  toolCallArgsById,
  runsByPromptId,
  liveStatusByPromptId,
  sseConnected,
  disabled,
  onOpenLightbox,
  onOpenBatchLightbox,
  onRerun,
  onStarToggle,
  onAddRunArtifactToChat,
  onAddBatchToChat,
  onUseWorkflow,
  onOpenAssetById,
  onOpenMaterialByRef,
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

    const parsedBatch = parseBatchToolResult(part, toolCallArgsById.get(part.callId))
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
