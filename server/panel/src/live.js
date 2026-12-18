import { spawn } from 'node:child_process';
import { EventEmitter } from 'node:events';
import { config } from './config.js';

const YOUTUBE = 'rtmps://a.rtmps.youtube.com:443/live2';
// Sizes are for a landscape stream; a vertical one swaps them
export const LIVE_QUALITY = {
  '720p30': { width: 1280, height: 720, fps: 30, bitrate: 4500 },
  '720p60': { width: 1280, height: 720, fps: 60, bitrate: 6000 },
  '1080p30': { width: 1920, height: 1080, fps: 30, bitrate: 7000 },
  '1080p60': { width: 1920, height: 1080, fps: 60, bitrate: 10000 },
  '1440p30': { width: 2560, height: 1440, fps: 30, bitrate: 12000 },
  '1440p60': { width: 2560, height: 1440, fps: 60, bitrate: 18000 },
};
export const LIVE_FIT = ['fit', 'fill', 'stretch'];
export const LIVE_SHAPE = ['landscape', 'portrait'];

export function liveSize(quality, shape) {
  const { width, height } = LIVE_QUALITY[quality];
  return shape === 'portrait' ? { width: height, height: width } : { width, height };
}

// How the browser's picture is put into the stream's frame when their shapes differ
function fitFilter(fit, width, height) {
  if (fit === 'fill') return `scale=${width}:${height}:force_original_aspect_ratio=increase,crop=${width}:${height}`;
  if (fit === 'stretch') return `scale=${width}:${height}`;
  return `scale=${width}:${height}:force_original_aspect_ratio=decrease,pad=${width}:${height}:(ow-iw)/2:(oh-ih)/2`;
}
const RETRY_MS = 3000;
const MAX_RETRIES = 5;
const KEY_PATTERN = /^[A-Za-z0-9_-]{8,64}$/;

export const validStreamKey = (key) => KEY_PATTERN.test(String(key ?? ''));

// Sends one user's section of the screen to YouTube. It runs on its own, so it keeps going with nobody watching the panel
export class LiveStream extends EventEmitter {
  child = null;
  options = null;
  status = 'off';
  since = null;
  error = '';
  stats = { fps: 0, kbps: 0 };
  retries = 0;
  retryTimer = null;

  constructor(region) {
    super();
    this.region = region;
  }

  get running() {
    return this.status !== 'off' && this.status !== 'error';
  }

  snapshot() {
    return {
      status: this.status,
      since: this.since,
      quality: this.options?.quality ?? null,
      fit: this.options?.fit ?? null,
      shape: this.options?.shape ?? null,
      sound: this.options?.sound ?? false,
      error: this.error,
      ...this.stats,
    };
  }

  set(status, error = '') {
    this.status = status;
    this.error = error;
    this.emit('change');
  }

  get key() {
    return this.options?.key ?? null;
  }

  start({ key, quality, sound, fit, shape }) {
    this.stop();
    this.options = { key, quality, sound, fit, shape };
    this.retries = 0;
    this.since = Date.now();
    this.launch();
  }

  // The window size changed, so the encoder has to start again with the new area
  restart() {
    if (!this.running) return;
    this.kill();
    this.launch();
  }

  stop() {
    clearTimeout(this.retryTimer);
    this.kill();
    this.options = null;
    this.since = null;
    this.stats = { fps: 0, kbps: 0 };
    if (this.status !== 'off') this.set('off');
  }

  kill() {
    const { child } = this;
    this.child = null;
    child?.kill('SIGINT');
    setTimeout(() => child?.kill('SIGKILL'), 3000).unref();
  }

  launch() {
    const { key, quality, sound, fit, shape } = this.options;
    const { fps, bitrate } = LIVE_QUALITY[quality];
    const { width, height } = liveSize(quality, shape);
    const { x, width: w, height: h } = this.region();
    const audio = sound
      ? ['-thread_queue_size', '1024', '-f', 'pulse', '-i', 'deadshot.monitor']
      : ['-f', 'lavfi', '-i', 'anullsrc=r=48000:cl=stereo'];
    const child = spawn(
      'ffmpeg',
      [
        '-hide_banner', '-loglevel', 'error', '-nostdin', '-progress', 'pipe:1', '-stats_period', '2',
        // Sound has to be opened first: the other way round, capture at 60 fps stalls to a few frames a second
        ...audio,
        '-thread_queue_size', '512', '-f', 'x11grab', '-draw_mouse', '0', '-framerate', String(fps), '-video_size', `${w}x${h}`, '-i', `${config.display}+${x},0`,
        '-map', '1:v', '-map', '0:a',
        // YouTube expects a standard size, so the page is fitted, cropped or stretched into it
        '-vf', `${fitFilter(fit, width, height)},setsar=1,format=yuv420p`,
        '-c:v', 'h264_nvenc', '-preset', 'p4', '-tune', 'll', '-profile:v', 'high', '-rc', 'cbr',
        '-b:v', `${bitrate}k`, '-maxrate', `${bitrate}k`, '-bufsize', `${bitrate * 2}k`, '-g', String(fps * 2),
        '-c:a', 'aac', '-b:a', '128k', '-ar', '48000',
        '-f', 'flv', `${YOUTUBE}/${key}`,
      ],
      { stdio: ['ignore', 'pipe', 'pipe'] },
    );
    let lastError = '';
    child.stdout.on('data', (chunk) => this.onProgress(String(chunk)));
    child.stderr.on('data', (chunk) => {
      // ffmpeg may quote the address, and the stream key must never leave the server
      lastError = String(chunk).split(key).join('••••').trim().split('\n').at(-1);
    });
    child.on('error', (err) => {
      lastError = err.message;
    });
    child.on('close', () => {
      if (this.child !== child) return;
      this.child = null;
      this.stats = { fps: 0, kbps: 0 };
      if (this.retries >= MAX_RETRIES) {
        this.set('error', lastError || 'YouTube stopped accepting the stream.');
        return;
      }
      this.retries += 1;
      this.set('reconnecting', lastError);
      this.retryTimer = setTimeout(() => this.options && this.launch(), RETRY_MS);
    });
    this.child = child;
    if (this.status !== 'reconnecting') this.set('starting');
  }

  onProgress(text) {
    const fps = Number(text.match(/fps=([\d.]+)/g)?.at(-1)?.slice(4));
    const kbps = Number(text.match(/bitrate=\s*([\d.]+)kbits/g)?.at(-1)?.replace(/[^\d.]/g, ''));
    if (Number.isFinite(fps)) this.stats.fps = Math.round(fps);
    if (Number.isFinite(kbps)) this.stats.kbps = Math.round(kbps);
    if (this.status !== 'live' && this.stats.kbps > 0) {
      this.retries = 0;
      this.set('live');
    } else {
      this.emit('change');
    }
  }
}
