import { Sparkles } from 'lucide-react'
import type { PromptSkillDto } from '@atelier/shared'

export interface SlashTriggerMatch {
  start: number
  end: number
  query: string
}

export function detectSlashSkillTrigger(text: string, caret: number): SlashTriggerMatch | null {
  const before = text.slice(0, caret)
  const match = before.match(/(?:^|\s)\/([a-z0-9-]*)$/i)
  if (!match) return null
  const query = match[1] ?? ''
  const start = caret - query.length - 1
  return { start, end: caret, query: query.toLowerCase() }
}

export function filterSlashSkills(
  skills: readonly PromptSkillDto[],
  query: string,
): PromptSkillDto[] {
  if (!query) return [...skills]
  const q = query.toLowerCase()
  return skills
    .filter(s => s.id.includes(q) || s.name.toLowerCase().includes(q) || s.description.toLowerCase().includes(q))
    .sort((a, b) => {
      const aPre = a.id.startsWith(q) ? 0 : 1
      const bPre = b.id.startsWith(q) ? 0 : 1
      return aPre - bPre || a.id.localeCompare(b.id)
    })
}

interface SlashSkillMenuProps {
  skills: PromptSkillDto[]
  activeIndex: number
  onSelect: (skill: PromptSkillDto) => void
  onHoverIndex: (index: number) => void
}

export function SlashSkillMenu({
  skills,
  activeIndex,
  onSelect,
  onHoverIndex,
}: SlashSkillMenuProps) {
  if (skills.length === 0) return null

  return (
    <div
      role="listbox"
      aria-label="选择要调用的通用技能"
      className="mb-1.5 max-h-52 overflow-y-auto rounded-xl border border-[var(--at-border-strong)] bg-[var(--at-surface)] p-1 shadow-lg"
    >
      <div className="px-2 py-1 text-[10px] font-medium text-[var(--at-ink-muted)]">
        通用技能（输入 / 快速注入本回合）
      </div>
      {skills.map((skill, idx) => {
        const active = idx === activeIndex
        return (
          <button
            key={skill.id}
            type="button"
            role="option"
            aria-selected={active}
            onMouseDown={e => {
              e.preventDefault()
              onSelect(skill)
            }}
            onMouseEnter={() => onHoverIndex(idx)}
            className={`flex w-full items-start gap-2 rounded-lg px-2.5 py-1.5 text-left text-xs transition ${
              active
                ? 'bg-[var(--at-accent-soft)] text-[var(--at-accent)]'
                : 'text-[var(--at-ink)] hover:bg-[var(--at-hover)]'
            }`}
          >
            <Sparkles className="mt-0.5 h-3.5 w-3.5 shrink-0 opacity-80" />
            <div className="min-w-0 flex-1">
              <div className="flex items-center gap-1.5">
                <span className="font-mono font-semibold">/{skill.id}</span>
                <span className="truncate text-[11px] font-medium">{skill.name}</span>
              </div>
              {skill.description && (
                <div className="truncate text-[10px] text-[var(--at-ink-muted)]">{skill.description}</div>
              )}
            </div>
          </button>
        )
      })}
    </div>
  )
}
