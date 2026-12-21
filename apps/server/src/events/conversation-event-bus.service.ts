import { Injectable } from '@nestjs/common'
import type { OnModuleDestroy } from '@nestjs/common'
import type { Response } from 'express'
import type { AtelierSseEvent } from '@atelier/shared'

const MAX_SUBSCRIBERS_PER_CONVERSATION = 8
const MAX_TOTAL_SUBSCRIBERS = 32
const HEARTBEAT_INTERVAL_MS = 25_000

interface SubscriberEntry {
  conversationId: string
  send: (event: AtelierSseEvent) => void
  ping?: () => void
  close: () => void
}

@Injectable()
export class ConversationEventBus implements OnModuleDestroy {
  private readonly byConversation = new Map<string, Set<SubscriberEntry>>()
  private readonly allEntries = new Set<SubscriberEntry>()
  private heartbeatTimer: ReturnType<typeof setInterval> | undefined
  private shuttingDown = false

  private ensureHeartbeat(): void {
    if (this.heartbeatTimer !== undefined) return
    this.heartbeatTimer = setInterval(() => {
      for (const entry of [...this.allEntries]) {
        try {
          entry.ping?.()
        } catch {
          this.removeEntry(entry)
          entry.close()
        }
      }
    }, HEARTBEAT_INTERVAL_MS)
    this.heartbeatTimer.unref?.()
  }

  private maybeStopHeartbeat(): void {
    if (this.allEntries.size > 0 || this.heartbeatTimer === undefined) return
    clearInterval(this.heartbeatTimer)
    this.heartbeatTimer = undefined
  }

  private removeEntry(entry: SubscriberEntry): void {
    this.allEntries.delete(entry)
    const set = this.byConversation.get(entry.conversationId)
    if (set) {
      set.delete(entry)
      if (set.size === 0) this.byConversation.delete(entry.conversationId)
    }
    this.maybeStopHeartbeat()
  }

  private addEntry(entry: SubscriberEntry): () => void {
    let set = this.byConversation.get(entry.conversationId)
    if (!set) {
      set = new Set()
      this.byConversation.set(entry.conversationId, set)
    }

    // Enforce per-conversation and global bounds by evicting oldest connection first.
    while (set.size >= MAX_SUBSCRIBERS_PER_CONVERSATION) {
      const oldest = set.values().next().value as SubscriberEntry | undefined
      if (!oldest) break
      this.removeEntry(oldest)
      oldest.close()
    }
    while (this.allEntries.size >= MAX_TOTAL_SUBSCRIBERS) {
      const oldest = this.allEntries.values().next().value as SubscriberEntry | undefined
      if (!oldest) break
      this.removeEntry(oldest)
      oldest.close()
    }

    set.add(entry)
    this.allEntries.add(entry)
    if (entry.ping) this.ensureHeartbeat()

    let disposed = false
    return () => {
      if (disposed) return
      disposed = true
      this.removeEntry(entry)
    }
  }

  subscribeListener(
    conversationId: string,
    listener: (event: AtelierSseEvent) => void,
  ): () => void {
    const entry: SubscriberEntry = {
      conversationId,
      send: listener,
      close: () => {},
    }
    return this.addEntry(entry)
  }

  subscribeSse(conversationId: string, res: Response): () => void {
    if (this.shuttingDown) {
      if (!res.writableEnded) {
        try {
          res.status(503).end()
        } catch {
          // ignore close errors on already-broken sockets
        }
      }
      return () => {}
    }
    let closed = false
    const close = (): void => {
      if (closed) return
      closed = true
      res.off('close', onClose)
      if (!res.writableEnded) {
        try {
          res.end()
        } catch {
          // ignore close errors on already-broken sockets
        }
      }
    }

    const entry: SubscriberEntry = {
      conversationId,
      send: event => {
        if (closed || res.writableEnded) {
          this.removeEntry(entry)
          return
        }
        res.write(`data: ${JSON.stringify(event)}\n\n`)
      },
      ping: () => {
        if (closed || res.writableEnded) {
          this.removeEntry(entry)
          return
        }
        res.write(': ping\n\n')
      },
      close,
    }

    const unsubscribe = this.addEntry(entry)
    const onClose = (): void => {
      closed = true
      unsubscribe()
    }
    res.on('close', onClose)

    return () => {
      unsubscribe()
      close()
    }
  }

  publish(conversationId: string, event: AtelierSseEvent): void {
    const set = this.byConversation.get(conversationId)
    if (!set || set.size === 0) return
    for (const entry of [...set]) {
      try {
        entry.send(event)
      } catch {
        this.removeEntry(entry)
        entry.close()
      }
    }
  }

  broadcast(event: AtelierSseEvent): void {
    if (this.allEntries.size === 0) return
    for (const entry of [...this.allEntries]) {
      try {
        entry.send(event)
      } catch {
        this.removeEntry(entry)
        entry.close()
      }
    }
  }

  subscriberCount(conversationId?: string): number {
    if (conversationId === undefined) return this.allEntries.size
    return this.byConversation.get(conversationId)?.size ?? 0
  }

  onModuleDestroy(): void {
    this.shuttingDown = true
    if (this.heartbeatTimer !== undefined) {
      clearInterval(this.heartbeatTimer)
      this.heartbeatTimer = undefined
    }
    const snapshot = [...this.allEntries]
    this.allEntries.clear()
    this.byConversation.clear()
    for (const entry of snapshot) {
      entry.close()
    }
  }
}
