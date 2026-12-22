import type { BackgroundJobDto } from './jobs.js'
import type { InteractionOutcome, PendingInteractionDto } from './interactions.js'
import type { MemoryProposalDto } from './memory.js'
import type { MessageDto } from './messages.js'
import type { ActiveTurnInfo, AssetItemDto, GenerationRunDto, RunProgress, RunStatusDto } from './models.js'
import type { PipelineRunDto } from './pipelines.js'

export type AtelierSseEvent =
  | { type: 'connected'; conversationId: string; activeTurn?: ActiveTurnInfo | null; pendingInteraction?: PendingInteractionDto | null }
  | {
    type: 'turn_start'
    conversationId: string
    turnId?: string
    source?: 'user' | 'reactive' | 'pipeline'
    userMessage?: MessageDto | null
    assistantMessageId: string
  }
  | { type: 'reasoning_delta'; turnId?: string; messageId: string; delta: string }
  | { type: 'text_delta'; turnId?: string; messageId: string; delta: string }
  | { type: 'tool_call_start'; turnId?: string; messageId: string; callId: string; name: string; args: Record<string, unknown> }
  | { type: 'tool_progress'; turnId?: string; messageId: string; callId: string; name: string; progress: RunProgress }
  | { type: 'tool_call_end'; turnId?: string; messageId: string; callId: string; name: string; result: unknown; isError: boolean; promptIds?: string[] }
  | { type: 'run_registered'; turnId?: string; run: GenerationRunDto }
  | { type: 'run_updated'; conversationId: string; run: RunStatusDto; previewDropped?: boolean }
  | { type: 'asset_created'; conversationId: string | null; asset: AssetItemDto }
  | { type: 'pipeline_updated'; conversationId: string; pipeline: PipelineRunDto }
  | { type: 'memory_proposal_updated'; conversationId: string; proposal: MemoryProposalDto }
  | { type: 'job_updated'; job: BackgroundJobDto }
  | { type: 'followup_queued'; conversationId: string; pendingCount: number }
  | { type: 'interaction_required'; conversationId: string; turnId?: string; interaction: PendingInteractionDto }
  | { type: 'interaction_resolved'; conversationId: string; turnId?: string; interactionId: string; outcome: InteractionOutcome }
  | { type: 'message_committed'; turnId?: string; message: MessageDto }
  | { type: 'conversation_updated'; conversationId: string; title?: string }
  | { type: 'turn_error'; turnId?: string; message: string; code?: string }
  | { type: 'turn_end'; conversationId: string; turnId?: string; aborted?: boolean }
