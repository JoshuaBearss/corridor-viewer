// Small shared helpers (no dependencies).

export const TAU = Math.PI * 2;
export const DEG = Math.PI / 180;

export const clamp = (v, a, b) => Math.min(b, Math.max(a, v));
export const lerp = (a, b, t) => a + (b - a) * t;
export function smoothstep(a, b, x) {
  const t = clamp((x - a) / (b - a), 0, 1);
  return t * t * (3 - 2 * t);
}

/** Normalize an angle to (-PI, PI]. */
export function normAngle(a) {
  a %= TAU;
  if (a <= -Math.PI) a += TAU;
  else if (a > Math.PI) a -= TAU;
  return a;
}

let uidCounter = 0;
export function uid(prefix = 'id') {
  uidCounter = (uidCounter + 1) % 1e6;
  return `${prefix}_${Date.now().toString(36)}${uidCounter.toString(36)}${Math.random().toString(36).slice(2, 6)}`;
}

export function fmtNum(n, d = 2) {
  if (!Number.isFinite(n)) return '—';
  return n.toLocaleString('en-US', { minimumFractionDigits: d, maximumFractionDigits: d });
}

export function fmtInt(n) {
  return Number.isFinite(n) ? Math.round(n).toLocaleString('en-US') : '—';
}

export function fmtBytes(b) {
  if (!Number.isFinite(b)) return '—';
  const u = ['B', 'KB', 'MB', 'GB'];
  let i = 0;
  while (b >= 1024 && i < u.length - 1) { b /= 1024; i++; }
  return `${b.toFixed(i ? 1 : 0)} ${u[i]}`;
}

export function basename(p) { return String(p).split(/[\\/]/).pop(); }
export function extOf(name) {
  const m = /\.([^.\\/]+)$/.exec(String(name));
  return m ? m[1].toLowerCase() : '';
}
export function stripExt(name) { return String(name).replace(/\.[^.\\/]+$/, ''); }

export function downloadBlob(blob, filename) {
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 60_000);
}

export const nextFrame = () => new Promise((r) => requestAnimationFrame(() => r()));
export const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
/**
 * Yield to the event loop so the UI can repaint during long work. Uses a MessageChannel task: setTimeout(0) is
 * clamped to >= 4 ms after a few nested calls and to ~1 s in background tabs, which made long loads idle.
 */
const yieldQueue = [];
let yieldPort = null;
export const yieldUI = () => new Promise((r) => {
  if (typeof MessageChannel === 'undefined') { setTimeout(r, 0); return; }
  if (!yieldPort) {
    const ch = new MessageChannel();
    ch.port1.onmessage = () => { const f = yieldQueue.shift(); if (f) f(); };
    yieldPort = ch.port2;
  }
  yieldQueue.push(r);
  yieldPort.postMessage(0);
});

export function debounce(fn, ms) {
  let t = 0;
  return (...args) => { clearTimeout(t); t = setTimeout(() => fn(...args), ms); };
}

export function throttle(fn, ms) {
  let last = 0, t = 0, pending = null;
  return (...args) => {
    const now = performance.now();
    pending = args;
    if (now - last >= ms) { last = now; fn(...args); pending = null; }
    else if (!t) {
      t = setTimeout(() => { t = 0; last = performance.now(); if (pending) fn(...pending); pending = null; }, ms - (now - last));
    }
  };
}

/** sRGB hex string <-> [r,g,b] in 0..1 (sRGB). */
export function hexToRgb(hex) {
  const h = String(hex).replace('#', '');
  const v = parseInt(h.length === 3 ? h.split('').map((c) => c + c).join('') : h, 16);
  return [((v >> 16) & 255) / 255, ((v >> 8) & 255) / 255, (v & 255) / 255];
}
export function rgbToHex(rgb) {
  return '#' + rgb.map((c) => clamp(Math.round(c * 255), 0, 255).toString(16).padStart(2, '0')).join('');
}
export function srgbToLinear(c) { return c <= 0.04045 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4); }
export function linearToSrgb(c) { return c <= 0.0031308 ? c * 12.92 : 1.055 * Math.pow(c, 1 / 2.4) - 0.055; }

export function rgbToHsv([r, g, b]) {
  const mx = Math.max(r, g, b), mn = Math.min(r, g, b), d = mx - mn;
  let h = 0;
  if (d > 1e-9) {
    if (mx === r) h = ((g - b) / d) % 6;
    else if (mx === g) h = (b - r) / d + 2;
    else h = (r - g) / d + 4;
    h *= 60;
    if (h < 0) h += 360;
  }
  return [h, mx > 0 ? d / mx : 0, mx];
}

export function median(values) {
  if (!values.length) return NaN;
  const a = Float64Array.from(values).sort();
  const m = a.length >> 1;
  return a.length % 2 ? a[m] : (a[m - 1] + a[m]) / 2;
}

/** Escape text for safe insertion into HTML. */
export function esc(s) {
  return String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}

/** Binary search: largest index i with arr[i] <= x (arr ascending). Returns -1 if x < arr[0]. */
export function upperIndex(arr, x, n = arr.length) {
  let lo = 0, hi = n - 1, ans = -1;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    if (arr[mid] <= x) { ans = mid; lo = mid + 1; } else hi = mid - 1;
  }
  return ans;
}

/** Growable typed array builder. */
export class Grow {
  constructor(Type, cap = 1024) { this.Type = Type; this.a = new Type(cap); this.n = 0; }
  push(v) { if (this.n >= this.a.length) this._grow(this.n + 1); this.a[this.n++] = v; }
  push3(x, y, z) {
    if (this.n + 3 > this.a.length) this._grow(this.n + 3);
    const a = this.a; a[this.n] = x; a[this.n + 1] = y; a[this.n + 2] = z; this.n += 3;
  }
  _grow(min) {
    let cap = this.a.length * 2;
    while (cap < min) cap *= 2;
    const b = new this.Type(cap); b.set(this.a.subarray(0, this.n)); this.a = b;
  }
  result() { return this.a.slice(0, this.n); }
}

/**
 * If the origin [E, N] is more than `limit` units outside the box around all `boxes` ({minE, minN, maxE, maxN}),
 * return the center [E, N] of that box, else null.
 */
export function farFrom(origin, boxes, limit = 20000) {
  if (!boxes.length) return null;
  const lo = (k) => Math.min(...boxes.map((b) => b[k])), hi = (k) => Math.max(...boxes.map((b) => b[k]));
  const minE = lo('minE'), minN = lo('minN'), maxE = hi('maxE'), maxN = hi('maxN');
  if (![minE, minN, maxE, maxN].every(Number.isFinite)) return null;
  const dE = Math.max(minE - origin[0], 0, origin[0] - maxE), dN = Math.max(minN - origin[1], 0, origin[1] - maxN);
  return Math.hypot(dE, dN) > limit ? [(minE + maxE) / 2, (minN + maxN) / 2] : null;
}
