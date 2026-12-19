import { Injectable } from '@nestjs/common'

@Injectable()
export class ConversationTurnLock {
  private readonly active = new Set<string>()

  isLocked(conversationId: string): boolean {
    return this.active.has(conversationId)
  }

  tryAcquire(conversationId: string): (() => void) | null {
    if (this.active.has(conversationId)) return null
    this.active.add(conversationId)
    let released = false
    return () => {
      if (released) return
      released = true
      this.active.delete(conversationId)
    }
  }
}
