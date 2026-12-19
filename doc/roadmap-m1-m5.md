# `comfy-atelier` 长期产品与全栈架构企划书（M1 → M5）

> 创建日期：2026-12-19
> 定位：基于 `agent-comfyui-workbench-core` 构建的**对话驱动多模态生图 Agent 画室（Conversational Image Generation Studio）**，同时打穿 **`React 19 (Vite 8) + NestJS 12 + PostgreSQL (Drizzle + PGlite/pgvector) + Agentic 多模态混合 RAG`** 生产级全栈链路。

---

## 一、项目愿景与差异化定位

### 1.1 为什么在 `comfyui-workbench-mcp` 之外构建 `comfy-atelier`？

`dsh-comfyui-workbench`（底层核心包 `@cwb/core` / `agent-comfyui-workbench-core`）已经解决了**「算力与工作流虚拟化层」**的脏活累活：任意 JSON/PNG IO 反推 v2.1、抗中断执行状态机、本机与双层云端（Comfy Cloud / RunningHub）统一 `WorkbenchDriver`、Sidecar 溯源以及 9.9 万离线标签与可插拔素材包。

但通用 Coding Agent（Claude Code / Cursor 等）通过 MCP 接入时，受限于代码编辑器的宿主形态，在**视觉创作体验**上仍有三道天然鸿沟：

1. **异步回合断层**：高清出图/视频生成耗时 1~5 分钟，通用 MCP 无法在后台算力落盘时主动唤醒 Agent 开启新回合汇报或自动接力下一步；
2. **多模态审图缺失与上下文膨胀矛盾**：纯文本工具流看不见成图是否崩手、偏色或漏主体；而粗暴把每轮高清原图转 Base64 塞进历史消息，三五轮对话就会打爆上下文预算；
3. **缺少「模糊意境检索 + 视觉画布交互」的生图专属闭环**：人类找灵感往往是模糊意境（*“雨夜霓虹冷色调赛博小巷”*）或直接丢一张参考图（*“按我上周收藏那张图的色调换个角色”*），且出图后高频需要**潜空间实时观察、X/Y 网格挑图、画笔涂抹局部重绘**。

**`comfy-atelier` 的分工边界**：
- **不重复造底层轮子**：100% 内嵌复用 `agent-comfyui-workbench-core`，不在上层重写 ComfyUI 进程监管、工作流 IO 解析或云端鉴权协议，也不重复造节点连线画布；
- **专注上层「Agent 大脑 + 视觉画室 + 混合 RAG 记忆底座」**：把 `@cwb/core` 预留的全部 `ToolExec` 原生钩子（`deliverNotice`、`onDeliverables`、`onProgress`、`signal`、`contextEpoch`、`runs.preview`）吃满，提供开箱即用的 Web 视觉创作台与越用越懂用户的多模态 RAG 配方库。

---

## 二、2026 全栈技术架构选型（已核验最新稳定代际）

| 层级 | 技术选型（2026.12 核验基线） | 选型理由与架构考量 |
| --- | --- | --- |
| **Monorepo 与运行时** | **Node.js `>= 22`（当前 `24.19`）+ `pnpm 11.x` Workspace** | `packages/shared` + `apps/server` + `apps/web` 三包结构，前后端零重复维护 SSE 事件流与 DTO 类型。 |
| **后端应用框架** | **`NestJS 12.7+`（原生 ESM）** | NestJS v12 已全面转向原生 ESM，可零摩擦静态导入纯 ESM 的 `agent-comfyui-workbench-core@^0.11.2`、`drizzle-orm` 与 `@electric-sql/pglite`；通过模块化 DI 清晰隔离 `Database`、`Workbench`、`Llm`、`Agent`、`Rag`、`Chat` 六大领域。 |
| **生图执行引擎** | **`agent-comfyui-workbench-core@^0.11.2`** | 单例托管 `createStandaloneRuntime()`，默认无缝共享本机 `~/.dsh-comfyui-workbench` 下的工作流、云端档案与素材元数据。 |
| **数据库与向量引擎** | **`Drizzle ORM 0.45+` + `@electric-sql/pglite 0.6+` ↔ `PostgreSQL 17+ (`pgvector`)`** | **双驱动零代码切换**：无 Docker 时默认由 `PGlite` 在 Node 进程内运行编译为 WASM 的真 PostgreSQL 内核（自带官方 `vector` + `pg_trgm` 扩展，持久化于 `./data/pgdata`）；配置 `DATABASE_URL` 后自动切换至标准 `node-postgres` 连接容器或生产 PG。单库统一承载关系表、`JSONB`、全文/三元组索引与 HNSW 向量索引。 |
| **大模型与 Embedding 层** | **自研轻量双适配器：`@google/genai 3.12+`（Gemini 4 系列 + `gemini-embedding-2`）& DeepSeek（OpenAI-compat 流式接口）+ 本地 ONNX Embedding 备选** | 不引厚重黑盒的 LangChain；亲手掌控流式 Tool Loop、Gemini `thoughtSignature` 与 DeepSeek `reasoning_content` 透传；利用 `gemini-embedding-2` 实现**文本 + 图像同向量空间跨模态检索**，并配 `@huggingface/transformers` 本地 ONNX 模型作为纯离线回退。严禁硬编码模型版本，支持运行时动态拉取可用模型列表。 |
| **前端 GUI** | **`React 19` + `Vite 8.4+ (Rolldown)` + `TailwindCSS 4.3+ (@tailwindcss/vite)`** | Vite 8 统一 Rust Rolldown 极速构建 + Tailwind v4 零配置 CSS-first 架构；从 M1 起直接交付包含实时潜空间预览卡片与高清灯箱的对话画室。 |

### 系统总体拓扑

```mermaid
flowchart TB
  subgraph Web["apps/web (React 19 + Vite 8 + Tailwind v4)"]
    UI_Chat["流式对话区 & 多模态参考图输入"]
    UI_Card["GenerationRunCard\n(队列位次 / 采样步数 / 实时潜空间帧 / 成图)"]
    UI_Studio["高清灯箱 · X/Y 挑图网格 (M4) · 涂抹蒙版重绘 (M4) · RAG 命中透出 (M3)"]
  end

  subgraph Shared["packages/shared"]
    Contract["共享 TypeScript 契约\n(SSE 事件流 / 消息 Parts / Run & RAG DTO)"]
  end

  subgraph Server["apps/server (NestJS 12 Native ESM)"]
    ChatCtrl["ChatController & RunsController\n(REST + 流式 SSE + 安全媒体流网关)"]
    AgentSvc["AgentLoopService\n(多跳 Tool Loop / 动态工具集挂载 / 图像滑动窗口淘汰 / Reactive 唤醒)"]
    LlmRouter["LlmRouterService\n(DeepSeek OpenAI-Compat + Gemini @google/genai + 动态模型发现)"]
    RagSvc["RagModule (M3)\n(Ingestion / gemini-embedding-2 & Local ONNX / Hybrid RRF + Rerank)"]
    WbSvc["WorkbenchService\n(托管 StandaloneRuntime & ToolExec 桥接)"]
    DbMod["DatabaseModule (Drizzle ORM)\n(无感切换 PGlite 本地落盘 <-> 标准 PostgreSQL Pool)"]
  end

  subgraph Storage["持久化与算力后端"]
    PG[("PostgreSQL 17 / PGlite\n(关系表 + JSONB + pg_trgm + pgvector HNSW)")]
    CwbDir[("~/.dsh-comfyui-workbench\n(工作流模板 / Sidecar / 个人素材 / 云档案)")]
    Comfy["本机 ComfyUI 或 托管云\n(Comfy Cloud / RunningHub / 自定义反代)"]
  end

  UI_Chat & UI_Card & UI_Studio <-->|"HTTP + SSE"| ChatCtrl
  Web -.-> Contract
  Server -.-> Contract
  ChatCtrl --> AgentSvc & WbSvc
  AgentSvc --> LlmRouter & RagSvc & WbSvc & DbMod
  RagSvc --> LlmRouter & DbMod
  DbMod --> PG
  WbSvc <--> CwbDir & Comfy
```

---

## 三、PostgreSQL + `pgvector` 全域数据模型演进规划

所有表结构由 Drizzle Schema（`apps/server/src/database/schema.ts`）统一管理，兼容 `PGlite` 与标准 `PostgreSQL 17+`：

1. **会话与消息域（M1 落地，M2/M4 扩展）**
   - `conversations`：`id (uuid)`、`title`、`provider`、`model`、`toolset ('lite' | 'core' | 'full')`、`context_epoch (int)`、`created_at`、`updated_at`。
   - `messages`：`id (uuid)`、`conversation_id`、`role ('system' | 'user' | 'assistant' | 'tool')`、`parts (jsonb)`（统一承载文本、思考链 `reasoning`/`thoughtSignature`、工具调用 `tool_call`、工具结果 `tool_result`、图像引用与 RAG 检索命中溯源）、`token_usage (jsonb)`、`created_at`。
   - `generation_runs`：`prompt_id (pk)`、`conversation_id`、`message_id`、`tool_call_id`、`workflow_id`、`workflow_hash`、`state ('queued' | 'running' | 'done' | 'failed' | 'cancelled' | 'unknown')`、`vars (jsonb)`、`artifacts (jsonb)`、`starred (boolean)`、`error (jsonb)`、`submitted_at`、`finished_at`。
   - `app_settings`：键值表（持久化默认 Provider、模型名、工具集档位、Embedding 模式；API Key 优先读环境变量，落库存储时加密或仅存本地受控配置且接口严格脱敏）。

2. **多模态混合 RAG 知识域（M3 落地，M5 自进化写入）**
   - `rag_chunks`：
     - `id (uuid)`、`source_type ('workflow_skill' | 'atlas_concept' | 'starred_recipe' | 'character_card')`、`source_id`（如 `workflowId`、`atlas:XG002`、`run:promptId`）
     - `title`、`content`（供全文/三元组检索与拼入 Prompt 的高密度语义卡片文本）、`image_path`（可选，供多模态图文联合向量化与前端缩略图展示）
     - `metadata (jsonb)`（结构化前置过滤字段：`baseModel`、`inputKinds`、`enabled`、`tags`、`rating`）
     - `embedding (vector(768))`（建立 `pgvector` **HNSW** 余弦相似度索引 `vector_cosine_ops`）
     - `search_text`（配合 `pg_trgm` GIN 索引或 `tsvector` 支持中英标签/术语精确召回）
     - `content_hash`（防重复 Embedding 计算，仅在源工作流/Skill/图鉴变更时增量更新）

---

## 四、五阶段里程碑详细规划（M1 → M5）

### M1：全栈纵向切片 —— Web 画室 GUI + NestJS SSE + 双模 PG + `core` 实时生图

- **核心目标**：零 Docker 阻塞一键跑起前后端与真实 PostgreSQL 内核，在浏览器里完成多轮对话调工具生图，实时观看潜空间去噪预览，刷新页面会话与成图完整保留。
- **关键交付**：
  - `pnpm` Monorepo + `NestJS 12` + `Drizzle (PGlite / PG 双驱动)` + `Vite 8 / React 19 / Tailwind v4` 全套工程底座（同步配好 `docker-compose.yml` 供随时切外部容器 PG）；
  - `DeepSeek` + `Gemini` 双 Provider 流式对话与多跳 Tool Calling 循环（支持运行时切换模型、配置 API Key 与停止当前回合）；
  - 内嵌 `agent-comfyui-workbench-core@^0.11.2`，打通安全图片流接口与实时潜空间预览接口；
  - Web 画室首版：会话管理、流式消息与思考链折叠、工具调用状态胶囊、**实时潜空间 → 高清成图无缝过渡卡片**、全屏参数详情灯箱（支持星标收藏与一键同参换种重跑）。
- *（具体实施拆解见同目录 [m1-execution-plan.md](./m1-execution-plan.md)。）*

---

### M2：异步后台执行 + 服务端响应式唤醒（Reactive Agent Loop）

- **核心目标**：彻底打通长耗时生图任务「提交即释放聊天框 → 后台落盘自动推流 → 自动唤醒 Agent 新回合汇报/跟进」的异步体验。
- **关键交付**：
  1. **会话级常驻 SSE 通道（`GET /api/conversations/:id/events`）**：解耦「当次请求流」与「后台任务事件流」，多标签页打开同一会话实时同步状态。
  2. **接通 `@cwb/core` `exec.deliverNotice` 与回合互斥队列**：
     - 默认启用异步出图模式（`runWait: 'async'`），生图期间用户可继续与 Agent 讨论分镜或查标签；
     - 后台 `watchRun` / `BatchCollector` 完成收图时自动更新 `generation_runs` 表、推送前端卡片成图事件，并进入会话级 `FollowupQueue`（空闲时立即触发一轮 Agent 简评汇报，忙碌时等当前回合结束后有序唤醒，杜绝并发篡改消息树）。
  3. **进程重启断线自愈**：服务启动时扫描 `generation_runs` 中未终结记录，与 `@cwb/core` `RunRegistry` 对账续接。

---

### M3：PostgreSQL + `pgvector` Agentic 多模态混合 RAG 全链路实战

- **核心目标**：构建工业级可量化评测的混合检索系统，让 Agent 具备「按模糊意境选模板、按抽象氛围配 Tag、按历史收藏复刻画风，甚至以图搜配方」的能力。
- **关键交付**：
  1. **增量 Ingestion 索引引擎**：
     - 自动扫描并监听三类数据源生成结构化语义卡片：**① 本机启用工作流（IO 摘要 + `<id>.skill.md` + 预设）**、**② 外观图鉴 7,539 词条与 246 组合卡**、**③ 用户在灯箱点亮「星标」的历史成图与 Sidecar 黄金参数**；
     - 支持 **`gemini-embedding-2`（图文同空间多模态向量）** 与 **本地 `@huggingface/transformers` ONNX 模型** 双后端，按 `content_hash` 差量批处理写入 `rag_chunks` 并构建 **HNSW 索引 + `pg_trgm` GIN 索引**。
  2. **Hybrid Search（结构化前置过滤 + 向量 Top-K + 关键词 Top-K → RRF 倒数秩融合）**：
     - 使用 Drizzle 类型安全 CTE SQL 在单次 PG 查询内完成 `Metadata Filter` + `Cosine Distance (<=>)` + `Trigram / Keyword Match` 的 **RRF（Reciprocal Rank Fusion）** 融合排序，并预留轻量 Reranker 接口。
  3. **Agentic RAG 接入与前端命中可视化**：
     - 将混合检索封装为 Agent 可自主带过滤参数调用的 `atelier_knowledge_search` 工具（兼顾首轮轻量路由提示），避免 Naive RAG 每轮盲塞无关片段；
     - 前端消息气泡新增可展开的 **「灵感与知识召回（RAG Citations）」抽屉**，直观展示命中的工作流/图鉴卡/历史好图缩略图与 RRF 得分。
  4. **RAG 离线评测集（Eval CLI）**：内置 30 条真实模糊生图查询基准集，输出纯关键词 vs 纯向量 vs Hybrid RRF 的 `Recall@5` / `MRR` 对比报告。

---

### M4：多模态看图自检（VLM Critique）与画布视觉交互（网格挑图 & 局部重绘）

- **核心目标**：让 Agent 真正具备视觉审美反馈能力，并补齐网页端「多图挑选」与「指哪改哪」的交互闭环。
- **关键交付**：
  1. **VLM 审图闭环与滑动窗口图像 Token 淘汰器**：
     - 支持用户拖入参考图对话（若当前为纯文本 DeepSeek 模型，可配置自动调用 Gemini 视觉子代理提取画面结构描述，或直接切 Gemini 多模态主模型）；
     - 成图产出后按需生成 `≤ 1024px` 轻量 WebP 注入模型视觉上下文（文本侧保留真实物理路径与原始分辨率），支持开启「自动审图微调（上限 2 次重试）」；
     - **滑动窗口视觉 GC**：发往 LLM 的历史上下文中仅保留最近 $K=2$ 轮的图像二进制块，旧轮次图像自动折叠为纯文本 Sidecar 摘要；长会话摘要压缩时同步递增 `conversations.context_epoch` 联动 `SkillReadGate`。
  2. **X/Y 批次挑图网格（Batch Grid Picker）**：对 `comfyui_run_batch` 产出的多图渲染并排对比矩阵，支持一键勾选某张图作为下一轮 `@引用底图`。
  3. **灯箱涂抹蒙版 & 红框批注编辑器**：在成图灯箱内直接用画笔涂抹重绘区或画红框写修改意见，前端合成并上传 `baseImage` + `maskImage` + 归一化 `bbox`，Agent 自动匹配局部重绘（Inpaint）工作流执行。

---

### M5：多工作流接力编排、个人画师记忆自进化与队列工程化收口

- **核心目标**：从「单次生图助手」进化为「能自主跑完多阶段创作流、越用越懂你审美偏好的专属画室」。
- **关键交付**：
  1. **`Draft → Pick → Refine/Upscale` 多阶段接力编排**：支持一句话触发「先快速抽 4 张小样 → VLM 初筛或停下请用户点选 → 自动提取选中图 Sidecar 衔接高清修复/超分工作流」。
  2. **记忆自进化闭环**：
     - 调参踩坑经验经用户确认后写回 `<id>.skill.md` 并自动触发 `rag_chunks` 增量重索引；
     - 满意的原创角色（OC）一键写入个人素材库（`personal`）+ PG 多模态向量表，跨会话指名即可调出角色参考图与固定外观 Tag 保持角色一致性。
  3. **生产级任务队列与运维加固**：基于 PostgreSQL 原生队列（如 `pg-boss`，免额外部署 Redis；或可选 `BullMQ`）统一调度异步 Embedding 批任务、多并发出图排队与优雅停机（`SIGTERM` 等待在途收图落库完成）。

---

## 五、全局工程红线

1. **绝不重造 `@cwb/core` 已有能力**：工作流解析、变量替换、ComfyUI 启停、云端 302 安全下载、Sidecar 读写一律调用 `agent-comfyui-workbench-core`。
2. **零模型名硬编码 & 零密钥外泄**：所有 LLM / Embedding 模型 ID 均配置化并支持前端动态选择；任何 HTTP/SSE 接口、日志与数据库导出均严禁回传明文 API Key。
3. **文件路径安全守卫**：前端请求本机生成产物图片时，后端媒体网关必须经 `driver.assets.isAuthorizedPath(filePath)` 校验白名单根路径，严防任意文件读取漏洞。
4. **模块体积与边界自律**：延续 `workbench` 传统，单文件控制在 ~400–500 行以内，前后端共享类型严格收口在 `packages/shared`，杜绝循环依赖。
