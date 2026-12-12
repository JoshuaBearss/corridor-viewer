// Model registration ("place by points"): match picked model points to real-world points (an alignment,
// the aerial photo, another model, or typed grid / lat-long coordinates) and solve the transform.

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
    const ways = [app.alignments.length ? 'an alignment line' : null, app.aerial?.on ? 'the aerial photo' : null, 'another model'].filter(Boolean);
    app.setTool({
      name: 'register',
      hint: `Step 2 of 2 — click the SAME spot on ${ways.join(', ')}, or type its real coordinates in the Model panel. Esc to cancel.`,
      click: ({ ndc, hit }) => {
        if (app.alignments.length) {
          const ap = app.pickAlignmentPoint(ndc, 30);
          if (ap) { this.addWorldPoint([ap.E, ap.N, ap.Z], `${ap.alignment.name} ${fmtStation(ap.sta, app.units)}`); return; }
        }
        const other = hit && hit.object.userData.layer && hit.object.userData.layer !== this.layer ? hit : null;
        const aerial = this._pickAerial(ndc);
        if (other && (!aerial || other.distance <= aerial.distance)) {
          this.addWorldPoint(app.coords.fromScene(other.point), `On ${other.object.userData.layer.name}`);
          return;
        }
        if (aerial) {
          // the photo is draped on approximate terrain: use only its position, not its elevation
          const w = app.coords.fromScene(aerial.point);
          this.addWorldPoint([w[0], w[1], NaN], `Aerial E ${fmtNum(w[0], 1)} N ${fmtNum(w[1], 1)}`);
          return;
        }
        toast(`Click on ${ways.join(' or ')}, or type the coordinates in the Model panel.`, 'warn');
      },
      cancel: () => { this.app.shell.setToolHint(''); },
    });
  }

  /** First hit on the aerial imagery (ignores models in front of it). */
  _pickAerial(ndc) {
    const mesh = this.app.aerial?.layer?.mesh;
    if (!mesh) return null;
    const v = this.app.viewer, rc = v.raycaster;
    rc.near = 0; rc.far = Infinity;
    rc.setFromCamera(ndc, v.camera);
    return rc.intersectObject(mesh, false)[0] || null;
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
    const app = this.app;
    const before = centerOf(this.layer.worldBounds());
    this.layer.registered = true;
    app.setPlacement(this.layer, patch);
    const after = centerOf(this.layer.worldBounds());
    const moved = before && after ? Math.hypot(after[0] - before[0], after[1] - before[1]) : 0;
    if (after && !app.alignments.length && Math.hypot(after[0] - app.coords.E0, after[1] - app.coords.N0) > 5000) {
      // the model moved far from the scene origin (e.g. from local to state-plane coordinates): follow it
      app.recenterOn(after[0], after[1], after[2]);
      app.frameAll();
    } else if (app.aerial?.on && moved > (app.aerial.settings.margin || 1500) * 0.5) {
      app.aerial.refresh(); // the photo no longer covers the model
    }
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

function centerOf(b) { return b ? [(b.minE + b.maxE) / 2, (b.minN + b.maxN) / 2, b.minZ] : null; }
