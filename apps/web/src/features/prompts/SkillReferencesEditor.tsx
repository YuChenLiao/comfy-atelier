import { useRef, useState } from 'react'
import { ChevronDown, ChevronRight, FileText, Plus, Trash2, Upload } from 'lucide-react'
import type { SkillReferenceDto } from '@atelier/shared'

const MAX_REFS = 12

interface SkillReferencesEditorProps {
  references: SkillReferenceDto[]
  readOnly?: boolean
  onChange?: (next: SkillReferenceDto[]) => void
}

export function SkillReferencesEditor({
  references,
  readOnly = false,
  onChange,
}: SkillReferencesEditorProps) {
  const [expandedIdx, setExpandedIdx] = useState<number | null>(readOnly && references.length > 0 ? 0 : null)
  const fileRef = useRef<HTMLInputElement>(null)

  const handleAddEmpty = (): void => {
    if (!onChange || references.length >= MAX_REFS) return
    const nextIdx = references.length
    onChange([
      ...references,
      {
        path: `references/guide-${nextIdx + 1}.md`,
        description: '',
        content: '',
      },
    ])
    setExpandedIdx(nextIdx)
  }

  const handleImportFiles = async (files: FileList | null): Promise<void> => {
    if (!files || !onChange) return
    const next = [...references]
    for (const file of Array.from(files)) {
      if (next.length >= MAX_REFS) break
      const safeName = file.name.replace(/[^a-zA-Z0-9._-]+/g, '-')
      const path = /\.(md|txt|json|ya?ml)$/i.test(safeName)
        ? `references/${safeName}`
        : `references/${safeName}.md`
      const content = await file.text()
      if (!content.trim()) continue
      const firstLine = content.split(/\r?\n/).find(l => l.trim())?.replace(/^#+\s*/, '').trim().slice(0, 100) ?? ''
      next.push({ path, description: firstLine, content })
    }
    onChange(next)
    setExpandedIdx(next.length - 1)
  }

  const patchAt = (idx: number, patch: Partial<SkillReferenceDto>): void => {
    if (!onChange) return
    onChange(references.map((item, i) => (i === idx ? { ...item, ...patch } : item)))
  }

  const removeAt = (idx: number): void => {
    if (!onChange) return
    onChange(references.filter((_, i) => i !== idx))
    setExpandedIdx(prev => (prev === idx ? null : prev !== null && prev > idx ? prev - 1 : prev))
  }

  if (readOnly && references.length === 0) return null

  return (
    <div className="space-y-2 rounded-xl border border-[var(--at-border)] bg-[var(--at-elevated)]/55 p-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-1.5">
          <FileText className="h-3.5 w-3.5 text-[var(--at-accent)]" />
          <span className="font-medium text-[var(--at-ink)]">参考文档（references/）</span>
          <span className="font-mono text-[10px] text-[var(--at-ink-muted)]">
            {references.length}{readOnly ? ' 篇' : ` / ${MAX_REFS}`}
          </span>
        </div>
        {!readOnly && (
          <div className="flex items-center gap-1.5">
            <input
              ref={fileRef}
              type="file"
              accept=".md,.txt,.json,.yaml,.yml,text/markdown,text/plain,application/json"
              multiple
              className="hidden"
              onChange={e => {
                void handleImportFiles(e.target.files)
                e.target.value = ''
              }}
            />
            <button
              type="button"
              disabled={references.length >= MAX_REFS}
              onClick={() => fileRef.current?.click()}
              className="inline-flex items-center gap-1 rounded-md border border-[var(--at-border-strong)] bg-[var(--at-surface)] px-2 py-0.5 text-[10px] text-[var(--at-ink-secondary)] hover:border-[var(--at-accent-border)] hover:text-[var(--at-accent)] disabled:opacity-45"
            >
              <Upload className="h-3 w-3" />
              从文本文件导入
            </button>
            <button
              type="button"
              disabled={references.length >= MAX_REFS}
              onClick={handleAddEmpty}
              className="inline-flex items-center gap-1 rounded-md border border-[var(--at-border-strong)] bg-[var(--at-surface)] px-2 py-0.5 text-[10px] text-[var(--at-ink)] hover:border-[var(--at-accent-border)] hover:text-[var(--at-accent)] disabled:opacity-45"
            >
              <Plus className="h-3 w-3" />
              新增参考文档
            </button>
          </div>
        )}
      </div>

      {references.length === 0 ? (
        <div className="text-[11px] text-[var(--at-ink-muted)]">
          可附加纯文本参考文档（.md / .txt / .json / .yaml），系统仅在提示词中注入极简索引，模型按需调用 <code className="font-mono">atelier_read_skill</code> 读取，不占常驻上下文。
        </div>
      ) : (
        <div className="space-y-1.5">
          {references.map((ref, idx) => {
            const open = expandedIdx === idx
            return (
              <div
                key={`${ref.path}-${idx}`}
                className="overflow-hidden rounded-lg border border-[var(--at-border)] bg-[var(--at-surface)]"
              >
                <div className="flex items-center justify-between gap-2 px-2.5 py-1.5">
                  <button
                    type="button"
                    onClick={() => setExpandedIdx(open ? null : idx)}
                    className="flex min-w-0 flex-1 items-center gap-1.5 text-left"
                  >
                    {open ? <ChevronDown className="h-3 w-3 shrink-0" /> : <ChevronRight className="h-3 w-3 shrink-0" />}
                    <code className="truncate font-mono text-[11px] text-[var(--at-accent)]">{ref.path}</code>
                    {ref.description && (
                      <span className="truncate text-[10px] text-[var(--at-ink-muted)]">· {ref.description}</span>
                    )}
                  </button>
                  {!readOnly && (
                    <button
                      type="button"
                      aria-label={`移除参考文档 ${ref.path}`}
                      onClick={() => removeAt(idx)}
                      className="rounded p-1 text-[var(--at-ink-muted)] hover:text-rose-500"
                    >
                      <Trash2 className="h-3 w-3" />
                    </button>
                  )}
                </div>

                {open && (
                  <div className="space-y-2 border-t border-[var(--at-border)] p-2.5">
                    {readOnly ? (
                      <pre className="max-h-48 overflow-y-auto whitespace-pre-wrap rounded-md bg-[var(--at-elevated)] p-2 font-mono text-[10px] leading-relaxed text-[var(--at-ink)]">
                        {ref.content}
                      </pre>
                    ) : (
                      <>
                        <div className="grid grid-cols-2 gap-2">
                          <label className="block space-y-0.5">
                            <span className="text-[10px] text-[var(--at-ink-muted)]">相对路径（references/...）</span>
                            <input
                              value={ref.path}
                              onChange={e => patchAt(idx, { path: e.target.value })}
                              placeholder="references/lighting.md"
                              className="at-input-sm font-mono"
                            />
                          </label>
                          <label className="block space-y-0.5">
                            <span className="text-[10px] text-[var(--at-ink-muted)]">一句话说明（供索引展示）</span>
                            <input
                              value={ref.description ?? ''}
                              onChange={e => patchAt(idx, { description: e.target.value })}
                              placeholder="可选，方便模型判断是否需要读取"
                              className="at-input-sm"
                            />
                          </label>
                        </div>
                        <label className="block space-y-0.5">
                          <span className="flex items-center justify-between text-[10px] text-[var(--at-ink-muted)]">
                            <span>参考文档正文</span>
                            <span className="font-mono">{ref.content.length} / 32768</span>
                          </span>
                          <textarea
                            rows={5}
                            value={ref.content}
                            onChange={e => patchAt(idx, { content: e.target.value })}
                            placeholder="填写细则、词表、镜头参数表等纯文本内容…"
                            className="at-input-sm font-mono leading-relaxed"
                          />
                        </label>
                      </>
                    )}
                  </div>
                )}
              </div>
            )
          })}
        </div>
      )}
    </div>
  )
}
