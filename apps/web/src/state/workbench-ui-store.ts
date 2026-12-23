import { create } from 'zustand'
import type { AssetItemDto, MaterialCollectionHitDto, MaterialHitDto } from '@atelier/shared'
import type { AtelierTheme, RightPanelTab } from '../features/layout/index.js'
import type { DirectRunDraft, LightboxState } from '../features/runs/index.js'
import type { SettingsModalTab } from '../features/settings/index.js'

export interface MaterialDetailState {
  entry?: MaterialHitDto
  collection?: MaterialCollectionHitDto
}

function readStorage(key: string): string | null {
  try { return localStorage.getItem(key) } catch { return null }
}

function readInitialTheme(): AtelierTheme {
  return readStorage('atelier-theme') === 'dark' ? 'dark' : 'light'
}

function readInitialRightPanelOpen(): boolean {
  return readStorage('atelier-right-panel') !== 'closed'
}

type StateUpdater<T> = T | ((prev: T) => T)

interface WorkbenchUiState {
  theme: AtelierTheme
  rightPanelOpen: boolean
  rightPanelTab: RightPanelTab
  galleryExpanded: boolean
  settingsOpen: boolean
  settingsTab: SettingsModalTab
  commandPaletteOpen: boolean
  usageDashboardOpen: boolean
  lightbox: LightboxState | null
  directRunDraft: DirectRunDraft | null
  saveAssetTarget: AssetItemDto | null
  materialDetail: MaterialDetailState | null

  toggleTheme: () => void
  setRightPanelOpen: (open: boolean) => void
  toggleRightPanel: () => void
  setRightPanelTab: (tab: RightPanelTab) => void
  openRightPanelTab: (tab: RightPanelTab) => void
  setGalleryExpanded: (expanded: boolean) => void
  toggleGalleryExpanded: () => void
  openSettings: (tab: SettingsModalTab) => void
  closeSettings: () => void
  setCommandPaletteOpen: (next: StateUpdater<boolean>) => void
  setUsageDashboardOpen: (open: boolean) => void
  setLightbox: (next: StateUpdater<LightboxState | null>) => void
  navigateRunLightbox: (nextIndex: number) => void
  setDirectRunDraft: (draft: DirectRunDraft | null) => void
  setSaveAssetTarget: (asset: AssetItemDto | null) => void
  setMaterialDetail: (detail: MaterialDetailState | null) => void
  reset: () => void
}

function createInitialData(fromStorage = true) {
  return {
    theme: fromStorage ? readInitialTheme() : ('light' as AtelierTheme),
    rightPanelOpen: fromStorage ? readInitialRightPanelOpen() : true,
    rightPanelTab: 'gallery' as RightPanelTab,
    galleryExpanded: false,
    settingsOpen: false,
    settingsTab: 'llm' as SettingsModalTab,
    commandPaletteOpen: false,
    usageDashboardOpen: false,
    lightbox: null as LightboxState | null,
    directRunDraft: null as DirectRunDraft | null,
    saveAssetTarget: null as AssetItemDto | null,
    materialDetail: null as MaterialDetailState | null,
  }
}

export const useWorkbenchUiStore = create<WorkbenchUiState>(set => ({
  ...createInitialData(true),

  toggleTheme: () => set(s => ({ theme: s.theme === 'dark' ? 'light' : 'dark' })),
  setRightPanelOpen: open => set(open ? { rightPanelOpen: true } : { rightPanelOpen: false, galleryExpanded: false }),
  toggleRightPanel: () => set(s => ({ rightPanelOpen: !s.rightPanelOpen, galleryExpanded: false })),
  setRightPanelTab: tab => set({ rightPanelTab: tab }),
  openRightPanelTab: tab => set({ galleryExpanded: false, rightPanelOpen: true, rightPanelTab: tab }),
  setGalleryExpanded: expanded => set({ galleryExpanded: expanded }),
  toggleGalleryExpanded: () => set(s => ({ galleryExpanded: !s.galleryExpanded })),
  openSettings: tab => set({ settingsTab: tab, settingsOpen: true }),
  closeSettings: () => set({ settingsOpen: false }),
  setCommandPaletteOpen: next => set(s => ({
    commandPaletteOpen: typeof next === 'function' ? next(s.commandPaletteOpen) : next,
  })),
  setUsageDashboardOpen: open => set({ usageDashboardOpen: open }),
  setLightbox: next => set(s => ({
    lightbox: typeof next === 'function' ? next(s.lightbox) : next,
  })),
  navigateRunLightbox: nextIndex => set(s => ({
    lightbox: s.lightbox?.kind === 'run' ? { ...s.lightbox, index: nextIndex } : s.lightbox,
  })),
  setDirectRunDraft: draft => set({ directRunDraft: draft }),
  setSaveAssetTarget: asset => set({ saveAssetTarget: asset }),
  setMaterialDetail: detail => set({ materialDetail: detail }),
  reset: () => set(createInitialData(false)),
}))

export function resetWorkbenchUiState(): void {
  useWorkbenchUiStore.getState().reset()
}
