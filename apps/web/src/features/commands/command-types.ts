export type CommandGroup = 'actions' | 'panels' | 'settings' | 'conversations' | 'workflows'

export interface PaletteCommand {
  id: string
  group: CommandGroup
  label: string
  description?: string
  keywords?: string[]
  shortcut?: string
  badge?: string
  disabled?: boolean
  secondaryAction?: {
    label: string
    onSelect: () => void
  }
  onSelect: () => void
}

export const COMMAND_GROUP_LABELS: Record<CommandGroup, string> = {
  actions: '快捷动作',
  panels: '工作台面板',
  settings: '设置直达',
  conversations: '会话跳转',
  workflows: '工作流',
}

export const COMMAND_GROUP_ORDER: CommandGroup[] = [
  'actions',
  'panels',
  'settings',
  'conversations',
  'workflows',
]

export function filterPaletteCommands(
  commands: readonly PaletteCommand[],
  rawQuery: string,
): PaletteCommand[] {
  const q = rawQuery.trim().toLowerCase()
  if (!q) return [...commands]
  const scored: Array<{ cmd: PaletteCommand; score: number }> = []
  for (const cmd of commands) {
    const labelLower = cmd.label.toLowerCase()
    const descLower = (cmd.description ?? '').toLowerCase()
    const badgeLower = (cmd.badge ?? '').toLowerCase()
    const kwLower = (cmd.keywords ?? []).join(' ').toLowerCase()
    if (
      !labelLower.includes(q)
      && !descLower.includes(q)
      && !badgeLower.includes(q)
      && !kwLower.includes(q)
    ) {
      continue
    }
    let score = 3
    if (labelLower.startsWith(q)) score = 0
    else if (labelLower.includes(q)) score = 1
    else if (kwLower.includes(q) || badgeLower.includes(q)) score = 2
    scored.push({ cmd, score })
  }
  scored.sort((a, b) => a.score - b.score)
  return scored.map(s => s.cmd)
}
