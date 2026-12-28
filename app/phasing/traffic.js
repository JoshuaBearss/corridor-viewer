// Traffic in each phase: lanes from the temporary traffic (MOT) alignments, temporary striping, work-zone devices
// along zone edges next to traffic (barrier wall, crash cushions, drums, arrow boards), advance signs and message
// signs, and vehicles. Placement rules follow common FDOT Standard Plans Index 102 practice in a simplified way:
// they are for visualization, not a traffic control plan. Plan coordinates are world (E, N); z is the visible surface.

import { offsetPolyline, cumulative, alongPolyline, sampleRing, segDist, rng, hashStr } from './geom2d.js';

/** Lanes of the MOT alignments used in phase p (p = phases.length: the finished project). */
export function buildLanes(app, ph, p) {
  const ft = app.viewer.unitScale, out = [];
  for (const a of ph.motIn(p)) {
    const m = ph.motOf(a), prof = app.profileOf(a), step = 10 * ft;
    const n = Math.max(2, Math.ceil(a.h.length / step) + 1), base = [], o = {};
    for (let i = 0; i < n; i++) {
      const s = (a.h.length * i) / (n - 1);
      a.h.evaluate(s, o);
      const z = prof ? prof.elevationAt(a.h.internalStation(s)) : NaN;
      base.push([o.x, o.y, Number.isFinite(z) ? z : NaN]);
    }
    const back = m.dir === 'back', w = m.width * ft, L = Math.max(1, m.lanes | 0);
    const center = (i) => (m.side === 'left' ? -(i + 0.5) * w : m.side === 'center' ? (i + 0.5 - L / 2) * w : (i + 0.5) * w);
    const edge = (i) => (m.side === 'left' ? -i * w : m.side === 'center' ? (i - L / 2) * w : i * w);
    const travel = back ? [...base].reverse() : base;
    const toTravel = (off) => (back ? -off : off); // offsets are measured right of stationing; lanes run with traffic
    const group = { alignmentId: a.id, name: a.name, mph: m.mph, width: w, lanes: [], edges: [] };
    for (let i = 0; i < L; i++) {
      const pts = offsetPolyline(travel, toTravel(center(i)));
      const lane = { alignmentId: a.id, name: a.name, index: i, width: w, mph: m.mph, pts, cum: cumulative(pts), group };
      group.lanes.push(lane);
      out.push(lane);
    }
    const offs = Array.from({ length: L + 1 }, (_, i) => toTravel(edge(i))).sort((x, y) => x - y);
    group.edges = offs.map((off, i) => ({ off, kind: i === 0 ? 'yellow' : i === offs.length - 1 ? 'white' : 'skip', pts: offsetPolyline(travel, off) }));
    group.travel = travel;
  }
  return out;
}

/** Spatial index of lane centerlines for "is this point next to traffic?" questions. */
export class LaneIndex {
  constructor(lanes, bucket) {
    this.lanes = lanes; this.bucket = bucket; this.map = new Map();
    lanes.forEach((ln, li) => {
      for (let i = 1; i < ln.pts.length; i++) {
        const a = ln.pts[i - 1], b = ln.pts[i];
        const bx0 = Math.floor(Math.min(a[0], b[0]) / bucket), bx1 = Math.floor(Math.max(a[0], b[0]) / bucket);
        const by0 = Math.floor(Math.min(a[1], b[1]) / bucket), by1 = Math.floor(Math.max(a[1], b[1]) / bucket);
        for (let x = bx0; x <= bx1; x++) for (let y = by0; y <= by1; y++) {
          const k = x * 100003 + y;
          let l = this.map.get(k);
          if (!l) this.map.set(k, (l = []));
          l.push(li, i);
        }
      }
    });
  }
  /** Nearest lane within (lane half width + extra) of (x, y): { lane, d, t, i } or null. */
  near(x, y, extra = 0) {
    const bx = Math.floor(x / this.bucket), by = Math.floor(y / this.bucket);
    let best = null;
    for (let dx = -1; dx <= 1; dx++) for (let dy = -1; dy <= 1; dy++) {
      const l = this.map.get((bx + dx) * 100003 + (by + dy));
      if (!l) continue;
      for (let q = 0; q < l.length; q += 2) {
        const ln = this.lanes[l[q]], i = l[q + 1], a = ln.pts[i - 1], b = ln.pts[i];
        const r = segDist(x, y, a[0], a[1], b[0], b[1]), lim = ln.width / 2 + extra;
        if (r.d <= lim && (!best || r.d - ln.width / 2 < best.d - best.lane.width / 2)) best = { lane: ln, d: r.d, t: r.t, i };
      }
    }
    return best;
  }
  /** Cells of grid G within halfWidth(lane) of a lane centerline. */
  cellsNear(G, halfWidth) {
    const M = new Uint8Array(G.n);
    for (const ln of this.lanes) {
      const hw = halfWidth(ln), r = Math.ceil(hw / G.cell) + 1;
      for (let i = 1; i < ln.pts.length; i++) {
        const a = ln.pts[i - 1], b = ln.pts[i];
        const i0 = Math.max(0, Math.floor((Math.min(a[0], b[0]) - G.x0) / G.cell) - r), i1 = Math.min(G.nx - 1, Math.floor((Math.max(a[0], b[0]) - G.x0) / G.cell) + r);
        const j0 = Math.max(0, Math.floor((Math.min(a[1], b[1]) - G.y0) / G.cell) - r), j1 = Math.min(G.ny - 1, Math.floor((Math.max(a[1], b[1]) - G.y0) / G.cell) + r);
        for (let j = j0; j <= j1; j++) for (let ii = i0; ii <= i1; ii++) {
          if (segDist(G.cx(ii), G.cy(j), a[0], a[1], b[0], b[1]).d <= hw) M[j * G.nx + ii] = 1;
        }
      }
    }
    return M;
  }
}

/** Height of the visible surface at (x, y) in this phase. */
function surfaceAt(ctx, x, y, zHint) {
  const { G, zVis, app } = ctx;
  if (G.at(x, y) >= 0) { const z = G.sample(zVis, x, y); if (Number.isFinite(z)) return z; }
  const z = app.surfaceZ(x, y, Number.isFinite(zHint) ? zHint : undefined);
  return Number.isFinite(z) ? z : zHint;
}

const yawOf = (ux, uy) => Math.atan2(uy, ux); // radians, counter-clockwise from east

/** Devices, signs, temporary striping and vehicles for one phase. */
export function placeTraffic(ctx) {
  const { ph, p, P, G, lanes, laneIdx, zst, zclear, ft } = ctx;
  const devices = [], stripes = [], vehicles = [], runs = [];
  const S = ph.settings, r = rng(hashStr('traffic' + p));
  // drape lanes on this phase's surfaces
  for (const ln of lanes) for (const q of ln.pts) q[2] = surfaceAt(ctx, q[0], q[1], q[2]);
  if (p < P && S.devices) {
    // edges of active zones next to traffic: barrier wall (or drums while clearing)
    ph.zones.forEach((z, zi) => {
      if (zst[zi] !== 3) return;
      let run = null, miss = 0;
      const flush = () => { if (run && run.pts.length > 1) runs.push(run); run = null; };
      for (const s of sampleRing(z.ring, 2 * ft)) {
        const ox = s.x + s.nx * 2 * ft, oy = s.y + s.ny * 2 * ft;
        const near = laneIdx.near(ox, oy, S.trafficBuffer * ft);
        if (near) {
          if (!run) run = { zone: z.id, clearing: zclear[zi], pts: [] };
          run.pts.push([s.x + s.nx * 1.5 * ft, s.y + s.ny * 1.5 * ft, s.nx, s.ny]);
          run.lane = near.lane; run.i = near.i; miss = 0;
        } else if (run && ++miss > 3) flush();
      }
      flush();
    });
    for (const run of runs) {
      const pts = run.pts.map((q) => [q[0], q[1]]), cum = cumulative(pts), len = cum[cum.length - 1];
      if (len < 30 * ft) continue;
      // traffic direction along the run
      const ln = run.lane, a = ln.pts[Math.max(0, run.i - 1)], b = ln.pts[Math.min(ln.pts.length - 1, run.i)];
      const tx = b[0] - a[0], ty = b[1] - a[1];
      const fwd = (pts[pts.length - 1][0] - pts[0][0]) * tx + (pts[pts.length - 1][1] - pts[0][1]) * ty >= 0;
      if (run.clearing) {
        for (let d = 0; d <= len; d += 25 * ft) {
          const q = alongPolyline(pts, cum, d);
          devices.push({ type: 'drum', x: q.x, y: q.y, z: surfaceAt(ctx, q.x, q.y), yaw: r() * 6.283 });
        }
        continue;
      }
      const seg = 12.5 * ft, nseg = Math.max(1, Math.round(len / seg)), sl = len / nseg;
      for (let k = 0; k < nseg; k++) {
        const q = alongPolyline(pts, cum, (k + 0.5) * sl);
        devices.push({ type: 'barrier', x: q.x, y: q.y, z: surfaceAt(ctx, q.x, q.y), yaw: yawOf(q.ux, q.uy), len: sl });
      }
      // crash cushion in front of the upstream end, arrow board behind it inside the zone
      const e = alongPolyline(pts, cum, fwd ? 0 : len), ux = fwd ? e.ux : -e.ux, uy = fwd ? e.uy : -e.uy;
      const cx = e.x - ux * 11 * ft, cy = e.y - uy * 11 * ft;
      devices.push({ type: 'crash_cushion', x: cx, y: cy, z: surfaceAt(ctx, cx, cy), yaw: yawOf(ux, uy) });
      const n0 = run.pts[fwd ? 0 : run.pts.length - 1], ax = e.x + ux * 30 * ft - n0[2] * 9 * ft, ay = e.y + uy * 30 * ft - n0[3] * 9 * ft;
      if (G.at(ax, ay) >= 0 && ctx.zoneIdx[G.at(ax, ay)] >= 0) devices.push({ type: 'arrow_board', x: ax, y: ay, z: surfaceAt(ctx, ax, ay), yaw: yawOf(-ux, -uy), mode: 'caution' });
    }
    // advance warning signs and a message sign on each traffic alignment ahead of the work
    const groups = [...new Set(lanes.map((l) => l.group))];
    for (const g of groups) {
      const first = g.lanes[0], cum = first.cum;
      let d0 = -1, d1 = -1;
      // work within reach of the roadway (all its lanes plus the "next to traffic" distance on both sides)
      const reach = g.width * g.lanes.length + (S.trafficBuffer + 15) * ft;
      for (let i = 0; i < first.pts.length; i += 3) {
        const q = first.pts[i], q2 = first.pts[Math.min(first.pts.length - 1, i + 1)], q1 = first.pts[Math.max(0, i - 1)];
        const L = Math.hypot(q2[0] - q1[0], q2[1] - q1[1]) || 1, nx = (q2[1] - q1[1]) / L, ny = -(q2[0] - q1[0]) / L;
        for (let off = -reach; off <= reach; off += 6 * ft) {
          const c = G.at(q[0] + nx * off, q[1] + ny * off);
          if (c >= 0 && ctx.code[c] === 3) { if (d0 < 0) d0 = cum[i]; d1 = cum[i]; break; }
        }
      }
      if (d0 < 0) continue;
      const right = g.edges[g.edges.length - 1];
      const rcum = cumulative(right.pts);
      const put = (d, type, extra, side = 9) => {
        d = Math.max(30 * ft, Math.min(rcum[rcum.length - 1] - 30 * ft, d));
        const q = alongPolyline(right.pts, rcum, d), x = q.x + q.uy * side * ft, y = q.y - q.ux * side * ft;
        devices.push({ type, x, y, z: surfaceAt(ctx, x, y, q.z), yaw: yawOf(-q.ux, -q.uy), ...extra });
      };
      put(d0 - 2000 * ft, 'pcms', { lines: ['ROAD WORK', 'AHEAD', 'USE CAUTION'] }, 16);
      put(d0 - 1500 * ft, 'sign', { sign: 'W20-1', text: ['ROAD', 'WORK', 'AHEAD'], shape: 'diamond' });
      put(d0 - 1000 * ft, 'sign', { sign: 'R2-1', text: ['WORK ZONE', 'SPEED', 'LIMIT', String(g.mph)], shape: 'rect' });
      put(d0 - 500 * ft, 'sign', { sign: 'W20-1', text: ['ROAD', 'WORK', '500 FT'], shape: 'diamond' });
      put(d1 + 400 * ft, 'sign', { sign: 'G20-2', text: ['END', 'ROAD WORK'], shape: 'rect' });
    }
  }
  // temporary striping inside the phasing area (where the permanent striping is hidden)
  if (p < P) {
    const inGrid = (q) => G.at(q[0], q[1]) >= 0;
    for (const g of new Set(lanes.map((l) => l.group))) {
      for (const e of g.edges) {
        let cur = null;
        for (const q of e.pts) {
          if (inGrid(q)) { (cur ||= []).push([q[0], q[1], surfaceAt(ctx, q[0], q[1], q[2]) + 0.03 * ft]); }
          else if (cur) { if (cur.length > 1) stripes.push({ kind: e.kind, pts: cur }); cur = null; }
        }
        if (cur && cur.length > 1) stripes.push({ kind: e.kind, pts: cur });
      }
    }
  }
  // vehicles: parked along the lanes for stills and Unreal; the viewer animates them
  if (S.traffic) {
    const gap = (150 + 500 * (1 - S.trafficDensity)) * ft;
    for (const ln of lanes) {
      const len = ln.cum[ln.cum.length - 1];
      for (let d = r() * gap; d < len; d += gap * (0.6 + 0.8 * r()) + 40 * ft) {
        const q = alongPolyline(ln.pts, ln.cum, d), k = r();
        const kind = k < 0.1 && ln.mph > 42 ? 'truck' : k < 0.5 ? 'suv' : 'car';
        vehicles.push({ kind, x: q.x, y: q.y, z: q.z, yaw: yawOf(q.ux, q.uy), lane: lanes.indexOf(ln), d, color: Math.floor(r() * 9) });
      }
    }
  }
  return { devices, stripes, vehicles };
}
