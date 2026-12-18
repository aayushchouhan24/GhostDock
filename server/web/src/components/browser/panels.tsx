import { Search, Trash2, X } from 'lucide-react'
import { useEffect, useMemo, useState } from 'react'
import { toast } from 'sonner'
import { Favicon, originIcon } from '@/components/browser/favicon'
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from '@/components/ui/alert-dialog'
import { Button } from '@/components/ui/button'
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'
import { Switch } from '@/components/ui/switch'
import { api, displayUrl, timeAgo, type HistoryEntry } from '@/lib/api'
import { useBrowserState } from '@/lib/hooks'
import { remote } from '@/lib/remote'

type Props = { open: boolean; onClose: () => void }

const ENGINES = [
  { value: 'duckduckgo', label: 'DuckDuckGo' },
  { value: 'bing', label: 'Bing' },
  { value: 'google', label: 'Google' },
]

export function BookmarksBar() {
  const bookmarks = useBrowserState()?.bookmarks ?? []
  if (!bookmarks.length) return null
  return (
    <div className="flex h-8 shrink-0 items-center gap-0.5 overflow-hidden border-b px-2">
      {bookmarks.slice(0, 20).map((b) => (
        <button
          key={b.url}
          onClick={() => remote.send({ t: 'nav', url: b.url })}
          title={b.url}
          className="flex h-6 max-w-40 shrink-0 items-center gap-1.5 rounded px-1.5 text-xs text-muted-foreground outline-none hover:bg-accent hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring"
        >
          <Favicon src={originIcon(b.url)} className="size-3 shrink-0" />
          <span className="truncate">{b.title || displayUrl(b.url)}</span>
        </button>
      ))}
    </div>
  )
}

function SiteRow({ url, title, meta, onOpen, onRemove }: { url: string; title: string; meta?: string; onOpen: () => void; onRemove?: () => void }) {
  return (
    <li className="group flex items-center gap-2.5 rounded-md pr-1 pl-2 hover:bg-accent">
      <Favicon src={originIcon(url)} className="shrink-0" />
      <button onClick={onOpen} className="min-w-0 flex-1 py-1.5 text-left outline-none">
        <span className="block truncate text-[13px]">{title || displayUrl(url)}</span>
        <span className="block truncate text-xs text-muted-foreground">{displayUrl(url)}</span>
      </button>
      {meta && <span className="tabular shrink-0 text-xs text-muted-foreground">{meta}</span>}
      {onRemove && (
        <Button variant="ghost" size="icon-xs" aria-label={`Remove ${title}`} onClick={onRemove}><X /></Button>
      )}
    </li>
  )
}

export function HistoryDialog({ open, onClose }: Props) {
  const [items, setItems] = useState<HistoryEntry[]>([])
  const [query, setQuery] = useState('')
  const [confirmClear, setConfirmClear] = useState(false)

  useEffect(() => {
    if (open) api<HistoryEntry[]>('/browser/history').then(setItems).catch(() => {})
  }, [open])

  const visible = useMemo(() => {
    const q = query.toLowerCase()
    return q ? items.filter((h) => h.url.toLowerCase().includes(q) || h.title?.toLowerCase().includes(q)) : items
  }, [items, query])

  const remove = async (entry: HistoryEntry) => {
    setItems((list) => list.filter((h) => h !== entry))
    const params = new URLSearchParams({ url: entry.url, at: String(entry.at) })
    await api(`/browser/history?${params}`, { method: 'DELETE' }).catch(() => {
      toast.error('Could not remove that entry.')
      setItems((list) => [...list, entry].sort((a, b) => b.at - a.at))
    })
  }

  const clear = async () => {
    await api('/browser/history', { method: 'DELETE' }).then(
      () => {
        setItems([])
        toast.success('History cleared')
      },
      () => toast.error('Could not clear history.'),
    )
    setConfirmClear(false)
  }

  return (
    <Dialog open={open} onOpenChange={(next) => !next && onClose()}>
      <DialogContent className="flex h-[min(620px,88vh)] flex-col gap-0 overflow-hidden p-0 sm:max-w-2xl">
        <DialogHeader className="gap-1 px-5 pt-5 pb-3">
          <DialogTitle className="text-lg tracking-tight">History</DialogTitle>
          <DialogDescription>Incognito tabs are never recorded here.</DialogDescription>
        </DialogHeader>
        <div className="mx-5 mb-3 flex gap-1.5">
          <div className="relative min-w-0 flex-1">
            <Search className="absolute top-2 left-2.5 size-4 text-muted-foreground" />
            <Input value={query} onChange={(e) => setQuery(e.target.value)} placeholder="Search history" className="pl-8" aria-label="Search history" />
          </div>
          <Button variant="outline" disabled={!items.length} onClick={() => setConfirmClear(true)}><Trash2 /> Clear history</Button>
        </div>
        <ul className="min-h-0 flex-1 overflow-y-auto border-t px-3 py-2">
          {visible.map((h) => (
            <SiteRow
              key={`${h.url}-${h.at}`}
              url={h.url}
              title={h.title}
              meta={timeAgo(h.at)}
              onOpen={() => {
                remote.send({ t: 'nav', url: h.url })
                onClose()
              }}
              onRemove={() => remove(h)}
            />
          ))}
          {!visible.length && <li className="py-10 text-center text-[13px] text-muted-foreground">{query ? 'Nothing matches that search.' : 'Pages you visit will be listed here.'}</li>}
        </ul>
        <AlertDialog open={confirmClear} onOpenChange={setConfirmClear}>
          <AlertDialogContent>
            <AlertDialogHeader>
              <AlertDialogTitle>Clear all history?</AlertDialogTitle>
              <AlertDialogDescription>This removes all {items.length} entries. Your bookmarks, cookies and logins stay. It can't be undone.</AlertDialogDescription>
            </AlertDialogHeader>
            <AlertDialogFooter>
              <AlertDialogCancel>Cancel</AlertDialogCancel>
              <AlertDialogAction variant="destructive" onClick={clear}>Clear history</AlertDialogAction>
            </AlertDialogFooter>
          </AlertDialogContent>
        </AlertDialog>
      </DialogContent>
    </Dialog>
  )
}

export function BookmarksDialog({ open, onClose }: Props) {
  const bookmarks = useBrowserState()?.bookmarks ?? []
  return (
    <Dialog open={open} onOpenChange={(next) => !next && onClose()}>
      <DialogContent className="flex h-[min(620px,88vh)] flex-col gap-0 overflow-hidden p-0 sm:max-w-2xl">
        <DialogHeader className="gap-1 px-5 pt-5 pb-3">
          <DialogTitle className="text-lg tracking-tight">Bookmarks</DialogTitle>
          <DialogDescription>Press Ctrl D on any page to save it.</DialogDescription>
        </DialogHeader>
        <ul className="min-h-0 flex-1 overflow-y-auto border-t px-3 py-2">
          {bookmarks.map((b) => (
            <SiteRow
              key={b.url}
              url={b.url}
              title={b.title}
              onOpen={() => {
                remote.send({ t: 'nav', url: b.url })
                onClose()
              }}
              onRemove={() => remote.send({ t: 'bookmark', url: b.url })}
            />
          ))}
          {!bookmarks.length && <li className="py-10 text-center text-[13px] text-muted-foreground">No bookmarks yet.</li>}
        </ul>
      </DialogContent>
    </Dialog>
  )
}

export function SettingsDialog({ open, onClose }: Props) {
  const settings = useBrowserState()?.settings
  const [homepage, setHomepage] = useState('')

  useEffect(() => {
    if (open) setHomepage(settings?.homepage ?? '')
  }, [open, settings?.homepage])

  const close = () => {
    if (homepage !== settings?.homepage) remote.send({ t: 'settings', homepage })
    onClose()
  }

  return (
    <Dialog open={open} onOpenChange={(next) => !next && close()}>
      <DialogContent className="sm:max-w-md">
        <DialogHeader>
          <DialogTitle>Browser settings</DialogTitle>
          <DialogDescription>Saved on the server, so they follow you to any device.</DialogDescription>
        </DialogHeader>
        <div className="grid gap-4">
          <div className="grid gap-1.5">
            <Label>Search engine</Label>
            <Select items={ENGINES} value={settings?.searchEngine} onValueChange={(value) => remote.send({ t: 'settings', searchEngine: value })}>
              <SelectTrigger className="w-full"><SelectValue /></SelectTrigger>
              <SelectContent>
                {ENGINES.map((e) => <SelectItem key={e.value} value={e.value}>{e.label}</SelectItem>)}
              </SelectContent>
            </Select>
            <p className="text-xs text-muted-foreground">Search engines often show bot checks to AWS addresses. You can solve those in the stream.</p>
          </div>
          <div className="grid gap-1.5">
            <Label htmlFor="homepage">New tab opens</Label>
            <Input id="homepage" value={homepage} onChange={(e) => setHomepage(e.target.value)} placeholder="The GhostDock new tab page" spellCheck={false} />
          </div>
        </div>
        <DialogFooter><Button onClick={close}>Done</Button></DialogFooter>
      </DialogContent>
    </Dialog>
  )
}

export function ClearDataDialog({ open, onClose }: Props) {
  const [choice, setChoice] = useState({ history: true, cache: true, cookies: false })
  const toggles = [
    { key: 'history', label: 'Browsing history' },
    { key: 'cache', label: 'Cached files' },
    { key: 'cookies', label: 'Cookies, which signs you out of sites' },
  ] as const

  const clear = () => {
    remote.send({ t: 'clear-data', ...choice })
    toast.success('Browsing data cleared')
    onClose()
  }

  return (
    <AlertDialog open={open} onOpenChange={(next) => !next && onClose()}>
      <AlertDialogContent>
        <AlertDialogHeader>
          <AlertDialogTitle>Clear browsing data</AlertDialogTitle>
          <AlertDialogDescription>This can't be undone.</AlertDialogDescription>
        </AlertDialogHeader>
        <div className="grid gap-3">
          {toggles.map(({ key, label }) => (
            <label key={key} className="flex items-center justify-between gap-3 text-[13px]">
              {label}
              <Switch checked={choice[key]} onCheckedChange={(checked) => setChoice({ ...choice, [key]: checked })} />
            </label>
          ))}
        </div>
        <AlertDialogFooter>
          <AlertDialogCancel onClick={onClose}>Cancel</AlertDialogCancel>
          <AlertDialogAction variant="destructive" onClick={clear}><Trash2 /> Clear data</AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  )
}
