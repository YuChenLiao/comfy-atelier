# Comfy Atelier

基于 `agent-comfyui-workbench-core` 构建的对话驱动多模态生图画室，采用 **React 19 + Vite 8 + TailwindCSS v4 + NestJS 12 (Native ESM) + Drizzle ORM + PGlite/PostgreSQL (`pgvector` + `pg_trgm`)** 全栈架构。

## 文档

- 长期架构与 M1→M5 路线图：[doc/roadmap-m1-m5.md](doc/roadmap-m1-m5.md)
- M1 执行计划：[doc/m1-execution-plan.md](doc/m1-execution-plan.md)
- 调度与状态流转图（大字版）：[doc/diagrams/README.md](doc/diagrams/README.md)

## 快速启动（零 Docker）

```powershell
cd D:\dsh\comfy-atelier
pnpm install
pnpm dev
```

- 前端画室：`http://127.0.0.1:5173`
- 后端 API：`http://127.0.0.1:3300`
- 默认仅绑定本机回环地址，并拒绝不在 `ATELIER_ALLOWED_ORIGINS` 内的浏览器来源
- 默认数据库：内嵌 **PGlite**（真 PostgreSQL WASM + `pgvector` + `pg_trgm`，落盘于 `./data/pgdata`）
- 首次启动后点击左下角 **「模型与环境设置」** 填入 DeepSeek 或 Gemini API Key（也可复制 `.env.example` 为 `.env` 配置）。

## 切换外部 PostgreSQL 17 + `pgvector`（可选）

```powershell
pnpm db:up
# 在 .env 中填入：
# DATABASE_URL=postgresql://atelier:atelier_dev_password@127.0.0.1:5432/comfy_atelier
```

## 常用命令

- `pnpm dev`：先构建 `@atelier/shared`，再同时启动 `server`（热重载）与 `web`（Vite HMR）
- `pnpm build`：依次构建 `shared`、`server` 与 `web`
- `pnpm typecheck`：先构建 `@atelier/shared`，再执行全仓 TypeScript 严格类型校验
- `pnpm test`：先构建 `@atelier/shared`，再运行服务端与前端全量回归测试
- `pnpm check`：执行完整验收门禁（构建 `shared` → `lint` → `typecheck` → `test` → `build`）
- `pnpm hooks:install`：启用本地 `.githooks`（`pre-commit` 自动执行 `lint` + `typecheck`）
