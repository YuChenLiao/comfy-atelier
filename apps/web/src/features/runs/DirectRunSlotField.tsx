import { useEffect, useRef, useState } from 'react'
import { Dices, Loader2, Upload, X } from 'lucide-react'
import type { WorkflowSlotDto } from '@atelier/shared'
import { api } from '../../api/client.js'
import { Switch } from '../../components/index.js'
import { handlePromptWeightKeyDown } from './prompt-weight.js'

const SEED_NAME_RE = /(?:^|_)seed(?:_\d+)?$|^(?:noise_seed|random_seed|refiner_seed)(?:_\d+)?$/i
const PROMPT_NAME_RE = /(prompt|positive|negative|caption|text|description)/i
const MEDIA_TYPES = new Set(['image', 'mask', 'audio', 'video'])

export function isSeedSlot(slot: WorkflowSlotDto): boolean {
  return slot.type === 'seed' || SEED_NAME_RE.test(slot.name)
}

export function isBooleanSlot(slot: WorkflowSlotDto): boolean {
  return slot.type === 'boolean' || slot.type === 'bool'
}

export function isNumericSlot(slot: WorkflowSlotDto): boolean {
  return slot.type === 'number' || slot.type === 'integer' || slot.type === 'int' || slot.type === 'float'
}

function fileBasename(raw: string): string {
  const parts = raw.split(/[\\/]/)
  return parts[parts.length - 1] || raw
}

interface DirectRunSlotFieldProps {
  slot: WorkflowSlotDto
  value: unknown
  mediaLabel?: string
  seedRandomized?: boolean
  disabled?: boolean
  onChange: (next: unknown, mediaLabel?: string) => void
  onUploadError?: (message: string) => void
  onUploadingChange?: (delta: 1 | -1) => void
}

export function DirectRunSlotField({
  slot,
  value,
  mediaLabel,
  seedRandomized,
  disabled,
  onChange,
  onUploadError,
  onUploadingChange,
}: DirectRunSlotFieldProps) {
  const [uploading, setUploading] = useState(false)
  const fileRef = useRef<HTMLInputElement>(null)
  const uploadSeqRef = useRef(0)
  const mountedRef = useRef(true)
  const title = slot.label || slot.name

  useEffect(() => {
    mountedRef.current = true
    return () => {
      mountedRef.current = false
      uploadSeqRef.current += 1
    }
  }, [])

  if (isBooleanSlot(slot)) {
    const checked = typeof value === 'boolean' ? value : Boolean(slot.default)
    return (
      <div className="flex items-center justify-between gap-3 rounded-lg border border-[var(--at-border)] bg-[var(--at-elevated)]/60 px-3 py-2">
        <div className="min-w-0">
          <div className="text-xs font-medium text-[var(--at-ink)]">{title}</div>
          <div className="truncate font-mono text-[10px] text-[var(--at-ink-muted)]">
            {slot.name}{slot.hint ? ` · ${slot.hint}` : ''}
          </div>
        </div>
        <Switch checked={checked} disabled={disabled} label={title} onChange={next => onChange(next)} />
      </div>
    )
  }

  if (MEDIA_TYPES.has(slot.type)) {
    const strVal = typeof value === 'string' ? value.trim() : ''
    const displayName = mediaLabel || (strVal ? fileBasename(strVal) : '')
    const accept = slot.type === 'audio' ? 'audio/*' : slot.type === 'video' ? 'video/*' : 'image/*'
    return (
      <div className="space-y-1">
        <div className="flex items-center justify-between text-xs">
          <span className="font-medium text-[var(--at-ink-secondary)]">
            {title}
            {slot.required && <span className="ml-0.5 text-rose-500">*</span>}
            <span className="ml-1 font-mono text-[10px] text-[var(--at-ink-muted)]">({slot.name})</span>
          </span>
          <span className="text-[10px] text-[var(--at-ink-muted)]">{slot.type}</span>
        </div>
        <div className="flex flex-wrap items-center gap-2 rounded-lg border border-[var(--at-border)] bg-[var(--at-elevated)]/60 px-2.5 py-2 text-xs">
          <input
            ref={fileRef}
            type="file"
            accept={accept}
            className="hidden"
            onChange={e => {
              const file = e.target.files?.[0]
              e.target.value = ''
              if (!file) return
              const seq = ++uploadSeqRef.current
              setUploading(true)
              onUploadingChange?.(1)
              void api.uploadMedia(file)
                .then(uploaded => {
                  if (!mountedRef.current || seq !== uploadSeqRef.current) return
                  onChange(uploaded.id, uploaded.name)
                })
                .catch(err => {
                  if (!mountedRef.current || seq !== uploadSeqRef.current) return
                  onUploadError?.(err instanceof Error ? err.message : '上传文件失败')
                })
                .finally(() => {
                  onUploadingChange?.(-1)
                  if (mountedRef.current && seq === uploadSeqRef.current) setUploading(false)
                })
            }}
          />
          <span className="min-w-0 flex-1 truncate font-mono text-[11px] text-[var(--at-ink)]">
            {displayName || '未绑定文件（留空使用工作流默认）'}
          </span>
          <button
            type="button"
            disabled={disabled || uploading}
            onClick={() => fileRef.current?.click()}
            className="inline-flex items-center gap-1 rounded-md border border-[var(--at-border-strong)] bg-[var(--at-surface)] px-2 py-1 text-[11px] text-[var(--at-ink-secondary)] hover:border-[var(--at-accent-border)] hover:text-[var(--at-accent)] disabled:opacity-45"
          >
            {uploading ? <Loader2 className="h-3 w-3 animate-spin" /> : <Upload className="h-3 w-3" />}
            上传替换
          </button>
          {strVal && (
            <button
              type="button"
              aria-label={`清除 ${title}`}
              disabled={disabled || uploading}
              onClick={() => {
                uploadSeqRef.current += 1
                onChange('', '')
              }}
              className="rounded-md p-1 text-[var(--at-ink-muted)] hover:bg-[var(--at-hover)] hover:text-rose-500 disabled:opacity-45"
            >
              <X className="h-3.5 w-3.5" />
            </button>
          )}
        </div>
      </div>
    )
  }

  if (slot.options && slot.options.length > 0) {
    const strVal = value !== undefined && value !== null ? String(value) : ''
    const hasCustom = strVal !== '' && !slot.options.includes(strVal)
    return (
      <label className="block space-y-1">
        <span className="flex items-center justify-between text-xs text-[var(--at-ink-secondary)]">
          <span>
            {title}
            {slot.required && <span className="ml-0.5 text-rose-500">*</span>}
          </span>
          <span className="font-mono text-[10px] text-[var(--at-ink-muted)]">{slot.name}</span>
        </span>
        <select
          aria-label={title}
          aria-required={slot.required || undefined}
          value={strVal}
          disabled={disabled}
          onChange={e => onChange(e.target.value)}
          className="at-input py-1.5 text-xs"
        >
          {(strVal === '' || !slot.required) && <option value="">（使用工作流默认）</option>}
          {hasCustom && <option value={strVal}>{strVal}</option>}
          {slot.options.map(opt => (
            <option key={opt} value={opt}>{opt}</option>
          ))}
        </select>
      </label>
    )
  }

  if (isSeedSlot(slot)) {
    const strVal = value !== undefined && value !== null ? String(value) : ''
    return (
      <div className="space-y-1">
        <div className="flex items-center justify-between text-xs text-[var(--at-ink-secondary)]">
          <span>{title}</span>
          <span className="font-mono text-[10px] text-[var(--at-ink-muted)]">
            {seedRandomized ? '本次提交将自动随机' : slot.name}
          </span>
        </div>
        <div className="flex items-center gap-1.5">
          <input
            type="number"
            step="1"
            aria-label={title}
            value={strVal}
            disabled={disabled || seedRandomized}
            onChange={e => onChange(e.target.value)}
            placeholder="留空或点击随机"
            className="at-input py-1.5 font-mono text-xs disabled:opacity-55"
          />
          <button
            type="button"
            disabled={disabled || seedRandomized}
            onClick={() => onChange(String(Math.floor(Math.random() * 2_147_483_647)))}
            title="生成随机种子"
            className="inline-flex shrink-0 items-center gap-1 rounded-lg border border-[var(--at-border-strong)] bg-[var(--at-elevated)] px-2.5 py-1.5 text-xs text-[var(--at-ink-secondary)] hover:border-[var(--at-accent-border)] hover:text-[var(--at-accent)] disabled:opacity-45"
          >
            <Dices className="h-3.5 w-3.5" />
            随机
          </button>
        </div>
      </div>
    )
  }

  if (isNumericSlot(slot)) {
    const strVal = value !== undefined && value !== null ? String(value) : ''
    return (
      <label className="block space-y-1">
        <span className="flex items-center justify-between text-xs text-[var(--at-ink-secondary)]">
          <span>
            {title}
            {slot.required && <span className="ml-0.5 text-rose-500">*</span>}
          </span>
          <span className="font-mono text-[10px] text-[var(--at-ink-muted)]">{slot.name}</span>
        </span>
        <input
          type="number"
          step={slot.type === 'integer' || slot.type === 'int' ? '1' : 'any'}
          aria-label={title}
          aria-required={slot.required || undefined}
          value={strVal}
          disabled={disabled}
          onChange={e => onChange(e.target.value)}
          className="at-input py-1.5 font-mono text-xs"
        />
      </label>
    )
  }

  const strVal = value !== undefined && value !== null ? String(value) : ''
  const isPromptLike = slot.type === 'text' || PROMPT_NAME_RE.test(slot.name) || strVal.length > 60
  if (isPromptLike) {
    return (
      <label className="block space-y-1">
        <span className="flex items-center justify-between gap-2 text-xs text-[var(--at-ink-secondary)]">
          <span>
            {title}
            {slot.required && <span className="ml-0.5 text-rose-500">*</span>}
          </span>
          <span className="text-[10px] text-[var(--at-ink-muted)]">
            {slot.name} · 选中词按 Ctrl+↑/↓ 调权重
          </span>
        </span>
        <textarea
          rows={slot.name.toLowerCase().includes('neg') ? 2 : 4}
          aria-label={title}
          aria-required={slot.required || undefined}
          value={strVal}
          disabled={disabled}
          onChange={e => onChange(e.target.value)}
          onKeyDown={e => handlePromptWeightKeyDown(e, strVal, next => onChange(next))}
          placeholder={slot.hint || `输入 ${title}…`}
          className="at-input py-1.5 font-mono text-xs leading-relaxed"
        />
      </label>
    )
  }

  return (
    <label className="block space-y-1">
      <span className="flex items-center justify-between text-xs text-[var(--at-ink-secondary)]">
        <span>
          {title}
          {slot.required && <span className="ml-0.5 text-rose-500">*</span>}
        </span>
        <span className="font-mono text-[10px] text-[var(--at-ink-muted)]">{slot.name}</span>
      </span>
      <input
        type="text"
        aria-label={title}
        aria-required={slot.required || undefined}
        value={strVal}
        disabled={disabled}
        onChange={e => onChange(e.target.value)}
        placeholder={slot.hint || ''}
        className="at-input py-1.5 text-xs"
      />
    </label>
  )
}
