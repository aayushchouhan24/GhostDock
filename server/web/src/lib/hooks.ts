import { useSyncExternalStore } from 'react'
import { remote } from './remote'

export const useBrowserState = () => useSyncExternalStore(remote.subscribe, remote.getState)
export const useConnection = () => useSyncExternalStore(remote.subscribe, remote.getConnection)
export const useStats = () => useSyncExternalStore(remote.subscribe, remote.getStats)
export const useHasFrame = () => useSyncExternalStore(remote.subscribe, remote.getHasFrame)

export function useActiveTab() {
  return useBrowserState()?.tabs.find((tab) => tab.active) ?? null
}
