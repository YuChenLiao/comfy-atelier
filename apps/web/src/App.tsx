import { useEffect, useRef, useState } from 'react'
import { Upload } from 'lucide-react'
import type {
  AssetItemDto,
  AssetRefPart,
  MaterialCollectionHitDto,
  MaterialHitDto,
  MaterialRefPart,
  RunArtifact,
  RunStatusDto,
} from '@atelier/shared'
import { api } from './api/client.js'
import { AssetsPanel } from './features/assets/index.js'
import { ChatTimeline, Composer, useChatSession } from './features/chat/index.js'
import type { ComposerHandle } from './features/chat/index.js'
import { KnowledgePanel } from './features/knowledge/index.js'
import { RightPanelSlot, Sidebar, TopStatusBar } from './features/layout/index.js'
import type { AtelierTheme, RightPanelTab } from './features/layout/index.js'
import {
  collectionToRefSelection,
  entryToRefSelection,
  MaterialDetailModal,
  MaterialsPanel,
  PersonalMaterialModal,
} from './features/materials/index.js'
import type { MaterialRefSelection } from './features/materials/index.js'
import { ArtifactLightbox, mergeStatusMonotonic, resolveRunArtifactsToAssets } from './features/runs/index.js'
import type { BatchAddToChatOutcome, BatchLightboxItem, RegionEditDraft } from './features/runs/index.js'
import { SettingsModal } from './features/settings/index.js'
import type { SettingsModalTab } from './features/settings/index.js'
import { WorkflowsPanel } from './features/workflows/index.js'

function readStorage(key: string): string | null {
  try { return localStorage.getItem(key) } catch { return null }
}

type LightboxState =
  | { kind: 'run'; items: BatchLightboxItem[]; index: number }
  | { kind: 'asset'; asset: AssetItemDto }

export function App() {
  const session = useChatSession()
  const [settingsOpen, setSettingsOpen] = useState(false)
  const [settingsTab, setSettingsTab] = useState<SettingsModalTab>('llm')
  const [lightbox, setLightbox] = useState<LightboxState | null>(null)
  const [theme, setTheme] = useState<AtelierTheme>(() => (readStorage('atelier-theme') === 'dark' ? 'dark' : 'light'))
  const [rightPanelOpen, setRightPanelOpen] = useState<boolean>(() => readStorage('atelier-right-panel') !== 'closed')
  const [rightPanelTab, setRightPanelTab] = useState<RightPanelTab>('gallery')
  const [galleryExpanded, setGalleryExpanded] = useState(false)
  const [materialsRefreshVersion, setMaterialsRefreshVersion] = useState(0)
  const [workflowsRefreshVersion, setWorkflowsRefreshVersion] = useState(0)
  const [ragRefreshVersion, setRagRefreshVersion] = useState(0)
  const [saveAssetTarget, setSaveAssetTarget] = useState<AssetItemDto | null>(null)
  const [materialDetail, setMaterialDetail] = useState<{
    entry?: MaterialHitDto
    collection?: MaterialCollectionHitDto
  } | null>(null)
  const [isDraggingFiles, setIsDraggingFiles] = useState(false)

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
  }, [session.activeId])

  const handleStarToggle = async (promptId: string, starred: boolean): Promise<boolean> => {
    try {
      const updated = await api.toggleStar(promptId, starred)
      session.setRunsByPromptId(prev => new Map(prev).set(promptId, updated))
      return true
    } catch (err) {
      session.setErrorBanner(`更新收藏状态失败：${err instanceof Error ? err.message : String(err)}`)
      return false
    }
  }

  const handleAssetFavoriteToggle = async (asset: AssetItemDto): Promise<void> => {
    const updated = await api.toggleAssetFavorite(asset.id, !asset.favorite)
    setLightbox(prev => (prev?.kind === 'asset' && prev.asset.id === updated.id ? { kind: 'asset', asset: updated } : prev))
  }

  const handleAddAssetToChat = (asset: AssetItemDto): void => {
    composerRef.current?.addAssetRef(asset)
    if (galleryExpanded) setGalleryExpanded(false)
  }

  const handleApplyRegionEdit = (draft: RegionEditDraft, instruction?: string): void => {
    const added = composerRef.current?.addRegionEdit(draft)
    if (added && instruction) composerRef.current?.insertText(instruction)
    setLightbox(null)
    if (galleryExpanded) setGalleryExpanded(false)
  }

  const handleAddMaterialToChat = (selection: MaterialRefSelection): void => {
    composerRef.current?.addMaterialRef(selection)
    if (galleryExpanded) setGalleryExpanded(false)
  }

  const handleUseWorkflowInChat = (workflowId: string): void => {
    composerRef.current?.insertText(`请使用工作流 ${workflowId}：`)
    if (galleryExpanded) setGalleryExpanded(false)
  }

  const handleOpenMaterialByRef = (ref: string, kind: 'entry' | 'collection'): void => {
    if (kind === 'collection') {
      void api.getMaterialCollection(ref).then(res => {
        setMaterialDetail({ collection: res.collection })
      }).catch(err => {
        session.setErrorBanner(`无法打开合集详情：${err instanceof Error ? err.message : String(err)}`)
      })
      return
    }
    void api.getMaterialEntry(ref).then(res => {
      setMaterialDetail({ entry: res.entry })
    }).catch(err => {
      session.setErrorBanner(`无法打开素材详情：${err instanceof Error ? err.message : String(err)}`)
    })
  }

  const handleOpenMaterialRef = (refPart: MaterialRefPart): void => {
    handleOpenMaterialByRef(refPart.ref, refPart.kind)
  }

  const handleAddRunArtifactsToChat = async (
    items: Array<{ promptId: string; artifact: RunArtifact }>,
  ): Promise<BatchAddToChatOutcome> => {
    try {
      const { assets, missingCount } = await resolveRunArtifactsToAssets(items)
      if (assets.length === 0) {
        session.setErrorBanner('选中产物尚未入库或已被移入回收站，暂时无法以资产引用加入对话')
        return { added: 0, skippedLimit: 0, missingCount }
      }
      const res = composerRef.current?.addAssetRefs(assets) ?? { added: 0, skippedDuplicate: 0, skippedLimit: 0 }
      if (missingCount > 0) {
        session.setErrorBanner(`已加入 ${res.added} 张引用，另有 ${missingCount} 张尚未入库`)
      }
      return { added: res.added, skippedDuplicate: res.skippedDuplicate, skippedLimit: res.skippedLimit, missingCount }
    } catch (err) {
      session.setErrorBanner(`引用资产失败：${err instanceof Error ? err.message : String(err)}`)
      return { added: 0, skippedLimit: 0, missingCount: items.length }
    }
  }

  const handleAddRunArtifactToChat = (promptId: string, artifact: RunArtifact): void => {
    void handleAddRunArtifactsToChat([{ promptId, artifact }])
  }

  const handleOpenAssetById = (assetId: string): void => {
    void api.inspectAsset(assetId).then(inspected => {
      setLightbox({
        kind: 'asset',
        asset: {
          id: inspected.assetId,
          filePath: inspected.filePath,
          fileName: inspected.fileName,
          kind: inspected.kind,
          mime: inspected.mime,
          bytes: null,
          width: inspected.width,
          height: inspected.height,
          promptId: inspected.promptId,
          conversationId: session.activeId,
          workflowId: inspected.workflowId,
          checkpoint: inspected.checkpoint,
          positivePrompt: inspected.positivePrompt,
          negativePrompt: inspected.negativePrompt,
          seed: inspected.seed,
          vars: inspected.vars,
          favorite: inspected.favorite,
          trashedAt: null,
          createdAt: new Date().toISOString(),
        },
      })
    }).catch(err => {
      session.setErrorBanner(`无法打开引用资产详情：${err instanceof Error ? err.message : String(err)}`)
    })
  }

  const handleOpenAssetRef = (refPart: AssetRefPart): void => {
    handleOpenAssetById(refPart.assetId)
  }

  return (
    <div className="flex h-screen w-screen overflow-hidden bg-[var(--at-canvas)] text-[var(--at-ink)]">
      <Sidebar
        conversations={session.conversations}
        activeId={session.activeId}
        streamingIds={session.streams.streamingIds}
        onSelect={session.selectConversation}
        onCreate={() => void session.createConversation(false)}
        onDelete={id => void session.deleteConversation(id)}
        onOpenSettings={() => {
          setSettingsTab('llm')
          setSettingsOpen(true)
        }}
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
          onToggleRightPanel={() => {
            setRightPanelOpen(prev => !prev)
            setGalleryExpanded(false)
          }}
          onRefreshWorkbench={session.refreshWorkbench}
          onWorkflowsBootstrapped={() => setWorkflowsRefreshVersion(v => v + 1)}
        />

        {session.errorBanner && (
          <div className="border-b border-rose-500/25 bg-rose-500/10 px-4 py-2 text-xs text-rose-700 dark:text-rose-200">
            {session.errorBanner}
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
          isStreaming={session.streams.isStreaming}
          disabled={session.isBusy}
          onOpenLightbox={(artifact, run) => setLightbox({ kind: 'run', items: [{ promptId: run.promptId, artifact, fallbackRun: run }], index: 0 })}
          onOpenBatchLightbox={(items, index) => setLightbox({ kind: 'run', items, index })}
          onOpenAssetRef={handleOpenAssetRef}
          onOpenAssetById={handleOpenAssetById}
          onOpenMaterialRef={handleOpenMaterialRef}
          onOpenMaterialByRef={handleOpenMaterialByRef}
          onUseWorkflow={handleUseWorkflowInChat}
          onAddRunArtifactToChat={handleAddRunArtifactToChat}
          onAddBatchToChat={handleAddRunArtifactsToChat}
          onRerun={session.rerunRun}
          onStarToggle={handleStarToggle}
          onSuggestionClick={text => {
            if (!session.isBusy) void session.sendMessage(text, [])
          }}
        />

        <Composer
          ref={composerRef}
          disabled={session.isBusy}
          isStreaming={session.streams.isStreaming}
          model={session.model}
          models={session.models}
          onModelSelect={(nextModel, nextProvider) => {
            if (session.isBusy) return
            session.setModel(nextModel)
            if (nextProvider) session.setProvider(nextProvider)
          }}
          onSend={(text, attachments, assetIds, materialRefs, regionEdits) =>
            session.sendMessage(text, attachments, assetIds, materialRefs, regionEdits)}
          onStop={() => {
            session.streams.abortStream(session.activeId)
            if (session.activeId) void api.abortConversationTurn(session.activeId).catch(() => {})
          }}
        />
      </main>

      {rightPanelOpen && (
        <RightPanelSlot
          workbench={session.workbench}
          runsCount={session.runsByPromptId.size}
          activeTab={rightPanelTab}
          expanded={galleryExpanded}
          onTabChange={setRightPanelTab}
          onCollapseExpand={() => setGalleryExpanded(false)}
          onClose={() => {
            setGalleryExpanded(false)
            setRightPanelOpen(false)
          }}
          gallerySlot={(
            <AssetsPanel
              expanded={galleryExpanded}
              disabled={session.isBusy}
              latestAsset={session.latestAsset}
              onToggleExpand={() => setGalleryExpanded(v => !v)}
              onOpenLightbox={asset => setLightbox({ kind: 'asset', asset })}
              onRerunAsset={session.rerunAsset}
              onAddToChat={handleAddAssetToChat}
              onSaveAsMaterial={asset => setSaveAssetTarget(asset)}
            />
          )}
          materialsSlot={(
            <MaterialsPanel
              expanded={galleryExpanded}
              refreshVersion={materialsRefreshVersion}
              onToggleExpand={() => setGalleryExpanded(v => !v)}
              onAddMaterialToChat={handleAddMaterialToChat}
            />
          )}
          workflowsSlot={(
            <WorkflowsPanel
              expanded={galleryExpanded}
              refreshVersion={workflowsRefreshVersion}
              workflowBundleCap={session.workbench?.capabilities.workflowBundle !== false}
              onToggleExpand={() => setGalleryExpanded(v => !v)}
              onUseInChat={handleUseWorkflowInChat}
              onWorkflowsChanged={session.refreshWorkbench}
            />
          )}
          knowledgeSlot={(
            <KnowledgePanel
              active={rightPanelTab === 'knowledge'}
              expanded={galleryExpanded}
              refreshVersion={ragRefreshVersion}
              onToggleExpand={() => setGalleryExpanded(v => !v)}
              onOpenEmbeddingSettings={() => {
                setSettingsTab('embedding')
                setSettingsOpen(true)
              }}
              onUseWorkflow={handleUseWorkflowInChat}
              onOpenAssetById={handleOpenAssetById}
              onOpenMaterialByRef={handleOpenMaterialByRef}
            />
          )}
        />
      )}

      {settingsOpen && session.settings && (
        <SettingsModal
          settings={session.settings}
          initialTab={settingsTab}
          onClose={() => setSettingsOpen(false)}
          onSaved={next => {
            session.setSettings(next)
            session.setProvider(next.defaultProvider)
            session.setModel(next.defaultModel)
            setRagRefreshVersion(v => v + 1)
            void session.refreshModels()
          }}
        />
      )}

      {lightbox && (() => {
        if (lightbox.kind === 'asset') {
          return (
            <ArtifactLightbox
              asset={lightbox.asset}
              disabled={session.isBusy}
              onClose={() => setLightbox(null)}
              onAssetFavoriteToggle={asset => void handleAssetFavoriteToggle(asset)}
              onAssetRerun={session.rerunAsset}
              onAddAssetToChat={handleAddAssetToChat}
              onApplyRegionEdit={handleApplyRegionEdit}
            />
          )
        }
        const activeItem = lightbox.items[lightbox.index] ?? lightbox.items[0]
        if (!activeItem) return null
        const dbRun = session.runsByPromptId.get(activeItem.promptId)
        const liveRun = session.liveStatusByPromptId.get(activeItem.promptId)
        const authoritativeStar = dbRun?.starred ?? activeItem.fallbackRun.starred
        let resolvedRun: RunStatusDto = activeItem.fallbackRun
        if (dbRun) {
          resolvedRun = mergeStatusMonotonic(resolvedRun, {
            promptId: dbRun.promptId,
            state: dbRun.state,
            workflowId: dbRun.workflowId,
            vars: dbRun.vars,
            artifacts: dbRun.artifacts,
            starred: dbRun.starred,
            error: dbRun.error ?? undefined,
          }, authoritativeStar)
        }
        if (liveRun) {
          resolvedRun = mergeStatusMonotonic(resolvedRun, liveRun, authoritativeStar)
        }
        const foundIdx = (resolvedRun.artifacts ?? []).findIndex(a => a.path === activeItem.artifact.path)
        return (
          <ArtifactLightbox
            artifact={activeItem.artifact}
            artifactIndex={foundIdx >= 0 ? foundIdx : undefined}
            run={resolvedRun}
            disabled={session.isBusy}
            batchNav={lightbox.items.length > 1 ? {
              index: lightbox.index,
              total: lightbox.items.length,
              onNavigate: nextIndex => setLightbox(prev => (prev?.kind === 'run' ? { ...prev, index: nextIndex } : prev)),
            } : undefined}
            onClose={() => setLightbox(null)}
            onStarToggle={(pid, s) => void handleStarToggle(pid, s)}
            onRerun={session.rerunRun}
            onAddRunArtifactToChat={handleAddRunArtifactToChat}
            onApplyRegionEdit={handleApplyRegionEdit}
          />
        )
      })()}
      {saveAssetTarget && (
        <PersonalMaterialModal
          initial={{ mode: 'create', fromAsset: saveAssetTarget }}
          onClose={() => setSaveAssetTarget(null)}
          onSaved={() => {
            setSaveAssetTarget(null)
            setMaterialsRefreshVersion(v => v + 1)
            setRightPanelOpen(true)
            setRightPanelTab('materials')
          }}
        />
      )}

      {materialDetail && (
        <MaterialDetailModal
          entry={materialDetail.entry}
          collection={materialDetail.collection}
          onClose={() => setMaterialDetail(null)}
          onAddEntryToChat={(entry, slot) => {
            handleAddMaterialToChat(entryToRefSelection(entry, slot))
            setMaterialDetail(null)
          }}
          onAddCollectionToChat={col => {
            handleAddMaterialToChat(collectionToRefSelection(col))
            setMaterialDetail(null)
          }}
        />
      )}
    </div>
  )
}
