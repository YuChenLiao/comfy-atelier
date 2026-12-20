# M4-A 执行计划：两阶段自动审图（程序预检 + 多模态 VLM 精评）

> 本文档记录 M4-A 的架构设计、两阶段审图管道、多模态适配器对齐、可选自动重试安全围栏与验收标准。  
> M4 后续拆分为 **M4-B（批量出图挑图网格）** 与 **M4-C（Lightbox 局部重绘蒙版画布）**。

---

## 一、核心目标

1. **Stage 1 确定性程序预检（零 Token、`sharp` 驱动）**
   - 直接复用仓库已锁定的 `sharp` 原生模块（内置 Windows x64 prebuilt），计算分辨率、宽高比偏差、信息熵 `entropy`、拉普拉斯梯度锐度 `sharpness`、均值亮度 `meanLuminance`、对比度标准差 `contrastStd`、高光/暗部裁切比、HSV 过饱和比例（CFG Fried）。
   - 对全黑废图（VAE NaN）、纯白过曝、单色白板或损坏图片自动触发 `verdict: 'fail'` 与 `shortCircuited: true`，**0 Token 拦截**，不消耗 VLM 额度。
   - 预留 `ProgrammaticIqaPlugin` 可插拔钩子，便于后续扩展 ONNX Aesthetic / BRISQUE / FaceQA 等开源审图模型。
2. **Stage 2 多模态 VLM 精评（`atelier_critique_image`）**
   - 仅接受服务端授权的 `assetId` / `promptId` / `uploadId`（严禁裸 `filePath`），经 `sharp` 预缩放为 `<= 1024px` WebP 后喂给 VLM。
   - 优先使用当前会话选定模型（支持 **DeepSeek 4.1 / OpenAI 兼容 `image_url`** 与 **Gemini 原生 `inlineData`**）；若 OpenAI 兼容端点返回 HTTP 400/422（不支持多模态），自动回退到已配置的 Gemini Key，否则优雅降级返回 Stage 1 报告与 `degradedReason`。
   - 结合 Stage 1 客观指标与任务提示词/参数，输出严格 JSON 结构的 `overallScore (1-10)`、`summary`、`defects[]` 与 `suggestedTweaks[]`。
3. **多模态主对话适配器对齐**
   - `DeepSeekAdapter` 支持在 OpenAI 兼容 `messages` 中注入预缩放 `<= 1024px` WebP 的 `image_url` 多模态分片，支持 4 路相邻用户消息合并与 `compactedMessageIds` 滑动窗口剥离旧图；遇到不支持 `image_url` 的纯文本模型返回 HTTP 400/422 时，缓存该模型为纯文本并自动重试一次，避免对话中断。
   - `GeminiAdapter` 复用统一预缩放 `inlineImageMap`，不再重复读取无压缩大图。
4. **Agent 集成与安全自愈重试（Opt-In）**
   - `atelier_critique_image` 纳入 `BASE_TOOL_NAMES`（新会话 8 个核心工具，`atelier_enable_tools` 固定第 8 位）与 `REACTIVE_ALLOWED_TOOLS`。
   - 当 `compactBeforeSeq` 水位推进时同步自增 `conversations.context_epoch`。
   - 新增默认关闭的 `autoCritiqueRetry` 设置项：开启后，后台出图触发的 Reactive 回合允许在**先调用 `atelier_critique_image`** 的前提下，最多提交 1 次 `comfyui_run` / `comfyui_rerun` 微调重跑；同一会话硬上限 2 次，下一次用户输入自动重置；`comfyui_run_batch` 与 `atelier_enable_tools` 永久禁止。
5. **前端 UI**
   - `ChatTimeline` 内嵌折叠式 `CritiqueResultCard`（默认折叠展示 `视觉审图` + Stage 1 徽章 + VLM 评分 + 耗时，展开查看指标、告警、缺陷与参数微调建议）。
   - `SettingsModal` 新增「出图异常时自动审图并微调重跑（最多 2 次）」开关，当「后台出图完成后自动汇报」关闭时自动禁用并提示依赖关系。

---

## 二、模块清单

| 层级 | 文件 | 职责 |
|---|---|---|
| Shared | `packages/shared/src/critique.ts` | 纯 TS 审图结果、指标、告警与 VLM 报告 DTO |
| Shared | `packages/shared/src/models.ts` | `PublicSettings` / `UpdateSettingsInput` 新增 `autoCritiqueRetry` |
| Server | `apps/server/src/vision/image-preprocessor.ts` | `<= 1024px` WebP 无状态预缩放 + 64 条 LRU 缓存 |
| Server | `apps/server/src/vision/programmatic-analyzer.ts` | Stage 1 确定性程序预检 + `ProgrammaticIqaPlugin` 钩子 |
| Server | `apps/server/src/vision/vlm-critique.service.ts` | 授权目标解析 + Stage 1 短路 + Stage 2 双协议 VLM 与自动降级 |
| Server | `apps/server/src/vision/vision.module.ts` | `@Global() VisionModule` 注册 |
| Server | `apps/server/src/agent/critique-tool.ts` | `atelier_critique_image` 原生工具（严格 `additionalProperties: false`） |
| Server | `apps/server/src/agent/reactive-retry.ts` | `ReactiveRetryTracker`（上限 2 次）与 Reactive 工具门禁解析器 |
| Server | `apps/server/src/agent/turn-media-prep.ts` | 历史用户图片异步预缩放映射构建（最多 8 张） |
| Server | `apps/server/src/llm/deepseek.adapter.ts` | OpenAI 兼容 `image_url` 支持 + 400/422 缓存自动纯文本降级重试 |
| Server | `apps/server/src/llm/gemini.adapter.ts` | 优先消费预缩放 `inlineImageMap` |
| Web | `apps/web/src/features/chat/CritiqueResultCard.tsx` | 折叠式审图报告卡片（日/夜双主题） |
| Web | `apps/web/src/features/chat/ChatTimeline.tsx` | 接入 `CritiqueResultCard` 与 `视觉审图` 工具显示名 |
| Web | `apps/web/src/features/settings/SettingsModal.tsx` | `autoCritiqueRetry` 开关配置 |

---

## 三、验收与门禁

- `apps/server/test/vision-critique.test.ts`：覆盖纯黑/纯白 0-VLM 短路、高纹理图 Stage 1+2 全链路、宽高比偏差检测、OpenAI 400 回退 Gemini 与优雅降级、回收站/未授权路径拒绝、DeepSeek 400 自动纯文本降级与缓存、`autoCritiqueRetry` 先审后跑/单回合限 1 次/会话硬上限 2 次/禁止 batch/新用户回合重置、`context_epoch` 推进自增。
- `apps/web/src/features/chat/CritiqueResultCard.test.tsx`：覆盖折叠/展开交互、VLM 缺陷与调参建议、纯黑短路提示渲染。
- `pnpm check` 全绿（0 ESLint 错误、0 ESLint 警告、TypeScript 严格检查通过、Server + Web 全部测试通过、全量构建通过）。
