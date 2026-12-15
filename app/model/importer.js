// Model import: parse in a worker, then detect axes, clean up, classify and build display tiles.

import { extOf, basename, stripExt, uid, clamp, yieldUI } from '../core/util.js';
import { ModelLayer } from './layer.js';
import { shortMaterialName } from './classes.js';

export const MODEL_EXTENSIONS = ['fbx', 'obj'];

function workerURL() {
  const assets = globalThis.CV_ASSETS;
  if (assets && assets['model-worker.js']) return assets['model-worker.js'];
  return new URL('./model-worker.js', import.meta.url);
}

/** Run the worker parser. Resolves { elements, textures, summary }. */
function parseInWorker(file, format, onProgress) {
  return new Promise((resolve, reject) => {
    const worker = new Worker(workerURL(), { name: 'cv-model-worker' });
    const elements = [], textures = [];
    worker.onmessage = (ev) => {
      const m = ev.data;
      if (m.type === 'progress') onProgress?.(m.phase, m.frac);
      else if (m.type === 'elements') for (const e of m.elements) elements.push(e);
      else if (m.type === 'texture') textures.push(m);
      else if (m.type === 'done') { worker.terminate(); resolve({ elements, textures, summary: m.summary }); }
      else if (m.type === 'error') { worker.terminate(); reject(new Error(m.message)); }
    };
    worker.onerror = (e) => { worker.terminate(); reject(new Error(e.message || 'The model reader stopped unexpectedly (out of memory?)')); };
    worker.postMessage({ cmd: 'parse', id: 1, format, file });
  });
}

/** Parse an MTL file into { name -> { kd:[r,g,b], map } }. */
export function parseMTL(text) {
  const out = {};
  let cur = null;
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.trim();
    if (!line || line[0] === '#') continue;
    const sp = line.indexOf(' ');
    const key = (sp < 0 ? line : line.slice(0, sp)).toLowerCase();
    const rest = sp < 0 ? '' : line.slice(sp + 1).trim();
    if (key === 'newmtl') { cur = { kd: null, map: '' }; out[rest] = cur; }
    else if (!cur) continue;
    else if (key === 'kd') { const v = rest.split(/\s+/).map(Number); if (v.length >= 3 && v.every(Number.isFinite)) cur.kd = v.slice(0, 3); }
    else if (key === 'map_kd') { const parts = rest.split(/\s+/); cur.map = basename(parts[parts.length - 1]); }
  }
  return out;
}

/**
 * Import a model file.
 * @param {File|Blob} file   (needs .name)
 * @param {object} o  { companions: Map(lowercaseName -> File), materials: MaterialManager, projectUnits, onProgress }
 */
export async function importModel(file, o = {}) {
  const name = file.name || 'model';
  const format = extOf(name);
  if (!MODEL_EXTENSIONS.includes(format)) {
    if (format === 'dgn') throw new Error('DGN files cannot be read directly. In OpenRoads Designer, export the 3D model to FBX (preferred) or OBJ and load that file.');
    throw new Error(`Unsupported model format ".${format}". Use FBX or OBJ.`);
  }
  const progress = o.onProgress || (() => {});
  const { elements, textures, summary } = await parseInWorker(file, format, (phase, f) => progress(phase, f * 0.85));
  progress('Preparing model', 0.86);

  // ---- textures
  const lib = o.materials.library;
  for (const t of textures) {
    try { await lib.addImage(t.name, t.bytes, t.mime); } catch (e) { console.warn('Texture skipped', t.name, e); }
  }

  // ---- OBJ materials
  if (format === 'obj') {
    const comp = o.companions || new Map();
    let mtlFile = summary.header.mtllib ? comp.get(basename(summary.header.mtllib).toLowerCase()) : null;
    if (!mtlFile) mtlFile = [...comp.values()].find((f) => extOf(f.name) === 'mtl');
    if (mtlFile) {
      const mtl = parseMTL(await mtlFile.text());
      for (const el of elements) {
        const m = mtl[el.material];
        if (!m) continue;
        if (m.kd) el.color = m.kd;
        if (m.map) el.texture = m.map;
      }
      for (const m of Object.values(mtl)) {
        if (!m.map) continue;
        const img = comp.get(m.map.toLowerCase());
        if (img && !lib.findFile(m.map)) {
          try { await lib.addImage(m.map, await img.arrayBuffer(), img.type || 'image/jpeg'); } catch { /* ignore */ }
        }
      }
      summary.header.mtlLoaded = mtlFile.name;
    } else if (summary.header.mtllib) {
      summary.header.mtlMissing = summary.header.mtllib;
    }
  }
  const layer = await buildLayer({ elements, origin: summary.origin, header: summary.header, format, fileName: name }, { ...o, onProgress: progress });
  layer.stats.triangles = summary.triangles;
  return layer;
}

/** Build a layer from already-parsed elements (e.g. from a project package). */
export async function importElements(data, o = {}) {
  return buildLayer({ elements: data.elements, origin: data.origin, header: data.header, format: data.format, fileName: o.fileName || o.name || 'model' }, o);
}

async function buildLayer(d, o) {
  const progress = o.onProgress || (() => {});
  const elements = d.elements;
  for (const el of elements) {
    el.srcColor8 = el.color ? el.color.map((c) => clamp(Math.round(c * 255), 0, 255)) : [255, 255, 255];
  }
  const layer = new ModelLayer({
    id: o.id || uid('model'),
    name: o.name || stripExt(d.fileName),
    fileName: d.fileName,
    format: d.format,
    origin: d.origin,
    elements,
    header: d.header,
  });
  layer.placement.units = o.projectUnits || 'usft';
  layer.placement.upAxis = detectUpAxis(elements.filter((e) => !e.excluded), d.header);
  layer.ctx.units = o.projectUnits || 'usft';
  if (o.json) layer.applyJSON(o.json, o.materials); // saved placement/overrides win over detection

  await yieldUI();
  cleanup(layer);
  progress('Classifying', 0.9);
  layer.classify(o.materials);
  o.materials.adoptSourceTextures();
  await yieldUI();
  progress('Building display tiles', 0.93);
  layer.buildDisplay(o.materials);
  progress('Done', 1);
  layer.stats.triangles = elements.reduce((s, e) => s + e.indices.length / 3, 0);
  layer.stats.elements = elements.length;
  return layer;
}

/** Decide which file axis is "up" from area-weighted normals, with extents as a tiebreaker. */
export function detectUpAxis(elements, header) {
  let ax = 0, ay = 0, az = 0, budget = 400000;
  const per = Math.max(1, Math.floor(elements.reduce((s, e) => s + e.indices.length / 3, 0) / budget));
  for (const el of elements) {
    const P = el.positions, I = el.indices;
    for (let t = 0; t < I.length; t += 3 * per) {
      const a = 3 * I[t], b = 3 * I[t + 1], c = 3 * I[t + 2];
      const ux = P[b] - P[a], uy = P[b + 1] - P[a + 1], uz = P[b + 2] - P[a + 2];
      const vx = P[c] - P[a], vy = P[c + 1] - P[a + 1], vz = P[c + 2] - P[a + 2];
      ax += Math.abs(uy * vz - uz * vy); ay += Math.abs(uz * vx - ux * vz); az += Math.abs(ux * vy - uy * vx);
    }
  }
  if (az > ay * 1.3 && az > ax) return 'z';
  if (ay > az * 1.3 && ay > ax) return 'y';
  // tiebreak: the axis with the smallest extent is vertical
  let y0 = Infinity, y1 = -Infinity, z0 = Infinity, z1 = -Infinity;
  for (const el of elements) { const b = el.bbox; y0 = Math.min(y0, b[1]); y1 = Math.max(y1, b[4]); z0 = Math.min(z0, b[2]); z1 = Math.max(z1, b[5]); }
  if (z1 - z0 < (y1 - y0) * 0.5) return 'z';
  if (y1 - y0 < (z1 - z0) * 0.5) return 'y';
  return header?.upAxis === 'y' ? 'y' : 'z';
}

function percentile(sorted, p) { return sorted[clamp(Math.floor(p * (sorted.length - 1)), 0, sorted.length - 1)]; }

/** Remove duplicate elements and stray "spike" triangles far outside the model's robust extents. */
export function cleanup(layer) {
  const els = layer.elements;
  // duplicates
  const seen = new Map();
  let dups = 0;
  els.forEach((el, i) => {
    if (el.excluded) { if (el.duplicateOf != null) dups++; return; }
    // ORD exports referenced files more than once ("Concrete__X.dgn", "Concrete_Ref-1_X.dgn"): same geometry, renamed material
    const key = el.fp + '|' + shortMaterialName(el.material);
    if (seen.has(key)) { el.excluded = true; el.duplicateOf = seen.get(key); dups++; } else seen.set(key, i);
  });
  // robust extents per axis from a vertex sample (typed arrays: no per-sample allocations)
  const total = els.reduce((s, e) => s + (e.excluded ? 0 : e.positions.length / 3), 0);
  const step = Math.max(1, Math.floor(total / 300000));
  const cap = Math.ceil(total / step) + els.length;
  const samples = [new Float64Array(cap), new Float64Array(cap), new Float64Array(cap)];
  let ns = 0;
  for (const el of els) {
    if (el.excluded) continue;
    const P = el.positions, nv = P.length / 3;
    for (let v = 0; v < nv; v += step) { samples[0][ns] = P[3 * v]; samples[1][ns] = P[3 * v + 1]; samples[2][ns] = P[3 * v + 2]; ns++; }
  }
  const lim = samples.map((arr, axis) => {
    const s = arr.subarray(0, ns).sort();
    if (!s.length) return [-Infinity, Infinity];
    const vertical = axis === layer.vAxis;
    const lo = percentile(s, vertical ? 0.01 : 0.005), hi = percentile(s, vertical ? 0.99 : 0.995);
    const r = hi - lo;
    const m = vertical ? Math.max(r, 60) : Math.max(r * 0.35, 300);
    return [lo - m, hi + m];
  });
  let removed = 0, affected = 0;
  for (const el of els) {
    if (el.excluded) continue;
    const b = el.bbox;
    let inside = true;
    for (let a = 0; a < 3; a++) if (b[a] < lim[a][0] || b[3 + a] > lim[a][1]) inside = false;
    if (inside) continue;
    const P = el.positions, I = el.indices;
    const ok = (v) => {
      const x = P[3 * v], y = P[3 * v + 1], z = P[3 * v + 2];
      return x >= lim[0][0] && x <= lim[0][1] && y >= lim[1][0] && y <= lim[1][1] && z >= lim[2][0] && z <= lim[2][1];
    };
    const keep = new Uint32Array(I.length);
    let nk = 0;
    for (let t = 0; t < I.length; t += 3) if (ok(I[t]) && ok(I[t + 1]) && ok(I[t + 2])) { keep[nk++] = I[t]; keep[nk++] = I[t + 1]; keep[nk++] = I[t + 2]; }
    removed += (I.length - nk) / 3;
    affected++;
    el.indices = keep.slice(0, nk);
    if (!nk) { el.excluded = true; el.empty = true; continue; }
    const nb = [Infinity, Infinity, Infinity, -Infinity, -Infinity, -Infinity];
    for (const v of el.indices) for (let a = 0; a < 3; a++) { const c = P[3 * v + a]; if (c < nb[a]) nb[a] = c; if (c > nb[3 + a]) nb[3 + a] = c; }
    el.bbox = nb;
  }
  // overall bbox of included elements
  const bb = [Infinity, Infinity, Infinity, -Infinity, -Infinity, -Infinity];
  for (const el of els) {
    if (el.excluded) continue;
    for (let a = 0; a < 3; a++) { bb[a] = Math.min(bb[a], el.bbox[a]); bb[3 + a] = Math.max(bb[3 + a], el.bbox[3 + a]); }
  }
  layer.stats.bbox = bb;
  layer.stats.duplicates = dups;
  layer.stats.strayTriangles = removed;
  layer.stats.strayElements = affected;
}
