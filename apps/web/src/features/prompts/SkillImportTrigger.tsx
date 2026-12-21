import { useRef, useState } from 'react'
import { Upload } from 'lucide-react'
import type { SkillImportConflictMode, SkillImportResultDto, SkillKind } from '@atelier/shared'
import { api, ApiError } from '../../api/client.js'
import { Banner } from '../../components/index.js'

interface PendingConflict {
  file: File
  existingId: string
  canOverwrite: boolean
  message: string
}

interface SkillImportTriggerProps {
  defaultKind: SkillKind
  label?: string
  onImported: (result: SkillImportResultDto) => void
  onError: (message: string) => void
}

export function SkillImportTrigger({
  defaultKind,
  label = '导入',
  onImported,
  onError,
}: SkillImportTriggerProps) {
  const inputRef = useRef<HTMLInputElement>(null)
  const [busy, setBusy] = useState(false)
  const [conflict, setConflict] = useState<PendingConflict | null>(null)

  const runImport = async (file: File, mode: SkillImportConflictMode): Promise<void> => {
    setBusy(true)
    onError('')
    try {
      const res = await api.importSkill(file, { kind: defaultKind, conflict: mode })
      setConflict(null)
      onImported(res)
    } catch (err) {
      if (err instanceof ApiError && err.status === 409 && err.data?.code === 'already_exists') {
        const existingTrust = err.data.existingTrust
        const existingKind = err.data.existingKind
        const resolvedKind = err.data.resolvedKind ?? defaultKind
        setConflict({
          file,
          existingId: String(err.data.existingId ?? ''),
          canOverwrite: existingTrust === 'user' && existingKind === resolvedKind,
          message: err.message,
        })
      } else {
        setConflict(null)
        onError(err instanceof Error ? err.message : String(err))
      }
    } finally {
      setBusy(false)
    }
  }

  return (
    <>
      <input
        ref={inputRef}
        type="file"
        accept=".zip,.md,.txt,application/zip,text/markdown,text/plain"
        className="hidden"
        onChange={e => {
          const picked = e.target.files?.[0]
          e.target.value = ''
          if (picked) void runImport(picked, 'fail')
        }}
      />
      <button
        type="button"
        disabled={busy}
        title="支持导入标准 Skill .zip 包（含 SKILL.md 与 references/）或单文件 .md"
        onClick={() => inputRef.current?.click()}
        className="inline-flex shrink-0 items-center gap-1 rounded-md border border-[var(--at-border-strong)] bg-[var(--at-elevated)] px-2 py-0.5 text-[11px] text-[var(--at-ink)] hover:border-[var(--at-accent-border)] hover:text-[var(--at-accent)] disabled:opacity-45"
      >
        <Upload className="h-3 w-3" />
        {busy ? '导入中…' : label}
      </button>

      {conflict && (
        <div className="w-full pt-1.5">
          <Banner
            tone="warning"
            message={conflict.message}
            onDismiss={() => setConflict(null)}
            action={(
              <div className="flex items-center gap-1">
                <button
                  type="button"
                  disabled={busy}
                  onClick={() => void runImport(conflict.file, 'rename')}
                  className="rounded-md bg-[var(--at-accent)] px-2 py-0.5 text-[10px] font-medium text-[var(--at-accent-fg)] hover:bg-[var(--at-accent-hover)] disabled:opacity-45"
                >
                  自动重命名导入
                </button>
                {conflict.canOverwrite && (
                  <button
                    type="button"
                    disabled={busy}
                    onClick={() => void runImport(conflict.file, 'overwrite')}
                    className="rounded-md bg-amber-600 px-2 py-0.5 text-[10px] font-medium text-white hover:bg-amber-500 disabled:opacity-45"
                  >
                    覆盖自定义项
                  </button>
                )}
              </div>
            )}
          />
        </div>
      )}
    </>
  )
}
