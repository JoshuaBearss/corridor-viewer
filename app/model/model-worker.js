/* Corridor Viewer - model parsing worker (classic worker, no imports).
 *
 * Parses FBX (binary 7.x and ASCII) and OBJ files into "elements": one per (object, material) with
 *   positions  Float32Array  - file coordinates minus a double-precision origin (keeps state-plane
 *                              coordinates precise on the GPU)
 *   normals    Int8Array     - unit normals * 127 (may be null)
 *   indices    Uint32Array   - triangle list into the welded vertices
 * Elements are streamed to the page in batches; embedded FBX textures are sent separately.
 */
'use strict';

self.onmessage = async (ev) => {
  const msg = ev.data;
  if (msg && msg.cmd === 'inflate') { // helper mode: this script also runs as a decompression helper
    try {
      const out = await inflate(new Uint8Array(msg.bytes));
      self.postMessage({ type: 'inflated', rid: msg.rid, bytes: out.buffer }, [out.buffer]);
    } catch (e) { self.postMessage({ type: 'inflated', rid: msg.rid, error: String((e && e.message) || e) }); }
    return;
  }
  if (!msg || msg.cmd !== 'parse') return;
  const ctx = new Ctx(msg.id);
  try {
    let summary;
    if (msg.format === 'fbx') summary = await parseFBX(msg.file, ctx, msg.options || {});
    else if (msg.format === 'obj') summary = await parseOBJ(msg.file, ctx, msg.options || {});
    else throw new Error('Unsupported format: ' + msg.format);
    ctx.flush();
    summary.timings = Object.fromEntries(Object.entries(ctx.t).map(([k, v]) => [k, Math.round(v)]));
    self.postMessage({ type: 'done', id: msg.id, summary });
  } catch (e) {
    self.postMessage({ type: 'error', id: msg.id, message: String((e && e.message) || e) });
  }
};

class Ctx {
  constructor(id) { this.id = id; this.batch = []; this.transfer = []; this.bytes = 0; this.last = 0; this.count = 0; this.t = {}; }
  /** Accumulate time spent in a named stage (reported in summary.timings, ms). */
  time(key, t0) { this.t[key] = (this.t[key] || 0) + (performance.now() - t0); }
  progress(phase, frac) {
    const now = Date.now();
    if (now - this.last > 150 || frac >= 1) { this.last = now; self.postMessage({ type: 'progress', id: this.id, phase, frac }); }
  }
  element(el) {
    this.count++;
    this.batch.push(el);
    this.transfer.push(el.positions.buffer, el.indices.buffer);
    if (el.normals) this.transfer.push(el.normals.buffer);
    this.bytes += el.positions.byteLength + el.indices.byteLength;
    if (this.bytes > 16e6 || this.batch.length >= 256) this.flush();
  }
  flush() {
    if (!this.batch.length) return;
    self.postMessage({ type: 'elements', id: this.id, elements: this.batch }, this.transfer);
    this.batch = []; this.transfer = []; this.bytes = 0;
  }
  texture(name, bytes, mime) { self.postMessage({ type: 'texture', id: this.id, name, bytes, mime }, [bytes]); }
}

// ------------------------------------------------------------------------------------------------
// Growable typed arrays
// ------------------------------------------------------------------------------------------------
class Grow {
  constructor(Type, cap) { this.T = Type; this.a = new Type(cap || 1024); this.n = 0; }
  ensure(k) {
    if (this.n + k <= this.a.length) return;
    let cap = this.a.length * 2; while (cap < this.n + k) cap *= 2;
    const b = new this.T(cap); b.set(this.a.subarray(0, this.n)); this.a = b;
  }
  push3(x, y, z) { this.ensure(3); const a = this.a, n = this.n; a[n] = x; a[n + 1] = y; a[n + 2] = z; this.n = n + 3; }
  push2(x, y) { this.ensure(2); this.a[this.n] = x; this.a[this.n + 1] = y; this.n += 2; }
  view() { return this.a.subarray(0, this.n); }
}

// ------------------------------------------------------------------------------------------------
// Welding (merge identical position+normal) and element output
// ------------------------------------------------------------------------------------------------
function weld(P, N, n) {
  let cap = 16; while (cap < n * 2) cap <<= 1;
  const mask = cap - 1;
  const table = new Int32Array(cap).fill(-1);
  const PU = new Uint32Array(P.buffer, P.byteOffset, 3 * n);
  const outP = new Float32Array(3 * n), OU = new Uint32Array(outP.buffer);
  const outN = N ? new Int8Array(3 * n) : null;
  const idx = new Uint32Array(n);
  let m = 0;
  for (let i = 0; i < n; i++) {
    const i3 = 3 * i, a = PU[i3], b = PU[i3 + 1], c = PU[i3 + 2];
    let h = Math.imul(a ^ (a >>> 16), 0x45d9f3b) ^ Math.imul(b ^ (b >>> 15), 0x2c1b3c6d) ^ Math.imul(c ^ (c >>> 13), 0x297a2d39);
    let na = 0, nb = 0, nc = 0;
    if (N) { na = N[i3]; nb = N[i3 + 1]; nc = N[i3 + 2]; h ^= Math.imul((na & 255) | ((nb & 255) << 8) | ((nc & 255) << 16), 0x9e3779b1); }
    let slot = (h >>> 0) & mask;
    for (;;) {
      const j = table[slot];
      if (j === -1) {
        table[slot] = m;
        const m3 = 3 * m;
        OU[m3] = a; OU[m3 + 1] = b; OU[m3 + 2] = c;
        if (N) { outN[m3] = na; outN[m3 + 1] = nb; outN[m3 + 2] = nc; }
        idx[i] = m++;
        break;
      }
      const j3 = 3 * j;
      if (OU[j3] === a && OU[j3 + 1] === b && OU[j3 + 2] === c && (!N || (outN[j3] === na && outN[j3 + 1] === nb && outN[j3 + 2] === nc))) { idx[i] = j; break; }
      slot = (slot + 1) & mask;
    }
  }
  return { positions: outP.slice(0, 3 * m), normals: outN ? outN.slice(0, 3 * m) : null, indices: idx, count: m };
}

/** Build an element from per-corner arrays (3 corners per triangle). */
function emitElement(ctx, name, material, color, texture, Pc, Nc, corners) {
  if (corners < 3) return;
  const t0 = performance.now();
  const w = weld(Pc, Nc, corners);
  ctx.time('weld', t0);
  const p = w.positions;
  let x0 = Infinity, y0 = Infinity, z0 = Infinity, x1 = -Infinity, y1 = -Infinity, z1 = -Infinity, sum = 0;
  for (let i = 0; i < p.length; i += 3) {
    const x = p[i], y = p[i + 1], z = p[i + 2];
    if (x < x0) x0 = x; if (x > x1) x1 = x;
    if (y < y0) y0 = y; if (y > y1) y1 = y;
    if (z < z0) z0 = z; if (z > z1) z1 = z;
    sum += x * 0.31 + y * 0.57 + z * 0.73;
  }
  ctx.element({
    name, material, color, texture,
    positions: p, normals: w.normals, indices: w.indices,
    bbox: [x0, y0, z0, x1, y1, z1],
    fp: `${corners / 3}|${w.count}|${sum.toFixed(2)}|${x0.toFixed(2)},${y0.toFixed(2)},${z0.toFixed(2)}`,
  });
}

function medianOf(arr) {
  if (!arr.length) return 0;
  const a = Float64Array.from(arr).sort();
  return a[a.length >> 1];
}

// ------------------------------------------------------------------------------------------------
// FBX
// ------------------------------------------------------------------------------------------------

/**
 * Decompression spread over a few helper workers (this same script in helper mode): zlib inflate is most
 * of an FBX parse and a worker uses one core. Small arrays and any helper failure fall back to inflating here.
 */
class InflatePool {
  constructor(n) {
    this.workers = []; this.load = []; this.pending = new Map(); this.rid = 0; this.broken = false;
    if (n < 1 || typeof Worker !== 'function') return;
    try {
      for (let i = 0; i < n; i++) {
        const w = new Worker(self.location.href, { name: 'cv-inflate' });
        w.onmessage = (e) => this._done(e.data);
        w.onerror = (e) => { e.preventDefault?.(); this._fail(i); };
        this.workers.push(w); this.load.push(0);
      }
    } catch { this.close(); }
  }
  get size() { return this.broken ? 0 : this.workers.length; }
  run(u8) {
    if (!this.size || u8.length < 32768) return inflate(u8);
    let i = 0;
    for (let k = 1; k < this.load.length; k++) if (this.load[k] < this.load[i]) i = k;
    const copy = u8.slice();
    const rid = ++this.rid;
    this.load[i] += u8.length;
    return new Promise((res, rej) => {
      this.pending.set(rid, { res, rej, i, src: u8 });
      this.workers[i].postMessage({ cmd: 'inflate', rid, bytes: copy.buffer }, [copy.buffer]);
    });
  }
  _done(m) {
    const p = this.pending.get(m.rid);
    if (!p) return;
    this.pending.delete(m.rid);
    this.load[p.i] -= p.src.length;
    if (m.error) inflate(p.src).then(p.res, p.rej); // retry here before giving up
    else p.res(new Uint8Array(m.bytes));
  }
  _fail() {
    // a helper could not start (e.g. nested workers blocked): finish everything here
    this.broken = true;
    for (const [rid, p] of this.pending) { this.pending.delete(rid); inflate(p.src).then(p.res, p.rej); }
    this.close();
  }
  close() { for (const w of this.workers) { try { w.terminate(); } catch { /* gone */ } } this.workers = []; }
}

async function inflate(u8) {
  const ds = new DecompressionStream('deflate');
  const stream = new Blob([u8]).stream().pipeThrough(ds);
  return new Uint8Array(await new Response(stream).arrayBuffer());
}

function parseBinaryFBX(buf) {
  const dv = new DataView(buf), u8 = new Uint8Array(buf);
  const version = dv.getUint32(23, true);
  const is64 = version >= 7500;
  const td = new TextDecoder('utf-8');
  function readNode(off) {
    let end, nProps;
    if (is64) { end = Number(dv.getBigUint64(off, true)); nProps = Number(dv.getBigUint64(off + 8, true)); off += 24; }
    else { end = dv.getUint32(off, true); nProps = dv.getUint32(off + 4, true); off += 12; }
    const nameLen = u8[off]; off += 1;
    if (end === 0) return null;
    let name = '';
    for (let i = 0; i < nameLen; i++) name += String.fromCharCode(u8[off + i]);
    off += nameLen;
    const props = new Array(nProps);
    for (let i = 0; i < nProps; i++) {
      const t = u8[off]; off += 1;
      switch (t) {
        case 89: props[i] = dv.getInt16(off, true); off += 2; break; // Y
        case 67: props[i] = u8[off] !== 0; off += 1; break; // C
        case 73: props[i] = dv.getInt32(off, true); off += 4; break; // I
        case 70: props[i] = dv.getFloat32(off, true); off += 4; break; // F
        case 68: props[i] = dv.getFloat64(off, true); off += 8; break; // D
        case 76: props[i] = dv.getBigInt64(off, true).toString(); off += 8; break; // L (ids as strings)
        case 102: case 100: case 108: case 105: case 98: { // f d l i b arrays
          const len = dv.getUint32(off, true), enc = dv.getUint32(off + 4, true), clen = dv.getUint32(off + 8, true);
          off += 12;
          props[i] = { arr: String.fromCharCode(t), len, enc, off, clen };
          off += clen;
          break;
        }
        case 83: { const l = dv.getUint32(off, true); off += 4; props[i] = td.decode(u8.subarray(off, off + l)); off += l; break; } // S
        case 82: { const l = dv.getUint32(off, true); off += 4; props[i] = { raw: true, off, len: l }; off += l; break; } // R
        default: throw new Error('Unsupported FBX property type ' + t + ' at byte ' + (off - 1));
      }
    }
    const children = [];
    while (off < end) {
      const c = readNode(off);
      if (!c) break;
      children.push(c.node);
      off = c.next;
    }
    return { node: { name, props, children }, next: end };
  }
  const nodes = [];
  let off = 27;
  while (off < buf.byteLength - 160) {
    const r = readNode(off);
    if (!r) break;
    nodes.push(r.node);
    off = r.next;
  }
  return { version, nodes, binary: true };
}

/** Minimal ASCII FBX parser producing the same node structure as the binary parser. */
function parseAsciiFBX(text) {
  let i = 0;
  const n = text.length;
  const root = { name: '', props: [], children: [] };
  const stack = [root];
  let cur = null;
  const skipWs = () => {
    for (;;) {
      while (i < n && text.charCodeAt(i) <= 32) i++;
      if (text[i] === ';') { while (i < n && text[i] !== '\n') i++; continue; }
      break;
    }
  };
  while (i < n) {
    skipWs();
    if (i >= n) break;
    const ch = text[i];
    if (ch === '}') { stack.pop(); i++; cur = null; continue; }
    // read identifier up to ':'
    const colon = text.indexOf(':', i);
    if (colon < 0) break;
    const name = text.slice(i, colon).trim();
    i = colon + 1;
    const node = { name, props: [], children: [] };
    stack[stack.length - 1].children.push(node);
    // values until '{' or newline
    for (;;) {
      while (i < n && (text[i] === ' ' || text[i] === '\t' || text[i] === ',' || text[i] === '\r')) i++;
      if (i >= n) break;
      const c = text[i];
      if (c === '\n') { i++; break; }
      if (c === '{') { i++; stack.push(node); break; }
      if (c === '}') break;
      if (c === '"') {
        const e = text.indexOf('"', i + 1);
        node.props.push(text.slice(i + 1, e).replace(/::/, '\u0000\u0001'));
        i = e + 1;
      } else if (c === ';') { while (i < n && text[i] !== '\n') i++; }
      else {
        let e = i;
        while (e < n && !/[,\s{}]/.test(text[e])) e++;
        const tok = text.slice(i, e);
        if (tok[0] === '*') node.props.push({ asciiCount: parseInt(tok.slice(1), 10) });
        else { const v = Number(tok); node.props.push(Number.isFinite(v) && tok !== '' ? v : tok); }
        i = e;
      }
    }
    cur = node;
  }
  void cur;
  // convert "*N { a: ... }" blocks to arrays
  const fix = (node) => {
    if (node.props.length === 1 && node.props[0] && node.props[0].asciiCount !== undefined) {
      const a = node.children.find((c) => c.name === 'a');
      node.props = [{ ascii: a ? a.props.map(Number) : [] }];
      node.children = [];
    }
    node.children.forEach(fix);
  };
  fix(root);
  // ASCII object ids: first prop numeric; names "Model::Name" -> "Name\0\1Model"
  const flipNames = (node) => {
    for (let k = 0; k < node.props.length; k++) {
      const p = node.props[k];
      if (typeof p === 'number' && k === 0 && node.name !== 'P') node.props[k] = String(p);
      if (typeof p === 'string' && p.includes('\u0000\u0001')) {
        const [cls, nm] = p.split('\u0000\u0001');
        node.props[k] = nm + '\u0000\u0001' + cls;
      }
    }
    if (node.name === 'C') { node.props[1] = String(node.props[1]); node.props[2] = String(node.props[2]); }
    node.children.forEach(flipNames);
  };
  flipNames(root);
  return { version: 7000, nodes: root.children, binary: false };
}

function child(node, name) {
  if (!node) return null;
  for (const c of node.children) if (c.name === name) return c;
  return null;
}

function props70(node) {
  const out = {};
  const p = child(node, 'Properties70') || child(node, 'Properties60');
  if (p) for (const c of p.children) if (c.name === 'P' || c.name === 'Property') out[c.props[0]] = c.props.slice(c.name === 'P' ? 4 : 3);
  return out;
}

const cleanName = (s) => (typeof s === 'string' ? s.split('\u0000\u0001')[0].replace(/^(Model|Material|Geometry|Texture|Video)::/, '') : String(s));

// ---- 4x4 matrices (column-major, double)
const M4 = {
  I() { const m = new Float64Array(16); m[0] = m[5] = m[10] = m[15] = 1; return m; },
  mul(a, b) {
    const o = new Float64Array(16);
    for (let c = 0; c < 4; c++) for (let r = 0; r < 4; r++) {
      o[c * 4 + r] = a[r] * b[c * 4] + a[4 + r] * b[c * 4 + 1] + a[8 + r] * b[c * 4 + 2] + a[12 + r] * b[c * 4 + 3];
    }
    return o;
  },
  T(v) { const m = M4.I(); m[12] = v[0] || 0; m[13] = v[1] || 0; m[14] = v[2] || 0; return m; },
  S(v) { const m = M4.I(); m[0] = v[0] ?? 1; m[5] = v[1] ?? 1; m[10] = v[2] ?? 1; return m; },
  Rx(d) { const a = (d * Math.PI) / 180, c = Math.cos(a), s = Math.sin(a), m = M4.I(); m[5] = c; m[6] = s; m[9] = -s; m[10] = c; return m; },
  Ry(d) { const a = (d * Math.PI) / 180, c = Math.cos(a), s = Math.sin(a), m = M4.I(); m[0] = c; m[2] = -s; m[8] = s; m[10] = c; return m; },
  Rz(d) { const a = (d * Math.PI) / 180, c = Math.cos(a), s = Math.sin(a), m = M4.I(); m[0] = c; m[1] = s; m[4] = -s; m[5] = c; return m; },
  euler(v, order = 0) {
    const x = M4.Rx(v[0] || 0), y = M4.Ry(v[1] || 0), z = M4.Rz(v[2] || 0);
    switch (order) {
      case 1: return M4.mul(y, M4.mul(z, x)); // XZY
      case 2: return M4.mul(x, M4.mul(z, y)); // YZX
      case 3: return M4.mul(z, M4.mul(x, y)); // YXZ
      case 4: return M4.mul(y, M4.mul(x, z)); // ZXY
      case 5: return M4.mul(x, M4.mul(y, z)); // ZYX
      default: return M4.mul(z, M4.mul(y, x)); // XYZ
    }
  },
  inv(m) {
    const a = m, o = new Float64Array(16);
    const b00 = a[0] * a[5] - a[1] * a[4], b01 = a[0] * a[6] - a[2] * a[4], b02 = a[0] * a[7] - a[3] * a[4];
    const b03 = a[1] * a[6] - a[2] * a[5], b04 = a[1] * a[7] - a[3] * a[5], b05 = a[2] * a[7] - a[3] * a[6];
    const b06 = a[8] * a[13] - a[9] * a[12], b07 = a[8] * a[14] - a[10] * a[12], b08 = a[8] * a[15] - a[11] * a[12];
    const b09 = a[9] * a[14] - a[10] * a[13], b10 = a[9] * a[15] - a[11] * a[13], b11 = a[10] * a[15] - a[11] * a[14];
    let det = b00 * b11 - b01 * b10 + b02 * b09 + b03 * b08 - b04 * b07 + b05 * b06;
    if (!det) return M4.I();
    det = 1 / det;
    o[0] = (a[5] * b11 - a[6] * b10 + a[7] * b09) * det; o[1] = (a[2] * b10 - a[1] * b11 - a[3] * b09) * det;
    o[2] = (a[13] * b05 - a[14] * b04 + a[15] * b03) * det; o[3] = (a[10] * b04 - a[9] * b05 - a[11] * b03) * det;
    o[4] = (a[6] * b08 - a[4] * b11 - a[7] * b07) * det; o[5] = (a[0] * b11 - a[2] * b08 + a[3] * b07) * det;
    o[6] = (a[14] * b02 - a[12] * b05 - a[15] * b01) * det; o[7] = (a[8] * b05 - a[10] * b02 + a[11] * b01) * det;
    o[8] = (a[4] * b10 - a[5] * b08 + a[7] * b06) * det; o[9] = (a[1] * b08 - a[0] * b10 - a[3] * b06) * det;
    o[10] = (a[12] * b04 - a[13] * b02 + a[15] * b00) * det; o[11] = (a[9] * b02 - a[8] * b04 - a[11] * b00) * det;
    o[12] = (a[5] * b07 - a[4] * b09 - a[6] * b06) * det; o[13] = (a[0] * b09 - a[1] * b07 + a[2] * b06) * det;
    o[14] = (a[13] * b01 - a[12] * b03 - a[14] * b00) * det; o[15] = (a[8] * b03 - a[9] * b01 + a[10] * b00) * det;
    return o;
  },
  isIdentity(m) { const I = M4.I(); for (let i = 0; i < 16; i++) if (Math.abs(m[i] - I[i]) > 1e-12) return false; return true; },
};

function fbxLocalMatrix(p) {
  const v = (k, d) => (p[k] ? [Number(p[k][0]), Number(p[k][1]), Number(p[k][2])] : d);
  const order = p.RotationOrder ? Number(p.RotationOrder[0]) || 0 : 0;
  const T = M4.T(v('Lcl Translation', [0, 0, 0]));
  const R = M4.euler(v('Lcl Rotation', [0, 0, 0]), order);
  const S = M4.S(v('Lcl Scaling', [1, 1, 1]));
  const Roff = M4.T(v('RotationOffset', [0, 0, 0])), Rp = M4.T(v('RotationPivot', [0, 0, 0]));
  const Rpre = M4.euler(v('PreRotation', [0, 0, 0]), 0), Rpost = M4.euler(v('PostRotation', [0, 0, 0]), 0);
  const Soff = M4.T(v('ScalingOffset', [0, 0, 0])), Sp = M4.T(v('ScalingPivot', [0, 0, 0]));
  let m = M4.mul(T, Roff);
  m = M4.mul(m, Rp); m = M4.mul(m, Rpre); m = M4.mul(m, R); m = M4.mul(m, M4.inv(Rpost)); m = M4.mul(m, M4.inv(Rp));
  m = M4.mul(m, Soff); m = M4.mul(m, Sp); m = M4.mul(m, S); m = M4.mul(m, M4.inv(Sp));
  return m;
}

function fbxGeometricMatrix(p) {
  const v = (k, d) => (p[k] ? [Number(p[k][0]), Number(p[k][1]), Number(p[k][2])] : d);
  const t = v('GeometricTranslation', null), r = v('GeometricRotation', null), s = v('GeometricScaling', null);
  if (!t && !r && !s) return null;
  return M4.mul(M4.mul(M4.T(t || [0, 0, 0]), M4.euler(r || [0, 0, 0], 0)), M4.S(s || [1, 1, 1]));
}

async function parseFBX(file, ctx, options) {
  ctx.progress('Reading FBX', 0);
  const buf = await file.arrayBuffer();
  const u8 = new Uint8Array(buf);
  const magic = String.fromCharCode(...u8.subarray(0, 18));
  ctx.progress('Reading FBX structure', 0.02);
  const fbx = magic === 'Kaydara FBX Binary' ? parseBinaryFBX(buf) : parseAsciiFBX(new TextDecoder().decode(u8));

  const cores = (self.navigator && self.navigator.hardwareConcurrency) || 2;
  const pool = new InflatePool(options.inflateWorkers ?? Math.max(0, Math.min(4, cores - 1)));
  ctx.inflateWorkers = pool.size;
  const getArray = async (prop, Type) => {
    if (!prop) return null;
    if (prop.ascii) return Type.from(prop.ascii);
    if (!prop.arr) return null;
    let bytes = u8.subarray(prop.off, prop.off + prop.clen);
    bytes = prop.enc === 1 ? await pool.run(bytes) : bytes.slice();
    switch (prop.arr) {
      case 'd': return new Float64Array(bytes.buffer, bytes.byteOffset, prop.len);
      case 'f': return new Float32Array(bytes.buffer, bytes.byteOffset, prop.len);
      case 'i': return new Int32Array(bytes.buffer, bytes.byteOffset, prop.len);
      case 'l': { const b = new BigInt64Array(bytes.buffer, bytes.byteOffset, prop.len); return Int32Array.from(b, (x) => Number(x)); }
      case 'b': return new Int8Array(bytes.buffer, bytes.byteOffset, prop.len);
      default: return null;
    }
  };

  const top = {};
  for (const nd of fbx.nodes) top[nd.name] = nd;
  const gs = props70(top.GlobalSettings || { children: [] });
  const header = {
    version: fbx.version, binary: fbx.binary,
    upAxis: gs.UpAxis ? ['x', 'y', 'z'][Number(gs.UpAxis[0])] : null,
    unitScaleFactor: gs.UnitScaleFactor ? Number(gs.UnitScaleFactor[0]) : null,
    creator: (child(top.FBXHeaderExtension, 'Creator') || top.Creator || { props: [''] }).props[0] || '',
  };

  const objects = new Map();
  for (const o of (top.Objects || { children: [] }).children) objects.set(String(o.props[0]), o);
  const childrenOf = new Map(), parentsOf = new Map();
  for (const c of (top.Connections || { children: [] }).children) {
    if (c.name !== 'C' && c.name !== 'Connect') continue;
    const type = c.props[0], ch = String(c.props[1]), par = String(c.props[2]), prop = c.props[3];
    if (!childrenOf.has(par)) childrenOf.set(par, []);
    childrenOf.get(par).push({ id: ch, type, prop });
    if (!parentsOf.has(ch)) parentsOf.set(ch, []);
    parentsOf.get(ch).push({ id: par, type, prop });
  }
  const kindOf = (id) => objects.get(id)?.name;

  // world matrices of models
  const worldCache = new Map();
  const worldOf = (id) => {
    if (worldCache.has(id)) return worldCache.get(id);
    const node = objects.get(id);
    const local = fbxLocalMatrix(props70(node));
    const par = (parentsOf.get(id) || []).find((p) => kindOf(p.id) === 'Model');
    const w = par ? M4.mul(worldOf(par.id), local) : local;
    worldCache.set(id, w);
    return w;
  };

  // textures
  const fileNameOf = (node) => {
    const f = child(node, 'RelativeFilename') || child(node, 'FileName') || child(node, 'Filename');
    const s = f ? String(f.props[0] || '') : '';
    return s ? s.replace(/\\/g, '/').split('/').pop() : '';
  };
  const sentTextures = new Set();
  for (const [id, o] of objects) {
    if (o.name !== 'Video') continue;
    const content = child(o, 'Content');
    const raw = content && content.props[0];
    if (!raw || !raw.raw || raw.len < 16) continue;
    const name = fileNameOf(o) || cleanName(o.props[1]) + '.img';
    if (sentTextures.has(name.toLowerCase())) continue;
    sentTextures.add(name.toLowerCase());
    const bytes = u8.slice(raw.off, raw.off + raw.len);
    const mime = bytes[0] === 0x89 ? 'image/png' : bytes[0] === 0xff ? 'image/jpeg' : 'application/octet-stream';
    ctx.texture(name, bytes.buffer, mime);
    void id;
  }
  const textureOfMaterial = (matId) => {
    for (const c of childrenOf.get(matId) || []) {
      const k = kindOf(c.id);
      if (c.prop && !/diffuse/i.test(c.prop)) continue;
      if (k === 'Texture') return fileNameOf(objects.get(c.id));
      if (k === 'LayeredTexture') {
        for (const cc of childrenOf.get(c.id) || []) if (kindOf(cc.id) === 'Texture') return fileNameOf(objects.get(cc.id));
      }
    }
    return '';
  };
  const materialInfo = new Map();
  const matInfo = (id) => {
    if (materialInfo.has(id)) return materialInfo.get(id);
    const node = objects.get(id);
    const p = props70(node);
    const col = p.DiffuseColor || p.Diffuse || p.Color;
    const info = {
      name: cleanName(node.props[1]),
      color: col ? [Number(col[0]), Number(col[1]), Number(col[2])] : null,
      texture: textureOfMaterial(id),
    };
    materialInfo.set(id, info);
    return info;
  };

  // geometry -> model instances
  const jobs = [];
  for (const [id, o] of objects) {
    if (o.name !== 'Geometry') continue;
    if (o.props[2] && o.props[2] !== 'Mesh') continue;
    if (!child(o, 'Vertices') || !child(o, 'PolygonVertexIndex')) continue;
    const models = (parentsOf.get(id) || []).filter((p) => kindOf(p.id) === 'Model');
    for (const m of models) jobs.push({ geoId: id, modelId: m.id });
  }
  if (!jobs.length) throw new Error('No mesh geometry was found in this FBX file.');

  // pass 1: robust origin from a sample of transformed vertices. The decompressed vertex arrays are kept
  // for pass 2 (decompression is most of the parse time; doing it twice cost ~30%).
  const sx = [], sy = [], sz = [];
  // All vertex arrays are queued at once so the helpers decompress them in parallel.
  const vCache = new Map(), vUses = new Map();
  for (const jb of jobs) {
    vUses.set(jb.geoId, (vUses.get(jb.geoId) || 0) + 1);
    if (!vCache.has(jb.geoId)) {
      const pr = getArray(child(objects.get(jb.geoId), 'Vertices').props[0], Float64Array);
      pr.catch(() => {}); // awaited below; avoid an unhandled-rejection report meanwhile
      vCache.set(jb.geoId, pr);
    }
  }
  for (let j = 0; j < jobs.length; j++) {
    const V = await vCache.get(jobs[j].geoId);
    if (!V) continue;
    const W = worldOf(jobs[j].modelId);
    const stride = Math.max(1, Math.floor(V.length / 3 / 64)) * 3;
    for (let i = 0; i < V.length; i += stride) {
      const x = V[i], y = V[i + 1], z = V[i + 2];
      sx.push(W[0] * x + W[4] * y + W[8] * z + W[12]);
      sy.push(W[1] * x + W[5] * y + W[9] * z + W[13]);
      sz.push(W[2] * x + W[6] * y + W[10] * z + W[14]);
    }
    ctx.progress('Scanning geometry', 0.05 + (0.15 * j) / jobs.length);
  }
  const origin = [Math.round(medianOf(sx)), Math.round(medianOf(sy)), Math.round(medianOf(sz))];

  // pass 2: build elements. The arrays of the next few jobs are requested ahead so decompression in the
  // helpers overlaps with triangulating the current job here.
  const fetchJob = (j) => {
    const geo = objects.get(jobs[j].geoId);
    const ln = child(geo, 'LayerElementNormal'), lm = child(geo, 'LayerElementMaterial');
    const ref = ln ? String((child(ln, 'ReferenceInformationType') || { props: [''] }).props[0]) : '';
    const f = {
      PVI: getArray(child(geo, 'PolygonVertexIndex').props[0], Int32Array),
      N: ln && child(ln, 'Normals') ? getArray(child(ln, 'Normals').props[0], Float64Array) : null,
      NI: ln && ref === 'IndexToDirect' && child(ln, 'NormalsIndex') ? getArray(child(ln, 'NormalsIndex').props[0], Int32Array) : null,
      MA: lm && child(lm, 'Materials') ? getArray(child(lm, 'Materials').props[0], Int32Array) : null,
    };
    for (const pr of Object.values(f)) if (pr) pr.catch(() => {});
    return f;
  };
  const ahead = new Map();
  const AHEAD = Math.max(2, pool.size * 2);
  let tris = 0;
  for (let j = 0; j < jobs.length; j++) {
    for (let q = j; q < Math.min(jobs.length, j + AHEAD); q++) if (!ahead.has(q)) ahead.set(q, fetchJob(q));
    const fetched = ahead.get(j);
    ahead.delete(j);
    const { geoId, modelId } = jobs[j];
    const geo = objects.get(geoId), model = objects.get(modelId);
    const modelName = cleanName(model.props[1]);
    const mp = props70(model);
    let W = worldOf(modelId);
    const G = fbxGeometricMatrix(mp);
    if (G) W = M4.mul(W, G);
    const V = await vCache.get(geoId);
    const left = (vUses.get(geoId) || 1) - 1;
    vUses.set(geoId, left);
    if (left <= 0) vCache.delete(geoId); // instanced geometry keeps its vertices until its last use
    const PVI = await fetched.PVI;
    if (!V || !PVI) continue;
    // transformed control points (rebased float32)
    const nv = V.length / 3;
    const TP = new Float32Array(V.length);
    for (let i = 0; i < nv; i++) {
      const x = V[3 * i], y = V[3 * i + 1], z = V[3 * i + 2];
      TP[3 * i] = W[0] * x + W[4] * y + W[8] * z + W[12] - origin[0];
      TP[3 * i + 1] = W[1] * x + W[5] * y + W[9] * z + W[13] - origin[1];
      TP[3 * i + 2] = W[2] * x + W[6] * y + W[10] * z + W[14] - origin[2];
    }
    // normals
    let NM = null, NI = null, nMap = '';
    const ln = child(geo, 'LayerElementNormal');
    if (ln && child(ln, 'Normals')) {
      const raw = await fetched.N;
      nMap = String((child(ln, 'MappingInformationType') || { props: [''] }).props[0]);
      if (fetched.NI) NI = await fetched.NI;
      if (raw) {
        // normal matrix = inverse transpose of upper 3x3
        const inv = M4.inv(W);
        const n00 = inv[0], n01 = inv[1], n02 = inv[2], n10 = inv[4], n11 = inv[5], n12 = inv[6], n20 = inv[8], n21 = inv[9], n22 = inv[10];
        const cnt = raw.length / 3;
        NM = new Int8Array(raw.length);
        for (let i = 0; i < cnt; i++) {
          const x = raw[3 * i], y = raw[3 * i + 1], z = raw[3 * i + 2];
          let a = n00 * x + n01 * y + n02 * z, b = n10 * x + n11 * y + n12 * z, c = n20 * x + n21 * y + n22 * z;
          const l = Math.hypot(a, b, c) || 1; a /= l; b /= l; c /= l;
          NM[3 * i] = Math.round(a * 127); NM[3 * i + 1] = Math.round(b * 127); NM[3 * i + 2] = Math.round(c * 127);
        }
      }
    }
    // materials
    let MA = null, matAll = true;
    const lm = child(geo, 'LayerElementMaterial');
    if (lm && child(lm, 'Materials')) {
      MA = await fetched.MA;
      matAll = String((child(lm, 'MappingInformationType') || { props: ['AllSame'] }).props[0]) === 'AllSame';
    }
    const modelMats = (childrenOf.get(modelId) || []).filter((c) => kindOf(c.id) === 'Material').map((c) => c.id);

    const buckets = new Map();
    const bucket = (slot) => {
      let b = buckets.get(slot);
      if (!b) { b = { P: new Grow(Float32Array, 4096), N: NM ? new Grow(Int8Array, 4096) : null, n: 0 }; buckets.set(slot, b); }
      return b;
    };
    const normalFor = (cp, pv, poly) => {
      let idx;
      if (nMap === 'ByPolygonVertex') idx = pv;
      else if (nMap === 'ByPolygon') idx = poly;
      else if (nMap === 'AllSame') idx = 0;
      else idx = cp; // ByVertice / ByVertex
      if (NI) idx = NI[idx];
      return 3 * idx;
    };
    const tTri = performance.now();
    // fan-triangulate each polygon (no per-triangle allocations: this loop runs millions of times)
    let poly = 0, start = 0;
    let lastSlot = -1, b = null;
    const corner = (k) => { const r = PVI[k]; return r < 0 ? ~r : r; };
    const put = (cp, pv) => {
      b.P.push3(TP[3 * cp], TP[3 * cp + 1], TP[3 * cp + 2]);
      if (NM) { const ni = normalFor(cp, pv, poly); b.N.push3(NM[ni], NM[ni + 1], NM[ni + 2]); }
    };
    for (let k = 0; k < PVI.length; k++) {
      if (PVI[k] >= 0) continue;
      // polygon = PVI[start..k]
      const slot = matAll ? (MA ? MA[0] : 0) : MA ? MA[poly] : 0;
      if (slot !== lastSlot) { b = bucket(slot); lastSlot = slot; }
      const c0 = corner(start);
      for (let t = start + 1; t + 1 <= k; t++) {
        const c1 = corner(t), c2 = corner(t + 1);
        if (c0 === c1 || c1 === c2 || c0 === c2) continue;
        put(c0, start); put(c1, t); put(c2, t + 1);
        b.n += 3;
      }
      poly++;
      start = k + 1;
    }
    ctx.time('triangulate', tTri);
    for (const [slot, b] of buckets) {
      const matId = modelMats[slot] ?? modelMats[0];
      const mi = matId ? matInfo(matId) : { name: '(no material)', color: null, texture: '' };
      emitElement(ctx, modelName, mi.name, mi.color, mi.texture, b.P.view(), b.N ? b.N.view() : null, b.n);
      tris += b.n / 3;
    }
    ctx.progress('Building elements', 0.2 + (0.8 * (j + 1)) / jobs.length);
  }
  pool.close();
  return { format: 'fbx', origin, header, elements: ctx.count, triangles: tris, inflateWorkers: ctx.inflateWorkers };
}

// ------------------------------------------------------------------------------------------------
// OBJ
// ------------------------------------------------------------------------------------------------
async function parseOBJ(file, ctx) {
  const total = file.size || 1;
  const V = new Grow(Float64Array, 3 * 65536), VN = new Grow(Float32Array, 3 * 65536);
  const elems = new Map();
  let group = 'default', object = '', material = '', cur = null, mtllib = '';
  const getEl = () => {
    if (cur) return cur;
    const name = object || group;
    const key = name + '\u0001' + material;
    cur = elems.get(key);
    if (!cur) { cur = { name, material, c: new Grow(Int32Array, 4096) }; elems.set(key, cur); }
    return cur;
  };
  const fv = [], fn = [];
  const handle = (line) => {
    const c0 = line.charCodeAt(0);
    if (c0 === 118) { // v
      const c1 = line.charCodeAt(1);
      if (c1 === 32 || c1 === 9) {
        const p = line.split(/\s+/);
        V.push3(+p[1], +p[2], +p[3]);
      } else if (c1 === 110) { // vn
        const p = line.split(/\s+/);
        VN.push3(+p[1], +p[2], +p[3]);
      }
    } else if (c0 === 102 && (line.charCodeAt(1) === 32 || line.charCodeAt(1) === 9)) { // f
      const p = line.split(/\s+/);
      fv.length = 0; fn.length = 0;
      const nV = V.n / 3, nN = VN.n / 3;
      for (let k = 1; k < p.length; k++) {
        const tok = p[k];
        if (!tok) continue;
        const s1 = tok.indexOf('/');
        let vi = parseInt(s1 < 0 ? tok : tok.slice(0, s1), 10);
        let ni = -1;
        if (s1 >= 0) {
          const s2 = tok.indexOf('/', s1 + 1);
          if (s2 >= 0 && s2 + 1 < tok.length) {
            const nn = parseInt(tok.slice(s2 + 1), 10);
            ni = nn < 0 ? nN + nn : nn - 1;
          }
        }
        vi = vi < 0 ? nV + vi : vi - 1;
        fv.push(vi); fn.push(ni);
      }
      if (fv.length < 3) return;
      const el = getEl();
      for (let t = 1; t + 1 < fv.length; t++) {
        if (fv[0] === fv[t] || fv[t] === fv[t + 1] || fv[0] === fv[t + 1]) continue;
        el.c.ensure(6);
        const a = el.c.a; let n = el.c.n;
        a[n++] = fv[0]; a[n++] = fn[0]; a[n++] = fv[t]; a[n++] = fn[t]; a[n++] = fv[t + 1]; a[n++] = fn[t + 1];
        el.c.n = n;
      }
    } else if (c0 === 117 && line.startsWith('usemtl')) { material = line.slice(6).trim(); cur = null; }
    else if (c0 === 103 && (line.charCodeAt(1) === 32 || line.length === 1)) { group = line.slice(1).trim() || 'default'; cur = null; }
    else if (c0 === 111 && (line.charCodeAt(1) === 32 || line.length === 1)) { object = line.slice(1).trim(); cur = null; }
    else if (c0 === 109 && line.startsWith('mtllib')) { mtllib = line.slice(6).trim(); }
  };

  const reader = file.stream().pipeThrough(new TextDecoderStream()).getReader();
  let rest = '', readChars = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    readChars += value.length;
    const text = rest + value;
    let s = 0;
    for (;;) {
      const nl = text.indexOf('\n', s);
      if (nl < 0) break;
      let e = nl;
      if (e > s && text.charCodeAt(e - 1) === 13) e--;
      // trim leading whitespace quickly
      while (s < e && (text.charCodeAt(s) === 32 || text.charCodeAt(s) === 9)) s++;
      if (e > s) handle(text.slice(s, e));
      s = nl + 1;
    }
    rest = text.slice(s);
    ctx.progress('Reading OBJ', Math.min(0.7, (0.7 * readChars) / total));
  }
  if (rest.trim()) handle(rest.trim());

  const nv = V.n / 3;
  if (!nv) throw new Error('No vertices were found in this OBJ file.');
  const P = V.a, NN = VN.a;
  const stride = Math.max(1, Math.floor(nv / 50000));
  const sx = [], sy = [], sz = [];
  for (let i = 0; i < nv; i += stride) { sx.push(P[3 * i]); sy.push(P[3 * i + 1]); sz.push(P[3 * i + 2]); }
  const origin = [Math.round(medianOf(sx)), Math.round(medianOf(sy)), Math.round(medianOf(sz))];

  let done = 0, tris = 0;
  const list = [...elems.values()];
  for (const el of list) {
    const c = el.c.a, nc = el.c.n / 2; // corners
    const Pc = new Float32Array(nc * 3), Nc = new Int8Array(nc * 3);
    for (let k = 0; k < nc; k += 3) {
      // face normal (for corners without vn)
      let fx = 0, fy = 0, fz = 0, needFace = false;
      for (let q = 0; q < 3; q++) if (c[2 * (k + q) + 1] < 0) needFace = true;
      if (needFace) {
        const a = 3 * c[2 * k], b = 3 * c[2 * (k + 1)], d = 3 * c[2 * (k + 2)];
        const ux = P[b] - P[a], uy = P[b + 1] - P[a + 1], uz = P[b + 2] - P[a + 2];
        const vx = P[d] - P[a], vy = P[d + 1] - P[a + 1], vz = P[d + 2] - P[a + 2];
        fx = uy * vz - uz * vy; fy = uz * vx - ux * vz; fz = ux * vy - uy * vx;
        const l = Math.hypot(fx, fy, fz) || 1; fx /= l; fy /= l; fz /= l;
      }
      for (let q = 0; q < 3; q++) {
        const vi = c[2 * (k + q)], ni = c[2 * (k + q) + 1];
        const o3 = 3 * (k + q), v3 = 3 * vi;
        Pc[o3] = P[v3] - origin[0]; Pc[o3 + 1] = P[v3 + 1] - origin[1]; Pc[o3 + 2] = P[v3 + 2] - origin[2];
        let nx = fx, ny = fy, nz = fz;
        if (ni >= 0) {
          nx = NN[3 * ni]; ny = NN[3 * ni + 1]; nz = NN[3 * ni + 2];
          const l = Math.hypot(nx, ny, nz) || 1; nx /= l; ny /= l; nz /= l;
        }
        Nc[o3] = Math.round(nx * 127); Nc[o3 + 1] = Math.round(ny * 127); Nc[o3 + 2] = Math.round(nz * 127);
      }
    }
    emitElement(ctx, el.name, el.material, null, '', Pc, Nc, nc);
    tris += nc / 3;
    done++;
    ctx.progress('Building elements', 0.7 + (0.3 * done) / list.length);
  }
  return { format: 'obj', origin, header: { mtllib }, elements: ctx.count, triangles: tris };
}
