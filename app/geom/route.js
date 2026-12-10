// A drivable path made of one or more alignment segments, densely sampled.
// Everything is stored in the direction of travel: (hx, hy) is the travel tangent, k the travel
// curvature (+ = turning left) and g the travel grade. dirSta is +1 when travel follows increasing
// stationing and -1 when driving "back on station" (interpolated through connectors), so a user offset
// measured right of stationing becomes  offsetRightOfTravel = offset * dirSta.

import { Grow, upperIndex } from '../core/util.js';

const COLS = ['d', 'x', 'y', 'hx', 'hy', 'k', 'z', 'g', 'sta', 'dirSta', 'offT', 'seg', 'conn'];

export class RoutePath {
  /**
   * @param {Array<{alignment:object, profile:object|null, staFrom:number, staTo:number, offset?:number}>} segments
   *   alignment: {id, name, h: HorizontalAlignment}; profile: VerticalProfile or null
   */
  constructor(segments, { step = 2, name = 'Route' } = {}) {
    this.name = name;
    this.segments = segments;
    this.step = step;
    this._build();
  }

  _build() {
    const step = this.step;
    const G = Object.fromEntries(COLS.map((c) => [c, new Grow(Float64Array, 4096)]));
    let d = 0, px = NaN, py = NaN;
    const push = (x, y, hx, hy, k, z, g, sta, dirSta, offT, seg, conn) => {
      if (Number.isFinite(px)) d += Math.hypot(x - px, y - py);
      px = x; py = y;
      G.d.push(d); G.x.push(x); G.y.push(y); G.hx.push(hx); G.hy.push(hy); G.k.push(k); G.z.push(z); G.g.push(g);
      G.sta.push(sta); G.dirSta.push(dirSta); G.offT.push(offT); G.seg.push(seg); G.conn.push(conn);
    };
    this.segInfo = [];
    const o = {};
    let last = null; // {x, y, hx, hy, z, dirSta, offT}
    this.segments.forEach((sg, si) => {
      const h = sg.alignment.h, prof = sg.profile && sg.profile.valid ? sg.profile : null;
      const s0 = h.distanceAt(sg.staFrom), s1 = h.distanceAt(sg.staTo);
      const dir = s1 >= s0 ? 1 : -1;
      const len = Math.abs(s1 - s0);
      const n = Math.max(2, Math.ceil(len / step) + 1);
      const segOff = (sg.offset || 0) * dir;
      const at = (j) => {
        const s = s0 + (dir * len * j) / (n - 1);
        h.evaluate(s, o);
        const th = o.theta + (dir < 0 ? Math.PI : 0);
        let z = NaN, g = NaN;
        if (prof) { const ev = prof.evaluate(h.internalStation(s)); z = ev.elev; g = ev.grade * dir; }
        return { x: o.x, y: o.y, hx: Math.cos(th), hy: Math.sin(th), k: o.k * dir, z, g, sta: h.stationAt(s) };
      };
      const first = at(0);
      // connector from the previous segment's end when they don't meet
      if (last) {
        const gap = Math.hypot(first.x - last.x, first.y - last.y);
        if (gap > 0.5) {
          const L = gap;
          const m = Math.max(1, Math.ceil(L / step));
          for (let j = 1; j < m; j++) {
            const t = j / m, t2 = t * t, t3 = t2 * t;
            const h00 = 2 * t3 - 3 * t2 + 1, h10 = t3 - 2 * t2 + t, h01 = -2 * t3 + 3 * t2, h11 = t3 - t2;
            const x = h00 * last.x + h10 * L * last.hx + h01 * first.x + h11 * L * first.hx;
            const y = h00 * last.y + h10 * L * last.hy + h01 * first.y + h11 * L * first.hy;
            // derivative for tangent
            const d00 = 6 * t2 - 6 * t, d10 = 3 * t2 - 4 * t + 1, d01 = -6 * t2 + 6 * t, d11 = 3 * t2 - 2 * t;
            let tx = d00 * last.x + d10 * L * last.hx + d01 * first.x + d11 * L * first.hx;
            let ty = d00 * last.y + d10 * L * last.hy + d01 * first.y + d11 * L * first.hy;
            const tl = Math.hypot(tx, ty) || 1; tx /= tl; ty /= tl;
            const z = Number.isFinite(last.z) && Number.isFinite(first.z) ? last.z + (first.z - last.z) * (t2 * (3 - 2 * t)) : NaN;
            const g = Number.isFinite(last.z) && Number.isFinite(first.z) ? (first.z - last.z) / L : NaN;
            push(x, y, tx, ty, 0, z, g, NaN, last.dirSta + (dir - last.dirSta) * t, last.offT + (segOff - last.offT) * t, si, 1);
          }
        }
      }
      const dStart = Number.isFinite(px) ? d + Math.hypot(first.x - px, first.y - py) : 0;
      for (let j = 0; j < n; j++) {
        const p = j === 0 ? first : at(j);
        if (j === 0 && last && Math.hypot(p.x - last.x, p.y - last.y) < 1e-6) continue; // contiguous
        push(p.x, p.y, p.hx, p.hy, p.k, p.z, p.g, p.sta, dir, segOff, si, 0);
        if (j === n - 1) last = { ...p, dirSta: dir, offT: segOff };
      }
      this.segInfo.push({ dStart, dEnd: d, dir, name: sg.alignment.name, alignmentId: sg.alignment.id });
    });
    for (const c of COLS) this[c] = G[c].result();
    this.n = this.d.length;
    this.length = this.n ? this.d[this.n - 1] : 0;
  }

  /** Interpolated sample at travel distance d (extrapolates linearly beyond the ends). */
  sampleAt(dd, out = {}) {
    const n = this.n;
    if (!n) return null;
    const D = this.d;
    if (dd <= 0 || n === 1 || dd >= this.length) {
      const atEnd = dd > 0 && n > 1;
      const i = atEnd ? n - 1 : 0;
      for (const c of COLS) out[c] = this[c][i];
      const ex = atEnd ? dd - this.length : Math.min(0, dd);
      if (ex) {
        out.x += out.hx * ex; out.y += out.hy * ex;
        if (Number.isFinite(out.z) && Number.isFinite(out.g)) out.z += out.g * ex;
        out.d = dd;
      }
      return out;
    }
    let i = upperIndex(D, dd);
    if (i >= n - 1) i = n - 2;
    const span = D[i + 1] - D[i];
    const t = span > 0 ? (dd - D[i]) / span : 0;
    for (const c of COLS) {
      const a = this[c][i], b = this[c][i + 1];
      if (c === 'seg' || c === 'conn') out[c] = t < 0.5 ? a : b;
      else if (c === 'sta' || c === 'z' || c === 'g') {
        out[c] = Number.isFinite(a) && Number.isFinite(b) ? a + (b - a) * t : Number.isFinite(a) ? a : b;
      } else out[c] = a + (b - a) * t;
    }
    const hl = Math.hypot(out.hx, out.hy) || 1;
    out.hx /= hl; out.hy /= hl;
    return out;
  }

  /** Travel distance of the sample nearest to plan point (x, y). */
  nearest(x, y) {
    let best = 0, bd = Infinity;
    for (let i = 0; i < this.n; i++) {
      const dx = this.x[i] - x, dy = this.y[i] - y, dist = dx * dx + dy * dy;
      if (dist < bd) { bd = dist; best = i; }
    }
    return { d: this.d[best], dist: Math.sqrt(bd), i: best };
  }

  segmentAt(dd) {
    const s = this.sampleAt(dd);
    return s ? this.segInfo[s.seg] : null;
  }
}
