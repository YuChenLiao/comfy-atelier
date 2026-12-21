# M4-D：运行配置面板（运行设置 + 云端算力热切换 + 顶栏快切 + RunningHub 映射）

> 状态：实施中
> 目标：在右侧工作台新增第 5 个 Tab **「运行配置」**，完整保留 DSH「运行设置」三项核心开关并整合「云端算力档案与免重启热切换」，同时支持顶栏算力胶囊 1 步快切算力与工作流 RunningHub 映射编辑。

## 一、核心架构与边界

1. **右侧工作台第 5 Tab「运行配置」**（`RightPanelTab = 'gallery' | 'materials' | 'workflows' | 'knowledge' | 'compute'`）：
   - **算力与云端配置**：本机 ComfyUI 与多云端档案（`comfy-cloud` / `runninghub` / `custom-comfy`）免重启热切换，档案增删改、复制、连通性测试、能力徽章展示；零双脑复用 `@cwb/core` 的 `cloud-profiles.json`。
   - **运行设置**：
     - 精确进度（WebSocket，`progressStream`）与出图后同步等结果（`runWait: 'async' | 'sync'`），原子读写 `path.join(pluginDir, 'settings.json')` 并热生效；
     - 后台出图完成后提醒对话（`off` / `done-only` / `all`）与出图异常自动审图微调重试（`autoCritiqueRetry`），与 `SettingsModal` 共用 `SettingsService` 并双向同步状态。
2. **顶栏算力胶囊（`ServiceStatusPopover`）快切算力**：
   - 展开气泡直接展示本机 + 已保存云端档案快捷切换列表，点击即可免重启热切换；底部提供「打开运行配置」入口直达右侧「运行配置」Tab；`DoctorModal` 的 `open-settings` 同步接入该入口。
3. **单工作流 RunningHub 映射**：
   - 仅当当前激活算力为 RunningHub（或该工作流已配置 `meta.cloud`）时，在 `WorkflowCard` 展开详情显示 `WebApp ID` / `Workflow ID` 编辑项，留空保存即清除映射；无映射时 DTO 不输出 `cloud` 字段。

## 二、后端免重启热切换与安全红线

1. **统一 `liveDriver` 代理 + `taskDrivers` 路由**（`apps/server/src/workbench/live-driver.ts`）：
   - 9 个驱动相关工具统一在 `WorkbenchService` 构造期绑定 `liveDriver`（不向 `ToolDeps` 注入静态 `client`，确保 `@cwb/core` 的 `shouldUseDriverRuns` 恒为 `true`），共享同一份 `overrides` Map。
   - `taskDrivers`（上限 200，优先淘汰非活跃记录）记录每次 `submit` / `recordSubmit` 对应的驱动实例，热切后在途任务 `poll` / `cancel` / `interrupt` 仍精准路由回原驱动。
   - `liveRuns.poll` 在调用方省略 `progressStream` 时默认注入实时 `isProgressStreamEnabled()`，补齐 `@cwb/core` 后台 watcher 漏传 `progressStream` 导致驱动模式无预览帧的问题。
   - `liveDriver.assets` 与 `liveDriver.materials` 始终代理到 `baseRuntime.driver.*`，确保个人素材库与资产委托跨切换零丢失；`RunSyncService` 订阅同一份 `baseRuntime.runs`，热切不断连。
2. **启动降级与原子落盘**：
   - 构造时读取 pre-overlay `baseSettings`；若启动时激活云端档案损坏则自动降级本机启动；若以云端启动则首次切回本机时懒创建 `ComfySupervisor` / `TerminalBuffer` / `ComfyClient` 并在销毁时回收。
   - `refreshDriver` 先构建校验新驱动成功后再落盘；删除激活云端档案时强制 `preferLocal: true` 回落本机；所有云端档案写操作串行互斥并使用随机后缀临时文件原子替换。
3. **凭据与 SSRF 安全红线**：
   - `apiKeyEnv` 仅允许匹配 `/^(?:CWB_|COMFY_|COMFYUI_|RUNNINGHUB_)[A-Z0-9_]+$/`，禁止读取无关环境变量密钥；
   - URL + Key 成对绑定：编辑或测试已有内联 Key 档案时若更改 `endpoint` 而未重填 Key，一律返回 HTTP 400；
   - `endpoint` 经 `normalizeCloudEndpoint` 校验并拒绝内嵌凭据、query、hash；校验自定义 `authHeader` / `authScheme`；RunningHub 探测 `fetch` 强制 `redirect: 'manual'`。
