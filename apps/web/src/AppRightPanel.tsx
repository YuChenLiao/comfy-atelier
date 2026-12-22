import { lazy, Suspense } from 'react'
import { Loader2 } from 'lucide-react'
import type { AssetItemDto, PublicSettings, WorkbenchStatusDto } from '@atelier/shared'
import { ChunkErrorBoundary } from './components/index.js'
import { AssetsPanel } from './features/assets/index.js'
import { KnowledgePanel } from './features/knowledge/index.js'
import { RightPanelSlot } from './features/layout/index.js'
import type { RightPanelTab } from './features/layout/index.js'
import { MaterialsPanel } from './features/materials/index.js'
import type { MaterialRefSelection } from './features/materials/index.js'
import type { DirectRunDraft } from './features/runs/index.js'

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
  activeTab: RightPanelTab
  expanded: boolean
  isBusy: boolean
  latestAsset: AssetItemDto | null
  runninghubMode: boolean
  materialsRefreshVersion: number
  workflowsRefreshVersion: number
  ragRefreshVersion: number
  computeRefreshVersion: number
  onTabChange: (tab: RightPanelTab) => void
  onToggleExpand: () => void
  onCollapseExpand: () => void
  onClose: () => void
  onOpenAssetLightbox: (asset: AssetItemDto) => void
  onRerunAsset: (asset: AssetItemDto) => void
  onDirectRun: (draft: DirectRunDraft) => void
  onAddAssetToChat: (asset: AssetItemDto) => void
  onSaveAssetAsMaterial: (asset: AssetItemDto) => void
  onAddMaterialToChat: (sel: MaterialRefSelection) => void
  onUseWorkflowInChat: (workflowId: string) => void
  onRefreshWorkbench: () => void
  onOpenEmbeddingSettings: () => void
  onOpenAssetById: (assetId: string) => void
  onOpenMaterialByRef: (ref: string, kind: 'entry' | 'collection') => void
  onComputeChanged: () => void
  onRunConfigSettingsSync: (patch: Partial<PublicSettings>) => void
}

export function AppRightPanel({
  workbench,
  runsCount,
  activeTab,
  expanded,
  isBusy,
  latestAsset,
  runninghubMode,
  materialsRefreshVersion,
  workflowsRefreshVersion,
  ragRefreshVersion,
  computeRefreshVersion,
  onTabChange,
  onToggleExpand,
  onCollapseExpand,
  onClose,
  onOpenAssetLightbox,
  onRerunAsset,
  onDirectRun,
  onAddAssetToChat,
  onSaveAssetAsMaterial,
  onAddMaterialToChat,
  onUseWorkflowInChat,
  onRefreshWorkbench,
  onOpenEmbeddingSettings,
  onOpenAssetById,
  onOpenMaterialByRef,
  onComputeChanged,
  onRunConfigSettingsSync,
}: AppRightPanelProps) {
  return (
    <RightPanelSlot
      workbench={workbench}
      runsCount={runsCount}
      activeTab={activeTab}
      expanded={expanded}
      onTabChange={onTabChange}
      onCollapseExpand={onCollapseExpand}
      onClose={onClose}
      gallerySlot={(
        <AssetsPanel
          expanded={expanded}
          disabled={isBusy}
          latestAsset={latestAsset}
          onToggleExpand={onToggleExpand}
          onOpenLightbox={onOpenAssetLightbox}
          onRerunAsset={onRerunAsset}
          onDirectRunAsset={asset => onDirectRun({ workflowId: asset.workflowId, initialVars: asset.vars, sourceAssetId: asset.id })}
          onAddToChat={onAddAssetToChat}
          onSaveAsMaterial={onSaveAssetAsMaterial}
        />
      )}
      materialsSlot={(
        <MaterialsPanel
          expanded={expanded}
          refreshVersion={materialsRefreshVersion}
          onToggleExpand={onToggleExpand}
          onAddMaterialToChat={onAddMaterialToChat}
        />
      )}
      workflowsSlot={(
        <ChunkErrorBoundary label="工作流面板">
          <Suspense fallback={<PanelLoadingFallback />}>
            <WorkflowsPanel
              expanded={expanded}
              refreshVersion={workflowsRefreshVersion}
              workflowBundleCap={workbench?.capabilities.workflowBundle !== false}
              runninghubMode={runninghubMode}
              onToggleExpand={onToggleExpand}
              onUseInChat={onUseWorkflowInChat}
              onDirectRun={(workflowId, title) => onDirectRun({ workflowId, title })}
              onWorkflowsChanged={onRefreshWorkbench}
            />
          </Suspense>
        </ChunkErrorBoundary>
      )}
      knowledgeSlot={(
        <KnowledgePanel
          active={activeTab === 'knowledge'}
          expanded={expanded}
          refreshVersion={ragRefreshVersion}
          onToggleExpand={onToggleExpand}
          onOpenEmbeddingSettings={onOpenEmbeddingSettings}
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
              refreshVersion={computeRefreshVersion}
              onToggleExpand={onToggleExpand}
              onComputeChanged={onComputeChanged}
              onRunConfigSettingsSync={onRunConfigSettingsSync}
            />
          </Suspense>
        </ChunkErrorBoundary>
      )}
    />
  )
}
