# AGENTS.md — Comfy Atelier 项目结构、边界与协作规范

Comfy Atelier 是基于 `agent-comfyui-workbench-core` 构建的对话式多模态创作画室（图片、视频、音频等 ComfyUI 能力）。本文件定义仓库结构边界、工程规范与不可违背的红线；动手改代码前须先核对本文件。

相关文档：
- 长期演进路线图：[doc/roadmap-m1-m5.md](doc/roadmap-m1-m5.md)
- M1 执行计划：[doc/m1-execution-plan.md](doc/m1-execution-plan.md)
- M2 执行计划：[doc/m2-execution-plan.md](doc/m2-execution-plan.md)
- 资产库与引用计划：[doc/m2-assets-and-references-plan.md](doc/m2-assets-and-references-plan.md)
- 素材库移植计划：[doc/m2-materials-plan.md](doc/m2-materials-plan.md)
- 上下文与按需工具加载：[doc/m2-context-and-tool-loading-plan.md](doc/m2-context-and-tool-loading-plan.md)
- 工作流面板与算力状态细化：[doc/m2-workflows-panel-plan.md](doc/m2-workflows-panel-plan.md)
- M3-A 后端混合 RAG 计划：[doc/m3-a-rag-plan.md](doc/m3-a-rag-plan.md)
- M3-B 前端知识库与引用 UI 计划：[doc/m3-b-rag-ui-plan.md](doc/m3-b-rag-ui-plan.md)
- M4-A 两阶段自动审图计划：[doc/m4-a-vision-critique-plan.md](doc/m4-a-vision-critique-plan.md)
- M4-B 批次挑图网格计划：[doc/m4-b-batch-grid-picker-plan.md](doc/m4-b-batch-grid-picker-plan.md)
- M4-C 局部重绘蒙版画布计划：[doc/m4-c-region-edit-mask-plan.md](doc/m4-c-region-edit-mask-plan.md)
- M4-D 运行配置与云端热切计划：[doc/m4-d-compute-and-run-config-plan.md](doc/m4-d-compute-and-run-config-plan.md)
- M4-E 四层提示词与创作模式计划：[doc/m4-e-prompts-and-modes-plan.md](doc/m4-e-prompts-and-modes-plan.md)
- M5-A 多工作流接力流水线计划：[doc/m5-a-pipeline-orchestration-plan.md](doc/m5-a-pipeline-orchestration-plan.md)
- M5-B 个人画师记忆自进化闭环计划：[doc/m5-b-memory-evolution-plan.md](doc/m5-b-memory-evolution-plan.md)
- M5-C 采样编排、任务队列、DAG 门禁与优雅退出计划：[doc/m5-c-sampling-jobs-shutdown-plan.md](doc/m5-c-sampling-jobs-shutdown-plan.md)
- M1–M7 全周期 P0/P1 问题复盘：[doc/postmortem-p0-p1.md](doc/postmortem-p0-p1.md)
- 调度与状态流转图：[doc/diagrams/README.md](doc/diagrams/README.md)

---

## 一、核心编码哲学：可读性与可迭代性优先

1. **禁止“只图当前最快”的短视实现**
   - 写代码时不能只考虑“眼下最快跑通”，必须同时考虑**后续 M2–M5 迭代成本、状态边界清晰度与代码可读性**。
   - 宁可多花 5 分钟把状态迁移、输入契约和错误边界写清楚，也绝不把临时 patch 塞进巨型函数里制造隐性耦合。
2. **双向体积红线（防巨石，也防碎片）**
   - **硬性上限**：单文件超过 500 行发出 ESLint `warn`，超过 800 行直接 `error`（由 `eslint.config.mjs` 强制门禁）。当单文件或单组件承担了两个以上独立变化原因时，按正交职责拆分。
   - **禁止过度拆碎**：不为单次使用的辅助函数单独建 <30 行碎片文件；仅当前模块内部使用的私有 helper 直接留在同文件内，保证控制流上下滚动即可读通。
3. **显式契约、合理分层**
   - **仅跨端/跨层共享的通信契约**（HTTP DTO、SSE 事件、前后端共同消费的状态枚举）定义在 `packages/shared`，避免前后端各自抄写同一份接口类型；
   - **单一业务域或模块内部专用的类型与枚举**（如前端某个 feature 的 Tab 枚举、本地 UI 状态，或后端某个 Service 的内部结构）**留在所属模块内部就近定义**，严禁强行抽到 `packages/shared` 制造无谓耦合。
   - 不允许静默吞错或模糊降级；状态迁移必须显式定义允许/禁止规则并配齐自动化测试。
4. **反重复建设与抽象收敛纪律（复盘沉淀）**
   - **安全边界、状态机迁移与 HTTP 错误解包严禁复制粘贴（Rule of Two）**：URL/凭证绑定、realpath 越界检查、UUID/字节魔数校验、`RunState` 单调迁移、API 错误解包必须维护单一事实来源（如 `llm-target.ts`、`fs-utils.ts`、`http-security.ts`、`run-persistence.ts`、`api/http.ts`）；一旦出现第二处相同需求，立即收口复用，防止多处维护导致行为漂移或漏修安全漏洞。
   - **前端基础原语先查再写**：新增弹窗、开关、面板顶栏、内联提示条、临时 Toast、二次确认、复制按钮、点击外部/Esc 关闭菜单等通用 UI 交互前，先核对 `apps/web/src/components/index.ts` 与 `app.css`（`.at-input` 等）；通用原语统一沉淀在 `components/`，禁止在业务 `features/` 里各手搓一套遮罩、快捷键监听或未清理的 `setTimeout`。
   - **克制抽象、拒绝过度碎片化**：不为仅用一次且 `<30` 行的局部 helper 建碎片文件；不强行合并生命周期或语义不同的逻辑（例如不同业务域的轮询策略，或单域专属 UI 状态与类型）。

---

## 二、Monorepo 结构划分与硬边界

```text
comfy-atelier/
├── packages/shared/           # 纯 TypeScript 共享契约（DTO、SSE 事件、消息与运行状态类型）
├── apps/server/               # NestJS 12 + Drizzle + PGlite/PG + @cwb/core 后端
│   └── src/
│       ├── agent/             # AgentLoop（用户/Reactive 前缀对齐回合）、ConversationTurnLock、FollowupQueue、单调按需 tool-loader、水位线 context-compactor、ReactiveRetryTracker、原生工具（atelier_inspect_asset / atelier_inspect_material / atelier_knowledge_search / atelier_critique_image）
│       ├── assets/            # @Global() AssetsModule：PG assets 表自动入库、筛选、缩略图、收藏联动、软删除回收站、资产重跑
│       ├── chat/              # ChatController（/chat、/events、/abort）、ConversationsController、请求校验
│       ├── database/          # Drizzle Schema、PGlite/PG 初始化与条件扩展 DDL（pgvector / pg_trgm）
│       ├── events/            # @Global() EventsModule：ConversationEventBus（会话级常驻 SSE 扇出与心跳）
│       ├── llm/               # LlmRouter 与 DeepSeek（支持 OpenAI 兼容 image_url 及 400/422 纯文本降级）/ Gemini 适配器、安全 URL 校验
│       ├── materials/         # @Global() MaterialsModule：PG 个人素材/合集持久化、内置包桥接、dsh ZIP/JSON 双向导入导出、按需素材引用解析
│       ├── prompts/           # @Global() PromptsModule：4 层提示词组装（L0→L1→L2→L3）、内置/自定义通用技能与创作模式管理、/skill-id 尾部注入与模式共创工具
│       ├── rag/               # @Global() RagModule：多后端 Embedding（本地 ONNX / Gemini / OpenAI 兼容）、4 源分块与增量同步、前置过滤 Hybrid RRF 检索与 /api/rag/* 接口
│       ├── settings/          # 模型/密钥/Embedding/环境配置管理（含 P0 URL+Key 成对绑定、reactiveFollowup 与 autoCritiqueRetry）
│       ├── vision/            # @Global() VisionModule：sharp <=1024px WebP 预缩放、Stage 1 程序预检（废图短路 + IQA 插件钩子）、Stage 2 双协议 VLM 精评
│       ├── workbench/         # @cwb/core 挂载（隔离 toggles）、RunSyncService、WorkbenchController（服务状态/启停/显存/中断/自检）、媒体网关
│       └── workflows/         # WorkflowsModule：复用 runtime.workflowsDir，列表/详情/启停/Skill 乐观锁/JSON·PNG·.cwb.zip 导入导出/体检/Bootstrap
└── apps/web/                  # React 19 + Vite 8 + Tailwind v4 前端
    └── src/
        ├── api/               # HTTP / SSE 客户端与错误类型（ApiError / StreamInterruptedError）
        ├── components/        # 纯业务无关的基础 UI 原语（Modal / ModalHeader / Switch / PanelHeader / Banner / InlineConfirm / CopyButton / useTransientMessage / useClickOutsideOrEscape；严禁放具体业务组件）
        ├── app.css            # 日间（白底蓝调）/ 黑夜（黑底琥珀金）语义化 CSS 变量
        ├── App.tsx            # 顶层会话编排壳（仅负责装配，不堆具体业务细节）
        └── features/          # 按具体业务域划分的前端模块（高内聚、低耦合）
            ├── layout/        # 界面壳：Sidebar、TopStatusBar（可点击算力气泡 + ServiceStatusPopover 快切 + DoctorModal）、RightPanelSlot（资产库/素材库/工作流/知识库/运行配置槽位）
            ├── assets/        # 资产库域：AssetsPanel、AssetMasonryGrid（不裁剪瀑布流）、AssetCard（含存为个人素材）、AssetTrashModal
            ├── materials/     # 素材库域：MaterialsPanel、MaterialCard（统一加入对话）、CollectionGrid、详情/个人素材/合集弹窗、dsh 导入导出
            ├── workflows/     # 工作流域：WorkflowsPanel、grouping、WorkflowCard（含 RunningHub 映射）、WorkflowImportModal
            ├── knowledge/     # 知识库域：KnowledgePanel（混合检索工作台与命中联动）、KnowledgeIndexCard（4 源向量覆盖率、同步/中止控制）
            ├── compute/       # 运行配置域：ComputePanel（运行设置开关 + 云端档案免重启热切换）、RunConfigSection、CloudProfileModal
            ├── prompts/       # 提示词与模式域：usePromptsState、ModePickerChip（空白会话选择）、ModeHeaderBadge（锁定只读徽标）、PromptsAndSkillsTab、CreativeModesTab（对齐 DSH 卡片管理与共创向导）、SlashSkillMenu
            ├── chat/          # 对话域：ChatTimeline（含 RegionEditBubbleCard）、ToolMessageBlock（按 ToolResultPart 分发 RAG/审图/批次/单卡）、Composer（附件拖放、原子 addAssetRefs/addRegionEdit、模型选择）、useChatSession/Events/Streams
            ├── runs/          # 生图任务域：GenerationRunCard、BatchGridCard（X/Y 矩阵/平铺网格/粘性 Pick Bar）、BatchCompareModal（双图并排 Diff）、ArtifactLightbox（批次翻页、@引用与 MaskEditorCanvas 局部重绘蒙版画布）、LightboxModalHost、useBatchRunStatuses、轮询状态机
            └── settings/      # 配置域：SettingsModal（5 Tab：模型与对话、提示词与技能、创作模式、Embedding、权限与护栏）
```

### 模块边界红线（由 `eslint.config.mjs` 强制校验）

1. **包与前后端隔离**
   - `packages/shared` 必须零框架依赖，禁止反向引用 `apps/server`、`apps/web`、React、NestJS 或 Drizzle。
   - `apps/server` 与 `apps/web` 严格隔离，严禁直接互相 import。
2. **前端业务域高内聚、低耦合**
   - 前端组件一律按**具体负责的业务域**归类到 `apps/web/src/features/<domain>/` 下（新增工作流面板、素材库、画廊等业务时各建独立域目录，不要堆回平铺 `components/`）。
   - **目录内部高内聚**：该业务域专用的子组件、纯状态机（如 `run-poll-policy.ts`）、单测放在同一目录内。
   - **目录之间低耦合**：每个域通过 `index.ts` 暴露最小公共接口；**跨业务域引用只允许导入对方 `features/<domain>/index.js`**，禁止直连其他域的内部文件（ESLint `atelier/module-boundaries` 直接报错）。
   - 样式颜色统一走 `app.css` 的 `--at-*` 语义变量（兼容日间/黑夜双主题），禁止在组件内硬编码单主题深色底色。

---

## 三、产品界面去噪边界

1. **主界面只保留创作必需元素**
   - 输入框内仅保留**附件图标**（支持图片、视频、音频多模态拖入/粘贴/选择）与**模型选择**、发送/停止按钮。
   - 底层工程细节（API 兼容协议、数据库连接状态 `pglite/pgvector` 等）**一律隐藏进「模型与环境设置」弹窗**，不暴露在主画布或侧栏；工具采用会话级单调按需加载，不再暴露手动 `lite/core/full` 档位。
2. **右侧工作台槽位**
   - 右侧 `RightPanelSlot` 为后续复用 `dsh-comfyui-workbench` 插件侧工作流、素材库、画廊面板的专用挂载区，保持可折叠与低耦合接入。

---

## 四、安全与调度状态机铁律

1. **P0 本地安全边界（`apps/server/test/security.e2e.test.ts` 守护）**
   - 服务端与 Vite 开发服务器仅绑定回环地址 `127.0.0.1`；启用 `Origin` / `Host` 白名单。
   - 媒体网关 `/api/media/file` 仅放行 Atelier 自身的 `outputDir` 与 `uploadsDir`（解析 realpath，禁止路径穿越）。
   - 附件上传严格通过字节魔数校验（`detectMediaType`），禁止信任客户端扩展名或 MIME；`/chat` 只接受服务端签发的 `uploadId`，绝不接受客户端传入的本地路径。
   - 更换 Provider Base URL 时必须同时提交新 API Key，禁止把已保存密钥泄露到未绑定地址。
2. **调度与状态流转契约**
   - `/chat` 必须在打开 SSE 响应头前完成 `parseChatRequest` 校验；已接受的 SSE 回合恰好发送一次 `turn_end`。
   - 同一会话由 `ConversationTurnLock` 串行化，活跃回合期间并发 `/chat` 返回 `turn_in_progress`、`DELETE` 返回 `409`。
   - 取消聊天回合不取消已提交的 ComfyUI 任务，但必须为所有未执行的 `tool_call`（含流式阶段与工具循环中途 abort）补写 `cancelled` `tool_result`，且 `messages` 按单调 `seq` 排序。
   - `generation_runs` 遵守 `canApplyRunState` 单调迁移，由 `RunSyncService` 订阅 `@cwb/core` `RunRegistry.subscribe()` 事件实时投影（30s 低频兜底）+ 零 DB 节流扇出 `run_updated` 到 `ConversationEventBus`；`GET /api/conversations/:id/events` 提供会话常驻 SSE，前端卡片在线时零轮询、断线自动降级轮询；`POST /api/conversations/:id/abort` 统一中止用户或 Reactive 回合。
   - 后台出图完成通过 `FollowupQueueService`（300ms 防抖合并 + `ConversationTurnLock.onRelease` 异步排空）触发 Reactive 简评回合（复用会话 `systemPrompt` / `tools[]` / `compactBeforeSeq` 对齐 Prefix Cache，执行层默认按 `REACTIVE_ALLOWED_TOOLS` 硬拦截写工具与 `atelier_enable_tools`；开启 `autoCritiqueRetry` 后允许在先调用 `atelier_critique_image` 的前提下单回合最多 1 次 `comfyui_run` / `comfyui_rerun`，同会话上限 2 次且永久禁止 `comfyui_run_batch`）；`0-token` 重跑不传 `deliverNotice`。
   - 新会话默认仅挂载 8 个工具（7 核心含 `comfyui_run_batch`、`atelier_knowledge_search` 与 `atelier_critique_image` + 固定第 8 位 `atelier_enable_tools`），扩展组（`edit` / `materials`）按引用信号自动挂载或按需申领并持久化至 `conversations.enabled_tool_groups`（单调纯尾部追加）；历史重型 `tool_result` 与旧图多模态分片按 `conversations.compact_before_seq` 水位线式只读投影折叠（DB 原文不变，保留最近 2 个非 `notice` 用户回合，推进水位时同步自增 `conversations.context_epoch`）。

---

## 五、开发与门禁命令

```powershell
pnpm hooks:install  # 首次克隆后启用 .githooks（pre-commit / pre-push）
pnpm lint           # ESLint 模块边界与单文件体积门禁
pnpm typecheck      # 全仓 TypeScript 严格检查
pnpm test           # 服务端 E2E/单测 + 前端 Vitest/Node 单测
pnpm build          # shared → server → web 生产构建
pnpm check          # build:shared + lint + dag + typecheck + test + build（提交/推送前必过）
```

提交前保持 `.githooks/pre-commit`（`lint` + `typecheck`）全绿，推送前保持 `.githooks/pre-push`（`pnpm check`）全绿。
