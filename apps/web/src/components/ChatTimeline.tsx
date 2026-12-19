import { useEffect, useRef, useState } from 'react'
import ReactMarkdown from 'react-markdown'
import { ChevronDown, ChevronRight, Sparkles, Wrench } from 'lucide-react'
import type { GenerationRunDto, MessageDto, RunArtifact, RunStatusDto } from '@atelier/shared'
import { api } from '../api/client.js'
import { GenerationRunCard } from './GenerationRunCard.js'

interface ChatTimelineProps {
  messages: MessageDto[]
  runsByPromptId: Map<string, GenerationRunDto>
  streamingText: string
  streamingReasoning: string
  activeToolCalls: Array<{ callId: string; name: string; progress?: { value: number; max: number } }>
  isStreaming: boolean
  disabled?: boolean
  onOpenLightbox: (artifact: RunArtifact, run: RunStatusDto) => void
  onRerun: (artifact: RunArtifact) => void
  onStarToggle: (promptId: string, starred: boolean) => void
  onSuggestionClick: (text: string) => void
}

function ReasoningBlock({ text, defaultOpen = false }: { text: string; defaultOpen?: boolean }) {
  const [open, setOpen] = useState(defaultOpen)
  return (
    <div className="mb-2 rounded-lg border border-white/[0.06] bg-white/[0.025] text-xs">
      <button
        type="button"
        onClick={() => setOpen(v => !v)}
        className="flex w-full items-center gap-1.5 px-2.5 py-1.5 text-left text-[11px] text-zinc-400 hover:text-zinc-200"
      >
        {open ? <ChevronDown className="h-3 w-3" /> : <ChevronRight className="h-3 w-3" />}
        <span>思考过程</span>
      </button>
      {open && (
        <div className="whitespace-pre-wrap border-t border-white/[0.05] px-2.5 py-2 text-[11px] leading-relaxed text-zinc-400">
          {text}
        </div>
      )}
    </div>
  )
}

export function ChatTimeline({
  messages,
  runsByPromptId,
  streamingText,
  streamingReasoning,
  activeToolCalls,
  isStreaming,
  disabled,
  onOpenLightbox,
  onRerun,
  onStarToggle,
  onSuggestionClick,
}: ChatTimelineProps) {
  const bottomRef = useRef<HTMLDivElement>(null)

  useEffect(() => {
    bottomRef.current?.scrollIntoView({ behavior: 'smooth' })
  }, [messages.length, streamingText, streamingReasoning, activeToolCalls.length])

  if (messages.length === 0 && !isStreaming && !streamingText && !streamingReasoning) {
    return (
      <div className="flex flex-1 flex-col items-center justify-center px-6 text-center">
        <div className="mb-4 flex h-12 w-12 items-center justify-center rounded-2xl bg-gradient-to-br from-amber-400/20 to-orange-500/10 ring-1 ring-amber-400/30">
          <Sparkles className="h-6 w-6 text-amber-300" />
        </div>
        <h2 className="text-lg font-semibold tracking-tight text-zinc-100">欢迎来到 Comfy Atelier</h2>
        <p className="mt-1.5 max-w-md text-xs leading-relaxed text-zinc-400">
          直接用自然语言描述你想创作的画面，或者拖入一张参考图。我会帮你匹配本机或云端工作流、实时渲染潜空间预览并保存作品配方。
        </p>
        <div className="mt-6 flex flex-wrap justify-center gap-2">
          {[
            '帮我检查一下本机有哪些可用的生图工作流',
            '用文生图工作流画一张雨夜霓虹街景',
            '画一位白发红瞳少女站在樱花树下，日系插画风',
          ].map(s => (
            <button
              key={s}
              type="button"
              disabled={disabled}
              onClick={() => onSuggestionClick(s)}
              className="rounded-full border border-white/[0.09] bg-white/[0.03] px-3.5 py-1.5 text-xs text-zinc-300 transition hover:border-amber-400/40 hover:bg-amber-400/10 hover:text-amber-100 disabled:cursor-not-allowed disabled:opacity-45"
            >
              {s}
            </button>
          ))}
        </div>
      </div>
    )
  }

  return (
    <div className="flex-1 overflow-y-auto px-4 py-6">
      <div className="mx-auto max-w-3xl space-y-5">
        {messages.map(msg => {
          if (msg.role === 'user') {
            const texts = msg.parts.filter(p => p.type === 'text')
            const images = msg.parts.filter(p => p.type === 'image')
            return (
              <div key={msg.id} className="flex justify-end">
                <div className="max-w-[82%] space-y-2 rounded-2xl rounded-tr-sm bg-[#1f2430] px-4 py-2.5 text-sm text-zinc-100 ring-1 ring-white/[0.08]">
                  {images.length > 0 && (
                    <div className="flex flex-wrap gap-2">
                      {images.map((img, i) => (
                        <img
                          key={`${img.path}-${i}`}
                          src={api.mediaUrl(img.path)}
                          alt={img.name || '参考图'}
                          className="h-20 w-20 rounded-lg border border-white/[0.1] object-cover"
                        />
                      ))}
                    </div>
                  )}
                  {texts.map((t, i) => (
                    <div key={i} className="whitespace-pre-wrap leading-relaxed">
                      {t.text}
                    </div>
                  ))}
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
                <div className="mt-0.5 flex h-7 w-7 shrink-0 items-center justify-center rounded-lg bg-amber-400/15 text-amber-300 ring-1 ring-amber-400/25">
                  <Sparkles className="h-3.5 w-3.5" />
                </div>
                <div className="min-w-0 flex-1 space-y-1.5 text-sm text-zinc-200">
                  {reasonings.map((r, i) => (
                    <ReasoningBlock key={i} text={r.text} />
                  ))}
                  {calls.length > 0 && (
                    <div className="flex flex-wrap gap-1.5">
                      {calls.map(c => (
                        <span
                          key={c.callId}
                          className="inline-flex items-center gap-1 rounded-full border border-white/[0.08] bg-white/[0.04] px-2 py-0.5 text-[11px] text-zinc-400"
                        >
                          <Wrench className="h-3 w-3 text-amber-300/80" />
                          {c.name}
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
            const promptIds = msg.parts.flatMap(p => (p.type === 'tool_result' ? (p.promptIds ?? []) : []))
            if (promptIds.length === 0) return null
            return (
              <div key={msg.id} className="pl-10">
                {promptIds.map(pid => (
                  <GenerationRunCard
                    key={pid}
                    promptId={pid}
                    initialRun={runsByPromptId.get(pid)}
                    disabled={disabled}
                    onOpenLightbox={onOpenLightbox}
                    onRerun={onRerun}
                    onStarToggle={onStarToggle}
                  />
                ))}
              </div>
            )
          }

          return null
        })}

        {(isStreaming || streamingText || streamingReasoning) && (streamingText || streamingReasoning || activeToolCalls.length > 0) && (
          <div className="flex gap-3">
            <div className="mt-0.5 flex h-7 w-7 shrink-0 items-center justify-center rounded-lg bg-amber-400/15 text-amber-300 ring-1 ring-amber-400/25">
              <Sparkles className={`h-3.5 w-3.5 ${isStreaming ? 'animate-pulse' : ''}`} />
            </div>
            <div className="min-w-0 flex-1 space-y-1.5 text-sm text-zinc-200">
              {!isStreaming && (
                <div className="text-[11px] text-amber-300/80">流式连接中断，以下为已接收的部分输出：</div>
              )}
              {streamingReasoning && <ReasoningBlock text={streamingReasoning} defaultOpen />}
              {activeToolCalls.length > 0 && (
                <div className="flex flex-wrap gap-1.5">
                  {activeToolCalls.map(tc => (
                    <span
                      key={tc.callId}
                      className="inline-flex items-center gap-1.5 rounded-full border border-amber-400/25 bg-amber-400/10 px-2.5 py-0.5 text-[11px] text-amber-200"
                    >
                      <Wrench className="h-3 w-3 animate-pulse" />
                      {tc.name}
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
