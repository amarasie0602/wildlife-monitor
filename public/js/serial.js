// USB bridge for the real FPGA collar (Nexys A7) using the browser's Web Serial API (Chrome / Edge).
// The authority PC acts as the "base station": it reads frames from the board's USB-UART
// and forwards each one to the server (/api/ingest), exactly as a radio receiver would.
//
// Accepted input (115200 8N1):
//   * 17-byte collar frames:  A6 id state eHi eLo sound temp flags latDeg latMin(3) lonDeg lonMin(3) chk
//   * 9-byte short frames:    A5 id state eHi eLo sound temp flags chk
//   * legacy 1-byte letters from the old SmartDesk bitstream: I (rest) W (walk) S (sleep) F (run)
// Binary frames are checksum-checked here too, and the reader re-synchronises after a bad byte.
import { api } from './api.js';

const LEGACY = new Set(['I', 'W', 'S', 'F']);
const FRAME_LEN = { 0xA5: 9, 0xA6: 17 };
const NAMES = ['REST', 'WALK', 'SLEEP', 'RUN', 'FIGHT'];

export class CollarBridge {
  constructor({ onLog = () => {}, onStatus = () => {}, onFrame = () => {} } = {}) {
    this.onLog = onLog; this.onStatus = onStatus; this.onFrame = onFrame;
    this.port = null; this.reader = null; this.deviceId = 'COL-01';
    this.frames = 0; this.errors = 0; this.buf = []; this.bytes = 0; this.lastBadLog = 0;
  }
  static supported() { return 'serial' in navigator; }
  get connected() { return !!this.port; }

  async connect(deviceId) {
    this.deviceId = deviceId;
    const port = await navigator.serial.requestPort();
    await port.open({ baudRate: 115200 });
    this.port = port; this.frames = 0; this.errors = 0; this.buf = []; this.bytes = 0;
    this.onStatus(true);
    this.onLog(`USB port opened - forwarding frames as ${deviceId}`);
    this.loop();
  }

  async loop() {
    try {
      while (this.port?.readable) {
        this.reader = this.port.readable.getReader();
        try {
          for (;;) {
            const { value, done } = await this.reader.read();
            if (done) break;
            this.bytes += value.length;
            for (const b of value) this.byte(b);
          }
        } finally { this.reader.releaseLock(); }
      }
    } catch (e) { this.onLog('read error: ' + e.message); }
    await this.disconnect(true);
  }

  byte(b) {
    if (this.buf.length) {                                   // inside a binary frame
      this.buf.push(b);
      const need = FRAME_LEN[this.buf[0]];
      if (this.buf.length < need) return;
      const f = this.buf; this.buf = [];
      const chk = f.slice(1, need - 1).reduce((x, y) => x ^ y, 0);
      if (chk === f[need - 1]) return this.send({ bytes: f }, describe(f));
      this.errors++;                                         // bad frame: re-scan the bytes after the start byte
      if (Date.now() - this.lastBadLog > 5000) { this.lastBadLog = Date.now(); this.onLog(`${new Date().toLocaleTimeString()}  bad frame (checksum) - ${this.errors} so far`); }
      for (const x of f.slice(1)) this.byte(x);
      return;
    }
    if (FRAME_LEN[b]) { this.buf = [b]; return; }
    const c = String.fromCharCode(b);
    if (LEGACY.has(c)) this.send({ legacy: c }, `'${c}'`);
  }

  async send(frame, text) {
    try {
      const r = await api('/ingest', { method: 'POST', body: { device_id: this.deviceId, frame } });
      this.frames++;
      this.onLog(`${new Date().toLocaleTimeString()}  ${text}  ->  ${r.state}`);
      this.onFrame(r.state);
    } catch (e) {
      this.errors++;
      this.onLog(`${new Date().toLocaleTimeString()}  ${text}  ->  rejected: ${e.message}`);
    }
  }

  async disconnect(silent) {
    const port = this.port; this.port = null;
    try { await this.reader?.cancel(); } catch { /* already closed */ }
    try { await port?.close(); } catch { /* already closed */ }
    if (port) { this.onStatus(false); this.onLog(silent ? 'board disconnected' : 'USB port closed'); }
  }
}

function describe(f) {
  const st = NAMES[f[2]] || '?', e = (f[3] << 8) | f[4], fl = f[7];
  let s = `#${f[1]} ${st} e=${e} snd=${f[5]}`;
  if (f[0] === 0xA6) {
    s += fl & 32 ? ` ${(f[6] / 4 + 10).toFixed(1)}°C` : ' temp?';
    s += fl & 4 ? ' GPS✓' : ' GPS…';
  }
  if (fl & 1) s += ' 🔫GUNSHOT';
  if (fl & 2) s += ' 📢LOUD';
  return s;
}
