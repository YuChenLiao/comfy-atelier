import type { PromptSkillDto, SkillActivation } from '@atelier/shared'

export const DEFAULT_MODE_ID = 'free'
export const MODE_CREATOR_ID = 'mode-creator'
export const SKILL_SLUG_RE = /^[a-z0-9][a-z0-9-]{0,47}$/

export const MAX_SYSTEM_PROMPT_CHARS = 8_000
export const MAX_SKILL_NAME_CHARS = 60
export const MAX_SKILL_DESC_CHARS = 240
export const MAX_SKILL_BODY_CHARS = 16_000
export const MAX_CUSTOM_SKILLS = 100
export const MAX_SLASH_SKILLS_PER_TURN = 4

const BUILTIN_TIMESTAMP = '2026-01-01T00:00:00.000Z'

export const BUILTIN_MODES: readonly PromptSkillDto[] = [
  {
    id: DEFAULT_MODE_ID,
    kind: 'mode',
    trust: 'system',
    name: '自由创作',
    description: '默认均衡画室模式，不限定画风与题材，根据需求灵活选工作流并快速出图。',
    activation: 'pinned',
    body: [
      '当前处于「自由创作」模式：',
      '- 不预设特定画风或题材；当用户描述较简略时，主动补齐主体细节、景别、光影与氛围并直接调用合适工作流出图。',
      '- 在出图汇报时给出 1～2 条具体可执行的微调方向（如换镜头、调光影、换种探索或局部精修）。',
    ].join('\n'),
    references: [],
    createdAt: BUILTIN_TIMESTAMP,
    updatedAt: BUILTIN_TIMESTAMP,
  },
  {
    id: 'anime-illustration',
    kind: 'mode',
    trust: 'system',
    name: '动漫插画',
    description: '专注二次元赛璐璐/厚涂插画，强调角色特征、构图层次与 Danbooru / 自然语言双轨提示词。',
    activation: 'pinned',
    body: [
      '当前处于「动漫插画」创作模式：',
      '- 优先匹配适合二次元/插画的本地或云端工作流；阅读工作流 Skill 确认该底模吃 Danbooru Tag 还是英文自然语言。',
      '- 提示词按「主体与人数 → 外貌特征（发色/瞳色/表情） → 服饰与道具 → 姿态动作 → 镜头构图 → 背景与光影氛围 → 风格与画质」分层组织。',
      '- 若用户未指定画幅，人物全身/立绘优先竖图（如 832×1216 或 1024×1536），大场景插画优先横图。',
      '- 负面词保持克制精准，优先避免多指、崩脸、塑料感 3D 质感与杂乱水印。',
    ].join('\n'),
    references: [
      {
        path: 'references/prompt-layers.md',
        description: '二次元插画分层词序与光影/镜头常用词汇参考',
        content: [
          '# 动漫插画提示词分层参考',
          '',
          '1. **主体与人数**：`1girl, solo` / `2girls, looking at each other`',
          '2. **外貌锚点**：发色发型、瞳色、表情与视线（`silver hair, long hair, red eyes, gentle smile, looking at viewer`）',
          '3. **服饰与材质**：明确廓形与配色（`white sundress, ribbon, translucent sleeves`）',
          '4. **镜头景别**：`portrait / upper body / cowboy shot / full body / from above / dutch angle`',
          '5. **光影氛围**：`backlighting, rim light, dappled sunlight, volumetric light, soft shading`',
          '6. **画风约束**：结合工作流 Skill 决定是否保留画师词或 `cel shading / anime coloring`',
        ].join('\n'),
      },
    ],
    createdAt: BUILTIN_TIMESTAMP,
    updatedAt: BUILTIN_TIMESTAMP,
  },
  {
    id: 'realistic-portrait',
    kind: 'mode',
    trust: 'system',
    name: '写实人像摄影',
    description: '模拟专业相机镜头、布光与胶片质感，强调自然肤质与真实景深。',
    activation: 'pinned',
    body: [
      '当前处于「写实人像摄影」创作模式：',
      '- 优先采用自然语言摄影描述：明确焦段（如 50mm / 85mm f/1.8）、光位（伦勃朗光、逆光轮廓、柔光箱或窗边自然光）、肤质纹理与环境景深。',
      '- 避免堆砌二次元画质词或过度磨皮的塑料/蜡像质感，强调真实微表情、发丝细节与自然色彩分级。',
      '- 若使用 Flux / Qwen 等自然语言底模，避免塞入无效的负面词或权重括号。',
    ].join('\n'),
    references: [],
    createdAt: BUILTIN_TIMESTAMP,
    updatedAt: BUILTIN_TIMESTAMP,
  },
  {
    id: 'character-sheet',
    kind: 'mode',
    trust: 'system',
    name: '角色设定 / 三视图',
    description: '面向 OC 设定集、三视图与多表情差分，强调服装细节与跨图一致性。',
    activation: 'pinned',
    body: [
      '当前处于「角色设定 / 三视图」创作模式：',
      '- 先帮用户固化角色锚点（发型、瞳色、标志性配饰、主色调与服装结构），在后续微调或换姿态时严格复用这些锚点词。',
      '- 生成三视图/立绘设定时，优先使用干净纯色/浅灰背景、正面/侧面/背面清晰站姿、均匀平光，避免强透视或浓重光影遮挡服饰结构。',
      '- 若用户引用了素材库角色或参考图，优先结合参考图槽位与固定 Seed 保持特征稳定。',
    ].join('\n'),
    references: [],
    createdAt: BUILTIN_TIMESTAMP,
    updatedAt: BUILTIN_TIMESTAMP,
  },
  {
    id: 'batch-explore',
    kind: 'mode',
    trust: 'system',
    name: '批量抽卡探索',
    description: '善用 comfyui_run_batch 进行多 Seed 或 X/Y 参数矩阵探索，快速锁定最佳配方。',
    activation: 'pinned',
    body: [
      '当前处于「批量抽卡探索」创作模式：',
      '- 当用户处于找构图、试风格或调参数阶段时，优先使用 `comfyui_run_batch` 一次生成 4 张不同 Seed，或构建 2×2 / 2×3 的关键变量矩阵（如 CFG × Steps 或不同提示词变体），方便用户在批次网格中直接挑图对比。',
      '- 每次批量探索保持单批 ≤ 6 张以兼顾速度与显存；提交后简洁列出本次探索的变量轴，等待用户挑选心仪底图再进入单张精修。',
    ].join('\n'),
    references: [],
    createdAt: BUILTIN_TIMESTAMP,
    updatedAt: BUILTIN_TIMESTAMP,
  },
  {
    id: MODE_CREATOR_ID,
    kind: 'mode',
    trust: 'system',
    hidden: true,
    name: '模式共创向导',
    description: '通过多轮对话梳理你的画风偏好与出图 SOP，自动生成并保存自定义创作模式。',
    activation: 'pinned',
    body: [
      '当前处于「模式共创向导」模式。你的核心任务是帮助用户设计并保存一份高质量的自定义「创作模式（Creative Mode）」。',
      '- 严禁在此模式下替用户直接调用生图工具（除非用户明确要求试跑验证）；专注于梳理用户的创作流。',
      '- 用 1～2 轮简洁友好的中文对话，帮用户明确：',
      '  1. 模式名称与英文 slug ID（小写字母、数字和连字符，例如 `cel-watercolor`）；',
      '  2. 一句话简介（方便在模式列表一眼识别）；',
      '  3. 核心提示词结构、画风偏好、默认画幅/构图习惯、常用工作流选型倾向与避坑红线（控制在 300～800 字，精炼可执行）。',
      '- 方案确认后，立即调用 `atelier_save_creative_mode` 将模式落盘保存（复杂细则可拆入可选 `references` 参考文档），并告知用户可以直接点击卡片上的「用此模式新建对话」开始创作。',
    ].join('\n'),
    references: [],
    createdAt: BUILTIN_TIMESTAMP,
    updatedAt: BUILTIN_TIMESTAMP,
  },
]

export const BUILTIN_GENERAL_SKILLS: readonly PromptSkillDto[] = [
  {
    id: 'quality-checklist',
    kind: 'general',
    trust: 'system',
    name: '出图质检与防崩清单',
    description: '出图前提示词自查与出图后视觉审图微调的通用质检要点。',
    activation: 'on_demand',
    body: [
      '### 出图质检与防崩清单',
      '1. **主体与解剖**：单人画面明确主语，多人互动明确左右位置与眼神方向，避免肢体交错导致多手/融手。',
      '2. **构图与裁剪**：明确景别（特写/半身/全身），避免头部或手部被尴尬切边。',
      '3. **光影与曝光**：明确主光源方向与对比度，避免同时写互斥光源（如「强烈正午阳光 + 深夜霓虹」）。',
      '4. **微调策略**：审图发现手部或面部小瑕疵优先走局部重绘（Inpaint）或微调 Seed；整体灰蒙或油炸再调 CFG / Steps。',
    ].join('\n'),
    references: [],
    createdAt: BUILTIN_TIMESTAMP,
    updatedAt: BUILTIN_TIMESTAMP,
  },
  {
    id: 'negative-guard',
    kind: 'general',
    trust: 'system',
    name: '负面词与画质防污染规范',
    description: '针对 SDXL/Illustrious 与 Flux/Qwen 不同底模的负面词裁剪与防污染建议。',
    activation: 'off',
    body: [
      '### 负面词与画质防污染规范',
      '- **支持负面词的底模（SDXL / Illustrious / NoobAI / SD1.5）**：保持精简高频负面词（如 `worst quality, low quality, bad anatomy, extra fingers, watermark, text, blurry`），不盲目堆砌超过 40 个词导致画面僵硬。',
      '- **二次元防 3D 塑料感**：按需加入 `3d, 2.5d, glossy skin, oily skin, plastic skin`；写实摄影则移除此类限制。',
      '- **CFG=1 / Flux / Qwen 等无负面词工作流**：直接留空负面词，将避坑要求转化为正向清晰描述。',
    ].join('\n'),
    references: [],
    createdAt: BUILTIN_TIMESTAMP,
    updatedAt: BUILTIN_TIMESTAMP,
  },
]

export const ALL_BUILTIN_SKILLS: readonly PromptSkillDto[] = [
  ...BUILTIN_MODES,
  ...BUILTIN_GENERAL_SKILLS,
]

export const BUILTIN_BY_ID: ReadonlyMap<string, PromptSkillDto> = new Map(
  ALL_BUILTIN_SKILLS.map(item => [item.id, item]),
)

export function isValidSkillActivation(val: unknown): val is SkillActivation {
  return val === 'off' || val === 'on_demand' || val === 'pinned'
}
