import { useMemo } from 'react'
import type { ApprovalMode, ConversationDto, PromptSkillDto, WorkflowListItemDto } from '@atelier/shared'
import type { AtelierTheme, RightPanelTab } from '../layout/index.js'
import type { SettingsModalTab } from '../settings/index.js'
import type { PaletteCommand } from './command-types.js'

export interface CommandPaletteBuilderProps {
  conversations: ConversationDto[]
  activeConversationId: string | null
  modes: PromptSkillDto[]
  activeModeId: string
  modeLocked?: boolean
  workflows: WorkflowListItemDto[]
  theme: AtelierTheme
  rightPanelOpen: boolean
  approvalMode: ApprovalMode
  canCompact: boolean
  isBusy: boolean
  onCreateConversation: () => void
  onStartConversationWithMode?: (modeId: string) => void
  onSelectConversation: (id: string) => void
  onToggleTheme: () => void
  onToggleRightPanel: () => void
  onOpenRightPanelTab: (tab: RightPanelTab) => void
  onOpenSettings: (tab: SettingsModalTab) => void
  onOpenUsageDashboard?: () => void
  desktopNotifyEnabled?: boolean
  desktopNotifySupported?: boolean
  onToggleDesktopNotify?: () => void
  onCompactContext: () => void
  onChangeApprovalMode: (mode: ApprovalMode) => void
  onSelectMode: (modeId: string) => void
  onUseWorkflowInChat: (workflowId: string) => void
  onDirectRunWorkflow: (workflowId: string, title?: string) => void
}

const APPROVAL_OPTIONS: Array<{ mode: ApprovalMode; label: string; desc: string }> = [
  { mode: 'expensive_only', label: '审批模式：仅高开销需确认', desc: '本机单图直跑，批量/云端/修改类弹窗确认' },
  { mode: 'auto', label: '审批模式：全自动放行', desc: '常规工具自动放行（Deny 规则与预算护栏仍生效）' },
  { mode: 'strict', label: '审批模式：严格审批', desc: '所有生图与非只读工具均弹窗确认' },
]

export function useCommandPaletteItems(props: CommandPaletteBuilderProps): PaletteCommand[] {
  const {
    conversations,
    activeConversationId,
    modes,
    activeModeId,
    modeLocked = false,
    workflows,
    theme,
    rightPanelOpen,
    approvalMode,
    canCompact,
    isBusy,
    onCreateConversation,
    onStartConversationWithMode,
    onSelectConversation,
    onToggleTheme,
    onToggleRightPanel,
    onOpenRightPanelTab,
    onOpenSettings,
    onOpenUsageDashboard,
    desktopNotifyEnabled,
    desktopNotifySupported = true,
    onToggleDesktopNotify,
    onCompactContext,
    onChangeApprovalMode,
    onSelectMode,
    onUseWorkflowInChat,
    onDirectRunWorkflow,
  } = props

  return useMemo<PaletteCommand[]>(() => {
    const items: PaletteCommand[] = []

    // 1. Actions
    items.push(
      {
        id: 'act:new-conv',
        group: 'actions',
        label: '新建对话',
        description: '开启一个新的画室创作会话',
        keywords: ['new', 'chat', 'conversation', '新建', '会话'],
        onSelect: onCreateConversation,
      },
      {
        id: 'act:toggle-theme',
        group: 'actions',
        label: theme === 'dark' ? '切换到日间模式' : '切换到黑夜模式',
        description: '切换画室明暗主题配色',
        keywords: ['theme', 'dark', 'light', '主题', '日间', '黑夜'],
        onSelect: onToggleTheme,
      },
      {
        id: 'act:toggle-panel',
        group: 'actions',
        label: rightPanelOpen ? '收起右侧工作台' : '展开右侧工作台',
        description: '切换右侧资产/素材/工作流/知识库面板显示',
        keywords: ['panel', 'workbench', 'sidebar', '工作台'],
        onSelect: onToggleRightPanel,
      },
    )

    if (onOpenUsageDashboard) {
      items.push({
        id: 'act:usage-dashboard',
        group: 'actions',
        label: '打开用量与缓存成本仪表盘',
        description: '查看各模型 Token 消耗、Prompt Cache 命中率与估算费用',
        keywords: ['usage', 'cost', 'token', 'cache', 'analytics', '用量', '缓存', '费用', '成本'],
        onSelect: onOpenUsageDashboard,
      })
    }

    if (onToggleDesktopNotify) {
      items.push({
        id: 'act:toggle-desktop-notify',
        group: 'actions',
        label: desktopNotifyEnabled ? '关闭后台桌面通知提醒' : '开启后台桌面通知提醒',
        description: desktopNotifySupported
          ? '标签页处于后台时，生图完成、待审批或回合结束自动弹出系统通知'
          : '当前浏览器不支持 Web Notification API',
        keywords: ['notification', 'notify', 'alert', 'bell', '通知', '提醒', '桌面'],
        disabled: !desktopNotifySupported,
        ...(desktopNotifyEnabled ? { badge: '已开启' } : !desktopNotifySupported ? { badge: '不支持' } : {}),
        onSelect: onToggleDesktopNotify,
      })
    }

    if (canCompact) {
      items.push({
        id: 'act:compact',
        group: 'actions',
        label: '压缩当前会话上下文',
        description: '将较早的对话历史生成结构化摘要以释放上下文窗口',
        keywords: ['compact', 'summarize', 'context', '压缩', '摘要'],
        disabled: isBusy,
        onSelect: onCompactContext,
      })
    }

    for (const opt of APPROVAL_OPTIONS) {
      items.push({
        id: `act:approval:${opt.mode}`,
        group: 'actions',
        label: opt.label,
        description: opt.desc,
        keywords: ['approval', 'permission', 'guardrail', '审批', '权限', opt.mode],
        ...(approvalMode === opt.mode ? { badge: '当前' } : {}),
        onSelect: () => onChangeApprovalMode(opt.mode),
      })
    }

    for (const mode of modes.filter(m => !m.hidden)) {
      const isCurrent = activeModeId === mode.id
      const startNewForMode = modeLocked && !isCurrent && Boolean(onStartConversationWithMode)
      items.push({
        id: `act:mode:${mode.id}`,
        group: 'actions',
        label: startNewForMode ? `新建会话并使用模式：${mode.name}` : `切换创作模式：${mode.name}`,
        description: mode.description || mode.id,
        keywords: ['mode', 'creative', '模式', mode.id, mode.name],
        ...(isCurrent ? { badge: '当前' } : startNewForMode ? { badge: '新会话' } : {}),
        disabled: isBusy || (modeLocked && !isCurrent && !onStartConversationWithMode),
        onSelect: () => {
          if (startNewForMode && onStartConversationWithMode) onStartConversationWithMode(mode.id)
          else if (!isCurrent) onSelectMode(mode.id)
        },
      })
    }

    // 2. Panels
    const panelSpecs: Array<{ tab: RightPanelTab; label: string; desc: string; kw: string[] }> = [
      { tab: 'gallery', label: '打开资产库', desc: '浏览历史出图、收藏与批量导出', kw: ['assets', 'gallery', '资产'] },
      { tab: 'materials', label: '打开素材库', desc: '检索角色、服装、画风素材与合集', kw: ['materials', '素材'] },
      { tab: 'workflows', label: '打开工作流面板', desc: '查看、导入、体检或直接运行 ComfyUI 工作流', kw: ['workflows', '工作流'] },
      { tab: 'knowledge', label: '打开知识库', desc: '混合检索历史配方、素材与工作流文档', kw: ['knowledge', 'rag', '知识库'] },
      { tab: 'compute', label: '打开运行配置与算力', desc: '切换本机直连、RunningHub 与云端算力配置', kw: ['compute', 'cloud', 'gpu', '算力', '运行配置'] },
    ]
    for (const p of panelSpecs) {
      items.push({
        id: `panel:${p.tab}`,
        group: 'panels',
        label: p.label,
        description: p.desc,
        keywords: p.kw,
        onSelect: () => onOpenRightPanelTab(p.tab),
      })
    }

    // 3. Settings
    const settingsSpecs: Array<{ tab: SettingsModalTab; label: string; desc: string; kw: string[] }> = [
      { tab: 'llm', label: '设置：模型与对话', desc: '配置 DeepSeek / Gemini 接口、默认模型与思考等级', kw: ['settings', 'llm', 'model', '模型'] },
      { tab: 'prompts', label: '设置：提示词与技能', desc: '管理系统提示词槽位与通用技能（/skill）', kw: ['settings', 'prompts', 'skills', '提示词', '技能'] },
      { tab: 'modes', label: '设置：创作模式管理', desc: '编辑、导入导出创作模式及参考文档', kw: ['settings', 'modes', '创作模式'] },
      { tab: 'embedding', label: '设置：Embedding 引擎', desc: '配置知识库向量检索模型与索引参数', kw: ['settings', 'embedding', 'rag', '向量'] },
      { tab: 'permissions', label: '设置：权限与护栏', desc: '管理 Allow/Ask/Deny 规则、预算护栏与临时授权', kw: ['settings', 'permissions', 'guardrails', '权限', '护栏'] },
    ]
    for (const s of settingsSpecs) {
      items.push({
        id: `settings:${s.tab}`,
        group: 'settings',
        label: s.label,
        description: s.desc,
        keywords: s.kw,
        onSelect: () => onOpenSettings(s.tab),
      })
    }

    // 4. Conversations (pinned first; full list kept for search)
    const sortedConvs = [...conversations].sort((a, b) => {
      const pinDiff = (b.pinned ? 1 : 0) - (a.pinned ? 1 : 0)
      if (pinDiff !== 0) return pinDiff
      return b.updatedAt.localeCompare(a.updatedAt)
    })
    for (const conv of sortedConvs) {
      items.push({
        id: `conv:${conv.id}`,
        group: 'conversations',
        label: conv.title || '新画室对话',
        description: conv.model || conv.provider || '',
        keywords: ['conversation', 'chat', '会话', conv.title ?? ''],
        ...(conv.id === activeConversationId ? { badge: '当前' } : conv.pinned ? { badge: '置顶' } : {}),
        onSelect: () => onSelectConversation(conv.id),
      })
    }

    // 5. Workflows (only enabled workflows; full list kept for search)
    for (const wf of workflows.filter(w => w.enabled !== false)) {
      items.push({
        id: `wf:${wf.workflowId}`,
        group: 'workflows',
        label: wf.title || wf.workflowId,
        description: [wf.workflowId, wf.description].filter(Boolean).join(' · '),
        keywords: ['workflow', '工作流', wf.workflowId, wf.modelKind ?? '', wf.model ?? '', ...(wf.presets ?? [])],
        ...(wf.modelKind ? { badge: wf.modelKind } : {}),
        secondaryAction: {
          label: '直接生图',
          onSelect: () => onDirectRunWorkflow(wf.workflowId, wf.title),
        },
        onSelect: () => onUseWorkflowInChat(wf.workflowId),
      })
    }

    return items
  }, [
    conversations,
    activeConversationId,
    modes,
    activeModeId,
    modeLocked,
    workflows,
    theme,
    rightPanelOpen,
    approvalMode,
    canCompact,
    isBusy,
    onCreateConversation,
    onStartConversationWithMode,
    onSelectConversation,
    onToggleTheme,
    onToggleRightPanel,
    onOpenRightPanelTab,
    onOpenSettings,
    onOpenUsageDashboard,
    desktopNotifyEnabled,
    desktopNotifySupported,
    onToggleDesktopNotify,
    onCompactContext,
    onChangeApprovalMode,
    onSelectMode,
    onUseWorkflowInChat,
    onDirectRunWorkflow,
  ])
}
