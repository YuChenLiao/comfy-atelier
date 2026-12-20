import { useCallback, useEffect, useRef, useState } from 'react'
import { Upload } from 'lucide-react'
import type {
  ConversationDto,
  GenerationRunDto,
  LlmProviderId,
  MessageDto,
  ModelInfo,
  PublicSettings,
  RunArtifact,
  RunStatusDto,
  ToolsetMode,
  WorkbenchStatusDto,
} from '@atelier/shared'
import { api } from './api/client.js'
import { streamChatTurn } from './api/sse.js'
import { ChatTimeline, Composer, useConversationStreams } from './features/chat/index.js'
import type { AttachedMedia, ComposerHandle } from './features/chat/index.js'
import { RightPanelSlot, Sidebar, TopStatusBar } from './features/layout/index.js'
import type { AtelierTheme } from './features/layout/index.js'
import { ArtifactLightbox } from './features/runs/index.js'
import { SettingsModal } from './features/settings/index.js'

function readInitialTheme(): AtelierTheme {
  try {
    return localStorage.getItem('atelier-theme') === 'dark' ? 'dark' : 'light'
  } catch {
    return 'light'
  }
}

function readInitialRightPanel(): boolean {
  try {
    return localStorage.getItem('atelier-right-panel') !== 'closed'
  } catch {
    return true
  }
}

export function App() {
  const [settings, setSettings] = useState<PublicSettings | null>(null)
  const [workbench, setWorkbench] = useState<WorkbenchStatusDto | null>(null)
  const [models, setModels] = useState<ModelInfo[]>([])
  const [conversations, setConversations] = useState<ConversationDto[]>([])
  const [activeId, setActiveId] = useState<string | null>(null)
  const [messages, setMessages] = useState<MessageDto[]>([])
  const [runsByPromptId, setRunsByPromptId] = useState<Map<string, GenerationRunDto>>(new Map())

  const [provider, setProvider] = useState<LlmProviderId>('deepseek')
  const [model, setModel] = useState('deepseek-chat')
  const [toolset, setToolset] = useState<ToolsetMode>('lite')

  const [isLoadingConversation, setIsLoadingConversation] = useState(false)
  const [errorBanner, setErrorBanner] = useState('')
  const [settingsOpen, setSettingsOpen] = useState(false)
  const [lightbox, setLightbox] = useState<{ artifact: RunArtifact; run: RunStatusDto } | null>(null)
  const [theme, setTheme] = useState<AtelierTheme>(readInitialTheme)
  const [rightPanelOpen, setRightPanelOpen] = useState<boolean>(readInitialRightPanel)
  const [isDraggingFiles, setIsDraggingFiles] = useState(false)

  const composerRef = useRef<ComposerHandle | null>(null)
  const dragDepthRef = useRef(0)
  const activeIdRef = useRef<string | null>(null)
  const loadSeqRef = useRef(0)
  const skipNextLoadIdRef = useRef<string | null>(null)
  const isLoadingRef = useRef(false)

  const streams = useConversationStreams(activeId)
  const isBusy = streams.isStreaming || isLoadingConversation

  activeIdRef.current = activeId
  isLoadingRef.current = isLoadingConversation

  useEffect(() => {
    document.documentElement.classList.toggle('dark', theme === 'dark')
    try {
      localStorage.setItem('atelier-theme', theme)
    } catch {
      // ignore storage errors
    }
  }, [theme])

  useEffect(() => {
    try {
      localStorage.setItem('atelier-right-panel', rightPanelOpen ? 'open' : 'closed')
    } catch {
      // ignore storage errors
    }
  }, [rightPanelOpen])

  const refreshModels = useCallback(async () => {
    const res = await api.listModels().catch(() => ({ models: [] }))
    setModels(res.models)
  }, [])

  useEffect(() => {
    void (async () => {
      try {
        const [cfg, convList, wb] = await Promise.all([
          api.getSettings(),
          api.listConversations(),
          api.getWorkbenchStatus().catch(() => null),
        ])
        setSettings(cfg)
        setProvider(cfg.defaultProvider)
        setModel(cfg.defaultModel)
        setToolset(cfg.defaultToolset)
        setConversations(convList.conversations)
        setWorkbench(wb)
        if (convList.conversations.length > 0) {
          setActiveId(convList.conversations[0]!.id)
        }
        await refreshModels()
      } catch (err) {
        setErrorBanner(`连接后端服务失败：${err instanceof Error ? err.message : String(err)}`)
      }
    })()
  }, [refreshModels])

  useEffect(() => {
    if (!activeId) {
      loadSeqRef.current += 1
      setIsLoadingConversation(false)
      setMessages([])
      setRunsByPromptId(new Map())
      return
    }
    if (skipNextLoadIdRef.current === activeId) {
      skipNextLoadIdRef.current = null
      setIsLoadingConversation(false)
      return
    }

    const seq = ++loadSeqRef.current
    const ac = new AbortController()
    setIsLoadingConversation(true)

    void (async () => {
      try {
        const detail = await api.getConversation(activeId, ac.signal)
        if (ac.signal.aborted || seq !== loadSeqRef.current || activeIdRef.current !== activeId) return
        setMessages(detail.messages)
        setProvider(detail.conversation.provider)
        setModel(detail.conversation.model)
        setToolset(detail.conversation.toolset)
        setRunsByPromptId(new Map(detail.runs.map(r => [r.promptId, r])))
      } catch (err) {
        if (ac.signal.aborted || seq !== loadSeqRef.current) return
        setErrorBanner(`加载会话失败：${err instanceof Error ? err.message : String(err)}`)
      } finally {
        if (seq === loadSeqRef.current) {
          setIsLoadingConversation(false)
        }
      }
    })()

    return () => {
      ac.abort()
    }
  }, [activeId])

  const createConversation = async (skipInitialLoad = false): Promise<ConversationDto | null> => {
    const conv = await api.createConversation({ provider, model, toolset })
    if (skipInitialLoad) {
      skipNextLoadIdRef.current = conv.id
    }
    setConversations(prev => [conv, ...prev])
    setActiveId(conv.id)
    setMessages([])
    setRunsByPromptId(new Map())
    return conv
  }

  const handleSelectConversation = (id: string): void => {
    if (id === activeIdRef.current) return
    const prevId = activeIdRef.current
    if (prevId && !streams.isConversationStreaming(prevId)) {
      streams.clearStream(prevId)
    }
    setActiveId(id)
  }

  const deleteConversation = async (id: string): Promise<void> => {
    if (streams.isConversationStreaming(id)) return
    try {
      await api.deleteConversation(id)
      streams.clearStream(id)
      setConversations(prev => {
        const next = prev.filter(c => c.id !== id)
        if (activeIdRef.current === id) setActiveId(next[0]?.id ?? null)
        return next
      })
    } catch (err) {
      setErrorBanner(`删除会话失败：${err instanceof Error ? err.message : String(err)}`)
    }
  }

  const sendMessage = async (text: string, images: AttachedMedia[]): Promise<boolean> => {
    if (isLoadingRef.current) return false
    const currentActiveId = activeIdRef.current
    if (streams.isConversationStreaming(currentActiveId)) return false

    setErrorBanner('')
    let targetId = currentActiveId
    try {
      if (!targetId) {
        const created = await createConversation(true)
        if (!created) return false
        targetId = created.id
      }
    } catch (err) {
      setErrorBanner(err instanceof Error ? err.message : String(err))
      return false
    }

    const ac = new AbortController()
    streams.beginStream(targetId, ac)

    let accepted = false
    let keepPartialOutput = false

    try {
      await streamChatTurn(
        targetId,
        {
          text,
          images: images.map(image => ({ uploadId: image.uploadId })),
          provider,
          model,
          toolset,
        },
        ev => {
          const isVisible = activeIdRef.current === targetId
          streams.applyStreamEvent(targetId, ev)
          switch (ev.type) {
            case 'turn_start':
              accepted = true
              if (isVisible) setMessages(prev => [...prev, ev.userMessage])
              break
            case 'run_registered':
              if (isVisible) {
                setRunsByPromptId(prev => {
                  const next = new Map(prev)
                  next.set(ev.run.promptId, ev.run)
                  return next
                })
              }
              break
            case 'message_committed':
              if (isVisible) setMessages(prev => [...prev, ev.message])
              break
            case 'conversation_updated':
              if (ev.title) {
                setConversations(prev =>
                  prev.map(c => (c.id === ev.conversationId ? { ...c, title: ev.title! } : c)),
                )
              }
              break
            case 'turn_error':
              if (isVisible) setErrorBanner(ev.message)
              break
            default:
              break
          }
        },
        ac.signal,
      )
      return true
    } catch (err) {
      if (!ac.signal.aborted) {
        keepPartialOutput = true
        if (activeIdRef.current === targetId) {
          setErrorBanner(err instanceof Error ? err.message : String(err))
        }
      }
      return accepted
    } finally {
      streams.finishStream(targetId, keepPartialOutput)
      void api.getWorkbenchStatus().then(setWorkbench).catch(() => {})
    }
  }

  const handleStarToggle = async (promptId: string, starred: boolean): Promise<void> => {
    const updated = await api.toggleStar(promptId, starred)
    setRunsByPromptId(prev => {
      const next = new Map(prev)
      next.set(promptId, updated)
      return next
    })
    setLightbox(prev => (prev && prev.run.promptId === promptId ? { ...prev, run: { ...prev.run, starred } } : prev))
  }

  const handleRerun = (artifact: RunArtifact, promptId: string): void => {
    void (async () => {
      try {
        setErrorBanner('')
        const nextRun = await api.rerunRun(promptId, artifact.path)
        setRunsByPromptId(prev => {
          const next = new Map(prev)
          next.set(nextRun.promptId, nextRun)
          return next
        })
        void api.getWorkbenchStatus().then(setWorkbench).catch(() => {})
      } catch (err) {
        setErrorBanner(`重跑失败：${err instanceof Error ? err.message : String(err)}`)
      }
    })()
  }

  return (
    <div className="flex h-screen w-screen overflow-hidden bg-[var(--at-canvas)] text-[var(--at-ink)]">
      <Sidebar
        conversations={conversations}
        activeId={activeId}
        streamingIds={streams.streamingIds}
        onSelect={handleSelectConversation}
        onCreate={() => void createConversation(false)}
        onDelete={id => void deleteConversation(id)}
        onOpenSettings={() => setSettingsOpen(true)}
      />

      <main
        className="relative flex min-w-0 flex-1 flex-col bg-[var(--at-canvas)]"
        onDragEnter={e => {
          if (!e.dataTransfer.types.includes('Files')) return
          e.preventDefault()
          dragDepthRef.current += 1
          setIsDraggingFiles(true)
        }}
        onDragOver={e => {
          if (!e.dataTransfer.types.includes('Files')) return
          e.preventDefault()
        }}
        onDragLeave={e => {
          if (!e.dataTransfer.types.includes('Files')) return
          dragDepthRef.current = Math.max(0, dragDepthRef.current - 1)
          if (dragDepthRef.current === 0) setIsDraggingFiles(false)
        }}
        onDrop={e => {
          dragDepthRef.current = 0
          setIsDraggingFiles(false)
          if (e.dataTransfer.files.length > 0) {
            e.preventDefault()
            void composerRef.current?.addFiles(e.dataTransfer.files)
          }
        }}
      >
        {isDraggingFiles && (
          <div className="pointer-events-none absolute inset-3 z-30 flex items-center justify-center rounded-2xl border-2 border-dashed border-[var(--at-accent)] bg-[var(--at-canvas)]/85 backdrop-blur-[2px]">
            <div className="flex flex-col items-center gap-2 rounded-2xl border border-[var(--at-accent-border)] bg-[var(--at-accent-soft)] px-6 py-4 text-center">
              <Upload className="h-6 w-6 text-[var(--at-accent)]" />
              <div className="text-sm font-semibold text-[var(--at-accent)]">松开鼠标即可添加附件</div>
              <div className="text-xs text-[var(--at-ink-secondary)]">支持直接拖入图片、视频或音频文件</div>
            </div>
          </div>
        )}

        <TopStatusBar
          workbench={workbench}
          theme={theme}
          rightPanelOpen={rightPanelOpen}
          onToggleTheme={() => setTheme(prev => (prev === 'dark' ? 'light' : 'dark'))}
          onToggleRightPanel={() => setRightPanelOpen(prev => !prev)}
        />

        {errorBanner && (
          <div className="border-b border-rose-500/25 bg-rose-500/10 px-4 py-2 text-xs text-rose-700 dark:text-rose-200">
            {errorBanner}
          </div>
        )}

        <ChatTimeline
          messages={messages}
          runsByPromptId={runsByPromptId}
          streamingText={streams.streamingText}
          streamingReasoning={streams.streamingReasoning}
          activeToolCalls={streams.activeToolCalls}
          isStreaming={streams.isStreaming}
          disabled={isBusy}
          onOpenLightbox={(artifact, run) => setLightbox({ artifact, run })}
          onRerun={handleRerun}
          onStarToggle={(pid, s) => void handleStarToggle(pid, s)}
          onSuggestionClick={text => {
            if (isBusy) return
            void sendMessage(text, [])
          }}
        />

        <Composer
          ref={composerRef}
          disabled={isBusy}
          isStreaming={streams.isStreaming}
          model={model}
          models={models}
          onModelSelect={(nextModel, nextProvider) => {
            if (isBusy) return
            setModel(nextModel)
            if (nextProvider) setProvider(nextProvider)
          }}
          onSend={(text, attachments) => sendMessage(text, attachments)}
          onStop={() => streams.abortStream(activeId)}
        />
      </main>

      {rightPanelOpen && (
        <RightPanelSlot
          workbench={workbench}
          runsCount={runsByPromptId.size}
          onClose={() => setRightPanelOpen(false)}
        />
      )}

      {settingsOpen && settings && (
        <SettingsModal
          settings={settings}
          onClose={() => setSettingsOpen(false)}
          onSaved={next => {
            setSettings(next)
            setProvider(next.defaultProvider)
            setModel(next.defaultModel)
            setToolset(next.defaultToolset)
            void refreshModels()
          }}
        />
      )}

      {lightbox && (
        <ArtifactLightbox
          artifact={lightbox.artifact}
          run={lightbox.run}
          disabled={isBusy}
          onClose={() => setLightbox(null)}
          onStarToggle={(pid, s) => void handleStarToggle(pid, s)}
          onRerun={handleRerun}
        />
      )}
    </div>
  )
}
