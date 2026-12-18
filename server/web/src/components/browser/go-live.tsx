import { ExternalLink, Radio } from 'lucide-react'
import { useEffect, useState } from 'react'
import { toast } from 'sonner'
import { fitSize, setScreenSize } from '@/components/browser/screen-size'
import { Button } from '@/components/ui/button'
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'
import { Switch } from '@/components/ui/switch'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { api, postJson } from '@/lib/api'
import { useBrowserState } from '@/lib/hooks'
import type { LiveFit, LiveQuality, LiveShape, Size } from '@/lib/remote'
import { useIsAdmin } from '@/lib/session'
import { cn } from '@/lib/utils'

const QUALITIES: { value: LiveQuality; label: string; height: number }[] = [
  { value: '720p30', label: '720p, 30 fps', height: 720 },
  { value: '720p60', label: '720p, 60 fps', height: 720 },
  { value: '1080p30', label: '1080p, 30 fps', height: 1080 },
  { value: '1080p60', label: '1080p, 60 fps', height: 1080 },
  { value: '1440p30', label: '1440p, 30 fps', height: 1440 },
  { value: '1440p60', label: '1440p, 60 fps', height: 1440 },
]

const SHAPES: { value: LiveShape; label: string }[] = [
  { value: 'landscape', label: 'Landscape, 16:9' },
  { value: 'portrait', label: 'Vertical, 9:16 for Shorts' },
]

const FITS: { value: LiveFit; label: string }[] = [
  { value: 'fit', label: 'Fit, with black bars' },
  { value: 'fill', label: 'Fill, cropping the edges' },
  { value: 'stretch', label: 'Stretch to fill' },
]

const STATUS = {
  starting: 'Connecting to YouTube',
  live: 'Live on YouTube',
  reconnecting: 'Reconnecting to YouTube',
  error: 'Stream stopped',
  off: 'Not live',
}

export const OPEN_GO_LIVE = 'ghostdock:go-live'

const message = (err: unknown) => (err instanceof Error ? err.message : 'Something went wrong.')

function elapsed(since: number | null) {
  if (!since) return ''
  const s = Math.floor((Date.now() - since) / 1000)
  const pad = (n: number) => String(n).padStart(2, '0')
  return `${Math.floor(s / 3600)}:${pad(Math.floor(s / 60) % 60)}:${pad(s % 60)}`
}

function streamSize(quality: LiveQuality, shape: LiveShape): Size {
  const height = QUALITIES.find((q) => q.value === quality)!.height
  const width = (height * 16) / 9
  return shape === 'portrait' ? { width: height, height: width } : { width, height }
}

// Tells the user what the stream will do with the browser's shape, and offers to make them match
function SizeCheck({ stream, fit }: { stream: Size; fit: LiveFit }) {
  const state = useBrowserState()
  const viewport = state?.viewport
  if (!viewport) return null
  const target = fitSize(stream)
  const exact = viewport.width === target.width && viewport.height === target.height
  const sameShape = Math.abs(viewport.width / viewport.height - stream.width / stream.height) < 0.01
  const effect = fit === 'fit' ? 'gets black bars' : fit === 'fill' ? 'loses its edges' : 'looks stretched'
  return (
    <div className="flex items-center gap-3 rounded-md border px-3 py-2 text-[13px]">
      <p className="min-w-0 flex-1">
        {exact
          ? `The browser is ${viewport.width} × ${viewport.height}, the same shape as the stream.`
          : sameShape
            ? `The browser is ${viewport.width} × ${viewport.height}, the right shape, so it is scaled to ${stream.width} × ${stream.height}.`
            : `The browser is ${viewport.width} × ${viewport.height}, so the picture ${effect}.`}
      </p>
      {!exact && (
        <Button size="sm" variant="outline" onClick={() => setScreenSize(target)}>Match {target.width} × {target.height}</Button>
      )}
    </div>
  )
}

export function GoLive() {
  const live = useBrowserState()?.live
  const isAdmin = useIsAdmin()
  const [open, setOpen] = useState(false)
  const [key, setKey] = useState('')
  const [quality, setQuality] = useState<LiveQuality>('1080p30')
  const [shape, setShape] = useState<LiveShape>('landscape')
  const [fit, setFit] = useState<LiveFit>('fit')
  const [sound, setSound] = useState(true)
  const [remember, setRemember] = useState(true)
  const [busy, setBusy] = useState(false)
  const [, tick] = useState(0)
  const running = live && live.status !== 'off' && live.status !== 'error'
  const onAir = live?.status === 'live'
  const changed = running && (live.quality !== quality || live.shape !== shape || live.fit !== fit)

  useEffect(() => {
    const show = () => setOpen(true)
    window.addEventListener(OPEN_GO_LIVE, show)
    return () => window.removeEventListener(OPEN_GO_LIVE, show)
  }, [])

  // Opening the dialog during a stream shows the layout it is using
  useEffect(() => {
    if (!open || !running) return
    if (live.quality) setQuality(live.quality)
    if (live.shape) setShape(live.shape)
    if (live.fit) setFit(live.fit)
    setSound(live.sound)
  }, [open])

  useEffect(() => {
    if (!running) return
    const timer = setInterval(() => tick((n) => n + 1), 1000)
    return () => clearInterval(timer)
  }, [running])

  const start = async () => {
    setBusy(true)
    try {
      await postJson('/browser/live', { key, quality, shape, fit, sound, remember })
      setKey('')
      toast.success(running ? 'Stream restarted with the new layout.' : 'Going live. YouTube can take a few seconds to show it.')
    } catch (err) {
      toast.error(message(err))
    } finally {
      setBusy(false)
    }
  }

  const stop = async () => {
    await api('/browser/live', { method: 'DELETE' }).catch((err) => toast.error(message(err)))
  }

  const forget = async () => {
    await api('/browser/live/key', { method: 'DELETE' }).catch((err) => toast.error(message(err)))
  }

  const pick = <T extends string>(items: { value: T; label: string }[], value: T, onChange: (value: T) => void, label: string) => (
    <div className="grid gap-1.5">
      <Label>{label}</Label>
      <Select items={items} value={value} onValueChange={(next) => onChange(next as T)}>
        <SelectTrigger className="w-full"><SelectValue /></SelectTrigger>
        <SelectContent>
          {items.map((item) => <SelectItem key={item.value} value={item.value}>{item.label}</SelectItem>)}
        </SelectContent>
      </Select>
    </div>
  )

  const stream = streamSize(quality, shape)

  return (
    <>
      <Tooltip>
        <TooltipTrigger render={<Button variant={running ? 'secondary' : 'ghost'} size="icon-sm" aria-label="Go live on YouTube" onClick={() => setOpen(true)} />}>
          <Radio className={cn(onAir && 'text-destructive')} />
        </TooltipTrigger>
        <TooltipContent>{running ? STATUS[live.status] : 'Go live on YouTube'}</TooltipContent>
      </Tooltip>
      <Dialog open={open} onOpenChange={setOpen}>
        <DialogContent className="max-h-[90dvh] overflow-y-auto sm:max-w-lg">
          <DialogHeader>
            <DialogTitle>Go live on YouTube</DialogTitle>
            <DialogDescription>Streams whatever tab is showing, straight from the server. It keeps going when you close GhostDock, until you stop it.</DialogDescription>
          </DialogHeader>
          <div className="grid gap-4">
            {running && (
              <div className="grid gap-3 rounded-md border px-3 py-2.5">
                <div className="flex items-center gap-2 text-[13px]">
                  <span className={cn('size-2 rounded-full', onAir ? 'bg-destructive' : 'bg-warning')} />
                  <span className="font-medium">{STATUS[live.status]}</span>
                  <span className="tabular ml-auto font-mono text-xs text-muted-foreground">{elapsed(live.since)}</span>
                </div>
                <dl className="tabular grid grid-cols-[auto_1fr] gap-x-6 gap-y-1 text-[13px]">
                  <dt className="text-muted-foreground">Sending</dt>
                  <dd>{live.fps} fps, {(live.kbps / 1000).toFixed(1)} Mbit/s{live.sound ? ', with sound' : ', no sound'}</dd>
                </dl>
                {live.error && live.status === 'reconnecting' && <p className="text-xs text-muted-foreground">{live.error}</p>}
              </div>
            )}
            {live?.status === 'error' && (
              <p className="rounded-md border border-destructive/40 bg-destructive/10 px-3 py-2 text-[13px]">The stream stopped. {live.error || 'Check the stream key and try again.'}</p>
            )}
            {!running && (
              <div className="grid gap-1.5">
                <Label htmlFor="stream-key">Stream key</Label>
                <Input
                  id="stream-key"
                  type="password"
                  autoComplete="off"
                  spellCheck={false}
                  value={key}
                  onChange={(e) => setKey(e.target.value)}
                  placeholder={live?.savedKey ? 'Using your saved key' : 'xxxx-xxxx-xxxx-xxxx-xxxx'}
                />
                <p className="text-xs text-muted-foreground">
                  In <a href="https://studio.youtube.com" target="_blank" rel="noreferrer" className="inline-flex items-center gap-0.5 underline underline-offset-2">YouTube Studio <ExternalLink className="size-3" /></a>, choose Create, then Go live, then Stream, and copy the stream key.
                  {live?.savedKey && <> <button className="underline underline-offset-2" onClick={forget}>Forget saved key</button></>}
                </p>
              </div>
            )}
            <div className="grid gap-4 sm:grid-cols-2">
              {pick(QUALITIES, quality, setQuality, 'Quality')}
              {pick(SHAPES, shape, setShape, 'Shape')}
            </div>
            {pick(FITS, fit, setFit, 'When the browser is a different shape')}
            <SizeCheck stream={stream} fit={fit} />
            {isAdmin && !running && (
              <label className="flex items-center justify-between gap-3 text-[13px]">
                Include the browser's sound
                <Switch checked={sound} onCheckedChange={setSound} />
              </label>
            )}
            {!running && (
              <label className="flex items-center justify-between gap-3 text-[13px]">
                Remember the key on this account
                <Switch checked={remember} onCheckedChange={setRemember} />
              </label>
            )}
          </div>
          <DialogFooter>
            {running ? (
              <>
                <Button variant="outline" onClick={start} disabled={busy || !changed}>{busy ? 'Restarting' : 'Apply layout'}</Button>
                <Button variant="destructive" onClick={stop}>End stream</Button>
              </>
            ) : (
              <Button onClick={start} disabled={busy || (!key.trim() && !live?.savedKey)}><Radio /> {busy ? 'Starting' : 'Go live'}</Button>
            )}
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </>
  )
}
