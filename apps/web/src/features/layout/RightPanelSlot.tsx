import { useState } from 'react'
import { FolderKanban, Images, PanelRightClose, Workflow } from 'lucide-react'
import type { WorkbenchStatusDto } from '@atelier/shared'

type RightPanelTab = 'workflows' | 'materials' | 'gallery'

interface RightPanelSlotProps {
  workbench: WorkbenchStatusDto | null
  runsCount: number
  onClose: () => void
}

const TABS: Array<{ id: RightPanelTab; label: string; icon: typeof Workflow }> = [
  { id: 'workflows', label: '工作流', icon: Workflow },
  { id: 'materials', label: '素材库', icon: FolderKanban },
  { id: 'gallery', label: '画廊', icon: Images },
]

export function RightPanelSlot({ workbench, runsCount, onClose }: RightPanelSlotProps) {
  const [tab, setTab] = useState<RightPanelTab>('workflows')

  return (
    <aside
      aria-label="右侧画室工作台槽位"
      className="flex h-full w-80 shrink-0 flex-col border-l border-[var(--at-border)] bg-[var(--at-sidebar)]"
    >
      <div className="flex h-13 shrink-0 items-center justify-between border-b border-[var(--at-border)] px-3.5">
        <div className="flex items-center gap-2">
          <span className="text-xs font-semibold text-[var(--at-ink)]">画室工作台</span>
          <span className="rounded-full border border-[var(--at-accent-border)] bg-[var(--at-accent-soft)] px-1.5 py-0.5 text-[10px] font-medium text-[var(--at-accent)]">
            复用槽位
          </span>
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

      <div className="grid grid-cols-3 gap-1 border-b border-[var(--at-border)] p-2">
        {TABS.map(item => {
          const Icon = item.icon
          const active = tab === item.id
          return (
            <button
              key={item.id}
              type="button"
              onClick={() => setTab(item.id)}
              className={`flex items-center justify-center gap-1 rounded-lg px-2 py-1.5 text-xs font-medium transition ${
                active
                  ? 'bg-[var(--at-accent-soft)] text-[var(--at-accent)] ring-1 ring-[var(--at-accent-border)]'
                  : 'text-[var(--at-ink-secondary)] hover:bg-[var(--at-hover)] hover:text-[var(--at-ink)]'
              }`}
            >
              <Icon className="h-3.5 w-3.5" />
              {item.label}
            </button>
          )
        })}
      </div>

      <div className="flex-1 overflow-y-auto p-3.5 text-xs">
        {tab === 'workflows' && (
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

        {tab === 'materials' && (
          <div className="space-y-3">
            <div className="rounded-xl border border-dashed border-[var(--at-border-strong)] bg-[var(--at-surface)] p-4">
              <div className="font-medium text-[var(--at-ink)]">素材与画风库槽位</div>
              <p className="mt-1.5 leading-relaxed text-[var(--at-ink-secondary)]">
                预留用于复用 dsh 插件侧的角色设定、服饰、姿态图、画风图鉴与个人素材快捷插入。
              </p>
            </div>
          </div>
        )}

        {tab === 'gallery' && (
          <div className="space-y-3">
            <div className="rounded-xl border border-dashed border-[var(--at-border-strong)] bg-[var(--at-surface)] p-4">
              <div className="font-medium text-[var(--at-ink)]">画廊与任务队列槽位</div>
              <p className="mt-1.5 leading-relaxed text-[var(--at-ink-secondary)]">
                预留用于复用 dsh 插件侧的全局出图画廊、星标配方检索、批量任务队列与一键中断控制。
              </p>
              <div className="mt-3 space-y-1.5">
                <div className="flex items-center justify-between rounded-lg bg-[var(--at-elevated)] px-2.5 py-1.5 text-[11px] text-[var(--at-ink-secondary)]">
                  <span>当前会话生图记录</span>
                  <span className="font-mono font-semibold text-[var(--at-accent)]">{runsCount}</span>
                </div>
                <div className="flex items-center justify-between rounded-lg bg-[var(--at-elevated)] px-2.5 py-1.5 text-[11px] text-[var(--at-ink-secondary)]">
                  <span>后台活跃任务</span>
                  <span className="font-mono font-semibold text-[var(--at-ink)]">
                    {workbench ? workbench.activeRuns : '—'}
                  </span>
                </div>
              </div>
            </div>
          </div>
        )}
      </div>
    </aside>
  )
}
