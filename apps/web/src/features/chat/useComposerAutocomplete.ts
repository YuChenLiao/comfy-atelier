import { useRef, useState } from 'react'
import type { KeyboardEvent, RefObject } from 'react'
import type { AssetItemDto, PromptSkillDto } from '@atelier/shared'
import type { MaterialRefSelection } from '../materials/index.js'
import { detectSlashSkillTrigger, filterSlashSkills } from '../prompts/index.js'
import type { SlashTriggerMatch } from '../prompts/index.js'
import { detectMentionTrigger } from './mention-trigger.js'
import type { MentionCandidate, MentionCategory, MentionTriggerMatch } from './mention-trigger.js'
import { MENTION_LISTBOX_ID, mentionOptionId, useMentionCandidates } from './MentionMenu.js'

export type MentionAttachStatus = 'added' | 'duplicate' | 'limit'

interface UseComposerAutocompleteArgs {
  text: string
  setText: (next: string) => void
  textareaRef: RefObject<HTMLTextAreaElement | null>
  slashSkills: PromptSkillDto[]
  onAddAsset: (asset: AssetItemDto) => MentionAttachStatus
  onAddMaterial: (selection: MaterialRefSelection) => MentionAttachStatus
}

function restoreCaret(ref: RefObject<HTMLTextAreaElement | null>, caret: number): void {
  requestAnimationFrame(() => {
    ref.current?.focus()
    ref.current?.setSelectionRange(caret, caret)
  })
}

export function useComposerAutocomplete({
  text,
  setText,
  textareaRef,
  slashSkills,
  onAddAsset,
  onAddMaterial,
}: UseComposerAutocompleteArgs) {
  const [slashMatch, setSlashMatch] = useState<SlashTriggerMatch | null>(null)
  const [slashIndex, setSlashIndex] = useState(0)
  const [mentionMatch, setMentionMatch] = useState<MentionTriggerMatch | null>(null)
  const [mentionCategoryOverride, setMentionCategoryOverride] = useState<MentionCategory | null>(null)
  const [mentionIndex, setMentionIndex] = useState(0)
  const prevMentionCategoryRef = useRef<MentionCategory | null>(null)

  const activeMentionCategory: MentionCategory = mentionCategoryOverride ?? mentionMatch?.category ?? 'all'
  const mentionState = useMentionCandidates(mentionMatch, activeMentionCategory)

  const slashCandidates = slashMatch && slashSkills.length > 0
    ? filterSlashSkills(slashSkills, slashMatch.query)
    : []

  const syncTriggers = (val: string, caret: number): void => {
    const nextMention = detectMentionTrigger(val, caret)
    if (nextMention) {
      setSlashMatch(null)
      if (prevMentionCategoryRef.current !== nextMention.category) {
        setMentionCategoryOverride(null)
        prevMentionCategoryRef.current = nextMention.category
      }
      setMentionMatch(nextMention)
      setMentionIndex(0)
      return
    }
    prevMentionCategoryRef.current = null
    setMentionMatch(null)
    setMentionCategoryOverride(null)
    const nextSlash = detectSlashSkillTrigger(val, caret)
    setSlashMatch(nextSlash)
    setSlashIndex(0)
  }

  const closeAll = (): void => {
    prevMentionCategoryRef.current = null
    setSlashMatch(null)
    setMentionMatch(null)
    setMentionCategoryOverride(null)
  }

  const applySlashSkill = (skill: PromptSkillDto): void => {
    if (!slashMatch) return
    const nextText = `${text.slice(0, slashMatch.start)}/${skill.id} ${text.slice(slashMatch.end)}`
    setText(nextText)
    setSlashMatch(null)
    setSlashIndex(0)
    restoreCaret(textareaRef, slashMatch.start + skill.id.length + 2)
  }

  const applyMentionCandidate = (item: MentionCandidate): void => {
    if (!mentionMatch) return
    const before = text.slice(0, mentionMatch.start)
    const after = text.slice(mentionMatch.end)

    if (item.kind === 'workflow') {
      const trailingSpace = after.startsWith(' ') ? '' : ' '
      const cleanBefore = before.trim() === '' ? '' : before
      const snippet = cleanBefore === ''
        ? `请使用工作流 ${item.workflow.workflowId}${trailingSpace}`
        : `工作流 ${item.workflow.workflowId}${trailingSpace}`
      const nextText = `${cleanBefore}${snippet}${after}`
      setText(nextText)
      prevMentionCategoryRef.current = null
      setMentionMatch(null)
      setMentionCategoryOverride(null)
      setMentionIndex(0)
      restoreCaret(textareaRef, cleanBefore.length + snippet.length)
      return
    }

    const status = item.kind === 'asset' ? onAddAsset(item.asset) : onAddMaterial(item.selection)
    if (status === 'limit') {
      // Keep @token intact when attachment limit is hit
      closeAll()
      return
    }
    const cleanedBefore = before.endsWith(' ') && after.startsWith(' ') ? before.slice(0, -1) : before
    const nextText = `${cleanedBefore}${after}`
    setText(nextText)
    prevMentionCategoryRef.current = null
    setMentionMatch(null)
    setMentionCategoryOverride(null)
    setMentionIndex(0)
    restoreCaret(textareaRef, cleanedBefore.length)
  }

  const handleKeyDown = (e: KeyboardEvent<HTMLTextAreaElement>): boolean => {
    if (mentionMatch) {
      const len = mentionState.candidates.length
      if (e.key === 'ArrowDown') {
        if (len > 0) {
          e.preventDefault()
          setMentionIndex(prev => (prev + 1) % len)
          return true
        }
        return false
      }
      if (e.key === 'ArrowUp') {
        if (len > 0) {
          e.preventDefault()
          setMentionIndex(prev => (prev - 1 + len) % len)
          return true
        }
        return false
      }
      if (e.key === 'Enter' && !e.shiftKey) {
        // Always prevent accidental chat submission while mention popup is open
        e.preventDefault()
        if (len > 0) {
          const picked = mentionState.candidates[Math.min(mentionIndex, len - 1)]
          if (picked) applyMentionCandidate(picked)
        }
        return true
      }
      if (e.key === 'Tab') {
        if (len > 0 || mentionState.loading) {
          e.preventDefault()
          if (len > 0) {
            const picked = mentionState.candidates[Math.min(mentionIndex, len - 1)]
            if (picked) applyMentionCandidate(picked)
          }
          return true
        }
      }
      if (e.key === 'Escape') {
        e.preventDefault()
        closeAll()
        return true
      }
    }

    if (slashCandidates.length > 0) {
      if (e.key === 'ArrowDown') {
        e.preventDefault()
        setSlashIndex(prev => (prev + 1) % slashCandidates.length)
        return true
      }
      if (e.key === 'ArrowUp') {
        e.preventDefault()
        setSlashIndex(prev => (prev - 1 + slashCandidates.length) % slashCandidates.length)
        return true
      }
      if (e.key === 'Enter' || e.key === 'Tab') {
        e.preventDefault()
        const picked = slashCandidates[Math.min(slashIndex, slashCandidates.length - 1)]
        if (picked) applySlashSkill(picked)
        return true
      }
      if (e.key === 'Escape') {
        e.preventDefault()
        setSlashMatch(null)
        return true
      }
    }

    return false
  }

  const safeMentionIndex = mentionState.candidates.length === 0
    ? 0
    : Math.min(mentionIndex, mentionState.candidates.length - 1)

  return {
    slashCandidates,
    slashIndex,
    setSlashIndex,
    applySlashSkill,
    mentionOpen: mentionMatch !== null,
    mentionCategory: activeMentionCategory,
    setMentionCategory: (cat: MentionCategory) => {
      setMentionCategoryOverride(cat)
      setMentionIndex(0)
    },
    mentionCandidates: mentionState.candidates,
    mentionLoading: mentionState.loading,
    mentionError: mentionState.error,
    mentionIndex: safeMentionIndex,
    setMentionIndex,
    mentionListboxId: MENTION_LISTBOX_ID,
    mentionActiveDescendant: mentionMatch && mentionState.candidates.length > 0
      ? mentionOptionId(safeMentionIndex)
      : undefined,
    applyMentionCandidate,
    syncTriggers,
    closeAll,
    handleKeyDown,
  }
}
