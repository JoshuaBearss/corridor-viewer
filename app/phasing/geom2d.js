// Plan geometry for construction phasing: polygons, bands along alignments, offsets. Pure math (no three.js),
// so the test page can load it. Points are [E, N] (or [E, N, Z]) in project units.

export function ringArea(r) {
  let a = 0;
  for (let i = 0, j = r.length - 1; i < r.length; j = i++) a += (r[j][0] + r[i][0]) * (r[j][1] - r[i][1]);
  return -a / 2; // > 0 counter-clockwise
}

/** Drop a repeated closing point and points closer than tol to the previous one; counter-clockwise. */
export function tidyRing(pts, tol = 0.01) {
  const r = [];
  for (const p of pts) if (!r.length || Math.hypot(p[0] - r[r.length - 1][0], p[1] - r[r.length - 1][1]) > tol) r.push([p[0], p[1]]);
  while (r.length > 1 && Math.hypot(r[0][0] - r[r.length - 1][0], r[0][1] - r[r.length - 1][1]) <= tol) r.pop();
  if (r.length >= 3 && ringArea(r) < 0) r.reverse();
  return r;
}

export function pointInRing(x, y, r) {
  let inside = false;
  for (let i = 0, j = r.length - 1; i < r.length; j = i++) {
    const xi = r[i][0], yi = r[i][1], xj = r[j][0], yj = r[j][1];
    if ((yi > y) !== (yj > y) && x < ((xj - xi) * (y - yi)) / (yj - yi) + xi) inside = !inside;
  }
  return inside;
}

export function ringBounds(r) {
  let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
  for (const p of r) { x0 = Math.min(x0, p[0]); y0 = Math.min(y0, p[1]); x1 = Math.max(x1, p[0]); y1 = Math.max(y1, p[1]); }
  return { x0, y0, x1, y1 };
}

/** Distance from (x, y) to segment a-b, and the parameter t of the nearest point. */
export function segDist(x, y, ax, ay, bx, by) {
  const dx = bx - ax, dy = by - ay, L2 = dx * dx + dy * dy;
  const t = L2 > 0 ? Math.max(0, Math.min(1, ((x - ax) * dx + (y - ay) * dy) / L2)) : 0;
  return { d: Math.hypot(ax + dx * t - x, ay + dy * t - y), t };
}

export function distToRing(x, y, r) {
  let best = Infinity;
  for (let i = 0, j = r.length - 1; i < r.length; j = i++) best = Math.min(best, segDist(x, y, r[j][0], r[j][1], r[i][0], r[i][1]).d);
  return best;
}

export function polylineLength(pts) {
  let L = 0;
  for (let i = 1; i < pts.length; i++) L += Math.hypot(pts[i][0] - pts[i - 1][0], pts[i][1] - pts[i - 1][1]);
  return L;
}

/** Points every `step` along a closed ring's edges (each with its edge's outward normal), for edge checks. */
export function sampleRing(r, step) {
  const out = [];
  for (let i = 0; i < r.length; i++) {
    const a = r[i], b = r[(i + 1) % r.length], L = Math.hypot(b[0] - a[0], b[1] - a[1]);
    if (L < 1e-9) continue;
    const ux = (b[0] - a[0]) / L, uy = (b[1] - a[1]) / L, n = Math.max(1, Math.ceil(L / step));
    for (let k = 0; k < n; k++) {
      const t = (k + 0.5) / n;
      out.push({ x: a[0] + (b[0] - a[0]) * t, y: a[1] + (b[1] - a[1]) * t, nx: uy, ny: -ux, ux, uy, edge: i, len: L / n }); // ccw ring: outward = right of travel
    }
  }
  return out;
}

/**
 * Closed band along an alignment between distances s0..s1 (internal, from its start), `left` and `right` wide
 * (project units). h is a HAlignment (evaluate(s) -> {x, y, theta}).
 */
export function bandAlongAlignment(h, s0, s1, left, right, step = 10) {
  const a = Math.max(0, Math.min(s0, s1)), b = Math.min(h.length, Math.max(s0, s1));
  const n = Math.max(2, Math.ceil((b - a) / step) + 1), L = [], R = [], o = {};
  for (let i = 0; i < n; i++) {
    h.evaluate(a + ((b - a) * i) / (n - 1), o);
    const nx = Math.sin(o.theta), ny = -Math.cos(o.theta); // right of the alignment
    L.push([o.x - nx * left, o.y - ny * left]);
    R.push([o.x + nx * right, o.y + ny * right]);
  }
  return tidyRing([...L, ...R.reverse()]);
}

/** A polyline offset sideways (positive = right of travel), using each vertex's averaged direction. */
export function offsetPolyline(pts, off) {
  const n = pts.length, out = [];
  for (let i = 0; i < n; i++) {
    const p = pts[Math.max(0, i - 1)], q = pts[Math.min(n - 1, i + 1)];
    let dx = q[0] - p[0], dy = q[1] - p[1];
    const L = Math.hypot(dx, dy) || 1;
    dx /= L; dy /= L;
    out.push([pts[i][0] + dy * off, pts[i][1] - dx * off, ...pts[i].slice(2)]);
  }
  return out;
}

/** Position and direction at distance d along a polyline with cumulative lengths cum. */
export function alongPolyline(pts, cum, d) {
  let lo = 0, hi = cum.length - 1;
  d = Math.max(0, Math.min(cum[hi], d));
  while (hi - lo > 1) { const m = (lo + hi) >> 1; if (cum[m] <= d) lo = m; else hi = m; }
  const t = (d - cum[lo]) / Math.max(1e-9, cum[hi] - cum[lo]), a = pts[lo], b = pts[hi];
  const L = Math.hypot(b[0] - a[0], b[1] - a[1]) || 1;
  return { x: a[0] + (b[0] - a[0]) * t, y: a[1] + (b[1] - a[1]) * t, z: a.length > 2 ? a[2] + (b[2] - a[2]) * t : 0, ux: (b[0] - a[0]) / L, uy: (b[1] - a[1]) / L, i: lo };
}

export function cumulative(pts) {
  const cum = [0];
  for (let i = 1; i < pts.length; i++) cum.push(cum[i - 1] + Math.hypot(pts[i][0] - pts[i - 1][0], pts[i][1] - pts[i - 1][1]));
  return cum;
}

/** Small deterministic random generator. */
export function rng(seed) { let s = seed >>> 0 || 1; return () => ((s = (Math.imul(s, 1664525) + 1013904223) >>> 0) / 4294967296); }

/** Stable hash of a string (for per-zone random seeds). */
export function hashStr(s) { let h = 2166136261; for (let i = 0; i < s.length; i++) h = Math.imul(h ^ s.charCodeAt(i), 16777619); return h >>> 0; }
