import { spawn } from 'node:child_process';
import { EventEmitter } from 'node:events';
import { config } from './config.js';

const FRAME_START = Buffer.from([0, 0, 0, 1, 9]);
const SPS = Buffer.from([0, 0, 0, 1, 0x67]);
const KEYFRAME_SECONDS = 3;
// ffmpeg writes a frame in one go, so a short silence means it is complete
const FRAME_DONE_MS = 4;

// Films one section of the virtual screen as H.264. It only exists while someone is watching
export class VideoStream extends EventEmitter {
  child = null;
  buffer = Buffer.alloc(0);
  doneTimer = null;

  start({ x, width, height }, { fps, crf, maxrate }) {
    this.buffer = Buffer.alloc(0);
    const child = spawn(
      'ffmpeg',
      [
        '-hide_banner', '-loglevel', 'error', '-nostdin', '-fflags', 'nobuffer', '-flags', 'low_delay',
        '-f', 'x11grab', '-draw_mouse', '0', '-framerate', String(fps), '-video_size', `${width}x${height}`, '-i', `${config.display}+${x},0`,
        // Repeats of the last frame are dropped here, which saves encoding work and leaves a true frame rate
        '-vf', 'mpdecimate,scale=out_color_matrix=bt709:out_range=tv,format=yuv420p', '-fps_mode', 'passthrough', '-colorspace', 'bt709', '-color_primaries', 'bt709', '-color_trc', 'bt709',
        // A clock of one tick per frame gives two quick frames the same time, and the second is thrown away
        '-enc_time_base', '1/1000000',
        // By default the GPU encoder holds frames until more arrive, which on a still page means never
        '-c:v', 'h264_nvenc', '-preset', 'p1', '-tune', 'ull', '-zerolatency', '1', '-delay', '0', '-profile:v', 'baseline', '-bf', '0',
        '-rc', 'vbr', '-cq', String(crf), '-b:v', '0', '-maxrate', maxrate, '-bufsize', maxrate, '-g', String(fps * KEYFRAME_SECONDS),
        '-bsf:v', 'dump_extra=freq=keyframe,h264_metadata=aud=insert', '-flush_packets', '1', '-f', 'h264', 'pipe:1',
      ],
      { stdio: ['ignore', 'pipe', 'inherit'] },
    );
    child.stdout.on('data', (chunk) => {
      if (this.child === child) this.push(chunk);
    });
    child.on('error', (err) => console.error('video', err.message));
    child.on('close', () => {
      if (this.child !== child) return;
      this.child = null;
      this.emit('exit');
    });
    this.child = child;
  }

  stop() {
    const { child } = this;
    this.child = null;
    clearTimeout(this.doneTimer);
    child?.kill('SIGKILL');
  }

  // ffmpeg writes one unbroken byte stream, so frames are cut at the delimiter each one starts with
  push(chunk) {
    clearTimeout(this.doneTimer);
    this.buffer = this.buffer.length ? Buffer.concat([this.buffer, chunk]) : chunk;
    for (;;) {
      const next = this.buffer.indexOf(FRAME_START, FRAME_START.length);
      if (next < 0) break;
      this.sendFrame(this.buffer.subarray(0, next));
      this.buffer = this.buffer.subarray(next);
    }
    // A still page sends nothing more, so the last frame cannot wait for the next one to mark its end
    this.doneTimer = setTimeout(() => {
      this.sendFrame(this.buffer);
      this.buffer = Buffer.alloc(0);
    }, FRAME_DONE_MS);
  }

  sendFrame(frame) {
    const isKey = frame.indexOf(SPS) >= 0;
    this.emit('frame', Buffer.concat([Buffer.from([isKey ? 1 : 0]), frame]));
  }
}
