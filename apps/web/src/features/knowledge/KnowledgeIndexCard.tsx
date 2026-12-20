import { AlertTriangle, Cpu, Database, Loader2, RefreshCw, Settings2, Square } from 'lucide-react'
import type {
  EmbeddingModelState,
  EmbeddingProviderKind,
  RagSourceType,
  RagStatusResponse,
  RagSyncRequest,
} from '@atelier/shared'

interface KnowledgeIndexCardProps {
  status: RagStatusResponse | null
  loading: boolean
  busyAction: string | null
  error?: string
  onSync: (req: RagSyncRequest) => void
  onCancel: () => void
  onRefresh: () => void
  onOpenEmbeddingSettings: () => void
}

const PROVIDER_LABELS: Record<EmbeddingProviderKind, string> = {
  'local-onnx': '本地 ONNX',
  gemini: 'Gemini',
  'openai-compat': 'OpenAI 兼容',
  'lexical-only': '仅词法检索',
}

const SOURCE_LABELS: Record<RagSourceType, string> = {
  workflow: '工作流',
  material_entry: '素材条目',
  material_collection: '素材组合卡',
  asset_recipe: '成图配方',
}

const PHASE_LABELS: Record<string, string> = {
  idle: '空闲',
  lexical: '词法入库中',
  vectorizing: '向量计算中',
  cancelling: '正在中止',
}

function modelStateBadge(state: EmbeddingModelState, progress?: number): { label: string; tone: string } {
  switch (state) {
    case 'ready':
      return { label: '就绪', tone: 'bg-emerald-500/15 text-emerald-700 dark:text-emerald-300' }
    case 'downloading':
      return {
        label: progress !== undefined ? `下载中 ${progress}%` : '下载模型中',
        tone: 'bg-sky-500/15 text-sky-700 dark:text-sky-300',
      }
    case 'loading':
      return { label: '加载中…', tone: 'bg-sky-500/15 text-sky-700 dark:text-sky-300' }
    case 'degraded':
      return { label: '已降级', tone: 'bg-amber-500/15 text-amber-700 dark:text-amber-300' }
    default:
      return { label: '按需加载', tone: 'bg-[var(--at-elevated)] text-[var(--at-ink-muted)]' }
  }
}

export function KnowledgeIndexCard({
  status,
  loading,
  busyAction,
  error,
  onSync,
  onCancel,
  onRefresh,
  onOpenEmbeddingSettings,
}: KnowledgeIndexCardProps) {
  const syncRunning = status?.sync.running === true
  const stateInfo = status ? modelStateBadge(status.modelState, status.downloadProgress) : null
  const syncPct = status && status.sync.total > 0
    ? Math.min(100, Math.round((status.sync.processed / status.sync.total) * 100))
    : 0

  return (
    <div className="space-y-3 rounded-xl border border-[var(--at-border)] bg-[var(--at-surface)] p-3 text-xs">
      <div className="flex items-center justify-between gap-2">
        <div className="flex items-center gap-1.5 font-medium text-[var(--at-ink)]">
          <Database className="h-3.5 w-3.5 text-[var(--at-accent)]" />
          <span>索引与向量状态</span>
        </div>
        <div className="flex items-center gap-1">
          <button
            type="button"
            onClick={onOpenEmbeddingSettings}
            className="inline-flex items-center gap-1 rounded-md border border-[var(--at-border)] bg-[var(--at-elevated)] px-2 py-0.5 text-[11px] text-[var(--at-ink-secondary)] transition hover:border-[var(--at-accent-border)] hover:text-[var(--at-accent)]"
          >
            <Settings2 className="h-3 w-3" />
            Embedding 配置
          </button>
          <button
            type="button"
            title="刷新索引状态"
            disabled={loading}
            onClick={onRefresh}
            className="rounded-md p-1 text-[var(--at-ink-muted)] transition hover:bg-[var(--at-hover)] hover:text-[var(--at-ink)] disabled:opacity-40"
          >
            <RefreshCw className={`h-3.5 w-3.5 ${loading ? 'animate-spin' : ''}`} />
          </button>
        </div>
      </div>

      {error && (
        <div className="rounded-lg bg-rose-500/15 px-2.5 py-1.5 text-[11px] text-rose-700 dark:text-rose-200">
          {error}
        </div>
      )}

      {!status ? (
        loading ? (
          <div className="flex items-center gap-2 py-2 text-[11px] text-[var(--at-ink-muted)]">
            <Loader2 className="h-3.5 w-3.5 animate-spin" />
            <span>正在读取知识库状态…</span>
          </div>
        ) : (
          <div className="flex items-center justify-between py-1.5 text-[11px] text-[var(--at-ink-muted)]">
            <span>未能获取知识库状态</span>
            <button
              type="button"
              onClick={onRefresh}
              className="rounded-md border border-[var(--at-border-strong)] bg-[var(--at-elevated)] px-2 py-0.5 text-[11px] text-[var(--at-accent)] transition hover:border-[var(--at-accent)]"
            >
              重试
            </button>
          </div>
        )
      ) : (
        <>
          <div className="flex flex-wrap items-center justify-between gap-1.5 rounded-lg bg-[var(--at-elevated)] px-2.5 py-1.5">
            <div className="flex min-w-0 items-center gap-1.5">
              <Cpu className="h-3.5 w-3.5 shrink-0 text-[var(--at-accent)]" />
              <span className="shrink-0 font-medium text-[var(--at-ink)]">
                {PROVIDER_LABELS[status.provider]}
              </span>
              {status.modelTag && (
                <span
                  title={status.modelTag}
                  className="truncate font-mono text-[10px] text-[var(--at-ink-muted)]"
                >
                  {status.modelTag}
                </span>
              )}
            </div>
            {stateInfo && (
              <span className={`shrink-0 rounded-full px-2 py-0.5 text-[10px] font-medium ${stateInfo.tone}`}>
                {stateInfo.label}
              </span>
            )}
          </div>

          {(status.degradedReason || status.sync.lastError || !status.pgvector) && (
            <div className="flex items-start gap-1.5 rounded-lg bg-amber-500/12 px-2.5 py-1.5 text-[11px] text-amber-800 dark:text-amber-200">
              <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0" />
              <span className="leading-relaxed">
                {status.degradedReason
                  || status.sync.lastError
                  || '当前数据库未启用 pgvector，已自动使用词法检索'}
              </span>
            </div>
          )}

          <div className="space-y-1.5">
            {status.bySource.map(item => {
              const pct = item.total > 0
                ? Math.min(100, Math.round((item.currentModelVectorized / item.total) * 100))
                : 0
              return (
                <div key={item.sourceType} className="space-y-0.5">
                  <div className="flex items-center justify-between text-[11px]">
                    <span className="text-[var(--at-ink-secondary)]">{SOURCE_LABELS[item.sourceType]}</span>
                    <span className="font-mono text-[10px] text-[var(--at-ink-muted)]">
                      {item.currentModelVectorized} / {item.total}
                    </span>
                  </div>
                  <div className="h-1.5 overflow-hidden rounded-full bg-[var(--at-elevated)]">
                    <div
                      className="h-full rounded-full bg-[var(--at-accent)] transition-all duration-300"
                      style={{ width: `${pct}%` }}
                    />
                  </div>
                </div>
              )
            })}
          </div>

          {syncRunning ? (
            <div className="space-y-2 rounded-lg border border-[var(--at-accent-border)] bg-[var(--at-accent-soft)] p-2.5">
              <div className="flex items-center justify-between text-[11px]">
                <span className="inline-flex items-center gap-1.5 font-medium text-[var(--at-accent)]">
                  <Loader2 className="h-3 w-3 animate-spin" />
                  {PHASE_LABELS[status.sync.phase] ?? status.sync.phase}
                </span>
                <span className="font-mono text-[10px] text-[var(--at-ink-secondary)]">
                  {status.sync.processed} / {status.sync.total} · 已向量化 {status.sync.embedded}
                </span>
              </div>
              <div className="h-1.5 overflow-hidden rounded-full bg-[var(--at-surface)]">
                <div
                  className="h-full rounded-full bg-[var(--at-accent)] transition-all duration-300"
                  style={{ width: `${syncPct}%` }}
                />
              </div>
              <div className="flex justify-end">
                <button
                  type="button"
                  disabled={busyAction === 'cancel' || status.sync.phase === 'cancelling'}
                  onClick={onCancel}
                  className="inline-flex items-center gap-1 rounded-md border border-rose-500/30 bg-rose-500/10 px-2.5 py-1 text-[11px] font-medium text-rose-700 transition hover:bg-rose-500/20 disabled:opacity-50 dark:text-rose-200"
                >
                  <Square className="h-3 w-3" />
                  中止同步
                </button>
              </div>
            </div>
          ) : (
            <div className="flex flex-wrap gap-1.5 pt-0.5">
              <button
                type="button"
                disabled={busyAction !== null}
                onClick={() => onSync({ scope: 'personal', vectorize: true })}
                className="rounded-lg bg-[var(--at-accent)] px-2.5 py-1.5 text-[11px] font-medium text-[var(--at-accent-fg)] transition hover:bg-[var(--at-accent-hover)] disabled:opacity-50"
              >
                同步个人域
              </button>
              <button
                type="button"
                disabled={busyAction !== null || !status.pgvector || status.provider === 'lexical-only'}
                onClick={() => onSync({ scope: 'all', vectorize: true })}
                className="rounded-lg border border-[var(--at-border-strong)] bg-[var(--at-elevated)] px-2.5 py-1.5 text-[11px] text-[var(--at-ink-secondary)] transition hover:border-[var(--at-accent-border)] hover:text-[var(--at-accent)] disabled:opacity-40"
              >
                全量向量化
              </button>
              <button
                type="button"
                disabled={busyAction !== null}
                onClick={() => onSync({ scope: 'all', vectorize: false })}
                className="rounded-lg border border-[var(--at-border)] bg-[var(--at-elevated)] px-2.5 py-1.5 text-[11px] text-[var(--at-ink-secondary)] transition hover:bg-[var(--at-hover)] hover:text-[var(--at-ink)] disabled:opacity-40"
              >
                仅刷新词法
              </button>
            </div>
          )}
        </>
      )}
    </div>
  )
}
