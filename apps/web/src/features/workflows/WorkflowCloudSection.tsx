interface WorkflowCloudSectionProps {
  webappId: string
  workflowId: string
  disabled: boolean
  onWebappIdChange: (value: string) => void
  onWorkflowIdChange: (value: string) => void
}

export function WorkflowCloudSection({
  webappId,
  workflowId,
  disabled,
  onWebappIdChange,
  onWorkflowIdChange,
}: WorkflowCloudSectionProps) {
  return (
    <div className="space-y-1.5 rounded-lg border border-[var(--at-border)] bg-[var(--at-elevated)] p-2">
      <div className="flex items-center justify-between gap-2">
        <span className="text-[11px] font-medium text-[var(--at-ink-secondary)]">RunningHub 云端映射</span>
        <span className="text-[10px] text-[var(--at-ink-muted)]">优先级：WebApp ID &gt; Workflow ID &gt; 档案默认</span>
      </div>
      <div className="grid grid-cols-2 gap-1.5">
        <label className="block space-y-0.5">
          <span className="text-[10px] text-[var(--at-ink-muted)]">WebApp ID</span>
          <input
            type="text"
            aria-label="RunningHub WebApp ID"
            value={webappId}
            disabled={disabled}
            placeholder="留空不绑定"
            onChange={e => onWebappIdChange(e.target.value)}
            className="w-full rounded-md border border-[var(--at-border)] bg-[var(--at-canvas)] px-2 py-1 font-mono text-[11px] text-[var(--at-ink)] outline-none focus:border-[var(--at-accent)]"
          />
        </label>
        <label className="block space-y-0.5">
          <span className="text-[10px] text-[var(--at-ink-muted)]">Workflow ID</span>
          <input
            type="text"
            aria-label="RunningHub Workflow ID"
            value={workflowId}
            disabled={disabled}
            placeholder="留空不绑定"
            onChange={e => onWorkflowIdChange(e.target.value)}
            className="w-full rounded-md border border-[var(--at-border)] bg-[var(--at-canvas)] px-2 py-1 font-mono text-[11px] text-[var(--at-ink)] outline-none focus:border-[var(--at-accent)]"
          />
        </label>
      </div>
      <p className="text-[10px] text-[var(--at-ink-muted)]">两项均留空保存即可清除此工作流的 RunningHub 绑定。</p>
    </div>
  )
}
