import { useEffect, useState } from 'react'
import { Button } from '@/components/ui/button'
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { useBrowserState } from '@/lib/hooks'
import { remote, type Size } from '@/lib/remote'
import { cn } from '@/lib/utils'

export const OPEN_SCREEN_SIZE = 'ghostdock:screen-size'
// One user's window can be at most this big on the server's screen
export const MAX_SIZE = { width: 2560, height: 1600 }

export const PRESETS: { size: Size | null; label: string; detail: string }[] = [
  { size: null, label: 'Fit my window', detail: 'Follows the size of this tab' },
  { size: { width: 1280, height: 720 }, label: '1280 × 720', detail: '720p, landscape' },
  { size: { width: 1920, height: 1080 }, label: '1920 × 1080', detail: '1080p, landscape' },
  { size: { width: 2560, height: 1440 }, label: '2560 × 1440', detail: '1440p, landscape' },
  { size: { width: 720, height: 1280 }, label: '720 × 1280', detail: 'Vertical, for Shorts' },
  { size: { width: 900, height: 1600 }, label: '900 × 1600', detail: 'Vertical, largest' },
]

export const same = (a: Size | null, b: Size | null) => a?.width === b?.width && a?.height === b?.height

// The biggest size with the given shape that still fits the server's screen
export function fitSize({ width, height }: Size): Size {
  const scale = Math.min(1, MAX_SIZE.width / width, MAX_SIZE.height / height)
  const even = (n: number) => Math.round(n / 2) * 2
  return { width: even(width * scale), height: even(height * scale) }
}

export function setScreenSize(size: Size | null) {
  remote.send({ t: 'settings', size })
}

export function ScreenSize() {
  const state = useBrowserState()
  const current = state?.settings.size ?? null
  const [open, setOpen] = useState(false)
  const [width, setWidth] = useState('')
  const [height, setHeight] = useState('')

  useEffect(() => {
    const show = () => setOpen(true)
    window.addEventListener(OPEN_SCREEN_SIZE, show)
    return () => window.removeEventListener(OPEN_SCREEN_SIZE, show)
  }, [])

  useEffect(() => {
    if (!open) return
    const size = current ?? state?.viewport
    setWidth(String(size?.width ?? ''))
    setHeight(String(size?.height ?? ''))
  }, [open])

  const custom = { width: Number(width), height: Number(height) }
  const valid = custom.width >= 320 && custom.width <= MAX_SIZE.width && custom.height >= 240 && custom.height <= MAX_SIZE.height

  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <DialogContent className="sm:max-w-md">
        <DialogHeader>
          <DialogTitle>Browser size</DialogTitle>
          <DialogDescription>
            A fixed size keeps the page exactly that big, whatever your window does. Pick the size of your stream and YouTube gets the page with no bars.
          </DialogDescription>
        </DialogHeader>
        <div className="grid gap-1">
          {PRESETS.map((preset) => (
            <button
              key={preset.label}
              className={cn(
                'flex items-center justify-between rounded-md border px-3 py-2 text-left text-[13px] outline-none hover:bg-accent focus-visible:ring-2 focus-visible:ring-ring',
                same(preset.size, current) && 'border-primary bg-accent',
              )}
              onClick={() => setScreenSize(preset.size)}
            >
              <span className="tabular font-medium">{preset.label}</span>
              <span className="text-xs text-muted-foreground">{preset.detail}</span>
            </button>
          ))}
        </div>
        <div className="grid gap-1.5">
          <Label>Your own size</Label>
          <div className="flex items-center gap-2">
            <Input aria-label="Width" inputMode="numeric" value={width} onChange={(e) => setWidth(e.target.value.replace(/\D/g, ''))} className="tabular" />
            <span className="text-muted-foreground">×</span>
            <Input aria-label="Height" inputMode="numeric" value={height} onChange={(e) => setHeight(e.target.value.replace(/\D/g, ''))} className="tabular" />
            <Button variant="outline" disabled={!valid} onClick={() => setScreenSize(custom)}>Use</Button>
          </div>
          <p className="text-xs text-muted-foreground">Up to {MAX_SIZE.width} × {MAX_SIZE.height}. Odd numbers are rounded to even ones for the video.</p>
        </div>
        <DialogFooter>
          <span className="tabular mr-auto self-center text-xs text-muted-foreground">
            Now {state?.viewport.width} × {state?.viewport.height}{current ? ', fixed' : ''}
          </span>
          <Button onClick={() => setOpen(false)}>Done</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
