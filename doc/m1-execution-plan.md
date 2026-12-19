# `comfy-atelier` M1 执行计划（全栈骨架 + 双模 PG + 双模型 Agent Loop + 实时生图 GUI）

> 对应总规划阶段：**M1（全栈纵向切片）**  
> 前置参考：[roadmap-m1-m5.md](./roadmap-m1-m5.md)  
> 环境基线（本机已核验）：Node `v24.19.0` · `pnpm 11.21.0` · `agent-comfyui-workbench-core@0.11.2`

---

## 一、M1 范围边界（Scope & Non-Goals）

### M1 必达目标（Done Definition）
1. **零 Docker 一键启动全栈**：`pnpm install && pnpm dev` 同时拉起 `apps/server`（NestJS `12.7+` 原生 ESM）与 `apps/web`（Vite `8.4+` + React `19` + TailwindCSS `4.3+`），默认使用 `@electric-sql/pglite` 在 `./data/pgdata` 落盘运行真 PostgreSQL 内核（同时提供 `docker-compose.yml` 与 `DATABASE_URL` 一键切外部 `pgvector/pgvector:pg17` 的能力）。
2. **DeepSeek + Gemini 双驱动流式 Tool Loop**：支持在 Web 设置弹窗或 `.env` 配置 `DeepSeek` / `Gemini` API Key，动态拉取/切换模型，支持多跳调用 `@cwb/core` 工具、流式输出思考链（Reasoning/Thought）与正文，并支持中途点击「停止」安全取消当前 LLM 回合。
3. **`@cwb/core` 原生桥接与实时视觉反馈**：默认共享本机 `~/.dsh-comfyui-workbench`（立即可用现有 60 套工作流与云端档案）；对话流内嵌 **`GenerationRunCard`**，实时展示排队位次、采样步数进度条、**动态刷新的潜空间去噪预览帧**，成图后自动无缝切换高清大图。
4. **高清详情灯箱与持久化闭环**：点击成图打开灯箱查看完整 Prompt / 底模 / Seed / 尺寸，支持「星标收藏（落入 PG `generation_runs.starred` 为 M3 RAG 蓄水）」与「一键同参换种重跑」；刷新浏览器后历史会话、消息、工具记录与图片卡片 100% 恢复。

### M1 明确暂缓项（留待 M2–M4，避免首版战线过长）
- 后台异步完成后服务端**自动触发新一轮 Agent 主动开口汇报**（M2 实现；注：**M1 前端生图卡片本身已支持按 `promptId` 独立轮询直到成图展示**，即使模型异步秒回也不会卡界面）；
- `pgvector` Embedding 灌库与 Hybrid RRF 混合检索（M3 实现，M1 仅预装好 `vector` / `pg_trgm` 扩展验证连通）；
- VLM 自动看图审图重试、X/Y 网格挑图面板与灯箱画笔涂抹蒙版编辑器（M4 实现）。

---

## 二、Monorepo 目录结构与模块职责

```text
D:\dsh\comfy-atelier\
├── doc/
│   ├── roadmap-m1-m5.md              # M1-M5 长期架构企划
│   └── m1-execution-plan.md          # M1 执行计划（本文档）
├── docker-compose.yml                # 可选外部 pgvector/pgvector:pg17 容器编排
├── .env.example                      # 环境变量模板（DB / LLM Keys / Workbench 路径）
├── package.json                      # 根并发脚本 (dev / build / typecheck / db:studio)
├── pnpm-workspace.yaml               # packages/* 与 apps/*
├── tsconfig.base.json                # NodeNext / ES2023 严格公共 TS 配置
│
├── packages/
│   └── shared/                       # 前后端唯一共享契约包 (@atelier/shared，零运行时依赖)
│       ├── package.json
│       ├── tsconfig.json
│       └── src/
│           ├── index.ts
│           ├── messages.ts           # Conversation / MessagePart (text, reasoning, tool, image)
│           ├── events.ts             # AtelierSseEvent 流式事件判别联合类型
│           └── models.ts             # Provider 配置、Toolset 档位、RunStatus & Preview DTO
│
└── apps/
    ├── server/                       # NestJS 12 原生 ESM 后端 (@atelier/server，默认 :3300)
    │   ├── package.json
    │   ├── tsconfig.json
    │   ├── drizzle.config.ts
    │   └── src/
    │       ├── main.ts               # Nest 启动、CORS/全局异常过滤与优雅停机钩子
    │       ├── app.module.ts
    │       ├── database/
    │       │   ├── database.module.ts    # PGlite(./data/pgdata) <-> pg.Pool 自动切换 + 启动初始化建表
    │       │   └── schema.ts             # conversations / messages / generation_runs / app_settings
    │       ├── settings/
    │       │   ├── settings.module.ts
    │       │   ├── settings.service.ts   # 合并 .env 与 app_settings 表，输出脱敏视图
    │       │   └── settings.controller.ts# GET/PUT /api/settings & GET /api/models (动态发现模型)
    │       ├── workbench/
    │       │   ├── workbench.module.ts
    │       │   ├── workbench.service.ts  # 托管 StandaloneRuntime，按 toolset 暴露 ToolSpec 与状态快照
    │       │   └── media.controller.ts   # GET /api/media/file (白名单授权流) & GET /api/runs/:id/status|preview
    │       ├── llm/
    │       │   ├── llm.types.ts          # 统一流式接口 LlmStreamChunk / LlmTurnInput
    │       │   ├── deepseek.adapter.ts   # OpenAI-compat fetch SSE：支持 reasoning_content 与流式 tool_calls
    │       │   ├── gemini.adapter.ts     # @google/genai 流式适配：完整保留 thought & thoughtSignature
    │       │   └── llm-router.service.ts # 按会话/请求路由 Provider 并列出可用模型
    │       ├── agent/
    │       │   └── agent-loop.service.ts # 多跳 Tool Loop (maxSteps=10)、ToolExec 桥接、runs 落库与取消透传
    │       └── chat/
    │           ├── chat.module.ts
    │           ├── conversations.controller.ts # 会话 CRUD + 历史消息加载 + run 星标切换
    │           └── chat.controller.ts          # POST /api/conversations/:id/chat (流式 SSE 输出)
    │
    └── web/                          # Vite 8 + React 19 + Tailwind v4 前端画室 (@atelier/web，默认 :5173)
        ├── package.json
        ├── vite.config.ts            # /api 代理至 http://127.0.0.1:3300
        ├── index.html
        └── src/
            ├── main.tsx
            ├── app.css               # @import "tailwindcss"; 画室暗色高级感主题变量
            ├── api/
            │   ├── client.ts         # REST 请求封装
            │   └── sse.ts            # fetch + ReadableStream SSE 解析器（支持 POST Body 与 AbortSignal）
            ├── components/
            │   ├── Sidebar.tsx           # 会话列表、新建/删除会话、底部模型与工具集设置入口
            │   ├── TopStatusBar.tsx      # ComfyUI 算力连通胶囊（Local/Cloud）+ 快捷 Provider/Model/Toolset 切换
            │   ├── ChatTimeline.tsx      # 消息流：Markdown 文本、可折叠思考链、紧凑工具调用轨迹
            │   ├── GenerationRunCard.tsx # 核心视觉卡片：轮询 /status + /preview 展示潜空间动画 -> 高清成图网格
            │   ├── ArtifactLightbox.tsx  # 全屏灯箱：原图缩放、Prompt/Seed/模型详情、星标收藏、一键同参换种重跑
            │   ├── Composer.tsx          # 输入框：自适应高度、本地参考图上传（存入 uploadsDir 注入路径）、发送/停止
            │   └── SettingsModal.tsx     # API Key 安全配置（显示尾号脱敏）、动态刷新模型列表、默认工具集档位
            └── App.tsx
```

---

## 三、核心技术细节与防坑设计

### 1. 双模数据库初始化（免手动跑迁移即可开箱启动）
- **PGlite 默认路径**：在 `DatabaseModule.onModuleInit()` 中实例化 `new PGlite({ dataDir, extensions: { vector, pg_trgm } })`，执行 `CREATE EXTENSION IF NOT EXISTS vector; CREATE EXTENSION IF NOT EXISTS pg_trgm;`（直接在 M1 验证 `pgvector` 在无 Docker 环境下可用！），并通过幂等 `CREATE TABLE IF NOT EXISTS` / Drizzle 迁移脚本自动确保 4 张基础表就绪。
- **外部 PG 切换路径**：检测到 `process.env.DATABASE_URL` 非空时，自动改用 `pg.Pool` + `drizzle-orm/node-postgres`，业务层统一注入抽象类型，实现零代码切换。

### 2. DeepSeek 与 Gemini 4 多跳 Tool Calling 的两个致命细节
1. **DeepSeek `reasoning_content` 保真**：使用 `deepseek-reasoner` 触发多步工具调用时，同一轮用户提问内的连续 assistant tool-call 消息必须原样回传 `reasoning_content`（缺失会触发 API 400 报错）；`messages.parts` JSONB 中专门保留 `{ type: 'reasoning', text, providerMeta }`。
2. **Gemini 4 `thoughtSignature` 保真**：使用 `@google/genai` 调用 Gemini 4 系列执行 Function Calling 时，模型返回的 `part.thoughtSignature` 必须在下一跳回传 `functionResponse` 时的历史 `Content` 中原样带回，否则多步工具调用会报错或丢失推理上下文；`gemini.adapter.ts` 将完整保留每个 Part 的 `thoughtSignature`。

### 3. 生图卡片「异步不卡聊天、视觉实时不断」双轨机制
- `@cwb/core` 的 `comfyui_run` / `comfyui_rerun` / `comfyui_run_batch` 返回 JSON 中天然包含 `promptId`（或 `promptIds`）。
- 在 `AgentLoopService` 拦截到上述三个工具返回 `promptId` 时：
  1. 立即写入/更新 PG `generation_runs` 表（关联当前 `conversationId`、`messageId`、`toolCallId`），并通过 SSE 下发 `{ type: 'run_registered', run }`；
  2. **无论工具是 `async` 立即返回 `pending: true` 还是 `sync` 等待**：前端 `GenerationRunCard` 一旦拿到 `promptId` 且状态为 `queued/running`，即以 `1.5s` 间隔轮询 `GET /api/runs/:promptId/status`；当发现 `previewSeq` 递增时自动刷新 `<img src="/api/runs/:promptId/preview?seq=..." />` 展示内存潜空间去噪帧；当状态变为 `done` 时自动将落盘产物回写 PG `generation_runs.artifacts` 并渲染高清成图。
  - **优势**：既遵守了 `@cwb/core`「不长时阻塞 HTTP 请求、禁止 `sleep` 死等」的最佳实践，又让用户在浏览器里看到丝滑的实时去噪动画！

### 4. 参考图上传与本机图片安全读取
- **上传参考图**：用户在 `Composer` 粘贴或拖入图片 → `POST /api/media/upload` 存入 `runtime.uploadsDir` → 返回本机安全绝对路径并在输入框挂载缩略图芯片 → 发送消息时将路径附入用户消息，Agent 可直接将该路径传给图生图/ControlNet 工作流的 `image` 槽位。
- **读取成图**：前端通过 `/api/media/file?path=<encoded>` 加载成图，后端强制调用 `runtime.driver.assets.isAuthorizedPath(filePath)` 校验，非授权目录一律返回 `403 Forbidden`。

---

## 四、M1 分步实施步骤（6 步推进表）

| 步骤 | 交付内容 | 本地验证方式 |
| --- | --- | --- |
| **Step 1：工程底座初始化** | 建立 `pnpm` Monorepo 配置、`.gitignore`、`.env.example`、`docker-compose.yml` 与 `packages/shared` 全部共享契约类型 | `pnpm -r typecheck` 全绿 |
| **Step 2：双模数据库与设置模块** | 实现 `apps/server` NestJS 12 ESM 骨架、`DatabaseModule`（PGlite + `vector` 扩展自检 + 4 张表初始化）与 `SettingsModule`（脱敏配置读写） | 启动服务自动生成 `./data/pgdata`，`GET /api/settings` 返回 `200` 且 `pgvector: true` |
| **Step 3：`@cwb/core` 桥接与媒体网关** | 实现 `WorkbenchModule`（挂载 `agent-comfyui-workbench-core@^0.11.2`、工具分档过滤 `lite/core/full`）、`/api/media/file|upload` 与 `/api/runs/:id/status|preview` | `GET /api/workbench/status` 正确识别本机 ComfyUI 与现有 60 套工作流 |
| **Step 4：双模型流式适配器与 Agent Loop** | 实现 `DeepSeekAdapter`、`GeminiAdapter`（含 `/api/models` 动态列表）、`AgentLoopService` 与 `ChatController`（会话 CRUD + SSE 对话流） | `curl -N` 测试流式对话与 `comfyui_workflow` 工具自动调用并落入 PG `messages` 表 |
| **Step 5：React 画室 GUI 与潜空间生图卡片** | 搭建 `apps/web`：暗色画室布局、会话侧栏、顶部算力/模型状态栏、流式消息/思考链/工具轨迹、`GenerationRunCard` 实时潜空间预览、高清灯箱（星标 + 一键换种重跑）与参考图上传 | 浏览器打开 `:5173`，完整走通对话出图、潜空间预览渐变、灯箱收藏与刷新恢复 |
| **Step 6：联调自检与启动脚本收口** | 根 `package.json` 一键 `pnpm dev` 双端联跑、错误边界提示（未配 API Key 引导弹窗、ComfyUI 离线状态提示）与全仓 `typecheck` / `build` 门禁校验 | `pnpm build` 与真机端到端对话出图验收全绿 |

---

## 五、M1 验收 Checklist

- [ ] 无 Docker 环境下 `pnpm install && pnpm dev` 一次启动成功，`PGlite` 自动开启 `vector` 与 `pg_trgm` 扩展；
- [ ] 在网页 `SettingsModal` 填入 DeepSeek 或 Gemini API Key 后，能动态选择模型并发起流式对话（API Key 刷新页面后仅显示脱敏尾号）；
- [ ] 输入生图指令后，Agent 自动筛选本机工作流并调用 `comfyui_run`，消息流内嵌卡片实时展示采样进度与潜空间预览图，完成后平滑切换为高清成图；
- [ ] 点击成图打开灯箱可查看参数、点亮「星标收藏」（写回 PG）及一键触发换种重跑；
- [ ] 生成或推理中途点击「停止」可立即中断当前 LLM 流，已提交给 ComfyUI 的任务继续在后台安静收图不丢失；
- [ ] 刷新浏览器或重启 NestJS 服务后，所有历史会话、消息与成图卡片从 PostgreSQL 完整恢复。
