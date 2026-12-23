import { lazy, Suspense, useCallback } from 'react'
import type {
  AssetItemDto,
  DirectRunResult,
  GenerationRunDto,
  PublicSettings,
  RunArtifact,
  RunStatusDto,
} from '@atelier/shared'
import { ChunkErrorBoundary } from './components/index.js'
import { collectionToRefSelection, entryToRefSelection, MaterialDetailModal, PersonalMaterialModal } from './features/materials/index.js'
import type { MaterialRefSelection } from './features/materials/index.js'
import { DirectRunModal, LightboxModalHost } from './features/runs/index.js'
import type { RegionEditDraft } from './features/runs/index.js'
import { invalidateDomains } from './state/query-cache.js'
import { useWorkbenchUiStore } from './state/workbench-ui-store.js'

const UsageDashboardModal = lazy(() =>
  import('./features/analytics/index.js').then(m => ({ default: m.UsageDashboardModal })),
)
const SettingsModal = lazy(() =>
  import('./features/settings/index.js').then(m => ({ default: m.SettingsModal })),
)

interface AppModalsProps {
  activeConversationId: string | null
  isBusy: boolean
  runsByPromptId: Map<string, GenerationRunDto>
  liveStatusByPromptId: Map<string, RunStatusDto>
  settings: PublicSettings | null
  onSavedSettings: (next: PublicSettings) => void
  onPromptsMutated: () => void
  onDefaultModeApplied: (modeId: string) => void
  onStartModeCreator: () => void
  onStarToggle: (promptId: string, starred: boolean) => Promise<boolean>
  onRerunRun: (artifact: RunArtifact, promptId: string) => void
  onAddRunArtifactToChat: (promptId: string, artifact: RunArtifact) => void
  onAssetFavoriteToggle: (asset: AssetItemDto) => Promise<void>
  onAssetRerun: (asset: AssetItemDto) => void
  onAddAssetToChat: (asset: AssetItemDto) => void
  onApplyRegionEdit: (draft: RegionEditDraft, instruction?: string) => void
  onSaveRunArtifactAsMaterial: (promptId: string, artifact: RunArtifact) => Promise<{ ok: boolean; error?: string } | void> | void
  onSelectLineageAsset: (assetId: string) => void
  onDirectRunSubmitted: (res: DirectRunResult) => void
  onAddMaterialToChat: (sel: MaterialRefSelection) => void
}

export function AppModals({
  activeConversationId,
  isBusy,
  runsByPromptId,
  liveStatusByPromptId,
  settings,
  onSavedSettings,
  onPromptsMutated,
  onDefaultModeApplied,
  onStartModeCreator,
  onStarToggle,
  onRerunRun,
  onAddRunArtifactToChat,
  onAssetFavoriteToggle,
  onAssetRerun,
  onAddAssetToChat,
  onApplyRegionEdit,
  onSaveRunArtifactAsMaterial,
  onSelectLineageAsset,
  onDirectRunSubmitted,
  onAddMaterialToChat,
}: AppModalsProps) {
  const lightbox = useWorkbenchUiStore(s => s.lightbox)
  const directRunDraft = useWorkbenchUiStore(s => s.directRunDraft)
  const saveAssetTarget = useWorkbenchUiStore(s => s.saveAssetTarget)
  const materialDetail = useWorkbenchUiStore(s => s.materialDetail)
  const usageDashboardOpen = useWorkbenchUiStore(s => s.usageDashboardOpen)
  const settingsOpen = useWorkbenchUiStore(s => s.settingsOpen)
  const settingsTab = useWorkbenchUiStore(s => s.settingsTab)

  const setLightbox = useWorkbenchUiStore(s => s.setLightbox)
  const navigateRunLightbox = useWorkbenchUiStore(s => s.navigateRunLightbox)
  const setDirectRunDraft = useWorkbenchUiStore(s => s.setDirectRunDraft)
  const setSaveAssetTarget = useWorkbenchUiStore(s => s.setSaveAssetTarget)
  const setMaterialDetail = useWorkbenchUiStore(s => s.setMaterialDetail)
  const setUsageDashboardOpen = useWorkbenchUiStore(s => s.setUsageDashboardOpen)
  const closeSettings = useWorkbenchUiStore(s => s.closeSettings)
  const openRightPanelTab = useWorkbenchUiStore(s => s.openRightPanelTab)
  const setGalleryExpanded = useWorkbenchUiStore(s => s.setGalleryExpanded)
  const closeLightbox = useCallback(() => setLightbox(null), [setLightbox])

  return (
    <>
      {lightbox && (
        <LightboxModalHost
          lightbox={lightbox}
          runsByPromptId={runsByPromptId}
          liveStatusByPromptId={liveStatusByPromptId}
          disabled={isBusy}
          onClose={closeLightbox}
          onNavigateRun={navigateRunLightbox}
          onStarToggle={(pid, s) => void onStarToggle(pid, s)}
          onRerunRun={onRerunRun}
          onDirectRun={setDirectRunDraft}
          onAddRunArtifactToChat={onAddRunArtifactToChat}
          onAssetFavoriteToggle={asset => void onAssetFavoriteToggle(asset)}
          onAssetRerun={onAssetRerun}
          onAddAssetToChat={onAddAssetToChat}
          onApplyRegionEdit={onApplyRegionEdit}
          onSaveAssetAsMaterial={asset => { setLightbox(null); setSaveAssetTarget(asset) }}
          onSaveRunArtifactAsMaterial={onSaveRunArtifactAsMaterial}
          onSelectLineageAsset={onSelectLineageAsset}
        />
      )}

      {directRunDraft && (
        <DirectRunModal
          key={`${directRunDraft.workflowId}:${directRunDraft.sourcePromptId ?? directRunDraft.sourceAssetId ?? 'blank'}`}
          initial={directRunDraft}
          conversationId={activeConversationId}
          onClose={() => setDirectRunDraft(null)}
          onSubmitted={res => { setGalleryExpanded(false); onDirectRunSubmitted(res) }}
        />
      )}

      {saveAssetTarget && (
        <PersonalMaterialModal
          initial={{ mode: 'create', fromAsset: saveAssetTarget }}
          onClose={() => setSaveAssetTarget(null)}
          onSaved={() => {
            setSaveAssetTarget(null)
            invalidateDomains('materials')
            openRightPanelTab('materials')
          }}
        />
      )}

      {materialDetail && (
        <MaterialDetailModal
          entry={materialDetail.entry}
          collection={materialDetail.collection}
          onClose={() => setMaterialDetail(null)}
          onAddEntryToChat={(entry, slot) => {
            onAddMaterialToChat(entryToRefSelection(entry, slot))
            setMaterialDetail(null)
          }}
          onAddCollectionToChat={col => {
            onAddMaterialToChat(collectionToRefSelection(col))
            setMaterialDetail(null)
          }}
        />
      )}

      {settingsOpen && settings && (
        <ChunkErrorBoundary label="设置弹窗" onDismiss={closeSettings}>
          <Suspense fallback={null}>
            <SettingsModal
              settings={settings}
              initialTab={settingsTab}
              activeConversationId={activeConversationId}
              onClose={closeSettings}
              onSaved={onSavedSettings}
              onPromptsMutated={onPromptsMutated}
              onDefaultModeApplied={onDefaultModeApplied}
              onStartModeCreator={onStartModeCreator}
            />
          </Suspense>
        </ChunkErrorBoundary>
      )}

      {usageDashboardOpen && (
        <ChunkErrorBoundary label="用量仪表盘" onDismiss={() => setUsageDashboardOpen(false)}>
          <Suspense fallback={null}>
            <UsageDashboardModal onClose={() => setUsageDashboardOpen(false)} />
          </Suspense>
        </ChunkErrorBoundary>
      )}
    </>
  )
}
