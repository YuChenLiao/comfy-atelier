import { Plus, Trash2, Settings, Sparkles, MessageSquare } from 'lucide-react'
import type { ConversationDto, PublicSettings } from '@atelier/shared'

interface SidebarProps {
  conversations: ConversationDto[]
  activeId: string | null
  settings: PublicSettings | null
  disabled?: boolean
  onSelect: (id: string) => void
  onCreate: () => void
  onDelete: (id: string) => void
  onOpenSettings: () => void
}

export function Sidebar({
  conversations,
  activeId,
  settings,
  disabled,
  onSelect,
  onCreate,
  onDelete,
  onOpenSettings,
}: SidebarProps) {
  return (
    <aside className="flex h-full w-64 shrink-0 flex-col border-r border-white/[0.07] bg-[#0f1116]">
      <div className="flex items-center gap-2.5 px-4 py-4">
        <div className="flex h-8 w-8 items-center justify-center rounded-lg bg-gradient-to-br from-amber-400/90 to-orange-500/80 text-zinc-950 shadow-sm">
          <Sparkles className="h-4 w-4" />
        </div>
        <div className="min-w-0">
          <div className="truncate text-sm font-semibold tracking-tight text-zinc-100">Comfy Atelier</div>
          <div className="truncate text-[11px] text-zinc-500">对话式生图画室</div>
        </div>
      </div>

      <div className="px-3 pb-3">
        <button
          type="button"
          disabled={disabled}
          onClick={onCreate}
          className="flex w-full items-center justify-center gap-1.5 rounded-lg border border-white/[0.1] bg-white/[0.04] px-3 py-2 text-xs font-medium text-zinc-200 transition hover:border-amber-400/40 hover:bg-amber-400/10 hover:text-amber-100 disabled:cursor-not-allowed disabled:opacity-45"
        >
          <Plus className="h-3.5 w-3.5" />
          新建画室对话
        </button>
      </div>

      <div className="flex-1 overflow-y-auto px-2 pb-3">
        {conversations.length === 0 ? (
          <div className="px-3 py-8 text-center text-xs text-zinc-600">
            还没有对话，点击上方开始创作
          </div>
        ) : (
          <ul className="space-y-0.5">
            {conversations.map(conv => {
              const active = conv.id === activeId
              return (
                <li key={conv.id} className="group relative">
                  <button
                    type="button"
                    disabled={disabled}
                    onClick={() => onSelect(conv.id)}
                    className={`flex w-full items-center gap-2 rounded-lg px-2.5 py-2 pr-8 text-left text-xs transition disabled:cursor-not-allowed disabled:opacity-60 ${
                      active
                        ? 'bg-white/[0.09] text-zinc-100'
                        : 'text-zinc-400 hover:bg-white/[0.04] hover:text-zinc-200'
                    }`}
                  >
                    <MessageSquare className={`h-3.5 w-3.5 shrink-0 ${active ? 'text-amber-300' : 'text-zinc-600'}`} />
                    <span className="truncate">{conv.title}</span>
                  </button>
                  <button
                    type="button"
                    title="删除对话"
                    disabled={disabled}
                    onClick={e => {
                      e.stopPropagation()
                      onDelete(conv.id)
                    }}
                    className="absolute right-1.5 top-1/2 hidden -translate-y-1/2 rounded p-1 text-zinc-500 transition hover:bg-white/[0.08] hover:text-rose-300 disabled:cursor-not-allowed disabled:opacity-40 group-hover:flex"
                  >
                    <Trash2 className="h-3 w-3" />
                  </button>
                </li>
              )
            })}
          </ul>
        )}
      </div>

      <div className="border-t border-white/[0.07] p-3">
        <button
          type="button"
          onClick={onOpenSettings}
          className="flex w-full items-center justify-between rounded-lg px-2.5 py-2 text-xs text-zinc-300 transition hover:bg-white/[0.06]"
        >
          <span className="flex items-center gap-2">
            <Settings className="h-3.5 w-3.5 text-zinc-400" />
            模型与环境设置
          </span>
          {settings && (
            <span className="rounded bg-white/[0.06] px-1.5 py-0.5 text-[10px] text-zinc-400">
              {settings.database.driver === 'pglite' ? 'PGlite' : 'PG'}
              {settings.database.pgvector ? ' · vec' : ''}
            </span>
          )}
        </button>
      </div>
    </aside>
  )
}
