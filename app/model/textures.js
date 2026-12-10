// Texture library: procedural road textures plus images imported from model files (e.g. FDOT patterns
// embedded in ORD FBX exports). All layers are resampled to one size and packed into a texture array.

import * as THREE from 'three';
import { srgbToLinear } from '../core/util.js';

export const TEX_SIZE = 512;

// ---- tileable value noise
function makeNoise(seed, period) {
  const perm = new Uint8Array(512);
  let s = seed >>> 0 || 1;
  const rnd = () => ((s = (s * 1664525 + 1013904223) >>> 0) / 4294967296);
  const vals = new Float32Array(256);
  for (let i = 0; i < 256; i++) { perm[i] = i; vals[i] = rnd(); }
  for (let i = 255; i > 0; i--) { const j = Math.floor(rnd() * (i + 1)); [perm[i], perm[j]] = [perm[j], perm[i]]; }
  for (let i = 0; i < 256; i++) perm[256 + i] = perm[i];
  const lat = (x, y) => vals[perm[(perm[((x % period) + period) % period & 255] + (((y % period) + period) % period)) & 255]];
  return (x, y) => {
    const xi = Math.floor(x), yi = Math.floor(y), xf = x - xi, yf = y - yi;
    const u = xf * xf * (3 - 2 * xf), v = yf * yf * (3 - 2 * yf);
    const a = lat(xi, yi), b = lat(xi + 1, yi), c = lat(xi, yi + 1), d = lat(xi + 1, yi + 1);
    return a + (b - a) * u + (c - a) * v + (a - b - c + d) * u * v;
  };
}

function fbm(noises, x, y, oct, base) {
  let sum = 0, amp = 0.5, norm = 0, f = base;
  for (let o = 0; o < oct; o++) { sum += amp * noises[o]((x * f) / TEX_SIZE, (y * f) / TEX_SIZE); norm += amp; amp *= 0.5; f *= 2; }
  return sum / norm;
}

function proceduralPixels(kind) {
  const N = TEX_SIZE, px = new Uint8ClampedArray(N * N * 4);
  const oct = (base, n, seed) => Array.from({ length: n }, (_, i) => makeNoise(seed + i * 101, base * 2 ** i));
  let rs = 12345;
  const rnd = () => ((rs = (rs * 1103515245 + 12345) >>> 0) / 4294967296);
  const set = (i, r, g, b) => { px[i] = r; px[i + 1] = g; px[i + 2] = b; px[i + 3] = 255; };
  if (kind === 'asphalt') {
    const lo = oct(4, 4, 11), hi = oct(64, 3, 37);
    for (let y = 0; y < N; y++) for (let x = 0; x < N; x++) {
      const i = (y * N + x) * 4;
      const v = 0.75 * fbm(lo, x, y, 4, 4) + 0.6 * fbm(hi, x, y, 3, 64);
      let g = 70 + v * 40;
      const sp = rnd();
      if (sp > 0.985) g += 55 * rnd(); else if (sp < 0.02) g -= 25;
      set(i, g, g, g * 1.02);
    }
  } else if (kind === 'concrete') {
    const lo = oct(3, 4, 5), hi = oct(48, 3, 77);
    for (let y = 0; y < N; y++) for (let x = 0; x < N; x++) {
      const i = (y * N + x) * 4;
      const v = 0.7 * fbm(lo, x, y, 4, 3) + 0.3 * fbm(hi, x, y, 3, 48);
      let g = 172 + v * 40;
      if (rnd() > 0.997) g -= 45;
      set(i, g, g * 0.99, g * 0.96);
    }
  } else if (kind === 'grass') {
    const lo = oct(4, 4, 21), bl = oct(96, 2, 91);
    for (let y = 0; y < N; y++) for (let x = 0; x < N; x++) {
      const i = (y * N + x) * 4;
      const v = fbm(lo, x, y, 4, 4);
      const blade = fbm(bl, x, y * 2, 2, 96);
      const t = 0.55 * v + 0.6 * blade + (rnd() - 0.5) * 0.18;
      set(i, 55 + t * 60, 95 + t * 85, 30 + t * 35);
    }
  } else if (kind === 'gravel') {
    for (let i = 0; i < N * N * 4; i += 4) { const g = 120 + rnd() * 30; set(i, g, g * 0.95, g * 0.85); }
    for (let k = 0; k < 2600; k++) {
      const cx = rnd() * N, cy = rnd() * N, r = 2 + rnd() * 6, g = 80 + rnd() * 120, tone = 0.85 + rnd() * 0.25;
      for (let dy = -r; dy <= r; dy++) for (let dx = -r; dx <= r; dx++) {
        if (dx * dx + dy * dy > r * r) continue;
        const x = (Math.floor(cx + dx) + N) % N, y = (Math.floor(cy + dy) + N) % N;
        const shade = 1 - (dx + dy) / (4 * r);
        set((y * N + x) * 4, g * shade, g * shade * tone, g * shade * tone * 0.9);
      }
    }
  } else if (kind === 'steel') {
    const lo = oct(2, 3, 3);
    for (let y = 0; y < N; y++) {
      const streak = rnd() * 18;
      for (let x = 0; x < N; x++) {
        const i = (y * N + x) * 4;
        const g = 150 + fbm(lo, x, y, 3, 2) * 50 + streak;
        set(i, g, g * 1.01, g * 1.03);
      }
    }
  } else if (kind === 'water') {
    const lo = oct(3, 4, 7);
    for (let y = 0; y < N; y++) for (let x = 0; x < N; x++) {
      const i = (y * N + x) * 4;
      const v = fbm(lo, x, y, 4, 3);
      set(i, 70 + v * 30, 100 + v * 35, 115 + v * 35);
    }
  } else if (kind === 'soil') {
    const lo = oct(4, 4, 13);
    for (let y = 0; y < N; y++) for (let x = 0; x < N; x++) {
      const i = (y * N + x) * 4;
      const v = fbm(lo, x, y, 4, 4) + (rnd() - 0.5) * 0.15;
      set(i, 110 + v * 60, 85 + v * 50, 60 + v * 35);
    }
  } else {
    for (let i = 0; i < N * N * 4; i += 4) set(i, 200, 200, 200);
  }
  return px;
}

export const PROCEDURAL_TEXTURES = [
  { key: 'proc:asphalt', name: 'Asphalt (built-in)' },
  { key: 'proc:concrete', name: 'Concrete (built-in)' },
  { key: 'proc:grass', name: 'Grass (built-in)' },
  { key: 'proc:gravel', name: 'Gravel (built-in)' },
  { key: 'proc:steel', name: 'Steel (built-in)' },
  { key: 'proc:water', name: 'Water (built-in)' },
  { key: 'proc:soil', name: 'Soil (built-in)' },
];

function averageLinear(px) {
  let r = 0, g = 0, b = 0;
  const n = px.length / 4, step = 7;
  let cnt = 0;
  for (let i = 0; i < n; i += step) {
    r += srgbToLinear(px[4 * i] / 255); g += srgbToLinear(px[4 * i + 1] / 255); b += srgbToLinear(px[4 * i + 2] / 255);
    cnt++;
  }
  return [r / cnt, g / cnt, b / cnt];
}

export class TextureLibrary {
  constructor() {
    this.items = new Map(); // key -> {key, name, kind:'proc'|'file', pixels, avg, bytes?, mime?}
    this.texture = null;
    this.layerOf = new Map();
    this.version = 0;
    for (const p of PROCEDURAL_TEXTURES) {
      const pixels = proceduralPixels(p.key.slice(5));
      this.items.set(p.key, { key: p.key, name: p.name, kind: 'proc', pixels, avg: averageLinear(pixels) });
    }
  }

  has(key) { return this.items.has(key); }
  list() { return [...this.items.values()]; }

  /** Add an image file (bytes) to the library under `name` (file name). Returns the key. */
  async addImage(name, bytes, mime = 'image/jpeg') {
    const key = 'file:' + name.toLowerCase();
    if (this.items.has(key)) return key;
    const blob = new Blob([bytes], { type: mime });
    const bmp = await createImageBitmap(blob);
    const cv = new OffscreenCanvas(TEX_SIZE, TEX_SIZE);
    const g = cv.getContext('2d');
    g.drawImage(bmp, 0, 0, TEX_SIZE, TEX_SIZE);
    bmp.close?.();
    const pixels = g.getImageData(0, 0, TEX_SIZE, TEX_SIZE).data;
    this.items.set(key, { key, name, kind: 'file', pixels, avg: averageLinear(pixels), bytes: new Uint8Array(bytes), mime });
    this.version++;
    return key;
  }

  /** Find an imported texture by file name (case-insensitive). */
  findFile(name) {
    const key = 'file:' + String(name).toLowerCase();
    return this.items.has(key) ? key : null;
  }

  /** (Re)build the GPU texture array. */
  build(renderer) {
    const list = this.list().slice(0, 32);
    const N = TEX_SIZE, layer = N * N * 4;
    const data = new Uint8Array(layer * list.length);
    this.layerOf.clear();
    list.forEach((it, i) => { data.set(it.pixels, i * layer); this.layerOf.set(it.key, i); });
    const tex = new THREE.DataArrayTexture(data, N, N, list.length);
    tex.format = THREE.RGBAFormat;
    tex.type = THREE.UnsignedByteType;
    tex.colorSpace = THREE.SRGBColorSpace;
    tex.wrapS = tex.wrapT = THREE.RepeatWrapping;
    tex.minFilter = THREE.LinearMipmapLinearFilter;
    tex.magFilter = THREE.LinearFilter;
    tex.generateMipmaps = true;
    tex.anisotropy = renderer ? Math.min(8, renderer.capabilities.getMaxAnisotropy()) : 4;
    tex.needsUpdate = true;
    if (this.texture) this.texture.dispose();
    this.texture = tex;
    this.avgs = list.map((it) => it.avg);
    this.builtVersion = this.version;
    return tex;
  }

  /** Serializable list of imported (file) textures. */
  exportFiles() {
    return this.list().filter((t) => t.kind === 'file' && t.bytes).map((t) => ({ name: t.name, mime: t.mime, bytes: t.bytes }));
  }
}
