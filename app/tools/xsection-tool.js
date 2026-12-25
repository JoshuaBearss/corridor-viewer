// Cross-section tool: which alignment and station, cutting the visible model, and the 3D overlay
// (section plane, cut line, station label, optional cutaway). The 2D sheet is in ui/xsection-panel.js.

import * as THREE from 'three';
import { LineSegments2 } from 'three/addons/lines/LineSegments2.js';
import { LineSegmentsGeometry } from 'three/addons/lines/LineSegmentsGeometry.js';
import { LineMaterial } from 'three/addons/lines/LineMaterial.js';
import { CSS2DObject } from 'three/addons/renderers/CSS2DRenderer.js';
import { HIDDEN_CLASS_ID, shortMaterialName } from '../model/classes.js';
import { pieceForVertex } from '../model/tiles.js';
import { isImperial, fmtStation } from '../core/units.js';
import { makeLine } from '../scene/alignment-view.js';
import { stationOffset } from './measure.js';
import {
  sectionFrame, sectionPoint, sectionAffine, boxTouchesSection, sliceMesh, analyzeSection, steppedStation,
  XS_DEFAULTS_US, XS_DEFAULTS_SI,
} from './xsection.js';

const CUT_COLOR = 0x5ef0ff;
const GENERIC_NAME = /^(mesh|object|node|geometry|group|default|polySurface|shape)?[\s_\-.]*\d*([\s_\-.]+\d+)*$/i;
const clamp = (v, a, b) => Math.max(a, Math.min(b, v));

export class XSectionTool {
  constructor(app) {
    this.app = app;
    this.open = false;
    this.alignmentId = null;
    this.s = 0;
    this.units = null;
    this.D = XS_DEFAULTS_US;
    this.settings = { width: 150, step: 50, exag: 1, follow: true, cutaway: false, plane: true, labels: true };
    this._applyDefaults(app.units);
    this.result = null;
    this.clipPlane = new THREE.Plane();
    this._clipOn = false;
    this._clipSide = 0;
    this._pending = false;
    this._lastFollow = 0;
    this._followTimer = 0;
    const bus = app.bus;
    bus.on('drive-state', (st) => this._onDrive(st));
    bus.on('alignments-changed', () => { this._validateAlignment(); this.requestCut(); });
    bus.on('models-changed', () => this.requestCut());
    bus.on('classes-changed', () => this.requestCut());
    bus.on('units-changed', (u) => { this._applyDefaults(u); this.requestCut(); this._changed(); });
    bus.on('before-render', (cam) => this._updateClip(cam));
  }

  get alignment() { return this.app.alignmentById(this.alignmentId); }

  _applyDefaults(u) {
    if (this.units === u) return;
    this.units = u;
    this.D = isImperial(u) ? XS_DEFAULTS_US : XS_DEFAULTS_SI;
    this.settings.width = this.D.width;
    this.settings.step = this.D.step;
  }

  _validateAlignment() {
    const app = this.app;
    if (!this.alignment) {
      const a = app.alignments.find((x) => x.visible) || app.alignments[0] || null;
      this.alignmentId = a ? a.id : null;
      this.s = a ? Math.min(a.h.length, a.h.length * 0.25) : 0;
    }
    const a = this.alignment;
    if (a) this.s = clamp(this.s, 0, a.h.length);
  }

  _changed() { this.app.bus.emit('xsection-settings'); }

  // ---- public controls -----------------------------------------------------------------------------
  show(on = true) {
    this.open = !!on;
    if (this.open) {
      this._validateAlignment();
      if (this.settings.follow && this.app.drive.active && this.app.drive.state) this._onDrive(this.app.drive.state, true);
      this.cutNow();
    } else {
      this.result = null;
      this.app.alignView.clearTool('xsection');
      this._setClip(false);
      if (this.app.tool?.name === 'xsection-pick') this.app.setTool(null);
      this.app.bus.emit('xsection', null);
    }
    this.app.bus.emit('xsection-open', this.open);
  }

  toggle() { this.show(!this.open); }

  setAlignment(id) {
    if (!this.app.alignmentById(id)) return;
    if (id !== this.alignmentId) {
      // keep the station when the new alignment has it, else start near its beginning
      const sta = this.result?.sta;
      this.alignmentId = id;
      const h = this.alignment.h;
      const s = Number.isFinite(sta) ? h.distanceAt(sta) : NaN;
      this.s = s >= 0 && s <= h.length ? s : 0;
    }
    this.settings.follow = false;
    this._changed();
    this.requestCut();
  }

  /** Distance along the alignment (0..length). Manual moves stop following the drive. */
  setS(s, { manual = true } = {}) {
    const a = this.alignment;
    if (!a) return;
    this.s = clamp(s, 0, a.h.length);
    if (manual && this.settings.follow && this.app.drive.active) { this.settings.follow = false; this._changed(); }
    this.requestCut();
  }

  /** Display station (with station equations). */
  setStation(sta) { const a = this.alignment; if (a && Number.isFinite(sta)) this.setS(a.h.distanceAt(sta)); }

  /** Step to the next/previous multiple of the step (mult steps at once). */
  step(dir, mult = 1) {
    const a = this.alignment;
    if (!a) return;
    const h = a.h, st = this.settings.step * mult;
    const sta = h.stationAt(this.s);
    let next = steppedStation(sta, st, dir);
    let s = h.distanceAt(next);
    if (!(Math.abs(s - this.s) > 1e-6)) s = this.s + dir * st; // station equations can map back to the same spot
    if (s < 0) s = 0; else if (s > h.length) s = h.length;
    this.setS(s);
  }

  set(patch) {
    Object.assign(this.settings, patch);
    if ('width' in patch) this.settings.width = clamp(+this.settings.width || this.D.width, 1, 5000);
    if ('step' in patch) this.settings.step = Math.max(0.01, +this.settings.step || this.D.step);
    if ('follow' in patch && patch.follow && this.app.drive.active) this._onDrive(this.app.drive.state, true);
    if ('cutaway' in patch) this._setClip(this.settings.cutaway);
    this._changed();
    if ('width' in patch || 'plane' in patch || 'cutaway' in patch) this.requestCut();
    else this.app.bus.emit('xsection', this.result);
  }

  /** Let the user click the model or an alignment to place the section. */
  pickIn3D() {
    const app = this.app;
    if (!this.open) this.show(true);
    app.setTool({
      name: 'xsection-pick',
      hint: 'Click the model or an alignment to put the cross section there. Esc to cancel.',
      click: ({ hit, ndc }) => {
        let w = hit ? app.coords.fromScene(hit.point) : null;
        if (!w) { const ap = app.pickAlignmentPoint(ndc, 20); if (ap) w = [ap.E, ap.N, ap.Z]; }
        if (!w) return;
        const so = stationOffset(app, w[0], w[1], w[2]);
        if (!so) return;
        this.alignmentId = so.alignment.id;
        this.s = clamp(so.s, 0, so.alignment.h.length);
        this.settings.follow = false;
        app.setTool(null);
        this._changed();
        this.cutNow();
      },
      cancel: () => {},
    });
  }

  /** Fly the camera to look at the section face on, looking ahead on station (LT on the left). */
  lookAtSection() {
    const r = this.result, app = this.app;
    if (!r) return;
    if (app.drive.active) app.drive.stop();
    const F = r.F, c = app.coords, cam = app.viewer.camera;
    const zc = Number.isFinite(r.pgl) ? r.pgl : Number.isFinite(r.zMin) ? (r.zMin + r.zMax) / 2 : c.Z0;
    const fovV = (cam.fov * Math.PI) / 180, fovH = 2 * Math.atan(Math.tan(fovV / 2) * cam.aspect);
    const dist = (r.width / Math.tan(Math.min(fovV, fovH) / 2)) * 1.08;
    // the section sheet covers the bottom of the view: aim lower so the section sits in the middle of what is left
    const vp = app.shell.viewport, box = vp.getBoundingClientRect();
    let top = box.bottom;
    for (const el of vp.querySelectorAll('#xsection.show, #drivebar.show')) top = Math.min(top, el.getBoundingClientRect().top);
    const frac = Math.min(0.7, Math.max(0, (box.bottom - top) / Math.max(1, box.height)));
    const zt = zc - frac * dist * Math.tan(fovV / 2); // the camera stays at road level and looks down a little
    const target = c.toScene(F.E, F.N, zt);
    const pos = c.toScene(F.E - F.tx * dist, F.N - F.ty * dist, zc + dist * 0.06);
    app.rig.flyTo(pos, target, 0.9);
  }

  // ---- following the drive -------------------------------------------------------------------------
  _onDrive(st, now = false) {
    if (!this.open || !this.settings.follow || !st || !this.app.drive.active || st.conn) return;
    const a = this.app.alignmentById(st.alignmentId);
    if (!a || !Number.isFinite(st.sta)) return;
    const changedAlignment = a.id !== this.alignmentId;
    this.alignmentId = a.id;
    this.s = clamp(a.h.distanceAt(st.sta), 0, a.h.length);
    if (changedAlignment) this._changed();
    const t = performance.now();
    clearTimeout(this._followTimer);
    if (!now && this.app.drive.playing && t - this._lastFollow < 120) {
      this._followTimer = setTimeout(() => this.requestCut(), 130); // trailing update when the drive stops
      return;
    }
    this._lastFollow = t;
    this.requestCut();
  }

  // ---- cutting ---------------------------------------------------------------------------------------
  requestCut() {
    if (!this.open || this._pending) return;
    this._pending = true;
    setTimeout(() => this.cutNow(), 16); // a timer, not an animation frame: those stop while the page is in the background
  }

  cutNow() {
    this._pending = false;
    const app = this.app, a = this.alignment;
    if (!this.open) return null;
    if (!a || !app.coords.has()) {
      this.result = null;
      app.alignView.clearTool('xsection');
      this._setClip(false);
      app.bus.emit('xsection', null);
      return null;
    }
    const t0 = performance.now();
    const h = a.h;
    this.s = clamp(this.s, 0, h.length);
    const F = sectionFrame(h, this.s);
    const prof = app.profileOf(a);
    const pgl = prof ? prof.elevationAt(h.internalStation(this.s)) : NaN;
    const W = this.settings.width;
    const origin = app.coords.origin;
    const classes = app.materials.classes;
    const groups = new Map();
    let triangles = 0;
    for (const mesh of app.viewer.pickables) {
      const layer = mesh.userData.layer, tile = mesh.userData.tile;
      if (!layer || !tile || !layer.visible) continue;
      const g = mesh.geometry, bb = g.boundingBox;
      const A = sectionAffine(mesh.matrixWorld.elements, origin, F);
      if (!bb || !boxTouchesSection(A, [bb.min.x, bb.min.y, bb.min.z, bb.max.x, bb.max.y, bb.max.z], W)) continue;
      const pos = g.getAttribute('position').array, idx = g.index.array, cls = g.getAttribute('classId').array;
      triangles += sliceMesh(pos, idx, A, W, (ti) => {
        const v = idx[3 * ti], c = cls[v];
        if (c === HIDDEN_CLASS_ID || c >= classes.length || classes[c].visible === false) return null;
        const p = pieceForVertex(tile, v);
        return p ? p.el : null;
      }, (el, u1, z1, u2, z2) => {
        let gr = groups.get(el);
        if (!gr) { gr = { el, layer, segs: [] }; groups.set(el, gr); }
        gr.segs.push(u1, z1, u2, z2);
      });
    }
    const list = [];
    let zMin = Infinity, zMax = -Infinity;
    for (const gr of groups.values()) {
      const c = classes[gr.el.cls] || {};
      const short = shortMaterialName(gr.el.material);
      const own = String(gr.el.name || '').trim();
      list.push({
        // FBX element names are mostly generic ("Mesh"), so the material says more
        name: own && !GENERIC_NAME.test(own) && own !== gr.el.material ? `${short} · ${own}` : short, material: short,
        cls: c.key || 'other', clsName: c.name || 'Other', color: c.color || '#ffffff', layerName: gr.layer.name, segs: gr.segs,
      });
      for (let i = 1; i < gr.segs.length; i += 2) { const z = gr.segs[i]; if (z < zMin) zMin = z; if (z > zMax) zMax = z; }
    }
    const pieces = analyzeSection(list, this.D);
    this.result = {
      alignmentId: a.id, alignmentName: a.name, s: this.s, sta: F.sta, F, pgl, width: W,
      groups: list, pieces, zMin, zMax, triangles, ms: performance.now() - t0,
      desc: h.describeAt(this.s, app.units) + (prof ? ' · ' + prof.describeAt(h.internalStation(this.s)) : ''),
      grade: prof ? prof.gradeAt(h.internalStation(this.s)) : NaN,
    };
    this._draw3D();
    app.bus.emit('xsection', this.result);
    return this.result;
  }

  // ---- 3D overlay ------------------------------------------------------------------------------------
  _draw3D() {
    const app = this.app, av = app.alignView, r = this.result;
    av.clearTool('xsection');
    if (!this.open || !r) { this._setClip(false); return; }
    const c = app.coords, F = r.F, W = r.width;
    const g = new THREE.Group();
    g.name = 'xsection';
    const toScene = (u, z) => { const [e, n] = sectionPoint(F, u); return c.toScene(e, n, z); };
    const pos = [];
    for (const gr of r.groups) {
      const S = gr.segs;
      for (let i = 0; i < S.length; i += 4) {
        const p = toScene(S[i], S[i + 1]), q = toScene(S[i + 2], S[i + 3]);
        pos.push(p.x, p.y, p.z, q.x, q.y, q.z);
      }
    }
    if (pos.length) {
      const geo = new LineSegmentsGeometry();
      geo.setPositions(pos);
      const line = new LineSegments2(geo, new LineMaterial({ color: CUT_COLOR, linewidth: 3, worldUnits: false }));
      line.renderOrder = 3;
      line.frustumCulled = false;
      const ghost = new LineSegments2(geo, new LineMaterial({ color: CUT_COLOR, linewidth: 1.5, transparent: true, opacity: 0.45, depthTest: false, worldUnits: false }));
      ghost.renderOrder = 11;
      ghost.frustumCulled = false;
      g.add(line, ghost);
    }
    // the section plane: a see-through rectangle from below the lowest cut to above the highest
    const zRef = Number.isFinite(r.pgl) ? r.pgl : Number.isFinite(r.zMin) ? (r.zMin + r.zMax) / 2 : c.Z0;
    const lo = Math.min(Number.isFinite(r.zMin) ? r.zMin : zRef, zRef) - W * 0.08;
    const hi = Math.max(Number.isFinite(r.zMax) ? r.zMax : zRef, zRef) + W * 0.12;
    if (this.settings.plane) {
      const corners = [toScene(-W, lo), toScene(W, lo), toScene(W, hi), toScene(-W, hi)];
      const pg = new THREE.BufferGeometry().setFromPoints(corners);
      pg.setIndex([0, 1, 2, 0, 2, 3]);
      const plane = new THREE.Mesh(pg, new THREE.MeshBasicMaterial({ color: CUT_COLOR, transparent: true, opacity: 0.09, side: THREE.DoubleSide, depthWrite: false }));
      plane.renderOrder = 4;
      g.add(plane, makeLine([...corners, corners[0]], { color: CUT_COLOR, width: 1.5, opacity: 0.6 }));
      // centerline tick
      g.add(makeLine([toScene(0, lo), toScene(0, hi)], { color: CUT_COLOR, width: 1, opacity: 0.45, dashed: true }));
    }
    const div = document.createElement('div');
    div.className = 'cv-label cv-label-xs';
    div.textContent = `${fmtStation(r.sta, app.units)} · ${r.alignmentName}`;
    const lb = new CSS2DObject(div);
    lb.center.set(0.5, 1.1);
    lb.position.copy(toScene(0, hi));
    g.add(lb);
    av.toolGroup.add(g);
    av._fixResolution(g);
    this._setClip(this.settings.cutaway);
    app.viewer.invalidate();
  }

  _setClip(on) {
    const want = !!(on && this.open && this.result);
    if (want === this._clipOn) return;
    this._clipOn = want;
    this._clipSide = 0;
    const v = this.app.viewer, m = this.app.materials;
    v.renderer.localClippingEnabled = want;
    for (const mat of [m.material, m.depthMaterial]) {
      if (!mat) continue;
      mat.clippingPlanes = want ? [this.clipPlane] : null;
      mat.needsUpdate = true;
    }
    v.env.shadowsDirty();
    v.invalidate();
  }

  /** Cutaway hides the side of the section the camera is on, so the cut face is in view. */
  _updateClip(cam) {
    if (!this._clipOn || !this.result) return;
    const F = this.result.F, c = this.app.coords;
    const p0 = c.toScene(F.E, F.N, c.Z0);
    const n = new THREE.Vector3(F.tx, 0, -F.ty);
    const side = n.dot(cam.position.clone().sub(p0)) >= 0 ? 1 : -1;
    if (side > 0) n.negate();
    this.clipPlane.setFromNormalAndCoplanarPoint(n, p0);
    if (side !== this._clipSide) { this._clipSide = side; this.app.viewer.env.shadowsDirty(); }
  }

  toJSON() {
    return { open: this.open, alignmentId: this.alignmentId, s: this.s, units: this.units, settings: { ...this.settings } };
  }

  fromJSON(j) {
    if (!j) return;
    if (j.settings) Object.assign(this.settings, j.settings);
    if (j.units) this.units = j.units;
    this.D = isImperial(this.units) ? XS_DEFAULTS_US : XS_DEFAULTS_SI;
    if (j.alignmentId && this.app.alignmentById(j.alignmentId)) { this.alignmentId = j.alignmentId; this.s = +j.s || 0; }
    this._changed();
    this.show(!!j.open);
  }
}
