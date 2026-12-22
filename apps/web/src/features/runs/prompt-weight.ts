import type { KeyboardEvent } from 'react'

export interface PromptWeightResult {
  text: string
  selectionStart: number
  selectionEnd: number
}

const WEIGHT_SUFFIX_RE = /:(-?\d+(?:\.\d+)?)$/

function clampWeight(raw: number): number {
  return Math.round(Math.min(2.0, Math.max(0.1, raw)) * 10) / 10
}

function isEscaped(text: string, index: number): boolean {
  let slashes = 0
  let i = index - 1
  while (i >= 0 && text[i] === '\\') {
    slashes += 1
    i -= 1
  }
  return slashes % 2 === 1
}

/** Returns true iff text starts with unescaped '(' whose matching ')' is at the very last character. */
function isSingleWrappedParen(text: string): boolean {
  if (text.length < 2 || text[0] !== '(' || text[text.length - 1] !== ')') return false
  if (isEscaped(text, text.length - 1)) return false
  let depth = 0
  for (let i = 0; i < text.length; i += 1) {
    const ch = text[i]
    if (ch === '\\') {
      i += 1
      continue
    }
    if (ch === '(') depth += 1
    else if (ch === ')') {
      depth -= 1
      if (depth === 0 && i < text.length - 1) return false
      if (depth < 0) return false
    }
  }
  return depth === 0
}

function expandToToken(text: string, pos: number): [number, number] {
  let start = pos
  let parenBalance = 0
  while (start > 0) {
    const prevIdx = start - 1
    const ch = text[prevIdx]!
    if (ch === '\n') break
    if ((ch === ',' || ch === '，') && parenBalance <= 0) break
    if (ch === ')' && !isEscaped(text, prevIdx)) parenBalance += 1
    else if (ch === '(' && !isEscaped(text, prevIdx)) {
      if (parenBalance > 0) parenBalance -= 1
      else {
        // Cursor is inside an unclosed '('; include it and continue looking for matching ')' forward
        start = prevIdx
        continue
      }
    }
    start -= 1
  }

  let end = pos
  let openDepth = 0
  for (let i = start; i < pos; i += 1) {
    const ch = text[i]
    if (ch === '\\') { i += 1; continue }
    if (ch === '(') openDepth += 1
    else if (ch === ')' && openDepth > 0) openDepth -= 1
  }

  while (end < text.length) {
    const ch = text[end]!
    if (ch === '\n') break
    if ((ch === ',' || ch === '，') && openDepth <= 0) break
    if (ch === '(' && !isEscaped(text, end)) openDepth += 1
    else if (ch === ')' && !isEscaped(text, end) && openDepth > 0) openDepth -= 1
    end += 1
  }

  while (start < end && /\s/.test(text[start]!)) start += 1
  while (end > start && /\s/.test(text[end - 1]!)) end -= 1
  return [start, end]
}

export function adjustPromptWeight(
  text: string,
  selectionStart: number,
  selectionEnd: number,
  delta: number,
): PromptWeightResult {
  let start = Math.max(0, Math.min(selectionStart, text.length))
  let end = Math.max(start, Math.min(selectionEnd, text.length))

  if (start === end) {
    ;[start, end] = expandToToken(text, start)
  } else {
    while (start < end && /\s/.test(text[start]!)) start += 1
    while (end > start && /\s/.test(text[end - 1]!)) end -= 1
  }
  if (start >= end) {
    return { text, selectionStart, selectionEnd }
  }

  // If the user selected only the inner part of `(tag:1.2)` or `(tag)`, include unescaped surrounding parens.
  if (start > 0 && text[start - 1] === '(' && !isEscaped(text, start - 1)) {
    const rest = text.slice(end)
    const weightTail = /^:-?\d+(?:\.\d+)?\)/.exec(rest)
    if (weightTail) {
      start -= 1
      end += weightTail[0].length
    } else if (rest.startsWith(')') && !isEscaped(text, end)) {
      start -= 1
      end += 1
    }
  }

  const selected = text.slice(start, end)
  let inner = selected
  let currentWeight = 1.0

  if (isSingleWrappedParen(selected)) {
    const content = selected.slice(1, -1)
    const wMatch = WEIGHT_SUFFIX_RE.exec(content)
    if (wMatch) {
      inner = content.slice(0, wMatch.index).trim()
      const parsed = Number.parseFloat(wMatch[1]!)
      currentWeight = Number.isFinite(parsed) ? parsed : 1.0
    } else {
      inner = content.trim()
      currentWeight = 1.1
    }
  }
  if (!inner) return { text, selectionStart, selectionEnd }

  const nextWeight = clampWeight(currentWeight + delta)
  const replacement = nextWeight === 1.0 ? inner : `(${inner}:${nextWeight.toFixed(1)})`
  const nextText = `${text.slice(0, start)}${replacement}${text.slice(end)}`
  return {
    text: nextText,
    selectionStart: start,
    selectionEnd: start + replacement.length,
  }
}

export function handlePromptWeightKeyDown(
  e: KeyboardEvent<HTMLTextAreaElement>,
  currentText: string,
  onApply: (nextText: string) => void,
): void {
  if (!(e.ctrlKey || e.metaKey) || e.shiftKey || e.altKey) return
  if (e.key !== 'ArrowUp' && e.key !== 'ArrowDown') return
  const el = e.currentTarget
  const delta = e.key === 'ArrowUp' ? 0.1 : -0.1
  const res = adjustPromptWeight(currentText, el.selectionStart ?? 0, el.selectionEnd ?? 0, delta)
  e.preventDefault()
  if (res.text !== currentText) {
    onApply(res.text)
  }
  requestAnimationFrame(() => {
    el.focus()
    el.setSelectionRange(res.selectionStart, res.selectionEnd)
  })
}
