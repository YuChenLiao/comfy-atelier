import {
  ArrowLeft,
  Check,
  Eraser,
  Eye,
  EyeOff,
  FlipHorizontal2,
  Loader2,
  Paintbrush,
  Redo2,
  SquareDashed,
  Trash2,
  Undo2,
  X,
} from 'lucide-react'
import type { RegionBoxItem } from './mask-canvas-utils.js'

export type EditorTool = 'brush' | 'eraser' | 'box'

interface MaskEditorSidebarProps {
  tool: EditorTool
  brushPx: number
  canUndo: boolean
  canRedo: boolean
  canInvert: boolean
  canClear: boolean
  canSubmit: boolean
  maskVisible: boolean
  coverage: number
  boxes: RegionBoxItem[]
  notesByBoxId: Record<string, string>
  instruction: string
  submitting: boolean
  error: string
  onSelectTool: (tool: EditorTool) => void
  onBrushPxChange: (px: number) => void
  onUndo: () => void
  onRedo: () => void
  onInvert: () => void
  onToggleMaskVisible: () => void
  onBoxesToMask: () => void
  onClear: () => void
  onUpdateBoxNote: (id: string, note: string) => void
  onRemoveBox: (id: string) => void
  onInstructionChange: (text: string) => void
  onCancel: () => void
  onConfirm: () => void
}

export function MaskEditorSidebar({
  tool,
  brushPx,
  canUndo,
  canRedo,
  canInvert,
  canClear,
  canSubmit,
  maskVisible,
  coverage,
  boxes,
  notesByBoxId,
  instruction,
  submitting,
  error,
  onSelectTool,
  onBrushPxChange,
  onUndo,
  onRedo,
  onInvert,
  onToggleMaskVisible,
  onBoxesToMask,
  onClear,
  onUpdateBoxNote,
  onRemoveBox,
  onInstructionChange,
  onCancel,
  onConfirm,
}: MaskEditorSidebarProps) {
  return (
    <div className="flex min-h-0 flex-1 flex-col border-t border-[var(--at-border)] p-4 md:w-80 md:flex-none md:shrink-0 md:border-l md:border-t-0">
      <div className="mb-3 flex items-center justify-between">
        <h3 className="text-sm font-semibold text-[var(--at-ink)]">局部重绘与区域标注</h3>
        <button
          type="button"
          aria-label="退出编辑"
          disabled={submitting}
          onClick={onCancel}
          className="rounded-lg p-1 text-[var(--at-ink-muted)] hover:bg-[var(--at-hover)] hover:text-[var(--at-ink)] disabled:opacity-40"
        >
          <X className="h-4 w-4" />
        </button>
      </div>

      <div className="flex-1 space-y-3 overflow-y-auto pr-1 text-xs">
        {/* 工具切换 */}
        <div className="grid grid-cols-3 gap-1 rounded-lg border border-[var(--at-border)] bg-[var(--at-elevated)] p-1">
          {([
            { id: 'brush', label: '涂抹 (B)', icon: Paintbrush },
            { id: 'eraser', label: '橡皮 (E)', icon: Eraser },
            { id: 'box', label: '红框 (R)', icon: SquareDashed },
          ] as const).map(item => {
            const Icon = item.icon
            return (
              <button
                key={item.id}
                type="button"
                aria-pressed={tool === item.id}
                onClick={e => {
                  onSelectTool(item.id)
                  if (e.detail > 0) e.currentTarget.blur()
                }}
                className={`flex items-center justify-center gap-1 rounded-md py-1.5 text-[11px] font-medium transition ${
                  tool === item.id
                    ? 'bg-[var(--at-surface)] text-[var(--at-accent)] shadow-2xs'
                    : 'text-[var(--at-ink-secondary)] hover:text-[var(--at-ink)]'
                }`}
              >
                <Icon className="h-3.5 w-3.5" />
                {item.label}
              </button>
            )
          })}
        </div>

        {/* 笔刷大小 */}
        {tool !== 'box' && (
          <label className="block space-y-1">
            <div className="flex items-center justify-between text-[11px] text-[var(--at-ink-secondary)]">
              <span>笔刷大小（[ / ]）</span>
              <span className="font-mono text-[var(--at-ink)]">{brushPx}px</span>
            </div>
            <input
              type="range"
              min={12}
              max={120}
              step={4}
              value={brushPx}
              onChange={e => onBrushPxChange(Number(e.target.value))}
              className="w-full accent-[var(--at-accent)]"
            />
          </label>
        )}

        {/* 历史与蒙版操作 */}
        <div className="flex flex-wrap gap-1.5">
          <button
            type="button"
            disabled={!canUndo}
            onClick={onUndo}
            title="撤销 (Ctrl+Z)"
            className="inline-flex items-center gap-1 rounded-md border border-[var(--at-border-strong)] bg-[var(--at-elevated)] px-2 py-1 text-[11px] text-[var(--at-ink-secondary)] hover:text-[var(--at-ink)] disabled:opacity-40"
          >
            <Undo2 className="h-3 w-3" />撤销
          </button>
          <button
            type="button"
            disabled={!canRedo}
            onClick={onRedo}
            title="重做 (Ctrl+Shift+Z / Ctrl+Y)"
            className="inline-flex items-center gap-1 rounded-md border border-[var(--at-border-strong)] bg-[var(--at-elevated)] px-2 py-1 text-[11px] text-[var(--at-ink-secondary)] hover:text-[var(--at-ink)] disabled:opacity-40"
          >
            <Redo2 className="h-3 w-3" />重做
          </button>
          <button
            type="button"
            disabled={!canInvert}
            onClick={onInvert}
            title="反选蒙版 (I)，空白画布反选后可用橡皮擦保护主体"
            className="inline-flex items-center gap-1 rounded-md border border-[var(--at-border-strong)] bg-[var(--at-elevated)] px-2 py-1 text-[11px] text-[var(--at-ink-secondary)] hover:text-[var(--at-ink)] disabled:opacity-40"
          >
            <FlipHorizontal2 className="h-3 w-3" />反选蒙版
          </button>
          <button
            type="button"
            aria-pressed={!maskVisible}
            onClick={onToggleMaskVisible}
            title="切换蒙版显示 (H)"
            className={`inline-flex items-center gap-1 rounded-md border px-2 py-1 text-[11px] transition ${
              maskVisible
                ? 'border-[var(--at-border-strong)] bg-[var(--at-elevated)] text-[var(--at-ink-secondary)] hover:text-[var(--at-ink)]'
                : 'border-[var(--at-accent-border)] bg-[var(--at-accent-soft)] text-[var(--at-accent)]'
            }`}
          >
            {maskVisible ? <Eye className="h-3 w-3" /> : <EyeOff className="h-3 w-3" />}
            {maskVisible ? '隐藏蒙版' : '显示蒙版'}
          </button>
          {boxes.length > 0 && (
            <button
              type="button"
              onClick={onBoxesToMask}
              className="inline-flex items-center gap-1 rounded-md border border-[var(--at-accent-border)] bg-[var(--at-accent-soft)] px-2 py-1 text-[11px] text-[var(--at-accent)]"
            >
              红框转蒙版
            </button>
          )}
          <button
            type="button"
            disabled={!canClear}
            onClick={onClear}
            className="inline-flex items-center gap-1 rounded-md border border-[var(--at-border-strong)] bg-[var(--at-elevated)] px-2 py-1 text-[11px] text-rose-600 hover:bg-rose-500/10 disabled:opacity-40 dark:text-rose-300"
          >
            <Trash2 className="h-3 w-3" />清空
          </button>
        </div>

        <div className="rounded-lg border border-[var(--at-border)] bg-[var(--at-elevated)] px-2.5 py-1.5 text-[11px] text-[var(--at-ink-secondary)]">
          {coverage > 0
            ? `蒙版覆盖 ${Math.round(coverage * 1000) / 10}%（白=重绘，黑=保留）`
            : boxes.length > 0
              ? `已标注 ${boxes.length} 个红框区域`
              : '在左侧画面涂抹重绘区或拖拽绘制红框'}
        </div>

        <div className="text-[10px] leading-relaxed text-[var(--at-ink-muted)]">
          快捷键：滚轮缩放 · 空格拖拽平移 · B/E/R 切工具 · [ / ] 笔刷 · I 反选 · H 显隐 · 0 复位 · Ctrl+Z/Y 撤销重做
        </div>

        {/* 红框批注列表 */}
        {boxes.length > 0 && (
          <div className="space-y-1.5">
            <div className="text-[11px] font-medium text-[var(--at-ink-secondary)]">红框修改批注</div>
            {boxes.map((box, idx) => (
              <div key={box.id} className="flex items-center gap-1.5 rounded-lg border border-[var(--at-border)] bg-[var(--at-elevated)] p-1.5 focus-within:border-[var(--at-accent)]">
                <span className="shrink-0 rounded bg-rose-500 px-1.5 py-0.5 font-mono text-[10px] font-bold text-white">
                  #{idx + 1}
                </span>
                <input
                  value={notesByBoxId[box.id] ?? ''}
                  onChange={e => onUpdateBoxNote(box.id, e.target.value)}
                  placeholder="填写此区域修改意见…"
                  className="min-w-0 flex-1 bg-transparent text-[11px] text-[var(--at-ink)] outline-none placeholder:text-[var(--at-ink-muted)]"
                />
                <button type="button" aria-label={`删除红框 #${idx + 1}`} onClick={() => onRemoveBox(box.id)} className="rounded p-0.5 text-[var(--at-ink-muted)] hover:text-rose-500">
                  <X className="h-3 w-3" />
                </button>
              </div>
            ))}
          </div>
        )}

        {/* 整体修改说明 */}
        <label className="block space-y-1">
          <span className="text-[11px] text-[var(--at-ink-secondary)]">整体修改说明（可选，将填入对话框）</span>
          <textarea
            rows={2}
            value={instruction}
            onChange={e => onInstructionChange(e.target.value)}
            placeholder="例如：把涂抹区域改成樱花飘落效果，保持人物不变"
            className="w-full resize-none rounded-lg border border-[var(--at-border-strong)] bg-[var(--at-elevated)] px-2.5 py-1.5 text-[11px] text-[var(--at-ink)] outline-none focus:border-[var(--at-accent)]"
          />
        </label>

        {error && (
          <div role="alert" className="rounded-lg bg-rose-500/15 px-2.5 py-1.5 text-[11px] text-rose-700 dark:text-rose-200">
            {error}
          </div>
        )}
      </div>

      {/* 底部操作 */}
      <div className="mt-4 flex gap-2 border-t border-[var(--at-border)] pt-3">
        <button
          type="button"
          disabled={submitting}
          onClick={onCancel}
          className="inline-flex items-center justify-center gap-1 rounded-lg border border-[var(--at-border-strong)] px-3 py-2 text-xs text-[var(--at-ink-secondary)] hover:bg-[var(--at-hover)] disabled:opacity-40"
        >
          <ArrowLeft className="h-3.5 w-3.5" />
          返回
        </button>
        <button
          type="button"
          disabled={!canSubmit}
          onClick={onConfirm}
          className="inline-flex flex-1 items-center justify-center gap-1.5 rounded-lg bg-[var(--at-accent)] px-3 py-2 text-xs font-semibold text-[var(--at-accent-fg)] hover:bg-[var(--at-accent-hover)] disabled:opacity-45"
        >
          {submitting ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Check className="h-3.5 w-3.5" />}
          {submitting ? '上传蒙版中…' : '确认并加入对话'}
        </button>
      </div>
    </div>
  )
}
