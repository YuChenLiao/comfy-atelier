import type { PromptSkillDto, SkillInvokePart } from '@atelier/shared'
import { buildSystemPrompt } from './core-system-prompt.js'
import type { ConversationModeSnapshot } from '../database/schema.js'
import { MAX_SLASH_SKILLS_PER_TURN } from './builtin-catalog.js'
import { formatReferencesIndex } from './skill-bundle.js'

const FENCED_CODE_RE = /```[\s\S]*?```/g
const SLASH_SKILL_RE = /(?:^|[\s(（[【,，;；:：、])\/([a-z0-9][a-z0-9-]{0,47})(?=$|[\s,，.。;；:：!！?？、)）\]】]|[\u4e00-\u9fff])/g

export const CHINESE_THINKING_ANCHOR = [
  '## 语言与思考链约束（强制）',
  '- **内部思考与推理过程（thinking / reasoning / thought summaries）和最终回复，全程必须使用简体中文表达**，严禁在思考链中使用英文段落或中英混杂的英文思考句式。',
  '- 仅工具名称（如 `comfyui_run`）、JSON 参数键名、文件路径、以及写入生图提示词槽位的 Danbooru 标签或英文画面提示词保留英文；对这些内容的分析、取舍、排错与规划必须用简体中文书写。',
  '- Always conduct and write your internal reasoning, thoughts, and thought summaries strictly in Simplified Chinese (简体中文).',
].join('\n')

export function assembleFourLayerSystemPrompt(opts: {
  systemPromptL1: string
  generalSkills: readonly PromptSkillDto[]
  mode: ConversationModeSnapshot
  enforceChineseThinking?: boolean
}): string {
  const sections: string[] = [buildSystemPrompt()]

  const l1 = opts.systemPromptL1.trim()
  if (l1 !== '') {
    sections.push([
      '## 用户自定义画室系统提示词（L1）',
      '（以下偏好适用于最终回复与内部思考规划，可覆写上文沟通风格与创作倾向，但严禁违背 L0 中的异步提交、安全路径与后台简评护栏）',
      l1,
    ].join('\n'))
  }

  const sortedGeneral = [...opts.generalSkills].sort((a, b) => a.id.localeCompare(b.id))
  const pinned = sortedGeneral.filter(s => s.activation === 'pinned')
  const onDemand = sortedGeneral.filter(s => s.activation === 'on_demand')

  if (pinned.length > 0 || onDemand.length > 0) {
    const l2Lines: string[] = ['## 通用创作技能（L2）']
    for (const s of pinned) {
      const refIdx = formatReferencesIndex(s.id, s.references)
      l2Lines.push(
        refIdx
          ? `### [${s.id}] ${s.name}\n${s.body}\n\n${refIdx}`
          : `### [${s.id}] ${s.name}\n${s.body}`,
      )
    }
    if (onDemand.length > 0) {
      l2Lines.push('### 按需可用技能目录（匹配场景时调用 `atelier_read_skill(skillId)` 获取完整正文；若用户消息已附带对应 `<skill_content>` 则无需重复读取）')
      for (const s of onDemand) {
        const refTag = s.references.length > 0 ? `（含 ${s.references.length} 篇参考文档）` : ''
        l2Lines.push(`- \`${s.id}\` (${s.name}): ${s.description || '通用创作技能'}${refTag}`)
      }
    }
    sections.push(l2Lines.join('\n\n'))
  }

  if (opts.mode.body.trim() !== '') {
    const modeRefIdx = formatReferencesIndex(opts.mode.id, opts.mode.references)
    sections.push([
      `## 当前创作模式：${opts.mode.name}（L3 · ${opts.mode.id}）`,
      opts.mode.body.trim(),
      ...(modeRefIdx ? ['', modeRefIdx] : []),
    ].join('\n'))
  }

  if (opts.enforceChineseThinking !== false) {
    sections.push(CHINESE_THINKING_ANCHOR)
  }

  return sections.join('\n\n')
}

export function resolveSlashSkillsFromList(
  text: string,
  generalSkills: readonly PromptSkillDto[],
): SkillInvokePart[] {
  if (!text || !text.includes('/')) return []
  const stripped = text.replace(FENCED_CODE_RE, ' ')
  const enabledGeneral = generalSkills.filter(s => s.activation === 'on_demand' || s.activation === 'pinned')
  if (enabledGeneral.length === 0) return []
  const byId = new Map(enabledGeneral.map(s => [s.id, s]))

  const seen = new Set<string>()
  const parts: SkillInvokePart[] = []
  SLASH_SKILL_RE.lastIndex = 0
  let match: RegExpExecArray | null
  while ((match = SLASH_SKILL_RE.exec(stripped)) !== null) {
    const slug = match[1]
    if (!slug || seen.has(slug)) continue
    const found = byId.get(slug)
    if (!found) continue
    seen.add(slug)
    const refIdx = formatReferencesIndex(found.id, found.references)
    parts.push({
      type: 'skill_invoke',
      skillId: found.id,
      name: found.name,
      body: refIdx ? `${found.body}\n\n${refIdx}` : found.body,
    })
    if (parts.length >= MAX_SLASH_SKILLS_PER_TURN) break
  }
  return parts
}
