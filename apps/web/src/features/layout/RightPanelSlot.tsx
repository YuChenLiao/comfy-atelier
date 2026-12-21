import { useEffect, useState } from 'react'
import type { ReactNode } from 'react'
import { BookOpen, FolderKanban, Images, PanelRightClose, SlidersHorizontal, Workflow } from 'lucide-react'
import type { WorkbenchStatusDto } from '@atelier/shared'
import { useResizableWidth } from './useResizableWidth.js'

export type RightPanelTab = 'gallery' | 'materials' | 'workflows' | 'knowledge' | 'compute'

interface RightPanelSlotProps {
  workbench: WorkbenchStatusDto | null
  runsCount: number
  activeTab?: RightPanelTab
  expanded?: boolean
  gallerySlot?: ReactNode
  materialsSlot?: ReactNode
  workflowsSlot?: ReactNode
  knowledgeSlot?: ReactNode
  computeSlot?: ReactNode
  onTabChange?: (tab: RightPanelTab) => void
  onCollapseExpand?: () => void
  onClose: () => void
}

const TABS: Array<{ id: RightPanelTab; label: string; icon: typeof Workflow }> = [
  { id: 'gallery', label: '资产库', icon: Images },
  { id: 'materials', label: '素材库', icon: FolderKanban },
  { id: 'workflows', label: '工作流', icon: Workflow },
  { id: 'knowledge', label: '知识库', icon: BookOpen },
  { id: 'compute', label: '运行配置', icon: SlidersHorizontal },
]

export function RightPanelSlot({
  workbench,
  runsCount,
  activeTab,
  expanded = false,
  gallerySlot,
  materialsSlot,
  workflowsSlot,
  knowledgeSlot,
  computeSlot,
  onTabChange,
  onClose,
}: RightPanelSlotProps) {
  const [internalTab, setInternalTab] = useState<RightPanelTab>('gallery')
  const tab = activeTab ?? internalTab
  const [mountedGallery, setMountedGallery] = useState(tab === 'gallery')
  const [mountedMaterials, setMountedMaterials] = useState(tab === 'materials')
  const [mountedWorkflows, setMountedWorkflows] = useState(tab === 'workflows')
  const [mountedKnowledge, setMountedKnowledge] = useState(tab === 'knowledge')
  const [mountedCompute, setMountedCompute] = useState(tab === 'compute')

  useEffect(() => {
    if (tab === 'gallery') setMountedGallery(true)
    if (tab === 'materials') setMountedMaterials(true)
    if (tab === 'workflows') setMountedWorkflows(true)
    if (tab === 'knowledge') setMountedKnowledge(true)
    if (tab === 'compute') setMountedCompute(true)
  }, [tab])

  const selectTab = (next: RightPanelTab): void => {
    if (activeTab === undefined) setInternalTab(next)
    onTabChange?.(next)
  }

  const isWide = expanded

  const { width, isResizing, handleProps } = useResizableWidth({
    storageKey: 'atelier-right-panel-width',
    defaultWidth: 352,
    minWidth: 280,
    maxWidth: 960,
    minRemainingWidth: 520,
    edge: 'left',
    disabled: isWide,
  })

  return (
    <aside
      aria-label="右侧画室工作台槽位"
      style={isWide ? undefined : { width }}
      className={
        isWide
          ? 'fixed inset-y-0 right-0 z-40 flex h-full w-[min(92vw,1160px)] flex-col border-l border-[var(--at-border-strong)] bg-[var(--at-sidebar)] shadow-2xl'
          : 'relative flex h-full shrink-0 flex-col border-l border-[var(--at-border)] bg-[var(--at-sidebar)]'
      }
    >
      {/* 左侧拖拽调宽手柄（非全宽展开模式下生效，双击恢复默认宽度） */}
      {!isWide && (
        <div
          {...handleProps}
          aria-label="调整右侧工作台宽度"
          title="拖拽调整宽度（双击恢复默认）"
          className="group absolute inset-y-0 -left-1 z-20 w-2 cursor-col-resize touch-none select-none outline-none"
        >
          <div
            className={`mx-auto h-full w-0.5 transition-colors ${
              isResizing
                ? 'bg-[var(--at-accent)]'
                : 'bg-transparent group-hover:bg-[var(--at-accent)]/70 group-focus-visible:bg-[var(--at-accent)]'
            }`}
          />
        </div>
      )}
      <div className="flex h-13 shrink-0 items-center justify-between border-b border-[var(--at-border)] px-3.5">
        <div className="flex items-center gap-2">
          <span className="text-xs font-semibold text-[var(--at-ink)]">画室工作台</span>
        </div>
        <button
          type="button"
          title="收起右侧栏"
          onClick={onClose}
          className="rounded-lg p-1.5 text-[var(--at-ink-muted)] transition hover:bg-[var(--at-hover)] hover:text-[var(--at-ink)]"
        >
          <PanelRightClose className="h-4 w-4" />
        </button>
      </div>

      <div className="grid grid-cols-5 gap-1 border-b border-[var(--at-border)] p-1.5">
        {TABS.map(item => {
          const Icon = item.icon
          const active = tab === item.id
          return (
            <button
              key={item.id}
              type="button"
              onClick={() => selectTab(item.id)}
              className={`flex flex-col items-center justify-center gap-0.5 whitespace-nowrap rounded-lg px-1 py-1.5 text-[10px] font-medium transition ${
                active
                  ? 'bg-[var(--at-accent-soft)] text-[var(--at-accent)] ring-1 ring-[var(--at-accent-border)]'
                  : 'text-[var(--at-ink-secondary)] hover:bg-[var(--at-hover)] hover:text-[var(--at-ink)]'
              }`}
            >
              <Icon className="h-3.5 w-3.5 shrink-0" />
              {item.label}
            </button>
          )
        })}
      </div>

      {/* 首次访问懒挂载 + CSS hidden 保活，保留筛选条件与滚动位置 */}
      {gallerySlot && mountedGallery && (
        <div className={tab === 'gallery' ? 'min-h-0 flex-1 overflow-hidden' : 'hidden'}>
          {gallerySlot}
        </div>
      )}

      {materialsSlot && mountedMaterials && (
        <div className={tab === 'materials' ? 'min-h-0 flex-1 overflow-hidden' : 'hidden'}>
          {materialsSlot}
        </div>
      )}

      {workflowsSlot && mountedWorkflows && (
        <div className={tab === 'workflows' ? 'min-h-0 flex-1 overflow-hidden' : 'hidden'}>
          {workflowsSlot}
        </div>
      )}

      {knowledgeSlot && mountedKnowledge && (
        <div className={tab === 'knowledge' ? 'min-h-0 flex-1 overflow-hidden' : 'hidden'}>
          {knowledgeSlot}
        </div>
      )}

      {computeSlot && mountedCompute && (
        <div className={tab === 'compute' ? 'min-h-0 flex-1 overflow-hidden' : 'hidden'}>
          {computeSlot}
        </div>
      )}

      {((tab === 'gallery' && !gallerySlot) || (tab === 'materials' && !materialsSlot) || (tab === 'workflows' && !workflowsSlot) || (tab === 'knowledge' && !knowledgeSlot) || (tab === 'compute' && !computeSlot)) && (
        <div className="flex-1 overflow-y-auto p-3.5 text-xs">
          {tab === 'workflows' && !workflowsSlot && (
            <div className="space-y-3">
              <div className="rounded-xl border border-dashed border-[var(--at-border-strong)] bg-[var(--at-surface)] p-4">
                <div className="font-medium text-[var(--at-ink)]">工作流管理槽位</div>
                <p className="mt-1.5 leading-relaxed text-[var(--at-ink-secondary)]">
                  预留用于复用 dsh 插件侧的工作流列表、启用/停用开关、IO 槽位检查与预设快捷套用。
                </p>
                <div className="mt-3 flex items-center justify-between rounded-lg bg-[var(--at-elevated)] px-2.5 py-2 text-[11px] text-[var(--at-ink-secondary)]">
                  <span>已启用模板</span>
                  <span className="font-mono font-semibold text-[var(--at-accent)]">
                    {workbench ? `${workbench.enabledWorkflowCount} / ${workbench.workflowCount}` : '—'}
                  </span>
                </div>
              </div>
            </div>
          )}

          {tab === 'materials' && !materialsSlot && (
            <div className="rounded-xl border border-dashed border-[var(--at-border-strong)] bg-[var(--at-surface)] p-4 text-[var(--at-ink-secondary)]">
              素材库槽位未挂载
            </div>
          )}

          {tab === 'gallery' && !gallerySlot && (
            <div className="rounded-xl border border-dashed border-[var(--at-border-strong)] bg-[var(--at-surface)] p-4 text-[var(--at-ink-secondary)]">
              当前会话生图记录：{runsCount}
            </div>
          )}
        </div>
      )}
    </aside>
  )
}
