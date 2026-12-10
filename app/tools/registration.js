// Model registration: match picked model points to alignment / coordinate points and solve the transform.

import { fitSimilarity } from '../geom/fit.js';
import { toast } from '../ui/dom.js';
import { fmtStation } from '../core/units.js';
import { fmtNum } from '../core/util.js';

export class Registration {
  constructor(app, layer) {
    this.app = app;
    this.layer = layer;
    this.pairs = []; // { model:[E,N,Z], world:[E,N,Z], desc }
    this.pending = null; // model point waiting for its world match
    this.opts = { rotation: true, scale: false, fitZ: true };
    this.result = null;
  }

  get bus() { return this.app.bus; }
  changed() { this.drawMarkers(); this.bus.emit('registration-changed', this); }

  pickModelPoint() {
    const app = this.app;
    app.setTool({
      name: 'register',
      hint: `Step 1 of 2 — click a recognizable point on the MODEL "${this.layer.name}" (lane line end, gore nose, curb return…). Esc to cancel.`,
      click: ({ hit }) => {
        if (!hit || hit.object.userData.layer !== this.layer) { toast('Click on the model you are registering.', 'warn'); return; }
        const w = app.coords.fromScene(hit.point);
        this.pending = { model: this.layer.worldToModel(w) };
        this.changed();
        this.pickWorldPoint();
      },
      cancel: () => { this.app.shell.setToolHint(''); },
    });
  }

  pickWorldPoint() {
    const app = this.app;
    app.setTool({
      name: 'register',
      hint: 'Step 2 of 2 — click the SAME spot on an alignment line (snaps to the line), or type its station/offset in the Model panel. Esc to cancel.',
      click: ({ ndc }) => {
        const ap = app.pickAlignmentPoint(ndc, 30);
        if (!ap) { toast('Click closer to an alignment line, or enter station/offset in the panel.', 'warn'); return; }
        this.addWorldPoint([ap.E, ap.N, ap.Z], `${ap.alignment.name} ${fmtStation(ap.sta, app.units)}`);
      },
      cancel: () => { this.app.shell.setToolHint(''); },
    });
  }

  /** Complete the pending pair with a world point. */
  addWorldPoint(world, desc) {
    if (!this.pending) { toast('Pick the model point first.', 'warn'); return; }
    this.pairs.push({ model: this.pending.model, world, desc });
    this.pending = null;
    this.app.setTool(null);
    this.solve();
    this.changed();
    toast(this.pairs.length === 1 ? 'Pair 1 added. One pair fixes the shift; add a second pair far from the first to also solve rotation.' : `Pair ${this.pairs.length} added.`, 'info', 6000);
  }

  /** World point from alignment station/offset. */
  worldFromStation(alignment, sta, offset, z) {
    const h = alignment.h;
    const s = h.distanceAt(sta);
    const o = h.evaluate(s);
    const E = o.x + Math.sin(o.theta) * offset, N = o.y - Math.cos(o.theta) * offset;
    let Z = Number.isFinite(z) ? z : NaN;
    if (!Number.isFinite(Z)) { const p = this.app.profileOf(alignment); if (p) Z = p.elevationAt(h.internalStation(s)); }
    return [E, N, Z];
  }

  removePair(i) { this.pairs.splice(i, 1); this.solve(); this.changed(); }
  clear() { this.pairs = []; this.pending = null; this.result = null; this.app.setTool(null); this.changed(); }

  solve() {
    if (!this.pairs.length) { this.result = null; return null; }
    const n = this.pairs.length;
    const pl = this.layer.placement;
    const solveScale = this.opts.scale && n >= 2;
    const s0 = solveScale ? 1 : pl.scale || 1; // keep the current scale unless solving for it
    const r = fitSimilarity(this.pairs.map((p) => p.model.map((v) => v * s0)), this.pairs.map((p) => p.world), {
      allowRotation: this.opts.rotation && n >= 2,
      allowScale: solveScale,
      fixedRotation: (pl.rotationDeg * Math.PI) / 180,
      fitZ: this.opts.fitZ,
    });
    if (r) r.scale *= s0;
    this.result = r;
    return r;
  }

  apply() {
    const r = this.solve();
    if (!r) return;
    const patch = { rotationDeg: r.rotationDeg, scale: r.scale, tE: r.tE, tN: r.tN };
    if (r.tZ !== null && this.opts.fitZ) patch.tZ = r.tZ;
    this.layer.registered = true;
    this.app.setPlacement(this.layer, patch);
    this.changed();
    toast(`Model registered: horizontal RMS ${fmtNum(r.rmsH, 2)} ${this.app.unitLabel}${Number.isFinite(r.rmsV) ? `, vertical RMS ${fmtNum(r.rmsV, 2)}` : ''}.`, 'good', 8000);
  }

  drawMarkers() {
    const app = this.app, av = app.alignView;
    av.clearTool('reg');
    if (!this.visible && !this.pending) return;
    const L = this.layer;
    const pts = [...this.pairs.map((p) => ({ ...p })), ...(this.pending ? [{ model: this.pending.model, world: null }] : [])];
    pts.forEach((p, i) => {
      const mw = L.modelToWorld(p.model);
      const ms = app.coords.toScene(mw[0], mw[1], mw[2]);
      av.addToolPoint('reg', ms, { color: 0x3b9eff, size: 1.4, text: `M${i + 1}` });
      if (p.world) {
        const ws = app.coords.toScene(p.world[0], p.world[1], Number.isFinite(p.world[2]) ? p.world[2] : mw[2]);
        av.addToolPoint('reg', ws, { color: 0xffd54a, size: 1.4, text: `A${i + 1}` });
        av.addToolLine('reg', [ms, ws], { color: 0xff8a65, width: 2, dashed: true });
      }
    });
  }

  dispose() { this.app.alignView.clearTool('reg'); if (this.app.tool?.name === 'register') this.app.setTool(null); }
}
