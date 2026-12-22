// Illustrative extras: trees on grassed areas and traffic on the alignments. Not part of the design, off by
// default, never pickable (measure, sight distance and auto-fit ignore them). Settings save with the project.

import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import { isImperial, speedToUnitsPerSec } from '../core/units.js';

export const PROPS_DEFAULTS = {
  trees: false, treeDensity: 0.5, treeKind: 'mixed', // 'mixed' | 'broadleaf' | 'palm'
  traffic: false, trafficDensity: 0.5, trafficSpeed: 0, // 0 = by alignment type
  trafficDir: {}, // alignment id -> 'ahead' | 'back' | 'off' (missing = guess from the name)
};

const PAVE = new Set(['asphalt', 'concrete']);
const GREEN = new Set(['sod', 'terrain']);

function rng(seed) { let s = seed >>> 0 || 1; return () => ((s = (Math.imul(s, 1664525) + 1013904223) >>> 0) / 4294967296); }

// ---- geometry -------------------------------------------------------------------------------------
function leafTexture(kind) {
  const N = 256, c = document.createElement('canvas');
  c.width = c.height = N;
  const g = c.getContext('2d'), r = rng(kind === 'palm' ? 5 : 9);
  if (kind === 'palm') { // one frond along +x
    for (let i = 0; i < 46; i++) {
      const x = 8 + (i / 46) * 236, len = 62 * Math.sin(Math.PI * Math.min(1, 0.18 + (i / 46) * 0.82)) + 8;
      for (const s of [-1, 1]) {
        g.strokeStyle = `rgb(${70 + r() * 35},${98 + r() * 40},${38 + r() * 20})`;
        g.lineWidth = 5;
        g.beginPath(); g.moveTo(x, N / 2); g.lineTo(x + 26, N / 2 + s * len); g.stroke();
      }
    }
    g.strokeStyle = '#8a8a4c'; g.lineWidth = 5;
    g.beginPath(); g.moveTo(0, N / 2); g.lineTo(240, N / 2); g.stroke();
  } else {
    for (let i = 0; i < 420; i++) {
      const a = r() * 6.283, d = Math.sqrt(r()) * 108, x = N / 2 + Math.cos(a) * d, y = N / 2 + Math.sin(a) * d, t = r();
      g.fillStyle = `rgb(${52 + t * 48},${74 + t * 58},${28 + t * 26})`;
      g.save(); g.translate(x, y); g.rotate(r() * 6.283);
      g.beginPath(); g.ellipse(0, 0, 9 + r() * 5, 4 + r() * 3, 0, 0, 6.283); g.fill();
      g.restore();
    }
  }
  const t = new THREE.CanvasTexture(c);
  t.colorSpace = THREE.SRGBColorSpace;
  t.anisotropy = 4;
  return t;
}

/** Leaf cards for a tree of unit height; normals point outward so the crown shades as a volume. */
function crown(kind) {
  const r = rng(77), parts = [], center = new THREE.Vector3(0, kind === 'palm' ? 0.8 : 0.62, 0);
  if (kind === 'palm') {
    for (let i = 0; i < 18; i++) {
      const len = 0.34, w = 0.17, g = new THREE.PlaneGeometry(len, w, 4, 1);
      g.translate(len / 2, 0, 0);
      const p = g.attributes.position, up = 0.75 - 1.15 * (i / 18);
      for (let v = 0; v < p.count; v++) { const x = p.getX(v) / len; p.setXYZ(v, p.getX(v) * 0.95, up * x * 0.2 - 0.26 * x * x, p.getY(v)); }
      g.rotateY(i * 2.39996);
      g.translate(0, 0.86, 0);
      parts.push(g);
    }
  } else {
    for (let i = 0; i < 46; i++) {
      const y = 1 - 2 * ((i + 0.5) / 46), a = i * 2.39996, q = Math.sqrt(1 - y * y), k = 0.55 + 0.45 * Math.cbrt(r());
      const s = 0.24 + r() * 0.1, g = new THREE.PlaneGeometry(s, s);
      g.rotateZ(r() * 6.28); g.rotateX(r() * 3.14 - 1.57); g.rotateY(r() * 6.28);
      g.translate(Math.cos(a) * q * 0.3 * k, 0.64 + y * 0.29 * k, Math.sin(a) * q * 0.3 * k);
      parts.push(g);
    }
  }
  const g = mergeGeometries(parts), p = g.attributes.position, n = g.attributes.normal, v = new THREE.Vector3();
  for (let i = 0; i < p.count; i++) { v.fromBufferAttribute(p, i).sub(center); v.y += 0.12; v.normalize(); n.setXYZ(i, v.x, v.y, v.z); }
  return g;
}
function trunk(kind) {
  const g = kind === 'palm' ? new THREE.CylinderGeometry(0.014, 0.021, 0.87, 7) : new THREE.CylinderGeometry(0.011, 0.024, 0.6, 7);
  g.translate(0, kind === 'palm' ? 0.435 : 0.3, 0);
  return g;
}

/** Vehicle body in feet, front toward +x. Vertex colors: white = body paint (tinted per vehicle). */
function vehicleGeometry(kind) {
  const parts = [];
  const add = (g, col) => { const n = g.attributes.position.count, a = new Float32Array(n * 3), c = new THREE.Color(col); for (let i = 0; i < n; i++) c.toArray(a, i * 3); g.setAttribute('color', new THREE.BufferAttribute(a, 3)); parts.push(g.index ? g.toNonIndexed() : g); };
  const extrude = (pts, width, col, inset = 0) => {
    const s = new THREE.Shape(pts.map(([x, y]) => new THREE.Vector2(x, y)));
    const g = new THREE.ExtrudeGeometry(s, { depth: width - 2 * inset, bevelEnabled: true, bevelThickness: 0.18, bevelSize: 0.12, bevelSegments: 2 });
    g.translate(0, 0, -width / 2 + inset);
    add(g, col);
  };
  const wheels = (xs, half, rad) => { for (const x of xs) for (const z of [-half, half]) { const w = new THREE.CylinderGeometry(rad, rad, 0.8, 16); w.rotateX(Math.PI / 2); w.translate(x, rad, z); add(w, '#0b0b0c'); const h = new THREE.CylinderGeometry(rad * 0.55, rad * 0.55, 0.84, 12); h.rotateX(Math.PI / 2); h.translate(x, rad, z); add(h, '#8d9196'); } };
  const lamps = (x0, x1, y, half) => { for (const z of [-half, half]) { const a = new THREE.BoxGeometry(0.2, 0.45, 1.1); a.translate(x1, y, z); add(a, '#f4f4ea'); const b = new THREE.BoxGeometry(0.2, 0.5, 1); b.translate(x0, y + 0.2, z); add(b, '#8e0d0d'); } };
  if (kind === 'truck') {
    extrude([[-34, 3.6], [22, 3.6], [22, 13.3], [-34, 13.3]], 8.2, '#ffffff');
    extrude([[24, 2], [36, 2], [36, 6.2], [32.5, 7], [31, 10.8], [24, 11.2]], 7.6, '#ffffff', 0.1);
    extrude([[31.2, 7.3], [32.6, 7.2], [31.4, 10.2], [30.6, 10.3]], 7.9, '#11161c');
    const f = new THREE.BoxGeometry(60, 0.8, 3); f.translate(0, 3, 0); add(f, '#1b1c1e');
    wheels([-30, -26, 17, 21, 32.5], 3.5, 1.7);
    lamps(-34.2, 36.2, 3.2, 3);
  } else {
    const suv = kind === 'suv', H = suv ? 5.7 : 4.7;
    extrude([[-7.6, 1], [7.7, 1], [7.9, 2.3], [7, 2.9], [3.6, 3.2], [-6.8, 3.4], [-7.8, 2.9]], 5.9, '#ffffff');
    extrude(suv ? [[-7, 3.2], [3.6, 3.1], [1.2, H], [-6.2, H]] : [[-6, 3.2], [3.4, 3.1], [0.6, H], [-3.6, H]], 5.2, '#ffffff', 0.15);
    extrude(suv ? [[-6.7, 3.5], [3.1, 3.4], [1, H - 0.35], [-6, H - 0.35]] : [[-5.4, 3.5], [2.9, 3.4], [0.5, H - 0.3], [-3.5, H - 0.3]], 5.55, '#0f151b', 0.1);
    wheels([-4.8, 4.9], 2.85, 1.15);
    lamps(-7.92, 7.98, 2, 2.2);
  }
  const g = mergeGeometries(parts.map((p) => { for (const k of Object.keys(p.attributes)) if (!['position', 'normal', 'color'].includes(k)) p.deleteAttribute(k); return p; }));
  return g;
}

function shadowBlob() {
  const c = document.createElement('canvas'); c.width = c.height = 64;
  const g = c.getContext('2d'), d = g.createRadialGradient(32, 32, 8, 32, 32, 32);
  d.addColorStop(0, 'rgba(0,0,0,.75)'); d.addColorStop(0.6, 'rgba(0,0,0,.5)'); d.addColorStop(1, 'rgba(0,0,0,0)');
  g.fillStyle = d; g.fillRect(0, 0, 64, 64);
  return new THREE.CanvasTexture(c);
}

// ---- placement ------------------------------------------------------------------------------------
/** Visit triangles of visible elements in scene coordinates: fn(classKey, a, b, c). */
function eachTriangle(app, fn) {
  const cl = app.materials.classes, A = new THREE.Vector3(), B = new THREE.Vector3(), C = new THREE.Vector3();
  for (const m of app.models) {
    if (!m.visible) continue;
    m.root.updateMatrixWorld(true);
    const M = m.root.matrixWorld;
    for (const el of m.elements) {
      if (el.excluded || el.hidden || cl[el.cls]?.visible === false) continue;
      const key = cl[el.cls].key, P = el.positions, I = el.indices;
      for (let i = 0; i < I.length; i += 3) {
        fn(key, A.fromArray(P, 3 * I[i]).applyMatrix4(M), B.fromArray(P, 3 * I[i + 1]).applyMatrix4(M), C.fromArray(P, 3 * I[i + 2]).applyMatrix4(M));
      }
    }
  }
}

/** Tree spots: random points on grass, at least `clear` from anything that isn't grass. */
export function placeTrees(app, density, clear, max = 2600) {
  const box = new THREE.Box3();
  for (const m of app.models) if (m.visible) for (const t of m.meshes) box.union(t.geometry.boundingBox.clone().applyMatrix4(t.matrixWorld));
  if (box.isEmpty()) return [];
  const ft = app.viewer.unitScale, W = box.max.x - box.min.x, D = box.max.z - box.min.z;
  const cell = Math.max(8 * ft, Math.sqrt((W * D) / 4e6)), nx = Math.ceil(W / cell) + 1, nz = Math.ceil(D / cell) + 1;
  const dist = new Uint16Array(nx * nz).fill(60000), green = [];
  let total = 0;
  const ab = new THREE.Vector3(), ac = new THREE.Vector3();
  eachTriangle(app, (key, a, b, c) => {
    if (GREEN.has(key)) {
      ab.subVectors(b, a); ac.subVectors(c, a);
      const n = ab.cross(ac), area = n.length() / 2;
      if (area > 1e-3 && Math.abs(n.y) / (2 * area) > 0.85) { total += area; green.push([total, a.clone(), b.clone(), c.clone()]); }
      return;
    }
    // mark the cells the triangle covers (sampled finer than a cell)
    const L = Math.max(Math.hypot(b.x - a.x, b.z - a.z), Math.hypot(c.x - a.x, c.z - a.z), Math.hypot(c.x - b.x, c.z - b.z));
    const n = Math.min(400, Math.ceil(L / (cell * 0.7)) + 1);
    for (let i = 0; i <= n; i++) for (let j = 0; j <= n - i; j++) {
      const u = i / n, v = j / n, x = a.x + u * (b.x - a.x) + v * (c.x - a.x), z = a.z + u * (b.z - a.z) + v * (c.z - a.z);
      dist[Math.floor((z - box.min.z) / cell) * nx + Math.floor((x - box.min.x) / cell)] = 0;
    }
  });
  if (!green.length) return [];
  // two-pass chamfer distance (3 = one cell)
  for (let z = 0; z < nz; z++) for (let x = 0; x < nx; x++) { const i = z * nx + x; let d = dist[i]; if (x) d = Math.min(d, dist[i - 1] + 3); if (z) { d = Math.min(d, dist[i - nx] + 3); if (x) d = Math.min(d, dist[i - nx - 1] + 4); if (x < nx - 1) d = Math.min(d, dist[i - nx + 1] + 4); } dist[i] = d; }
  for (let z = nz - 1; z >= 0; z--) for (let x = nx - 1; x >= 0; x--) { const i = z * nx + x; let d = dist[i]; if (x < nx - 1) d = Math.min(d, dist[i + 1] + 3); if (z < nz - 1) { d = Math.min(d, dist[i + nx] + 3); if (x < nx - 1) d = Math.min(d, dist[i + nx + 1] + 4); if (x) d = Math.min(d, dist[i + nx - 1] + 4); } dist[i] = d; }
  const r = rng(20261221), want = Math.min(max, Math.round((total / (ft * ft) / 1500) * density)), out = [], minD = Math.max(3, Math.round((3 * clear) / cell));
  const near = new Map(), gap = 13 * ft;
  for (let tries = 0; out.length < want && tries < want * 14; tries++) {
    const t = r() * total;
    let lo = 0, hi = green.length - 1;
    while (lo < hi) { const m = (lo + hi) >> 1; if (green[m][0] < t) lo = m + 1; else hi = m; }
    const [, a, b, c] = green[lo];
    let u = r(), v = r();
    if (u + v > 1) { u = 1 - u; v = 1 - v; }
    const x = a.x + u * (b.x - a.x) + v * (c.x - a.x), y = a.y + u * (b.y - a.y) + v * (c.y - a.y), z = a.z + u * (b.z - a.z) + v * (c.z - a.z);
    if (dist[Math.floor((z - box.min.z) / cell) * nx + Math.floor((x - box.min.x) / cell)] < minD) continue;
    // groves: favor some areas over others
    if (0.5 + 0.5 * Math.sin(x / (95 * ft)) * Math.cos(z / (120 * ft)) < r() * 0.9) continue;
    const kx = Math.floor(x / gap), kz = Math.floor(z / gap);
    let ok = true;
    for (let dx = -1; dx <= 1 && ok; dx++) for (let dz = -1; dz <= 1 && ok; dz++) { const q = near.get(`${kx + dx},${kz + dz}`); if (q && Math.hypot(q.x - x, q.z - z) < gap) ok = false; }
    if (!ok) continue;
    const p = { x, y, z, r: r(), s: r(), k: r() };
    near.set(`${kx},${kz}`, p);
    out.push(p);
  }
  return out;
}

/** Travel direction from names such as "I-95_NB": compares the compass direction with the stationing. */
export function guessDirection(a) {
  const m = String(a.name).toUpperCase().match(/(?:^|[^A-Z])([NSEW])B(?![A-Z])/);
  if (!m) return 'ahead';
  const p = a.h.evaluate(0), q = a.h.evaluate(a.h.length), dE = q.x - p.x, dN = q.y - p.y;
  const along = { N: dN, S: -dN, E: dE, W: -dE }[m[1]];
  return along >= 0 ? 'ahead' : 'back';
}

export class Props {
  constructor(app) {
    this.app = app;
    this.settings = { ...PROPS_DEFAULTS, trafficDir: {} };
    this.trees = new THREE.Group(); this.trees.name = 'trees';
    this.cars = new THREE.Group(); this.cars.name = 'traffic';
    app.viewer.scene.add(this.trees, this.cars);
    this.lanes = [];
    this.time = 0;
    const later = () => { clearTimeout(this._t); this._t = setTimeout(() => this.refresh(), 250); };
    for (const ev of ['models-changed', 'alignments-changed', 'units-changed', 'classes-changed']) app.bus.on(ev, () => { if (this.settings.trees || this.settings.traffic) later(); });
    app.viewer.frameHooks.add((dt) => this.update(dt));
  }

  async refresh() {
    await Promise.all(this.app.models.map((m) => m.bvhReady));
    this.buildTrees();
    this.buildTraffic();
    this.app.viewer.env.shadowsDirty();
    this.app.bus.emit('props-changed');
  }

  _empty(g) { for (const c of [...g.children]) { g.remove(c); c.dispose?.(); } }

  buildTrees() {
    this._empty(this.trees);
    const s = this.settings, ft = this.app.viewer.unitScale;
    if (!s.trees) return;
    const spots = placeTrees(this.app, s.treeDensity, 30 * ft);
    this.lib ||= {};
    const M = new THREE.Matrix4(), q = new THREE.Quaternion(), up = new THREE.Vector3(0, 1, 0), P = new THREE.Vector3(), S = new THREE.Vector3(), col = new THREE.Color();
    for (const kind of ['broadleaf', 'palm']) {
      const list = spots.filter((p) => (s.treeKind === 'mixed' ? (p.k < 0.22 ? 'palm' : 'broadleaf') : s.treeKind) === kind);
      if (!list.length) continue;
      const L = this.lib[kind] ||= {
        crown: crown(kind), trunk: trunk(kind), map: leafTexture(kind),
      };
      L.leaf ||= new THREE.MeshStandardMaterial({ map: L.map, alphaTest: 0.45, side: THREE.DoubleSide, roughness: 0.9, envMapIntensity: 0.8 });
      // the crown is one volume: don't flip normals on the back of the cards
      L.leaf.onBeforeCompile = (sh) => { sh.fragmentShader = sh.fragmentShader.replace('#include <normal_fragment_begin>', '#include <normal_fragment_begin>\nnormal = normalize(vNormal);'); };
      L.bark ||= new THREE.MeshStandardMaterial({ color: kind === 'palm' ? '#8b8172' : '#5d5145', roughness: 1 });
      const leaves = new THREE.InstancedMesh(L.crown, L.leaf, list.length), stems = new THREE.InstancedMesh(L.trunk, L.bark, list.length);
      list.forEach((p, i) => {
        const h = (kind === 'palm' ? 24 + 18 * p.s : 20 + 26 * p.s) * ft, w = h * (0.85 + 0.35 * p.r);
        M.compose(P.set(p.x, p.y - 0.2 * ft, p.z), q.setFromAxisAngle(up, p.r * 6.283), S.set(w, h, w));
        leaves.setMatrixAt(i, M); stems.setMatrixAt(i, M);
        leaves.setColorAt(i, col.setHSL(0.24 + 0.05 * p.r, 0.25, 0.72 + 0.22 * p.k));
      });
      for (const o of [leaves, stems]) { o.castShadow = o.receiveShadow = true; o.computeBoundingSphere(); this.trees.add(o); }
    }
    this.treeCount = spots.length;
  }

  /** Follow the pavement along each alignment and lay out lanes where it is wide enough. */
  buildTraffic() {
    this._empty(this.cars);
    this.lanes = [];
    const s = this.settings, app = this.app, ft = app.viewer.unitScale;
    if (this._anim) { this._anim = false; app.viewer.animate(false); }
    if (!s.traffic) return;
    const classAt = (E, N, z) => { let k = null; const top = app.coords.toScene(E, N, z + 6 * ft); const h = app.viewer.raycastFirst(top, new THREE.Vector3(0, -1, 0), 14 * ft, (hit) => app.hitFilter(hit)); if (h) k = app.hitClass(h); return h ? { key: k, y: h.point.y } : null; };
    const r = rng(4242), step = 40 * ft;
    for (const a of app.alignments) {
      const dir = s.trafficDir[a.id] || guessDirection(a), prof = app.profileOf(a);
      if (dir === 'off' || a.visible === false || !prof) continue;
      const ramp = /ramp/i.test(a.name), n = Math.floor(a.h.length / step), rows = [];
      for (let i = 0; i <= n; i++) {
        const d = Math.min(a.h.length, i * step), p = a.h.evaluate(d), z = prof.elevationAt(a.h.internalStation(d));
        if (!Number.isFinite(z)) { rows.push(null); continue; }
        const hx = Math.cos(p.theta), hy = Math.sin(p.theta), pave = [];
        for (let o = -60; o <= 60; o += 4) { const c = classAt(p.x + hy * o * ft, p.y - hx * o * ft, z); pave.push(c && (PAVE.has(c.key) || /^stripe/.test(c.key)) ? c.y : null); }
        // pavement band nearest to the alignment
        let best = null;
        for (let k = 0; k < pave.length; k++) {
          if (pave[k] == null) continue;
          let e = k; while (e + 1 < pave.length && pave[e + 1] != null) e++;
          const lo = -60 + k * 4, hi = -60 + e * 4, off = lo > 0 ? lo : hi < 0 ? -hi : 0;
          if (hi - lo >= 12 && (!best || off < best.off)) best = { lo, hi, off };
          k = e;
        }
        rows.push(best && best.off < 16 ? { p, hx, hy, z, lo: best.lo, hi: best.hi, y: pave } : null);
      }
      // smooth the band edges, then split into continuous runs
      for (let i = 0; i <= n;) {
        if (!rows[i]) { i++; continue; }
        let e = i; while (e + 1 <= n && rows[e + 1]) e++;
        if ((e - i) * 40 >= 400) {
          const run = rows.slice(i, e + 1), avg = (k, f) => { let t = 0, c = 0; for (let j = Math.max(0, k - 4); j <= Math.min(run.length - 1, k + 4); j++) { t += f(run[j]); c++; } return t / c; };
          const widths = run.map((q) => q.hi - q.lo).sort((x, y) => x - y), w = widths[Math.floor(widths.length * 0.25)];
          const lanes = ramp || w < 30 ? [0] : w < 44 ? [-6, 6] : [-12, 0, 12];
          for (const off of lanes) {
            const pts = run.map((q, k) => {
              const o = avg(k, (x) => (x.lo + x.hi) / 2) + off, yi = Math.max(0, Math.min(q.y.length - 1, Math.round((o + 60) / 4)));
              const v = app.coords.toScene(q.p.x + q.hy * o * ft, q.p.y - q.hx * o * ft, q.z);
              v.y = q.y[yi] ?? q.y.find((y) => y != null) ?? v.y;
              return v;
            });
            if (dir === 'back') pts.reverse();
            const cum = [0];
            for (let k = 1; k < pts.length; k++) cum.push(cum[k - 1] + pts[k].distanceTo(pts[k - 1]));
            this.lanes.push({ pts, len: cum[cum.length - 1], cum, mph: ramp ? 40 : /95|I-\d/.test(a.name) ? 65 + off / 4 : 45, id: a.id });
          }
        }
        i = e + 1;
      }
    }
    this.geo ||= { car: vehicleGeometry('car'), suv: vehicleGeometry('suv'), truck: vehicleGeometry('truck') };
    this.carMat ||= new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.32, metalness: 0.25 });
    this.blob ||= new THREE.MeshBasicMaterial({ map: shadowBlob(), transparent: true, depthWrite: false, polygonOffset: true, polygonOffsetFactor: -4, polygonOffsetUnits: -4 });
    const list = { car: [], suv: [], truck: [] };
    for (const L of this.lanes) {
      const gap = (150 + 500 * (1 - s.trafficDensity)) * ft;
      for (let d = r() * gap; d < L.len; d += gap * (0.6 + 0.8 * r()) + 40 * ft) { const k = r(), kind = k < 0.09 && L.mph > 42 ? 'truck' : k < 0.5 ? 'suv' : 'car'; list[kind].push({ L, d, c: r() }); }
    }
    const paint = ['#e9eaec', '#c9ccd0', '#8b9097', '#1c1e22', '#2b2f36', '#7c1d1f', '#21406b', '#d9d4c7', '#4a5a4c'], col = new THREE.Color();
    this.groups = [];
    for (const [kind, cars] of Object.entries(list)) {
      if (!cars.length) continue;
      const mesh = new THREE.InstancedMesh(this.geo[kind], this.carMat, cars.length), sh = new THREE.InstancedMesh(new THREE.PlaneGeometry(kind === 'truck' ? 80 : 20, kind === 'truck' ? 12 : 9).rotateX(-Math.PI / 2), this.blob, cars.length);
      cars.forEach((c, i) => mesh.setColorAt(i, col.set(kind === 'truck' ? paint[Math.floor(c.c * 3)] : paint[Math.floor(c.c * paint.length)])));
      mesh.receiveShadow = true;
      mesh.frustumCulled = sh.frustumCulled = false;
      sh.renderOrder = 1;
      this.cars.add(sh, mesh);
      this.groups.push({ mesh, sh, cars });
    }
    this.carCount = Object.values(list).reduce((t, l) => t + l.length, 0);
    if (this.carCount) { this._anim = true; app.viewer.animate(true); }
    this.update(0, true);
  }

  update(dt, force = false) {
    if (!this.groups?.length || !this.settings.traffic || (!this._anim && !force) || this.app.viewer.override) return;
    const app = this.app, u = app.units, ft = app.viewer.unitScale, cam = app.viewer.camera.position;
    const hide = app.drive.active ? 45 * ft : 0; // don't drive through the camera
    const M = this._M ||= new THREE.Matrix4(), P = new THREE.Vector3(), X = new THREE.Vector3(), Y = new THREE.Vector3(), Z = new THREE.Vector3(), up = new THREE.Vector3(0, 1, 0);
    for (const g of this.groups) {
      g.cars.forEach((c, i) => {
        const L = c.L, mph = this.settings.trafficSpeed || L.mph;
        c.d = (c.d + speedToUnitsPerSec(isImperial(u) ? mph : mph * 1.609, u) * dt) % L.len;
        let lo = c.i ?? 0;
        if (L.cum[lo] > c.d) lo = 0;
        while (lo < L.cum.length - 2 && L.cum[lo + 1] < c.d) lo++;
        c.i = lo;
        const t = (c.d - L.cum[lo]) / Math.max(1e-6, L.cum[lo + 1] - L.cum[lo]);
        P.lerpVectors(L.pts[lo], L.pts[lo + 1], t);
        // heading blends between neighbouring segments so cars turn smoothly
        X.subVectors(L.pts[lo + 1], L.pts[lo]).normalize();
        const o = t < 0.5 ? Math.max(0, lo - 1) : Math.min(L.pts.length - 2, lo + 1);
        Y.subVectors(L.pts[o + 1], L.pts[o]).normalize();
        X.lerp(Y, Math.abs(t - 0.5)).normalize();
        Z.crossVectors(X, up).normalize();
        Y.crossVectors(Z, X);
        const end = Math.min(1, c.d / (30 * ft), (L.len - c.d) / (30 * ft)), k = P.distanceTo(cam) < hide ? 0 : ft * Math.max(0, end);
        M.makeBasis(X.multiplyScalar(k), Y.multiplyScalar(k), Z.multiplyScalar(k)).setPosition(P);
        g.mesh.setMatrixAt(i, M);
        M.elements[13] += 0.12 * ft;
        g.sh.setMatrixAt(i, M);
      });
      g.mesh.instanceMatrix.needsUpdate = g.sh.instanceMatrix.needsUpdate = true;
    }
    if (dt) app.viewer.invalidate();
  }

  toJSON() { return { ...this.settings, trafficDir: { ...this.settings.trafficDir } }; }
  fromJSON(j) { this.settings = { ...PROPS_DEFAULTS, ...(j || {}), trafficDir: { ...(j?.trafficDir || {}) } }; this.app.bus.emit('props-changed'); return this.refresh(); }
}
