import { useActiveTab, useBrowserState, useStats } from '@/lib/hooks'

export function StatusBar() {
  const stats = useStats()
  const state = useBrowserState()
  const tab = useActiveTab()
  const viewport = state?.viewport
  const zoom = Math.round((tab?.zoom ?? 1) * 100)

  return (
    <footer className="tabular flex h-6 shrink-0 items-center gap-4 border-t px-3 font-mono text-[11px] text-muted-foreground">
      <span>{stats.fps} fps</span>
      <span>{stats.kbps} KB/s</span>
      {stats.rtt !== null && <span>{stats.rtt} ms</span>}
      <span className="ml-auto hidden sm:inline">{viewport ? `${viewport.width}×${viewport.height}${state?.settings.size ? ', fixed' : ''}` : ''}</span>
      {zoom !== 100 && <span>{zoom}%</span>}
      <span className="capitalize">{state?.game ? `Game ${state.game}` : state?.settings.quality}</span>
      {(state?.viewers ?? 0) > 1 && <span>{state?.viewers} viewers</span>}
    </footer>
  )
}
