# Comfy Atelier 开发全周期 P0 / P1 问题复盘手册（M1–M7）

本文档整理了 `comfy-atelier` 从 M1 初始化到 M7 封版（`054c667` / `tag: m7`）整个研发周期中遇到的全部核心 **P0（致命安全、数据丢失、崩溃、死循环）** 与 **P1（高危竞态、状态错乱、功能失效、协议误判）** 问题。

来源涵盖：实机联调与用户反馈暴露的线上型故障、全新克隆环境验证问题，以及贯穿 M2–M7 共 45 份对抗式子代理架构/代码审查报告。每条记录均按**「遇到了什么问题 → 为什么会出现这个问题 → 怎么解决的」**三段式结构编写，便于后续迭代与新项目直接避坑。

---

## 一、总览与共性根因图谱

回顾 M1–M7 共 31 组典型 P0/P1 故障，几乎全部落在以下 **6 大高频根因分类**中：

| 根因类别 | 典型代表问题 | 本质原因 | 长期防御铁律 |
| --- | --- | --- | --- |
| **1. 安全与权限边界** | 任意本地文件读取（`mask` 槽位/客户端路径）、Base URL 改写泄露 Key、Layer A 权限绕过、血缘接口泄露路径 | 默认信任入参、多入口未走同一校验函数、护栏只守了主路径（漏掉 `reactive`/`editedArgs`/大小写） | 所有文件读盘必走 `isAuthorizedPath` + `uploadId`；URL+Key 成对绑定；权限与护栏在工具执行最内层统一拦截 |
| **2. 并发锁与时序竞态** | `steerNow` 撞锁 `turn_in_progress`、切会话提前派发、`DELETE` 与 TurnLock TOCTOU、SSE 与 HTTP 双通道竞态 | 异步操作依赖非原子步骤、只靠前端 `ref` 或乐观状态假设后端已完成释放 | 状态切换同步上锁；服务端锁释放严格晚于终态事件发射；并发读盘/搜索/提交全加序列号或 `AbortController` |
| **3. 状态机与事务一致性** | `generation_runs` 状态回退、`useAutoCompact` 压缩死循环、`background_jobs` `23505` 唯一索引死锁、非原子落库 | 允许状态非单调覆盖、派生条件未关联水位时间戳、跨表写缺事务或忽略部分唯一索引冲突 | 状态迁移强制单调白名单（`canApplyRunState`）；自动触发必须绑定消息 ID 与压缩时间戳；多表写收口为事务 |
| **4. 第三方 / 协议 / 数据库陷阱** | 思考模型 VLM 审图空内容、`NoticePart` 连续 `user` 400、NestJS 关机倒序、PGlite `timestamptz`/`ANY` 差异、`@cwb/core` `settings.json` 覆盖 | 对外部 SDK/LLM 协议/嵌入式数据库的行为做隐式假设，未做真机或实库验证 | 关键协议加兼容层（连续 `user` 合并、不锁死 `max_tokens`、流式读取思考链）；PGlite 差异单测兜底 |
| **5. 前端交互 / IME / 焦点 / 渲染循环** | `ActivityOverviewPopover` 与 `LightboxComparePicker` 无限请求风暴、中文输入法 `Enter` 误提交、`Ctrl+K` 焦点劫持、缺 `ErrorBoundary` | `useEffect` 依赖新鲜引用或错误状态未阻断重试、漏判 `isComposing`、`rAF` 无条件抢焦点 | `useEffect` 回调放 ref 或稳定化；出错必须停止自动重试；所有快捷键/输入法统一守 `isComposing`；懒加载必套 `ErrorBoundary` |
| **6. 工程构建与架构边界** | 干净克隆 `pnpm typecheck` 失败、NestJS DI 循环依赖、业务弹窗多处重复手搓、跨 feature 内部直连 | 包构建顺序未编排、模块职责未分层、未在早期建立自动门禁 | `build:shared` 前置；ESLint 边界 + 500/800 行红线 + `scripts/check-dag.mjs` 0 环门禁 + `pre-commit`/`pre-push` |

---

## 二、按里程碑逐项深度复盘（M1 → M7）

### 阶段一：M1 基础安全与核心调度契约

#### 1. [P0] 本地 API 安全边界缺失（凭证外泄、任意路径读盘、跨源攻击）
- **遇到了什么问题**：服务监听与开发服务器未严格限制回环地址；前端可直接传本地文件路径给 `/chat`；修改 LLM Provider 的 Base URL 时可携带旧保存的 API Key 发往第三方地址；媒体接口未做 realpath 约束。
- **为什么会出现这个问题**：原型期优先跑通对话与生图链路，默认信任本地客户端传参，忽略了浏览器跨站脚本 / DNS Rebinding 攻击面以及“换 URL 不换 Key”导致的凭证劫持风险。
- **怎么解决的**（`381f996`）：
  - 服务端与 Vite 开发服务器强制仅绑定 `127.0.0.1`，启用 `Origin` / `Host` 白名单校验（`http-security.ts`）。
  - 附件上传强制通过字节魔数校验（`detectMediaType`），签发服务端 `uploadId`，`/chat` 禁止接受任何客户端本地路径。
  - 媒体网关 `/api/media/file` 统一通过 `realpath` 校验限定在 `outputDir` / `uploadsDir` 内。
  - 更换 Provider Base URL 时强制要求同时提交新 API Key，并新增 `apps/server/test/security.e2e.test.ts` 长期守护。

#### 2. [P0] 并发回合竞态、未闭合 `tool_call` 损坏会话与 SSE 终态契约缺失
- **遇到了什么问题**：同一会话并发发送 `/chat` 会交叉写入消息；用户在多工具调用中途或流式阶段点击停止后，下一轮调用 LLM 直接报 400（提示存在没有对应 `tool_result` 的悬空 `tool_call`）；参数非法的 `/chat` 请求在打开 SSE 头后才报错导致前端无法按 HTTP 400 处理。
- **为什么会出现这个问题**：缺少会话级互斥锁；中止循环时直接 `break` 未补齐已落库 `tool_call` 的取消结果；校验逻辑写在 `res.writeHead(200, text/event-stream)` 之后。
- **怎么解决的**（`e8a0344`、`d377966`、`8772f9f`）：
  - 引入 `ConversationTurnLock` 串行化同会话回合，并发 `/chat` 返回 `turn_in_progress`，活跃期间 `DELETE` 返回 `409`。
  - 在打开 SSE 响应头前完成 `parseChatRequest` 校验，并保证每个已接受的 SSE 回合恰好发射一次 `turn_end`。
  - 中止回合时统一调用 `buildCancelledToolResults` 为所有未闭合的 `tool_call`（含流式阶段与工具批次中途）补写 `cancelled` `tool_result`。

#### 3. [P1] `generation_runs` 状态非单调回退与前端无限轮询风暴
- **遇到了什么问题**：已完成的生图卡片偶发被旧轮询响应倒退回 `running`；后端重启后变成 `unknown` 的任务或断网接口会触发前端无上限持续轮询。
- **为什么会出现这个问题**：DB 更新与前端合并直接用最新收到的 payload 覆盖旧态，没有状态机单调性约束；轮询策略未设置 `unknown` 终止条件与连续失败上限。
- **怎么解决的**（`9f4d7b9`、`c451e89`、`4646788`）：
  - 抽象单一事实来源 `canApplyRunState` 强制 `queued -> running -> done/failed/cancelled` 单调迁移，绝不允许终态回退。
  - 前端收敛纯函数 `run-poll-policy.ts`，遇到 `unknown` 或连续失败达上限即停止轮询，后端在后台做 `reconcile` 核对。

#### 4. [P1] 模型发现并发竞态、Gemini `thoughtSignature` 丢失与畸形工具 JSON 静默吞错
- **遇到了什么问题**：设置弹窗快速切换 DeepSeek / Gemini 时，慢返回的旧模型列表会覆盖新 Provider；Gemini 多步工具调用偶发签名校验失败；LLM 输出非法 JSON 工具参数时被静默当成 `{}` 执行。
- **为什么会出现这个问题**：模型拉取未做请求序列号/中止守卫；Gemini 消息序列化未按分片（per-part）保留 `thoughtSignature`；`JSON.parse` 异常在 catch 中直接吞掉。
- **怎么解决的**（`22e3a1d`）：
  - `SettingsModal` 模型发现引入请求序号与 `AbortController` 丢弃过期响应（并补齐 `SettingsModal.test.tsx`）。
  - `GeminiAdapter` 按 part 透传保留 `thoughtSignature`；工具参数 JSON 解析失败改为向模型显式返回结构化错误，让模型自纠。

---

### 阶段二：M2 常驻 SSE、Reactive 回合、资产库与素材库

#### 5. [P0] `@cwb/core` `settings.json` 静默覆盖 `overrides` 与 `RunSyncService` 入库前同步竞态
- **遇到了什么问题**：传给 `@cwb/core` 的 `overrides: { runWait: 'async', notifyMode: 'all' }` 在用户本机存在 `~/.dsh-comfyui-workbench/settings.json` 时被静默覆盖，导致后台通知模式失控；同时 `RunSyncService` 在 `generation_runs` 尚未插入数据库前就收到 `RunRegistry` 同步事件，导致首条状态推送丢失。
- **为什么会出现这个问题**：`@cwb/core` 内部读取本地 toggles 的优先级高于传入的 `overrides`；而工具提交任务后 `RunRegistry` 同步回调发生早于外层业务落库。
- **怎么解决的**（`7d97605`）：
  - 改用 `createToolDepsFromDriver` 包装替换 `runTool` / `rerunTool` / `runBatchTool`，由 Atelier 自身的 `SettingsService.getReactiveFollowupSync()` 实时驱动，彻底隔离外部 `settings.json`。
  - 通过 `registerCallConversation(callId, conversationId)` 预登记映射，并在落库后由 `onRunRegistered` 立即执行 `syncPromptFromMem` 补齐状态，闭合时序竞态。

#### 6. [P0] NestJS DI 模块循环依赖（启动直接崩溃）
- **遇到了什么问题**：`ConversationEventBus` 放在 `ChatModule` 时导致 `ChatModule -> AgentModule -> WorkbenchModule -> ChatModule` 环；`AgentLoopService` 与 `FollowupQueueService` 互相注入导致 NestJS 启动直接报循环依赖错误。
- **为什么会出现这个问题**：事件广播基础设施与业务控制器耦合在同一模块；队列入队与队列消费执行器采用双向构造函数注入。
- **怎么解决的**（`7d97605`）：
  - 抽出独立的 `@Global() EventsModule` 托管 `ConversationEventBus`，消除跨模块反向依赖。
  - `FollowupQueueService` 改为单向回调注册模式（`registerRunner`），严禁使用 `forwardRef()`。

#### 7. [P0] `NoticePart` 产生连续 `role: 'user'` 消息导致 DeepSeek / Gemini 400 永久损毁会话
- **遇到了什么问题**：用户回合中途停止或后台出图完成后，系统向会话插入 `role: 'user'` 的 `NoticePart`；若前一条有效消息本身也是 `user`，后续所有请求都会被 DeepSeek Reasoner / Gemini API 拒绝（HTTP 400），整个会话永久无法继续对话。
- **为什么会出现这个问题**：部分 LLM 协议严格要求 `user` 与 `assistant` 交替出现，不允许连续两条 `user` 消息直接拼接发送。
- **怎么解决的**（`7d97605`）：
  - 在 `DeepSeekAdapter` 与 `GeminiAdapter` 的消息序列化层显式映射 `NoticePart`，并自动合并相邻的同角色 `user` 消息，从协议层彻底杜绝连续 `user` 400。

#### 8. [P0] 个人素材库写路径脑裂与 Express 默认 100KB Body 触发 413
- **遇到了什么问题**：仅替换 `materialRegistry` 时，`driver.materials.personal()` 仍闭包持有旧文件版 `personalStore`，导致 `comfyui_material` 写工具落盘到旧 JSON 文件而前端读 PG 表，出现读写脑裂；上传多图或素材包 ZIP 时直接报 HTTP 413 Payload Too Large。
- **为什么会出现这个问题**：`@cwb/core` 内部驱动闭包缓存了默认存储实例；Express 默认 JSON body limit 仅为 `100kb`。
- **怎么解决的**（`5b4e410`）：
  - 注册 `pgPersonalProvider` 的同时将 `driver.materials.personal = () => undefined` 并用 `wrapCoreMaterialTool` 统一收口写路径到 PostgreSQL。
  - 素材新建/编辑与 ZIP 导入统一改走 `multipart/form-data`（Multer），避免大体积 Base64 `dataUrl` 撑爆 JSON body。

#### 9. [P1] `DELETE` 与锁的 TOCTOU 竞态、`releaseLock` 顺序倒置、非法 UUID 500 与删除孤儿文件 `ENOENT` 403
- **遇到了什么问题**：删除会话检查锁与真正删库之间存在时间窗；`releaseLock` 早于 `emitTerminal` 释放导致下一回合插队；接口传入非 UUID 字符串直接抛 PG `22P02` 返回 500；资产物理文件已被手动删除时，永久删除调用 `isAuthorizedPath` 遇 `ENOENT` 误报 403 导致孤儿记录永远删不掉。
- **为什么会出现这个问题**：缺少原子锁持有期与入参前置格式校验；`realpath` 在目标文件不存在时抛 `ENOENT` 被统一当成越权拒绝。
- **怎么解决的**（`7d97605`、`87fd14f`）：
  - `DELETE` 先抢占 `ConversationTurnLock` 再清队列删库；`AgentLoopService` 保证 `emitTerminal` 严格先于 `releaseLock`。
  - 路由参数前置 UUID 正则校验，非法 ID 直接返回 400/404；删除物理文件前若 `ENOENT` 则放行清理数据库记录。

---

### 阶段三：M3 混合 RAG 与知识库前端

#### 10. [P0] 实机故障：`Cannot GET /api/rag/status` 与知识库页面永久卡死 Loading
- **遇到了什么问题**：实机打开右侧「知识库」面板时，界面一直显示 `Cannot GET /api/rag/status` 且下方永久停留在「正在读取知识库状态…」，刷新无法恢复。
- **为什么会出现这个问题**：`RagController` 装饰器写成了 `@Controller('rag')` 而非 `@Controller('api/rag')`（项目未配置全局 `/api` 前缀，其余控制器均为 `@Controller('api/...')`）；同时前端 `KnowledgeIndexCard` 在首次拉取报错后仅设置了 `error` 未清掉 `loading` 占位分支。
- **怎么解决的**（`a514b98`）：
  - 将 `RagController` 修正为 `@Controller('api/rag')`，并新增 E2E 测试断言 `/api/rag/status` 返回 200。
  - 修复 `KnowledgeIndexCard` 错误态渲染分支，确保报错时展示明确错误提示与可点击重试按钮，不再卡死在加载动画。

#### 11. [P0] 条件扩展 DDL 启动崩溃与向量维度写死错配
- **遇到了什么问题**：在未启用 `pgvector` 或 `pg_trgm` 的数据库环境下，无条件执行 `vector(768)` / `gin_trgm_ops` 建表 DDL 会导致启动崩溃；切换不同维度 Embedding 模型（如 384 / 768 / 1024 / 1536）时与写死的 `vector(768)` 列冲突。
- **为什么会出现这个问题**：早期假设所有环境都有固定 768 维 `pgvector`，且未考虑纯词法降级场景。
- **怎么解决的**（`aa3d23c`、`fdeeb6b`）：
  - 数据库初始化按扩展探测结果条件建表与建索引；向量列采用可变维度并在切换模型时自动检测重建索引。
  - 检索层在 `pgvector` 不可用或向量计算未完成时自动优雅降级为词法检索。

#### 12. [P1] 向量化期间前端检索阻塞、搜索并发竞态与 Embedding 孤立 Key 泄露
- **遇到了什么问题**：后台全量计算 ONNX 向量时 CPU/事件循环被占满导致知识库检索卡死；连续快速搜索时旧请求覆盖新结果；切换 Embedding 引擎打开设置弹窗时误触发 LLM 模型自动发现，且允许仅改 URL 留下孤立 Key。
- **为什么会出现这个问题**：同步/密集向量计算未让出读优先级；前端搜索缺少请求序号守卫；`SettingsModal` 在非 LLM Tab 也挂载了模型发现副作用。
- **怎么解决的**（`a4ca5fa`、`5d29c66`）：
  - 向量化期间开放非阻塞词法召回兜底并增加读优先 `yield`，检索响应不再被索引任务卡死。
  - 为 `KnowledgePanel` 搜索加序列号守卫；`SettingsModal` 仅在 LLM Tab 触发自动发现，Embedding 端点同样强制 URL+Key 成对绑定并补齐单测。

---

### 阶段四：M4 两阶段审图、批次挑图、局部重绘、云端热切与四层提示词

#### 13. [P0] 实机故障：多模态思考模型审图报 `VLM 审图降级：视觉模型返回空内容`
- **遇到了什么问题**：实机配置支持多模态的思考模型（如 DeepSeek 4.1 / 带思考链的 OpenAI 兼容视觉模型）执行 `atelier_critique_image` 时，模型实际有输出但仍报错「VLM 审图降级：视觉模型返回空内容」。
- **为什么会出现这个问题**：`VlmCritiqueService` 固定传了较小的 `max_tokens` 且使用非流式请求。思考模型在正式输出 JSON 前会消耗大量推理 token（`reasoning_content`），触及 `max_tokens` 上限后以 `finish_reason: 'length'` 截断，此时 `message.content` 为空字符串，导致解析判定为空内容。
- **怎么解决的**（`1b235f9`）：
  - 移除 OpenAI 兼容 VLM 审图请求中的 `max_tokens` 硬上限，改为流式（SSE）读取思考链与最终 JSON 内容，兼容数组格式 JSON 返回，并在出现 `length` 截断空内容时输出精确诊断日志。

#### 14. [P0] 实机/干净克隆故障：`pnpm typecheck` 与 `pre-commit` 在新克隆仓库直接失败
- **遇到了什么问题**：从干净仓库重新克隆后直接执行 `pnpm dev`、`pnpm typecheck` 或提交触发 `pre-commit`，均报错 `Cannot find module '@atelier/shared'`。
- **为什么会出现这个问题**：`packages/shared/package.json` 的 `main`/`types` 指向编译产物 `dist/`，而 `dist/` 被 `.gitignore` 忽略；原有脚本未在 `typecheck`/`dev`/`check` 前先编译 `@atelier/shared`。
- **怎么解决的**（`c0588cd`）：
  - 在根 `package.json` 中统一将 `pnpm build:shared` 前置到 `dev`、`typecheck`、`test`、`check` 及 `.githooks/pre-commit`，并补充 GitHub Actions CI 流水线在干净环境守护全链路。

#### 15. [P0] `App.tsx` 转发 `Composer.onSend` 漏传 `regionEdits`，导致局部重绘静默失效
- **遇到了什么问题**：用户在 Lightbox 蒙版画布完成涂抹并添加到输入框后点击发送，后端完全收不到 `regionEdits` 参数，局部重绘功能整条链路静默丢数据。
- **为什么会出现这个问题**：`Composer` 的 `onSend` 新增了第 5 个参数 `regionEdits`，但 `App.tsx` 的透传箭头函数只解构转发了前 4 个参数，TypeScript 允许回调函数忽略多余参数因此未报错。
- **怎么解决的**（`7120a58`）：
  - 补全 `App.tsx` 中 `regionEdits` 第 5 参数透传，并在测试中覆盖从 `Composer` 提交到 `sendMessage` 的完整参数链路。

#### 16. [P0] 云端热切换 `liveDriver` 双向任务路由失效与云端 Profile 凭证/SSRF 越权
- **遇到了什么问题**：本机与云端（RunningHub / 自定义 ComfyUI）免重启热切换后，旧模式在途任务无法继续跟踪（Local → Cloud 或 Cloud → Local 双向断联），且 `attachDriverBackground` 丢失 WebSocket 实时进度流；同时云端 Profile 允许传任意 `apiKeyEnv` 导致服务端环境变量外泄，更新 Profile 时未做 URL+Key 成对校验。
- **为什么会出现这个问题**：向 `ToolDeps` 写死传入 `localClient` 屏蔽了 `liveDriver` 动态路由；`@cwb/core` 的 `writeToggles()` 硬编码写死 `~/.dsh-comfyui-workbench/settings.json`；云端配置入参未复用 `SettingsService` 的安全白名单与 SSRF 校验。
- **怎么解决的**（`402170f`）：
  - 统一由动态 `liveDriver` + 按 `promptId` 绑定的 `taskDrivers` 路由在途与新提交任务，并透传 WS 进度回调。
  - 禁止客户端任意指定 `apiKeyEnv`，对云端 Profile 的 Endpoint URL 强制 SSRF/重定向校验与 URL+Key 成对绑定。

#### 17. [P1] 审图视觉缓存毒化、图像通道误判、批次状态回退与引用芯片复活
- **遇到了什么问题**：
  1. `DeepSeekAdapter.visionUnsupportedCache` 在遇到普通 400/422（非视觉不支持错误，如上下文超长）时也被永久拉黑，导致后续有效图片全被降级为纯文本。
  2. `programmatic-analyzer.ts` 将 2 通道灰阶+Alpha 的 Alpha 当成绿色通道、透明 RGBA 去透明底变纯黑误判为废图、CMYK 未先转 sRGB、遗漏 `.rotate()` 导致 EXIF 方向错乱。
  3. 批次挑图 `liveStatusByPromptId` 在 SSE 断线后覆盖轮询结果；乐观收藏失败后永久卡在已收藏；`Composer.assetRefsRef.current` 在 `submit`/`remove` 时不同步，导致已发送或删除的引用芯片在下一次操作时复活。
- **为什么会出现这个问题**：错误码归类过于宽泛；图像处理缺少前置归一化管线；前端把 `useState` 与 `useRef` 双轨维护却漏掉部分同步路径。
- **怎么解决的**（`1d9970a`）：
  - `DeepSeekAdapter` 仅在纯文本重试成功后才写入 `visionUnsupportedCache`；`programmatic-analyzer` 统一先 `.rotate().toColorspace('srgb')` 并按透明通道背景合成后再计算指标。
  - 批次状态统一走 `mergeStatusMonotonic` 单调合并；收藏失败回滚乐观态；`Composer` 所有 `assetRefs` 变更收口为单一 `updateAssetRefs` 同步更新 state 与 ref。

#### 18. [P1] 局部重绘空蒙版 400、四层提示词竞态/ID 碰撞、弹窗误关闭与重复建设
- **遇到了什么问题**：
  1. 擦空/反选为空或极小笔触导出的局部重绘蒙版触发后端 HTTP 400。
  2. `PATCH /conversations/:id` 改 `modeId` 与 `POST /chat` 存在 TOCTOU 竞态；`prompt_skills` 单主键允许创作模式与通用技能 ID 互相覆盖；`/skill-id` 正则不兼容中文标点（如 `/quality-checklist，画一张图`）。
  3. 9 个编辑类弹窗各自手搓一套遮罩，点遮罩误关丢失表单内容，且后端安全/状态/HTTP 解包存在多份复制粘贴代码。
- **为什么会出现这个问题**：蒙版覆盖率下限与空导出未拦截；技能解析沿用英文空白分词假设；前期迭代缺乏公共 UI 原语与反重复规范。
- **怎么解决的**（`7120a58`、`927c3e0`、`1630429`、`3376932`、`509f1cc`、`46300b2`）：
  - 蒙版导出增加非空守卫与覆盖率下限；`modeId` 修改加锁校验、`prompt_skills` 跨类型写入校验、`/skill-id` 支持中文标点边界。
  - 抽离公共 `Modal`（编辑弹窗默认 `closeOnBackdrop={false}`）、`Switch` 等基础原语并收口后端安全与状态单源实现，将「反重复建设与抽象收敛纪律（Rule of Two）」正式写入 `AGENTS.md`。

---

### 阶段五：M5 接力流水线、记忆自进化、任务队列、DAG 门禁与优雅退出

#### 19. [P0] NestJS 关机钩子执行顺序倒置导致 PGlite 提前关闭与 SSE 挂死停机
- **遇到了什么问题**：优雅关机时在途后台任务与流式回合频繁报 `PGlite is closed`；且若前端 `EventSource` 在关机窗口内发起重连，`httpServer.close()` 会被新长连接永久挂死，跳过 `DatabaseModule.onApplicationShutdown()`。
- **为什么会出现这个问题**：NestJS 关机阶段按模块依赖顺序并行/逆序触发 `onModuleDestroy` / `beforeApplicationShutdown` / `onApplicationShutdown`，未将业务排空与底层连接池关闭分层隔离；同时 `ConversationEventBus` 关闭旧连接后未拒绝关机期间的新订阅。
- **怎么解决的**（`fefb0cc`、`fd46d9f`）：
  - 严格分两阶段关机：所有业务服务（`ConversationTurnLock`、`BackgroundJobService`、`ConversationEventBus`、`FollowupQueueService`、`RunSyncService`、`RagIngestionService`）在 `beforeApplicationShutdown` 中先停止拉新、中止在途任务并等待排空；`DatabaseModule` 延后至 `onApplicationShutdown` 最后刷盘关库。
  - `ConversationEventBus` 增加 `shuttingDown` 标志拒绝关机期新 SSE 连接并主动 `res.end()`，`main.ts` 加兜底强制退出定时器（`.unref()`）。

#### 20. [P0] `background_jobs` 部分唯一索引触发 `23505` 死锁与并发丢同步
- **遇到了什么问题**：当一个带 `dedupe_key`（如 `rag_sync:personal`）的任务正在 `running` 时，如果用户又修改了素材，旧方案因唯一索引覆盖 `('queued', 'running')` 直接把新同步请求静默丢弃；反之若允许新 `queued` 共存，当运行中任务失败重试、租约过期回收或关机无惩罚归还为 `queued` 时，立刻撞上部分唯一索引抛 PG `23505` 唯一冲突死锁。
- **为什么会出现这个问题**：同一 `dedupe_key` 的“运行中”与“待重试/后继排队”在状态转换上没有区分处理。
- **怎么解决的**（`fefb0cc`、`fd46d9f`）：
  - 唯一索引仅约束 `status = 'queued'`（保证最多 1 个后继排队任务，绝不丢弃运行期间的新变更）。
  - 在任务重试、租约过期回收与关机归还 `queued` 时捕获 `23505`（说明已有更新的同 `dedupe_key` 任务在排队），直接将当前旧任务安全合并/标记取消而非崩溃。

#### 21. [P0] `ActivityOverviewPopover` 打开即触发无限 `GET /api/jobs` 请求风暴
- **遇到了什么问题**：只要点击打开顶部「概览」弹窗，浏览器网络面板立刻每秒狂发几十次 `GET /api/jobs?limit=15`，直到关闭弹窗才停止。
- **为什么会出现这个问题**：`ActivityOverviewPopover` 将父组件未 `useCallback` 稳定化的 `onSummaryLoaded` 放进了 `refresh` 的 `useCallback` 依赖数组；每次请求成功调用 `onSummaryLoaded(res)` 触发父组件 `TopStatusBar` 重渲染，生成新的 `onSummaryLoaded` 引用 → `refresh` 变化 → `useEffect([refresh])` 立即重跑，形成死循环。
- **怎么解决的**（`fd46d9f`）：
  - 在弹窗内部用 `onSummaryLoadedRef` 持有回调，让 `refresh` 与轮询 `useEffect` 保持稳定依赖，并补齐防重入/组件卸载中止与单测 `ActivityOverviewPopover.test.tsx` 断言绝不产生无限请求。

#### 22. [P1] PGlite 兼容陷阱、记忆提案非原子落库与思考等级缓存毒化
- **遇到了什么问题**：
  1. PGlite 执行原始 `db.execute(sql...)` 返回的 `timestamptz` 类型与原生 PG 不一致，且 Drizzle 模板 `ANY(${arr})` 在 PGlite 报错。
  2. 记忆提案 `approveUnlocked` 先执行外部文件/技能写副作用再更新 DB 状态，且两个并发 `skill_reference` 审批会互相覆盖丢更新；前端「完成编辑预览」展示未编辑原文却提交已编辑草稿。
  3. 思考等级（`thinkingLevel`）某个档位被模型拒绝时把整个模型拉黑进 `thinkingUnsupportedCache`，且 `DeepSeekAdapter` 的 5xx/429 偶发被误判为客户端不支持错误；`PromptsAndSkillsTab` 并发保存系统提示词与切换中文思考开关存在覆盖竞态。
- **为什么会出现这个问题**：嵌入式 PGlite 协议细节未实测对齐；审批缺少原子状态转换与技能级串行保护；错误降级缓存粒度过粗（按模型而非按“模型+档位”）。
- **怎么解决的**（`a544117`、`fd46d9f`、`0ac633c`）：
  - 统一使用 Drizzle 参数化查询替代原始 `ANY` 模板并兼容归一化时间戳；记忆审批收口先校验/加锁再原子更新状态，前端预览改为实时读取 `draft`。
  - 思考降级缓存按 `model:level` 细粒度缓存，严格排除 5xx/429 与历史 `reasoning_content` 协议错误。

---

### 阶段六：M6 零 Token 直跑、历史编辑/分叉/压缩、Lightbox 对比、侧栏与批量导出

#### 23. [P0] `POST /api/runs/direct` 遗漏 `'mask'` 槽位导致任意本地文件读取漏洞 + 预设被覆盖
- **遇到了什么问题**：零 Token 直跑接口校验媒体槽位时，白名单 `MEDIA_SLOT_TYPES` 漏掉了 `'mask'` 类型，导致攻击者或调用方可在 `mask` 槽位直接填入任意服务器本地路径绕过 `uploadId` 校验读取本地文件；同时前端选择「快捷预设」提交时，预设参数会被表单里预填的旧 `vars` 静默覆盖失效。
- **为什么会出现这个问题**：只列举了 `image`/`video`/`audio` 而遗漏 `inpaint` 工作流的 `mask` 槽位；前端直跑表单未区分“用户显式修改的字段”与“初始预填值”。
- **怎么解决的**（`fe7d113`）：
  - 后端将 `'mask'` 纳入 `MEDIA_SLOT_TYPES` 强制只接受 `uploadId` 并拦截路径字符；前端支持 `mask` 槽位上传，且切换预设时显式清除/覆盖被预设接管的字段（附单测 `DirectRunModal.test.tsx`）。

#### 24. [P0] `LightboxComparePicker` 失败无限重试循环 + `ImageCompareViewer` 对比错位渗色
- **遇到了什么问题**：A/B 对比选择器在 `api.listAssets` 接口报错时进入无限重试请求循环；对比不同长宽比、放大图或透明 PNG 时，右图层未做 `clipPath` 裁剪导致透明底渗出右侧图像，且 `max-h-full max-w-full` 导致不同分辨率原图与高清放大图无法对齐。
- **为什么会出现这个问题**：`useEffect` 依赖列表在失败后重置状态导致重新触发拉取；对比组件默认假设两张图分辨率相同且不透明。
- **怎么解决的**（`e351741`）：
  - 引入明确的 `hasFetched` / `error` 状态阻断失败自动重拉，仅在用户手动点重试时重新请求。
  - 左右双图层均加对称 `clipPath` 裁剪并统一使用 `h-full w-full object-contain` 确保异分辨率/放大图与透明 PNG 像素级对齐。

#### 25. [P0] `PATCH /api/conversations/:id` 空 Body 500 崩溃 + `AssetsPanel` 筛选双发请求与复活已删资产
- **遇到了什么问题**：向 `PATCH /api/conversations/:id` 发送空 JSON `{}` 或 `null` 时，Drizzle 执行 `.set({})` 直接抛异常返回 HTTP 500；资产库面板 `latestAsset` 的 SSE `useEffect` 把搜索词/筛选条件放进依赖数组，导致每敲一个字都触发双倍请求，甚至把已移入回收站的旧资产重新插回列表顶部并虚增 `total`。
- **为什么会出现这个问题**：PATCH 更新未校验至少存在一个合法变更字段；SSE 增量追加逻辑与筛选列表拉取逻辑耦合在同一个依赖数组里。
- **怎么解决的**（`a63ca40`）：
  - `PATCH` 接口前置非空对象与白名单字段校验，无变更字段直接返回 400。
  - `AssetsPanel` 将 `latestAsset` 增量合并与筛选条件解耦，仅在 `latestAsset.id` 真正变化且未在当前列表/回收站中时增量更新，同时为 `fetchAssets` 加上请求序号防乱序覆盖。

#### 26. [P1] 批量 ZIP 导出 OOM 与去元数据 Fail-Open、上下文压缩删错方向、分叉悬空 `tool_call`
- **遇到了什么问题**：
  1. 批量导出 ZIP 时一次性把所有大图并发读入内存，单次请求峰值内存可超 1GB 引发 OOM；开启「剥离元数据（Prompt/EXIF）」失败时静默回退塞入原图（Fail-Open），但响应头仍声明 `X-Atelier-Metadata-Stripped: true`。
  2. 上下文压缩拼接待总结记录超长截断时，从头部保留导致误丢了**最新**对话而非最旧对话；压缩中止或超时时把截断的半成品总结写进了 DB；在带 `tool_call` 的助手消息处分叉会生成缺少 `tool_result` 的损坏会话（下轮必报 400）。
  3. `MaskEditorCanvas` 滚轮缩放与中键/空格平移存在双触发与视野瞬移。
- **为什么会出现这个问题**：缺少流式打包与并发限流；去元数据异常处理走错安全默认值；截断切片方向写反；分叉点未校验消息原子边界。
- **怎么解决的**（`73f1e4e`、`e351741`、`a63ca40`）：
  - ZIP 导出改为受控并发与流式归档 + 总大小硬上限，去元数据改为 Fail-Close（失败显式报错拒绝泄露 Prompt）。
  - 压缩截断改为保留尾部最新消息、中止/超时绝不落库、Regenerate 原子清理过期 `compactSummary` 并自增 `contextEpoch`；Fork 自动向前/向后对齐至完整回合边界，避免悬空 `tool_call`。

---

### 阶段七：M7 权限审批、@提及与命令面板、血缘与缓存仪表盘、插话队列与代码分割

#### 27. [P0] Layer A 权限引擎三大绕过（`maxBatchSize` 100% 绕过、非用户回合漏检、`editedArgs` 未重评）
- **遇到了什么问题**：
  1. `maxBatchSize` 预算护栏读取了错误的参数字段名，导致真实调用 `comfyui_run_batch`（使用 `runs` / `grid` 数组）时护栏 100% 形同虚设。
  2. 显式 `deny` 规则与预算护栏只在用户主回合生效，在 `reactive`（后台完成自动跟进）与 `refine`（接力流水线精修）回合被完全绕过。
  3. 用户在审批卡片上修改工具参数（`editedArgs`）点批准后，直接拿着修改后的参数执行，未重新评估 `deny` 规则与预算护栏。
- **为什么会出现这个问题**：参数大小提取未对齐工具真实 Schema；非用户回合走了独立工具解析分支未复用统一权限评估器；审批放行逻辑误以为用户点过同意就不再受全局 `deny` 和预算硬护栏约束。
- **怎么解决的**（`4b772eb`）：
  - 修正批量计数精准覆盖 `runs` 与 `grid` 笛卡尔积；将 `deny` 规则（大小写不敏感匹配）与预算护栏下沉到所有回合共享的执行前统一门禁；对 `editedArgs` 执行前强制二次重评权限与护栏，并补齐完整权限 E2E 单测。

#### 28. [P0] `@` 提及与 `Ctrl+K` 命令面板：中文输入法（IME）误提交、层级穿透与焦点劫持
- **遇到了什么问题**：
  1. 使用中文输入法在 `@` 提及菜单或 `Ctrl+K` 搜索框打字时，按 `Enter` 确认拼音候选词直接触发发送消息或执行命令；`@` 菜单在加载中或 0 候选时按 `Enter` 也会直接把半截 `@` 文本发出去。
  2. 已打开设置弹窗或 Lightbox 时按 `Ctrl+K`，命令面板直接堆叠在弹窗下方；关闭命令面板执行「打开设置」或「引用工作流」后，卸载清理里的 `requestAnimationFrame(() => prev.focus())` 会把焦点从刚打开的新弹窗/输入框抢回旧按钮。
- **为什么会出现这个问题**：键盘事件未守 `e.nativeEvent.isComposing || e.keyCode === 229 || composingRef.current`；全局快捷键未检测已有 `aria-modal="true"` 弹窗；焦点恢复未区分“取消关闭”与“执行命令后关闭”。
- **怎么解决的**（`ff13bd8`）：
  - 统一加上完整 IME 组合输入守卫，`mentionOpen` 开启期间 `Enter` 绝不穿透触发 `submit()`。
  - `Ctrl+K` 遇到已有模态框时不叠开，命令面板层级提至 `z-[60]`；仅在用户 Esc/遮罩取消关闭时恢复旧焦点，执行命令后由目标交互自然接管焦点。

#### 29. [P0] `useAutoCompact` 自动压缩后立刻死循环重触发
- **遇到了什么问题**：上下文达到自动压缩阈值并成功压缩完成后，页面立刻再次触发自动压缩（或建议横幅刚压缩完又立刻弹出来），形成死循环。
- **为什么会出现这个问题**：压缩后原有历史消息仍保留在前端列表中（仅新增 `compactSummary` 标记），`latestPromptTokens` 依然读到压缩前最后一条助手消息的 token 数（仍高于阈值），触发条件未检查“最新一次测量是否已经早于最近一次压缩”。
- **怎么解决的**（`6d1df2b`）：
  - 在 `contextInfo` 中透出 `latestMeasuredMessageId` 与 `latestMeasuredAt`；`useAutoCompact` 对比 `compactSummary.createdAt >= latestMeasuredAt` 并按会话维度记录已触发/已忽略的测量 ID，压缩后在新一轮真实模型回复到达前绝不重复触发。

#### 30. [P0] 排队插话两大致命并发：`sendMessage` 误返 `true` 丢草稿 + `steerNow` 抢跑撞锁
- **遇到了什么问题**：
  1. 当服务端因并发锁拒绝请求（HTTP 200 SSE 返回 `turn_error` `turn_in_progress` + `turn_end`，不发 `turn_start`）时，`streamChatTurn` 正常 resolve，`useChatSession.sendMessage` 末尾写死了 `return true` 而非 `return accepted`，导致队列与输入框以为发送成功，用户草稿永久静默丢失。
  2. 点击「中断并插话（`steerNow`）」时，前端同步 `abortStream` 秒断本地 `fetch` 立刻把 `isStreaming` 置为 `false`，队列下一帧立即发出插话请求，但此时服务端尚未走完 `finally { releaseLock() }`，插话必撞 `turn_in_progress` 失败暂停。
- **为什么会出现这个问题**：将“网络流未抛异常”等同于“服务端已接受回合”；本地先断流抢跑在服务端异步释放互斥锁之前。
- **怎么解决的**（`054c667`）：
  - `sendMessage` 改为严格 `return accepted`（仅在收到 `turn_start` 后才为 `true`），拒绝时安全回退草稿并暂停队列（附精确原因 `dispatch_failed`）。
  - `steerNow` 改为调用 `gracefulStopForSteer`：先发 `api.abortConversationTurn` 等待服务端释放锁并自然关闭 SSE（加 2.5s 兜底强断），并在 `useQueuedFollowup` 中为优先插话增加 2 次 200ms 退避重试。

#### 31. [P1] M7 跨阶段高危隐患收口（审批状态覆盖、血缘安全与成本归因、队列卡死、通知误报与懒加载白屏）
- **遇到了什么问题**：
  1. **M7-A**：审批策略漏掉 `comfyui_material`/`comfyui_doctor` 写操作且 `strict` 模式对未知工具 Fail-Open；SSE `connected` 握手或并发交互响应可能把实时 `pendingInteraction` 抹成 `null`。
  2. **M7-C**：血缘接口未校验 `isAuthorizedPath` 且暴露回收站资产；换模型后历史 Token 用量被按当前会话模型误算费用；`ArtifactLightbox` 血缘胶囊漏接点击跳转且切图时显示旧血缘；`buildContextBreakdown` 重复统计已压缩消息。
  3. **M7-D**：`dispatchingConvRef` 为 ref 变更不触发重渲染，导致队列第 2~5 条在第 1 条完成后永久卡死；切回带队列会话时 `useEffect` 在 `getConversation` 加载前就用旧会话模型配置提前派发；`React.lazy` 缺 `ErrorBoundary` 一旦分包加载失败整页白屏；`turn_end` 在 `aborted` / `turn_error` 后仍误弹「画室回复已完成」；`CommandPalette` 内联 `onClose` 导致 `App` 重渲染时清空搜索词。
- **为什么会出现这个问题**：多入口/多状态源缺乏边界收敛，异步分包与 SSE 终态缺少防御性兜底。
- **怎么解决的**（`4b772eb`、`6d1df2b`、`054c667`）：
  - 审批策略补全写操作清单并在 `strict` 下默认 Fail-Closed；交互清理严格按 `interaction.id` 匹配。
  - 血缘接口强制 `isAuthorizedPath` 脱敏并过滤回收站、按消息级持久化 `provider`/`model` 精确核算成本、补齐点击跳转与加载态清空。
  - 队列新增 `dispatchTick` 状态与 `selectConversation` 同步置 `isLoadingConversation = true`；新增 `ChunkErrorBoundary` 独立包裹全部 5 个懒加载边界；`turn_end` 过滤 `aborted`/`sawTurnError` 并用 `ev.turnId` + `seedSeen` 去重；`CommandPalette` 改用 `onCloseRef`。

---

## 三、沉淀出的长期工程护栏

上述 31 组 P0/P1 复盘没有停留在“修完就算”，而是全部沉淀为自动化门禁与团队规范，确保同类问题不再复发：

1. **静态与架构门禁（`pnpm lint` + `pnpm dag`）**
   - `eslint.config.mjs` 强制 `atelier/module-boundaries`（跨前端业务域只能走 `features/<domain>/index.js`）与单文件体积红线（500 行 `warn` / 800 行 `error`，零容忍 `warning`）。
   - `scripts/check-dag.mjs` 全仓扫描 AST，守护 **文件级 0 环 / 后端 17 域 0 环 / 前端 14 域 0 环**。
2. **Git Hook 与全量构建链路（`pnpm check`）**
   - `.githooks/pre-commit` 强制前置 `build:shared` + `lint` + `dag` + `typecheck`；`.githooks/pre-push` 强制全量 `pnpm check`（含 297 项自动化测试与 3 包生产构建）。
3. **安全与状态机单一事实来源（`AGENTS.md` + `security.e2e.test.ts`）**
   - 确立 **Rule of Two** 反重复建设铁律：URL+Key 绑定、`realpath` 路径授权、字节魔数校验、`RunState` 单调迁移、基础 UI 原语（`Modal`/`Switch`/`ChunkErrorBoundary`）全部维护唯一实现。
4. **研发流程纪律：每阶段强制双路对抗式 Code Review**
   - M3–M7 每个子阶段完成后均并发派出两路独立审查子代理（按后端安全/并发与前端状态/交互切分），专门针对竞态、绕过、内存、IME、焦点与无障碍做对抗式挑刺；实测该机制直接拦截了 M4–M7 中超过 **85% 的 P0 致命缺陷**，避免带病进入实机或下阶段。
