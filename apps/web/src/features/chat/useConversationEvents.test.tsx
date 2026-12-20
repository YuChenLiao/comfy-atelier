import '@testing-library/jest-dom/vitest'
import { act, cleanup, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { useRef } from 'react'
import type { AtelierSseEvent, GenerationRunDto, RunStatusDto } from '@atelier/shared'
import { api } from '../../api/client.js'
import { GenerationRunCard } from '../runs/index.js'
import { useConversationEvents } from './useConversationEvents.js'

class FakeEventSource {
  static instances: FakeEventSource[] = []
  readonly url: string
  onmessage: ((ev: MessageEvent) => void) | null = null
  onerror: ((ev: Event) => void) | null = null
  closed = false

  constructor(url: string) {
    this.url = url
    FakeEventSource.instances.push(this)
  }

  emit(payload: AtelierSseEvent): void {
    this.onmessage?.({ data: JSON.stringify(payload) } as MessageEvent)
  }

  triggerError(): void {
    this.onerror?.(new Event('error'))
  }

  close(): void {
    this.closed = true
  }
}

beforeEach(() => {
  FakeEventSource.instances = []
  vi.stubGlobal('EventSource', FakeEventSource)
})

afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

describe('useConversationEvents & zero-poll GenerationRunCard', () => {
  it('deduplicates own turnId, forwards reactive turn events, and drives GenerationRunCard without polling', () => {
    const getRunStatusSpy = vi.spyOn(api, 'getRunStatus').mockResolvedValue({
      promptId: 'p-sse',
      state: 'running',
    })
    const remoteEvents: AtelierSseEvent[] = []
    const runRegistered: GenerationRunDto[] = []
    const reconnects: string[] = []

    const initialRun: GenerationRunDto = {
      promptId: 'p-sse',
      conversationId: 'conv-1',
      messageId: 'm-1',
      toolCallId: 'tc-1',
      workflowId: 'flux-fast',
      workflowHash: null,
      state: 'queued',
      vars: { seed: 42 },
      artifacts: [],
      starred: true,
      error: null,
      submittedAt: '2026-01-01T00:00:00.000Z',
      finishedAt: null,
    }

    function Harness() {
      const ownTurnIdsRef = useRef<Set<string>>(new Set(['own-turn-1']))
      const { sseConnected, liveStatusByPromptId } = useConversationEvents({
        activeId: 'conv-1',
        ownTurnIdsRef,
        onRemoteTurnActive: () => {},
        onRemoteTurnEvent: (_cid, ev) => remoteEvents.push(ev),
        onRunRegistered: run => runRegistered.push(run),
        onRunUpdated: () => {},
        onConversationUpdated: () => {},
        onReconnectSync: cid => reconnects.push(cid),
      })
      return (
        <div>
          <span data-testid="sse">{sseConnected ? 'connected' : 'offline'}</span>
          <GenerationRunCard
            promptId="p-sse"
            initialRun={initialRun}
            liveStatus={liveStatusByPromptId.get('p-sse')}
            sseConnected={sseConnected}
            onOpenLightbox={() => {}}
            onRerun={() => {}}
            onStarToggle={() => {}}
          />
        </div>
      )
    }

    render(<Harness />)
    expect(FakeEventSource.instances.length).toBe(1)
    const es = FakeEventSource.instances[0]!
    expect(es.url).toBe('/api/conversations/conv-1/events')

    act(() => {
      es.emit({ type: 'connected', conversationId: 'conv-1', activeTurn: null })
    })
    expect(screen.getByTestId('sse')).toHaveTextContent('connected')

    // Own turnId must be deduplicated
    act(() => {
      es.emit({ type: 'text_delta', turnId: 'own-turn-1', messageId: 'a1', delta: 'ignored' })
      es.emit({ type: 'text_delta', turnId: 'reactive-turn-2', messageId: 'a2', delta: '后台出图已完成' })
    })
    expect(remoteEvents.length).toBe(1)
    expect(remoteEvents[0]?.type === 'text_delta' && remoteEvents[0].delta).toBe('后台出图已完成')

    // Live progress + previewSeq pushed over SSE without any additional poll
    const callsAfterConnect = getRunStatusSpy.mock.calls.length
    act(() => {
      es.emit({
        type: 'run_updated',
        conversationId: 'conv-1',
        run: {
          promptId: 'p-sse',
          state: 'running',
          progress: { value: 5, max: 10 },
          previewSeq: 2,
        } satisfies RunStatusDto,
      })
    })
    expect(screen.getByText(/采样 50%/)).toBeInTheDocument()
    expect(screen.getByAltText('实时潜空间预览')).toBeInTheDocument()
    expect(getRunStatusSpy.mock.calls.length).toBe(callsAfterConnect)

    // previewDropped must remove preview img cleanly
    act(() => {
      es.emit({
        type: 'run_updated',
        conversationId: 'conv-1',
        run: { promptId: 'p-sse', state: 'running', progress: { value: 10, max: 10 } },
        previewDropped: true,
      })
    })
    expect(screen.queryByAltText('实时潜空间预览')).not.toBeInTheDocument()

    // run_registered from another tab's rerun is forwarded
    act(() => {
      es.emit({
        type: 'run_registered',
        run: { ...initialRun, promptId: 'p-rerun-2', toolCallId: 'rerun:p-sse' },
      })
    })
    expect(runRegistered.map(r => r.promptId)).toEqual(['p-rerun-2'])
  })
})
