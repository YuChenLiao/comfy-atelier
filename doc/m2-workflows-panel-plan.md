# M2 工作流管理面板移植 & 顶栏算力状态气泡细化

> 状态：已落地并过门禁（`pnpm check`）

## 范围与明确排除项

- **已移植**：工作流列表/底模分组折叠/筛选、启停开关、标题与用途备注编辑、`<id>.skill.md` 乐观锁编辑（含骨架插入与 `Ctrl/Cmd+S`）、IO 槽位预览（`basic`/`advanced`）、缺失模型替身提示、已有预设删除、`.json` / ComfyUI `.png` / `.cwb.zip` 整包导入导出（含缺失节点复制与模型替身映射）、模板体检、一键生成基础模板、以及选项 A 的「加入对话」（插入 `请使用工作流 <id>：` 并聚焦输入框）。
- **已细化**：复用现有 `TopStatusBar` 左侧算力胶囊，点击展开 `ServiceStatusPopover`（仅展开时 5s 轮询，切后台暂停），展示在线状态、GPU 显存条、活跃任务与快捷操作（启动/停止/中断/释放显存/环境自检 DoctorModal）。
- **明确排除**（预留后续独立「运行与云端配置页」）：不包含运行设置抽屉（`progressStream` / `runWait` / `notifyMode`），不包含单工作流 RunningHub 云端映射与云端管理入口。

## 关键设计与安全边界

1. **零双脑**：继续直接读写 `@cwb/core` 托管的 `runtime.workflowsDir`。
2. **非阻塞详情**：不直接调用 `driver.workflows.inspect(id)`（缺 `skipEnsure` 会触发冷启动等待），改为 `readEntry` + 2s `skipEnsure: true` 的 `objectInfo` 增强。
3. **安全守卫**：全部 `:id` 接口入口强制校验 `isSafeWorkflowId(id)`；`.cwb.zip` 导出使用 RFC 5987 `filename*=UTF-8''...` 兼容中文 ID；`modelMap` 剥离 `__proto__` / `constructor` / `prototype`；PNG 导入校验魔数；`/import-bundle` 对齐 `WORKFLOW_BUNDLE_MAX_BYTES`（16 MB）。
4. **中断同步**：`POST /api/workbench/service/interrupt` 经 `RunSyncService.interruptRunningRuns()` 同步标记中断、停 watcher、更新 PG `generation_runs` 并向 `ConversationEventBus` 广播 `run_updated`（`previewDropped: true`）。
5. **探测节流**：`GET /api/workbench/service-stats` 仅在本机外部实例且主 `systemStats` 失败时才调 `recheckExternal()`。
