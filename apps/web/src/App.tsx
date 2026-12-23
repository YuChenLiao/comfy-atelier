import { lazy, Suspense, useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { QueryClientProvider } from '@tanstack/react-query'
import { Upload } from 'lucide-react'
import type { MemoryProposalDto } from '@atelier/shared'
import { api } from './api/client.js'
import { ChunkErrorBoundary } from './components/index.js'
import { buildContextBreakdown, ChatTimeline, Composer, useAutoCompact, useChatSession, useQueuedFollowup } from './features/chat/index.js'
import type { ComposerHandle } from './features/chat/index.js'
import { Sidebar, TopStatusBar, useDesktopNotifications } from './features/layout/index.js'
import { usePromptsState } from './features/prompts/index.js'
import { AppModals } from './AppModals.js'
import { AppRightPanel } from './AppRightPanel.js'
import { appQueryClient, invalidateDomains } from './state/query-cache.js'
import { useWorkbenchUiStore } from './state/workbench-ui-store.js'
import { useAppMediaHandlers } from './useAppMediaHandlers.js'

const CommandPalette = lazy(() => import('./features/commands/index.js').then(m => ({ default: m.CommandPalette })))

function AppShell() {
  const prompts = usePromptsState()
  const theme = useWorkbenchUiStore(s => s.theme)
  const rightPanelOpen = useWorkbenchUiStore(s => s.rightPanelOpen)
  const commandPaletteOpen = useWorkbenchUiStore(s => s.commandPaletteOpen)
  const toggleTheme = useWorkbenchUiStore(s => s.toggleTheme)
  const toggleRightPanel = useWorkbenchUiStore(s => s.toggleRightPanel)
  const openRightPanelTab = useWorkbenchUiStore(s => s.openRightPanelTab)
  const openSettings = useWorkbenchUiStore(s => s.openSettings)
  const setCommandPaletteOpen = useWorkbenchUiStore(s => s.setCommandPaletteOpen)
  const setUsageDashboardOpen = useWorkbenchUiStore(s => s.setUsageDashboardOpen)
  const setLightbox = useWorkbenchUiStore(s => s.setLightbox)
  const setDirectRunDraft = useWorkbenchUiStore(s => s.setDirectRunDraft)

  const [isDraggingFiles, setIsDraggingFiles] = useState(false)

  const handleMemoryApplied = (proposal: MemoryProposalDto): void => {
    if (proposal.targetType === 'workflow_skill') invalidateDomains('workflows', 'rag')
    else if (proposal.targetType === 'skill_reference') void prompts.refresh()
    else if (proposal.targetType === 'personal_material') invalidateDomains('materials', 'rag')
  }

  const desktopNotify = useDesktopNotifications()
  const session = useChatSession({
    onSkillsMutated: () => { void prompts.refresh() },
    onMemoryApplied: handleMemoryApplied,
    onNotify: ev => desktopNotify.notify({
      title: ev.title, body: ev.body, tag: ev.tag,
      onClick: ev.conversationId ? () => session.selectConversation(ev.conversationId!) : undefined,
    }),
  })

  const stopCurrentTurn = (): void => {
    session.streams.abortStream(session.activeId)
    if (session.activeId) void api.abortConversationTurn(session.activeId).catch(() => {})
  }
  const steerAbortTimersRef = useRef<Set<ReturnType<typeof setTimeout>>>(new Set())
  useEffect(() => {
    const timers = steerAbortTimersRef.current
    return () => {
      for (const t of timers) clearTimeout(t)
      timers.clear()
    }
  }, [])
  const gracefulStopForSteer = (): void => {
    const cid = session.activeId
    if (!cid) return
    void api.abortConversationTurn(cid).catch(() => session.streams.abortStream(cid))
    const timer = setTimeout(() => {
      steerAbortTimersRef.current.delete(timer)
      if (session.streams.isConversationStreaming(cid)) session.streams.abortStream(cid)
    }, 2500)
    steerAbortTimersRef.current.add(timer)
  }

  const queued = useQueuedFollowup({
    activeConversationId: session.activeId,
    isStreaming: session.streams.isStreaming,
    isBusy: session.isBusy,
    hasPendingInteraction: Boolean(session.streams.pendingInteraction),
    onDispatch: draft => (draft.conversationId === session.activeId
      ? session.sendMessage(draft.text, draft.attachments, draft.assetIds, draft.materialPayloads, draft.regionPayloads)
      : false),
  })
  const closeCommandPalette = useCallback(() => setCommandPaletteOpen(false), [setCommandPaletteOpen])

  const composerRef = useRef<ComposerHandle | null>(null)
  const dragDepthRef = useRef(0)

  useEffect(() => {
    document.documentElement.classList.toggle('dark', theme === 'dark')
    try { localStorage.setItem('atelier-theme', theme) } catch { /* ignore */ }
  }, [theme])

  useEffect(() => {
    try { localStorage.setItem('atelier-right-panel', rightPanelOpen ? 'open' : 'closed') } catch { /* ignore */ }
  }, [rightPanelOpen])

  useEffect(() => {
    setLightbox(prev => (prev?.kind === 'run' ? null : prev))
  }, [session.activeId, setLightbox])

  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent): void => {
      if ((e.ctrlKey || e.metaKey) && !e.shiftKey && !e.altKey && !e.isComposing && e.key.toLowerCase() === 'k') {
        e.preventDefault()
        setCommandPaletteOpen(prev => {
          if (prev) return false
          if (document.querySelector('[role="dialog"][aria-modal="true"]')) return false
          return true
        })
      }
    }
    window.addEventListener('keydown', handleKeyDown)
    return () => window.removeEventListener('keydown', handleKeyDown)
  }, [setCommandPaletteOpen])

  const media = useAppMediaHandlers({
    activeId: session.activeId,
    setRunsByPromptId: session.setRunsByPromptId,
    setErrorBanner: session.setErrorBanner,
    composerRef,
  })

  const desktopNotifyProp = {
    enabled: desktopNotify.enabled,
    supported: desktopNotify.supported,
    statusNote: desktopNotify.statusNote,
    onToggle: () => { void desktopNotify.toggle() },
  }
  const handleComputeChanged = (): void => {
    void session.refreshWorkbench()
    invalidateDomains('workflows', 'compute')
  }

  const runninghubMode = session.workbench?.activeCloudProvider === 'runninghub' || session.workbench?.capabilities.objectInfo === false
  const activeConversation = session.conversations.find(c => c.id === session.activeId) ?? null
  const activeModeId = activeConversation?.modeId ?? prompts.pendingModeId ?? prompts.config?.effectiveDefaultModeId ?? 'free'
  const activeModeMeta = prompts.modes.find(m => m.id === activeModeId)
  const showModeBadge = Boolean(activeConversation && (session.messages.length > 0 || activeModeId === 'mode-creator'))
  const handleSelectMode = (modeId: string): void => {
    if (session.activeId) void session.updateConversationMode(session.activeId, modeId)
    else prompts.setPendingModeId(modeId)
  }
  const autoCompactMode = session.settings?.autoCompactMode ?? 'suggest'
  const autoCompactThreshold = session.settings?.autoCompactThresholdTokens ?? 64_000
  const autoCompact = useAutoCompact({
    conversationId: session.activeId, mode: autoCompactMode, thresholdTokens: autoCompactThreshold,
    latestPromptTokens: session.contextInfo.latestPromptTokens, latestMeasuredMessageId: session.contextInfo.latestMeasuredMessageId,
    latestMeasuredAt: session.contextInfo.latestMeasuredAt, compactSummary: session.contextInfo.compactSummary,
    canCompact: session.contextInfo.canCompact, isBusy: session.isBusy || session.compacting,
    onCompact: session.compactConversation,
  })
  const contextBreakdown = useMemo(() => buildContextBreakdown({
    messages: session.messages, latestPromptTokens: session.contextInfo.latestPromptTokens,
    compactedCount: session.contextInfo.compactedCount, compactSummary: session.contextInfo.compactSummary,
    budgetTokens: autoCompactThreshold,
  }), [session.messages, session.contextInfo, autoCompactThreshold])
  const handleDefaultModeApplied = (modeId: string): void => {
    if (activeConversation && session.messages.length === 0 && activeConversation.modeId !== 'mode-creator') void session.updateConversationMode(activeConversation.id, modeId)
    else if (!session.activeId) prompts.setPendingModeId(modeId)
  }

  return (
    <div className="flex h-screen w-screen overflow-hidden bg-[var(--at-canvas)] text-[var(--at-ink)]">
      <Sidebar
        conversations={session.conversations}
        activeId={session.activeId}
        streamingIds={session.streams.streamingIds}
        onSelect={session.selectConversation}
        onCreate={() => void session.createConversation(false)}
        onDelete={id => void session.deleteConversation(id).then(ok => { if (ok) queued.clearConversation(id) })}
        onRename={(id, title) => session.renameConversation(id, title)}
        onTogglePin={(id, pinned) => void session.togglePinConversation(id, pinned)}
        onOpenSettings={() => openSettings('llm')}
      />

      <main
        className="relative flex min-w-0 flex-1 flex-col bg-[var(--at-canvas)]"
        onDragEnter={e => {
          if (!e.dataTransfer.types.includes('Files')) return
          e.preventDefault(); dragDepthRef.current += 1; setIsDraggingFiles(true)
        }}
        onDragOver={e => { if (e.dataTransfer.types.includes('Files')) e.preventDefault() }}
        onDragLeave={e => {
          if (!e.dataTransfer.types.includes('Files')) return
          dragDepthRef.current = Math.max(0, dragDepthRef.current - 1)
          if (dragDepthRef.current === 0) setIsDraggingFiles(false)
        }}
        onDrop={e => {
          dragDepthRef.current = 0; setIsDraggingFiles(false)
          if (e.dataTransfer.files.length > 0) {
            e.preventDefault(); void composerRef.current?.addFiles(e.dataTransfer.files)
          }
        }}
      >
        {isDraggingFiles && (
          <div className="pointer-events-none absolute inset-3 z-30 flex items-center justify-center rounded-2xl border-2 border-dashed border-[var(--at-accent)] bg-[var(--at-canvas)]/85 backdrop-blur-[2px]">
            <div className="flex flex-col items-center gap-2 rounded-2xl border border-[var(--at-accent-border)] bg-[var(--at-accent-soft)] px-6 py-4 text-center">
              <Upload className="h-6 w-6 text-[var(--at-accent)]" />
              <div className="text-sm font-semibold text-[var(--at-accent)]">松开鼠标即可添加附件</div>
              <div className="text-xs text-[var(--at-ink-secondary)]">支持直接拖入图片、视频或音频文件</div>
            </div>
          </div>
        )}

        <TopStatusBar
          workbench={session.workbench}
          theme={theme}
          rightPanelOpen={rightPanelOpen}
          onToggleTheme={toggleTheme}
          onToggleRightPanel={toggleRightPanel}
          onRefreshWorkbench={session.refreshWorkbench}
          onWorkflowsBootstrapped={() => invalidateDomains('workflows')}
          onOpenComputePanel={() => openRightPanelTab('compute')}
          onComputeChanged={handleComputeChanged}
          activeModeBadge={showModeBadge ? { modeId: activeModeId, modeName: activeConversation?.modeName || activeModeMeta?.name || activeModeId, description: activeModeMeta?.description } : null}
          onExitModeCreator={() => void session.createConversation(false)}
          overview={{
            activeRuns: [...session.runsByPromptId.values()].filter(r => r.state === 'queued' || r.state === 'running').length,
            activePipelines: session.pipelines.filter(p => p.status === 'drafting' || p.status === 'scoring' || p.status === 'awaiting_pick' || p.status === 'refining').length,
            pendingProposals: session.memoryProposals.filter(p => p.status === 'pending').length,
            samplingPreset: session.settings?.samplingPreset ?? 'auto',
            contextTokens: session.contextInfo.latestPromptTokens || session.contextInfo.totalTokens,
            compactedCount: session.contextInfo.compactedCount,
          }}
          jobsVersion={session.jobsVersion}
          onOpenLlmSettings={() => openSettings('llm')}
          onOpenUsageDashboard={() => setUsageDashboardOpen(true)}
          desktopNotify={desktopNotifyProp}
          onOpenCommandPalette={() => setCommandPaletteOpen(true)}
        />

        {session.errorBanner && (
          <div className="flex items-center justify-between gap-2 border-b border-rose-500/25 bg-rose-500/10 px-4 py-2 text-xs text-rose-700 dark:text-rose-200">
            <span className="min-w-0 flex-1">{session.errorBanner}</span>
            <div className="flex shrink-0 items-center gap-1.5">
              {!session.isBusy && session.messages.some(m => m.role === 'user' && m.parts.some(p => p.type !== 'notice')) && (
                <button type="button" onClick={() => void session.regenerateTurn()} className="rounded-md border border-rose-500/35 bg-rose-500/15 px-2 py-0.5 text-[11px] font-medium hover:bg-rose-500/25">
                  重试本轮
                </button>
              )}
              <button type="button" aria-label="关闭提示" onClick={() => session.setErrorBanner('')} className="rounded-md px-1.5 py-0.5 text-[11px] opacity-75 hover:bg-rose-500/20 hover:opacity-100">
                ×
              </button>
            </div>
          </div>
        )}

        <ChatTimeline
          messages={session.messages}
          runsByPromptId={session.runsByPromptId}
          liveStatusByPromptId={session.liveStatusByPromptId}
          sseConnected={session.sseConnected}
          streamingText={session.streams.streamingText}
          streamingReasoning={session.streams.streamingReasoning}
          activeToolCalls={session.streams.activeToolCalls}
          pendingInteraction={session.streams.pendingInteraction}
          onRespondInteraction={session.respondInteraction}
          isStreaming={session.streams.isStreaming}
          disabled={session.isBusy}
          onOpenLightbox={(artifact, run) => setLightbox({ kind: 'run', items: [{ promptId: run.promptId, artifact, fallbackRun: run }], index: 0 })}
          onOpenBatchLightbox={(items, index) => setLightbox({ kind: 'run', items, index })}
          onOpenAssetRef={media.handleOpenAssetRef}
          onOpenAssetById={media.handleOpenAssetById}
          onOpenMaterialRef={media.handleOpenMaterialRef}
          onOpenMaterialByRef={media.handleOpenMaterialByRef}
          onUseWorkflow={media.handleUseWorkflowInChat}
          onAddRunArtifactToChat={media.handleAddRunArtifactToChat}
          onAddBatchToChat={media.handleAddRunArtifactsToChat}
          onRerun={session.rerunRun}
          onDirectRun={setDirectRunDraft}
          onStarToggle={media.handleStarToggle}
          onSuggestionClick={text => {
            if (!session.isBusy) {
              const staged = session.activeId ? null : prompts.pendingModeId
              prompts.setPendingModeId(null)
              void session.sendMessage(text, [], undefined, undefined, undefined, staged)
            }
          }}
          currentModeId={activeModeId}
          showModePicker={prompts.config?.showModePicker ?? true}
          selectableModes={prompts.selectableModes}
          defaultModeId={prompts.config?.effectiveDefaultModeId}
          onSelectMode={handleSelectMode}
          onManageModes={() => openSettings('modes')}
          onStartConversationWithMode={modeId => void session.createConversation(false, { modeId })}
          compactSummary={session.contextInfo.compactSummary}
          onEditResend={(messageId, editedText) => void session.regenerateTurn({ messageId, editedText })}
          onRegenerate={messageId => void session.regenerateTurn(messageId ? { messageId } : undefined)}
          onFork={upToMessageId => void session.forkConversation(upToMessageId)}
          pipelineCtx={session.pipelineCtx}
          memoryCtx={session.memoryCtx}
        />

        <Composer
          ref={composerRef}
          disabled={session.isBusy}
          isStreaming={session.streams.isStreaming}
          model={session.model}
          models={session.models}
          provider={session.provider}
          thinkingLevel={session.thinkingLevel}
          approvalMode={session.settings?.approvalMode}
          contextInfo={session.contextInfo}
          contextBreakdown={contextBreakdown}
          compacting={session.compacting}
          autoCompactSuggestion={autoCompact.showSuggestBanner ? {
            tokens: session.contextInfo.latestPromptTokens,
            threshold: autoCompactThreshold,
            onCompact: () => void session.compactConversation(),
            onDismiss: autoCompact.dismissSuggest,
          } : null}
          onCompactContext={() => void session.compactConversation()}
          slashSkills={prompts.enabledGeneralSkills}
          onModelSelect={(nextModel, nextProvider) => {
            if (session.isBusy) return
            session.setModel(nextModel)
            if (nextProvider) {
              session.setProvider(nextProvider)
              if (nextProvider !== 'gemini' && session.thinkingLevel === 'medium') {
                if (session.activeId) void session.updateConversationThinkingLevel(session.activeId, 'high')
                else session.setThinkingLevel('high')
              }
            }
          }}
          onThinkingLevelChange={nextLevel => {
            if (session.isBusy) return
            if (session.activeId) void session.updateConversationThinkingLevel(session.activeId, nextLevel)
            else session.setThinkingLevel(nextLevel)
          }}
          onApprovalModeChange={mode => void session.updateApprovalMode(mode)}
          onSend={(text, attachments, assetIds, materialRefs, regionEdits) => {
            const staged = session.activeId ? null : prompts.pendingModeId
            if (staged) prompts.setPendingModeId(null)
            return session.sendMessage(text, attachments, assetIds, materialRefs, regionEdits, staged)
          }}
          queuedItems={queued.queuedItems}
          queuePaused={queued.isPaused}
          queuePauseReason={queued.pauseReason}
          hasPendingInteraction={Boolean(session.streams.pendingInteraction)}
          maxQueueSize={queued.maxQueueSize}
          onEnqueue={queued.enqueue}
          onSteerNow={draft => queued.steerNow(draft, gracefulStopForSteer)}
          onRemoveQueued={queued.remove}
          onPopQueuedForEdit={queued.popForEdit}
          onSendQueuedNow={queued.sendNow}
          onStop={() => { queued.markManualStop(session.activeId); stopCurrentTurn() }}
        />
      </main>

      {rightPanelOpen && (
        <AppRightPanel
          workbench={session.workbench}
          runsCount={session.runsByPromptId.size}
          isBusy={session.isBusy}
          latestAsset={session.latestAsset}
          runninghubMode={runninghubMode}
          onRerunAsset={session.rerunAsset}
          onAddAssetToChat={media.handleAddAssetToChat}
          onAddMaterialToChat={media.handleAddMaterialToChat}
          onUseWorkflowInChat={media.handleUseWorkflowInChat}
          onRefreshWorkbench={session.refreshWorkbench}
          onOpenAssetById={media.handleOpenAssetById}
          onOpenMaterialByRef={media.handleOpenMaterialByRef}
          onComputeChanged={handleComputeChanged}
          onRunConfigSettingsSync={patch => session.setSettings(prev => (prev ? { ...prev, ...patch } : prev))}
        />
      )}

      <AppModals
        activeConversationId={session.activeId}
        isBusy={session.isBusy}
        runsByPromptId={session.runsByPromptId}
        liveStatusByPromptId={session.liveStatusByPromptId}
        settings={session.settings}
        onSavedSettings={next => {
          const prevThinking = session.settings?.defaultThinkingLevel ?? 'auto'
          const nextThinking = next.defaultThinkingLevel ?? 'auto'
          session.setSettings(next); session.setProvider(next.defaultProvider); session.setModel(next.defaultModel)
          if ((!session.activeId || session.messages.length === 0) && nextThinking !== prevThinking) {
            if (session.activeId) void session.updateConversationThinkingLevel(session.activeId, nextThinking)
            else session.setThinkingLevel(nextThinking)
          } else if (next.defaultProvider !== 'gemini' && session.thinkingLevel === 'medium') {
            if (session.activeId) void session.updateConversationThinkingLevel(session.activeId, 'high')
            else session.setThinkingLevel('high')
          }
          invalidateDomains('rag', 'compute'); void session.refreshModels()
        }}
        onPromptsMutated={() => void prompts.refresh()}
        onDefaultModeApplied={handleDefaultModeApplied}
        onStartModeCreator={() => void session.createConversation(false, { modeId: 'mode-creator' })}
        onStarToggle={media.handleStarToggle}
        onRerunRun={session.rerunRun}
        onAddRunArtifactToChat={media.handleAddRunArtifactToChat}
        onAssetFavoriteToggle={media.handleAssetFavoriteToggle}
        onAssetRerun={session.rerunAsset}
        onAddAssetToChat={media.handleAddAssetToChat}
        onApplyRegionEdit={media.handleApplyRegionEdit}
        onSaveRunArtifactAsMaterial={media.handleSaveRunArtifactAsMaterial}
        onSelectLineageAsset={media.handleOpenAssetById}
        onDirectRunSubmitted={session.handleDirectRunSubmitted}
        onAddMaterialToChat={media.handleAddMaterialToChat}
      />

      {commandPaletteOpen && (
        <ChunkErrorBoundary label="命令面板" onDismiss={closeCommandPalette}>
          <Suspense fallback={null}>
            <CommandPalette
              open={commandPaletteOpen}
              onClose={closeCommandPalette}
              conversations={session.conversations}
              activeConversationId={session.activeId}
              modes={prompts.selectableModes}
              activeModeId={activeModeId}
              modeLocked={Boolean(session.activeId && session.messages.length > 0)}
              theme={theme}
              rightPanelOpen={rightPanelOpen}
              approvalMode={session.settings?.approvalMode ?? 'expensive_only'}
              canCompact={Boolean(session.activeId && session.messages.length > 0)}
              isBusy={session.isBusy || session.compacting}
              onCreateConversation={() => void session.createConversation(false)}
              onStartConversationWithMode={modeId => void session.createConversation(false, { modeId })}
              onSelectConversation={session.selectConversation}
              onToggleTheme={toggleTheme}
              onToggleRightPanel={toggleRightPanel}
              onOpenRightPanelTab={openRightPanelTab}
              onOpenSettings={openSettings}
              onOpenUsageDashboard={() => setUsageDashboardOpen(true)}
              desktopNotifyEnabled={desktopNotify.enabled}
              desktopNotifySupported={desktopNotify.supported}
              onToggleDesktopNotify={() => { void desktopNotify.toggle() }}
              onCompactContext={() => void session.compactConversation()}
              onChangeApprovalMode={mode => void session.updateApprovalMode(mode)}
              onSelectMode={handleSelectMode}
              onUseWorkflowInChat={media.handleUseWorkflowInChat}
              onDirectRunWorkflow={(workflowId, title) => setDirectRunDraft({ workflowId, title })}
            />
          </Suspense>
        </ChunkErrorBoundary>
      )}
    </div>
  )
}

export function App() {
  return (
    <QueryClientProvider client={appQueryClient}>
      <AppShell />
    </QueryClientProvider>
  )
}
