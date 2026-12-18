import {
  ArrowLeft,
  ArrowRight,
  Bookmark,
  Camera,
  Download,
  EllipsisVertical,
  FileDown,
  Gamepad2,
  History,
  Keyboard,
  Maximize,
  Minimize,
  Monitor,
  Minus,
  Plus,
  Radio,
  RotateCcw,
  RotateCw,
  Search,
  Settings,
  Trash2,
  VenetianMask,
  Volume2,
  VolumeX,
  X,
} from 'lucide-react'
import { useEffect, useState } from 'react'
import { toast } from 'sonner'
import { GoLive, OPEN_GO_LIVE } from '@/components/browser/go-live'
import { Omnibox } from '@/components/browser/omnibox'
import { OPEN_SCREEN_SIZE, PRESETS, ScreenSize, same, setScreenSize } from '@/components/browser/screen-size'
import { OPEN_KEYBOARD } from '@/components/browser/stage'
import { Button } from '@/components/ui/button'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuGroup,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuSeparator,
  DropdownMenuShortcut,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu'
import { Progress } from '@/components/ui/progress'
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { api, formatBytes, timeAgo } from '@/lib/api'
import { audioSupported, remoteAudio } from '@/lib/audio'
import { useActiveTab, useBrowserState } from '@/lib/hooks'
import { remote, type Download as DownloadItem, type Quality } from '@/lib/remote'
import { useIsAdmin } from '@/lib/session'

export type Panel = 'history' | 'bookmarks' | 'settings' | 'clear'

function NavButton({ label, disabled, onClick, children }: { label: string; disabled?: boolean; onClick: () => void; children: React.ReactNode }) {
  return (
    <Tooltip>
      <TooltipTrigger render={<Button variant="ghost" size="icon-sm" aria-label={label} disabled={disabled} onClick={onClick} />}>
        {children}
      </TooltipTrigger>
      <TooltipContent>{label}</TooltipContent>
    </Tooltip>
  )
}

function DownloadRow({ item }: { item: DownloadItem }) {
  const percent = item.total ? Math.round((item.received / item.total) * 100) : 0
  return (
    <li className="group rounded-md px-2 py-1.5 hover:bg-accent">
      <div className="flex items-center gap-2">
        <a
          href={item.status === 'complete' ? `/api/browser/downloads/${item.id}/file` : undefined}
          className="min-w-0 flex-1 truncate text-[13px] underline-offset-2 hover:underline"
        >
          {item.name}
        </a>
        {item.status === 'complete' && (
          <Button variant="ghost" size="icon-xs" aria-label={`Delete ${item.name} from the server`} onClick={() => api(`/browser/downloads/${item.id}`, { method: 'DELETE' })}>
            <X />
          </Button>
        )}
      </div>
      {item.status === 'downloading' ? (
        <Progress value={percent} className="mt-1" />
      ) : (
        <p className="tabular text-xs text-muted-foreground">
          {item.status === 'failed' ? 'Failed' : formatBytes(item.received)} · {timeAgo(item.at)}
        </p>
      )}
    </li>
  )
}

function Downloads() {
  const downloads = useBrowserState()?.downloads ?? []
  const running = downloads.filter((d) => d.status === 'downloading').length
  return (
    <Popover>
      <Tooltip>
        <TooltipTrigger render={<PopoverTrigger render={<Button variant="ghost" size="icon-sm" aria-label="Downloads" className="relative" />} />}>
          <Download />
          {running > 0 && <span className="absolute top-1 right-1 size-1.5 rounded-full bg-info" />}
        </TooltipTrigger>
        <TooltipContent>Downloads</TooltipContent>
      </Tooltip>
      <PopoverContent align="end" className="w-80 gap-0 p-0">
        <p className="border-b px-3 py-2.5 font-medium">Downloads</p>
        {downloads.length ? (
          <ul className="max-h-80 overflow-y-auto p-1">
            {downloads.map((item) => <DownloadRow key={item.id} item={item} />)}
          </ul>
        ) : (
          <p className="px-3 py-6 text-center text-[13px] text-muted-foreground">Files the browser downloads are kept on the server and show up here.</p>
        )}
      </PopoverContent>
    </Popover>
  )
}

function Sound() {
  const [on, setOn] = useState(false)
  const isAdmin = useIsAdmin()
  // Sound is one shared stream on the server, so it stays with the admin's browser
  if (!audioSupported || !isAdmin) return null
  const toggle = async () => {
    if (on) remoteAudio.stop()
    else await remoteAudio.start()
    setOn(!on)
  }
  const label = on ? 'Mute sound' : 'Play sound'
  return (
    <Tooltip>
      <TooltipTrigger render={<Button variant="ghost" size="icon-sm" aria-label={label} aria-pressed={on} onClick={toggle} />}>
        {on ? <Volume2 /> : <VolumeX className="text-muted-foreground" />}
      </TooltipTrigger>
      <TooltipContent>{label}</TooltipContent>
    </Tooltip>
  )
}

const GAME_SIZES = [
  { width: 640, label: 'Smoothest', detail: '640 wide' },
  { width: 960, label: 'Balanced', detail: '960 wide' },
  { width: 1280, label: 'Sharpest', detail: '1280 wide' },
]

const canFullScreen = typeof document !== 'undefined' && document.fullscreenEnabled

function toggleFullScreen() {
  if (document.fullscreenElement) {
    document.exitFullscreen().catch(() => {})
    return
  }
  document.getElementById('stage')?.requestFullscreen({ navigationUI: 'hide' }).then(
    () => {
      document.querySelector('canvas')?.focus()
      toast('Full screen. Press Esc to leave.')
    },
    () => toast.error('This browser would not go full screen.'),
  )
}

function FullScreen() {
  const [on, setOn] = useState(false)
  useEffect(() => {
    const onChange = () => setOn(Boolean(document.fullscreenElement))
    document.addEventListener('fullscreenchange', onChange)
    return () => document.removeEventListener('fullscreenchange', onChange)
  }, [])
  if (!canFullScreen) return null
  const label = on ? 'Leave full screen' : 'Full screen'
  return <NavButton label={label} onClick={toggleFullScreen}>{on ? <Minimize /> : <Maximize />}</NavButton>
}

function BrowserSize() {
  const state = useBrowserState()
  const current = state?.settings.size ?? null
  const label = current ? `Browser size: ${current.width} × ${current.height}` : 'Browser size: fits the window'
  return (
    <DropdownMenu>
      <Tooltip>
        <TooltipTrigger render={<DropdownMenuTrigger render={<Button variant={current ? 'secondary' : 'ghost'} size="icon-sm" aria-label="Browser size" />} />}>
          <Monitor />
        </TooltipTrigger>
        <TooltipContent>{label}</TooltipContent>
      </Tooltip>
      <DropdownMenuContent align="end" className="w-60">
        <DropdownMenuGroup>
          <DropdownMenuLabel>Browser size</DropdownMenuLabel>
          {PRESETS.map((preset) => (
            <DropdownMenuItem key={preset.label} onClick={() => setScreenSize(preset.size)}>
              <span className={same(preset.size, current) ? 'font-medium' : undefined}>{same(preset.size, current) ? '✓ ' : ''}{preset.label}</span>
              <DropdownMenuShortcut>{preset.size ? preset.detail.split(',')[0] : 'Auto'}</DropdownMenuShortcut>
            </DropdownMenuItem>
          ))}
        </DropdownMenuGroup>
        <DropdownMenuSeparator />
        <DropdownMenuItem onClick={() => window.dispatchEvent(new Event(OPEN_SCREEN_SIZE))}>Custom size…</DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  )
}

type KeyboardLock = { keyboard?: { lock: () => Promise<void>; unlock: () => void } }

function GameMode() {
  const game = useBrowserState()?.game ?? null

  const start = async (width: number) => {
    remote.send({ t: 'game', width })
    await document.getElementById('stage')?.requestFullscreen({ navigationUI: 'hide' }).catch(() => {})
    // Keeps keys like Ctrl+W, Esc and Alt+Tab-free combos inside the game
    await (navigator as Navigator & KeyboardLock).keyboard?.lock().catch(() => {})
    document.querySelector('canvas')?.focus()
    toast('Game mode is on. Hold Esc to leave full screen.')
  }

  const stop = () => {
    remote.send({ t: 'game', width: null })
    ;(navigator as Navigator & KeyboardLock).keyboard?.unlock()
    if (document.fullscreenElement) document.exitFullscreen().catch(() => {})
  }

  useEffect(() => {
    const onChange = () => {
      if (!document.fullscreenElement && remote.state?.game) stop()
    }
    document.addEventListener('fullscreenchange', onChange)
    return () => document.removeEventListener('fullscreenchange', onChange)
  }, [])

  return (
    <DropdownMenu>
      <Tooltip>
        <TooltipTrigger render={<DropdownMenuTrigger render={<Button variant={game ? 'secondary' : 'ghost'} size="icon-sm" aria-label="Game mode" />} />}>
          <Gamepad2 />
        </TooltipTrigger>
        <TooltipContent>Game mode</TooltipContent>
      </Tooltip>
      <DropdownMenuContent align="end" className="w-56">
        <DropdownMenuGroup>
          <DropdownMenuLabel>Game mode, full screen</DropdownMenuLabel>
          {GAME_SIZES.map((size) => (
            <DropdownMenuItem key={size.width} onClick={() => start(size.width)}>
              {size.label}
              <DropdownMenuShortcut>{size.detail}</DropdownMenuShortcut>
            </DropdownMenuItem>
          ))}
        </DropdownMenuGroup>
        {game && (
          <>
            <DropdownMenuSeparator />
            <DropdownMenuItem onClick={stop}>Turn off game mode</DropdownMenuItem>
          </>
        )}
      </DropdownMenuContent>
    </DropdownMenu>
  )
}

export function Toolbar({
  omniboxRef,
  onFind,
  onPanel,
  onLeave,
}: {
  omniboxRef: React.RefObject<HTMLInputElement | null>
  onFind: () => void
  onPanel: (panel: Panel) => void
  onLeave: () => void
}) {
  const tab = useActiveTab()
  const state = useBrowserState()
  const quality = state?.settings.quality ?? 'auto'
  const zoom = Math.round((tab?.zoom ?? 1) * 100)

  const save = (type: string, message: string) => {
    remote.send({ t: type })
    toast.success(message)
  }

  return (
    <div className="flex h-11 shrink-0 items-center gap-0.5 border-b bg-background px-2">
      <NavButton label="Back" disabled={!tab?.canGoBack} onClick={() => remote.send({ t: 'back' })}><ArrowLeft /></NavButton>
      <NavButton label="Forward" disabled={!tab?.canGoForward} onClick={() => remote.send({ t: 'forward' })}><ArrowRight /></NavButton>
      {tab?.loading ? (
        <NavButton label="Stop" onClick={() => remote.send({ t: 'stop' })}><X /></NavButton>
      ) : (
        <NavButton label="Reload" onClick={() => remote.send({ t: 'reload' })}><RotateCw /></NavButton>
      )}
      <div className="mx-1.5 flex min-w-0 flex-1"><Omnibox inputRef={omniboxRef} onLeave={onLeave} /></div>
      <span className="hidden pointer-coarse:contents">
        <NavButton label="Keyboard" onClick={() => window.dispatchEvent(new Event(OPEN_KEYBOARD))}><Keyboard /></NavButton>
      </span>
      {/* A phone needs the width for the address bar, so these two move into the menu there */}
      <span className="hidden sm:contents">
        <BrowserSize />
        <GoLive />
        <GameMode />
        <FullScreen />
      </span>
      <ScreenSize />
      <Sound />
      <Downloads />
      <DropdownMenu>
        <DropdownMenuTrigger render={<Button variant="ghost" size="icon-sm" aria-label="Browser menu" />}>
          <EllipsisVertical />
        </DropdownMenuTrigger>
        <DropdownMenuContent align="end" className="w-64">
          <DropdownMenuGroup>
            <DropdownMenuItem onClick={() => remote.send({ t: 'tab-new' })}><Plus /> New tab <DropdownMenuShortcut>Alt T</DropdownMenuShortcut></DropdownMenuItem>
            <DropdownMenuItem onClick={() => remote.send({ t: 'tab-new', incognito: true })}><VenetianMask /> New incognito tab <DropdownMenuShortcut>Alt ⇧ N</DropdownMenuShortcut></DropdownMenuItem>
            <DropdownMenuItem className="sm:hidden" onClick={() => window.dispatchEvent(new Event(OPEN_GO_LIVE))}><Radio /> Go live on YouTube</DropdownMenuItem>
            {canFullScreen && <DropdownMenuItem className="sm:hidden" onClick={toggleFullScreen}><Maximize /> Full screen</DropdownMenuItem>}
            <DropdownMenuItem disabled={!state?.canReopen} onClick={() => remote.send({ t: 'tab-reopen' })}><RotateCcw /> Reopen closed tab <DropdownMenuShortcut>Alt ⇧ T</DropdownMenuShortcut></DropdownMenuItem>
          </DropdownMenuGroup>
          <DropdownMenuSeparator />
          <DropdownMenuGroup>
            <DropdownMenuItem onClick={onFind}><Search /> Find in page <DropdownMenuShortcut>Ctrl F</DropdownMenuShortcut></DropdownMenuItem>
            <DropdownMenuItem onClick={() => window.dispatchEvent(new Event(OPEN_SCREEN_SIZE))}>
              <Monitor /> Browser size
              <DropdownMenuShortcut className="tabular">{state?.settings.size ? `${state.settings.size.width} × ${state.settings.size.height}` : 'Fit'}</DropdownMenuShortcut>
            </DropdownMenuItem>
            <div className="flex items-center gap-1 px-1.5 py-1 text-[13px]">
              <span className="flex-1 pl-0.5">Zoom</span>
              <Button variant="outline" size="icon-xs" aria-label="Zoom out" onClick={() => remote.send({ t: 'zoom', direction: 'out' })}><Minus /></Button>
              <button className="tabular w-11 text-center text-xs outline-none hover:underline" aria-label="Reset zoom" onClick={() => remote.send({ t: 'zoom', direction: 'reset' })}>{zoom}%</button>
              <Button variant="outline" size="icon-xs" aria-label="Zoom in" onClick={() => remote.send({ t: 'zoom', direction: 'in' })}><Plus /></Button>
            </div>
          </DropdownMenuGroup>
          <DropdownMenuSeparator />
          <DropdownMenuGroup>
            <DropdownMenuItem onClick={() => onPanel('history')}><History /> History</DropdownMenuItem>
            <DropdownMenuItem onClick={() => onPanel('bookmarks')}><Bookmark /> Bookmarks</DropdownMenuItem>
            <DropdownMenuItem onClick={() => save('save-pdf', 'Saved to Downloads as a PDF')}><FileDown /> Save page as PDF</DropdownMenuItem>
            <DropdownMenuItem onClick={() => save('save-screenshot', 'Screenshot saved to Downloads')}><Camera /> Save screenshot</DropdownMenuItem>
          </DropdownMenuGroup>
          <DropdownMenuSeparator />
          <DropdownMenuGroup>
            <DropdownMenuLabel>Stream quality</DropdownMenuLabel>
            <DropdownMenuRadioGroup value={quality} onValueChange={(value: Quality) => remote.send({ t: 'quality', quality: value })}>
              <DropdownMenuRadioItem value="auto">Auto</DropdownMenuRadioItem>
              <DropdownMenuRadioItem value="fast">Fast, softer image</DropdownMenuRadioItem>
              <DropdownMenuRadioItem value="sharp">Sharp, more data</DropdownMenuRadioItem>
            </DropdownMenuRadioGroup>
          </DropdownMenuGroup>
          <DropdownMenuSeparator />
          <DropdownMenuGroup>
            <DropdownMenuItem onClick={() => onPanel('settings')}><Settings /> Settings</DropdownMenuItem>
            <DropdownMenuItem onClick={() => onPanel('clear')}><Trash2 /> Clear browsing data</DropdownMenuItem>
          </DropdownMenuGroup>
        </DropdownMenuContent>
      </DropdownMenu>
    </div>
  )
}

