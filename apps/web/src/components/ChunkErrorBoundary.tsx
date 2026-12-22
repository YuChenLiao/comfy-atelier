import { Component } from 'react'
import type { ErrorInfo, ReactNode } from 'react'
import { AlertTriangle, RotateCcw } from 'lucide-react'

export interface ChunkErrorBoundaryProps {
  children: ReactNode
  label?: string
  onDismiss?: () => void
}

interface ChunkErrorBoundaryState {
  hasError: boolean
  message: string
}

export class ChunkErrorBoundary extends Component<ChunkErrorBoundaryProps, ChunkErrorBoundaryState> {
  state: ChunkErrorBoundaryState = { hasError: false, message: '' }

  static getDerivedStateFromError(error: unknown): ChunkErrorBoundaryState {
    const message = error instanceof Error ? error.message : String(error)
    return { hasError: true, message }
  }

  componentDidCatch(_error: unknown, _info: ErrorInfo): void {
    // Error captured by state fallback UI; avoid crashing the root React tree
  }

  private handleRetry = (): void => {
    this.setState({ hasError: false, message: '' })
  }

  render(): ReactNode {
    if (!this.state.hasError) return this.props.children
    const { label = '模块', onDismiss } = this.props
    return (
      <div
        role="alert"
        className="flex flex-col items-center justify-center gap-2 rounded-xl border border-amber-500/35 bg-amber-500/10 p-4 text-center text-xs text-amber-800 dark:text-amber-200"
      >
        <div className="inline-flex items-center gap-1.5 font-medium">
          <AlertTriangle className="h-4 w-4 shrink-0" />
          <span>{label}加载失败</span>
        </div>
        {this.state.message && (
          <p className="max-w-xs truncate text-[11px] opacity-80" title={this.state.message}>
            {this.state.message}
          </p>
        )}
        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={this.handleRetry}
            className="inline-flex items-center gap-1 rounded-md border border-amber-500/40 bg-amber-500/15 px-2.5 py-1 text-[11px] font-medium transition hover:bg-amber-500/25"
          >
            <RotateCcw className="h-3 w-3" />
            重试加载
          </button>
          {onDismiss && (
            <button
              type="button"
              onClick={() => { this.handleRetry(); onDismiss() }}
              className="rounded-md border border-amber-500/30 px-2.5 py-1 text-[11px] transition hover:bg-amber-500/15"
            >
              关闭
            </button>
          )}
        </div>
      </div>
    )
  }
}
