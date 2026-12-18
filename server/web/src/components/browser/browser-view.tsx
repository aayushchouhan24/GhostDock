import { useCallback, useEffect, useRef, useState } from 'react'
import { BookmarksBar, HistoryDialog, BookmarksDialog, SettingsDialog, ClearDataDialog } from '@/components/browser/panels'
import { FindBar } from '@/components/browser/find-bar'
import { PageDialogs } from '@/components/browser/page-dialogs'
import { Stage } from '@/components/browser/stage'
import { StatusBar } from '@/components/browser/status-bar'
import { TabStrip } from '@/components/browser/tab-strip'
import { Toolbar, type Panel } from '@/components/browser/toolbar'
import { toast } from 'sonner'
import { useActiveTab } from '@/lib/hooks'
import { remote } from '@/lib/remote'

export function BrowserView({ visible }: { visible: boolean }) {
  const canvasRef = useRef<HTMLCanvasElement>(null)
  const omniboxRef = useRef<HTMLInputElement>(null)
  const [findOpen, setFindOpen] = useState(false)
  const [panel, setPanel] = useState<Panel | null>(null)
  const tab = useActiveTab()

  const focusScreen = useCallback(() => canvasRef.current?.focus(), [])

  // Browsers keep Ctrl+T, Ctrl+W and Ctrl+N for themselves, so tab actions live on Alt
  const handleShortcut = useCallback((e: KeyboardEvent) => {
    const key = e.key.toLowerCase()
    const ctrl = e.ctrlKey || e.metaKey
    const run = (action: () => void) => {
      e.preventDefault()
      e.stopPropagation()
      action()
      return true
    }
    if (ctrl && key === 'l') return run(() => omniboxRef.current?.focus())
    if (ctrl && key === 'f') return run(() => setFindOpen(true))
    if ((ctrl && key === 'r') || e.key === 'F5') return run(() => remote.send({ t: 'reload' }))
    if (ctrl && key === 'd') return run(() => remote.send({ t: 'bookmark', url: tab?.url, title: tab?.title }))
    if (ctrl && (key === '=' || key === '+')) return run(() => remote.send({ t: 'zoom', direction: 'in' }))
    if (ctrl && key === '-') return run(() => remote.send({ t: 'zoom', direction: 'out' }))
    if (ctrl && key === '0') return run(() => remote.send({ t: 'zoom', direction: 'reset' }))
    if (e.altKey && e.key === 'ArrowLeft') return run(() => remote.send({ t: 'back' }))
    if (e.altKey && e.key === 'ArrowRight') return run(() => remote.send({ t: 'forward' }))
    if (e.altKey && e.shiftKey && key === 'n') return run(() => remote.send({ t: 'tab-new', incognito: true }))
    if (e.altKey && e.shiftKey && key === 't') return run(() => remote.send({ t: 'tab-reopen' }))
    if (e.altKey && key === 't') return run(() => remote.send({ t: 'tab-new' }))
    if (e.altKey && key === 'w') return run(() => tab && remote.send({ t: 'tab-close', id: tab.id }))
    if (e.altKey && /^[1-9]$/.test(key)) {
      const target = remote.state?.tabs.filter((t) => !t.background)[Number(key) - 1]
      return run(() => target && remote.send({ t: 'tab-select', id: target.id }))
    }
    return false
  }, [tab])

  useEffect(() => {
    if (!visible) return
    const onKey = (e: KeyboardEvent) => {
      if (document.activeElement !== canvasRef.current) handleShortcut(e)
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [visible, handleShortcut])

  useEffect(() => {
    document.title = tab?.title ? `${tab.title} · GhostDock` : 'GhostDock'
  }, [tab?.title])

  useEffect(() => {
    const offNotice = remote.on<{ text: string }>('notice', ({ text }) => toast(text))
    const offError = remote.on<{ text: string }>('error', ({ text }) => toast.error(text))
    return () => {
      offNotice()
      offError()
    }
  }, [])

  useEffect(() => {
    if (tab?.url && tab.url !== 'about:blank' && visible) focusScreen()
  }, [tab?.id, visible, focusScreen])

  return (
    <div className="relative flex h-full flex-col">
      <TabStrip />
      <div className="relative shrink-0">
        <Toolbar omniboxRef={omniboxRef} onFind={() => setFindOpen(true)} onPanel={setPanel} onLeave={focusScreen} />
        {tab?.loading && <div className="load-bar absolute inset-x-0 -bottom-px h-0.5" />}
      </div>
      <BookmarksBar />
      <div className="relative flex min-h-0 flex-1 flex-col">
        <Stage canvasRef={canvasRef} onShortcut={handleShortcut} />
        {findOpen && <FindBar onClose={() => { setFindOpen(false); focusScreen() }} />}
      </div>
      <StatusBar />
      <PageDialogs />
      <HistoryDialog open={panel === 'history'} onClose={() => setPanel(null)} />
      <BookmarksDialog open={panel === 'bookmarks'} onClose={() => setPanel(null)} />
      <SettingsDialog open={panel === 'settings'} onClose={() => setPanel(null)} />
      <ClearDataDialog open={panel === 'clear'} onClose={() => setPanel(null)} />
    </div>
  )
}
