import { useCallback, useRef, useState } from 'react'
import type { RefObject } from 'react'
import { ArrowUp, CornerDownRight, Loader2, Minimize2, Paperclip, ShieldCheck, Square, Zap } from 'lucide-react'
import type { ApprovalMode, ContextBreakdownDto, LlmProviderId, LlmThinkingLevel, ModelInfo } from '@atelier/shared'
import { useClickOutsideOrEscape } from '../../components/index.js'
import { ContextBreakdownPopover } from './ContextBreakdownPopover.js'

export interface ComposerContextInfo {
  latestPromptTokens: number
  totalTokens: number
  messageCount: number
  compactedCount: number
  canCompact: boolean
}

function formatTokenCount(tokens: number): string {
  if (tokens >= 1000) return `${(tokens / 1000).toFixed(1)}k`
  return String(tokens)
}

interface ComposerToolbarProps {
  fileRef: RefObject<HTMLInputElement | null>
  uploading: boolean
  disabled?: boolean
  isStreaming: boolean
  hasAnyContent: boolean
  model?: string
  models: ModelInfo[]
  provider?: LlmProviderId
  thinkingLevel?: LlmThinkingLevel
  approvalMode?: ApprovalMode
  contextInfo?: ComposerContextInfo
  contextBreakdown?: ContextBreakdownDto
  compacting?: boolean
  onFilesSelected: (files: FileList | null) => void
  onModelSelect?: (modelId: string, provider?: LlmProviderId) => void
  onThinkingLevelChange?: (level: LlmThinkingLevel) => void
  onApprovalModeChange?: (mode: ApprovalMode) => void
  onCompactContext?: () => void
  onSubmit: () => void
  onEnqueue?: () => void
  onSteerNow?: () => void
  onStop: () => void
}

export function ComposerToolbar({
  fileRef,
  uploading,
  disabled,
  isStreaming,
  hasAnyContent,
  model,
  models,
  provider,
  thinkingLevel,
  approvalMode,
  contextInfo,
  contextBreakdown,
  compacting,
  onFilesSelected,
  onModelSelect,
  onThinkingLevelChange,
  onApprovalModeChange,
  onCompactContext,
  onSubmit,
  onEnqueue,
  onSteerNow,
  onStop,
}: ComposerToolbarProps) {
  const showModelSelector = Boolean(onModelSelect && (model || models.length > 0))
  const showThinkingSelector = Boolean(thinkingLevel && onThinkingLevelChange)
  const isGeminiProvider = provider === 'gemini'
  const effectiveThinkingValue: LlmThinkingLevel = !isGeminiProvider && thinkingLevel === 'medium'
    ? 'high'
    : (thinkingLevel ?? 'auto')

  const [breakdownOpen, setBreakdownOpen] = useState(false)
  const breakdownRef = useRef<HTMLDivElement>(null)
  const breakdownBtnRef = useRef<HTMLButtonElement>(null)
  const closeBreakdown = useCallback(() => {
    const hadFocusInside = Boolean(breakdownRef.current?.contains(document.activeElement))
    setBreakdownOpen(false)
    if (hadFocusInside) breakdownBtnRef.current?.focus()
  }, [])
  useClickOutsideOrEscape(breakdownRef, breakdownOpen, closeBreakdown)

  const showContextPill = Boolean(contextInfo && contextInfo.messageCount > 0)
  const tokenLabel = contextInfo && contextInfo.latestPromptTokens > 0
    ? `${formatTokenCount(contextInfo.latestPromptTokens)} tok`
    : contextInfo && contextInfo.totalTokens > 0
      ? `${formatTokenCount(contextInfo.totalTokens)} tok`
      : null

  return (
    <div className="mt-2 flex flex-wrap items-center justify-between gap-2 border-t border-[var(--at-border)] px-1 pt-2">
      <div className="flex flex-wrap items-center gap-1.5">
        <input
          ref={fileRef}
          type="file"
          accept="image/*,video/*,audio/*"
          multiple
          className="hidden"
          onChange={e => {
            onFilesSelected(e.target.files)
            e.target.value = ''
          }}
        />
        <button
          type="button"
          aria-label={uploading ? '正在上传附件' : '添加附件'}
          aria-busy={uploading || undefined}
          onClick={() => fileRef.current?.click()}
          disabled={uploading}
          title="添加附件（支持图片、视频、音频，也可直接拖入对话框）"
          className="inline-flex h-8 w-8 items-center justify-center rounded-lg border border-transparent text-[var(--at-ink-secondary)] transition hover:bg-[var(--at-elevated)] hover:text-[var(--at-accent)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--at-accent)]/40 disabled:opacity-45"
        >
          <Paperclip className={`h-4 w-4 ${uploading ? 'animate-pulse' : ''}`} />
        </button>

        {showModelSelector && (
          <select
            aria-label="模型选择"
            value={model ?? ''}
            disabled={disabled}
            onChange={e => {
              const selectedId = e.target.value
              if (!selectedId) return
              const matched = models.find(m => m.id === selectedId)
              onModelSelect!(selectedId, matched?.provider)
            }}
            className="max-w-[220px] rounded-lg border border-[var(--at-border)] bg-[var(--at-elevated)] px-2.5 py-1.5 text-xs text-[var(--at-ink)] outline-none focus:border-[var(--at-accent)] disabled:cursor-not-allowed disabled:opacity-50"
          >
            {models.length === 0 ? (
              <option value={model ?? ''}>{model || '请选择模型…'}</option>
            ) : (
              <>
                {!model && <option value="" disabled>请选择模型…</option>}
                {model && !models.some(m => m.id === model) && <option value={model}>{model}</option>}
                {models.map(m => (
                  <option key={`${m.provider}:${m.id}`} value={m.id}>
                    {m.label}
                  </option>
                ))}
              </>
            )}
          </select>
        )}

        {showThinkingSelector && (
          <select
            aria-label="思考等级"
            value={effectiveThinkingValue}
            disabled={disabled}
            onChange={e => onThinkingLevelChange!(e.target.value as LlmThinkingLevel)}
            title={isGeminiProvider ? 'Gemini 4 思考深度（thinkingLevel）' : 'DeepSeek 4 思考模式与深度（thinking / reasoning_effort）'}
            className="rounded-lg border border-transparent bg-[var(--at-surface)] px-2 py-1.5 text-xs text-[var(--at-ink-secondary)] outline-none transition hover:bg-[var(--at-elevated)] hover:text-[var(--at-ink)] focus:border-[var(--at-accent)] focus:bg-[var(--at-elevated)] focus-visible:ring-2 focus-visible:ring-[var(--at-accent)]/40 disabled:cursor-not-allowed disabled:opacity-50"
          >
            <option value="auto">思考：默认</option>
            <option value="off">思考：关闭</option>
            <option value="low">思考：低</option>
            {isGeminiProvider && <option value="medium">思考：中</option>}
            <option value="high">思考：高</option>
            <option value="max">思考：极高</option>
          </select>
        )}

        {approvalMode && onApprovalModeChange && (
          <div className="group inline-flex items-center gap-1 rounded-lg border border-transparent bg-[var(--at-surface)] px-2 py-1 text-xs text-[var(--at-ink-secondary)] transition hover:bg-[var(--at-elevated)] hover:text-[var(--at-ink)] focus-within:border-[var(--at-accent)] focus-within:bg-[var(--at-elevated)] focus-within:ring-2 focus-within:ring-[var(--at-accent)]/40">
            <ShieldCheck className="h-3.5 w-3.5 shrink-0 text-[var(--at-ink-muted)]" />
            <select
              aria-label="审批模式"
              value={approvalMode}
              disabled={disabled}
              onChange={e => onApprovalModeChange(e.target.value as ApprovalMode)}
              title="控制批量生图、云端算力或写操作是否需要人工审批确认"
              className="bg-[var(--at-surface)] text-xs text-inherit outline-none transition group-hover:bg-[var(--at-elevated)] focus:bg-[var(--at-elevated)] disabled:cursor-not-allowed disabled:opacity-50"
            >
              <option value="expensive_only">审批：高开销</option>
              <option value="auto">审批：全自动</option>
              <option value="strict">审批：严格</option>
            </select>
          </div>
        )}

        {showContextPill && contextInfo && (
          <div ref={breakdownRef} className="relative inline-flex items-center gap-1 rounded-lg px-1.5 py-1 text-[11px] text-[var(--at-ink-muted)] transition hover:bg-[var(--at-elevated)]">
            {contextBreakdown ? (
              <button
                ref={breakdownBtnRef}
                type="button"
                aria-haspopup="dialog"
                aria-expanded={breakdownOpen}
                aria-label="查看上下文构成透视"
                onClick={() => setBreakdownOpen(v => !v)}
                title={`点击查看上下文构成 · 最近输入 ${contextInfo.latestPromptTokens} tok · 累计 ${contextInfo.totalTokens} tok`}
                className="font-mono transition hover:text-[var(--at-accent)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--at-accent)]/40"
              >
                {tokenLabel ?? `${contextInfo.messageCount} 条`}
                {contextInfo.compactedCount > 0 ? ` · 压缩 ${contextInfo.compactedCount}` : ''}
              </button>
            ) : (
              <span
                title={`最近一轮输入 ${contextInfo.latestPromptTokens} tok · 累计 ${contextInfo.totalTokens} tok${contextInfo.compactedCount > 0 ? ` · 已压缩前 ${contextInfo.compactedCount} 条` : ''}`}
                className="font-mono"
              >
                {tokenLabel ?? `${contextInfo.messageCount} 条`}
                {contextInfo.compactedCount > 0 ? ` · 压缩 ${contextInfo.compactedCount}` : ''}
              </span>
            )}
            {breakdownOpen && contextBreakdown && (
              <ContextBreakdownPopover
                breakdown={contextBreakdown}
                canCompact={contextInfo.canCompact}
                compacting={compacting}
                disabled={disabled}
                onCompact={onCompactContext
                  ? () => {
                      setBreakdownOpen(false)
                      onCompactContext()
                    }
                  : undefined}
              />
            )}
            {onCompactContext && (contextInfo.canCompact || compacting) && (
              <button
                type="button"
                aria-label={compacting ? '正在压缩上下文' : '压缩上下文'}
                aria-busy={compacting || undefined}
                disabled={disabled || compacting || !contextInfo.canCompact}
                title="调用模型将早期对话生成结构化总结，释放上下文窗口"
                onClick={onCompactContext}
                className="inline-flex items-center gap-0.5 rounded px-1.5 py-1 text-[10px] font-medium text-[var(--at-ink-secondary)] transition hover:bg-[var(--at-hover)] hover:text-[var(--at-accent)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--at-accent)]/40 disabled:cursor-not-allowed disabled:opacity-40"
              >
                {compacting ? <Loader2 className="h-3 w-3 animate-spin" /> : <Minimize2 className="h-3 w-3" />}
                <span className="hidden sm:inline">{compacting ? '压缩中' : '压缩'}</span>
              </button>
            )}
          </div>
        )}
      </div>

      {isStreaming ? (
        <div className="flex items-center gap-1.5">
          {hasAnyContent && onEnqueue && (
            <button
              type="button"
              onClick={onEnqueue}
              title="加入待发送队列，当前回合结束后自动发送 (Enter)"
              className="inline-flex items-center gap-1 rounded-lg border border-[var(--at-accent-border)] bg-[var(--at-accent-soft)] px-2.5 py-1.5 text-xs font-medium text-[var(--at-accent)] transition hover:opacity-90"
            >
              <CornerDownRight className="h-3.5 w-3.5" />
              排队发送
            </button>
          )}
          {hasAnyContent && onSteerNow && (
            <button
              type="button"
              onClick={onSteerNow}
              title="立即中止当前回合，并发送这条插话指令"
              className="inline-flex items-center gap-1 rounded-lg border border-amber-500/40 bg-amber-500/15 px-2.5 py-1.5 text-xs font-medium text-amber-700 transition hover:bg-amber-500/25 dark:text-amber-200"
            >
              <Zap className="h-3.5 w-3.5" />
              中断并插话
            </button>
          )}
          <button
            type="button"
            onClick={onStop}
            className="inline-flex items-center gap-1 rounded-lg bg-rose-500/15 px-3 py-1.5 text-xs font-medium text-rose-600 ring-1 ring-rose-500/35 transition hover:bg-rose-500/25 dark:text-rose-200"
          >
            <Square className="h-3 w-3 fill-current" />
            停止
          </button>
        </div>
      ) : (
        <button
          type="button"
          aria-label="发送"
          onClick={onSubmit}
          disabled={disabled || !hasAnyContent}
          className="inline-flex h-8 w-8 items-center justify-center rounded-lg bg-[var(--at-accent)] text-[var(--at-accent-fg)] shadow-xs transition hover:bg-[var(--at-accent-hover)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--at-accent)]/50 disabled:cursor-not-allowed disabled:opacity-35"
        >
          <ArrowUp className="h-4 w-4" />
        </button>
      )}
    </div>
  )
}
