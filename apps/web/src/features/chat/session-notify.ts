import type { PendingInteractionDto, RunStatusDto } from '@atelier/shared'

export interface SessionNotifyEvent {
  title: string
  body?: string
  tag: string
  conversationId?: string
}

const MAX_DEDUPE_KEYS = 200

export function createSessionNotifier(
  onNotifyRef: { current?: (event: SessionNotifyEvent) => void },
) {
  const seen = new Set<string>()
  const remember = (tag: string): boolean => {
    if (seen.has(tag)) return false
    seen.add(tag)
    if (seen.size > MAX_DEDUPE_KEYS) {
      const oldest = seen.values().next().value
      if (oldest) seen.delete(oldest)
    }
    return true
  }

  const emit = (ev: SessionNotifyEvent): void => {
    if (!remember(ev.tag)) return
    onNotifyRef.current?.(ev)
  }

  return {
    seedSeen: (tags: readonly string[]): void => {
      for (const tag of tags) remember(tag)
    },
    onRunSettled: (run: RunStatusDto, conversationId?: string): void => {
      if (run.state !== 'done' && run.state !== 'failed') return
      const label = run.workflowId || 'ComfyUI 生图'
      const errMsg = typeof run.error === 'string' ? run.error : run.error?.message
      emit({
        tag: `run:${run.promptId}:${run.state}`,
        title: run.state === 'done' ? '生图任务已完成' : '生图任务执行失败',
        body: run.state === 'done' ? `${label} 已完成出图` : (errMsg || `${label} 执行失败`),
        ...(conversationId ? { conversationId } : {}),
      })
    },
    onInteractionRequired: (conversationId: string, interaction: PendingInteractionDto | null): void => {
      if (!interaction) return
      const body = interaction.kind === 'tool_approval'
        ? (interaction.summary || interaction.toolName || '请切回画室确认工具调用')
        : (interaction.title || '请切回画室回答助手提问')
      emit({
        tag: `interaction:${interaction.id}`,
        title: interaction.kind === 'tool_approval' ? '需要你的审批确认' : '画室助手正在等待你回复',
        body,
        conversationId,
      })
    },
    onTurnCompleted: (conversationId: string, turnKey: string): void => {
      emit({
        tag: `turn:${conversationId}:${turnKey}`,
        title: '画室回复已完成',
        body: '当前对话回合已生成完毕，点击返回查看',
        conversationId,
      })
    },
  }
}

export type SessionNotifier = ReturnType<typeof createSessionNotifier>
