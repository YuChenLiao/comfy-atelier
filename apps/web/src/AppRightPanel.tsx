import { lazy, Suspense } from 'react'
import { Loader2 } from 'lucide-react'
import type { AssetItemDto, PublicSettings, WorkbenchStatusDto } from '@atelier/shared'
import { ChunkErrorBoundary } from './components/index.js'
import { AssetsPanel } from './features/assets/index.js'
import { KnowledgePanel } from './features/knowledge/index.js'
import { RightPanelSlot } from './features/layout/index.js'
import { MaterialsPanel } from './features/materials/index.js'
import type { MaterialRefSelection } from './features/materials/index.js'
import { useWorkbenchUiStore } from './state/workbench-ui-store.js'

const ComputePanel = lazy(() => import('./features/compute/index.js').then(m => ({ default: m.ComputePanel })))
const WorkflowsPanel = lazy(() => import('./features/workflows/index.js').then(m => ({ default: m.WorkflowsPanel })))

function PanelLoadingFallback() {
  return (
    <div className="flex h-full items-center justify-center gap-1.5 p-6 text-xs text-[var(--at-ink-muted)]">
      <Loader2 className="h-3.5 w-3.5 animate-spin" />
      <span>加载面板中…</span>
    </div>
  )
}

interface AppRightPanelProps {
  workbench: WorkbenchStatusDto | null
  runsCount: number
  isBusy: boolean
  latestAsset: AssetItemDto | null
  runninghubMode: boolean
  onRerunAsset: (asset: AssetItemDto) => void
  onAddAssetToChat: (asset: AssetItemDto) => void
  onAddMaterialToChat: (sel: MaterialRefSelection) => void
  onUseWorkflowInChat: (workflowId: string) => void
  onRefreshWorkbench: () => void
  onOpenAssetById: (assetId: string) => void
  onOpenMaterialByRef: (ref: string, kind: 'entry' | 'collection') => void
  onComputeChanged: () => void
  onRunConfigSettingsSync: (patch: Partial<PublicSettings>) => void
}

export function AppRightPanel({
  workbench,
  runsCount,
  isBusy,
  latestAsset,
  runninghubMode,
  onRerunAsset,
  onAddAssetToChat,
  onAddMaterialToChat,
  onUseWorkflowInChat,
  onRefreshWorkbench,
  onOpenAssetById,
  onOpenMaterialByRef,
  onComputeChanged,
  onRunConfigSettingsSync,
}: AppRightPanelProps) {
  const activeTab = useWorkbenchUiStore(s => s.rightPanelTab)
  const expanded = useWorkbenchUiStore(s => s.galleryExpanded)
  const setRightPanelTab = useWorkbenchUiStore(s => s.setRightPanelTab)
  const toggleGalleryExpanded = useWorkbenchUiStore(s => s.toggleGalleryExpanded)
  const setGalleryExpanded = useWorkbenchUiStore(s => s.setGalleryExpanded)
  const setRightPanelOpen = useWorkbenchUiStore(s => s.setRightPanelOpen)
  const setLightbox = useWorkbenchUiStore(s => s.setLightbox)
  const setDirectRunDraft = useWorkbenchUiStore(s => s.setDirectRunDraft)
  const setSaveAssetTarget = useWorkbenchUiStore(s => s.setSaveAssetTarget)
  const openSettings = useWorkbenchUiStore(s => s.openSettings)

  return (
    <RightPanelSlot
      workbench={workbench}
      runsCount={runsCount}
      activeTab={activeTab}
      expanded={expanded}
      onTabChange={setRightPanelTab}
      onCollapseExpand={() => setGalleryExpanded(false)}
      onClose={() => setRightPanelOpen(false)}
      gallerySlot={(
        <AssetsPanel
          expanded={expanded}
          disabled={isBusy}
          latestAsset={latestAsset}
          onToggleExpand={toggleGalleryExpanded}
          onOpenLightbox={asset => setLightbox({ kind: 'asset', asset })}
          onRerunAsset={onRerunAsset}
          onDirectRunAsset={asset => setDirectRunDraft({ workflowId: asset.workflowId, initialVars: asset.vars, sourceAssetId: asset.id })}
          onAddToChat={onAddAssetToChat}
          onSaveAsMaterial={setSaveAssetTarget}
        />
      )}
      materialsSlot={(
        <MaterialsPanel
          expanded={expanded}
          onToggleExpand={toggleGalleryExpanded}
          onAddMaterialToChat={onAddMaterialToChat}
        />
      )}
      workflowsSlot={(
        <ChunkErrorBoundary label="工作流面板">
          <Suspense fallback={<PanelLoadingFallback />}>
            <WorkflowsPanel
              expanded={expanded}
              workflowBundleCap={workbench?.capabilities.workflowBundle !== false}
              runninghubMode={runninghubMode}
              onToggleExpand={toggleGalleryExpanded}
              onUseInChat={onUseWorkflowInChat}
              onDirectRun={(workflowId, title) => setDirectRunDraft({ workflowId, title })}
              onWorkflowsChanged={onRefreshWorkbench}
            />
          </Suspense>
        </ChunkErrorBoundary>
      )}
      knowledgeSlot={(
        <KnowledgePanel
          active={activeTab === 'knowledge'}
          expanded={expanded}
          onToggleExpand={toggleGalleryExpanded}
          onOpenEmbeddingSettings={() => openSettings('embedding')}
          onUseWorkflow={onUseWorkflowInChat}
          onOpenAssetById={onOpenAssetById}
          onOpenMaterialByRef={onOpenMaterialByRef}
        />
      )}
      computeSlot={(
        <ChunkErrorBoundary label="运行配置面板">
          <Suspense fallback={<PanelLoadingFallback />}>
            <ComputePanel
              expanded={expanded}
              onToggleExpand={toggleGalleryExpanded}
              onComputeChanged={onComputeChanged}
              onRunConfigSettingsSync={onRunConfigSettingsSync}
            />
          </Suspense>
        </ChunkErrorBoundary>
      )}
    />
  )
}
