import { useEffect, useMemo, useRef } from 'react'
import ReactMarkdown from 'react-markdown'
import { Film, Layers, Music, Sparkles, Wrench } from 'lucide-react'
import type {
  AdvancePipelineInput,
  AssetRefPart,
  GenerationRunDto,
  MaterialRefPart,
  MessageDto,
  PipelineRunDto,
  PromptSkillDto,
  RegionEditPart,
  RunArtifact,
  RunStatusDto,
  SkillInvokePart,
  WorkflowListItemDto,
} from '@atelier/shared'
import { api } from '../../api/client.js'
import { cropViewportStyle, MATERIAL_ROLE_LABELS, materialRefKey } from '../materials/index.js'
import { parsePipelineToolResult, PipelineCard } from '../pipelines/index.js'
import { GenerationRunCard, parseBatchToolResult } from '../runs/index.js'
import type { BatchAddToChatOutcome, BatchLightboxItem, ParsedBatchResult } from '../runs/index.js'
import { EmptyWelcomeView, ReasoningBlock, SkillInvokeChip } from './EmptyWelcomeView.js'
import { RegionEditBubbleCard } from './RegionEditBubbleCard.js'
import { ToolMessageBlock } from './ToolMessageBlock.js'

function formatToolDisplayName(name: string): string {
  if (name === 'atelier_knowledge_search') return '知识库检索'
  if (name === 'atelier_critique_image') return '视觉审图'
  if (name === 'atelier_read_skill') return '读取通用技能'
  if (name === 'atelier_save_creative_mode') return '保存创作模式'
  if (name === 'atelier_start_pipeline') return '启动接力流水线'
  if (name === 'atelier_get_pipeline') return '查询流水线进度'
  if (name === 'atelier_cancel_pipeline') return '取消接力流水线'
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
  onStarToggle: (promptId: string, starred: boolean) => Promise<boolean> | boolean | void
  onSuggestionClick: (text: string) => void
  currentModeId?: string
  showModePicker?: boolean
  selectableModes?: PromptSkillDto[]
  defaultModeId?: string
  onSelectMode?: (modeId: string) => void
  onManageModes?: () => void
  onStartConversationWithMode?: (modeId: string) => void
  pipelineCtx?: {
    pipelines: PipelineRunDto[]
    workflows: WorkflowListItemDto[]
    onAdvance: (pipelineId: string, input: AdvancePipelineInput) => Promise<void>
    onCancel: (pipelineId: string) => Promise<void>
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
  onStarToggle,
  onSuggestionClick,
  currentModeId,
  showModePicker,
  selectableModes,
  defaultModeId,
  onSelectMode,
  onManageModes,
  onStartConversationWithMode,
  pipelineCtx,
}: ChatTimelineProps) {
  const bottomRef = useRef<HTMLDivElement>(null)

  useEffect(() => {
    bottomRef.current?.scrollIntoView({ behavior: 'smooth' })
  }, [messages.length, streamingText, streamingReasoning, activeToolCalls.length])

  const { renderedPromptIds, renderedPipelineIds, toolCallQueryById, parsedBatchByCallId } = useMemo(() => {
    const rendered = new Set<string>()
    const renderedPipes = new Set<string>()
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
    return { renderedPromptIds: rendered, renderedPipelineIds: renderedPipes, toolCallQueryById: queries, parsedBatchByCallId: batches }
  }, [messages, pipelineCtx?.pipelines])
  const pipelinesById = useMemo(
    () => new Map((pipelineCtx?.pipelines ?? []).map(p => [p.id, p])),
    [pipelineCtx?.pipelines],
  )
  const standalonePipelines = (pipelineCtx?.pipelines ?? []).filter(p => !renderedPipelineIds.has(p.id))
  const standaloneRuns = [...runsByPromptId.values()]
    .filter(run => !renderedPromptIds.has(run.promptId) && !run.toolCallId?.startsWith('pipeline:'))
    .sort((a, b) => a.submittedAt.localeCompare(b.submittedAt))

  if (messages.length === 0 && standaloneRuns.length === 0 && standalonePipelines.length === 0 && !isStreaming && !streamingText && !streamingReasoning) {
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
        {messages.map(msg => {
          if (msg.role === 'user') {
            const notices = msg.parts.filter(p => p.type === 'notice')
            const texts = msg.parts.filter(p => p.type === 'text')
            const mediaParts = msg.parts.filter(p => p.type === 'image')
            const assetRefParts = msg.parts.filter((p): p is AssetRefPart => p.type === 'asset_ref')
            const materialRefParts = msg.parts.filter((p): p is MaterialRefPart => p.type === 'material_ref')
            const regionEditParts = msg.parts.filter((p): p is RegionEditPart => p.type === 'region_edit')
            const skillInvokeParts = msg.parts.filter((p): p is SkillInvokePart => p.type === 'skill_invoke')
            if (
              notices.length > 0
              && texts.length === 0
              && mediaParts.length === 0
              && assetRefParts.length === 0
              && materialRefParts.length === 0
              && regionEditParts.length === 0
              && skillInvokeParts.length === 0
            ) {
              return (
                <div key={msg.id} className="flex items-center justify-center py-1">
                  <div className="inline-flex items-center gap-2 rounded-full border border-[var(--at-border)] bg-[var(--at-elevated)] px-3 py-1 text-[11px] text-[var(--at-ink-muted)]">
                    <Sparkles className="h-3 w-3 text-[var(--at-accent)]" />
                    <span>后台出图已完成 · 助手自动汇报</span>
                  </div>
                </div>
              )
            }
            return (
              <div key={msg.id} className="flex justify-end">
                <div className="max-w-[82%] space-y-2 rounded-2xl rounded-tr-sm border border-[var(--at-user-border)] bg-[var(--at-user-bg)] px-4 py-2.5 text-sm text-[var(--at-ink)]">
                  {assetRefParts.length > 0 && (
                    <div className="flex flex-wrap gap-2">
                      {assetRefParts.map(refPart => (
                        <button
                          key={refPart.assetId}
                          type="button"
                          onClick={() => onOpenAssetRef?.(refPart)}
                          className="flex max-w-[260px] items-center gap-2 rounded-lg border border-[var(--at-accent-border)] bg-[var(--at-surface)] p-1.5 text-left transition hover:border-[var(--at-accent)]"
                        >
                          {refPart.kind === 'image' ? (
                            <img
                              src={api.assetThumbUrl(refPart.assetId)}
                              alt={refPart.name}
                              className="h-11 w-11 shrink-0 rounded-md object-cover"
                            />
                          ) : (
                            <div className="flex h-11 w-11 shrink-0 items-center justify-center rounded-md bg-[var(--at-elevated)] text-[var(--at-accent)]">
                              <Sparkles className="h-4 w-4" />
                            </div>
                          )}
                          <div className="min-w-0 flex-1">
                            <div className="flex items-center gap-1 text-[11px] font-medium">
                              <span className="rounded bg-[var(--at-accent-soft)] px-1 py-0.5 text-[9px] text-[var(--at-accent)]">引用</span>
                              <span className="truncate text-[var(--at-ink)]">{refPart.workflowId || refPart.name}</span>
                            </div>
                            <div className="mt-0.5 truncate text-[10px] text-[var(--at-ink-muted)]">
                              {refPart.width && refPart.height ? `${refPart.width}×${refPart.height}` : refPart.name}
                              {refPart.seed ? ` · seed ${refPart.seed}` : ''}
                            </div>
                            {refPart.promptSummary && (
                              <div className="truncate text-[10px] text-[var(--at-ink-secondary)]">
                                {refPart.promptSummary}
                              </div>
                            )}
                          </div>
                        </button>
                      ))}
                    </div>
                  )}
                  {materialRefParts.length > 0 && (
                    <div className="flex flex-wrap gap-2">
                      {materialRefParts.map(refPart => {
                        const key = materialRefKey(refPart)
                        const imgUrl = refPart.hasImage
                          ? (refPart.crop && refPart.imageFile
                              ? api.materialImageUrl({ pack: refPart.packId, file: refPart.imageFile })
                              : api.materialImageUrl({ ref: refPart.ref, slot: refPart.slot, size: 'thumb' }))
                          : ''
                        const roleLabel = refPart.kind === 'collection'
                          ? '组合卡'
                          : (refPart.role ? MATERIAL_ROLE_LABELS[refPart.role] : refPart.packName)
                        return (
                          <button
                            key={key}
                            type="button"
                            onClick={() => onOpenMaterialRef?.(refPart)}
                            className="flex max-w-[260px] items-center gap-2 rounded-lg border border-[var(--at-accent-border)] bg-[var(--at-surface)] p-1.5 text-left transition hover:border-[var(--at-accent)]"
                          >
                            {imgUrl ? (
                              refPart.crop ? (
                                <div
                                  aria-label={refPart.name}
                                  style={cropViewportStyle(imgUrl, refPart.crop, 1)}
                                  className="h-11 w-11 shrink-0 rounded-md"
                                />
                              ) : (
                                <img
                                  src={imgUrl}
                                  alt={refPart.name}
                                  className="h-11 w-11 shrink-0 rounded-md object-cover"
                                />
                              )
                            ) : (
                              <div className="flex h-11 w-11 shrink-0 items-center justify-center rounded-md bg-[var(--at-elevated)] text-[var(--at-accent)]">
                                {refPart.kind === 'collection' ? <Layers className="h-4 w-4" /> : <Sparkles className="h-4 w-4" />}
                              </div>
                            )}
                            <div className="min-w-0 flex-1">
                              <div className="flex items-center gap-1 text-[11px] font-medium">
                                <span className="rounded bg-[var(--at-accent-soft)] px-1 py-0.5 text-[9px] text-[var(--at-accent)]">素材</span>
                                <span className="truncate text-[var(--at-ink)]">{refPart.name}</span>
                              </div>
                              <div className="mt-0.5 truncate text-[10px] text-[var(--at-ink-muted)]">
                                {roleLabel}{refPart.slotLabel ? ` · ${refPart.slotLabel}` : ''}
                              </div>
                              {refPart.promptSummary && (
                                <div className="truncate text-[10px] text-[var(--at-ink-secondary)]">
                                  {refPart.promptSummary}
                                </div>
                              )}
                            </div>
                          </button>
                        )
                      })}
                    </div>
                  )}
                  {regionEditParts.length > 0 && (
                    <div className="flex flex-wrap gap-2">
                      {regionEditParts.map((rePart, idx) => (
                        <RegionEditBubbleCard key={`${rePart.annotatedPath}-${idx}`} part={rePart} />
                      ))}
                    </div>
                  )}
                  {mediaParts.length > 0 && (
                    <div className="flex flex-wrap gap-2">
                      {mediaParts.map((att, i) => {
                        const isImage = !att.mime || att.mime.startsWith('image/')
                        const isVideo = att.mime?.startsWith('video/')
                        return isImage ? (
                          <img
                            key={`${att.path}-${i}`}
                            src={api.mediaUrl(att.path)}
                            alt={att.name || '附件'}
                            className="h-20 w-20 rounded-lg border border-[var(--at-border-strong)] object-cover"
                          />
                        ) : (
                          <div
                            key={`${att.path}-${i}`}
                            className="inline-flex items-center gap-1.5 rounded-lg border border-[var(--at-border-strong)] bg-[var(--at-surface)] px-2.5 py-1.5 text-xs text-[var(--at-ink)]"
                          >
                            {isVideo ? (
                              <Film className="h-3.5 w-3.5 text-[var(--at-accent)]" />
                            ) : (
                              <Music className="h-3.5 w-3.5 text-[var(--at-accent)]" />
                            )}
                            <span className="max-w-[180px] truncate">{att.name || '媒体附件'}</span>
                          </div>
                        )
                      })}
                    </div>
                  )}
                  {texts.map((t, i) => (
                    <div key={i} className="whitespace-pre-wrap leading-relaxed">
                      {t.text}
                    </div>
                  ))}
                  {skillInvokeParts.length > 0 && (
                    <div className="space-y-1.5 pt-0.5">
                      {skillInvokeParts.map(sp => (
                        <SkillInvokeChip key={sp.skillId} part={sp} />
                      ))}
                    </div>
                  )}
                </div>
              </div>
            )
          }

          if (msg.role === 'assistant') {
            const reasonings = msg.parts.filter(p => p.type === 'reasoning')
            const texts = msg.parts.filter(p => p.type === 'text')
            const calls = msg.parts.filter(p => p.type === 'tool_call')
            return (
              <div key={msg.id} className="flex gap-3">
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
              />
            )
          }

          return null
        })}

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
                <GenerationRunCard
                  promptId={run.promptId}
                  initialRun={run}
                  liveStatus={liveStatusByPromptId?.get(run.promptId)}
                  sseConnected={sseConnected}
                  disabled={disabled}
                  onOpenLightbox={onOpenLightbox}
                  onRerun={onRerun}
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
        <div ref={bottomRef} />
      </div>
    </div>
  )
}
