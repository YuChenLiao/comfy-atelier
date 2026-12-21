import { useState } from 'react'
import { ChevronDown, ChevronRight, Sparkles } from 'lucide-react'
import type { PromptSkillDto, SkillInvokePart } from '@atelier/shared'
import { ModePickerChip } from '../prompts/index.js'

interface EmptyWelcomeViewProps {
  disabled?: boolean
  currentModeId?: string
  showModePicker?: boolean
  selectableModes?: PromptSkillDto[]
  defaultModeId?: string
  onSelectMode?: (modeId: string) => void
  onManageModes?: () => void
  onSuggestionClick: (text: string) => void
}

const NORMAL_SUGGESTIONS = [
  '帮我检查一下本机有哪些可用的生图工作流',
  '用文生图工作流画一张雨夜霓虹街景',
  '画一位白发红瞳少女站在樱花树下，日系插画风',
]

const CREATOR_SUGGESTIONS = [
  '我想创建一个偏日系厚涂插画的创作模式，自动用竖屏和精细光影提示词',
  '帮我建一个电商产品摄影模式，强调干净棚拍打光和固定构图',
  '我想做一个专门用来批量抽卡试风格的模式，每次出 4 张对比',
]

export function EmptyWelcomeView({
  disabled,
  currentModeId = 'free',
  showModePicker = false,
  selectableModes = [],
  defaultModeId,
  onSelectMode,
  onManageModes,
  onSuggestionClick,
}: EmptyWelcomeViewProps) {
  const isCreator = currentModeId === 'mode-creator'
  const suggestions = isCreator ? CREATOR_SUGGESTIONS : NORMAL_SUGGESTIONS

  return (
    <div className="flex flex-1 flex-col items-center justify-center px-6 text-center">
      <div className="mb-4 flex h-12 w-12 items-center justify-center rounded-2xl bg-[var(--at-accent-soft)] ring-1 ring-[var(--at-accent-border)]">
        <Sparkles className="h-6 w-6 text-[var(--at-accent)]" />
      </div>
      <h2 className="text-lg font-semibold tracking-tight text-[var(--at-ink)]">
        {isCreator ? '创作模式共创向导' : '欢迎来到 Comfy Atelier'}
      </h2>
      <p className="mt-1.5 max-w-md text-xs leading-relaxed text-[var(--at-ink-secondary)]">
        {isCreator
          ? '告诉我你平时喜欢的画风、构图习惯、提示词结构或出图节奏，我会帮你整理并一键保存为可复用的自定义创作模式。'
          : '直接用自然语言描述你想创作的内容，或将图片、视频、音频附件拖入对话框。我会帮你匹配工作流、实时渲染预览并保存作品配方。'}
      </p>

      {!isCreator && showModePicker && selectableModes.length > 0 && onSelectMode && (
        <div className="mt-4">
          <ModePickerChip
            modes={selectableModes}
            currentModeId={currentModeId}
            defaultModeId={defaultModeId}
            disabled={disabled}
            onSelect={onSelectMode}
            onManageModes={onManageModes}
          />
        </div>
      )}

      <div className="mt-6 flex flex-wrap justify-center gap-2">
        {suggestions.map(s => (
          <button
            key={s}
            type="button"
            disabled={disabled}
            onClick={() => onSuggestionClick(s)}
            className="rounded-full border border-[var(--at-border-strong)] bg-[var(--at-surface)] px-3.5 py-1.5 text-xs text-[var(--at-ink-secondary)] shadow-2xs transition hover:border-[var(--at-accent-border)] hover:bg-[var(--at-accent-soft)] hover:text-[var(--at-accent)] disabled:cursor-not-allowed disabled:opacity-45"
          >
            {s}
          </button>
        ))}
      </div>
    </div>
  )
}

export function SkillInvokeChip({ part }: { part: SkillInvokePart }) {
  const [open, setOpen] = useState(false)
  return (
    <div className="rounded-lg border border-[var(--at-accent-border)]/70 bg-[var(--at-surface)] text-left text-[11px]">
      <button
        type="button"
        onClick={() => setOpen(v => !v)}
        className="flex w-full items-center gap-1.5 px-2.5 py-1 text-[var(--at-accent)]"
      >
        {open ? <ChevronDown className="h-3 w-3 shrink-0" /> : <ChevronRight className="h-3 w-3 shrink-0" />}
        <Sparkles className="h-3 w-3 shrink-0" />
        <span className="font-mono font-semibold">/{part.skillId}</span>
        <span className="truncate font-medium text-[var(--at-ink)]">{part.name}</span>
      </button>
      {open && (
        <pre className="max-h-40 overflow-y-auto whitespace-pre-wrap border-t border-[var(--at-border)] px-2.5 py-2 font-mono text-[10px] leading-relaxed text-[var(--at-ink-secondary)]">
          {part.body}
        </pre>
      )}
    </div>
  )
}

export function ReasoningBlock({ text, defaultOpen = false }: { text: string; defaultOpen?: boolean }) {
  const [open, setOpen] = useState(defaultOpen)
  return (
    <div className="mb-2 rounded-lg border border-[var(--at-border)] bg-[var(--at-elevated)] text-xs">
      <button
        type="button"
        onClick={() => setOpen(v => !v)}
        className="flex w-full items-center gap-1.5 px-2.5 py-1.5 text-left text-[11px] text-[var(--at-ink-secondary)] hover:text-[var(--at-ink)]"
      >
        {open ? <ChevronDown className="h-3 w-3" /> : <ChevronRight className="h-3 w-3" />}
        <span>思考过程</span>
      </button>
      {open && (
        <div className="whitespace-pre-wrap border-t border-[var(--at-border)] px-2.5 py-2 text-[11px] leading-relaxed text-[var(--at-ink-secondary)]">
          {text}
        </div>
      )}
    </div>
  )
}
