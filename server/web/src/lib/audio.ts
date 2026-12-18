const START_DELAY = 0.08
const MAX_LAG = 0.35

export const audioSupported = typeof AudioDecoder !== 'undefined'

// Plays the server's Opus packets, scheduling each one just behind the live edge
class RemoteAudio {
  private ctx: AudioContext | null = null
  private gain: GainNode | null = null
  private decoder: AudioDecoder | null = null
  private ws: WebSocket | null = null
  private nextTime = 0
  private timestamp = 0

  async start() {
    this.ctx = new AudioContext({ sampleRate: 48000, latencyHint: 'interactive' })
    await this.ctx.resume()
    this.gain = this.ctx.createGain()
    this.gain.connect(this.ctx.destination)
    this.decoder = new AudioDecoder({
      output: (data) => this.play(data),
      error: () => this.stop(),
    })
    this.decoder.configure({ codec: 'opus', sampleRate: 48000, numberOfChannels: 2 })
    const scheme = location.protocol === 'https:' ? 'wss' : 'ws'
    const ws = new WebSocket(`${scheme}://${location.host}/ws/audio`)
    ws.binaryType = 'arraybuffer'
    ws.onmessage = ({ data }) => {
      if (this.decoder?.state !== 'configured') return
      this.decoder.decode(new EncodedAudioChunk({ type: 'key', timestamp: this.timestamp, data }))
      this.timestamp += 20000
    }
    this.ws = ws
  }

  private play(data: AudioData) {
    const { ctx, gain } = this
    if (!ctx || !gain) {
      data.close()
      return
    }
    const buffer = ctx.createBuffer(data.numberOfChannels, data.numberOfFrames, data.sampleRate)
    for (let channel = 0; channel < data.numberOfChannels; channel++) {
      const target = new Float32Array(data.numberOfFrames)
      data.copyTo(target, { planeIndex: channel, format: 'f32-planar' })
      buffer.copyToChannel(target, channel)
    }
    data.close()
    const now = ctx.currentTime
    if (this.nextTime < now || this.nextTime > now + MAX_LAG) this.nextTime = now + START_DELAY
    const source = ctx.createBufferSource()
    source.buffer = buffer
    source.connect(gain)
    source.start(this.nextTime)
    this.nextTime += buffer.duration
  }

  stop() {
    this.ws?.close()
    this.ws = null
    if (this.decoder?.state === 'configured') this.decoder.close()
    this.decoder = null
    this.ctx?.close()
    this.ctx = null
    this.gain = null
    this.nextTime = 0
  }
}

export const remoteAudio = new RemoteAudio()
