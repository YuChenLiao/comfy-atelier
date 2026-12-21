import { Injectable } from '@nestjs/common'
import type { ActiveTurnInfo } from '@atelier/shared'

export interface AcquireTurnLockOptions {
  turnId?: string
  source?: 'user' | 'reactive' | 'pipeline'
  abortController?: AbortController
}

interface LockEntry {
  turnId?: string
  source?: 'user' | 'reactive' | 'pipeline'
  abortController?: AbortController
}

@Injectable()
export class ConversationTurnLock {
  private readonly active = new Map<string, LockEntry>()
  private readonly releaseListeners = new Set<(conversationId: string) => void>()

  isLocked(conversationId: string): boolean {
    return this.active.has(conversationId)
  }

  getActiveTurn(conversationId: string): ActiveTurnInfo | null {
    const entry = this.active.get(conversationId)
    if (!entry?.turnId || !entry.source) return null
    return { turnId: entry.turnId, source: entry.source }
  }

  tryAcquire(conversationId: string, opts?: AcquireTurnLockOptions): (() => void) | null {
    if (this.active.has(conversationId)) return null
    const entry: LockEntry = {
      ...(opts?.turnId ? { turnId: opts.turnId } : {}),
      ...(opts?.source ? { source: opts.source } : {}),
      ...(opts?.abortController ? { abortController: opts.abortController } : {}),
    }
    this.active.set(conversationId, entry)
    let released = false
    return () => {
      if (released) return
      released = true
      if (this.active.get(conversationId) === entry) {
        this.active.delete(conversationId)
        for (const listener of [...this.releaseListeners]) {
          try {
            listener(conversationId)
          } catch {
            // Listener failures must not break lock release.
          }
        }
      }
    }
  }

  abort(conversationId: string): boolean {
    const entry = this.active.get(conversationId)
    if (!entry?.abortController || entry.abortController.signal.aborted) return false
    entry.abortController.abort()
    return true
  }

  onRelease(listener: (conversationId: string) => void): () => void {
    this.releaseListeners.add(listener)
    return () => {
      this.releaseListeners.delete(listener)
    }
  }
}
