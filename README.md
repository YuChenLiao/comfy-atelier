# Comfy Atelier

[![License: MITNC-1.0](https://img.shields.io/badge/License-MITNC--1.0-blue.svg)](LICENSE)
[![Node.js >= 22](https://img.shields.io/badge/Node.js-%3E%3D22-339933.svg)](package.json)

基于 [`agent-comfyui-workbench-core`](https://github.com/YuChenLiao/dsh-comfyui-workbench) 构建的**对话驱动多模态 ComfyUI 创作画室**。采用 **React 19 + Vite 8 + TailwindCSS v4 + NestJS 12 (Native ESM) + Drizzle ORM + PGlite / PostgreSQL (`pgvector` + `pg_trgm`)** 全栈架构，支持零 Docker 一键启动。

---

## 核心特性

- **多模态对话与全链路生图编排**：支持图片 / 视频 / 音频附件拖放与粘贴，按需单调挂载工具，支持本机 ComfyUI 直连、RunningHub 与自定义云端算力免重启热切换。
- **零轮询常驻 SSE + 后台出图自动跟进**：通过会话级常驻 SSE 实时推送生图步数与潜空间预览帧，支持「静默 / 仅成功 / 成功与失败」后台自动点评，以及两阶段自动审图（Stage 1 程序化废图短路 + Stage 2 VLM 精评）。
- **批次抽卡与精修工作台**：
  - X/Y 批次挑图网格（`BatchGridCard`）、双图并排/拉杆 A/B 分屏对比；
  - Lightbox 局部重绘蒙版画布（滚轮缩放、空格/中键平移、涂抹/框选/反选）；
  - 零 Token 直跑调参表单（含 `mask` 槽位上传、快捷预设与 `Ctrl+↑/↓` 提示词权重调整）；
  - 资产库瀑布流、回收站、批量收藏与流式 ZIP 导出（支持 Fail-Close 剥离 Prompt / Workflow / EXIF 元数据）。
- **混合 RAG 知识库与四层提示词体系**：内置本地 ONNX / 远程 Embedding 向量检索 + `pg_trgm` 混合 RRF 召回；支持「底层原则 → 系统提示词 → 通用技能 `/skill` → 创作模式」四层组装与 `SKILL.md` 导入导出。
- **一线 Agent 协同与可观测性**：
  - **Layer A 权限与预算护栏**：`expensive_only / auto / strict` 三档审批、`Allow / Ask / Deny` 规则、单次批量张数与云端次数硬上限、结构化问答与审批卡片；
  - **键盘流效率**：输入框 `@` 统一提及资产/素材/工作流、`Ctrl+K` 全局命令面板；
  - **可观测与长对话控制**：产物血缘时间条（草图 → 重绘 → 放大）、Prompt Cache 命中率与成本仪表盘、上下文构成透视与自动结构化压缩、Mid-turn Steering 排队插话与后台桌面完成提醒。

---

## 系统架构

```mermaid
flowchart LR
  subgraph Web["apps/web (React 19 + Vite 8 + Tailwind v4)"]
    UI["Chat / Lightbox / MaskEditor / Panels"]
  end

  subgraph Server["apps/server (NestJS 12 + Drizzle + Native ESM)"]
    HTTP["HTTP / SSE / Static Web Hosting"]
    Agent["AgentLoop + Permissions + TurnLock + Jobs"]
    Core["@cwb/core (Local / RunningHub / Cloud)"]
    RAG["Hybrid RAG (ONNX / pgvector / pg_trgm)"]
    LLM["DeepSeek (OpenAI-compat) / Gemini"]
  end

  subgraph Data["PostgreSQL / PGlite WASM"]
    DB[("conversations / messages / runs / assets / materials / rag")]
  end

  UI -- "Same-origin HTTP + SSE" --> HTTP
  HTTP --> Agent
  Agent --> LLM
  Agent --> Core
  Agent --> RAG
  Agent --> DB
```

### Monorepo 结构

```text
comfy-atelier/
├── packages/shared/   # 纯 TypeScript 跨端契约（DTO、SSE 事件、权限与分析类型）
├── apps/server/       # NestJS 12 后端、@cwb/core 集成、PGlite/PG 存储与生产静态托管
├── apps/web/          # React 19 + Vite 8 前端工作台（按业务域划分 features/）
├── doc/               # 里程碑设计方案、架构流转图与 M1–M7 问题复盘手册
└── scripts/           # DAG 零环架构门禁与 Git Hook 安装脚本
```

---

## 快速启动（零 Docker）

环境要求：**Node.js >= 22**、`pnpm`。

### 方式一：生产模式一键运行（推荐）

```bash
git clone https://github.com/YuChenLiao/comfy-atelier.git
cd comfy-atelier
pnpm install
pnpm build && pnpm start
```

启动后浏览器直接访问 **`http://127.0.0.1:3300`**（后端自动同源托管编译后的前端产物 `apps/web/dist`）。

### 方式二：开发模式（热重载）

```bash
pnpm install
pnpm dev
```

- 前端开发服务：`http://127.0.0.1:5173`（自动代理 `/api` 至后端）
- 后端 API 服务：`http://127.0.0.1:3300`

### 首次配置

1. 默认使用内嵌 **PGlite**（PostgreSQL WASM + `pgvector` + `pg_trgm`，数据落盘于 `./data/pgdata`），无需安装数据库。
2. 打开页面后点击左下角 **「模型与环境设置」**（或复制 `.env.example` 为 `.env`）：
   - **DeepSeek / OpenAI 兼容端点**：填写 API Key 与 Base URL（支持官方 DeepSeek、OpenRouter、硅基流动等），点击「拉取模型」选择；
   - **Gemini**：填写 API Key 后点击 **「拉取模型」** 自动发现当前密钥支持的模型（不写死内部模型名）。
3. 本机 ComfyUI（默认 `http://127.0.0.1:8188`）或云端算力（RunningHub / 自定义 ComfyUI）可在右侧 **「运行配置」** 面板中一键检测、启动与热切换。

### 切换外部 PostgreSQL 17 + `pgvector`（可选）

```bash
pnpm db:up
# 在根目录 .env 中填入：
# DATABASE_URL=postgresql://atelier:atelier_dev_password@127.0.0.1:5432/comfy_atelier
```

---

## 安全边界与环境变量

- 服务端默认仅绑定回环地址 `127.0.0.1`，拒绝非回环 `Host` 头（防 DNS Rebinding）及非同源且不在 `ATELIER_ALLOWED_ORIGINS` 白名单内的浏览器 `Origin`。
- 所有本地媒体访问严格校验 `realpath` 授权目录；附件上传通过字节魔数校验并签发服务端 `uploadId`，绝不信任客户端路径。
- 更换模型/云端 Base URL 时强制同时提交新 API Key，防止已保存密钥泄露到未绑定地址。
- 生产托管开关：默认检测到 `apps/web/dist/index.html` 即自动托管，可通过 `ATELIER_SERVE_WEB=0` 关闭或 `ATELIER_WEB_DIST` 指定自定义目录。

完整环境变量说明见 [.env.example](.env.example)。

---

## 常用命令

```bash
pnpm dev           # 构建 shared 并同时启动 server（热重载）与 web（Vite HMR）
pnpm build         # 依次构建 shared → server → web
pnpm start         # 启动生产服务（同源托管 apps/web/dist 于 http://127.0.0.1:3300）
pnpm lint          # ESLint 模块边界与单文件体积门禁
pnpm dag           # 全仓零环依赖架构门禁
pnpm typecheck     # 全仓 TypeScript 严格类型校验
pnpm test          # 服务端 E2E/单测 + 前端 Vitest/Node 单测
pnpm check         # 完整质量门禁（build:shared → lint → dag → typecheck → test → build）
pnpm hooks:install # 启用本地 .githooks（pre-commit / pre-push）
```

---

## 相关文档

- 架构边界与协作规范：[AGENTS.md](AGENTS.md)
- 长期架构与路线图：[doc/roadmap-m1-m5.md](doc/roadmap-m1-m5.md)
- 调度与状态流转图：[doc/diagrams/README.md](doc/diagrams/README.md)
- M1–M7 全周期 P0/P1 问题复盘：[doc/postmortem-p0-p1.md](doc/postmortem-p0-p1.md)

---

## 许可证

本项目采用 **MIT + NO CLAUDE License (MITNC-1.0)** 开源，详见 [LICENSE](LICENSE)。
