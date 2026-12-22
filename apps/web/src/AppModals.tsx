import { lazy, Suspense } from 'react'
import type {
  AssetItemDto,
  DirectRunResult,
  GenerationRunDto,
  MaterialCollectionHitDto,
  MaterialHitDto,
  PublicSettings,
  RunArtifact,
  RunStatusDto,
} from '@atelier/shared'
import { ChunkErrorBoundary } from './components/index.js'
import { collectionToRefSelection, entryToRefSelection, MaterialDetailModal, PersonalMaterialModal } from './features/materials/index.js'
import type { MaterialRefSelection } from './features/materials/index.js'
import { DirectRunModal, LightboxModalHost } from './features/runs/index.js'
import type {
  DirectRunDraft,
  LightboxState,
  RegionEditDraft,
} from './features/runs/index.js'
import type { SettingsModalTab } from './features/settings/index.js'

const UsageDashboardModal = lazy(() =>
  import('./features/analytics/index.js').then(m => ({ default: m.UsageDashboardModal })),
)
const SettingsModal = lazy(() =>
  import('./features/settings/index.js').then(m => ({ default: m.SettingsModal })),
)

interface AppModalsProps {
  activeConversationId: string | null
  isBusy: boolean
  lightbox: LightboxState | null
  runsByPromptId: Map<string, GenerationRunDto>
  liveStatusByPromptId: Map<string, RunStatusDto>
  directRunDraft: DirectRunDraft | null
  saveAssetTarget: AssetItemDto | null
  materialDetail: { entry?: MaterialHitDto; collection?: MaterialCollectionHitDto } | null
  usageDashboardOpen: boolean
  onCloseUsageDashboard: () => void
  settingsOpen: boolean
  settings: PublicSettings | null
  settingsTab: SettingsModalTab
  onCloseSettings: () => void
  onSavedSettings: (next: PublicSettings) => void
  onPromptsMutated: () => void
  onDefaultModeApplied: (modeId: string) => void
  onStartModeCreator: () => void
  onCloseLightbox: () => void
  onNavigateRun: (nextIndex: number) => void
  onStarToggle: (promptId: string, starred: boolean) => Promise<boolean>
  onRerunRun: (artifact: RunArtifact, promptId: string) => void
  onDirectRun: (draft: DirectRunDraft) => void
  onAddRunArtifactToChat: (promptId: string, artifact: RunArtifact) => void
  onAssetFavoriteToggle: (asset: AssetItemDto) => Promise<void>
  onAssetRerun: (asset: AssetItemDto) => void
  onAddAssetToChat: (asset: AssetItemDto) => void
  onApplyRegionEdit: (draft: RegionEditDraft, instruction?: string) => void
  onSaveAssetAsMaterial: (asset: AssetItemDto) => void
  onSaveRunArtifactAsMaterial: (promptId: string, artifact: RunArtifact) => Promise<{ ok: boolean; error?: string } | void> | void
  onSelectLineageAsset: (assetId: string) => void
  onCloseDirectRun: () => void
  onDirectRunSubmitted: (res: DirectRunResult) => void
  onCloseSaveAsset: () => void
  onSavedPersonalMaterial: () => void
  onCloseMaterialDetail: () => void
  onAddMaterialToChat: (sel: MaterialRefSelection) => void
}

export function AppModals({
  activeConversationId,
  isBusy,
  lightbox,
  runsByPromptId,
  liveStatusByPromptId,
  directRunDraft,
  saveAssetTarget,
  materialDetail,
  usageDashboardOpen,
  onCloseUsageDashboard,
  settingsOpen,
  settings,
  settingsTab,
  onCloseSettings,
  onSavedSettings,
  onPromptsMutated,
  onDefaultModeApplied,
  onStartModeCreator,
  onCloseLightbox,
  onNavigateRun,
  onStarToggle,
  onRerunRun,
  onDirectRun,
  onAddRunArtifactToChat,
  onAssetFavoriteToggle,
  onAssetRerun,
  onAddAssetToChat,
  onApplyRegionEdit,
  onSaveAssetAsMaterial,
  onSaveRunArtifactAsMaterial,
  onSelectLineageAsset,
  onCloseDirectRun,
  onDirectRunSubmitted,
  onCloseSaveAsset,
  onSavedPersonalMaterial,
  onCloseMaterialDetail,
  onAddMaterialToChat,
}: AppModalsProps) {
  return (
    <>
      {lightbox && (
        <LightboxModalHost
          lightbox={lightbox}
          runsByPromptId={runsByPromptId}
          liveStatusByPromptId={liveStatusByPromptId}
          disabled={isBusy}
          onClose={onCloseLightbox}
          onNavigateRun={onNavigateRun}
          onStarToggle={(pid, s) => void onStarToggle(pid, s)}
          onRerunRun={onRerunRun}
          onDirectRun={onDirectRun}
          onAddRunArtifactToChat={onAddRunArtifactToChat}
          onAssetFavoriteToggle={asset => void onAssetFavoriteToggle(asset)}
          onAssetRerun={onAssetRerun}
          onAddAssetToChat={onAddAssetToChat}
          onApplyRegionEdit={onApplyRegionEdit}
          onSaveAssetAsMaterial={onSaveAssetAsMaterial}
          onSaveRunArtifactAsMaterial={onSaveRunArtifactAsMaterial}
          onSelectLineageAsset={onSelectLineageAsset}
        />
      )}

      {directRunDraft && (
        <DirectRunModal
          key={`${directRunDraft.workflowId}:${directRunDraft.sourcePromptId ?? directRunDraft.sourceAssetId ?? 'blank'}`}
          initial={directRunDraft}
          conversationId={activeConversationId}
          onClose={onCloseDirectRun}
          onSubmitted={onDirectRunSubmitted}
        />
      )}

      {saveAssetTarget && (
        <PersonalMaterialModal
          initial={{ mode: 'create', fromAsset: saveAssetTarget }}
          onClose={onCloseSaveAsset}
          onSaved={onSavedPersonalMaterial}
        />
      )}

      {materialDetail && (
        <MaterialDetailModal
          entry={materialDetail.entry}
          collection={materialDetail.collection}
          onClose={onCloseMaterialDetail}
          onAddEntryToChat={(entry, slot) => {
            onAddMaterialToChat(entryToRefSelection(entry, slot))
            onCloseMaterialDetail()
          }}
          onAddCollectionToChat={col => {
            onAddMaterialToChat(collectionToRefSelection(col))
            onCloseMaterialDetail()
          }}
        />
      )}
      {settingsOpen && settings && (
        <ChunkErrorBoundary label="设置弹窗" onDismiss={onCloseSettings}>
          <Suspense fallback={null}>
            <SettingsModal
              settings={settings}
              initialTab={settingsTab}
              activeConversationId={activeConversationId}
              onClose={onCloseSettings}
              onSaved={onSavedSettings}
              onPromptsMutated={onPromptsMutated}
              onDefaultModeApplied={onDefaultModeApplied}
              onStartModeCreator={onStartModeCreator}
            />
          </Suspense>
        </ChunkErrorBoundary>
      )}

      {usageDashboardOpen && (
        <ChunkErrorBoundary label="用量仪表盘" onDismiss={onCloseUsageDashboard}>
          <Suspense fallback={null}>
            <UsageDashboardModal onClose={onCloseUsageDashboard} />
          </Suspense>
        </ChunkErrorBoundary>
      )}
    </>
  )
}
