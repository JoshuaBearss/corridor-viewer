// Horizontal alignment geometry: lines, circular arcs and transition spirals.
// Plan coordinates are x = Easting, y = Northing (world units). Headings are radians,
// counter-clockwise from +x (east). Curvature k > 0 turns left (CCW), k < 0 turns right (CW).

import { upperIndex, TAU } from '../core/util.js';

// 5-point Gauss-Legendre nodes/weights on [-1, 1]
const GLX = [-0.906179845938664, -0.5384693101056831, 0, 0.5384693101056831, 0.906179845938664];
const GLW = [0.2369268850561891, 0.4786286704993665, 0.5688888888888889, 0.4786286704993665, 0.2369268850561891];

/** Integrate (cos th(t), sin th(t)) dt over [a, b] with composite Gauss-Legendre. */
function integrateDir(theta, a, b, h = 4) {
  const span = b - a;
  if (span === 0) return [0, 0];
  const n = Math.max(1, Math.ceil(Math.abs(span) / h));
  const dt = span / n, r = dt / 2;
  let sx = 0, sy = 0;
  for (let i = 0; i < n; i++) {
    const m = a + (i + 0.5) * dt;
    for (let k = 0; k < 5; k++) {
      const th = theta(m + r * GLX[k]);
      sx += GLW[k] * Math.cos(th);
      sy += GLW[k] * Math.sin(th);
    }
  }
  return [sx * r, sy * r];
}

/** Curvature shape functions f(t) (0..1) and their integrals F(t), t = s/L. All are point-symmetric. */
export function spiralShape(type) {
  switch (String(type || 'clothoid').toLowerCase()) {
    case 'bloss': case 'revbloss':
      return { f: (t) => t * t * (3 - 2 * t), F: (t) => t * t * t * (1 - t / 2) };
    case 'cosine': case 'revcosine': case 'sinehalfwave':
      return { f: (t) => (1 - Math.cos(Math.PI * t)) / 2, F: (t) => t / 2 - Math.sin(Math.PI * t) / (2 * Math.PI) };
    case 'sinusoid': case 'revsinusoid':
      return { f: (t) => t - Math.sin(TAU * t) / TAU, F: (t) => (t * t) / 2 + (Math.cos(TAU * t) - 1) / (TAU * TAU) };
    case 'biquadratic': case 'revbiquadratic': case 'biquadraticparabola':
      return {
        f: (t) => (t <= 0.5 ? 2 * t * t : 1 - 2 * (1 - t) * (1 - t)),
        F: (t) => (t <= 0.5 ? (2 * t * t * t) / 3 : t - 0.5 + (2 / 3) * Math.pow(1 - t, 3)),
      };
    default: // clothoid, cubic, cubicParabola, japaneseCubic, radioid, weinerBogen...
      return { f: (t) => t, F: (t) => (t * t) / 2 };
  }
}

export class LineEl {
  constructor(p0, p1) {
    this.type = 'line';
    this.x0 = p0[0]; this.y0 = p0[1];
    const dx = p1[0] - p0[0], dy = p1[1] - p0[1];
    this.length = Math.hypot(dx, dy);
    this.theta0 = Math.atan2(dy, dx);
    this.c = Math.cos(this.theta0); this.s = Math.sin(this.theta0);
    this.k0 = this.k1 = 0;
  }
  get theta1() { return this.theta0; }
  eval(s, o) {
    o.x = this.x0 + this.c * s; o.y = this.y0 + this.s * s; o.theta = this.theta0; o.k = 0;
    return o;
  }
  toJSON() { return { type: 'line', p0: [this.x0, this.y0], p1: [this.x0 + this.c * this.length, this.y0 + this.s * this.length] }; }
}

export class ArcEl {
  /** dir: +1 counter-clockwise (left), -1 clockwise (right). */
  constructor(p0, center, dir, length) {
    this.type = 'arc';
    this.cx = center[0]; this.cy = center[1];
    this.R = Math.hypot(p0[0] - this.cx, p0[1] - this.cy);
    this.dir = dir >= 0 ? 1 : -1;
    this.phi0 = Math.atan2(p0[1] - this.cy, p0[0] - this.cx);
    this.length = length;
    this.k0 = this.k1 = this.dir / this.R;
    this.theta0 = this.phi0 + this.dir * Math.PI / 2;
  }
  get theta1() { return this.theta0 + (this.dir * this.length) / this.R; }
  eval(s, o) {
    const phi = this.phi0 + (this.dir * s) / this.R;
    o.x = this.cx + this.R * Math.cos(phi);
    o.y = this.cy + this.R * Math.sin(phi);
    o.theta = phi + this.dir * Math.PI / 2;
    o.k = this.k0;
    return o;
  }
  toJSON() {
    return { type: 'arc', p0: [this.cx + this.R * Math.cos(this.phi0), this.cy + this.R * Math.sin(this.phi0)], center: [this.cx, this.cy], dir: this.dir, length: this.length };
  }
}

export class SpiralEl {
  /** k0/k1 signed curvatures at start/end (0 = tangent). */
  constructor(p0, theta0, k0, k1, length, spiType = 'clothoid') {
    this.type = 'spiral';
    this.spiType = spiType;
    this.x0 = p0[0]; this.y0 = p0[1];
    this.theta0 = theta0; this.k0 = k0; this.k1 = k1; this.length = length;
    const { f, F } = spiralShape(spiType);
    this.f = f; this.F = F;
    this.thetaAt = (s) => this.theta0 + this.k0 * s + (this.k1 - this.k0) * this.length * this.F(s / this.length);
    // cumulative table of positions at nodes for fast evaluation
    const h = Math.max(0.5, Math.min(10, length / 8));
    const n = Math.max(1, Math.ceil(length / h));
    this.h = length / n; this.n = n;
    this.tx = new Float64Array(n + 1); this.ty = new Float64Array(n + 1);
    for (let i = 0; i < n; i++) {
      const [dx, dy] = integrateDir(this.thetaAt, i * this.h, (i + 1) * this.h, 2);
      this.tx[i + 1] = this.tx[i] + dx; this.ty[i + 1] = this.ty[i] + dy;
    }
  }
  get theta1() { return this.thetaAt(this.length); }
  eval(s, o) {
    s = Math.max(0, Math.min(this.length, s));
    const i = Math.min(this.n - 1, Math.floor(s / this.h));
    const [dx, dy] = integrateDir(this.thetaAt, i * this.h, s, 2);
    o.x = this.x0 + this.tx[i] + dx;
    o.y = this.y0 + this.ty[i] + dy;
    o.theta = this.thetaAt(s);
    o.k = this.k0 + (this.k1 - this.k0) * this.f(s / this.length);
    return o;
  }
  endPoint() { return [this.x0 + this.tx[this.n], this.y0 + this.ty[this.n]]; }
  toJSON() { return { type: 'spiral', p0: [this.x0, this.y0], theta0: this.theta0, k0: this.k0, k1: this.k1, length: this.length, spiType: this.spiType }; }
}

export function elementFromJSON(j) {
  if (j.type === 'line') return new LineEl(j.p0, j.p1);
  if (j.type === 'arc') return new ArcEl(j.p0, j.center, j.dir, j.length);
  if (j.type === 'spiral') return new SpiralEl(j.p0, j.theta0, j.k0, j.k1, j.length, j.spiType);
  throw new Error('Unknown element type ' + j.type);
}

export class HorizontalAlignment {
  /**
   * @param {object} o
   * @param {string} o.name
   * @param {number} o.staStart  station at the start (internal stationing)
   * @param {Array} o.elements   LineEl/ArcEl/SpiralEl in order
   * @param {Array} o.equations  [{s, staAhead, staBack}] s = distance from start
   */
  constructor({ name = 'Alignment', staStart = 0, elements = [], equations = [] }) {
    this.name = name;
    this.staStart = staStart;
    this.elements = elements;
    let s = 0;
    for (const e of elements) { e.s0 = s; s += e.length; }
    this.length = s;
    this._s0 = Float64Array.from(elements.map((e) => e.s0));
    this.equations = [...equations].sort((a, b) => a.s - b.s);
    this._proj = null;
  }

  /** Evaluate plan position, heading and curvature at distance s from the start (extrapolates past the ends). */
  evaluate(s, o = {}) {
    const els = this.elements;
    if (!els.length) { o.x = o.y = o.theta = o.k = 0; o.el = -1; return o; }
    if (s <= 0) {
      els[0].eval(0, o);
      if (s < 0) { o.x += Math.cos(o.theta) * s; o.y += Math.sin(o.theta) * s; o.k = 0; }
      o.el = 0; return o;
    }
    if (s >= this.length) {
      const e = els[els.length - 1];
      e.eval(e.length, o);
      const ex = s - this.length;
      if (ex > 0) { o.x += Math.cos(o.theta) * ex; o.y += Math.sin(o.theta) * ex; o.k = 0; }
      o.el = els.length - 1; return o;
    }
    const i = Math.max(0, upperIndex(this._s0, s));
    els[i].eval(s - els[i].s0, o);
    o.el = i;
    return o;
  }

  /** Display station (with station equations) at distance s. */
  stationAt(s) {
    let sta = this.staStart + s;
    for (const eq of this.equations) {
      if (s >= eq.s) sta = eq.staAhead + (s - eq.s); else break;
    }
    return sta;
  }

  /** Distance from start for a display station (first matching station-equation region). */
  distanceAt(station) {
    const regions = [{ s: 0, sta: this.staStart }, ...this.equations.map((e) => ({ s: e.s, sta: e.staAhead }))];
    for (let i = 0; i < regions.length; i++) {
      const r = regions[i];
      const sEnd = i + 1 < regions.length ? regions[i + 1].s : this.length;
      const d = r.s + (station - r.sta);
      if (d >= r.s - 1e-6 && d <= sEnd + 1e-6) return d;
    }
    return station - this.staStart;
  }

  get staEnd() { return this.stationAt(this.length); }

  /** Profiles use continuous (internal) stationing. */
  internalStation(s) { return this.staStart + s; }

  describeAt(s, units = 'usft') {
    const o = this.evaluate(s);
    const e = this.elements[o.el];
    if (!e) return '';
    const u = units === 'm' ? 'm' : 'ft';
    if (e.type === 'line') return 'Tangent';
    if (e.type === 'arc') return `Curve R=${Math.round(e.R).toLocaleString('en-US')} ${u} ${e.dir > 0 ? 'LT' : 'RT'}`;
    const kmax = Math.max(Math.abs(e.k0), Math.abs(e.k1));
    return `Spiral L=${Math.round(e.length)} ${u}${kmax > 0 ? ` (R=${Math.round(1 / kmax).toLocaleString('en-US')})` : ''}`;
  }

  /** Dense polyline samples. */
  sample(step = 5) {
    const n = Math.max(2, Math.ceil(this.length / step) + 1);
    const s = new Float64Array(n), x = new Float64Array(n), y = new Float64Array(n), th = new Float64Array(n);
    const o = {};
    for (let i = 0; i < n; i++) {
      const si = (this.length * i) / (n - 1);
      this.evaluate(si, o);
      s[i] = si; x[i] = o.x; y[i] = o.y; th[i] = o.theta;
    }
    return { s, x, y, theta: th, n };
  }

  bbox() {
    const { x, y, n } = this.sample(Math.max(5, this.length / 400));
    let a = Infinity, b = Infinity, c = -Infinity, d = -Infinity;
    for (let i = 0; i < n; i++) { a = Math.min(a, x[i]); b = Math.min(b, y[i]); c = Math.max(c, x[i]); d = Math.max(d, y[i]); }
    return { minX: a, minY: b, maxX: c, maxY: d };
  }

  /**
   * Nearest point on the alignment to (x, y).
   * Returns { s, offset (+ right of stationing direction), dist, x, y, theta, onAlignment }.
   */
  project(x, y) {
    if (!this._proj) this._proj = this.sample(Math.max(1, Math.min(5, this.length / 4000)));
    const P = this._proj;
    let best = 0, bd = Infinity;
    for (let i = 0; i < P.n; i++) {
      const dx = P.x[i] - x, dy = P.y[i] - y, d = dx * dx + dy * dy;
      if (d < bd) { bd = d; best = i; }
    }
    // golden-section refine in neighbouring interval
    const step = P.n > 1 ? P.s[1] - P.s[0] : this.length;
    let a = Math.max(-step, P.s[best] - step), b = Math.min(this.length + step, P.s[best] + step);
    const o = {};
    const f = (s) => { this.evaluate(s, o); return (o.x - x) ** 2 + (o.y - y) ** 2; };
    const g = (Math.sqrt(5) - 1) / 2;
    let c = b - g * (b - a), d = a + g * (b - a), fc = f(c), fd = f(d);
    for (let it = 0; it < 48; it++) {
      if (fc < fd) { b = d; d = c; fd = fc; c = b - g * (b - a); fc = f(c); }
      else { a = c; c = d; fc = fd; d = a + g * (b - a); fd = f(d); }
    }
    const s = Math.max(0, Math.min(this.length, (a + b) / 2));
    this.evaluate(s, o);
    const dx = x - o.x, dy = y - o.y;
    const offset = dx * Math.sin(o.theta) - dy * Math.cos(o.theta);
    const along = dx * Math.cos(o.theta) + dy * Math.sin(o.theta);
    return { s, offset, dist: Math.hypot(dx, dy), x: o.x, y: o.y, theta: o.theta, onAlignment: Math.abs(along) < 0.5 };
  }

  toJSON() {
    return { name: this.name, staStart: this.staStart, elements: this.elements.map((e) => e.toJSON()), equations: this.equations };
  }

  static fromJSON(j) {
    return new HorizontalAlignment({ name: j.name, staStart: j.staStart, elements: j.elements.map(elementFromJSON), equations: j.equations || [] });
  }
}

/** Right-hand normal (unit) of a heading: points to the right of the direction of travel. */
export function rightNormal(theta) { return [Math.sin(theta), -Math.cos(theta)]; }

/** Traffic direction on a one-way alignment from its name ("NB", "SB", "EB", "WB"): 'ahead' or 'back' on station. */
export function guessDirection(a) {
  const m = String(a.name).toUpperCase().match(/(?:^|[^A-Z])([NSEW])B(?![A-Z])/);
  if (!m) return 'ahead';
  const p = a.h.evaluate(0), q = a.h.evaluate(a.h.length), dE = q.x - p.x, dN = q.y - p.y;
  const along = { N: dN, S: -dN, E: dE, W: -dE }[m[1]];
  return along >= 0 ? 'ahead' : 'back';
}
