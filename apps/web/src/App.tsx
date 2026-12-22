import { lazy, Suspense, useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { Upload } from 'lucide-react'
import type { AssetItemDto, MaterialCollectionHitDto, MaterialHitDto, MemoryProposalDto } from '@atelier/shared'
import { api } from './api/client.js'
import { ChunkErrorBoundary } from './components/index.js'
import { buildContextBreakdown, ChatTimeline, Composer, useAutoCompact, useChatSession, useQueuedFollowup } from './features/chat/index.js'
import type { ComposerHandle } from './features/chat/index.js'
import { Sidebar, TopStatusBar, useDesktopNotifications } from './features/layout/index.js'
import type { AtelierTheme, RightPanelTab } from './features/layout/index.js'
import { usePromptsState } from './features/prompts/index.js'
import type { DirectRunDraft, LightboxState } from './features/runs/index.js'
import type { SettingsModalTab } from './features/settings/index.js'
import { AppModals } from './AppModals.js'
import { AppRightPanel } from './AppRightPanel.js'
import { useAppMediaHandlers } from './useAppMediaHandlers.js'

const CommandPalette = lazy(() => import('./features/commands/index.js').then(m => ({ default: m.CommandPalette })))

function readStorage(key: string): string | null {
  try { return localStorage.getItem(key) } catch { return null }
}

export function App() {
  const prompts = usePromptsState()
  const [settingsOpen, setSettingsOpen] = useState(false)
  const [settingsTab, setSettingsTab] = useState<SettingsModalTab>('llm')
  const [commandPaletteOpen, setCommandPaletteOpen] = useState(false)
  const [usageDashboardOpen, setUsageDashboardOpen] = useState(false)
  const [lightbox, setLightbox] = useState<LightboxState | null>(null)
  const [theme, setTheme] = useState<AtelierTheme>(() => (readStorage('atelier-theme') === 'dark' ? 'dark' : 'light'))
  const [rightPanelOpen, setRightPanelOpen] = useState<boolean>(() => readStorage('atelier-right-panel') !== 'closed')
  const [rightPanelTab, setRightPanelTab] = useState<RightPanelTab>('gallery')
  const [galleryExpanded, setGalleryExpanded] = useState(false)
  const [materialsRefreshVersion, setMaterialsRefreshVersion] = useState(0)
  const [workflowsRefreshVersion, setWorkflowsRefreshVersion] = useState(0)
  const [ragRefreshVersion, setRagRefreshVersion] = useState(0)
  const [computeRefreshVersion, setComputeRefreshVersion] = useState(0)
  const [saveAssetTarget, setSaveAssetTarget] = useState<AssetItemDto | null>(null)
  const [directRunDraft, setDirectRunDraft] = useState<DirectRunDraft | null>(null)
  const [materialDetail, setMaterialDetail] = useState<{ entry?: MaterialHitDto; collection?: MaterialCollectionHitDto } | null>(null)
  const [isDraggingFiles, setIsDraggingFiles] = useState(false)
  const openSettings = (tab: SettingsModalTab): void => { setSettingsTab(tab); setSettingsOpen(true) }
  const handleMemoryApplied = (proposal: MemoryProposalDto): void => {
    if (proposal.targetType === 'workflow_skill') { setWorkflowsRefreshVersion(v => v + 1); setRagRefreshVersion(v => v + 1) }
    else if (proposal.targetType === 'skill_reference') { void prompts.refresh() }
    else if (proposal.targetType === 'personal_material') { setMaterialsRefreshVersion(v => v + 1); setRagRefreshVersion(v => v + 1) }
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
  useEffect(() => () => {
    for (const t of steerAbortTimersRef.current) clearTimeout(t)
    steerAbortTimersRef.current.clear()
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
  const closeCommandPalette = useCallback(() => setCommandPaletteOpen(false), [])

  const composerRef = useRef<ComposerHandle | null>(null)
  const dragDepthRef = useRef(0)
  const lightboxRef = useRef<LightboxState | null>(null)
  lightboxRef.current = lightbox

  useEffect(() => {
    document.documentElement.classList.toggle('dark', theme === 'dark')
    try { localStorage.setItem('atelier-theme', theme) } catch { /* ignore */ }
  }, [theme])

  useEffect(() => {
    try { localStorage.setItem('atelier-right-panel', rightPanelOpen ? 'open' : 'closed') } catch { /* ignore */ }
  }, [rightPanelOpen])

  useEffect(() => {
    setLightbox(prev => (prev?.kind === 'run' ? null : prev))
  }, [session.activeId])

  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent): void => {
      if ((e.ctrlKey || e.metaKey) && !e.shiftKey && !e.altKey && !e.isComposing && e.key.toLowerCase() === 'k') {
        e.preventDefault()
        setCommandPaletteOpen(prev => {
          if (prev) return false
          // Do not stack over an already-open blocking dialog (Settings, Lightbox, DirectRun, etc.)
          if (document.querySelector('[role="dialog"][aria-modal="true"]')) return false
          return true
        })
      }
    }
    window.addEventListener('keydown', handleKeyDown)
    return () => window.removeEventListener('keydown', handleKeyDown)
  }, [])

  const media = useAppMediaHandlers({
    activeId: session.activeId, galleryExpanded, lightboxRef, setGalleryExpanded, setLightbox,
    setSaveAssetTarget, setMaterialDetail, setRunsByPromptId: session.setRunsByPromptId,
    setErrorBanner: session.setErrorBanner, composerRef,
  })

  const desktopNotifyProp = {
    enabled: desktopNotify.enabled, supported: desktopNotify.supported, statusNote: desktopNotify.statusNote,
    onToggle: () => { void desktopNotify.toggle() },
  }
  const handleOpenComputePanel = (): void => { setGalleryExpanded(false); setRightPanelOpen(true); setRightPanelTab('compute') }
  const handleComputeChanged = (): void => { void session.refreshWorkbench(); setWorkflowsRefreshVersion(v => v + 1); setComputeRefreshVersion(v => v + 1) }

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
          e.preventDefault()
          dragDepthRef.current += 1
          setIsDraggingFiles(true)
        }}
        onDragOver={e => {
          if (e.dataTransfer.types.includes('Files')) e.preventDefault()
        }}
        onDragLeave={e => {
          if (!e.dataTransfer.types.includes('Files')) return
          dragDepthRef.current = Math.max(0, dragDepthRef.current - 1)
          if (dragDepthRef.current === 0) setIsDraggingFiles(false)
        }}
        onDrop={e => {
          dragDepthRef.current = 0
          setIsDraggingFiles(false)
          if (e.dataTransfer.files.length > 0) {
            e.preventDefault()
            void composerRef.current?.addFiles(e.dataTransfer.files)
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
          onToggleTheme={() => setTheme(prev => (prev === 'dark' ? 'light' : 'dark'))}
          onToggleRightPanel={() => { setRightPanelOpen(prev => !prev); setGalleryExpanded(false) }}
          onRefreshWorkbench={session.refreshWorkbench}
          onWorkflowsBootstrapped={() => setWorkflowsRefreshVersion(v => v + 1)}
          onOpenComputePanel={handleOpenComputePanel}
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
                <button
                  type="button"
                  onClick={() => void session.regenerateTurn()}
                  className="rounded-md border border-rose-500/35 bg-rose-500/15 px-2 py-0.5 text-[11px] font-medium hover:bg-rose-500/25"
                >
                  重试本轮
                </button>
              )}
              <button
                type="button"
                aria-label="关闭提示"
                onClick={() => session.setErrorBanner('')}
                className="rounded-md px-1.5 py-0.5 text-[11px] opacity-75 hover:bg-rose-500/20 hover:opacity-100"
              >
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
          activeTab={rightPanelTab}
          expanded={galleryExpanded}
          isBusy={session.isBusy}
          latestAsset={session.latestAsset}
          runninghubMode={runninghubMode}
          materialsRefreshVersion={materialsRefreshVersion}
          workflowsRefreshVersion={workflowsRefreshVersion}
          ragRefreshVersion={ragRefreshVersion}
          computeRefreshVersion={computeRefreshVersion}
          onTabChange={setRightPanelTab}
          onToggleExpand={() => setGalleryExpanded(v => !v)}
          onCollapseExpand={() => setGalleryExpanded(false)}
          onClose={() => { setGalleryExpanded(false); setRightPanelOpen(false) }}
          onOpenAssetLightbox={asset => setLightbox({ kind: 'asset', asset })}
          onRerunAsset={session.rerunAsset}
          onDirectRun={setDirectRunDraft}
          onAddAssetToChat={media.handleAddAssetToChat}
          onSaveAssetAsMaterial={asset => setSaveAssetTarget(asset)}
          onAddMaterialToChat={media.handleAddMaterialToChat}
          onUseWorkflowInChat={media.handleUseWorkflowInChat}
          onRefreshWorkbench={session.refreshWorkbench}
          onOpenEmbeddingSettings={() => openSettings('embedding')}
          onOpenAssetById={media.handleOpenAssetById}
          onOpenMaterialByRef={media.handleOpenMaterialByRef}
          onComputeChanged={handleComputeChanged}
          onRunConfigSettingsSync={patch => session.setSettings(prev => (prev ? { ...prev, ...patch } : prev))}
        />
      )}

      <AppModals
        activeConversationId={session.activeId}
        isBusy={session.isBusy}
        lightbox={lightbox}
        runsByPromptId={session.runsByPromptId}
        liveStatusByPromptId={session.liveStatusByPromptId}
        directRunDraft={directRunDraft}
        saveAssetTarget={saveAssetTarget}
        materialDetail={materialDetail}
        usageDashboardOpen={usageDashboardOpen}
        onCloseUsageDashboard={() => setUsageDashboardOpen(false)}
        settingsOpen={settingsOpen}
        settings={session.settings}
        settingsTab={settingsTab}
        onCloseSettings={() => setSettingsOpen(false)}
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
          setRagRefreshVersion(v => v + 1); setComputeRefreshVersion(v => v + 1); void session.refreshModels()
        }}
        onPromptsMutated={() => void prompts.refresh()}
        onDefaultModeApplied={handleDefaultModeApplied}
        onStartModeCreator={() => void session.createConversation(false, { modeId: 'mode-creator' })}
        onCloseLightbox={() => setLightbox(null)}
        onNavigateRun={nextIndex => setLightbox(prev => (prev?.kind === 'run' ? { ...prev, index: nextIndex } : prev))}
        onStarToggle={media.handleStarToggle}
        onRerunRun={session.rerunRun}
        onDirectRun={setDirectRunDraft}
        onAddRunArtifactToChat={media.handleAddRunArtifactToChat}
        onAssetFavoriteToggle={media.handleAssetFavoriteToggle}
        onAssetRerun={session.rerunAsset}
        onAddAssetToChat={media.handleAddAssetToChat}
        onApplyRegionEdit={media.handleApplyRegionEdit}
        onSaveAssetAsMaterial={asset => { setLightbox(null); setSaveAssetTarget(asset) }}
        onSaveRunArtifactAsMaterial={media.handleSaveRunArtifactAsMaterial}
        onSelectLineageAsset={media.handleOpenAssetById}
        onCloseDirectRun={() => setDirectRunDraft(null)}
        onDirectRunSubmitted={res => { setGalleryExpanded(false); session.handleDirectRunSubmitted(res) }}
        onCloseSaveAsset={() => setSaveAssetTarget(null)}
        onSavedPersonalMaterial={() => {
          setSaveAssetTarget(null); setMaterialsRefreshVersion(v => v + 1); setRightPanelOpen(true); setRightPanelTab('materials')
        }}
        onCloseMaterialDetail={() => setMaterialDetail(null)}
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
              onToggleTheme={() => setTheme(t => (t === 'dark' ? 'light' : 'dark'))}
              onToggleRightPanel={() => { setRightPanelOpen(v => !v); setGalleryExpanded(false) }}
              onOpenRightPanelTab={tab => { setGalleryExpanded(false); setRightPanelOpen(true); setRightPanelTab(tab) }}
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
