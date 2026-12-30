// Cross sections: cut the model with a vertical plane at right angles to an alignment and measure in it.
// Pure math on typed arrays (no three.js import, so the test page can load it without an import map).
//
// Section coordinates: u = offset from the alignment (+ right of the stationing direction, like stationOffset),
// z = elevation in project units. The section is viewed looking ahead on station (LT on the left).

/** Classes whose cut lines are used for automatic slope labels, and how they are written. */
const PAVED = new Set(['asphalt', 'concrete', 'sidewalk', 'aggregate']);
const SLOPED = new Set(['sod', 'terrain', 'other']);
/** Thin things lying on top of a surface: drawn, but they neither get labels nor hide what is under them. */
const SKIN = new Set(['stripeWhite', 'stripeYellow', 'construction']);

export const XS_DEFAULTS_US = { width: 150, step: 50, steps: [1, 5, 10, 25, 50, 100, 500], minRun: 2, simplify: 0.01, cover: 3 };
export const XS_DEFAULTS_SI = { width: 50, step: 20, steps: [1, 5, 10, 20, 25, 50, 100], minRun: 0.6, simplify: 0.003, cover: 1 };

/**
 * Section frame at distance s along a horizontal alignment.
 * t = unit tangent (direction of stationing), r = right normal (direction of +offset). Both are plan (E, N) vectors.
 */
export function sectionFrame(h, s) {
  const o = h.evaluate(s, {});
  const tx = Math.cos(o.theta), ty = Math.sin(o.theta);
  return { s, sta: h.stationAt(s), E: o.x, N: o.y, theta: o.theta, tx, ty, rx: ty, ry: -tx };
}

/** Plan (E, N) of a section point at offset u. */
export function sectionPoint(F, u) { return [F.E + F.rx * u, F.N + F.ry * u]; }

/**
 * Coefficients of along(p), u(p) and Z(p) as affine functions of a mesh's local vertex coordinates.
 * M: the mesh's local -> scene matrix (three.js Matrix4.elements, column major). Scene: x = E - E0, y = Z - Z0, z = -(N - N0).
 */
export function sectionAffine(M, origin, F) {
  const [E0, N0, Z0] = origin;
  const lin = (ax, az, c) => [ax * M[0] - az * M[2], ax * M[4] - az * M[6], ax * M[8] - az * M[10], ax * M[12] - az * M[14] + c];
  return {
    a: lin(F.tx, F.ty, (E0 - F.E) * F.tx + (N0 - F.N) * F.ty), // along: signed distance ahead of the section plane
    u: lin(F.rx, F.ry, (E0 - F.E) * F.rx + (N0 - F.N) * F.ry), // offset
    z: [M[1], M[5], M[9], M[13] + Z0], // elevation
  };
}

const ev = (c, x, y, z) => c[0] * x + c[1] * y + c[2] * z + c[3];

/** True if a local bounding box [minx,miny,minz,maxx,maxy,maxz] can touch the section (plane and |u| <= W). */
export function boxTouchesSection(A, box, W) {
  let aMin = Infinity, aMax = -Infinity, uMin = Infinity, uMax = -Infinity;
  for (let i = 0; i < 8; i++) {
    const x = box[i & 1 ? 3 : 0], y = box[i & 2 ? 4 : 1], z = box[i & 4 ? 5 : 2];
    const a = ev(A.a, x, y, z), u = ev(A.u, x, y, z);
    if (a < aMin) aMin = a; if (a > aMax) aMax = a;
    if (u < uMin) uMin = u; if (u > uMax) uMax = u;
  }
  return aMin <= 0 && aMax >= 0 && uMin <= W && uMax >= -W;
}

let SCR = { a: new Float64Array(0), u: new Float64Array(0), z: new Float64Array(0) };
function scratch(n) {
  if (SCR.a.length < n) { const m = Math.max(n, SCR.a.length * 2); SCR = { a: new Float64Array(m), u: new Float64Array(m), z: new Float64Array(m) }; }
  return SCR;
}

/**
 * Cut an indexed triangle mesh with the section.
 * @param {Float32Array} pos  local xyz
 * @param {ArrayLike<number>} idx  triangle index
 * @param {object} A  from sectionAffine
 * @param {number} W  half width (|u| <= W is kept)
 * @param {(tri:number) => any} keep  group key for a crossing triangle, or null/undefined to skip it
 * @param {(key:any, u1:number, z1:number, u2:number, z2:number) => void} emit
 * @returns {number} triangles cut
 */
export function sliceMesh(pos, idx, A, W, keep, emit) {
  const nv = pos.length / 3;
  const S = scratch(nv), a = S.a, uu = S.u, zz = S.z;
  for (let v = 0, k = 0; v < nv; v++, k += 3) {
    const x = pos[k], y = pos[k + 1], z = pos[k + 2];
    a[v] = ev(A.a, x, y, z);
    uu[v] = ev(A.u, x, y, z);
    zz[v] = ev(A.z, x, y, z);
  }
  let count = 0;
  const pt = [0, 0, 0, 0];
  for (let i = 0, n = idx.length; i < n; i += 3) {
    const i0 = idx[i], i1 = idx[i + 1], i2 = idx[i + 2];
    const a0 = a[i0], a1 = a[i1], a2 = a[i2];
    const p0 = a0 >= 0, p1 = a1 >= 0, p2 = a2 >= 0;
    if (p0 === p1 && p1 === p2) continue;
    if ((uu[i0] > W && uu[i1] > W && uu[i2] > W) || (uu[i0] < -W && uu[i1] < -W && uu[i2] < -W)) continue;
    const key = keep(i / 3);
    if (key === null || key === undefined) continue;
    let m = 0;
    const edge = (va, vb, da, db) => {
      const t = da / (da - db);
      pt[m++] = uu[va] + t * (uu[vb] - uu[va]);
      pt[m++] = zz[va] + t * (zz[vb] - zz[va]);
    };
    if (p0 !== p1) edge(i0, i1, a0, a1);
    if (p1 !== p2) edge(i1, i2, a1, a2);
    if (p2 !== p0) edge(i2, i0, a2, a0);
    if (m !== 4) continue;
    let [u1, z1, u2, z2] = pt;
    // clip to |u| <= W
    if (u1 > u2) { [u1, u2] = [u2, u1]; [z1, z2] = [z2, z1]; }
    if (u2 < -W || u1 > W) continue;
    const du = u2 - u1;
    if (u1 < -W && du > 0) { z1 += ((-W - u1) / du) * (z2 - z1); u1 = -W; }
    if (u2 > W && du > 0) { z2 -= ((u2 - W) / (u2 - u1)) * (z2 - z1); u2 = W; }
    if (Math.abs(u2 - u1) + Math.abs(z2 - z1) < 1e-9) continue;
    emit(key, u1, z1, u2, z2);
    count++;
  }
  return count;
}

/**
 * Upper envelope (the line seen from above) of one element's cut segments.
 * @param {number[]} segs flat [u1, z1, u2, z2, ...]
 * @returns {Array<Array<[number, number]>>} polylines in order of offset; a step (curb face) appears as two points at one offset
 */
export function upperEnvelope(segs, tol = 1e-6) {
  const n = segs.length / 4;
  const items = [];
  for (let i = 0; i < n; i++) {
    let u1 = segs[4 * i], z1 = segs[4 * i + 1], u2 = segs[4 * i + 2], z2 = segs[4 * i + 3];
    if (u1 > u2) { [u1, u2] = [u2, u1]; [z1, z2] = [z2, z1]; }
    if (u2 - u1 <= tol) continue; // vertical faces show up as steps between neighbours
    items.push({ u1, z1, u2, z2 });
  }
  if (!items.length) return [];
  const xs = [];
  for (const s of items) xs.push(s.u1, s.u2);
  xs.sort((p, q) => p - q);
  const bp = [];
  for (const x of xs) if (!bp.length || x - bp[bp.length - 1] > tol) bp.push(x);
  items.sort((p, q) => p.u1 - q.u1);
  const at = (s, u) => s.z1 + ((u - s.u1) / (s.u2 - s.u1)) * (s.z2 - s.z1);
  const lines = [];
  let cur = null, next = 0;
  const active = [];
  for (let i = 0; i + 1 < bp.length; i++) {
    const ua = bp[i], ub = bp[i + 1], um = (ua + ub) / 2;
    while (next < items.length && items[next].u1 <= um) active.push(items[next++]);
    let best = null, bz = -Infinity;
    for (let j = active.length - 1; j >= 0; j--) {
      const s = active[j];
      if (s.u2 < um) { active.splice(j, 1); continue; }
      const z = at(s, um);
      if (z > bz) { bz = z; best = s; }
    }
    if (!best) { cur = null; continue; }
    const za = at(best, ua), zb = at(best, ub);
    if (!cur) { cur = [[ua, za]]; lines.push(cur); }
    else {
      const last = cur[cur.length - 1];
      if (Math.abs(last[1] - za) > 1e-6) cur.push([ua, za]); // step
    }
    cur.push([ub, zb]);
  }
  return lines;
}

/** Douglas-Peucker simplification of a polyline (vertical tolerance in section units). */
export function simplify(pts, tol) {
  if (pts.length <= 2) return pts.slice();
  const keep = new Uint8Array(pts.length);
  keep[0] = keep[pts.length - 1] = 1;
  const stack = [[0, pts.length - 1]];
  while (stack.length) {
    const [i0, i1] = stack.pop();
    const [ua, za] = pts[i0], [ub, zb] = pts[i1];
    const du = ub - ua, dz = zb - za, L = Math.hypot(du, dz) || 1;
    let best = -1, bd = tol;
    for (let i = i0 + 1; i < i1; i++) {
      const d = Math.abs((pts[i][0] - ua) * dz - (pts[i][1] - za) * du) / L;
      if (d > bd) { bd = d; best = i; }
    }
    if (best >= 0) { keep[best] = 1; stack.push([i0, best], [best, i1]); }
  }
  return pts.filter((_, i) => keep[i]);
}

/** Elevation of a polyline set at offset u (the highest if several cover it), or NaN. */
export function envelopeAt(lines, u) {
  let best = NaN;
  for (const L of lines) {
    if (!L.length || u < L[0][0] || u > L[L.length - 1][0]) continue;
    for (let i = 0; i + 1 < L.length; i++) {
      const [ua, za] = L[i], [ub, zb] = L[i + 1];
      if (u < ua || u > ub || ub - ua < 1e-9) continue;
      const z = za + ((u - ua) / (ub - ua)) * (zb - za);
      if (!(z <= best)) best = z;
    }
  }
  return best;
}

/**
 * Analyse a cut: top line of each element, then straight pieces with their cross slopes.
 * @param {Array<{segs:number[], cls:string}>} groups
 * @param {object} o  { simplify, minRun, cover } in project units
 * Adds `lines` to each group and returns pieces:
 *   [{ g: group index, u0, z0, u1, z1, run, slope (dz/du, left to right), out (signed away from the alignment), kind, exposed }]
 */
export function analyzeSection(groups, o) {
  for (const gr of groups) gr.lines = upperEnvelope(gr.segs).map((L) => simplify(L, o.simplify));
  const pieces = [];
  groups.forEach((gr, gi) => {
    const kind = PAVED.has(gr.cls) ? 'paved' : SLOPED.has(gr.cls) ? 'sloped' : null;
    if (!kind) return;
    for (const L of gr.lines) {
      for (let i = 0; i + 1 < L.length; i++) {
        const [u0, z0] = L[i], [u1, z1] = L[i + 1];
        const run = u1 - u0;
        if (run < o.minRun) continue;
        const slope = (z1 - z0) / run, um = (u0 + u1) / 2;
        // signed away from the alignment: a crown falling to both sides reads -2% on both sides
        const out = um < 0 ? -slope : slope;
        pieces.push({ g: gi, u0, z0, u1, z1, run, slope, out, kind, exposed: true });
      }
    }
  });
  // A paved piece is hidden when another element covers it closely from above (pavement layers under the top
  // course); something far above (a bridge deck) does not hide it. Ground (sod, terrain) is hidden by anything
  // above it, so existing ground under an embankment gets no labels.
  for (const p of pieces) {
    const um = (p.u0 + p.u1) / 2, zm = (p.z0 + p.z1) / 2;
    const limit = p.kind === 'paved' ? o.cover : Infinity;
    for (let gi = 0; gi < groups.length; gi++) {
      if (gi === p.g || SKIN.has(groups[gi].cls)) continue;
      const z = envelopeAt(groups[gi].lines, um);
      const dz = z - zm;
      if (dz > o.simplify * 2 && dz <= limit) { p.exposed = false; break; }
    }
  }
  return pieces;
}

/** Horizontal, vertical, slope and true distance between two section points [u, z]. */
export function measureBetween(a, b) {
  const dh = Math.abs(b[0] - a[0]), dv = b[1] - a[1];
  const dir = b[0] >= a[0] ? 1 : -1;
  return { dh, dv, slope: dh > 1e-9 ? (dv / dh) : NaN, dist: Math.hypot(dh, dv), dir };
}

/** Slope text: "-2.00%" for flat slopes, "1:4.0" (vertical : horizontal) for steep ones unless asPercent. */
export function fmtSlope(g, { steep = 0.1, asPercent = false, d = 2 } = {}) {
  if (!Number.isFinite(g)) return '—';
  if (!asPercent && Math.abs(g) >= steep) {
    const r = 1 / Math.abs(g);
    return `${g < 0 ? '-' : '+'}1:${r >= 10 ? r.toFixed(0) : r.toFixed(1)}`;
  }
  const v = g * 100;
  return `${v > 0 ? '+' : v < 0 ? '-' : ''}${Math.abs(v).toFixed(d)}%`;
}

/** Nearest snap target to (u, z) in screen pixels: vertex first, then a point on a segment. */
export function snapPoint(groups, u, z, pxPerU, pxPerZ, maxPx = 10) {
  let best = null, bd = maxPx;
  for (const gr of groups) for (const L of gr.lines || []) for (const [pu, pz] of L) {
    const d = Math.hypot((pu - u) * pxPerU, (pz - z) * pxPerZ);
    if (d < bd) { bd = d; best = { u: pu, z: pz, kind: 'vertex', g: gr }; }
  }
  if (best) return best;
  bd = maxPx;
  for (const gr of groups) {
    const S = gr.segs;
    for (let i = 0; i < S.length; i += 4) {
      const ax = S[i] * pxPerU, ay = S[i + 1] * pxPerZ, bx = S[i + 2] * pxPerU, by = S[i + 3] * pxPerZ;
      const px = u * pxPerU, py = z * pxPerZ, dx = bx - ax, dy = by - ay, L2 = dx * dx + dy * dy;
      const t = L2 > 0 ? Math.max(0, Math.min(1, ((px - ax) * dx + (py - ay) * dy) / L2)) : 0;
      const d = Math.hypot(ax + t * dx - px, ay + t * dy - py);
      if (d < bd) { bd = d; best = { u: S[i] + t * (S[i + 2] - S[i]), z: S[i + 1] + t * (S[i + 3] - S[i + 1]), kind: 'edge', g: gr }; }
    }
  }
  return best;
}

/** Station to step to: the next (dir = +1) or previous (-1) multiple of `step`. */
export function steppedStation(sta, step, dir) {
  if (!(step > 0)) return sta;
  const q = sta / step;
  return dir > 0 ? (Math.floor(q + 1e-6) + 1) * step : (Math.ceil(q - 1e-6) - 1) * step;
}

/** CSV of the top-line breakpoints of a cut, with the slope to the next point. */
export function sectionCSV(res, fmtSta, unitLabel) {
  const q = (s) => `"${String(s ?? '').replace(/"/g, '""')}"`;
  const rows = [[`Station`, `Alignment`, `Element`, `Class`, `Offset ${unitLabel} (+RT)`, `Elevation ${unitLabel}`, `Above PGL ${unitLabel}`, `Slope to next %`].map(q).join(',')];
  for (const gr of res.groups) {
    for (const L of gr.lines || []) {
      L.forEach(([u, z], i) => {
        const nx = L[i + 1];
        const g = nx && nx[0] - u > 1e-9 ? ((nx[1] - z) / (nx[0] - u)) * 100 : NaN;
        rows.push([q(fmtSta(res.sta)), q(res.alignmentName), q(gr.name), q(gr.clsName), u.toFixed(3), z.toFixed(3),
          Number.isFinite(res.pgl) ? (z - res.pgl).toFixed(3) : '', Number.isFinite(g) ? g.toFixed(3) : ''].join(','));
      });
    }
  }
  return rows.join('\r\n') + '\r\n';
}
