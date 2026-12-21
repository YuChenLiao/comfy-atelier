import type { Dispatch, RefObject, SetStateAction } from 'react'
import type {
  AssetItemDto,
  AssetRefPart,
  GenerationRunDto,
  MaterialCollectionHitDto,
  MaterialHitDto,
  MaterialRefPart,
  RunArtifact,
} from '@atelier/shared'
import { api } from './api/client.js'
import type { ComposerHandle } from './features/chat/index.js'
import type { MaterialRefSelection } from './features/materials/index.js'
import { resolveRunArtifactsToAssets } from './features/runs/index.js'
import type { BatchAddToChatOutcome, LightboxState, RegionEditDraft } from './features/runs/index.js'

interface UseAppMediaHandlersArgs {
  activeId: string | null
  galleryExpanded: boolean
  lightboxRef: RefObject<LightboxState | null>
  setGalleryExpanded: Dispatch<SetStateAction<boolean>>
  setLightbox: Dispatch<SetStateAction<LightboxState | null>>
  setSaveAssetTarget: Dispatch<SetStateAction<AssetItemDto | null>>
  setMaterialDetail: Dispatch<SetStateAction<{
    entry?: MaterialHitDto
    collection?: MaterialCollectionHitDto
  } | null>>
  setRunsByPromptId: Dispatch<SetStateAction<Map<string, GenerationRunDto>>>
  setErrorBanner: Dispatch<SetStateAction<string>>
  composerRef: RefObject<ComposerHandle | null>
}

export function useAppMediaHandlers({
  activeId,
  galleryExpanded,
  lightboxRef,
  setGalleryExpanded,
  setLightbox,
  setSaveAssetTarget,
  setMaterialDetail,
  setRunsByPromptId,
  setErrorBanner,
  composerRef,
}: UseAppMediaHandlersArgs) {
  const handleStarToggle = async (promptId: string, starred: boolean): Promise<boolean> => {
    try {
      const updated = await api.toggleStar(promptId, starred)
      setRunsByPromptId(prev => new Map(prev).set(promptId, updated))
      return true
    } catch (err) {
      setErrorBanner(`更新收藏状态失败：${err instanceof Error ? err.message : String(err)}`)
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
        setErrorBanner(`无法打开合集详情：${err instanceof Error ? err.message : String(err)}`)
      })
      return
    }
    void api.getMaterialEntry(ref).then(res => {
      setMaterialDetail({ entry: res.entry })
    }).catch(err => {
      setErrorBanner(`无法打开素材详情：${err instanceof Error ? err.message : String(err)}`)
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
        setErrorBanner('选中产物尚未入库或已被移入回收站，暂时无法以资产引用加入对话')
        return { added: 0, skippedLimit: 0, missingCount }
      }
      const res = composerRef.current?.addAssetRefs(assets) ?? { added: 0, skippedDuplicate: 0, skippedLimit: 0 }
      if (missingCount > 0) {
        setErrorBanner(`已加入 ${res.added} 张引用，另有 ${missingCount} 张尚未入库`)
      }
      return { added: res.added, skippedDuplicate: res.skippedDuplicate, skippedLimit: res.skippedLimit, missingCount }
    } catch (err) {
      setErrorBanner(`引用资产失败：${err instanceof Error ? err.message : String(err)}`)
      return { added: 0, skippedLimit: 0, missingCount: items.length }
    }
  }

  const handleAddRunArtifactToChat = (promptId: string, artifact: RunArtifact): void => {
    void handleAddRunArtifactsToChat([{ promptId, artifact }])
  }

  const handleSaveRunArtifactAsMaterial = async (
    promptId: string,
    artifact: RunArtifact,
  ): Promise<{ ok: true } | { ok: false; error: string }> => {
    try {
      const { assets } = await resolveRunArtifactsToAssets([{ promptId, artifact }])
      const first = assets[0]
      if (!first) {
        return { ok: false, error: '该成图尚未入库或已被移入回收站，暂时无法存为个人素材' }
      }
      const cur = lightboxRef.current
      const stillViewingSame = cur?.kind === 'run'
        && cur.items[cur.index]?.promptId === promptId
        && cur.items[cur.index]?.artifact.path === artifact.path
      if (!stillViewingSame) return { ok: true }
      setLightbox(null)
      setSaveAssetTarget(first)
      return { ok: true }
    } catch (err) {
      return { ok: false, error: `无法打开素材保存弹窗：${err instanceof Error ? err.message : String(err)}` }
    }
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
          conversationId: activeId,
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
      setErrorBanner(`无法打开引用资产详情：${err instanceof Error ? err.message : String(err)}`)
    })
  }

  const handleOpenAssetRef = (refPart: AssetRefPart): void => {
    handleOpenAssetById(refPart.assetId)
  }

  return {
    handleStarToggle,
    handleAssetFavoriteToggle,
    handleAddAssetToChat,
    handleApplyRegionEdit,
    handleAddMaterialToChat,
    handleUseWorkflowInChat,
    handleOpenMaterialByRef,
    handleOpenMaterialRef,
    handleAddRunArtifactsToChat,
    handleAddRunArtifactToChat,
    handleSaveRunArtifactAsMaterial,
    handleOpenAssetById,
    handleOpenAssetRef,
  }
}
