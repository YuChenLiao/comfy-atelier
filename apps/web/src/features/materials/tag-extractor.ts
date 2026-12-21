const QUALITY_STOPWORDS = new Set([
  'masterpiece',
  'best quality',
  'high quality',
  'amazing quality',
  'very aesthetic',
  'absurdres',
  'highres',
  'newest',
  'recent',
  'latest',
  'ultra detailed',
  'extremely detailed',
  'intricate details',
  'highly detailed',
  '8k',
  '4k',
  'uhd',
  'raw photo',
  'photorealistic',
  'score 9',
  'score 8 up',
  'score 7 up',
  'score 6 up',
  'source anime',
  'rating safe',
  'safe',
])

const SCORE_TAG_RE = /^score[_\s]\d+(?:[_\s]up)?$/i

function cleanSingleTag(raw: string): string {
  // Remove LoRA/LyCORIS/embedding angle-bracket blocks like <lora:foo:0.8>
  let s = raw.replace(/<[^>]+>/g, ' ')
  // Strip escaped backslashes and outer weight parens/brackets like \(vocaloid\) or (white hair:1.2)
  s = s.replace(/[\\()[\]{}]/g, ' ')
  // Strip trailing numeric weight like ":1.2" or ": 0.85"
  s = s.replace(/:\s*-?\d+(?:\.\d+)?\b/g, ' ')
  // Collapse whitespace & underscores
  s = s.replace(/_/g, ' ').replace(/\s+/g, ' ').trim()
  return s
}

/**
 * Extract clean, deduplicated tags from a ComfyUI positive prompt for OC / personal material pre-fill.
 * Strips `<lora:...>`, emphasis brackets, weights, quality stopwords, and overly long prose clauses.
 */
export function extractSmartTagsFromPrompt(
  prompt: string | null | undefined,
  opts?: { workflowId?: string; maxTags?: number },
): string[] {
  const maxTags = opts?.maxTags ?? 10
  const result: string[] = []
  const seen = new Set<string>()

  const pushTag = (raw: string): void => {
    const cleaned = cleanSingleTag(raw)
    if (!cleaned || cleaned.length < 2 || cleaned.length > 36) return
    const key = cleaned.toLowerCase()
    if (QUALITY_STOPWORDS.has(key) || SCORE_TAG_RE.test(key)) return
    if (seen.has(key)) return
    seen.add(key)
    result.push(cleaned)
  }

  const workflowId = opts?.workflowId?.trim() || ''
  const promptLimit = workflowId ? Math.max(0, maxTags - 1) : maxTags

  if (prompt) {
    // Strip angle-bracket tags before splitting on commas/newlines
    const stripped = prompt.replace(/<[^>]+>/g, ',')
    for (const part of stripped.split(/[,，\n;；]+/)) {
      if (result.length >= promptLimit) break
      pushTag(part)
    }
  }

  if (workflowId && result.length < maxTags && !seen.has(workflowId.toLowerCase())) {
    result.push(workflowId)
  }

  return result
}
