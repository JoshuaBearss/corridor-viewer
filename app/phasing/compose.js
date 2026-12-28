// Compose every construction phase from the loaded files and the work zones:
//  - a plan grid around the zones with the proposed grade (top, subgrade), existing surface and existing ground
//  - per phase: which zones are done / under construction / not started, the earthwork surface with 1:n temporary
//    slopes where built areas meet ground that isn't built yet, temporary shoring at deep edges next to traffic,
//    and a texture (RGBA per cell) that tells the model shaders what to show:
//      R = proposed stage level built (/4), G = existing roadway shown, B = existing ground shown, A = earthwork here
//  - traffic, devices, equipment and crews for the phase (traffic.js, site.js)
// Results are plain arrays in world coordinates (E, N, Z), used by the viewer preview and the Unreal export.

import { Grid, rasterTriangle, rasterRings, fillHoles, slopeEnvelope } from './grid.js';
import { ringBounds, sampleRing, hashStr, rng } from './geom2d.js';
import { STAGE_BY_KEY, gradeRole } from './stages.js';
import { shortMaterialName } from '../model/classes.js';
import { yieldUI } from '../core/util.js';
import { buildLanes, LaneIndex, placeTraffic } from './traffic.js';
import { placeSite } from './site.js';

const CODE = { nowork: 0, future: 1, done: 2, active: 3 };

/** Local -> world as an affine map [origin, ex, ey, ez] (layers are rotation + scale + shift). */
function affine(layer) {
  const o = layer.localToWorld([0, 0, 0]), d = (v) => { const w = layer.localToWorld(v); return [w[0] - o[0], w[1] - o[1], w[2] - o[2]]; };
  return [o, d([1, 0, 0]), d([0, 1, 0]), d([0, 0, 1])];
}

/** Rasterize the visible elements of a layer; pick(el) returns a list of [raster, mode] or null. */
async function rasterLayer(G, layer, materials, pick) {
  const [o, ex, ey, ez] = affine(layer), cls = materials.classes;
  const gx0 = G.x0, gy0 = G.y0, gx1 = G.x0 + G.nx * G.cell, gy1 = G.y0 + G.ny * G.cell;
  let done = 0;
  for (const el of layer.elements) {
    if (el.excluded || el.hidden || cls[el.cls]?.visible === false) continue;
    const targets = pick(el, cls[el.cls]?.key);
    if (!targets) continue;
    const P = el.positions, I = el.indices, n = P.length / 3, W = new Float64Array(n * 3);
    for (let v = 0; v < n; v++) {
      const x = P[3 * v], y = P[3 * v + 1], z = P[3 * v + 2];
      W[3 * v] = o[0] + ex[0] * x + ey[0] * y + ez[0] * z;
      W[3 * v + 1] = o[1] + ex[1] * x + ey[1] * y + ez[1] * z;
      W[3 * v + 2] = o[2] + ex[2] * x + ey[2] * y + ez[2] * z;
    }
    for (let i = 0; i < I.length; i += 3) {
      const a = 3 * I[i], b = 3 * I[i + 1], c = 3 * I[i + 2];
      const xa = W[a], ya = W[a + 1], xb = W[b], yb = W[b + 1], xc = W[c], yc = W[c + 1];
      if (Math.max(xa, xb, xc) < gx0 || Math.min(xa, xb, xc) > gx1 || Math.max(ya, yb, yc) < gy0 || Math.min(ya, yb, yc) > gy1) continue;
      for (const [A, mode] of targets) rasterTriangle(G, A, xa, ya, W[a + 2], xb, yb, W[b + 2], xc, yc, W[c + 2], mode);
    }
    if (++done % 8 === 0) await yieldUI();
  }
}

/** Grid and surface rasters shared by all phases. */
export async function buildBase(app, ph, onProgress) {
  const ft = app.viewer.unitScale, zones = ph.zones;
  let b = { x0: Infinity, y0: Infinity, x1: -Infinity, y1: -Infinity };
  for (const z of zones) { const r = ringBounds(z.ring); b = { x0: Math.min(b.x0, r.x0), y0: Math.min(b.y0, r.y0), x1: Math.max(b.x1, r.x1), y1: Math.max(b.y1, r.y1) }; }
  const M = 150 * ft;
  const G = Grid.around({ x0: b.x0 - M, y0: b.y0 - M, x1: b.x1 + M, y1: b.y1 + M }, ph.settings.cell * ft, 4.5e6);
  const R = {
    pEarth: G.floatArray(), pPaveTop: G.floatArray(), pPaveBot: G.floatArray(),
    exTop: G.floatArray(), gnd: G.floatArray(),
  };
  const layers = app.models.filter((m) => m.visible);
  for (let li = 0; li < layers.length; li++) {
    const m = layers[li], role = ph.roleOf(m);
    onProgress?.(`Reading ${m.name}`, 0.05 + 0.35 * (li / layers.length));
    if (role === 'proposed') {
      await rasterLayer(G, m, app.materials, (el, key) => {
        const g = gradeRole(shortMaterialName(el.material), el.material, key);
        return g === 'earth' ? [[R.pEarth, 'max']] : g === 'pave' ? [[R.pPaveTop, 'max'], [R.pPaveBot, 'min']] : null;
      });
    } else if (role === 'existing') {
      await rasterLayer(G, m, app.materials, (el, key) => (gradeRole(shortMaterialName(el.material), el.material, key) ? [[R.exTop, 'max']] : null));
    } else if (role === 'ground') {
      await rasterLayer(G, m, app.materials, () => [[R.gnd, 'max']]);
    }
  }
  onProgress?.('Existing ground', 0.42);
  await yieldUI();
  const warnings = [];
  let hasGround = R.gnd.some((v) => v === v);
  if (!hasGround) {
    // no existing ground file: use the existing roadway, else the proposed grade (slopes then can't be measured)
    for (let k = 0; k < G.n; k++) R.gnd[k] = R.exTop[k] === R.exTop[k] ? R.exTop[k] : R.pEarth[k] === R.pEarth[k] ? R.pEarth[k] : R.pPaveBot[k];
    warnings.push('No existing ground surface is loaded (a LandXML TIN, or a model set to "Existing ground"), so temporary slopes are measured from the proposed grade.');
  }
  if (!fillHoles(G, R.gnd)) warnings.push('No surfaces were found inside the work zones.');
  const zoneIdx = rasterRings(G, zones.map((z) => z.ring));
  return { G, R, zoneIdx, warnings, hasGround };
}

/**
 * Compose all phases (plus the finished project as the last entry).
 * @returns {{ grid, phases: Array, warnings: string[] }}
 */
export async function composePhases(app, ph, onProgress) {
  if (!ph.phases.length || !ph.zones.length) return null;
  const t0 = performance.now(), ft = app.viewer.unitScale;
  const base = await buildBase(app, ph, onProgress);
  const { G, R, zoneIdx } = base, n = G.n, nx = G.nx;
  const k = 1 / Math.max(0.5, ph.settings.slope), tol = 0.15 * ft;
  const out = [];
  const code = new Uint8Array(n), src = new Uint8Array(n), srcF = new Uint8Array(n), block = new Uint8Array(n), zE = new Float32Array(n), zVis = new Float32Array(n), earth = new Uint8Array(n);
  const P = ph.phases.length;
  const ex = (c) => (R.exTop[c] === R.exTop[c] ? R.exTop[c] : R.gnd[c]);
  const sub = (c) => (R.pPaveBot[c] === R.pPaveBot[c] ? R.pPaveBot[c] : R.pEarth[c] === R.pEarth[c] ? R.pEarth[c] : R.gnd[c]);
  const topOf = (c) => {
    const pe = R.pEarth[c], pt = R.pPaveTop[c];
    if (pe === pe || pt === pt) return pt === pt && !(pe > pt) ? pt : pe;
    return ex(c);
  };
  // slope sources: existing where work hasn't started, the finished surface where there is no work at all
  const zSrc = new Float32Array(n);
  for (let c = 0; c < n; c++) zSrc[c] = zoneIdx[c] < 0 ? topOf(c) : ex(c);
  for (let p = 0; p <= P; p++) {
    onProgress?.(p < P ? `Composing ${ph.phases[p].name}` : 'Composing the finished project', 0.45 + 0.5 * (p / (P + 1)));
    await yieldUI();
    const zst = ph.zones.map((z) => (p >= P ? CODE.done : CODE[ph.statusIn(z, p)]));
    const zlvl = ph.zones.map((z) => (p >= P ? 4 : STAGE_BY_KEY[ph.stageIn(z, p) || 'final']?.level ?? 4));
    const zclear = ph.zones.map((z) => p < P && ph.statusIn(z, p) === 'active' && z.stage === 'clearing');
    // two slope sources: finished zones only slope down to work not yet started (srcF); zones under construction
    // also tie into the unchanged surface around them (src)
    const anyActive = zst.includes(CODE.active), anyFuture = zst.includes(CODE.future), anyDone = zst.includes(CODE.done);
    for (let c = 0; c < n; c++) {
      const zi = zoneIdx[c];
      code[c] = zi < 0 ? CODE.nowork : zst[zi];
      srcF[c] = code[c] === CODE.future ? 1 : 0;
      src[c] = srcF[c] || code[c] === CODE.nowork ? 1 : 0;
    }
    // traffic lanes of this phase (plan only, for shoring and devices)
    const lanes = p < P ? buildLanes(app, ph, p) : buildLanes(app, ph, P);
    const laneIdx = new LaneIndex(lanes, 50 * ft);
    // shoring: deep edges next to traffic keep a vertical edge instead of a slope
    block.fill(0);
    const shoreRuns = [];
    // the surface beside an edge: existing where work hasn't started, the proposed top where there is no work
    const outer = (c) => (code[c] === CODE.nowork ? topOf(c) : ex(c));
    if (p < P && lanes.length) {
      ph.zones.forEach((z, zi) => {
        if (zst[zi] !== CODE.active || zclear[zi]) return;
        let run = null;
        for (const s of sampleRing(z.ring, G.cell)) {
          const ox = s.x + s.nx * 1.5 * G.cell, oy = s.y + s.ny * 1.5 * G.cell, ix = s.x - s.nx * 1.5 * G.cell, iy = s.y - s.ny * 1.5 * G.cell;
          const co = G.at(ox, oy), ci = G.at(ix, iy);
          let shore = false;
          if (co >= 0 && ci >= 0 && (code[co] === CODE.future || code[co] === CODE.nowork)) {
            const near = laneIdx.near(ox, oy, ph.settings.trafficBuffer * ft);
            if (near && Math.abs(sub(ci) - outer(co)) > ph.settings.shoreHeight * ft) shore = true;
          }
          if (shore) {
            for (let dj = -3; dj <= 3; dj++) for (let di = -3; di <= 3; di++) { const q = G.at(ox + di * G.cell * 0.7 + s.nx * G.cell, oy + dj * G.cell * 0.7 + s.ny * G.cell); if (q >= 0 && src[q]) block[q] = 1; }
            if (!run || run.edgeGap) { run = { zone: z.id, pts: [] }; shoreRuns.push(run); }
            run.pts.push({ x: s.x, y: s.y, ci, co });
            run.edgeGap = false;
          } else if (run) run.edgeGap = true;
        }
      });
    }
    // earthwork surface and temporary slopes
    const envA = p < P && anyActive ? slopeEnvelope(G, src, zSrc, k, block) : null;
    const envD = p < P && anyDone && anyFuture ? slopeEnvelope(G, srcF, zSrc, k, block) : null;
    const mask = new Uint8Array(n * 4);
    earth.fill(0);
    let clampedCells = 0, earthCells = 0;
    const hideStripes = laneIdx.cellsNear(G, (ln) => ln.width / 2 + 1 * ft);
    for (let c = 0; c < n; c++) {
      const cd = code[c], zi = zoneIdx[c];
      const pe = R.pEarth[c], pt = R.pPaveTop[c], cover = pe === pe || pt === pt, exCover = R.exTop[c] === R.exTop[c];
      const top = topOf(c);
      let r = 4, g = 0, b = 0, a = 0;
      if (cd === CODE.future) { r = 0; g = 1; b = exCover ? 0 : 1; zVis[c] = ex(c); }
      else if (cd === CODE.nowork) { r = 4; g = cover ? 0 : 1; b = cover || exCover ? 0 : 1; zVis[c] = top; }
      else {
        const clearing = cd === CODE.active && zclear[zi];
        const t = clearing ? R.gnd[c] - 0.25 * ft : cd === CODE.done ? topOf(c) : sub(c);
        let z = t;
        const env = cd === CODE.done ? envD : envA;
        if (env && !clearing) { if (z > env.upper[c]) z = env.upper[c]; if (z < env.lower[c]) z = env.lower[c]; }
        const clamped = Math.abs(z - t) > tol;
        zE[c] = z;
        if (cd === CODE.done) {
          if (clamped) { r = 0; a = 1; earth[c] = 2; clampedCells++; zVis[c] = z; }
          else { r = 4; b = cover ? 0 : 1; zVis[c] = cover ? top : R.gnd[c]; }
        } else {
          r = clamped || clearing ? 0 : zlvl[zi];
          a = 1; earth[c] = clamped ? 2 : 1;
          if (clamped) clampedCells++;
          // what is on top: the highest proposed layer already built, else the earthwork
          const lv = zlvl[zi];
          zVis[c] = clamped || clearing || !cover || lv < 2 || !(pt === pt) ? z : lv >= 3 ? Math.max(z, pt) : z + 0.5 * Math.max(0, pt - z);
        }
      }
      if (earth[c]) earthCells++;
      if (p < P && hideStripes[c] && r >= 4) r = 3.75; // temporary lanes: permanent striping is gone
      mask[4 * c] = Math.round((r / 4) * 255); mask[4 * c + 1] = g * 255; mask[4 * c + 2] = b * 255; mask[4 * c + 3] = a * 255;
    }
    const earthMesh = earthCells ? buildEarthMesh(G, earth, zE, zVis, code, hashStr('earth' + p)) : null;
    const walls = shoreRuns.filter((r) => r.pts.length >= 2).map((r) => ({
      zone: r.zone,
      pts: r.pts.map((q) => { const zi = code[q.ci] >= CODE.done ? zE[q.ci] : sub(q.ci), zo = outer(q.co); return [q.x, q.y, Math.max(zi, zo) + 0.25 * ft, Math.min(zi, zo) - 1.5 * ft]; }),
    }));
    const ctx = { app, ph, p, P, G, R, code, zoneIdx, zst, zclear, zE, zVis, lanes, laneIdx, walls, ft };
    const traffic = placeTraffic(ctx);
    const site = p < P ? placeSite(ctx) : { equipment: [], crews: [] };
    out.push({
      index: p, id: p < P ? ph.phases[p].id : 'final', name: p < P ? ph.phases[p].name : 'Finished project',
      mask, earth: earthMesh, walls, lanes, ...traffic, ...site,
      outlines: ph.zones.map((z) => z.ring.map(([x, y]) => [x, y, (G.sample(zVis, x, y) || 0) + 0.4 * ft])),
      zoneStatus: ph.zones.map((z, zi) => ({ id: z.id, status: p >= P ? 'done' : ph.statusIn(z, p), stage: p >= P ? 'final' : ph.stageIn(z, p) })),
      stats: { earthCells, clampedCells, shoredEdges: walls.length },
    });
  }
  onProgress?.('Done', 1);
  return { grid: { x0: G.x0, y0: G.y0, cell: G.cell, nx: G.nx, ny: G.ny }, phases: out, warnings: base.warnings, ms: performance.now() - t0, hasGround: base.hasGround };
}

/**
 * Earthwork as a height-field mesh: cells marked in `earth` (1 graded, 2 temporary slope) plus a one-cell rim that
 * steps down or up to the neighbouring visible surface. Positions are world (E, N, Z); colors linear RGB.
 */
function buildEarthMesh(G, earth, zE, zVis, code, seed) {
  const { nx, ny } = G, V = new Int32Array((nx + 1) * (ny + 1)).fill(-1);
  const rim = new Uint8Array(G.n);
  for (let j = 0; j < ny; j++) for (let i = 0; i < nx; i++) {
    if (!earth[j * nx + i]) continue;
    for (let dj = -1; dj <= 1; dj++) for (let di = -1; di <= 1; di++) {
      const ii = i + di, jj = j + dj;
      if (ii >= 0 && jj >= 0 && ii < nx && jj < ny && !earth[jj * nx + ii]) rim[jj * nx + ii] = 1;
    }
  }
  const pos = [], col = [], idx = [], r = rng(seed);
  const corner = (i, j) => {
    const key = j * (nx + 1) + i;
    if (V[key] >= 0) return V[key];
    // height: mean of the earthwork cells touching this corner, else of the rim cells' visible surface
    let s = 0, w = 0, s2 = 0, w2 = 0, slope = 0, graded = 0;
    for (const [di, dj] of [[-1, -1], [0, -1], [-1, 0], [0, 0]]) {
      const ii = i + di, jj = j + dj;
      if (ii < 0 || jj < 0 || ii >= nx || jj >= ny) continue;
      const c = jj * nx + ii;
      if (earth[c]) { s += zE[c]; w++; if (earth[c] === 2) slope++; else graded++; }
      else if (zVis[c] === zVis[c]) { s2 += zVis[c]; w2++; }
    }
    const z = w ? s / w : w2 ? s2 / w2 : 0;
    const v = pos.length / 3;
    pos.push(G.x0 + i * G.cell, G.y0 + j * G.cell, z);
    // Florida fill sand: light tan; temporary slopes a little darker and redder; rim blends into the surroundings
    const n = 0.9 + 0.2 * r(), t = slope / Math.max(1, slope + graded);
    let cr = 0.60 - 0.08 * t, cg = 0.50 - 0.09 * t, cb = 0.36 - 0.08 * t;
    if (!w) { cr *= 0.85; cg *= 0.88; cb *= 0.85; }
    col.push(cr * n, cg * n, cb * n);
    V[key] = v;
    return v;
  };
  for (let j = 0; j < ny; j++) for (let i = 0; i < nx; i++) {
    const c = j * nx + i;
    if (!earth[c] && !rim[c]) continue;
    const a = corner(i, j), b = corner(i + 1, j), d = corner(i + 1, j + 1), e = corner(i, j + 1);
    idx.push(a, b, d, a, d, e);
  }
  return { positions: Float64Array.from(pos), colors: Float32Array.from(col), indices: Uint32Array.from(idx) };
}
