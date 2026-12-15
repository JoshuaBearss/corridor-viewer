// Auto-fit: place a model on the alignments automatically and report every check that went into it.
//
// The checks are deliberately redundant (different methods measuring the same thing), so a wrong answer from
// one shows up as a disagreement in another:
//   coords       model in local or grid coordinates; distance from the alignments as loaded
//   up axis      file header vs geometry (detected from surface normals at import)
//   units        model size vs alignment span; other units are tried when the fit is poor
//   surfaces     which model surfaces count as pavement (classes, or flat non-terrain surfaces as a fallback)
//   orientation  road directions in the model vs the alignments -> rotation and mirror candidates
//   plan fit     FFT cross-correlation: the shift that puts the most alignment points on pavement
//   unique       best shift vs the best clearly different shift (ambiguity, e.g. parallel roads)
//   elevation    profile grade vs model road surface; fixes the shift to a fraction of a foot and the Z offset
//   agreement    plan-only (pavement coverage) answer vs elevation answer
//   per line     coverage and elevation match for every alignment (flags ones outside the model)
//   ray check    after applying: the app's own surface ray casts (the code path the drive uses)
//
// Placement model:  world = p + R(theta) * Mf * s * (m - c)  in plan, worldZ = s * mZ + tZ, where m is the model
// point in its base frame (axes + units, no mirror), c the pavement center, Mf the optional north flip and p the
// world position of c. In layer terms: rotationDeg = theta, mirror, scale = s, t = p - R * Mf * s * c.

import { unitScale } from '../core/units.js';
import { yieldUI } from '../core/util.js';

const DEG = Math.PI / 180;
const PAVE = new Set(['asphalt', 'concrete', 'stripeWhite', 'stripeYellow']);
const NOT_ROAD = new Set(['terrain', 'sod', 'water', 'construction', 'signs', 'steel', 'barrier', 'aggregate']);
const UNIT_KEYS = ['usft', 'ft', 'm', 'cm', 'mm', 'in'];

// ------------------------------------------------------------------------------------------------
// FFT (radix 2) and cross-correlation
// ------------------------------------------------------------------------------------------------
const fftTables = new Map();
function tables(n) {
  let t = fftTables.get(n);
  if (!t) {
    const cos = new Float64Array(n >> 1), sin = new Float64Array(n >> 1);
    for (let i = 0; i < n >> 1; i++) { cos[i] = Math.cos((2 * Math.PI * i) / n); sin[i] = Math.sin((2 * Math.PI * i) / n); }
    const bits = Math.round(Math.log2(n)), rev = new Uint32Array(n);
    for (let i = 0; i < n; i++) { let r = 0; for (let b = 0; b < bits; b++) r |= ((i >> b) & 1) << (bits - 1 - b); rev[i] = r; }
    t = { cos, sin, rev };
    fftTables.set(n, t);
  }
  return t;
}

/** In-place FFT of re/im[0..n) (n a power of 2). The inverse is not scaled by 1/n. */
export function fft1d(re, im, n, inverse = false) {
  const { cos, sin, rev } = tables(n);
  for (let i = 0; i < n; i++) {
    const j = rev[i];
    if (j > i) { let t = re[i]; re[i] = re[j]; re[j] = t; t = im[i]; im[i] = im[j]; im[j] = t; }
  }
  const sg = inverse ? 1 : -1;
  for (let size = 2; size <= n; size <<= 1) {
    const half = size >> 1, step = n / size;
    for (let i = 0; i < n; i += size) {
      for (let j = 0, k = 0; j < half; j++, k += step) {
        const wr = cos[k], wi = sg * sin[k], a = i + j, b = a + half;
        const xr = re[b] * wr - im[b] * wi, xi = re[b] * wi + im[b] * wr;
        re[b] = re[a] - xr; im[b] = im[a] - xi; re[a] += xr; im[a] += xi;
      }
    }
  }
}

/** In-place 2D FFT of row-major nx*ny arrays. Rows that are all zero are skipped on the way in. */
export function fft2d(re, im, nx, ny, inverse = false) {
  const m = Math.max(nx, ny), rr = new Float64Array(m), ri = new Float64Array(m);
  for (let y = 0; y < ny; y++) {
    const o = y * nx;
    let any = false;
    for (let x = 0; x < nx; x++) if (re[o + x] !== 0 || im[o + x] !== 0) { any = true; break; }
    if (!any) continue;
    rr.set(re.subarray(o, o + nx)); ri.set(im.subarray(o, o + nx));
    fft1d(rr, ri, nx, inverse);
    re.set(rr.subarray(0, nx), o); im.set(ri.subarray(0, nx), o);
  }
  for (let x = 0; x < nx; x++) {
    for (let y = 0; y < ny; y++) { rr[y] = re[y * nx + x]; ri[y] = im[y * nx + x]; }
    fft1d(rr, ri, ny, inverse);
    for (let y = 0; y < ny; y++) { re[y * nx + x] = rr[y]; im[y * nx + x] = ri[y]; }
  }
}

const pow2 = (n) => { let p = 1; while (p < n) p <<= 1; return p; };

/**
 * Cross-correlation C[k] = sum_j A[j] * M[j + k] of two binary grids, via FFT. M is given pre-transformed
 * (FM = fft of M zero-padded to nx*ny). A is wA*hA, placed at the grid origin. Returns C (nx*ny, real).
 */
export function correlate(FM, A, wA, hA, nx, ny) {
  const re = new Float64Array(nx * ny), im = new Float64Array(nx * ny);
  for (let j = 0; j < hA; j++) for (let i = 0; i < wA; i++) re[j * nx + i] = A[j * wA + i];
  fft2d(re, im, nx, ny);
  const Mr = FM.re, Mi = FM.im;
  for (let k = 0; k < re.length; k++) {
    const ar = re[k], ai = im[k];
    re[k] = ar * Mr[k] + ai * Mi[k];
    im[k] = ar * Mi[k] - ai * Mr[k];
  }
  fft2d(re, im, nx, ny, true);
  const s = 1 / (nx * ny);
  for (let k = 0; k < re.length; k++) re[k] *= s;
  return re;
}

export function fftOfGrid(M, wM, hM, nx, ny) {
  const re = new Float64Array(nx * ny), im = new Float64Array(nx * ny);
  for (let j = 0; j < hM; j++) for (let i = 0; i < wM; i++) re[j * nx + i] = M[j * wM + i];
  fft2d(re, im, nx, ny);
  return { re, im };
}

// ------------------------------------------------------------------------------------------------
// Height raster of the model's pavement (model base frame, relative to the pavement center)
// ------------------------------------------------------------------------------------------------
export class HeightRaster {
  constructor(x0, y0, cell, w, h) {
    Object.assign(this, { x0, y0, cell, w, h });
    this.zHi = new Float32Array(w * h).fill(NaN);
    this.zLo = new Float32Array(w * h).fill(NaN);
  }
  index(x, y) {
    const i = Math.floor((x - this.x0) / this.cell), j = Math.floor((y - this.y0) / this.cell);
    return i < 0 || j < 0 || i >= this.w || j >= this.h ? -1 : j * this.w + i;
  }
  put(k, z) {
    const a = this.zHi[k], b = this.zLo[k];
    if (a !== a || z > a) this.zHi[k] = z;
    if (b !== b || z < b) this.zLo[k] = z;
  }
  /** Rasterize a triangle (plan x/y, height z): cell centers inside it, or its edges when it is thinner than a cell. */
  triangle(ax, ay, az, bx, by, bz, cx, cy, cz) {
    const cs = this.cell;
    const i0 = Math.max(0, Math.floor((Math.min(ax, bx, cx) - this.x0) / cs)), i1 = Math.min(this.w - 1, Math.floor((Math.max(ax, bx, cx) - this.x0) / cs));
    const j0 = Math.max(0, Math.floor((Math.min(ay, by, cy) - this.y0) / cs)), j1 = Math.min(this.h - 1, Math.floor((Math.max(ay, by, cy) - this.y0) / cs));
    if (i0 > i1 || j0 > j1) return;
    const area2 = (bx - ax) * (cy - ay) - (by - ay) * (cx - ax);
    if (Math.abs(area2) > 2 * cs * cs) {
      const inv = 1 / area2;
      for (let j = j0; j <= j1; j++) {
        const py = this.y0 + (j + 0.5) * cs;
        for (let i = i0; i <= i1; i++) {
          const px = this.x0 + (i + 0.5) * cs;
          const w0 = ((bx - px) * (cy - py) - (by - py) * (cx - px)) * inv;
          const w1 = ((cx - px) * (ay - py) - (cy - py) * (ax - px)) * inv;
          const w2 = 1 - w0 - w1;
          if (w0 < -1e-9 || w1 < -1e-9 || w2 < -1e-9) continue;
          this.put(j * this.w + i, w0 * az + w1 * bz + w2 * cz);
        }
      }
      return;
    }
    this._edge(ax, ay, az, bx, by, bz); this._edge(bx, by, bz, cx, cy, cz); this._edge(cx, cy, cz, ax, ay, az);
  }
  _edge(ax, ay, az, bx, by, bz) {
    const n = Math.max(1, Math.ceil(Math.hypot(bx - ax, by - ay) / (this.cell * 0.5)));
    for (let k = 0; k <= n; k++) {
      const t = k / n, i = this.index(ax + (bx - ax) * t, ay + (by - ay) * t);
      if (i >= 0) this.put(i, az + (bz - az) * t);
    }
  }
  occupied(k) { const a = this.zHi[k]; return a === a; }
  /** Binary occupancy downsampled by factor F (any occupied fine cell), then dilated by one cell. */
  coarse(F) {
    const w = Math.ceil(this.w / F), h = Math.ceil(this.h / F), g = new Uint8Array(w * h);
    for (let j = 0; j < this.h; j++) for (let i = 0; i < this.w; i++) if (this.occupied(j * this.w + i)) g[Math.floor(j / F) * w + Math.floor(i / F)] = 1;
    const d = new Uint8Array(w * h);
    for (let j = 0; j < h; j++) for (let i = 0; i < w; i++) {
      if (!g[j * w + i]) continue;
      for (let dj = -1; dj <= 1; dj++) for (let di = -1; di <= 1; di++) {
        const x = i + di, y = j + dj;
        if (x >= 0 && y >= 0 && x < w && y < h) d[y * w + x] = 1;
      }
    }
    return { g: d, w, h, cell: this.cell * F, x0: this.x0, y0: this.y0 };
  }
}

// ------------------------------------------------------------------------------------------------
// Orientation: direction histograms (0..180 deg) of pavement triangle edges and of alignments
// ------------------------------------------------------------------------------------------------
export function smoothCircular(H, sigma = 1.5) {
  const n = H.length, out = new Float64Array(n), r = Math.ceil(3 * sigma);
  for (let b = 0; b < n; b++) for (let k = -r; k <= r; k++) out[b] += H[(((b + k) % n) + n) % n] * Math.exp(-(k * k) / (2 * sigma * sigma));
  return out;
}

/** S[t] = how well world directions match model directions rotated by t degrees (optionally mirrored first). */
export function orientationCorrelation(hA, hM, mirror) {
  const S = new Float64Array(180);
  for (let t = 0; t < 180; t++) {
    let acc = 0;
    for (let b = 0; b < 180; b++) acc += hA[b] * hM[mirror ? (((t - b) % 180) + 180) % 180 : (((b - t) % 180) + 180) % 180];
    S[t] = acc;
  }
  return S;
}

function circularPeaks(S, max = 3) {
  const n = S.length, out = [];
  for (let t = 0; t < n; t++) if (S[t] >= S[(t + n - 1) % n] && S[t] > S[(t + 1) % n]) out.push({ t, v: S[t] });
  return out.sort((a, b) => b.v - a.v).slice(0, max);
}

// ------------------------------------------------------------------------------------------------
// Inputs
// ------------------------------------------------------------------------------------------------
/** Pavement triangles of a layer in its base model frame (axes + units, no mirror): {xyz: Float64Array, n}. */
function pavementTriangles(layer, materials, fallback) {
  const A = layer.axisRows(false), k = layer.k, o = layer.origin;
  const classes = materials.classes;
  const ok = (el) => {
    if (el.excluded || el.hidden) return false;
    const key = classes[el.cls]?.key;
    return fallback ? !NOT_ROAD.has(key) : PAVE.has(key);
  };
  let count = 0;
  for (const el of layer.elements) if (ok(el)) count += el.indices.length / 3;
  const xyz = new Float64Array(count * 9), dirs = new Float64Array(180);
  let n = 0;
  const tmp = new Float64Array(9);
  // road directions: plan edge directions (0..180 deg) weighted by length; corridor meshes are long strips along the road
  const edge = (ax, ay, bx, by) => {
    const dx = bx - ax, dy = by - ay, L = Math.hypot(dx, dy);
    if (L > 0) dirs[Math.floor(((((Math.atan2(dy, dx) / DEG) % 180) + 180) % 180)) % 180] += L;
  };
  for (const el of layer.elements) {
    if (!ok(el)) continue;
    const P = el.positions, I = el.indices;
    for (let t = 0; t < I.length; t += 3) {
      for (let q = 0; q < 3; q++) {
        const v = 3 * I[t + q], fx = P[v] + o[0], fy = P[v + 1] + o[1], fz = P[v + 2] + o[2];
        tmp[3 * q] = k * (A[0][0] * fx + A[0][1] * fy + A[0][2] * fz);
        tmp[3 * q + 1] = k * (A[1][0] * fx + A[1][1] * fy + A[1][2] * fz);
        tmp[3 * q + 2] = k * (A[2][0] * fx + A[2][1] * fy + A[2][2] * fz);
      }
      // near-horizontal only (road surfaces, not curb faces or walls)
      const ux = tmp[3] - tmp[0], uy = tmp[4] - tmp[1], uz = tmp[5] - tmp[2], vx = tmp[6] - tmp[0], vy = tmp[7] - tmp[1], vz = tmp[8] - tmp[2];
      const nx = uy * vz - uz * vy, ny = uz * vx - ux * vz, nz = ux * vy - uy * vx;
      const len = Math.hypot(nx, ny, nz);
      if (!(len > 0) || Math.abs(nz) / len < 0.9) continue;
      xyz.set(tmp, 9 * n++);
      edge(tmp[0], tmp[1], tmp[3], tmp[4]); edge(tmp[3], tmp[4], tmp[6], tmp[7]); edge(tmp[6], tmp[7], tmp[0], tmp[1]);
    }
  }
  return { xyz, n, dirs };
}

/** Alignment sample points: world E/N, profile Z (NaN without profile), direction, alignment index. */
function sampleAlignments(app, maxPts) {
  const list = app.alignments.filter((a) => a.h && a.h.length > 0);
  const total = list.reduce((s, a) => s + a.h.length, 0);
  const step = Math.max(total / maxPts, 2 * unitScale('ft', app.units));
  const E = [], N = [], Z = [], T = [], AI = [];
  list.forEach((a, ai) => {
    const h = a.h, prof = app.profileOf(a), o = {};
    const n = Math.max(1, Math.round(h.length / step));
    for (let k = 0; k <= n; k++) {
      const s = (h.length * k) / n;
      h.evaluate(s, o);
      let z = NaN;
      if (prof) { try { z = prof.elevationAt(h.internalStation(s)); } catch { z = NaN; } }
      E.push(o.x); N.push(o.y); Z.push(Number.isFinite(z) ? z : NaN); T.push(o.theta); AI.push(ai);
    }
  });
  const zIdx = [];
  Z.forEach((z, i) => { if (Number.isFinite(z)) zIdx.push(i); });
  // Each alignment's vote grows with the square root of its length, so one long baseline can't outvote the ramps.
  const cnt = new Float64Array(list.length);
  for (const ai of AI) cnt[ai]++;
  const mean = AI.length / Math.max(1, list.length);
  const Wa = Float64Array.from(cnt, (c) => (c ? Math.sqrt(mean / c) : 0));
  const W = Float64Array.from(AI, (ai) => Wa[ai]);
  let M = 1;
  while (M < list.length) M <<= 1;
  return { E: Float64Array.from(E), N: Float64Array.from(N), Z: Float64Array.from(Z), T: Float64Array.from(T), AI: Int32Array.from(AI), W, Wa, M, zIdx: Int32Array.from(zIdx), step, list, n: E.length };
}

// ------------------------------------------------------------------------------------------------
// Scoring a placement P = { th (radians), mirror, s, pE, pN } (see the header for the placement model)
// ------------------------------------------------------------------------------------------------
const lowerBound = (a, n, v) => { let lo = 0, hi = n; while (lo < hi) { const m = (lo + hi) >> 1; if (a[m] < v) lo = m + 1; else hi = m; } return lo; };
const angDiff = (a, b) => Math.abs((((a - b) % (2 * Math.PI)) + 3 * Math.PI) % (2 * Math.PI) - Math.PI);
const MOVES = [[1, 0, 0], [-1, 0, 0], [0, 1, 0], [0, -1, 0], [0, 0, 1], [0, 0, -1], [1, 1, 0], [-1, -1, 0], [1, -1, 0], [-1, 1, 0]];

function toModel(P, E, N) {
  const c = Math.cos(-P.th), sn = Math.sin(-P.th), dx = E - P.pE, dy = N - P.pN;
  const ux = (c * dx - sn * dy) / P.s, uy = (sn * dx + c * dy) / P.s;
  return [ux, P.mirror ? -uy : uy];
}

/**
 * Road surface height under model point (ux, uy): bilinear between cell centers when the four neighbors are on
 * one level, else the cell's own value. Sets out.hi (top surface) and out.lo (a lower level in the same cell, e.g.
 * a road under a bridge, else NaN). Returns false off the pavement.
 */
export function surfaceAt(R, ux, uy, gap, out) {
  const cs = R.cell, w = R.w, h = R.h, hi = R.zHi;
  const gx = (ux - R.x0) / cs, gy = (uy - R.y0) / cs, ci = Math.floor(gx), cj = Math.floor(gy);
  if (ci < 0 || cj < 0 || ci >= w || cj >= h) return false;
  const k = cj * w + ci, a = hi[k];
  if (a !== a) return false;
  const b = R.zLo[k];
  out.lo = a - b > gap ? b : NaN;
  out.hi = a;
  const fx = gx - 0.5, fy = gy - 0.5, i = Math.floor(fx), j = Math.floor(fy);
  if (i < 0 || j < 0 || i + 1 >= w || j + 1 >= h) return true;
  const k0 = j * w + i, z00 = hi[k0], z10 = hi[k0 + 1], z01 = hi[k0 + w], z11 = hi[k0 + w + 1];
  if (z00 !== z00 || z10 !== z10 || z01 !== z01 || z11 !== z11) return true;
  if (Math.max(z00, z10, z01, z11) - Math.min(z00, z10, z01, z11) > gap) return true;
  const tx = fx - i, ty = fy - j;
  out.hi = (z00 * (1 - tx) + z10 * tx) * (1 - ty) + (z01 * (1 - tx) + z11 * tx) * ty;
  return true;
}

// Residuals are packed with their alignment index into one sortable float: (round(r * 1e4) + OFF) * M + ai.
const R_Q = 1e4, R_OFF = 2 ** 40;
/** Profile residuals (Z - s*surface) at the profile samples idx that land on pavement, packed into S.buf. */
function elevResiduals(S, P, idx) {
  const R = S.fine, sm = S.smp, buf = S.buf, o = S.tmp, gap = S.levelGap;
  const c = Math.cos(-P.th), sn = Math.sin(-P.th), inv = 1 / P.s;
  let n = 0, inside = 0;
  for (let q = 0; q < idx.length; q++) {
    const i = idx[q], dx = sm.E[i] - P.pE, dy = sm.N[i] - P.pN;
    const ux = (c * dx - sn * dy) * inv;
    let uy = (sn * dx + c * dy) * inv;
    if (P.mirror) uy = -uy;
    if (!surfaceAt(R, ux, uy, gap, o)) continue;
    inside++;
    const ai = sm.AI[i], M = sm.M;
    buf[n++] = (Math.round((sm.Z[i] - P.s * o.hi) * R_Q) + R_OFF) * M + ai;
    if (o.lo === o.lo) buf[n++] = (Math.round((sm.Z[i] - P.s * o.lo) * R_Q) + R_OFF) * M + ai;
  }
  return { n, inside };
}

/**
 * Elevation score: the vertical shift tZ is the heaviest +-tol cluster of residuals (refined to its weighted mean);
 * the score is a weighted Gaussian kernel sum around it (sigma ~0.1 ft), so a sideways error on a cross-sloped road
 * still costs. Weights are per alignment (see sampleAlignments). count = residuals within +-tol (unweighted).
 */
export function elevScore(S, P, idx = S.smp.zIdx, zFix = null) {
  const r = elevResiduals(S, P, idx), n = r.n;
  if (!n) return { obj: 0, count: 0, tZ: NaN, mad: Infinity, inside: 0 };
  const key = S.buf.subarray(0, n).sort(), rv = S.rv, wv = S.wv, M = S.smp.M, Wa = S.smp.Wa;
  for (let j = 0; j < n; j++) {
    const q = Math.floor(key[j] / M);
    rv[j] = (q - R_OFF) / R_Q;
    wv[j] = Wa[key[j] - q * M];
  }
  const tol = S.tol;
  let c = zFix;
  if (c == null) { // the vertical shift is free: heaviest +-tol cluster
    let best = 0, bi = 0, bj = 0, acc = 0;
    for (let i = 0, j = 0; i < n; i++) {
      acc += wv[i];
      while (rv[i] - rv[j] > 2 * tol) acc -= wv[j++];
      if (acc > best) { best = acc; bi = j; bj = i; }
    }
    c = 0.5 * (rv[bi] + rv[bj]);
  }
  for (let it = 0; it < (zFix == null ? 3 : 0); it++) {
    let sum = 0, ws = 0;
    for (let j = lowerBound(rv, n, c - tol); j < n && rv[j] <= c + tol; j++) { sum += rv[j] * wv[j]; ws += wv[j]; }
    if (ws) c = sum / ws;
  }
  const k2 = 1 / (2 * S.sig * S.sig);
  let obj = 0, count = 0, dev = 0;
  for (let j = lowerBound(rv, n, c - tol); j < n && rv[j] <= c + tol; j++) {
    const d = rv[j] - c;
    obj += wv[j] * Math.exp(-d * d * k2); count++; dev += Math.abs(d);
  }
  return { obj, count, tZ: c, mad: count ? dev / count : Infinity, inside: r.inside };
}

/** Alignment samples on pavement: of all samples (all), of those over the model (near), and how many are over it. */
export function coverScore(S, P) {
  const R = S.fine, G = S.near, sm = S.smp;
  const c = Math.cos(-P.th), sn = Math.sin(-P.th), inv = 1 / P.s;
  let on = 0, near = 0, onW = 0, totW = 0;
  for (let i = 0; i < sm.n; i++) {
    totW += sm.W[i];
    const dx = sm.E[i] - P.pE, dy = sm.N[i] - P.pN;
    const ux = (c * dx - sn * dy) * inv;
    let uy = (sn * dx + c * dy) * inv;
    if (P.mirror) uy = -uy;
    const gi = Math.floor((ux - G.x0) / G.cell), gj = Math.floor((uy - G.y0) / G.cell);
    if (gi < 0 || gj < 0 || gi >= G.w || gj >= G.h || !G.g[gj * G.w + gi]) continue;
    near++;
    const k = R.index(ux, uy);
    if (k >= 0 && R.occupied(k)) { on++; onW += sm.W[i]; }
  }
  return { all: on / Math.max(1, sm.n), weighted: totW ? onW / totW : 0, near: near ? on / near : 0, nearFrac: near / Math.max(1, sm.n) };
}

/** Pattern search on shift and rotation from P (value v), halving steps from sp down to minStep. */
function climb(f, P, v, sp, minStep, st) {
  while (sp >= minStep) {
    let moved = true, guard = 0;
    while (moved && guard++ < 300) {
      moved = false;
      for (const [dx, dy, dt] of MOVES) {
        if (dt && !st) continue;
        const Q = { ...P, pE: P.pE + dx * sp, pN: P.pN + dy * sp, th: P.th + dt * st };
        const w = f(Q);
        if (w > v + 1e-9) { P = Q; v = w; moved = true; }
      }
    }
    sp /= 2; st /= 2;
  }
  return { P, v };
}

/**
 * Local search around P0. The score has sharp peaks (a few ft wide on cross-sloped roads), so a grid of shifts
 * (+-R, step g, scored on the gridIdx samples) is searched for its local maxima, the best `seeds` of them are climbed
 * on the same samples, and the best `finalists` distinct results are climbed again on the idx samples.
 * Returns { best: {P, v}, optima: [{P, v}] (distinct, best first) }.
 */
async function refine(S, P0, { R, g, seeds = 1, finalists = 1, idx, gridIdx = idx, minStep, rotStep = 0.2 * DEG }) {
  const score = (ix) => (S.hasZ ? (P) => elevScore(S, P, ix).obj : (P) => coverScore(S, P).weighted * 1000);
  const fg = score(gridIdx), f = score(idx);
  const half = Math.round(R / g), n = 2 * half + 1, V = new Float64Array(n * n);
  for (let j = 0; j < n; j++) for (let i = 0; i < n; i++) V[j * n + i] = fg({ ...P0, pE: P0.pE + (i - half) * g, pN: P0.pN + (j - half) * g });
  const maxima = [];
  for (let j = 0; j < n; j++) for (let i = 0; i < n; i++) {
    const v = V[j * n + i];
    let top = true;
    for (let dj = -1; dj <= 1 && top; dj++) for (let di = -1; di <= 1; di++) {
      const x = i + di, y = j + dj;
      if ((di || dj) && x >= 0 && y >= 0 && x < n && y < n && V[y * n + x] > v) { top = false; break; }
    }
    if (top && v > 0) maxima.push({ i, j, v });
  }
  maxima.sort((a, b) => b.v - a.v);
  if (!maxima.length) maxima.push({ i: half, j: half, v: V[half * n + half] });
  const stage1 = [];
  for (const m of maxima.slice(0, seeds)) {
    const P = { ...P0, pE: P0.pE + (m.i - half) * g, pN: P0.pN + (m.j - half) * g };
    stage1.push(climb(fg, P, m.v, g / 2, gridIdx === idx ? minStep : Math.max(minStep, g / 8), rotStep));
  }
  await yieldUI();
  const distinct = (list) => {
    const out = [];
    for (const r of list.sort((a, b) => b.v - a.v)) if (out.every((q) => Math.hypot(q.P.pE - r.P.pE, q.P.pN - r.P.pN) > 1 * S.ftU)) out.push(r);
    return out;
  };
  let optima = distinct(stage1);
  if (gridIdx !== idx) {
    optima = distinct(optima.slice(0, finalists).map((r) => climb(f, r.P, f(r.P), g / 8, minStep, rotStep / 4)));
    await yieldUI();
  }
  return { best: optima[0], optima };
}

/**
 * Final precise fit from P0: local maxima within +-30 ft are climbed and the best three compared on all profile
 * samples (a sideways shift by a lane on a cross-sloped road trades against the vertical shift, so close rival
 * answers exist). Reports the strongest rival.
 */
async function polish(S, P0, fcell, rotStep) {
  const ftU = S.ftU;
  const r = await refine(S, P0, { R: 30 * ftU, g: fcell, seeds: 10, finalists: 3, gridIdx: S.zFew, idx: S.smp.zIdx, minStep: 0.05 * ftU, rotStep });
  const best = r.best, rv = r.optima[1];
  return { best, tried: r.optima.length, rival: rv ? { dist: Math.hypot(rv.P.pE - best.P.pE, rv.P.pN - best.P.pN), ratio: rv.v / Math.max(1e-9, best.v) } : null };
}

// ------------------------------------------------------------------------------------------------
// Global search: FFT correlation per orientation candidate, several distinct peaks each
// ------------------------------------------------------------------------------------------------
function makeFFTSearch(S) {
  const G = S.grid, cs = G.cell, cache = new Map();
  return (cand) => {
    const s = cand.s, th = cand.theta * DEG;
    const D = Math.ceil((2 * S.radius) / s / cs) + 3;
    if (D > 1024) return { ...cand, nA: 0, peaks: [], score: 0, second: 0 }; // model far too small for these units
    const nx = pow2(G.w + D), ny = pow2(G.h + D), key = nx + 'x' + ny;
    let FM = cache.get(key);
    if (!FM) { FM = fftOfGrid(G.g, G.w, G.h, nx, ny); cache.set(key, FM); }
    // alignment samples in the model frame, relative to the alignment centroid W0 (unknown shift d)
    const A = new Float64Array(D * D), x0A = (-D * cs) / 2, c = Math.cos(-th), sn = Math.sin(-th);
    let nA = 0;
    for (let i = 0; i < S.smp.n; i++) {
      const dx = S.smp.E[i] - S.W0[0], dy = S.smp.N[i] - S.W0[1];
      const qx = (c * dx - sn * dy) / s;
      let qy = (sn * dx + c * dy) / s;
      if (cand.mirror) qy = -qy;
      const ci = Math.floor((qx - x0A) / cs), cj = Math.floor((qy - x0A) / cs);
      if (ci < 0 || cj < 0 || ci >= D || cj >= D) continue;
      A[cj * D + ci] += S.smp.W[i]; nA += S.smp.W[i];
    }
    const C = correlate(FM, A, D, D, nx, ny);
    const val = (kx, ky) => C[((ky + ny) % ny) * nx + ((kx + nx) % nx)];
    const rad = Math.max(3, Math.ceil((150 * S.ftU) / cs));
    const sub = (m, z, p) => { const d = m - 2 * z + p; return d < 0 ? Math.max(-0.5, Math.min(0.5, (0.5 * (m - p)) / d)) : 0; };
    const C2 = Math.cos(th), S2 = Math.sin(th);
    const peaks = [];
    for (let q = 0; q < 3; q++) {
      let best = 0, bx = 0, by = 0;
      for (let ky = -(D - 1); ky < G.h; ky++) for (let kx = -(D - 1); kx < G.w; kx++) {
        const v = val(kx, ky);
        if (v <= best) continue;
        if (peaks.some((p) => Math.abs(kx - p.kx) <= rad && Math.abs(ky - p.ky) <= rad)) continue;
        best = v; bx = kx; by = ky;
      }
      if (best < 1e-6 * nA) break;
      const fx = bx + sub(val(bx - 1, by), best, val(bx + 1, by)), fy = by + sub(val(bx, by - 1), best, val(bx, by + 1));
      // model point u maps to world W0 + R Mf s (u - d)  =>  pivot (model 0,0 = pavement center) p = W0 - R Mf s d
      const dmx = G.x0 - x0A + fx * cs;
      let dmy = G.y0 - x0A + fy * cs;
      if (cand.mirror) dmy = -dmy;
      peaks.push({ kx: bx, ky: by, score: nA ? best / nA : 0, pE: S.W0[0] - s * (C2 * dmx - S2 * dmy), pN: S.W0[1] - s * (S2 * dmx + C2 * dmy) });
    }
    return { ...cand, nA, peaks, score: peaks[0]?.score || 0, second: peaks[1]?.score || 0 };
  };
}

// ------------------------------------------------------------------------------------------------
// Main entry
// ------------------------------------------------------------------------------------------------
/**
 * Work out where `layer` belongs on the app's alignments. Does not change the layer; returns a report
 * { ok, confidence, mode, placement, checks[], perAlignment[], probes[], stats, current, timings }.
 * opts: { mode: 'auto' | 'global' | 'verify', onProgress(phase, frac) }
 */
export async function autoFit(app, layer, opts = {}) {
  const t0 = performance.now(), timings = {};
  let tLap = t0;
  const lap = (k) => { const t = performance.now(); timings[k] = Math.round(t - tLap); tLap = t; };
  const progress = opts.onProgress || (() => {});
  const ftU = unitScale('ft', app.units);
  const checks = [];
  const add = (key, label, status, detail) => checks.push({ key, label, status, detail });
  const fmt = (v, d = 1) => Number(v).toLocaleString('en-US', { maximumFractionDigits: d, minimumFractionDigits: d });
  const pct = (v) => `${Math.round(v * 100)}%`;
  const u = app.unitLabel || 'ft';
  const pl0 = { ...layer.placement };
  const report = { ok: false, confidence: 'low', checks, timings, layerId: layer.id, previous: pl0, date: new Date().toISOString() };

  if (!app.alignments.length) { add('align', 'Alignments', 'fail', 'Load a LandXML file with alignments first.'); return report; }

  // ---- 1. inputs: pavement raster and alignment samples
  progress('Reading road surfaces', 0.05);
  let pav = pavementTriangles(layer, app.materials, false), fallback = false;
  if (pav.n < 500) { pav = pavementTriangles(layer, app.materials, true); fallback = true; }
  if (pav.n < 50) { add('surface', 'Road surfaces', 'fail', 'No flat road surfaces were found in the model, so it can\'t be matched to the alignments. Check the material classes (asphalt / concrete) under Model ▸ Materials.'); return report; }
  add('surface', 'Road surfaces', fallback ? 'warn' : 'pass', fallback
    ? `Few surfaces are classed as pavement; used ${pav.n.toLocaleString('en-US')} flat non-terrain triangles instead.`
    : `${pav.n.toLocaleString('en-US')} flat pavement triangles (asphalt, concrete, striping).`);
  const smp = sampleAlignments(app, 4000);
  if (smp.n < 10) { add('align', 'Alignments', 'fail', 'The alignments are too short to match.'); return report; }
  let bx0 = Infinity, by0 = Infinity, bx1 = -Infinity, by1 = -Infinity;
  const X = pav.xyz;
  for (let i = 0; i < pav.n * 9; i += 3) {
    const x = X[i], y = X[i + 1];
    if (x < bx0) bx0 = x; if (x > bx1) bx1 = x; if (y < by0) by0 = y; if (y > by1) by1 = y;
  }
  const c = [(bx0 + bx1) / 2, (by0 + by1) / 2], Wm = bx1 - bx0, Hm = by1 - by0;
  // height raster of the pavement, ~2.5 ft cells in the world (model units x scale s), at most ~4M cells
  const rasterize = async (s) => {
    const cell = Math.max((2.5 * ftU) / s, Math.sqrt((Wm * Hm) / 4e6));
    const R = new HeightRaster(bx0 - c[0] - cell, by0 - c[1] - cell, cell, Math.ceil(Wm / cell) + 3, Math.ceil(Hm / cell) + 3);
    for (let t = 0; t < pav.n; t++) {
      const o = 9 * t;
      R.triangle(X[o] - c[0], X[o + 1] - c[1], X[o + 2], X[o + 3] - c[0], X[o + 4] - c[1], X[o + 5], X[o + 6] - c[0], X[o + 7] - c[1], X[o + 8]);
      if ((t & 0x3ffff) === 0x3ffff) await yieldUI();
    }
    return R;
  };
  const nearOf = (R, s) => R.coarse(Math.max(1, Math.round((25 * ftU) / s / R.cell))); // "over the model": within ~25-50 ft of pavement
  progress('Mapping road surfaces', 0.12);
  const s0 = pl0.scale || 1;
  let fine = await rasterize(s0), fcellW = fine.cell * s0; // fcellW: raster cell in world units
  lap('raster');
  await yieldUI();

  let W0 = [0, 0], radius = 0;
  for (let i = 0; i < smp.n; i++) { W0[0] += smp.E[i]; W0[1] += smp.N[i]; }
  W0 = [W0[0] / smp.n, W0[1] / smp.n];
  for (let i = 0; i < smp.n; i++) radius = Math.max(radius, Math.hypot(smp.E[i] - W0[0], smp.N[i] - W0[1]));
  const S = {
    fine, smp, W0, radius, ftU, tol: 0.3 * ftU, sig: 0.1 * ftU, levelGap: 1 * ftU,
    buf: new Float64Array(2 * Math.max(1, smp.zIdx.length)), tmp: { hi: 0, lo: 0 }, hasZ: smp.zIdx.length >= 20,
    rv: new Float64Array(2 * Math.max(1, smp.zIdx.length)), wv: new Float64Array(2 * Math.max(1, smp.zIdx.length)),
  };
  S.near = nearOf(fine, s0);
  if (opts.debug) Object.defineProperty(report, '_S', { value: S, enumerable: false });
  const zStep = Math.max(1, Math.floor(smp.zIdx.length / 1200));
  S.zFew = zStep > 1 ? smp.zIdx.filter((_, i) => i % zStep === 0) : smp.zIdx; // for screening many hypotheses

  // ---- 2. where the model is now; coordinates and up axis
  const curP = { th: (pl0.rotationDeg || 0) * DEG, mirror: !!pl0.mirror, s: pl0.scale || 1 };
  const cw = layer.modelToWorld([c[0], pl0.mirror ? -c[1] : c[1], 0]);
  curP.pE = cw[0]; curP.pN = cw[1];
  const dist0 = Math.hypot(cw[0] - W0[0], cw[1] - W0[1]);
  const cov0 = coverScore(S, curP);
  const cur0 = S.hasZ ? elevScore(S, curP, smp.zIdx, pl0.tZ) : null; // as placed, at its current elevation
  report.current = { cover: cov0.near, overModel: cov0.nearFrac, elevObj: cur0 ? cur0.obj : null, elevCount: cur0 ? cur0.count : null, elev: cur0 ? cur0.count / Math.max(1, cur0.inside) : null };
  const overlapping = cov0.nearFrac >= 0.1 && cov0.near >= 0.4;
  add('coords', 'Coordinates', 'info', layer.coordsLocal
    ? `The model uses local coordinates (its center was ${fmt(dist0, 0)} ${u} from the alignments as loaded).`
    : overlapping ? 'The model and the alignments already overlap (same coordinate system).' : `The model is ${fmt(dist0, 0)} ${u} from the alignments as loaded.`);
  const hdrUp = layer.header?.upAxis, usedUp = layer.placement.upAxis === 'z' ? 'z' : 'y';
  if (hdrUp && hdrUp !== usedUp) add('upaxis', 'Up axis', 'info', `The file header says ${hdrUp.toUpperCase()} is up, but the geometry is ${usedUp.toUpperCase()}-up (detected from surface directions and used).`);
  else add('upaxis', 'Up axis', 'pass', `${usedUp.toUpperCase()} is up${hdrUp ? ' (file header and geometry agree)' : ' (detected from surface directions)'}.`);

  const mode = opts.mode === 'verify' || (opts.mode !== 'global' && overlapping) ? 'verify' : 'global';
  report.mode = mode;
  const kCur = layer.k;
  let P, pol, orientAlt = null, posAlt = null, lead = null;

  if (mode === 'global') {
    // ---- 3. orientation candidates from road directions
    progress('Comparing road directions', 0.22);
    const hM = smoothCircular(pav.dirs, 1);
    const hAraw = new Float64Array(180);
    for (let i = 0; i < smp.n; i++) { const a = (((smp.T[i] / DEG) % 180) + 180) % 180; hAraw[Math.floor(a) % 180] += smp.W[i]; }
    const hA = smoothCircular(hAraw, 1);
    const corr = [orientationCorrelation(hA, hM, false), orientationCorrelation(hA, hM, true)];
    const cmax = Math.max(...corr[0], ...corr[1]) || 1;
    const cands = [];
    for (const mirror of [false, true]) {
      for (const pk of circularPeaks(corr[mirror ? 1 : 0], 3)) {
        if (pk.v < 0.5 * cmax) continue;
        cands.push({ mirror, theta: pk.t }, { mirror, theta: pk.t + 180 });
      }
    }
    if (!cands.some((q) => !q.mirror && (q.theta % 360) < 3)) cands.push({ mirror: false, theta: 0 });
    lap('orientation');

    // ---- 4. position by FFT correlation (coarse grid kept near 512 x 512); other units when the fit is poor
    const F = Math.max(1, Math.ceil(Math.max(fine.cell, (Math.max(Wm, Hm) + 2 * radius) / 480) / fine.cell));
    S.grid = fine.coarse(F);
    const search = makeFFTSearch(S);
    progress('Searching for the best position', 0.32);
    // other units: only those that make the model's size plausible next to the alignments (0.02x .. 20x their span)
    const sizeRatio = Math.max(Wm, Hm) / Math.max(1e-9, 2 * radius);
    const unitList = () => UNIT_KEYS.filter((key) => key !== pl0.units).map((key) => ({ key, s: unitScale(key, app.units) / kCur }))
      .filter((q) => Math.abs(q.s - 1) > 0.01 && q.s * sizeRatio > 0.02 && q.s * sizeRatio < 20);
    let units = [{ key: pl0.units, s: 1 }];
    if (sizeRatio < 0.05 || sizeRatio > 4) units = units.concat(unitList());
    const fftRes = [];
    const runSet = async (list) => { for (const uu of list) for (const q of cands) { fftRes.push(search({ ...q, s: uu.s, unit: uu.key })); await yieldUI(); } };
    await runSet(units);
    fftRes.sort((a, b) => b.score - a.score);
    if (fftRes[0].score < 0.6 && units.length === 1) { await runSet(unitList()); fftRes.sort((a, b) => b.score - a.score); }
    lap('fft');
    let top = fftRes[0];
    for (const dt of [-1.5, -1, -0.5, 0.5, 1, 1.5]) {
      const r = search({ mirror: top.mirror, theta: fftRes[0].theta + dt, s: top.s, unit: top.unit });
      if (r.score > top.score + 1e-9) top = r;
    }
    if (top !== fftRes[0]) { fftRes.unshift(top); }
    lap('fftRotation');
    if (Math.abs(top.s / s0 - 1) > 0.01) { // other units: map the pavement again at ~2.5 ft in the world
      fine = await rasterize(top.s);
      S.fine = fine; S.near = nearOf(fine, top.s); fcellW = fine.cell * top.s;
      lap('rasterUnits');
    }
    report.fft = { score: top.score, cell: S.grid.cell * top.s, candidates: fftRes.slice(0, 8).map((r) => ({ mirror: r.mirror, theta: +r.theta.toFixed(2), unit: r.unit, score: +r.score.toFixed(3), peaks: r.peaks.length })) };

    // ---- 5. screen the strongest hypotheses (plus the best of each other orientation) against the profiles
    const hyps = [];
    for (const r of fftRes) for (const pk of r.peaks) hyps.push({ th: r.theta * DEG, mirror: r.mirror, s: r.s, unit: r.unit, pE: pk.pE, pN: pk.pN, fft: pk.score });
    hyps.sort((a, b) => b.fft - a.fft);
    lead = hyps[0];
    const sameOrient = (a, b) => a.mirror === b.mirror && angDiff(a.th, b.th) < 5 * DEG && Math.abs(a.s / b.s - 1) < 0.01;
    const pick = [];
    for (const q of hyps) {
      if (pick.length >= 5) break;
      if (pick.some((p) => sameOrient(p, q) && Math.hypot(p.pE - q.pE, p.pN - q.pN) < 20 * ftU)) continue;
      pick.push(q);
    }
    for (const q of [hyps.find((x) => x.mirror !== lead.mirror), hyps.find((x) => x.mirror === lead.mirror && !sameOrient(x, lead))]) if (q && !pick.includes(q)) pick.push(q);
    progress('Matching profiles to the road surface', 0.5);
    const R0 = Math.max(1.5 * S.grid.cell * top.s, 20 * ftU), g = Math.max(fcellW, R0 / 8);
    const screened = [];
    for (const q of pick) {
      const r = (await refine(S, q, { R: R0, g, seeds: 3, idx: S.zFew, minStep: 0.5 * ftU })).best;
      screened.push({ h: q, P: r.P, v: r.v });
    }
    screened.sort((a, b) => b.v - a.v);
    lap('screen');
    const win = screened[0];
    // alternatives, scored the same way: a different orientation, or the same orientation somewhere else
    for (const q of screened.slice(1)) {
      if (!sameOrient(q.P, win.P)) { if (!orientAlt) orientAlt = q; }
      else if (Math.hypot(q.P.pE - win.P.pE, q.P.pN - win.P.pN) > 30 * ftU) { if (!posAlt) posAlt = q; }
    }
    report.screened = screened.map((q) => ({ mirror: q.P.mirror, rotationDeg: +(q.P.th / DEG).toFixed(3), unit: q.h.unit, score: +q.v.toFixed(1), fft: +q.h.fft.toFixed(3) }));
    // rotation scan: the road-direction and FFT steps leave ~0.5 deg of doubt, and 0.5 deg is ~15 ft at the far
    // end of a large model, more than the score's peaks are wide; so try each rotation with its own best shift
    progress('Refining the rotation', 0.65);
    let bestT = null;
    for (let k = -5; k <= 5; k++) {
      const r = (await refine(S, { ...win.P, th: win.P.th + k * 0.15 * DEG }, { R: 15 * ftU, g: fcellW, seeds: 4, idx: S.zFew, minStep: 0.25 * ftU, rotStep: 0 })).best;
      if (!bestT || r.v > bestT.v) bestT = r;
    }
    lap('rotation');
    progress('Refining', 0.8);
    pol = await polish(S, bestT.P, fcellW, 0.05 * DEG);
    P = { ...pol.best.P, unit: win.h.unit, vFew: win.v };
    lap('refine');
  } else {
    progress('Checking the current placement', 0.4);
    pol = await polish(S, curP, fcellW, 0.05 * DEG);
    P = { ...pol.best.P, unit: pl0.units };
    lap('refine');
  }

  // ---- 6. final numbers
  progress('Checking the result', 0.9);
  const es = S.hasZ ? elevScore(S, P) : null;
  let tZ = es && Number.isFinite(es.tZ) ? es.tZ : pl0.tZ;
  // keep the model's own elevations (or the current shift) when the profiles agree with them within 0.2 ft
  const zKeep = mode === 'verify' ? pl0.tZ : 0, zFound = tZ, zKept = S.hasZ && Math.abs(tZ - zKeep) <= 0.2 * ftU;
  if (zKept) tZ = zKeep;
  const cov = coverScore(S, P);
  // agreement with a plan-only answer: distance to the nearest shift that keeps (nearly) as many alignment points on pavement
  let agreeDist = NaN;
  if (S.hasZ) {
    const rr = 40 * ftU, gg = Math.max(fcellW, 2.5 * ftU), pts = [];
    let mx = 0;
    for (let dy = -rr; dy <= rr + 1e-9; dy += gg) for (let dx = -rr; dx <= rr + 1e-9; dx += gg) {
      const v = coverScore(S, { ...P, pE: P.pE + dx, pN: P.pN + dy }).weighted;
      pts.push([dx, dy, v]); mx = Math.max(mx, v);
    }
    agreeDist = Math.min(...pts.filter((q) => q[2] >= mx - 0.02).map((q) => Math.hypot(q[0], q[1])));
  }
  // per alignment, and probe points for the independent ray check
  const per = smp.list.map((a) => ({ id: a.id, name: a.name, n: 0, over: 0, onPave: 0, zN: 0, zOk: 0 }));
  const o = S.tmp, probes = [];
  for (let i = 0; i < smp.n; i++) {
    const st = per[smp.AI[i]];
    st.n++;
    const [ux, uy] = toModel(P, smp.E[i], smp.N[i]);
    const gi = Math.floor((ux - S.near.x0) / S.near.cell), gj = Math.floor((uy - S.near.y0) / S.near.cell);
    if (gi < 0 || gj < 0 || gi >= S.near.w || gj >= S.near.h || !S.near.g[gj * S.near.w + gi]) continue;
    st.over++;
    if (!surfaceAt(fine, ux, uy, S.levelGap, o)) continue;
    st.onPave++;
    const z = smp.Z[i];
    if (!Number.isFinite(z)) continue;
    st.zN++;
    const zh = P.s * o.hi + tZ, zl = o.lo === o.lo ? P.s * o.lo + tZ : NaN;
    const zm = Number.isFinite(zl) && Math.abs(zl - z) < Math.abs(zh - z) ? zl : zh;
    if (Math.abs(z - zm) <= S.tol) st.zOk++;
    probes.push([smp.E[i], smp.N[i], z, zm]);
  }
  const pstep = Math.max(1, Math.floor(probes.length / 300));
  report.probes = probes.filter((_, i) => i % pstep === 0);

  // placement in layer terms (a unit change goes into the units, not the scale)
  const unitKey = P.unit || pl0.units;
  const ct = Math.cos(P.th), stn = Math.sin(P.th), cy = P.mirror ? -c[1] : c[1];
  const placement = {
    units: unitKey,
    scale: unitKey !== pl0.units ? 1 : P.s,
    rotationDeg: (((P.th / DEG) % 360) + 540) % 360 - 180,
    mirror: !!P.mirror,
    tE: P.pE - P.s * (ct * c[0] - stn * cy),
    tN: P.pN - P.s * (stn * c[0] + ct * cy),
    tZ,
  };
  report.placement = placement;
  report.pivot = { E: P.pE, N: P.pN };

  // ---- 7. checks
  if (mode === 'global') {
    const parts = [`Rotation ${fmt(placement.rotationDeg, 3)}°, ${P.mirror ? 'mirrored (north flipped)' : 'not mirrored'}.`];
    const oR = orientAlt ? orientAlt.v / Math.max(1e-9, P.vFew) : 0;
    if (orientAlt) parts.push(`The best ${orientAlt.P.mirror !== P.mirror ? (orientAlt.P.mirror ? 'mirrored' : 'unmirrored') : `other rotation (${fmt((((orientAlt.P.th / DEG) % 360) + 360) % 360, 0)}°)`} fit matches ${pct(oR)} as well.`);
    add('orientation', 'Rotation & mirror', oR < 0.7 ? 'pass' : oR < 0.9 ? 'warn' : 'fail', parts.join(' '));
    const hdrScale = layer.format === 'fbx' && layer.header?.unitScaleFactor && Math.abs(layer.header.unitScaleFactor - 1) > 1e-6;
    if (unitKey !== pl0.units) add('units', 'Units', 'warn', `The model matches best in ${unitKey} (it was read as ${pl0.units}). Changed.`);
    else add('units', 'Units', 'pass', `The model's size matches the alignments in ${unitKey}${hdrScale ? ` (the FBX header's unit scale ${layer.header.unitScaleFactor} is not applied; the geometry is already in ${unitKey})` : ''}.`);
    const pR = posAlt ? posAlt.v / Math.max(1e-9, P.vFew) : 0;
    add('unique', 'Unique match', pR < 0.7 ? 'pass' : pR < 0.9 ? 'warn' : 'fail', posAlt
      ? `The next-best position (${fmt(Math.hypot(posAlt.P.pE - P.pE, posAlt.P.pN - P.pN), 0)} ${u} away) matches the profiles ${pct(pR)} as well${pR >= 0.7 ? ' — similar-looking places exist; check the result' : ''}.`
      : `No other position came close (${report.screened.length} candidates tested).`);
    report.stats = { orientRatio: oR, uniqueRatio: pR };
  } else {
    report.stats = {};
    const gain = report.current.elevObj != null && es ? es.obj / Math.max(1e-9, report.current.elevObj) : null;
    add('orientation', 'Rotation & mirror', 'info', `Kept the current orientation and checked nearby positions only (rotation ${fmt(placement.rotationDeg, 3)}°${P.mirror ? ', mirrored' : ''}).`);
    if (gain != null) add('current', 'Current placement', report.current.elev >= 0.35 && gain < 1.25 ? 'pass' : 'warn',
      `As placed, ${pct(report.current.elev || 0)} of profile points on the model are within ±${fmt(S.tol, 2)} ${u} of the road surface; the best nearby placement gives ${pct(es.count / Math.max(1, es.inside))}.`);
  }
  add('planfit', 'On the pavement', cov.near >= 0.6 ? 'pass' : cov.near >= 0.35 ? 'warn' : 'fail',
    `${pct(cov.near)} of alignment points over the model fall on its pavement (${pct(cov.nearFrac)} of all alignment points are over the model).`);
  if (S.hasZ) {
    const fracIn = es.count / Math.max(1, es.inside);
    add('elev', 'Profile vs road surface', fracIn >= 0.35 ? 'pass' : fracIn >= 0.15 ? 'warn' : 'fail',
      `${pct(fracIn)} of profile points on the pavement are within ±${fmt(S.tol, 2)} ${u} of the road surface (average gap of those ${fmt(es.mad, 2)} ${u}).`);
    add('zshift', 'Elevations', 'info', zKept
      ? `The model's ${mode === 'verify' ? 'vertical position already matches' : 'elevations are already real'}: the profiles differ by ${fmt(zFound - zKeep, 2)} ${u} on average, so ${mode === 'verify' ? 'it is' : 'they are'} left as is.`
      : `A vertical shift of ${fmt(tZ, 2)} ${u} lines the model up with the profiles.`);
    add('agree', 'Plan and elevation agree', agreeDist <= 10 * ftU ? 'pass' : agreeDist <= 40 * ftU ? 'warn' : 'fail', agreeDist < 0.5 * ftU
      ? 'The profile-based answer also keeps the most alignment points on the pavement.'
      : `A plan-only fit (most alignment points on the pavement) is ${fmt(agreeDist, 1)} ${u} from the profile-based answer.`);
    const r = pol.rival;
    add('repeat', 'Repeatable', !r || r.ratio < 0.95 ? 'pass' : 'warn', !r
      ? `No other position within ${fmt(30 * ftU, 0)} ${u} comes close.`
      : `The best rival position within ${fmt(30 * ftU, 0)} ${u} (${fmt(r.dist, 1)} ${u} away) matches the profiles ${pct(r.ratio)} as well${r.ratio >= 0.95 ? ' — the position may be off by that much; a point pair would settle it' : ''}.`);
  } else {
    add('elev', 'Profile vs road surface', 'warn', 'The alignments have no profiles, so elevations were not checked and the fit is plan-only (accurate to about a lane width).');
  }
  const outside = per.filter((a) => a.n >= 5 && a.over / a.n < 0.2).map((a) => a.name);
  const offRoad = per.filter((a) => a.over >= 10 && a.onPave / a.over < 0.3).map((a) => a.name);
  const lines = [];
  if (offRoad.length) lines.push(`Mostly off the pavement: ${offRoad.join(', ')}.`);
  if (outside.length) lines.push(`Not in this model: ${outside.join(', ')}.`);
  add('peralign', 'Each alignment', offRoad.length ? 'warn' : 'pass', lines.length ? lines.join(' ') : `All ${per.length} alignments run on the model's pavement.`);
  if (S.hasZ) { // a real match has whole alignments whose profile follows the road surface, not scattered points
    const withZ = per.filter((a) => a.zN >= 20);
    const good = withZ.filter((a) => a.zOk / a.zN >= 0.5).sort((a, b) => b.zOk / b.zN - a.zOk / a.zN);
    const need = Math.min(2, withZ.length);
    add('profiles', 'Profiles that match', !withZ.length ? 'warn' : good.length >= need ? 'pass' : good.length ? 'warn' : 'fail', !withZ.length
      ? 'No alignment has enough profile points on the model to compare.'
      : good.length
        ? `${good.length} of ${withZ.length} alignments on the model follow its road surface within ±${fmt(S.tol, 2)} ${u} for at least half their length (best: ${good.slice(0, 3).map((a) => `${a.name} ${pct(a.zOk / a.zN)}`).join(', ')}).`
        : `No alignment's profile follows the model's road surface for even half its length (best ${pct(Math.max(...withZ.map((a) => a.zOk / a.zN)))}) — this may be the wrong model or the wrong alignments.`);
  }
  const moved = Math.hypot(placement.tE - pl0.tE, placement.tN - pl0.tN);
  report.moved = { plan: moved, z: placement.tZ - pl0.tZ, rotation: placement.rotationDeg - (pl0.rotationDeg || 0) };
  add('moved', 'Change', 'info', `Moves the model ${fmt(moved, moved > 100 ? 0 : 2)} ${u} in plan and ${fmt(placement.tZ - pl0.tZ, 2)} ${u} vertically; rotation ${fmt(placement.rotationDeg, 3)}°${placement.mirror ? ', mirrored' : ''}${unitKey !== pl0.units ? `, units ${unitKey}` : ''}.`);

  // ---- 8. confidence
  const st = Object.fromEntries(checks.map((q) => [q.key, q.status]));
  const fails = checks.filter((q) => q.status === 'fail').length;
  let conf = 'low';
  if (!fails) {
    if (S.hasZ) conf = st.elev === 'pass' && st.agree === 'pass' && st.repeat === 'pass' && st.profiles === 'pass' && (st.unique ?? 'pass') === 'pass' && (st.orientation === 'pass' || st.orientation === 'info') && st.planfit === 'pass' ? 'high' : 'medium';
    else conf = st.planfit === 'pass' && (st.unique ?? 'pass') === 'pass' ? 'medium' : 'low';
  }
  report.confidence = conf;
  report.ok = true;
  report.perAlignment = per.map((a) => ({ name: a.name, over: a.n ? a.over / a.n : 0, onPave: a.over ? a.onPave / a.over : 0, zMatch: a.zN ? a.zOk / a.zN : null }));
  Object.assign(report.stats, {
    cover: cov.near, overModel: cov.nearFrac, elev: es ? es.count / Math.max(1, es.inside) : null, elevObj: es ? es.obj : null, elevCount: es ? es.count : null,
    tZ, zFound, zKept, agreeDist, rival: pol?.rival || null, samples: smp.n, profileSamples: smp.zIdx.length, cell: fcellW, triangles: pav.n,
  });
  lap('checks');
  report.ms = Math.round(performance.now() - t0);
  progress('Done', 1);
  return report;
}
/**
 * Should a report be applied automatically? Only a high-confidence result that is clearly better than the current
 * placement. { apply, reason, confirmed } — confirmed: the current placement itself checks out.
 */
export function fitDecision(report, { force = false } = {}) {
  if (!report?.ok) return { apply: false, reason: 'the fit could not run' };
  if (force) return { apply: true, reason: 'requested' };
  const m = report.moved, cur = report.current, st = report.stats;
  const curGood = cur.elev != null ? cur.elev >= 0.35 : cur.cover >= 0.6;
  if (m.plan < 0.05 && Math.abs(m.z) < 0.05 && Math.abs(m.rotation) < 0.001) return { apply: false, reason: 'already in place', confirmed: curGood };
  const better = st.elevObj != null && cur.elevObj != null ? st.elevObj > 1.1 * cur.elevObj + 5 : st.cover > cur.cover + 0.05;
  if (!better) return { apply: false, reason: report.mode === 'verify' ? 'the current placement is as good' : 'not better than the current placement', confirmed: curGood };
  if (report.confidence !== 'high') return { apply: false, reason: `${report.confidence} confidence` };
  return { apply: true, reason: report.mode === 'verify' ? 'clearly better nearby' : 'high confidence' };
}

/**
 * Independent check after applying, through the app's own surface ray casts (the code path the drive uses):
 *  - the rendered model surface must be where the fit's raster said it would be (catches transform mistakes)
 *  - profile points must sit on that surface as often as the fit predicted.
 * Adds a 'ray' check to the report and returns it.
 */
export async function verifyWithRays(app, report) {
  const ftU = unitScale('ft', app.units), tol = 0.3 * ftU, u = app.unitLabel || 'ft';
  const pts = report.probes || [];
  let hit = 0, same = 0, ok = 0;
  for (let i = 0; i < pts.length; i++) {
    const [E, N, zProf, zModel] = pts[i];
    const sz = app.surfaceZ(E, N, zModel);
    if (Number.isFinite(sz)) {
      hit++;
      if (Math.abs(sz - zModel) <= 0.25 * ftU) same++;
      if (Math.abs(sz - zProf) <= tol) ok++;
    }
    if (i % 50 === 49) await yieldUI();
  }
  const fSame = hit ? same / hit : 0, fOk = hit ? ok / hit : 0, expect = report.stats?.elev;
  let status = 'pass';
  if (!pts.length) status = 'warn';
  else if (hit < 0.5 * pts.length || fSame < 0.5) status = 'fail';
  else if (fSame < 0.8 || (expect != null && fOk < expect - 0.25)) status = 'warn';
  const detail = !pts.length ? 'No profile points on the pavement to check.'
    : `At ${pts.length} spots the displayed model surface ${hit < pts.length ? `was found at ${hit}, and ` : ''}matches the fit's surface at ${Math.round(fSame * 100)}%; ${Math.round(fOk * 100)}% are within ±${tol.toFixed(2)} ${u} of the profile${expect != null ? ` (the fit predicted ${Math.round(expect * 100)}%)` : ''}.`;
  const check = { key: 'ray', label: 'Displayed surface (ray casts)', status, detail };
  report.checks = report.checks.filter((q) => q.key !== 'ray');
  report.checks.push(check);
  report.stats.ray = { hit, same: fSame, ok: fOk };
  if (status === 'fail') report.confidence = 'low';
  else if (status === 'warn' && report.confidence === 'high') report.confidence = 'medium';
  return check;
}
