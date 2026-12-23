import { QueryClient } from '@tanstack/react-query'
import { create } from 'zustand'

export type CacheDomain = 'materials' | 'workflows' | 'rag' | 'compute' | 'models' | 'workbench'

export const QUERY_KEYS: Record<CacheDomain, readonly [CacheDomain]> = {
  materials: ['materials'],
  workflows: ['workflows'],
  rag: ['rag'],
  compute: ['compute'],
  models: ['models'],
  workbench: ['workbench'],
}

export const appQueryClient = new QueryClient({
  defaultOptions: {
    queries: {
      retry: false,
      refetchOnWindowFocus: false,
      staleTime: 10_000,
    },
  },
})

type DomainVersionMap = Record<CacheDomain, number>

const INITIAL_VERSIONS: DomainVersionMap = {
  materials: 0,
  workflows: 0,
  rag: 0,
  compute: 0,
  models: 0,
  workbench: 0,
}

interface DomainVersionStore {
  versions: DomainVersionMap
  bump: (domains: readonly CacheDomain[]) => void
  reset: () => void
}

const useDomainVersionStore = create<DomainVersionStore>(set => ({
  versions: { ...INITIAL_VERSIONS },
  bump: domains => {
    if (domains.length === 0) return
    set(state => {
      const next = { ...state.versions }
      for (const domain of domains) next[domain] += 1
      return { versions: next }
    })
  },
  reset: () => set({ versions: { ...INITIAL_VERSIONS } }),
}))

export function useDomainVersion(domain: CacheDomain): number {
  return useDomainVersionStore(state => state.versions[domain])
}

export function invalidateDomains(...domains: CacheDomain[]): void {
  if (domains.length === 0) return
  useDomainVersionStore.getState().bump(domains)
  for (const domain of domains) {
    void appQueryClient.invalidateQueries({ queryKey: QUERY_KEYS[domain] })
  }
}

export function resetDomainVersions(): void {
  useDomainVersionStore.getState().reset()
  appQueryClient.clear()
}
