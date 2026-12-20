import { useEffect, useState } from 'react'
import { Upload, X } from 'lucide-react'
import type { WorkflowBundlePreviewDto } from '@atelier/shared'
import { api, WorkflowExistsError } from '../../api/client.js'

export interface DroppedWorkflowDraft {
  name: string
  text: string
  seq: number
  bundleFile?: File
}

interface WorkflowImportModalProps {
  draft: DroppedWorkflowDraft | null
  onClose: () => void
  onNotice: (msg: string) => void
  onBatchReport: (lines: string[]) => void
  onImported: () => void
}

function isZipFile(file: File): boolean {
  return file.type === 'application/zip' || /\.(?:cwb\.)?zip$/i.test(file.name)
}

export function WorkflowImportModal({
  draft,
  onClose,
  onNotice,
  onBatchReport,
  onImported,
}: WorkflowImportModalProps) {
  const [name, setName] = useState('')
  const [jsonText, setJsonText] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [bundleState, setBundleState] = useState<{
    file: File
    preview: WorkflowBundlePreviewDto
    modelMap: Record<string, string>
  } | null>(null)
  const [pendingOverwrite, setPendingOverwrite] = useState<{
    workflowId: string
    mode: 'json' | 'png' | 'bundle'
    file?: File
  } | null>(null)

  const inspectBundle = async (file: File): Promise<void> => {
    setBusy(true)
    setError('')
    setPendingOverwrite(null)
    try {
      const preview = await api.previewWorkflowBundle(file)
      const initialMap: Record<string, string> = {}
      for (const missing of preview.missingModels) {
        const candidates = preview.suggestModels[missing]?.length
          ? preview.suggestModels[missing]!
          : preview.availableModels
        if (candidates[0]) initialMap[missing] = candidates[0]
      }
      setBundleState({ file, preview, modelMap: initialMap })
      setName(prev => prev.trim() || preview.suggestedId)
      setJsonText('')
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err))
    } finally {
      setBusy(false)
    }
  }

  useEffect(() => {
    if (!draft) return
    if (draft.bundleFile) {
      void inspectBundle(draft.bundleFile)
      return
    }
    setBundleState(null)
    setJsonText(draft.text)
    setName(prev => prev.trim() || draft.name)
    setPendingOverwrite(null)
    setError('')
  }, [draft])

  const handleFiles = async (fileList: FileList | null): Promise<void> => {
    const files = fileList ? Array.from(fileList) : []
    if (files.length === 0) return

    if (files.length === 1) {
      const file = files[0]!
      if (isZipFile(file)) {
        await inspectBundle(file)
        return
      }
      if (file.type === 'image/png' || /\.png$/i.test(file.name)) {
        setBusy(true)
        setError('')
        try {
          const targetName = name.trim() || file.name.replace(/\.png$/i, '')
          const res = await api.importWorkflowFile(file, { name: targetName })
          onNotice(res.replaced ? `已更新工作流：${res.workflowId}` : `已导入工作流：${res.workflowId}`)
          onImported()
          onClose()
        } catch (err) {
          if (err instanceof WorkflowExistsError) {
            setPendingOverwrite({ workflowId: err.workflowId, mode: 'png', file })
          } else {
            setError(err instanceof Error ? err.message : String(err))
          }
        } finally {
          setBusy(false)
        }
        return
      }
      const text = await file.text()
      setBundleState(null)
      setJsonText(text)
      if (!name.trim()) setName(file.name.replace(/\.json$/i, ''))
      setPendingOverwrite(null)
      setError('')
      return
    }

    setBusy(true)
    const okList: string[] = []
    const failList: string[] = []
    for (const file of files) {
      try {
        if (isZipFile(file)) {
          const res = await api.importWorkflowBundle(file)
          okList.push(res.workflowId)
        } else {
          const res = await api.importWorkflowFile(file, { name: file.name.replace(/\.(png|json)$/i, '') })
          okList.push(res.workflowId)
        }
      } catch (err) {
        failList.push(`${file.name}：${err instanceof Error ? err.message : String(err)}`)
      }
    }
    setBusy(false)
    onBatchReport([
      ...(okList.length > 0 ? [`批量导入成功 ${okList.length} 份：${okList.join('、')}`] : []),
      ...(failList.length > 0 ? [`失败 ${failList.length} 份：`, ...failList] : []),
    ])
    onImported()
    onClose()
  }

  const submit = async (overwrite = false): Promise<void> => {
    setBusy(true)
    setError('')
    try {
      if (pendingOverwrite?.mode === 'png' && pendingOverwrite.file && overwrite) {
        const res = await api.importWorkflowFile(pendingOverwrite.file, {
          name: name.trim() || pendingOverwrite.workflowId,
          overwrite: true,
        })
        onNotice(`已覆盖导入：${res.workflowId}`)
        onImported()
        onClose()
        return
      }
      if (bundleState) {
        const res = await api.importWorkflowBundle(bundleState.file, {
          ...(name.trim() ? { workflowId: name.trim() } : {}),
          overwrite,
          modelMap: bundleState.modelMap,
        })
        onNotice(res.replaced ? `已覆盖导入：${res.workflowId}` : `已导入分享包：${res.workflowId}`)
        onImported()
        onClose()
        return
      }
      if (!jsonText.trim()) {
        setError('请粘贴工作流 JSON，或选择 .json / .png / .cwb.zip 文件')
        return
      }
      const res = await api.importWorkflowJson({
        ...(name.trim() ? { name: name.trim() } : {}),
        jsonText,
        overwrite,
      })
      onNotice(res.replaced ? `已覆盖导入：${res.workflowId}` : `已导入工作流：${res.workflowId}`)
      onImported()
      onClose()
    } catch (err) {
      if (err instanceof WorkflowExistsError) {
        setPendingOverwrite({
          workflowId: err.workflowId,
          mode: bundleState ? 'bundle' : 'json',
        })
      } else {
        setError(err instanceof Error ? err.message : String(err))
      }
    } finally {
      setBusy(false)
    }
  }

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/55 p-4 backdrop-blur-xs"
      onClick={onClose}
    >
      <div
        role="dialog"
        aria-label="导入工作流"
        className="flex max-h-[85vh] w-full max-w-lg flex-col overflow-hidden rounded-2xl border border-[var(--at-border-strong)] bg-[var(--at-surface)] text-[var(--at-ink)] shadow-2xl"
        onClick={e => e.stopPropagation()}
        onDragOver={e => e.preventDefault()}
        onDrop={e => {
          e.preventDefault()
          e.stopPropagation()
          void handleFiles(e.dataTransfer.files)
        }}
      >
        <div className="flex items-center justify-between border-b border-[var(--at-border)] px-4 py-3">
          <div>
            <div className="text-sm font-semibold">导入工作流</div>
            <div className="text-[11px] text-[var(--at-ink-muted)]">支持粘贴 JSON（API/UI）、ComfyUI PNG 或 .cwb.zip 分享包</div>
          </div>
          <button type="button" onClick={onClose} className="rounded-lg p-1 text-[var(--at-ink-muted)] hover:bg-[var(--at-hover)]">
            <X className="h-4 w-4" />
          </button>
        </div>

        <div className="flex-1 space-y-3 overflow-y-auto p-4 text-xs">
          <input
            type="text"
            value={name}
            disabled={busy}
            placeholder="工作流 ID / 名称（留空自动生成）"
            onChange={e => { setName(e.target.value); setPendingOverwrite(null) }}
            className="w-full rounded-lg border border-[var(--at-border)] bg-[var(--at-canvas)] px-3 py-1.5 text-xs outline-none focus:border-[var(--at-accent)]"
          />

          {bundleState ? (
            <div className="space-y-2 rounded-xl border border-[var(--at-border)] bg-[var(--at-elevated)] p-3">
              <div className="flex flex-wrap items-center gap-1.5 text-[11px]">
                <span>{bundleState.preview.manifest.requiredNodes.length} 个依赖节点</span>
                {bundleState.preview.manifest.hasSkill && (
                  <span className="rounded bg-[var(--at-accent-soft)] px-1.5 py-0.5 text-[10px] text-[var(--at-accent)]">含 Skill</span>
                )}
                {bundleState.preview.manifest.hasSchema && (
                  <span className="rounded bg-[var(--at-surface)] px-1.5 py-0.5 text-[10px]">含 Schema</span>
                )}
              </div>

              {bundleState.preview.missingNodes.length > 0 && (
                <div className="space-y-1 rounded-lg bg-rose-500/10 p-2 text-[11px] text-rose-700 dark:text-rose-300">
                  <div>缺失节点：{bundleState.preview.missingNodes.join('、')}</div>
                  <button
                    type="button"
                    onClick={() => void navigator.clipboard?.writeText(bundleState.preview.missingNodes.join('\n')).catch(() => {})}
                    className="underline"
                  >
                    复制节点名列表
                  </button>
                </div>
              )}

              {bundleState.preview.missingModels.length > 0 && (
                <div className="space-y-1.5">
                  <div className="text-[11px] font-medium">缺失模型替身映射</div>
                  {bundleState.preview.missingModels.map(missing => {
                    const candidates = bundleState.preview.suggestModels[missing]?.length
                      ? bundleState.preview.suggestModels[missing]!
                      : bundleState.preview.availableModels
                    return (
                      <label key={missing} className="flex items-center gap-2 text-[11px]">
                        <span className="w-36 truncate font-mono text-[var(--at-ink-secondary)]" title={missing}>{missing}</span>
                        <select
                          value={bundleState.modelMap[missing] ?? ''}
                          disabled={busy}
                          onChange={e => setBundleState(prev => (prev ? {
                            ...prev,
                            modelMap: { ...prev.modelMap, [missing]: e.target.value },
                          } : null))}
                          className="min-w-0 flex-1 rounded-md border border-[var(--at-border)] bg-[var(--at-surface)] px-2 py-1 text-[11px]"
                        >
                          <option value="">保持原名</option>
                          {candidates.map(c => <option key={c} value={c}>{c}</option>)}
                        </select>
                      </label>
                    )
                  })}
                </div>
              )}
            </div>
          ) : (
            <textarea
              rows={7}
              value={jsonText}
              disabled={busy}
              placeholder="在此粘贴 ComfyUI 工作流 JSON，或直接把文件拖入窗口…"
              onChange={e => { setJsonText(e.target.value); setPendingOverwrite(null) }}
              className="w-full rounded-lg border border-[var(--at-border)] bg-[var(--at-canvas)] px-3 py-2 font-mono text-[11px] outline-none focus:border-[var(--at-accent)]"
            />
          )}

          {error && (
            <div className="rounded-lg bg-rose-500/10 px-3 py-2 text-[11px] text-rose-600 dark:text-rose-300">
              {error}
            </div>
          )}

          {pendingOverwrite && (
            <div className="flex items-center justify-between gap-2 rounded-lg border border-amber-500/35 bg-amber-500/10 px-3 py-2 text-[11px] text-amber-700 dark:text-amber-300">
              <span>同名工作流「{pendingOverwrite.workflowId}」已存在，是否覆盖？</span>
              <button
                type="button"
                disabled={busy}
                onClick={() => void submit(true)}
                className="shrink-0 rounded-md bg-amber-600 px-2.5 py-1 font-medium text-white hover:bg-amber-500"
              >
                确认覆盖
              </button>
            </div>
          )}
        </div>

        <div className="flex items-center justify-between border-t border-[var(--at-border)] px-4 py-3">
          <label className="inline-flex cursor-pointer items-center gap-1.5 rounded-lg border border-[var(--at-border-strong)] bg-[var(--at-elevated)] px-3 py-1.5 text-xs hover:border-[var(--at-accent-border)] hover:text-[var(--at-accent)]">
            <Upload className="h-3.5 w-3.5" />
            <span>选择文件</span>
            <input
              type="file"
              accept=".json,.png,.zip,.cwb.zip,application/json,image/png,application/zip"
              multiple
              className="sr-only"
              disabled={busy}
              onChange={e => {
                void handleFiles(e.target.files)
                e.target.value = ''
              }}
            />
          </label>
          <div className="flex items-center gap-2">
            <button
              type="button"
              disabled={busy}
              onClick={onClose}
              className="rounded-lg border border-[var(--at-border)] px-3 py-1.5 text-xs hover:bg-[var(--at-hover)]"
            >
              取消
            </button>
            <button
              type="button"
              disabled={busy}
              onClick={() => void submit(false)}
              className="rounded-lg bg-[var(--at-accent)] px-3.5 py-1.5 text-xs font-medium text-[var(--at-accent-fg)] hover:bg-[var(--at-accent-hover)] disabled:opacity-45"
            >
              {busy ? '处理中…' : '导入'}
            </button>
          </div>
        </div>
      </div>
    </div>
  )
}
