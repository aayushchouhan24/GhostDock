import { useEffect, useRef, useState } from 'react'
import { ArrowLeft, ArrowRight, Bookmark, Camera, Copy, ExternalLink, FileDown, Image, RotateCw, VenetianMask } from 'lucide-react'
import { toast } from 'sonner'
import { NewTabPage } from '@/components/browser/new-tab-page'
import {
  ContextMenu,
  ContextMenuContent,
  ContextMenuItem,
  ContextMenuSeparator,
  ContextMenuTrigger,
} from '@/components/ui/context-menu'
import { useActiveTab, useBrowserState, useConnection, useHasFrame } from '@/lib/hooks'
import { remote } from '@/lib/remote'

const BUTTONS = ['left', 'middle', 'right']
const INPUT_INTERVAL_MS = 12
const LOCKED_INTERVAL_MS = 6
const WHEEL_INTERVAL_MS = 16

type Inspected = { link: string | null; image: string | null; selection: string; editable: boolean }
const NOTHING: Inspected = { link: null, image: null, selection: '', editable: false }
// A tap asks what is under the finger, so a text box can bring up the phone's keyboard
const TAP_REQUEST = -1
// The hidden field always holds one space, so a backspace on an empty field still shows up
const SENTINEL = ' '
export const OPEN_KEYBOARD = 'ghostdock:keyboard'

async function lockPointer(canvas: HTMLCanvasElement) {
  const request = canvas.requestPointerLock.bind(canvas) as (options?: { unadjustedMovement: boolean }) => Promise<void> | void
  try {
    await request({ unadjustedMovement: true })
  } catch {
    // Some systems refuse raw mouse input, so fall back to normal lock
    await Promise.resolve(request()).catch(() => {})
  }
}

const mods = (e: MouseEvent | KeyboardEvent) => ({ alt: e.altKey, ctrl: e.ctrlKey, meta: e.metaKey, shift: e.shiftKey })

function keyPayload(e: KeyboardEvent, type: 'keyDown' | 'keyUp') {
  const printable = e.key.length === 1 && !e.ctrlKey && !e.metaKey
  const text = printable ? e.key : e.key === 'Enter' ? '\r' : undefined
  return {
    t: 'key',
    type: type === 'keyDown' && !text ? 'rawKeyDown' : type,
    key: e.key,
    code: e.code,
    keyCode: e.keyCode,
    text: type === 'keyDown' ? text : undefined,
    ...mods(e),
  }
}

// Phone keyboards don't send usable key events, so typing is read from what changed in the hidden field
function sendTyped(field: HTMLInputElement) {
  const value = field.value
  if (value === SENTINEL) return
  if (!value.startsWith(SENTINEL)) {
    remote.send({ t: 'key', type: 'rawKeyDown', key: 'Backspace', code: 'Backspace', keyCode: 8 })
    remote.send({ t: 'key', type: 'keyUp', key: 'Backspace', code: 'Backspace', keyCode: 8 })
  } else {
    remote.send({ t: 'text', text: value.slice(SENTINEL.length) })
  }
  field.value = SENTINEL
}

export function Stage({ canvasRef, onShortcut }: {
  canvasRef: React.RefObject<HTMLCanvasElement | null>
  onShortcut: (e: KeyboardEvent) => boolean
}) {
  const stageRef = useRef<HTMLDivElement>(null)
  const fitRef = useRef<() => void>(() => {})
  const state = useBrowserState()
  const game = state?.game ?? null
  const size = state?.settings.size ?? null
  const tab = useActiveTab()
  const connection = useConnection()
  const hasFrame = useHasFrame()
  const [info, setInfo] = useState<Inspected>(NOTHING)
  const typeRef = useRef<HTMLInputElement>(null)
  const shortcutRef = useRef(onShortcut)
  shortcutRef.current = onShortcut
  const blank = tab?.url === 'about:blank'

  useEffect(() => {
    const canvas = canvasRef.current
    const stage = stageRef.current
    if (!canvas || !stage) return
    remote.attach(canvas)

    const viewport = () => remote.state?.viewport ?? { width: canvas.clientWidth, height: canvas.clientHeight }
    // While locked the pointer has no position, so one is built up from raw movement
    const virtual = { x: 0, y: 0 }
    const isLocked = () => document.pointerLockElement === canvas
    const toRemote = (e: MouseEvent) => {
      if (isLocked()) return { x: virtual.x, y: virtual.y }
      // A fixed size can differ in shape from the window, so the picture sits inside it with bars
      const rect = canvas.getBoundingClientRect()
      const { width, height } = viewport()
      const scale = Math.min(rect.width / width, rect.height / height)
      const left = rect.left + (rect.width - width * scale) / 2
      const top = rect.top + (rect.height - height * scale) / 2
      return { x: (e.clientX - left) / scale, y: (e.clientY - top) / scale }
    }

    let clickCount = 1
    let lastDown = { at: 0, x: 0, y: 0 }
    let touch: { x: number; y: number; moved: boolean; start: { x: number; y: number } } | null = null
    let move: Record<string, unknown> | null = null
    let moveTimer = 0
    let wheel: { x: number; y: number; deltaX: number; deltaY: number } | null = null
    let wheelTimer = 0

    const pointerDown = (e: PointerEvent) => {
      canvas.focus()
      if (remote.state?.locked && !isLocked()) lockPointer(canvas)
      else if (!isLocked()) canvas.setPointerCapture(e.pointerId)
      const point = toRemote(e)
      if (e.pointerType === 'touch') {
        touch = { x: e.clientX, y: e.clientY, moved: false, start: point }
        return
      }
      const repeat = e.timeStamp - lastDown.at < 400 && Math.hypot(point.x - lastDown.x, point.y - lastDown.y) < 5
      clickCount = repeat ? clickCount + 1 : 1
      lastDown = { at: e.timeStamp, ...point }
      remote.send({ t: 'mouse', type: 'mousePressed', ...point, button: BUTTONS[e.button], buttons: e.buttons, clickCount, ...mods(e) })
    }

    const pointerUp = (e: PointerEvent) => {
      if (e.pointerType === 'touch') {
        if (touch && !touch.moved) {
          const { x, y } = touch.start
          remote.send({ t: 'mouse', type: 'mousePressed', x, y, button: 'left', buttons: 1, clickCount: 1 })
          remote.send({ t: 'mouse', type: 'mouseReleased', x, y, button: 'left', clickCount: 1 })
          remote.send({ t: 'inspect', reqId: TAP_REQUEST, x, y })
        }
        touch = null
        return
      }
      remote.send({ t: 'mouse', type: 'mouseReleased', ...toRemote(e), button: BUTTONS[e.button], buttons: e.buttons, clickCount, ...mods(e) })
    }

    const pointerMove = (e: PointerEvent) => {
      if (e.pointerType === 'touch') {
        if (!touch) return
        const dx = touch.x - e.clientX
        const dy = touch.y - e.clientY
        if (Math.hypot(dx, dy) < 4) return
        touch = { ...touch, x: e.clientX, y: e.clientY, moved: true }
        remote.send({ t: 'wheel', ...touch.start, deltaX: dx * 2, deltaY: dy * 2 })
        return
      }
      const pressed = BUTTONS[Math.log2(e.buttons & -e.buttons)] ?? 'none'
      const locked = isLocked()
      if (locked) {
        virtual.x += e.movementX
        virtual.y += e.movementY
      } else {
        Object.assign(virtual, toRemote(e))
      }
      move = { t: 'mouse', type: 'mouseMoved', x: virtual.x, y: virtual.y, button: pressed, buttons: e.buttons, ...mods(e) }
      moveTimer ||= window.setTimeout(() => {
        moveTimer = 0
        if (move) remote.send(move as { t: string })
      }, locked ? LOCKED_INTERVAL_MS : INPUT_INTERVAL_MS)
    }

    const onRemoteLock = ({ locked }: { locked: boolean }) => {
      if (locked && !isLocked()) lockPointer(canvas)
      if (!locked && isLocked()) document.exitPointerLock()
    }

    const onLocalLock = () => {
      if (!isLocked() && remote.state?.locked) remote.send({ t: 'lock-exit' })
    }

    const onWheel = (e: WheelEvent) => {
      e.preventDefault()
      const unit = e.deltaMode === 1 ? 16 : 1
      const point = toRemote(e)
      wheel = {
        ...point,
        deltaX: (wheel?.deltaX ?? 0) + e.deltaX * unit,
        deltaY: (wheel?.deltaY ?? 0) + e.deltaY * unit,
      }
      wheelTimer ||= window.setTimeout(() => {
        wheelTimer = 0
        if (wheel) remote.send({ t: 'wheel', ...wheel })
        wheel = null
      }, WHEEL_INTERVAL_MS)
    }

    const keyDown = (e: KeyboardEvent) => {
      if (shortcutRef.current(e)) return
      const combo = e.ctrlKey || e.metaKey
      const key = e.key.toLowerCase()
      if (combo && key === 'v') return
      if (combo && key === 'c') setTimeout(() => remote.send({ t: 'copy' }), 80)
      e.preventDefault()
      remote.send(keyPayload(e, 'keyDown'))
    }

    const keyUp = (e: KeyboardEvent) => {
      e.preventDefault()
      remote.send(keyPayload(e, 'keyUp'))
    }

    const paste = (e: ClipboardEvent) => {
      if (document.activeElement !== canvas) return
      e.preventDefault()
      const text = e.clipboardData?.getData('text')
      if (text) remote.send({ t: 'text', text })
    }

    const contextMenu = (e: MouseEvent) => {
      const point = toRemote(e)
      setInfo(NOTHING)
      remote.send({ t: 'inspect', reqId: Date.now(), ...point })
    }

    const offLock = remote.on<{ locked: boolean }>('lock', onRemoteLock)
    document.addEventListener('pointerlockchange', onLocalLock)
    const offInspected = remote.on<Inspected & { reqId: number }>('inspected', (result) => {
      if (result.reqId !== TAP_REQUEST) return setInfo(result)
      const field = typeRef.current
      if (!field) return
      if (result.editable) {
        field.value = SENTINEL
        field.focus({ preventScroll: true })
      } else if (document.activeElement === field) {
        field.blur()
      }
    })
    const offCopied = remote.on<{ text: string }>('copied', ({ text }) => {
      if (text) navigator.clipboard?.writeText(text).catch(() => {})
    })

    // Phones only open the keyboard from inside a tap, so the toolbar button focuses the field right away
    const openKeyboard = () => {
      const field = typeRef.current
      if (!field) return
      field.value = SENTINEL
      field.focus({ preventScroll: true })
    }
    window.addEventListener(OPEN_KEYBOARD, openKeyboard)

    canvas.addEventListener('pointerdown', pointerDown)
    canvas.addEventListener('pointerup', pointerUp)
    canvas.addEventListener('pointermove', pointerMove)
    canvas.addEventListener('wheel', onWheel, { passive: false })
    canvas.addEventListener('keydown', keyDown)
    canvas.addEventListener('keyup', keyUp)
    canvas.addEventListener('contextmenu', contextMenu)
    document.addEventListener('paste', paste)

    // Game mode renders fewer pixels and lets the canvas scale them up
    const fit = () => {
      const { clientWidth, clientHeight } = stage
      if (!clientWidth || !clientHeight) return
      const width = remote.state?.game
      const fixed = remote.state?.settings.size
      if (width) remote.setViewport(width, Math.round((width * clientHeight) / clientWidth / 2) * 2)
      else if (fixed) remote.setViewport(fixed.width, fixed.height)
      else remote.setViewport(clientWidth, clientHeight)
    }
    fitRef.current = fit
    let fitTimer = 0
    const observer = new ResizeObserver(() => {
      clearTimeout(fitTimer)
      fitTimer = window.setTimeout(fit, 120)
    })
    observer.observe(stage)
    fit()

    return () => {
      observer.disconnect()
      window.removeEventListener(OPEN_KEYBOARD, openKeyboard)
      offLock()
      document.removeEventListener('pointerlockchange', onLocalLock)
      offInspected()
      offCopied()
      canvas.removeEventListener('pointerdown', pointerDown)
      canvas.removeEventListener('pointerup', pointerUp)
      canvas.removeEventListener('pointermove', pointerMove)
      canvas.removeEventListener('wheel', onWheel)
      canvas.removeEventListener('keydown', keyDown)
      canvas.removeEventListener('keyup', keyUp)
      canvas.removeEventListener('contextmenu', contextMenu)
      document.removeEventListener('paste', paste)
    }
  }, [canvasRef])

  useEffect(() => fitRef.current(), [game, size?.width, size?.height])

  const copy = (text: string, message: string) => {
    navigator.clipboard?.writeText(text).then(() => toast.success(message), () => toast.error('Your browser blocked clipboard access.'))
  }
  const openInTab = (url: string, incognito = false) => remote.send({ t: 'tab-new', url, incognito })

  return (
    <ContextMenu>
      <ContextMenuTrigger id="stage" className="relative block min-h-0 flex-1 overflow-hidden bg-neutral-100 dark:bg-black" ref={stageRef}>
        <canvas
          ref={canvasRef}
          tabIndex={0}
          aria-label="Remote browser screen"
          className="block size-full touch-none object-contain outline-none"
        />
        <input
          ref={typeRef}
          aria-label="Type into the page"
          autoCapitalize="off"
          autoCorrect="off"
          autoComplete="off"
          spellCheck={false}
          defaultValue={SENTINEL}
          className="pointer-events-none absolute bottom-0 left-0 size-px text-base opacity-0"
          onInput={(e) => {
            const field = e.currentTarget
            if ((e.nativeEvent as InputEvent).isComposing) return
            sendTyped(field)
          }}
          onCompositionEnd={(e) => sendTyped(e.currentTarget)}
          onKeyDown={(e) => {
            if (e.key !== 'Enter') return
            e.preventDefault()
            remote.send({ t: 'key', type: 'keyDown', key: 'Enter', code: 'Enter', keyCode: 13, text: '\r' })
            remote.send({ t: 'key', type: 'keyUp', key: 'Enter', code: 'Enter', keyCode: 13 })
          }}
        />
        {blank && <NewTabPage />}
        {!hasFrame && !blank && (
          <p className="absolute inset-0 grid place-items-center text-[13px] text-muted-foreground" role="status">
            {connection === 'lost' ? 'Connection lost. Reconnecting.' : 'Connecting to the browser'}
          </p>
        )}
      </ContextMenuTrigger>
      <ContextMenuContent className="w-56">
        {info.link && (
          <>
            <ContextMenuItem onClick={() => openInTab(info.link!)}><ExternalLink /> Open link in new tab</ContextMenuItem>
            <ContextMenuItem onClick={() => openInTab(info.link!, true)}><VenetianMask /> Open link in incognito</ContextMenuItem>
            <ContextMenuItem onClick={() => copy(info.link!, 'Link copied')}><Copy /> Copy link</ContextMenuItem>
            <ContextMenuSeparator />
          </>
        )}
        {info.image && (
          <>
            <ContextMenuItem onClick={() => openInTab(info.image!)}><Image /> Open image in new tab</ContextMenuItem>
            <ContextMenuItem onClick={() => copy(info.image!, 'Image address copied')}><Copy /> Copy image address</ContextMenuItem>
            <ContextMenuSeparator />
          </>
        )}
        {info.selection && (
          <>
            <ContextMenuItem onClick={() => copy(info.selection, 'Copied')}><Copy /> Copy</ContextMenuItem>
            <ContextMenuSeparator />
          </>
        )}
        <ContextMenuItem disabled={!tab?.canGoBack} onClick={() => remote.send({ t: 'back' })}><ArrowLeft /> Back</ContextMenuItem>
        <ContextMenuItem disabled={!tab?.canGoForward} onClick={() => remote.send({ t: 'forward' })}><ArrowRight /> Forward</ContextMenuItem>
        <ContextMenuItem onClick={() => remote.send({ t: 'reload' })}><RotateCw /> Reload</ContextMenuItem>
        <ContextMenuSeparator />
        <ContextMenuItem onClick={() => remote.send({ t: 'bookmark', url: tab?.url, title: tab?.title })}><Bookmark /> Bookmark page</ContextMenuItem>
        <ContextMenuItem onClick={() => remote.send({ t: 'save-pdf' })}><FileDown /> Save as PDF</ContextMenuItem>
        <ContextMenuItem onClick={() => remote.send({ t: 'save-screenshot' })}><Camera /> Save screenshot</ContextMenuItem>
      </ContextMenuContent>
    </ContextMenu>
  )
}
