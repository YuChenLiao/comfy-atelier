export interface RunParamChip {
  label: string
  value: string
}

export interface ExtractedRunSummary {
  positivePrompt: string
  negativePrompt: string
  chips: RunParamChip[]
  extraParams: RunParamChip[]
  hasAny: boolean
}

export const RUN_PARAM_LABELS: Record<string, string> = {
  seed: 'Seed',
  noise_seed: 'Seed',
  random_seed: 'Seed',
  cfg: 'CFG',
  steps: '步数',
  sampler_name: '采样器',
  sampler: '采样器',
  scheduler: '调度器',
  denoise: '重绘幅',
  width: '宽',
  height: '高',
  prompt: '提示词',
  positive: '提示词',
  positive_prompt: '提示词',
  negative: '负向',
  negative_prompt: '负向',
  checkpoint: '底模',
  ckpt_name: '底模',
  workflow: '工作流',
}

const POSITIVE_KEYS = ['prompt', 'positive', 'positive_prompt', 'text', 'prompt_text', 'pos_prompt']
const NEGATIVE_KEYS = ['negative', 'negative_prompt', 'neg_prompt']
const SEED_KEYS = ['seed', 'noise_seed', 'random_seed']
const CHECKPOINT_KEYS = ['checkpoint', 'ckpt_name', 'model', 'unet_name', 'base_model']
const SAMPLER_KEYS = ['sampler', 'sampler_name']

const HANDLED_KEYS = new Set([
  ...POSITIVE_KEYS,
  ...NEGATIVE_KEYS,
  ...SEED_KEYS,
  ...CHECKPOINT_KEYS,
  ...SAMPLER_KEYS,
  'width',
  'height',
  'steps',
  'cfg',
  'scheduler',
  'denoise',
  'batch_size',
])

function pickFirstString(vars: Record<string, unknown>, keys: string[]): string {
  for (const key of keys) {
    const val = vars[key]
    if (typeof val === 'string' && val.trim() !== '') return val.trim()
  }
  return ''
}

function pickFirstScalar(vars: Record<string, unknown>, keys: string[]): string {
  for (const key of keys) {
    const val = vars[key]
    if (typeof val === 'number' && Number.isFinite(val)) return String(val)
    if (typeof val === 'string' && val.trim() !== '') return val.trim()
  }
  return ''
}

export function extractRunSummary(vars?: Record<string, unknown> | null): ExtractedRunSummary {
  if (!vars || typeof vars !== 'object') {
    return { positivePrompt: '', negativePrompt: '', chips: [], extraParams: [], hasAny: false }
  }

  const positivePrompt = pickFirstString(vars, POSITIVE_KEYS)
  const negativePrompt = pickFirstString(vars, NEGATIVE_KEYS)
  const chips: RunParamChip[] = []

  const w = pickFirstScalar(vars, ['width'])
  const h = pickFirstScalar(vars, ['height'])
  if (w && h) chips.push({ label: '尺寸', value: `${w}×${h}` })

  const seed = pickFirstScalar(vars, SEED_KEYS)
  if (seed) chips.push({ label: 'Seed', value: seed })

  const steps = pickFirstScalar(vars, ['steps'])
  if (steps) chips.push({ label: '步数', value: steps })

  const cfg = pickFirstScalar(vars, ['cfg'])
  if (cfg) chips.push({ label: 'CFG', value: cfg })

  const sampler = pickFirstString(vars, SAMPLER_KEYS)
  if (sampler) chips.push({ label: '采样器', value: sampler })

  const scheduler = pickFirstString(vars, ['scheduler'])
  if (scheduler) chips.push({ label: '调度器', value: scheduler })

  const denoise = pickFirstScalar(vars, ['denoise'])
  if (denoise) chips.push({ label: '重绘幅', value: denoise })

  const batchSize = pickFirstScalar(vars, ['batch_size'])
  if (batchSize) chips.push({ label: '批次', value: batchSize })

  const ckpt = pickFirstString(vars, CHECKPOINT_KEYS)
  if (ckpt) {
    const shortName = ckpt.split(/[\\/]/).pop() || ckpt
    chips.push({ label: '底模', value: shortName })
  }

  const extraParams: RunParamChip[] = []
  for (const [key, val] of Object.entries(vars)) {
    if (HANDLED_KEYS.has(key) || val === undefined || val === null) continue
    if (typeof val === 'string') {
      const clean = val.trim()
      if (!clean || clean.length > 160) continue
      extraParams.push({ label: key, value: clean })
    } else if (typeof val === 'number' || typeof val === 'boolean') {
      extraParams.push({ label: key, value: String(val) })
    }
  }

  const hasAny = Boolean(positivePrompt || negativePrompt || chips.length > 0 || extraParams.length > 0)
  return { positivePrompt, negativePrompt, chips, extraParams, hasAny }
}
