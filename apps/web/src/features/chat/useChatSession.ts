import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import type {
  AdvancePipelineInput, ApproveMemoryProposalInput, AssetItemDto, ConversationDto, GenerationRunDto,
  LlmProviderId, LlmThinkingLevel, MemoryProposalDto, MessageDto, ModelInfo, PipelineRunDto,
  PublicSettings, RegionEditInput, WorkbenchStatusDto, WorkflowListItemDto,
} from '@atelier/shared'
import { api } from '../../api/client.js'
import { streamChatTurn } from '../../api/sse.js'
import type { AttachedMedia, MaterialRefPayload } from './Composer.js'
import {
  appendUniqueMessage, extractMemoryProposalFromToolResult, extractPipelineFromToolResult,
  mergeRunStatus, upsertMemoryProposal, upsertPipeline,
} from './session-helpers.js'
import { createSessionNotifier } from './session-notify.js'
import type { SessionNotifier, SessionNotifyEvent } from './session-notify.js'
import { useConversationActions } from './useConversationActions.js'
import { useConversationEvents } from './useConversationEvents.js'
import { useConversationStreams } from './useConversationStreams.js'

export function useChatSession(opts?: {
  onSkillsMutated?: () => void
  onMemoryApplied?: (proposal: MemoryProposalDto) => void
  onNotify?: (event: SessionNotifyEvent) => void
}) {
  const onSkillsMutatedRef = useRef(opts?.onSkillsMutated)
  onSkillsMutatedRef.current = opts?.onSkillsMutated
  const onMemoryAppliedRef = useRef(opts?.onMemoryApplied)
  onMemoryAppliedRef.current = opts?.onMemoryApplied
  const onNotifyRef = useRef(opts?.onNotify)
  onNotifyRef.current = opts?.onNotify
  const notifier = useMemo(() => createSessionNotifier(onNotifyRef), [])
  const [settings, setSettings] = useState<PublicSettings | null>(null)
  const [workbench, setWorkbench] = useState<WorkbenchStatusDto | null>(null)
  const [models, setModels] = useState<ModelInfo[]>([])
  const [conversations, setConversations] = useState<ConversationDto[]>([])
  const [activeId, setActiveId] = useState<string | null>(null)
  const [messages, setMessages] = useState<MessageDto[]>([])
  const [runsByPromptId, setRunsByPromptId] = useState<Map<string, GenerationRunDto>>(new Map())
  const [pipelines, setPipelines] = useState<PipelineRunDto[]>([])
  const [memoryProposals, setMemoryProposals] = useState<MemoryProposalDto[]>([])
  const [jobsVersion, setJobsVersion] = useState(0)
  const [workflows, setWorkflows] = useState<WorkflowListItemDto[]>([])
  const [latestAsset, setLatestAsset] = useState<AssetItemDto | null>(null)

  const [provider, setProvider] = useState<LlmProviderId>('deepseek')
  const [model, setModel] = useState('deepseek-chat')
  const [thinkingLevel, setThinkingLevel] = useState<LlmThinkingLevel>('auto')
  const [isLoadingConversation, setIsLoadingConversation] = useState(false)
  const [errorBanner, setErrorBanner] = useState('')

  const activeIdRef = useRef<string | null>(null)
  const providerRef = useRef<LlmProviderId>('deepseek')
  const conversationsRef = useRef<ConversationDto[]>([])
  const loadSeqRef = useRef(0)
  const thinkingSeqRef = useRef(0)
  const skipNextLoadIdRef = useRef<string | null>(null)
  const isLoadingRef = useRef(false)
  const ownTurnIdsRef = useRef<Set<string>>(new Set())
  const remoteTurnErrorsRef = useRef<Set<string>>(new Set())
  const appliedProposalIdsRef = useRef<Set<string>>(new Set())

  const streams = useConversationStreams(activeId)
  const streamsRef = useRef(streams)
  streamsRef.current = streams
  const isBusy = streams.isStreaming || isLoadingConversation

  activeIdRef.current = activeId
  providerRef.current = provider
  conversationsRef.current = conversations
  isLoadingRef.current = isLoadingConversation

  const refreshModels = useCallback(async () => {
    const res = await api.listModels().catch(() => ({ models: [] }))
    setModels(res.models)
    if (res.models.length > 0) setModel(prev => prev || res.models.find(m => m.provider === providerRef.current)?.id || '')
  }, [])
  const refreshConversations = useCallback(async () => { const convList = await api.listConversations().catch(() => null); if (convList) setConversations(convList.conversations) }, [])
  const refreshWorkbench = useCallback(() => {
    void api.getWorkbenchStatus().then(setWorkbench).catch(() => {})
    void api.listWorkflows().then(r => setWorkflows(r.workflows)).catch(() => {})
  }, [])

  useEffect(() => {
    void (async () => {
      try {
        const [cfg, convList, wb] = await Promise.all([
          api.getSettings(),
          api.listConversations(),
          api.getWorkbenchStatus().catch(() => null),
        ])
        setSettings(cfg)
        setProvider(cfg.defaultProvider)
        setModel(cfg.defaultModel)
        setThinkingLevel(cfg.defaultThinkingLevel ?? 'auto')
        setConversations(convList.conversations)
        setWorkbench(wb)
        void api.listWorkflows().then(r => setWorkflows(r.workflows)).catch(() => {})
        if (convList.conversations.length > 0) setActiveId(convList.conversations[0]!.id)
        await refreshModels()
      } catch (err) {
        setErrorBanner(`连接后端服务失败：${err instanceof Error ? err.message : String(err)}`)
      }
    })()
  }, [refreshModels])

  useEffect(() => {
    if (!activeId) {
      loadSeqRef.current += 1; setIsLoadingConversation(false)
      setMessages([]); setRunsByPromptId(new Map()); setPipelines([]); setMemoryProposals([])
      return
    }
    if (skipNextLoadIdRef.current === activeId) { skipNextLoadIdRef.current = null; setIsLoadingConversation(false); return }
    const seq = ++loadSeqRef.current
    const ac = new AbortController()
    setIsLoadingConversation(true)
    void (async () => {
      try {
        const detail = await api.getConversation(activeId, ac.signal)
        if (ac.signal.aborted || seq !== loadSeqRef.current || activeIdRef.current !== activeId) return
        setMessages(detail.messages)
        setConversations(prev => prev.map(c => (c.id === detail.conversation.id ? detail.conversation : c)))
        setProvider(detail.conversation.provider)
        setModel(detail.conversation.model)
        setThinkingLevel(detail.conversation.thinkingLevel ?? 'auto')
        setRunsByPromptId(new Map(detail.runs.map(r => [r.promptId, r])))
        setPipelines(detail.pipelines ?? [])
        const loadedProposals = detail.memoryProposals ?? []
        appliedProposalIdsRef.current = new Set(loadedProposals.filter(p => p.status === 'applied').map(p => p.id))
        setMemoryProposals(loadedProposals)
        if (detail.activeTurn && !ownTurnIdsRef.current.has(detail.activeTurn.turnId)) {
          streamsRef.current.beginRemoteStream(activeId)
        } else if (!detail.activeTurn) {
          streamsRef.current.clearRemoteStream(activeId)
        }
        const settledTags = detail.runs.filter(r => r.state === 'done' || r.state === 'failed').map(r => `run:${r.promptId}:${r.state}`)
        if (detail.pendingInteraction) settledTags.push(`interaction:${detail.pendingInteraction.id}`)
        notifier.seedSeen(settledTags)
        streamsRef.current.syncRemotePendingInteraction(activeId, detail.pendingInteraction ?? null)
      } catch (err) {
        if (ac.signal.aborted || seq !== loadSeqRef.current) return
        setErrorBanner(`加载会话失败：${err instanceof Error ? err.message : String(err)}`)
      } finally {
        if (seq === loadSeqRef.current) setIsLoadingConversation(false)
      }
    })()
    return () => { ac.abort() }
  }, [activeId, notifier])

  const reloadConversationSnapshot = useCallback((conversationId: string) => {
    void api.getConversation(conversationId).then(detail => {
      if (activeIdRef.current !== conversationId) return
      setMessages(detail.messages)
      setConversations(prev => prev.map(c => (c.id === detail.conversation.id ? detail.conversation : c)))
      setRunsByPromptId(new Map(detail.runs.map(r => [r.promptId, r])))
      setPipelines(detail.pipelines ?? [])
      const loadedProposals = detail.memoryProposals ?? []
      appliedProposalIdsRef.current = new Set(loadedProposals.filter(p => p.status === 'applied').map(p => p.id))
      setMemoryProposals(loadedProposals)
      if (detail.activeTurn && !ownTurnIdsRef.current.has(detail.activeTurn.turnId)) {
        streams.beginRemoteStream(conversationId)
      } else if (!detail.activeTurn) {
        streams.clearRemoteStream(conversationId)
      }
      streams.syncRemotePendingInteraction(conversationId, detail.pendingInteraction ?? null)
    }).catch(() => {})
  }, [streams])

  const { sseConnected, liveStatusByPromptId } = useConversationEvents({
    activeId,
    ownTurnIdsRef,
    onRemoteTurnActive: convId => streams.beginRemoteStream(convId),
    onRemoteTurnIdle: convId => streams.clearRemoteStream(convId),
    onPendingInteraction: (convId, interaction) => {
      if (interaction) notifier.seedSeen([`interaction:${interaction.id}`])
      streams.syncRemotePendingInteraction(convId, interaction)
    },
    onRemoteTurnEvent: (convId, ev) => {
      streams.applyStreamEvent(convId, ev)
      if (ev.type === 'interaction_required') notifier.onInteractionRequired(convId, ev.interaction)
      if (ev.type === 'turn_error' && ev.turnId) remoteTurnErrorsRef.current.add(ev.turnId)
      if (ev.type === 'turn_end') {
        const key = ev.turnId ?? `remote-${Date.now()}`
        const hadErr = Boolean(ev.turnId && remoteTurnErrorsRef.current.delete(ev.turnId))
        if (!ev.aborted && !hadErr) notifier.onTurnCompleted(convId, key)
      }
      if (ev.type === 'tool_call_end' && !ev.isError) {
        if (ev.name === 'atelier_save_creative_mode') onSkillsMutatedRef.current?.()
        if (ev.name === 'comfyui_workflow' || ev.name === 'comfyui_workflow_edit') {
          void api.listWorkflows().then(r => setWorkflows(r.workflows)).catch(() => {})
        }
        if (activeIdRef.current === convId) {
          const p = extractPipelineFromToolResult(ev.name, ev.result, convId)
          if (p) setPipelines(prev => upsertPipeline(prev, p))
          const mp = extractMemoryProposalFromToolResult(ev.name, ev.result, convId)
          if (mp) setMemoryProposals(prev => upsertMemoryProposal(prev, mp))
        }
      }
      if (activeIdRef.current !== convId) return
      if (ev.type === 'turn_start' && ev.userMessage) setMessages(prev => appendUniqueMessage(prev, ev.userMessage!))
      else if (ev.type === 'message_committed') setMessages(prev => appendUniqueMessage(prev, ev.message))
      else if (ev.type === 'turn_error') setErrorBanner(ev.message)
      else if (ev.type === 'turn_end') refreshWorkbench()
    },
    onRunRegistered: run => setRunsByPromptId(prev => new Map(prev).set(run.promptId, run)),
    onRunUpdated: (run, _previewDropped, conversationId) => {
      setRunsByPromptId(prev => mergeRunStatus(prev, run))
      notifier.onRunSettled(run, conversationId)
    },
    onAssetCreated: asset => setLatestAsset(asset),
    onPipelineUpdated: pipeline => {
      if (activeIdRef.current !== pipeline.conversationId) return
      setPipelines(prev => upsertPipeline(prev, pipeline))
    },
    onMemoryProposalUpdated: proposal => {
      if (activeIdRef.current !== proposal.conversationId) return
      setMemoryProposals(prev => upsertMemoryProposal(prev, proposal))
      if (proposal.status === 'applied' && !appliedProposalIdsRef.current.has(proposal.id)) {
        appliedProposalIdsRef.current.add(proposal.id)
        onMemoryAppliedRef.current?.(proposal)
      }
    },
    onJobUpdated: () => setJobsVersion(v => v + 1),
    onConversationUpdated: (convId, title) => {
      if (title) setConversations(prev => prev.map(c => (c.id === convId ? { ...c, title } : c)))
    },
    onReconnectSync: convId => {
      setJobsVersion(v => v + 1)
      reloadConversationSnapshot(convId)
    },
  })

  const createConversation = async (
    skipInitialLoad = false,
    createOpts?: { modeId?: string },
  ): Promise<ConversationDto | null> => {
    const nextThinking = skipInitialLoad
      ? thinkingLevel
      : (settings?.defaultThinkingLevel ?? 'auto')
    const conv = await api.createConversation({
      provider,
      model,
      thinkingLevel: nextThinking,
      ...(createOpts?.modeId ? { modeId: createOpts.modeId } : {}),
    })
    if (skipInitialLoad) skipNextLoadIdRef.current = conv.id
    setThinkingLevel(conv.thinkingLevel ?? nextThinking)
    setConversations(prev => [conv, ...prev])
    setActiveId(conv.id)
    setMessages([])
    setRunsByPromptId(new Map())
    setPipelines([])
    setMemoryProposals([])
    return conv
  }

  const updateConversationMode = async (id: string, modeId: string): Promise<boolean> => {
    try {
      const updated = await api.updateConversation(id, { modeId })
      setConversations(prev => prev.map(c => (c.id === id ? updated : c)))
      setErrorBanner('')
      return true
    } catch (err) {
      setErrorBanner(err instanceof Error ? err.message : String(err))
      return false
    }
  }

  const updateConversationThinkingLevel = async (id: string, nextLevel: LlmThinkingLevel): Promise<boolean> => {
    const prevLevel = thinkingLevel
    const seq = ++thinkingSeqRef.current
    setThinkingLevel(nextLevel)
    try {
      const updated = await api.updateConversation(id, { thinkingLevel: nextLevel })
      setConversations(prev => prev.map(c => (c.id === id ? updated : c)))
      return true
    } catch (err) {
      if (seq === thinkingSeqRef.current && activeIdRef.current === id) setThinkingLevel(prevLevel)
      setErrorBanner(err instanceof Error ? err.message : String(err))
      return false
    }
  }

  const selectConversation = (id: string): void => {
    if (id === activeIdRef.current || !conversationsRef.current.some(c => c.id === id)) return
    const prevId = activeIdRef.current
    if (prevId && !streams.isConversationStreaming(prevId)) streams.clearStream(prevId)
    isLoadingRef.current = true; setIsLoadingConversation(true); setActiveId(id)
  }

  const deleteConversation = async (id: string): Promise<boolean> => {
    if (streams.isConversationStreaming(id) || actions.compactingId === id) return false
    try {
      await api.deleteConversation(id)
      streams.clearStream(id)
      setConversations(prev => {
        const next = prev.filter(c => c.id !== id)
        if (activeIdRef.current === id) {
          const nextId = next[0]?.id ?? null
          setActiveId(nextId)
          if (!nextId) setThinkingLevel(settings?.defaultThinkingLevel ?? 'auto')
        }
        return next
      })
      return true
    } catch (err) {
      setErrorBanner(`删除会话失败：${err instanceof Error ? err.message : String(err)}`)
      return false
    }
  }

  const sendMessage = async (
    text: string,
    images: AttachedMedia[],
    assetIds?: string[],
    materialRefs?: MaterialRefPayload[],
    regionEdits?: RegionEditInput[],
    pendingModeId?: string | null,
  ): Promise<boolean> => {
    if (isLoadingRef.current) return false
    const currentActiveId = activeIdRef.current
    if (streams.isConversationStreaming(currentActiveId)) return false

    setErrorBanner('')
    let targetId = currentActiveId
    try {
      if (!targetId) {
        const created = await createConversation(true, pendingModeId ? { modeId: pendingModeId } : undefined)
        if (!created) return false
        targetId = created.id
      }
    } catch (err) {
      setErrorBanner(err instanceof Error ? err.message : String(err))
      return false
    }

    const ac = new AbortController()
    const clientTurnId = crypto.randomUUID()
    ownTurnIdsRef.current.add(clientTurnId)
    streams.beginStream(targetId, ac)

    let accepted = false
    let sawTurnError = false
    let keepPartialOutput = false
    try {
      await streamChatTurn(
        targetId,
        {
          text,
          images: images.map(image => ({ uploadId: image.uploadId })),
          ...(assetIds && assetIds.length > 0 ? { assetIds } : {}),
          ...(materialRefs && materialRefs.length > 0 ? { materialRefs } : {}),
          ...(regionEdits && regionEdits.length > 0 ? { regionEdits } : {}),
          provider,
          model,
          thinkingLevel,
          clientTurnId,
        },
        ev => {
          const isVisible = activeIdRef.current === targetId
          streams.applyStreamEvent(targetId, ev)
          switch (ev.type) {
            case 'turn_start':
              accepted = true
              if (isVisible && ev.userMessage) setMessages(prev => appendUniqueMessage(prev, ev.userMessage!))
              break
            case 'run_registered':
              if (isVisible) setRunsByPromptId(prev => new Map(prev).set(ev.run.promptId, ev.run))
              break
            case 'message_committed':
              if (isVisible) setMessages(prev => appendUniqueMessage(prev, ev.message))
              break
            case 'conversation_updated':
              if (ev.title) {
                setConversations(prev => prev.map(c => (c.id === ev.conversationId ? { ...c, title: ev.title! } : c)))
              }
              break
            case 'tool_call_end':
              if (!ev.isError) {
                if (ev.name === 'atelier_save_creative_mode') onSkillsMutatedRef.current?.()
                if (ev.name === 'comfyui_workflow' || ev.name === 'comfyui_workflow_edit') {
                  void api.listWorkflows().then(r => setWorkflows(r.workflows)).catch(() => {})
                }
                if (isVisible) {
                  const p = extractPipelineFromToolResult(ev.name, ev.result, targetId)
                  if (p) setPipelines(prev => upsertPipeline(prev, p))
                  const mp = extractMemoryProposalFromToolResult(ev.name, ev.result, targetId)
                  if (mp) setMemoryProposals(prev => upsertMemoryProposal(prev, mp))
                }
              }
              break
            case 'interaction_required':
              notifier.onInteractionRequired(targetId, ev.interaction)
              break
            case 'turn_error':
              sawTurnError = true
              if (isVisible) setErrorBanner(ev.message)
              break
            case 'turn_end':
              if (!ac.signal.aborted && !ev.aborted && !sawTurnError) notifier.onTurnCompleted(targetId, clientTurnId)
              break
            default:
              break
          }
        },
        ac.signal,
      )
      return accepted
    } catch (err) {
      if (!ac.signal.aborted) {
        keepPartialOutput = true
        if (activeIdRef.current === targetId) setErrorBanner(err instanceof Error ? err.message : String(err))
      }
      return accepted
    } finally {
      ownTurnIdsRef.current.delete(clientTurnId)
      streams.finishStream(targetId, keepPartialOutput)
      refreshWorkbench()
    }
  }

  const advancePipeline = useCallback(async (pipelineId: string, input: AdvancePipelineInput): Promise<void> => {
    setErrorBanner('')
    const updated = await api.advancePipeline(pipelineId, input)
    if (activeIdRef.current === updated.conversationId) setPipelines(prev => upsertPipeline(prev, updated))
  }, [])

  const cancelPipeline = useCallback(async (pipelineId: string): Promise<void> => {
    setErrorBanner('')
    try {
      const updated = await api.cancelPipeline(pipelineId)
      if (activeIdRef.current === updated.conversationId) setPipelines(prev => upsertPipeline(prev, updated))
    } catch (err) {
      setErrorBanner(`取消流水线失败：${err instanceof Error ? err.message : String(err)}`)
      throw err
    }
  }, [])

  const approveMemoryProposal = useCallback(async (proposalId: string, input: ApproveMemoryProposalInput): Promise<void> => {
    const updated = await api.approveMemoryProposal(proposalId, input)
    appliedProposalIdsRef.current.add(updated.id)
    if (activeIdRef.current === updated.conversationId) setMemoryProposals(prev => upsertMemoryProposal(prev, updated))
    onMemoryAppliedRef.current?.(updated)
  }, [])

  const rejectMemoryProposal = useCallback(async (proposalId: string): Promise<void> => {
    const updated = await api.rejectMemoryProposal(proposalId)
    if (activeIdRef.current === updated.conversationId) setMemoryProposals(prev => upsertMemoryProposal(prev, updated))
  }, [])

  const actions = useConversationActions({
    activeIdRef, isLoadingRef, ownTurnIdsRef, onSkillsMutatedRef, notifier: notifier as SessionNotifier,
    provider, model, thinkingLevel, streams,
    setMessages, setConversations, setActiveId, setRunsByPromptId,
    setPipelines, setMemoryProposals, setWorkflows, setWorkbench, setSettings, setErrorBanner,
    refreshConversations, refreshWorkbench, reloadConversationSnapshot,
  })

  const contextInfo = useMemo(() => {
    let latestPromptTokens = 0
    let latestMeasuredMessageId = ''
    let latestMeasuredAt = ''
    let totalTokens = 0
    let realUserTurns = 0
    for (const m of messages) {
      if (m.role === 'user' && m.parts.some(p => p.type !== 'notice')) realUserTurns += 1
      if (m.tokenUsage?.promptTokens) {
        latestPromptTokens = m.tokenUsage.promptTokens
        latestMeasuredMessageId = m.id
        latestMeasuredAt = m.createdAt
      }
      if (m.tokenUsage?.totalTokens) totalTokens += m.tokenUsage.totalTokens
    }
    const activeConv = conversations.find(c => c.id === activeId) ?? null
    const compactSummary = activeConv?.compactSummary ?? null
    return {
      latestPromptTokens, latestMeasuredMessageId, latestMeasuredAt, totalTokens,
      messageCount: messages.length, compactedCount: compactSummary?.compactedMessageCount ?? 0,
      canCompact: realUserTurns >= 2, compactSummary,
    }
  }, [messages, conversations, activeId])

  const pipelineCtx = useMemo(() => ({ pipelines, workflows, onAdvance: advancePipeline, onCancel: cancelPipeline }), [pipelines, workflows, advancePipeline, cancelPipeline])
  const memoryCtx = useMemo(() => ({ proposals: memoryProposals, onApprove: approveMemoryProposal, onReject: rejectMemoryProposal }), [memoryProposals, approveMemoryProposal, rejectMemoryProposal])

  const isCompactingActive = Boolean(activeId && actions.compactingId === activeId)
  return {
    settings, setSettings, workbench, refreshWorkbench, models, refreshModels,
    conversations, activeId, messages, runsByPromptId, setRunsByPromptId,
    pipelines, pipelineCtx, memoryProposals, memoryCtx, jobsVersion, latestAsset,
    provider, setProvider, model, setModel, thinkingLevel, setThinkingLevel,
    errorBanner, setErrorBanner, streams, isBusy: isBusy || isCompactingActive,
    sseConnected, liveStatusByPromptId, contextInfo, compacting: isCompactingActive,
    createConversation, selectConversation, deleteConversation, updateConversationMode, updateConversationThinkingLevel,
    sendMessage, rerunRun: actions.rerunRun, rerunAsset: actions.rerunAsset, handleDirectRunSubmitted: actions.handleDirectRunSubmitted,
    regenerateTurn: actions.regenerateTurn, forkConversation: actions.forkConversation, compactConversation: actions.compactConversation,
    renameConversation: actions.renameConversation, togglePinConversation: actions.togglePinConversation,
    respondInteraction: actions.respondInteraction, updateApprovalMode: actions.updateApprovalMode,
  }
}
