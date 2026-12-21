import type { CloudProfileDto, CloudProviderId } from '@atelier/shared'

export interface CloudProviderPreset {
  label: string
  name: string
  endpoint: string
  apiPrefix: string
  authHeader: string
  authScheme: string
  wsTokenParam: string
  apiKeyEnv: string
}

export const CLOUD_PRESETS: Record<CloudProviderId, CloudProviderPreset> = {
  'comfy-cloud': {
    label: 'Comfy Cloud',
    name: 'Comfy Cloud',
    endpoint: 'https://cloud.comfy.org',
    apiPrefix: '/api',
    authHeader: 'X-API-Key',
    authScheme: '',
    wsTokenParam: 'token',
    apiKeyEnv: 'COMFY_CLOUD_API_KEY',
  },
  runninghub: {
    label: 'RunningHub',
    name: 'RunningHub',
    endpoint: 'https://www.runninghub.cn',
    apiPrefix: '',
    authHeader: 'Authorization',
    authScheme: 'Bearer',
    wsTokenParam: '',
    apiKeyEnv: 'RUNNINGHUB_API_KEY',
  },
  'custom-comfy': {
    label: '自定义云端 / 反代',
    name: 'Custom Cloud GPU',
    endpoint: 'https://',
    apiPrefix: '',
    authHeader: 'Authorization',
    authScheme: 'Bearer',
    wsTokenParam: 'token',
    apiKeyEnv: 'CWB_CLOUD_API_KEY',
  },
}

export function providerLabel(provider: string): string {
  if (provider === 'comfy-cloud') return 'Comfy Cloud'
  if (provider === 'runninghub') return 'RunningHub'
  if (provider === 'custom-comfy') return '自定义反代'
  return provider || '云端'
}

export function authSummaryLabel(profile: CloudProfileDto): string {
  if (profile.authMode === 'env' && profile.apiKeyEnv) {
    return profile.hasApiKey
      ? `环境变量 ${profile.apiKeyEnv}（已就绪）`
      : `环境变量 ${profile.apiKeyEnv}（未设置）`
  }
  if (profile.authMode === 'inline') {
    return `内联 Key（${profile.apiKeyMasked || '****'}）`
  }
  return '无鉴权'
}
