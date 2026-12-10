// Vertical profile from PVIs with symmetric, unsymmetric and circular vertical curves.
// Stations are continuous (internal) alignment stations; grades are rise/run (0.02 = 2%).

export class VerticalProfile {
  /**
   * @param {{name:string, pvis:Array<{sta:number, elev:number, kind?:string, L?:number, Lin?:number, Lout?:number, R?:number}>}} o
   */
  constructor({ name = 'Profile', pvis = [], surface = false }) {
    this.name = name;
    this.surface = !!surface;
    this.pvis = [...pvis].filter((p) => Number.isFinite(p.sta) && Number.isFinite(p.elev)).sort((a, b) => a.sta - b.sta);
    const P = this.pvis, n = P.length;
    this.g = new Float64Array(Math.max(0, n - 1));
    for (let i = 0; i + 1 < n; i++) {
      const ds = P[i + 1].sta - P[i].sta;
      this.g[i] = ds > 1e-9 ? (P[i + 1].elev - P[i].elev) / ds : 0;
    }
    // vertical curves at interior PVIs
    this.curves = [];
    for (let i = 1; i + 1 < n; i++) {
      const p = P[i];
      let l1 = 0, l2 = 0;
      if (p.kind === 'unsym') { l1 = p.Lin || 0; l2 = p.Lout || 0; }
      else if (p.kind === 'para' || p.kind === 'circ') {
        let L = p.L || 0;
        if (!L && p.kind === 'circ' && p.R) L = Math.abs(this.g[i] - this.g[i - 1]) * p.R;
        l1 = l2 = L / 2;
      }
      if (l1 + l2 > 1e-6) {
        const g1 = this.g[i - 1], g2 = this.g[i];
        const gm = (g1 * l1 + g2 * l2) / (l1 + l2);
        this.curves.push({ i, bvc: p.sta - l1, evc: p.sta + l2, l1, l2, g1, g2, gm, sta: p.sta, elev: p.elev });
      }
    }
  }

  get valid() { return this.pvis.length >= 2; }
  get staStart() { return this.pvis[0]?.sta ?? 0; }
  get staEnd() { return this.pvis[this.pvis.length - 1]?.sta ?? 0; }

  _segment(sta) {
    const P = this.pvis, n = P.length;
    let lo = 0, hi = n - 2;
    if (sta <= P[0].sta) return 0;
    if (sta >= P[n - 1].sta) return n - 2;
    while (lo < hi) {
      const mid = (lo + hi + 1) >> 1;
      if (P[mid].sta <= sta) lo = mid; else hi = mid - 1;
    }
    return lo;
  }

  _curveAt(sta) {
    for (const c of this.curves) if (sta >= c.bvc && sta <= c.evc) return c;
    return null;
  }

  /** Elevation and grade at a station. Returns {elev, grade, inCurve}. */
  evaluate(sta) {
    const P = this.pvis;
    if (P.length === 0) return { elev: NaN, grade: NaN, inCurve: false };
    if (P.length === 1) return { elev: P[0].elev, grade: 0, inCurve: false };
    const c = this._curveAt(sta);
    if (c) {
      const yB = c.elev - c.g1 * c.l1;
      if (sta <= c.sta) {
        const x = sta - c.bvc;
        return { elev: yB + c.g1 * x + ((c.gm - c.g1) * x * x) / (2 * c.l1 || 1), grade: c.g1 + ((c.gm - c.g1) * x) / (c.l1 || 1), inCurve: true };
      }
      const yJ = c.elev + ((c.gm - c.g1) * c.l1) / 2;
      const u = sta - c.sta;
      return { elev: yJ + c.gm * u + ((c.g2 - c.gm) * u * u) / (2 * c.l2 || 1), grade: c.gm + ((c.g2 - c.gm) * u) / (c.l2 || 1), inCurve: true };
    }
    const i = this._segment(sta);
    return { elev: P[i].elev + this.g[i] * (sta - P[i].sta), grade: this.g[i], inCurve: false };
  }

  elevationAt(sta) { return this.evaluate(sta).elev; }
  gradeAt(sta) { return this.evaluate(sta).grade; }

  /** Description at a station e.g. "Crest VC L=600 (K=154)". */
  describeAt(sta) {
    const c = this._curveAt(sta);
    if (!c) return 'Grade';
    const A = Math.abs(c.g2 - c.g1) * 100;
    const L = c.l1 + c.l2;
    const type = c.g2 < c.g1 ? 'Crest' : 'Sag';
    return `${type} VC L=${Math.round(L)}${A > 1e-6 ? ` K=${Math.round(L / A)}` : ''}`;
  }

  toJSON() { return { name: this.name, pvis: this.pvis, surface: this.surface }; }
  static fromJSON(j) { return new VerticalProfile(j); }
}
