import { useEffect, useMemo, useRef, useState } from 'react'
import ReactMarkdown from 'react-markdown'
import { ChevronDown, ChevronRight, GitFork, Minimize2, RotateCcw, Sparkles, Wrench } from 'lucide-react'
import type {
  AdvancePipelineInput,
  ApproveMemoryProposalInput,
  AssetRefPart,
  ContextCompactionSummary,
  GenerationRunDto,
  InteractionResponsePayload,
  MaterialRefPart,
  MemoryProposalDto,
  MessageDto,
  PendingInteractionDto,
  PipelineRunDto,
  PromptSkillDto,
  RunArtifact,
  RunStatusDto,
  WorkflowListItemDto,
} from '@atelier/shared'
import { MemoryProposalCard, parseMemoryProposalToolResult } from '../memory/index.js'
import { parsePipelineToolResult, PipelineCard } from '../pipelines/index.js'
import { GenerationRunCard, parseBatchToolResult } from '../runs/index.js'
import type { BatchAddToChatOutcome, BatchLightboxItem, DirectRunDraft, ParsedBatchResult } from '../runs/index.js'
import { EmptyWelcomeView, ReasoningBlock } from './EmptyWelcomeView.js'
import { InteractionCard } from './InteractionCard.js'
import { ToolMessageBlock } from './ToolMessageBlock.js'
import { UserMessageBubble } from './UserMessageBubble.js'

function formatToolDisplayName(name: string): string {
  if (name === 'atelier_knowledge_search') return '知识库检索'
  if (name === 'atelier_critique_image') return '视觉审图'
  if (name === 'atelier_read_skill') return '读取通用技能'
  if (name === 'atelier_save_creative_mode') return '保存创作模式'
  if (name === 'atelier_start_pipeline') return '启动接力流水线'
  if (name === 'atelier_get_pipeline') return '查询流水线进度'
  if (name === 'atelier_cancel_pipeline') return '取消接力流水线'
  if (name === 'atelier_propose_memory_update') return '提交记忆沉淀提案'
  if (name === 'atelier_ask_user') return '等待你的选择'
  return name
}

interface ChatTimelineProps {
  messages: MessageDto[]
  runsByPromptId: Map<string, GenerationRunDto>
  liveStatusByPromptId?: Map<string, RunStatusDto>
  sseConnected?: boolean
  streamingText: string
  streamingReasoning: string
  activeToolCalls: Array<{ callId: string; name: string; progress?: { value: number; max: number } }>
  pendingInteraction?: PendingInteractionDto | null
  onRespondInteraction?: (interactionId: string, payload: InteractionResponsePayload, conversationId?: string) => Promise<boolean>
  isStreaming: boolean
  disabled?: boolean
  onOpenLightbox: (artifact: RunArtifact, run: RunStatusDto) => void
  onOpenBatchLightbox?: (items: BatchLightboxItem[], initialIndex: number) => void
  onOpenAssetRef?: (refPart: AssetRefPart) => void
  onOpenAssetById?: (assetId: string) => void
  onOpenMaterialRef?: (refPart: MaterialRefPart) => void
  onOpenMaterialByRef?: (ref: string, kind: 'entry' | 'collection') => void
  onUseWorkflow?: (workflowId: string) => void
  onAddRunArtifactToChat?: (promptId: string, artifact: RunArtifact) => void
  onAddBatchToChat?: (items: Array<{ promptId: string; artifact: RunArtifact }>) => Promise<BatchAddToChatOutcome>
  onRerun: (artifact: RunArtifact, promptId: string) => void
  onDirectRun?: (draft: DirectRunDraft) => void
  onStarToggle: (promptId: string, starred: boolean) => Promise<boolean> | boolean | void
  onSuggestionClick: (text: string) => void
  currentModeId?: string
  showModePicker?: boolean
  selectableModes?: PromptSkillDto[]
  defaultModeId?: string
  onSelectMode?: (modeId: string) => void
  onManageModes?: () => void
  onStartConversationWithMode?: (modeId: string) => void
  compactSummary?: ContextCompactionSummary | null
  onEditResend?: (messageId: string, editedText: string) => void
  onRegenerate?: (messageId?: string) => void
  onFork?: (upToMessageId: string) => void
  pipelineCtx?: {
    pipelines: PipelineRunDto[]
    workflows: WorkflowListItemDto[]
    onAdvance: (pipelineId: string, input: AdvancePipelineInput) => Promise<void>
    onCancel: (pipelineId: string) => Promise<void>
  }
  memoryCtx?: {
    proposals: MemoryProposalDto[]
    onApprove: (proposalId: string, input: ApproveMemoryProposalInput) => Promise<void>
    onReject: (proposalId: string) => Promise<void>
  }
}

export function ChatTimeline({
  messages,
  runsByPromptId,
  liveStatusByPromptId,
  sseConnected,
  streamingText,
  streamingReasoning,
  activeToolCalls,
  pendingInteraction,
  onRespondInteraction,
  isStreaming,
  disabled,
  onOpenLightbox,
  onOpenBatchLightbox,
  onOpenAssetRef,
  onOpenAssetById,
  onOpenMaterialRef,
  onOpenMaterialByRef,
  onUseWorkflow,
  onAddRunArtifactToChat,
  onAddBatchToChat,
  onRerun,
  onDirectRun,
  onStarToggle,
  onSuggestionClick,
  currentModeId,
  showModePicker,
  selectableModes,
  defaultModeId,
  onSelectMode,
  onManageModes,
  onStartConversationWithMode,
  compactSummary,
  onEditResend,
  onRegenerate,
  onFork,
  pipelineCtx,
  memoryCtx,
}: ChatTimelineProps) {
  const bottomRef = useRef<HTMLDivElement>(null)
  const [summaryOpen, setSummaryOpen] = useState(false)

  useEffect(() => {
    setSummaryOpen(false)
  }, [compactSummary?.upToSeq, compactSummary?.createdAt])

  useEffect(() => {
    bottomRef.current?.scrollIntoView({ behavior: 'smooth' })
  }, [messages.length, runsByPromptId.size, streamingText, streamingReasoning, activeToolCalls.length, pendingInteraction?.id])

  const {
    renderedPromptIds,
    renderedPipelineIds,
    renderedProposalIds,
    toolCallQueryById,
    parsedBatchByCallId,
  } = useMemo(() => {
    const rendered = new Set<string>()
    const renderedPipes = new Set<string>()
    const renderedProps = new Set<string>()
    const queries = new Map<string, string>()
    const argsById = new Map<string, Record<string, unknown>>()
    const batches = new Map<string, ParsedBatchResult>()

    for (const msg of messages) {
      if (msg.role === 'assistant') {
        for (const part of msg.parts) {
          if (part.type !== 'tool_call') continue
          argsById.set(part.callId, part.args)
          if (part.name === 'atelier_knowledge_search') {
            const q = typeof part.args.query === 'string' && part.args.query.trim()
              ? part.args.query.trim()
              : (typeof part.args.imageAssetId === 'string' && part.args.imageAssetId.trim() ? '以图检索' : '')
            if (q) queries.set(part.callId, q)
          }
        }
        continue
      }
      if (msg.role !== 'tool') continue
      for (const part of msg.parts) {
        if (part.type !== 'tool_result') continue
        if (part.promptIds) for (const pid of part.promptIds) rendered.add(pid)
        const parsedProposal = parseMemoryProposalToolResult(part)
        if (parsedProposal) renderedProps.add(parsedProposal.proposalId)
        const parsedPipe = parsePipelineToolResult(part)
        if (parsedPipe) {
          renderedPipes.add(parsedPipe.pipelineId)
          for (const pid of parsedPipe.snapshot?.draftPromptIds ?? []) rendered.add(pid)
          if (parsedPipe.snapshot?.refinePromptId) rendered.add(parsedPipe.snapshot.refinePromptId)
        }
        const parsedBatch = parseBatchToolResult(part, argsById.get(part.callId))
        if (parsedBatch) {
          batches.set(part.callId, parsedBatch)
          for (const pid of parsedBatch.consumedPromptIds) rendered.add(pid)
        }
      }
    }
    for (const pipe of pipelineCtx?.pipelines ?? []) {
      for (const pid of pipe.draftPromptIds) rendered.add(pid)
      if (pipe.refinePromptId) rendered.add(pipe.refinePromptId)
    }
    return {
      renderedPromptIds: rendered,
      renderedPipelineIds: renderedPipes,
      renderedProposalIds: renderedProps,
      toolCallQueryById: queries,
      parsedBatchByCallId: batches,
    }
  }, [messages, pipelineCtx?.pipelines])
  const pipelinesById = useMemo(
    () => new Map((pipelineCtx?.pipelines ?? []).map(p => [p.id, p])),
    [pipelineCtx?.pipelines],
  )
  const memoryProposalsById = useMemo(
    () => new Map((memoryCtx?.proposals ?? []).map(p => [p.id, p])),
    [memoryCtx?.proposals],
  )
  const standalonePipelines = (pipelineCtx?.pipelines ?? []).filter(p => !renderedPipelineIds.has(p.id))
  const standaloneProposals = (memoryCtx?.proposals ?? []).filter(p => !renderedProposalIds.has(p.id))
  const standaloneRuns = [...runsByPromptId.values()]
    .filter(run => {
      if (renderedPromptIds.has(run.promptId)) return false
      if (!run.toolCallId) return true
      return run.toolCallId.startsWith('rerun:') || run.toolCallId.startsWith('direct:')
    })
    .sort((a, b) => a.submittedAt.localeCompare(b.submittedAt))

  const lastAssistantId = useMemo(() => {
    for (let i = messages.length - 1; i >= 0; i -= 1) {
      if (messages[i]!.role === 'assistant') return messages[i]!.id
    }
    return null
  }, [messages])

  if (
    messages.length === 0
    && standaloneRuns.length === 0
    && standalonePipelines.length === 0
    && standaloneProposals.length === 0
    && !isStreaming
    && !streamingText
    && !streamingReasoning
  ) {
    return (
      <EmptyWelcomeView
        disabled={disabled}
        currentModeId={currentModeId}
        showModePicker={showModePicker}
        selectableModes={selectableModes}
        defaultModeId={defaultModeId}
        onSelectMode={onSelectMode}
        onManageModes={onManageModes}
        onSuggestionClick={onSuggestionClick}
      />
    )
  }

  return (
    <div className="flex-1 overflow-y-auto px-4 py-6">
      <div className="mx-auto max-w-3xl space-y-5">
        {compactSummary && (
          <div className="rounded-xl border border-[var(--at-border)] bg-[var(--at-elevated)]/70 px-3 py-2 text-xs">
            <button
              type="button"
              aria-expanded={summaryOpen}
              aria-controls="compact-summary-panel"
              onClick={() => setSummaryOpen(v => !v)}
              className="flex w-full items-center justify-between gap-2 text-left text-[var(--at-ink-secondary)] hover:text-[var(--at-ink)]"
            >
              <span className="inline-flex items-center gap-1.5 font-medium">
                <Minimize2 className="h-3.5 w-3.5 text-[var(--at-accent)]" />
                已通过 LLM 结构化压缩前 {compactSummary.compactedMessageCount} 条历史消息
              </span>
              <span className="inline-flex items-center gap-1 text-[11px] text-[var(--at-ink-muted)]">
                {summaryOpen ? '收起总结' : '查看总结'}
                {summaryOpen ? <ChevronDown className="h-3.5 w-3.5" /> : <ChevronRight className="h-3.5 w-3.5" />}
              </span>
            </button>
            {summaryOpen && (
              <div id="compact-summary-panel" className="atelier-markdown mt-2 border-t border-[var(--at-border)] pt-2 text-xs text-[var(--at-ink-secondary)]">
                <ReactMarkdown>{compactSummary.summary}</ReactMarkdown>
              </div>
            )}
          </div>
        )}
        {messages.map(msg => {
          if (msg.role === 'user') {
            return (
              <UserMessageBubble
                key={msg.id}
                message={msg}
                disabled={disabled}
                onOpenAssetRef={onOpenAssetRef}
                onOpenMaterialRef={onOpenMaterialRef}
                onEditResend={onEditResend}
                onRegenerate={onRegenerate}
                onFork={onFork}
              />
            )
          }

          if (msg.role === 'assistant') {
            const reasonings = msg.parts.filter(p => p.type === 'reasoning')
            const texts = msg.parts.filter(p => p.type === 'text')
            const calls = msg.parts.filter(p => p.type === 'tool_call')
            const isLastAssistant = msg.id === lastAssistantId
            return (
              <div key={msg.id} className="group flex gap-3">
                <div className="mt-0.5 flex h-7 w-7 shrink-0 items-center justify-center rounded-lg bg-[var(--at-accent-soft)] text-[var(--at-accent)] ring-1 ring-[var(--at-accent-border)]">
                  <Sparkles className="h-3.5 w-3.5" />
                </div>
                <div className="min-w-0 flex-1 space-y-1.5 text-sm text-[var(--at-ink)]">
                  {reasonings.map((r, i) => (
                    <ReasoningBlock key={i} text={r.text} />
                  ))}
                  {calls.length > 0 && (
                    <div className="flex flex-wrap gap-1.5">
                      {calls.map(c => (
                        <span
                          key={c.callId}
                          title={c.name}
                          className="inline-flex items-center gap-1 rounded-full border border-[var(--at-border)] bg-[var(--at-elevated)] px-2 py-0.5 text-[11px] text-[var(--at-ink-secondary)]"
                        >
                          <Wrench className="h-3 w-3 text-[var(--at-accent)]" />
                          {formatToolDisplayName(c.name)}
                        </span>
                      ))}
                    </div>
                  )}
                  {texts.map((t, i) => (
                    <div key={i} className="atelier-markdown">
                      <ReactMarkdown>{t.text}</ReactMarkdown>
                    </div>
                  ))}
                  {!isStreaming && (onFork || (isLastAssistant && onRegenerate)) && (
                    <div className="flex items-center gap-1 pt-0.5 opacity-0 transition group-hover:opacity-100 focus-within:opacity-100">
                      {isLastAssistant && onRegenerate && (
                        <button
                          type="button"
                          disabled={disabled}
                          aria-label="重新生成"
                          title="使用当前模型与思考等级重新生成本轮回复"
                          onClick={() => onRegenerate()}
                          className="inline-flex items-center gap-1 rounded-md px-1.5 py-0.5 text-[11px] text-[var(--at-ink-muted)] hover:bg-[var(--at-hover)] hover:text-[var(--at-ink)] disabled:opacity-40"
                        >
                          <RotateCcw className="h-3 w-3" />
                          重新生成
                        </button>
                      )}
                      {onFork && (
                        <button
                          type="button"
                          disabled={disabled}
                          aria-label="从此分叉"
                          title="保留至此条回复并创建分支会话"
                          onClick={() => onFork(msg.id)}
                          className="inline-flex items-center gap-1 rounded-md px-1.5 py-0.5 text-[11px] text-[var(--at-ink-muted)] hover:bg-[var(--at-hover)] hover:text-[var(--at-accent)] disabled:opacity-40"
                        >
                          <GitFork className="h-3 w-3" />
                          从此分叉
                        </button>
                      )}
                    </div>
                  )}
                </div>
              </div>
            )
          }

          if (msg.role === 'tool') {
            return (
              <ToolMessageBlock
                key={msg.id}
                message={msg}
                toolCallQueryById={toolCallQueryById}
                parsedBatchByCallId={parsedBatchByCallId}
                runsByPromptId={runsByPromptId}
                liveStatusByPromptId={liveStatusByPromptId}
                sseConnected={sseConnected}
                disabled={disabled}
                onOpenLightbox={onOpenLightbox}
                onOpenBatchLightbox={onOpenBatchLightbox}
                onRerun={onRerun}
                onDirectRun={onDirectRun}
                onStarToggle={onStarToggle}
                onAddRunArtifactToChat={onAddRunArtifactToChat}
                onAddBatchToChat={onAddBatchToChat}
                onUseWorkflow={onUseWorkflow}
                onOpenAssetById={onOpenAssetById}
                onOpenMaterialByRef={onOpenMaterialByRef}
                onStartConversationWithMode={onStartConversationWithMode}
                pipelinesById={pipelinesById}
                workflows={pipelineCtx?.workflows}
                onAdvancePipeline={pipelineCtx?.onAdvance}
                onCancelPipeline={pipelineCtx?.onCancel}
                memoryProposalsById={memoryProposalsById}
                onApproveMemoryProposal={memoryCtx?.onApprove}
                onRejectMemoryProposal={memoryCtx?.onReject}
              />
            )
          }

          return null
        })}

        {standaloneProposals.length > 0 && memoryCtx && (
          <div className="space-y-3 pl-10">
            {standaloneProposals.map(prop => (
              <MemoryProposalCard
                key={prop.id}
                proposal={prop}
                busy={disabled}
                onApprove={memoryCtx.onApprove}
                onReject={memoryCtx.onReject}
              />
            ))}
          </div>
        )}

        {standalonePipelines.length > 0 && pipelineCtx && (
          <div className="space-y-3 pl-10">
            {standalonePipelines.map(pipe => (
              <PipelineCard key={pipe.id} pipeline={pipe} workflows={pipelineCtx.workflows} runsByPromptId={runsByPromptId} liveStatusByPromptId={liveStatusByPromptId} busy={disabled} onAdvance={pipelineCtx.onAdvance} onCancel={pipelineCtx.onCancel} onOpenLightbox={onOpenLightbox} />
            ))}
          </div>
        )}

        {standaloneRuns.length > 0 && (
          <div className="space-y-3 pl-10">
            {standaloneRuns.map(run => (
              <div key={run.promptId}>
                {run.toolCallId?.startsWith('rerun:') && (
                  <div className="mb-1 text-[11px] text-[var(--at-ink-muted)]">确定性同参换种重跑（0 Token）</div>
                )}
                {run.toolCallId?.startsWith('direct:') && (
                  <div className="mb-1 text-[11px] text-[var(--at-ink-muted)]">参数微调直出（0 Token）</div>
                )}
                <GenerationRunCard
                  promptId={run.promptId}
                  initialRun={run}
                  liveStatus={liveStatusByPromptId?.get(run.promptId)}
                  sseConnected={sseConnected}
                  disabled={disabled}
                  onOpenLightbox={onOpenLightbox}
                  onRerun={onRerun}
                  onDirectRun={onDirectRun}
                  onStarToggle={onStarToggle}
                  onAddToChat={onAddRunArtifactToChat}
                />
              </div>
            ))}
          </div>
        )}

        {(isStreaming || streamingText || streamingReasoning) && (streamingText || streamingReasoning || activeToolCalls.length > 0) && (
          <div className="flex gap-3">
            <div className="mt-0.5 flex h-7 w-7 shrink-0 items-center justify-center rounded-lg bg-[var(--at-accent-soft)] text-[var(--at-accent)] ring-1 ring-[var(--at-accent-border)]">
              <Sparkles className={`h-3.5 w-3.5 ${isStreaming ? 'animate-pulse' : ''}`} />
            </div>
            <div className="min-w-0 flex-1 space-y-1.5 text-sm text-[var(--at-ink)]">
              {!isStreaming && (
                <div className="text-[11px] text-amber-600 dark:text-amber-300/80">流式连接中断，以下为已接收的部分输出：</div>
              )}
              {streamingReasoning && <ReasoningBlock text={streamingReasoning} defaultOpen />}
              {activeToolCalls.length > 0 && (
                <div className="flex flex-wrap gap-1.5">
                  {activeToolCalls.map(tc => (
                    <span
                      key={tc.callId}
                      className="inline-flex items-center gap-1.5 rounded-full border border-[var(--at-accent-border)] bg-[var(--at-accent-soft)] px-2.5 py-0.5 text-[11px] text-[var(--at-accent)]"
                    >
                      <Wrench className="h-3 w-3 animate-pulse" />
                      {formatToolDisplayName(tc.name)}
                      {tc.progress && tc.progress.max > 0 ? ` ${Math.round((tc.progress.value / tc.progress.max) * 100)}%` : '…'}
                    </span>
                  ))}
                </div>
              )}
              {streamingText && (
                <div className="atelier-markdown">
                  <ReactMarkdown>{streamingText}</ReactMarkdown>
                </div>
              )}
            </div>
          </div>
        )}
        {pendingInteraction && onRespondInteraction && (
          <div className="pl-10">
            <InteractionCard key={pendingInteraction.id} interaction={pendingInteraction} onRespond={onRespondInteraction} />
          </div>
        )}
        <div ref={bottomRef} />
      </div>
    </div>
  )
}
