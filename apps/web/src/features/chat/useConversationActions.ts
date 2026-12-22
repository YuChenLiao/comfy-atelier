import { useCallback, useRef, useState } from 'react'
import type { Dispatch, MutableRefObject, SetStateAction } from 'react'
import type {
  ApprovalMode,
  AssetItemDto,
  AtelierSseEvent,
  CompactConversationResult,
  ConversationDto,
  DirectRunResult,
  GenerationRunDto,
  InteractionResponsePayload,
  LlmProviderId,
  LlmThinkingLevel,
  MemoryProposalDto,
  MessageDto,
  PipelineRunDto,
  PublicSettings,
  RunArtifact,
  WorkbenchStatusDto,
  WorkflowListItemDto,
} from '@atelier/shared'
import { api } from '../../api/client.js'
import { streamRegenerateTurn } from '../../api/sse.js'
import {
  appendUniqueMessage,
  extractMemoryProposalFromToolResult,
  extractPipelineFromToolResult,
  upsertMemoryProposal,
  upsertPipeline,
} from './session-helpers.js'
import type { SessionNotifier } from './session-notify.js'
import type { useConversationStreams } from './useConversationStreams.js'

export interface ConversationActionsDeps {
  activeIdRef: MutableRefObject<string | null>
  isLoadingRef: MutableRefObject<boolean>
  ownTurnIdsRef: MutableRefObject<Set<string>>
  onSkillsMutatedRef: MutableRefObject<(() => void) | undefined>
  notifier?: SessionNotifier
  provider: LlmProviderId
  model: string
  thinkingLevel: LlmThinkingLevel
  streams: ReturnType<typeof useConversationStreams>
  setMessages: Dispatch<SetStateAction<MessageDto[]>>
  setConversations: Dispatch<SetStateAction<ConversationDto[]>>
  setActiveId: Dispatch<SetStateAction<string | null>>
  setRunsByPromptId: Dispatch<SetStateAction<Map<string, GenerationRunDto>>>
  setPipelines: Dispatch<SetStateAction<PipelineRunDto[]>>
  setMemoryProposals: Dispatch<SetStateAction<MemoryProposalDto[]>>
  setWorkflows: Dispatch<SetStateAction<WorkflowListItemDto[]>>
  setWorkbench: Dispatch<SetStateAction<WorkbenchStatusDto | null>>
  setSettings: Dispatch<SetStateAction<PublicSettings | null>>
  setErrorBanner: Dispatch<SetStateAction<string>>
  refreshConversations: () => Promise<void>
  refreshWorkbench: () => void
  reloadConversationSnapshot: (conversationId: string) => void
}

function sortConversations(list: ConversationDto[]): ConversationDto[] {
  return [...list].sort((a, b) => {
    const pinDiff = Number(Boolean(b.pinned)) - Number(Boolean(a.pinned))
    if (pinDiff !== 0) return pinDiff
    return new Date(b.updatedAt).getTime() - new Date(a.updatedAt).getTime()
  })
}

export function useConversationActions(deps: ConversationActionsDeps) {
  const depsRef = useRef(deps)
  depsRef.current = deps
  const [compactingId, setCompactingId] = useState<string | null>(null)
  const compactingIdRef = useRef<string | null>(null)
  const pinningIdsRef = useRef<Set<string>>(new Set())
  const approvalSeqRef = useRef(0)

  const regenerateTurn = useCallback(async (opts?: { messageId?: string; editedText?: string }): Promise<boolean> => {
    const d = depsRef.current
    const targetId = d.activeIdRef.current
    if (!targetId || d.isLoadingRef.current || d.streams.isConversationStreaming(targetId) || compactingIdRef.current === targetId) {
      return false
    }
    d.setErrorBanner('')

    let prevMessagesSnapshot: MessageDto[] | null = null
    d.setMessages(prev => {
      prevMessagesSnapshot = prev
      let idx = -1
      if (opts?.messageId) {
        idx = prev.findIndex(m => m.id === opts.messageId)
      } else {
        for (let i = prev.length - 1; i >= 0; i -= 1) {
          const m = prev[i]!
          if (m.role === 'user' && m.parts.some(p => p.type !== 'notice')) {
            idx = i
            break
          }
        }
      }
      if (idx < 0) return prev
      const sliced = prev.slice(0, idx + 1)
      if (opts?.editedText !== undefined) {
        const target = sliced[idx]!
        const preserved = target.parts.filter(p => p.type !== 'text' && p.type !== 'skill_invoke')
        const trimmed = opts.editedText.trim()
        sliced[idx] = {
          ...target,
          parts: trimmed ? [...preserved, { type: 'text', text: trimmed }] : preserved,
        }
      }
      return sliced
    })

    const ac = new AbortController()
    const clientTurnId = crypto.randomUUID()
    d.ownTurnIdsRef.current.add(clientTurnId)
    d.streams.beginStream(targetId, ac)

    let sawTurnStart = false
    let sawTurnError = false
    let keepPartialOutput = false
    try {
      await streamRegenerateTurn(
        targetId,
        {
          ...(opts?.messageId ? { messageId: opts.messageId } : {}),
          ...(opts?.editedText !== undefined ? { editedText: opts.editedText } : {}),
          provider: d.provider,
          model: d.model,
          thinkingLevel: d.thinkingLevel,
          clientTurnId,
        },
        (ev: AtelierSseEvent) => {
          const cur = depsRef.current
          const isVisible = cur.activeIdRef.current === targetId
          cur.streams.applyStreamEvent(targetId, ev)
          if (ev.type === 'turn_start') {
            sawTurnStart = true
            if (ev.userMessage && isVisible) {
              cur.setMessages(prev => prev.map(m => (m.id === ev.userMessage!.id ? ev.userMessage! : m)))
            }
          } else if (ev.type === 'run_registered' && isVisible) {
            cur.setRunsByPromptId(prev => new Map(prev).set(ev.run.promptId, ev.run))
          } else if (ev.type === 'message_committed' && isVisible) {
            cur.setMessages(prev => appendUniqueMessage(prev, ev.message))
          } else if (ev.type === 'tool_call_end' && !ev.isError) {
            if (ev.name === 'atelier_save_creative_mode') cur.onSkillsMutatedRef.current?.()
            if (ev.name === 'comfyui_workflow' || ev.name === 'comfyui_workflow_edit') {
              void api.listWorkflows().then(r => cur.setWorkflows(r.workflows)).catch(() => {})
            }
            if (isVisible) {
              const p = extractPipelineFromToolResult(ev.name, ev.result, targetId)
              if (p) cur.setPipelines(prev => upsertPipeline(prev, p))
              const mp = extractMemoryProposalFromToolResult(ev.name, ev.result, targetId)
              if (mp) cur.setMemoryProposals(prev => upsertMemoryProposal(prev, mp))
            }
          } else if (ev.type === 'interaction_required') {
            cur.notifier?.onInteractionRequired(targetId, ev.interaction)
          } else if (ev.type === 'turn_error') {
            sawTurnError = true
            if (isVisible) cur.setErrorBanner(ev.message)
          } else if (ev.type === 'turn_end') {
            if (!ac.signal.aborted && !ev.aborted && !sawTurnError) cur.notifier?.onTurnCompleted(targetId, clientTurnId)
          }
        },
        ac.signal,
      )
      if (sawTurnError && !sawTurnStart) {
        if (prevMessagesSnapshot && depsRef.current.activeIdRef.current === targetId) {
          depsRef.current.setMessages(prevMessagesSnapshot)
        }
        depsRef.current.reloadConversationSnapshot(targetId)
        return false
      }
      depsRef.current.reloadConversationSnapshot(targetId)
      return !sawTurnError
    } catch (err) {
      if (!ac.signal.aborted) {
        keepPartialOutput = sawTurnStart
        if (depsRef.current.activeIdRef.current === targetId) {
          depsRef.current.setErrorBanner(err instanceof Error ? err.message : String(err))
          if (!sawTurnStart && prevMessagesSnapshot) {
            depsRef.current.setMessages(prevMessagesSnapshot)
          }
        }
      }
      depsRef.current.reloadConversationSnapshot(targetId)
      return false
    } finally {
      depsRef.current.ownTurnIdsRef.current.delete(clientTurnId)
      depsRef.current.streams.finishStream(targetId, keepPartialOutput)
      depsRef.current.refreshWorkbench()
    }
  }, [])

  const forkConversation = useCallback(async (upToMessageId: string): Promise<ConversationDto | null> => {
    const d = depsRef.current
    const sourceId = d.activeIdRef.current
    if (!sourceId || d.isLoadingRef.current || d.streams.isConversationStreaming(sourceId) || compactingIdRef.current === sourceId) {
      return null
    }
    d.setErrorBanner('')
    try {
      const forked = await api.forkConversation(sourceId, { upToMessageId })
      depsRef.current.setConversations(prev => sortConversations([forked, ...prev]))
      if (depsRef.current.activeIdRef.current === sourceId) {
        depsRef.current.setActiveId(forked.id)
      }
      return forked
    } catch (err) {
      if (depsRef.current.activeIdRef.current === sourceId) {
        depsRef.current.setErrorBanner(`创建分支失败：${err instanceof Error ? err.message : String(err)}`)
      }
      return null
    }
  }, [])

  const compactConversation = useCallback(async (): Promise<CompactConversationResult | null> => {
    const d = depsRef.current
    const targetId = d.activeIdRef.current
    if (!targetId || compactingIdRef.current !== null || d.isLoadingRef.current || d.streams.isConversationStreaming(targetId)) {
      return null
    }
    compactingIdRef.current = targetId
    setCompactingId(targetId)
    d.setErrorBanner('')
    try {
      const res = await api.compactConversation(targetId)
      depsRef.current.setConversations(prev => prev.map(c => (c.id === targetId ? res.conversation : c)))
      if (!res.compacted && res.reason && depsRef.current.activeIdRef.current === targetId) {
        depsRef.current.setErrorBanner(res.reason)
      }
      return res
    } catch (err) {
      if (depsRef.current.activeIdRef.current === targetId) {
        depsRef.current.setErrorBanner(`压缩上下文失败：${err instanceof Error ? err.message : String(err)}`)
      }
      return null
    } finally {
      compactingIdRef.current = null
      setCompactingId(null)
    }
  }, [])

  const handleDirectRunSubmitted = useCallback((res: DirectRunResult): void => {
    const d = depsRef.current
    d.setErrorBanner(res.partialError ? `部分直出任务失败：${res.partialError}` : '')
    if (res.createdConversation) {
      d.setActiveId(res.conversationId)
      void d.refreshConversations()
    } else if (d.activeIdRef.current === res.conversationId) {
      d.setRunsByPromptId(prev => {
        const next = new Map(prev)
        for (const r of res.runs) next.set(r.promptId, r)
        return next
      })
    }
    void api.getWorkbenchStatus().then(d.setWorkbench).catch(() => {})
  }, [])

  const rerunRun = useCallback((artifact: RunArtifact, promptId: string): void => {
    void (async () => {
      const d = depsRef.current
      try {
        d.setErrorBanner('')
        const nextRun = await api.rerunRun(promptId, artifact.path)
        depsRef.current.setRunsByPromptId(prev => new Map(prev).set(nextRun.promptId, nextRun))
        void api.getWorkbenchStatus().then(depsRef.current.setWorkbench).catch(() => {})
      } catch (err) {
        depsRef.current.setErrorBanner(`重跑失败：${err instanceof Error ? err.message : String(err)}`)
      }
    })()
  }, [])

  const rerunAsset = useCallback((asset: AssetItemDto): void => {
    void (async () => {
      const d = depsRef.current
      try {
        d.setErrorBanner('')
        const res = await api.rerunAsset(asset.id, d.activeIdRef.current ?? undefined)
        if (res.createdConversation) {
          await depsRef.current.refreshConversations()
          depsRef.current.setActiveId(res.conversationId)
        } else if (depsRef.current.activeIdRef.current === res.conversationId) {
          depsRef.current.setRunsByPromptId(prev => new Map(prev).set(res.run.promptId, res.run))
        }
        void api.getWorkbenchStatus().then(depsRef.current.setWorkbench).catch(() => {})
      } catch (err) {
        depsRef.current.setErrorBanner(`资产重跑失败：${err instanceof Error ? err.message : String(err)}`)
      }
    })()
  }, [])

  const renameConversation = useCallback(async (id: string, title: string): Promise<boolean> => {
    const trimmed = title.trim().slice(0, 120)
    if (!trimmed) return false
    const d = depsRef.current
    try {
      d.setErrorBanner('')
      const updated = await api.updateConversation(id, { title: trimmed })
      depsRef.current.setConversations(prev =>
        prev.map(c => (c.id === id ? updated : c)),
      )
      return true
    } catch (err) {
      depsRef.current.setErrorBanner(`重命名会话失败：${err instanceof Error ? err.message : String(err)}`)
      return false
    }
  }, [])

  const togglePinConversation = useCallback(async (id: string, pinned: boolean): Promise<void> => {
    if (pinningIdsRef.current.has(id)) return
    pinningIdsRef.current.add(id)
    const d = depsRef.current
    try {
      d.setErrorBanner('')
      const updated = await api.updateConversation(id, { pinned })
      depsRef.current.setConversations(prev => sortConversations(prev.map(c => (c.id === id ? updated : c))))
    } catch (err) {
      depsRef.current.setErrorBanner(`更新置顶状态失败：${err instanceof Error ? err.message : String(err)}`)
    } finally {
      pinningIdsRef.current.delete(id)
    }
  }, [])

  const respondInteraction = useCallback(async (
    interactionId: string,
    payload: InteractionResponsePayload,
    conversationId?: string,
  ): Promise<boolean> => {
    const targetId = conversationId || depsRef.current.activeIdRef.current
    if (!targetId) return false
    try {
      if (depsRef.current.activeIdRef.current === targetId) depsRef.current.setErrorBanner('')
      await api.respondInteraction(targetId, interactionId, payload)
      depsRef.current.streams.clearPendingInteraction(targetId, interactionId)
      return true
    } catch (err) {
      if (depsRef.current.activeIdRef.current === targetId) {
        depsRef.current.setErrorBanner(`提交交互响应失败：${err instanceof Error ? err.message : String(err)}`)
      }
      return false
    }
  }, [])

  const updateApprovalMode = useCallback(async (approvalMode: ApprovalMode): Promise<void> => {
    const seq = ++approvalSeqRef.current
    let previousMode: ApprovalMode | undefined
    depsRef.current.setSettings(prev => {
      if (!prev) return prev
      previousMode = prev.approvalMode
      return { ...prev, approvalMode }
    })
    try {
      depsRef.current.setErrorBanner('')
      const next = await api.updateSettings({ approvalMode })
      if (seq === approvalSeqRef.current) {
        depsRef.current.setSettings(next)
      }
    } catch (err) {
      if (seq === approvalSeqRef.current) {
        depsRef.current.setSettings(prev => (prev ? { ...prev, approvalMode: previousMode ?? 'expensive_only' } : prev))
        depsRef.current.setErrorBanner(`更新审批模式失败：${err instanceof Error ? err.message : String(err)}`)
      }
    }
  }, [])

  return {
    compactingId,
    regenerateTurn,
    forkConversation,
    compactConversation,
    renameConversation,
    togglePinConversation,
    respondInteraction,
    updateApprovalMode,
    handleDirectRunSubmitted,
    rerunRun,
    rerunAsset,
  }
}
