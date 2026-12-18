export type Tab = {
  id: string
  url: string
  title: string
  favicon: string
  loading: boolean
  incognito: boolean
  background: boolean
  active: boolean
  zoom: number
  canGoBack: boolean
  canGoForward: boolean
}

export type Download = {
  id: string
  name: string
  url: string
  status: 'downloading' | 'complete' | 'failed'
  received: number
  total: number
  at: number
}

export type Bookmark = { url: string; title: string; at: number }
export type Quality = 'auto' | 'fast' | 'sharp'

export type LiveQuality = '720p30' | '720p60' | '1080p30' | '1080p60' | '1440p30' | '1440p60'
export type LiveFit = 'fit' | 'fill' | 'stretch'
export type LiveShape = 'landscape' | 'portrait'
export type Size = { width: number; height: number }
export type LiveState = {
  status: 'off' | 'starting' | 'live' | 'reconnecting' | 'error'
  since: number | null
  quality: LiveQuality | null
  fit: LiveFit | null
  shape: LiveShape | null
  sound: boolean
  error: string
  fps: number
  kbps: number
  savedKey: boolean
}

export type BrowserState = {
  connected: boolean
  live: LiveState
  viewport: { width: number; height: number }
  viewers: number
  game: number | null
  locked: boolean
  tabs: Tab[]
  settings: { searchEngine: string; quality: Quality; homepage: string; size: Size | null }
  bookmarks: Bookmark[]
  downloads: Download[]
  topSites: { url: string; title: string }[]
  canReopen: boolean
}

export type Connection = 'connecting' | 'live' | 'lost'
export type Stats = { fps: number; kbps: number; rtt: number | null }

type Message = { t: string; [key: string]: unknown }
type Handler = (msg: never) => void

const MAX_DECODE_QUEUE = 6
const FRAME_US = 16667

// Video bypasses React entirely: frames are decoded and drawn straight to the canvas
class Remote {
  state: BrowserState | null = null
  connection: Connection = 'connecting'
  stats: Stats = { fps: 0, kbps: 0, rtt: null }
  hasFrame = false

  private ws: WebSocket | null = null
  private canvas: HTMLCanvasElement | null = null
  private ctx: CanvasRenderingContext2D | null = null
  private listeners = new Set<() => void>()
  private handlers = new Map<string, Set<Handler>>()
  private retry = 0
  private decoder: VideoDecoder | null = null
  private timestamp = 0
  private waitingForKey = true
  private frames = 0
  private bytes = 0
  private pingId = 0
  private pingAt = 0
  private started = false
  private pendingViewport: Record<string, number> | null = null

  subscribe = (fn: () => void) => {
    this.listeners.add(fn)
    return () => this.listeners.delete(fn)
  }

  getState = () => this.state
  getConnection = () => this.connection
  getStats = () => this.stats
  getHasFrame = () => this.hasFrame

  private notify() {
    for (const fn of this.listeners) fn()
  }

  on<T>(type: string, fn: (msg: T) => void) {
    const set = this.handlers.get(type) ?? new Set<Handler>()
    set.add(fn as Handler)
    this.handlers.set(type, set)
    return () => {
      set.delete(fn as Handler)
    }
  }

  attach(canvas: HTMLCanvasElement) {
    this.canvas = canvas
    this.ctx = canvas.getContext('2d', { alpha: false, desynchronized: true })
  }

  start() {
    if (this.started) return
    this.started = true
    this.connect()
    setInterval(() => this.tick(), 1000)
    setInterval(() => this.ping(), 3000)
  }

  send(msg: Message) {
    if (this.ws?.readyState === WebSocket.OPEN) this.ws.send(JSON.stringify(msg))
  }

  setViewport(width: number, height: number) {
    const size = { width, height }
    if (this.ws?.readyState === WebSocket.OPEN) this.send({ t: 'viewport', ...size })
    else this.pendingViewport = size
  }

  private connect() {
    const scheme = location.protocol === 'https:' ? 'wss' : 'ws'
    const ws = new WebSocket(`${scheme}://${location.host}/ws`)
    ws.binaryType = 'arraybuffer'
    this.ws = ws
    ws.onopen = () => {
      this.retry = 0
      this.connection = 'live'
      if (this.pendingViewport) {
        this.send({ t: 'viewport', ...this.pendingViewport })
        this.pendingViewport = null
      }
      this.ping()
      this.notify()
    }
    ws.onclose = ({ code }) => {
      if (code === 4401) {
        location.replace('/')
        return
      }
      this.connection = 'lost'
      this.hasFrame = false
      this.waitingForKey = true
      this.notify()
      setTimeout(() => this.connect(), Math.min(500 * 2 ** this.retry++, 6000))
    }
    ws.onmessage = ({ data }) => {
      if (data instanceof ArrayBuffer) this.onFrame(data)
      else this.onMessage(JSON.parse(data))
    }
  }

  private startDecoder() {
    const decoder = new VideoDecoder({
      output: (frame) => this.draw(frame),
      error: () => {
        this.decoder = null
        this.waitingForKey = true
        this.send({ t: 'keyframe' })
      },
    })
    decoder.configure({ codec: 'avc1.42E034', optimizeForLatency: true })
    this.decoder = decoder
    return decoder
  }

  private onFrame(data: ArrayBuffer) {
    if (typeof VideoDecoder === 'undefined') {
      this.onMessage({ t: 'error', text: 'This browser cannot play the stream. Use a current version of Chrome, Edge, Firefox or Safari.' })
      return
    }
    const key = new Uint8Array(data, 0, 1)[0] === 1
    this.bytes += data.byteLength
    this.frames += 1
    const decoder = this.decoder ?? this.startDecoder()
    // A frame that arrives too late is skipped, by waiting for the next full one
    if (decoder.decodeQueueSize > MAX_DECODE_QUEUE) this.waitingForKey = true
    if (key) this.waitingForKey = false
    if (this.waitingForKey) return
    this.timestamp += FRAME_US
    decoder.decode(new EncodedVideoChunk({ type: key ? 'key' : 'delta', timestamp: this.timestamp, data: new Uint8Array(data, 1) }))
  }

  private draw(frame: VideoFrame) {
    const { canvas, ctx } = this
    if (canvas && ctx) {
      if (canvas.width !== frame.displayWidth || canvas.height !== frame.displayHeight) {
        canvas.width = frame.displayWidth
        canvas.height = frame.displayHeight
      }
      ctx.drawImage(frame, 0, 0)
    }
    frame.close()
    if (!this.hasFrame) {
      this.hasFrame = true
      this.notify()
    }
  }

  private onMessage(msg: Message) {
    if (msg.t === 'state') {
      this.state = msg as unknown as BrowserState
      this.notify()
    } else if (msg.t === 'pong') {
      this.stats = { ...this.stats, rtt: Math.round(performance.now() - this.pingAt) }
    }
    for (const fn of this.handlers.get(msg.t) ?? []) (fn as (m: Message) => void)(msg)
  }

  private ping() {
    this.pingAt = performance.now()
    this.send({ t: 'ping', id: ++this.pingId })
  }

  private tick() {
    this.stats = { ...this.stats, fps: this.frames, kbps: Math.round(this.bytes / 1024) }
    this.frames = 0
    this.bytes = 0
    this.notify()
  }
}

export const remote = new Remote()
