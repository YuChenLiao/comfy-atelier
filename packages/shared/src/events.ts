import type { MessageDto } from './messages.js'
import type { GenerationRunDto, RunProgress } from './models.js'

export type AtelierSseEvent =
  | { type: 'turn_start'; conversationId: string; userMessage: MessageDto; assistantMessageId: string }
  | { type: 'reasoning_delta'; messageId: string; delta: string }
  | { type: 'text_delta'; messageId: string; delta: string }
  | { type: 'tool_call_start'; messageId: string; callId: string; name: string; args: Record<string, unknown> }
  | { type: 'tool_progress'; messageId: string; callId: string; name: string; progress: RunProgress }
  | { type: 'tool_call_end'; messageId: string; callId: string; name: string; result: unknown; isError: boolean; promptIds?: string[] }
  | { type: 'run_registered'; run: GenerationRunDto }
  | { type: 'message_committed'; message: MessageDto }
  | { type: 'conversation_updated'; conversationId: string; title?: string }
  | { type: 'turn_error'; message: string; code?: string }
  | { type: 'turn_end'; conversationId: string; aborted?: boolean }
