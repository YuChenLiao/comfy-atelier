import type { AssetItemDto, GenerationRunDto, RunArtifact, RunStatusDto } from '@atelier/shared'
import { ArtifactLightbox } from './ArtifactLightbox.js'
import type { DirectRunDraft } from './DirectRunModal.js'
import type { BatchLightboxItem } from './batch-grid.js'
import type { RegionEditDraft } from './mask-canvas-utils.js'
import { mergeStatusMonotonic } from './useBatchRunStatuses.js'

export type LightboxState =
  | { kind: 'run'; items: BatchLightboxItem[]; index: number }
  | { kind: 'asset'; asset: AssetItemDto }

interface LightboxModalHostProps {
  lightbox: LightboxState | null
  runsByPromptId: Map<string, GenerationRunDto>
  liveStatusByPromptId: Map<string, RunStatusDto>
  disabled: boolean
  onClose: () => void
  onNavigateRun: (nextIndex: number) => void
  onStarToggle: (promptId: string, starred: boolean) => void
  onRerunRun: (artifact: RunArtifact, promptId: string) => void
  onDirectRun?: (draft: DirectRunDraft) => void
  onAddRunArtifactToChat: (promptId: string, artifact: RunArtifact) => void
  onAssetFavoriteToggle: (asset: AssetItemDto) => void
  onAssetRerun: (asset: AssetItemDto) => void
  onAddAssetToChat: (asset: AssetItemDto) => void
  onApplyRegionEdit: (draft: RegionEditDraft, instruction?: string) => void
  onSaveAssetAsMaterial?: (asset: AssetItemDto) => void
  onSaveRunArtifactAsMaterial?: (promptId: string, artifact: RunArtifact) => Promise<{ ok: boolean; error?: string } | void> | void
}

export function LightboxModalHost({
  lightbox,
  runsByPromptId,
  liveStatusByPromptId,
  disabled,
  onClose,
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
}: LightboxModalHostProps) {
  if (!lightbox) return null

  if (lightbox.kind === 'asset') {
    return (
      <ArtifactLightbox
        asset={lightbox.asset}
        disabled={disabled}
        onClose={onClose}
        onAssetFavoriteToggle={onAssetFavoriteToggle}
        onAssetRerun={onAssetRerun}
        onDirectRun={onDirectRun}
        onAddAssetToChat={onAddAssetToChat}
        onApplyRegionEdit={onApplyRegionEdit}
        onSaveAssetAsMaterial={onSaveAssetAsMaterial}
      />
    )
  }

  const activeItem = lightbox.items[lightbox.index] ?? lightbox.items[0]
  if (!activeItem) return null
  const dbRun = runsByPromptId.get(activeItem.promptId)
  const liveRun = liveStatusByPromptId.get(activeItem.promptId)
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
      disabled={disabled}
      batchNav={lightbox.items.length > 1 ? {
        index: lightbox.index,
        total: lightbox.items.length,
        onNavigate: onNavigateRun,
      } : undefined}
      onClose={onClose}
      onStarToggle={onStarToggle}
      onRerun={onRerunRun}
      onDirectRun={onDirectRun}
      onAddRunArtifactToChat={onAddRunArtifactToChat}
      onApplyRegionEdit={onApplyRegionEdit}
      onSaveRunArtifactAsMaterial={onSaveRunArtifactAsMaterial}
    />
  )
}
