# M4-C 执行计划：灯箱局部重绘蒙版 & 红框区域批注画布

> 本文档记录 M4-C 的端到端架构、安全校验边界、矢量画布内存策略与验收标准。

---

## 一、核心设计

1. **零数据库 Schema 迁移的共享契约（`packages/shared/src/messages.ts`）**
   - `messages.parts` 已为 JSONB `MessagePart[]`，新增 `NormalizedBBox`、`RegionEditMode`（`'inpaint' | 'annotate' | 'both'`）、`RegionEditPart` 与 `ChatRequestInput.regionEdits`（上限 4 项）。
   - `annotate` 纯红框模式省略 `maskUploadId`（不上传全黑废蒙版）；`inpaint` / `both` 模式导出与原图同分辨率的不透明黑白 PNG（**白色=重绘区域、黑色=保留区域**）+ `<= 1024px` 半透明红叠图预览 `annotated.png`。
2. **后端 P0 安全边界与多模态注入**
   - `chat-request.ts`：显式拒绝 `path`/`basePath`/`maskPath`/`annotatedPath` 路径字段；强制单基图定位符（`baseAssetId`/`basePromptId`/`baseUploadId` 三选一）与 `mode`/`maskUploadId`/`bboxes` 一致性校验；清理 `bbox.note` 换行与控制字符；空消息检查纳入 `regionEdits`。
   - `turn-input-resolver.ts`：校验所有上传凭证为 `image/*` 且 `maskPath` 经 `sharp` 解码；`basePromptId` 先校验 `runStatus.artifacts[idx]` 严防越界，再精确反查 `assets.listAllByPromptId` 拦截回收站/非图资产并补全 `assetId`；对 EXIF `orientation ∈ [5..8]` 自动互换自然宽高。
   - `agent-prompts.ts` / `turn-media-prep.ts` / `context-compactor.ts` / `tool-loader.ts` / `llm.types.ts`：三路径授权脱敏；仅内联 `annotatedPath`（不浪费 Token 发原始黑白蒙版）；计入滑窗压缩回收权重；带 `assetId` 自动挂载 `asset_inspect`；DeepSeek 与 Gemini 共用 `formatRegionEditPrompt`（同时输出归一化与像素坐标）。
3. **前端矢量画布与灯箱防误触（`MaskEditorCanvas.tsx` + `mask-canvas-utils.ts`）**
   - 采用**归一化 `[0..1]` 矢量命令栈**（支持 `Ctrl+Z` / `Ctrl+Shift+Z` 100 步 Undo/Redo，彻底避免 4K 位图 OOM），工作画布限幅 `<= 1024px`，覆盖率在 `<= 256px` 离屏画布计算，确认时按需离屏导出并立即清零画布释放显存。
   - `invert` 作为矢量指令经 `globalCompositeOperation = 'xor'` 仅作用于蒙版层（空蒙版禁用、不干扰红框），反选后继续画笔涂抹/擦除完全符合直觉；支持一键「红框转蒙版」。
   - `ArtifactLightbox` 进入编辑态后禁用遮罩点击关闭、`Escape` 仅退出编辑态、禁用并隐藏 `batchNav` 左右切图、`key={filePath}` 防止切图串状态。
   - 同步补齐 M4-A/B 复审留下的 2 条微小 P2（`CritiqueResultCard` `metrics` 有限数校验、`useBatchRunStatuses` `sseConnected` 下显式推进状态即时合入）。

---

## 二、验收标准

- `apps/server/test/region-edit.test.ts`、`apps/web/src/features/runs/mask-canvas-utils.test.ts`、`apps/web/src/features/runs/MaskEditorCanvas.test.tsx` 全绿。
- `pnpm check` 全绿（0 ESLint 错误/警告、全量 TypeScript、Server + Web 全部单测与生产构建通过）。
