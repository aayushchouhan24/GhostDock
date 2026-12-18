import { spawn } from 'node:child_process';
import { WebSocket } from 'ws';

const MAX_BUFFERED = 256 * 1024;

// Pulls Opus packets out of ffmpeg's Ogg stream so the client can decode them with WebCodecs
class OggPackets {
  buffer = Buffer.alloc(0);
  pending = [];
  seen = 0;

  constructor(onPacket) {
    this.onPacket = onPacket;
  }

  push(chunk) {
    this.buffer = this.buffer.length ? Buffer.concat([this.buffer, chunk]) : chunk;
    for (;;) {
      const start = this.buffer.indexOf('OggS');
      if (start < 0 || this.buffer.length < start + 27) return;
      const segments = this.buffer[start + 26];
      const dataStart = start + 27 + segments;
      if (this.buffer.length < dataStart) return;
      const table = this.buffer.subarray(start + 27, dataStart);
      const size = table.reduce((sum, n) => sum + n, 0);
      if (this.buffer.length < dataStart + size) return;
      let offset = dataStart;
      for (const lace of table) {
        this.pending.push(this.buffer.subarray(offset, offset + lace));
        offset += lace;
        if (lace < 255) this.flush();
      }
      this.buffer = this.buffer.subarray(dataStart + size);
    }
  }

  flush() {
    const packet = Buffer.concat(this.pending);
    this.pending = [];
    // the first two packets are the OpusHead and OpusTags headers
    if (++this.seen > 2) this.onPacket(packet);
  }
}

class AudioStream {
  listeners = new Set();
  ffmpeg = null;

  add(socket) {
    this.listeners.add(socket);
    socket.on('close', () => {
      this.listeners.delete(socket);
      if (this.listeners.size === 0) this.stop();
    });
    this.start();
  }

  start() {
    if (this.ffmpeg) return;
    const parser = new OggPackets((packet) => {
      for (const socket of this.listeners) {
        if (socket.readyState === WebSocket.OPEN && socket.bufferedAmount < MAX_BUFFERED) socket.send(packet);
      }
    });
    const child = spawn(
      'ffmpeg',
      [
        '-hide_banner', '-loglevel', 'error', '-fflags', 'nobuffer', '-flags', 'low_delay',
        '-f', 'pulse', '-fragment_size', '1920', '-i', 'deadshot.monitor',
        '-c:a', 'libopus', '-b:a', '128k', '-ar', '48000', '-ac', '2',
        '-application', 'audio', '-frame_duration', '20',
        '-page_duration', '20000', '-flush_packets', '1', '-f', 'ogg', 'pipe:1',
      ],
      { stdio: ['ignore', 'pipe', 'inherit'] },
    );
    child.stdout.on('data', (chunk) => parser.push(chunk));
    child.on('error', (err) => console.error('audio', err.message));
    child.on('close', () => {
      this.ffmpeg = null;
      if (this.listeners.size > 0) setTimeout(() => this.listeners.size > 0 && this.start(), 1000);
    });
    this.ffmpeg = child;
  }

  stop() {
    this.ffmpeg?.kill('SIGTERM');
  }
}

export const audioStream = new AudioStream();
