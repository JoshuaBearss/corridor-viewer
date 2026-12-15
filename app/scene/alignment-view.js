// 3D display of alignments (with station labels), the active route, the vehicle and tool overlays.

import * as THREE from 'three';
import { Line2 } from 'three/addons/lines/Line2.js';
import { LineGeometry } from 'three/addons/lines/LineGeometry.js';
import { LineMaterial } from 'three/addons/lines/LineMaterial.js';
import { CSS2DObject } from 'three/addons/renderers/CSS2DRenderer.js';
import { fmtStation, isImperial } from '../core/units.js';
import { makeVehicleMarker } from '../drive/drive.js';

const LIFT = 0.6; // draw lines slightly above the surface

let DOT_TEX = null;
/** White disc with a dark rim, tinted per marker. */
function dotTexture() {
  if (DOT_TEX) return DOT_TEX;
  const c = document.createElement('canvas');
  c.width = c.height = 64;
  const g = c.getContext('2d');
  g.beginPath(); g.arc(32, 32, 27, 0, Math.PI * 2);
  g.fillStyle = '#fff'; g.fill();
  g.lineWidth = 6; g.strokeStyle = 'rgba(0,0,0,0.6)'; g.stroke();
  DOT_TEX = new THREE.CanvasTexture(c);
  DOT_TEX.colorSpace = THREE.SRGBColorSpace;
  return DOT_TEX;
}

export function makeLine(points, { color = 0xffffff, width = 3, opacity = 1, depthTest = true, dashed = false, vertexColors = null } = {}) {
  const geo = new LineGeometry();
  const flat = [];
  for (const p of points) flat.push(p.x, p.y, p.z);
  geo.setPositions(flat);
  if (vertexColors) geo.setColors(vertexColors);
  const mat = new LineMaterial({
    color: vertexColors ? 0xffffff : color, linewidth: width, transparent: opacity < 1, opacity, depthTest,
    dashed, dashSize: 6, gapSize: 4, vertexColors: !!vertexColors, worldUnits: false,
  });
  const line = new Line2(geo, mat);
  if (dashed) line.computeLineDistances();
  line.renderOrder = depthTest ? 2 : 10;
  line.frustumCulled = false;
  return line;
}

function label(text, cls) {
  const div = document.createElement('div');
  div.className = 'cv-label ' + (cls || '');
  div.textContent = text;
  const o = new CSS2DObject(div);
  o.center.set(0.5, 1.2);
  return o;
}

export class AlignmentView {
  constructor(viewer, coords, bus) {
    this.viewer = viewer;
    this.coords = coords;
    this.bus = bus;
    this.group = new THREE.Group();
    this.group.name = 'alignments';
    this.toolGroup = new THREE.Group();
    this.toolGroup.name = 'tools';
    viewer.overlays.add(this.group, this.toolGroup);
    this.items = new Map(); // alignment id -> { group, lines, labels }
    this.routeLine = null;
    this.vehicle = null;
    this.labelDistance = 2500;
    bus.on('resize', ({ w, h }) => this._setResolution(w, h));
    bus.on('before-render', (cam) => this._updateLabels(cam));
  }

  _setResolution(w, h) {
    const res = new THREE.Vector2(w, h);
    this.viewer.scene.traverse((o) => { if (o.material && o.material.isLineMaterial) o.material.resolution.copy(res); });
  }

  _fixResolution(obj) {
    const c = this.viewer.renderer.domElement;
    const res = new THREE.Vector2(c.clientWidth || 1, c.clientHeight || 1);
    obj.traverse((o) => { if (o.material && o.material.isLineMaterial) o.material.resolution.copy(res); });
  }

  /**
   * (Re)draw an alignment.
   * @param {object} a  { id, name, h, profile (VerticalProfile|null), color, visible }
   * @param {function} zFn  (E, N) -> elevation fallback when there is no profile
   * @param {string} units
   */
  setAlignment(a, zFn, units) {
    this.removeAlignment(a.id);
    if (!this.coords.has()) return;
    const g = new THREE.Group();
    g.name = 'alignment:' + a.name;
    const h = a.h, prof = a.profile && a.profile.valid ? a.profile : null;
    const len = h.length;
    const step = Math.max(2, Math.min(20, len / 1500));
    const pts = [];
    const o = {};
    const n = Math.max(2, Math.ceil(len / step) + 1);
    let lastZ = NaN;
    for (let i = 0; i < n; i++) {
      const s = (len * i) / (n - 1);
      h.evaluate(s, o);
      let z = prof ? prof.elevationAt(h.internalStation(s)) : NaN;
      if (!Number.isFinite(z) && zFn) z = zFn(o.x, o.y, lastZ);
      if (!Number.isFinite(z)) z = Number.isFinite(lastZ) ? lastZ : this.coords.Z0;
      lastZ = z;
      pts.push(this.coords.toScene(o.x, o.y, z + LIFT));
    }
    const col = new THREE.Color(a.color || '#ffd54a');
    const main = makeLine(pts, { color: col, width: 3 });
    const ghost = makeLine(pts, { color: col, width: 2, opacity: 0.28, depthTest: false });
    g.add(main, ghost);
    // station labels
    const imp = isImperial(units);
    const major = imp ? (len > 12000 ? 1000 : 500) : (len > 4000 ? 500 : 200);
    const labels = [];
    const first = Math.ceil(h.staStart / major) * major;
    for (let sta = first; sta <= h.staEnd + 1e-6; sta += major) {
      const s = h.distanceAt(sta);
      if (!(s >= 0 && s <= len)) continue;
      h.evaluate(s, o);
      let z = prof ? prof.elevationAt(h.internalStation(s)) : NaN;
      if (!Number.isFinite(z)) {
        const i = Math.round((s / len) * (n - 1));
        z = this.coords.fromScene(pts[Math.min(n - 1, Math.max(0, i))])[2] - LIFT;
      }
      const p = this.coords.toScene(o.x, o.y, z + LIFT);
      const lb = label(fmtStation(sta, units, 0), 'cv-label-sta');
      lb.position.copy(p);
      g.add(lb);
      labels.push(lb);
      // tick
      const nx = Math.sin(o.theta), ny = -Math.cos(o.theta);
      const t = imp ? 8 : 2.5;
      const a1 = this.coords.toScene(o.x + nx * t, o.y + ny * t, z + LIFT), a2 = this.coords.toScene(o.x - nx * t, o.y - ny * t, z + LIFT);
      g.add(makeLine([a1, a2], { color: col, width: 2 }));
    }
    // name label a little way in, so it doesn't sit on top of the first station label
    const nameLabel = label(a.name, 'cv-label-name');
    nameLabel.position.copy(pts[Math.min(pts.length - 1, Math.round((pts.length - 1) * Math.min(0.5, 150 / Math.max(1, len))))]);
    nameLabel.userData.always = true;
    g.add(nameLabel);
    g.visible = a.visible !== false;
    this._fixResolution(g);
    this.group.add(g);
    this.items.set(a.id, { group: g, labels, points: pts });
    this.viewer.invalidate();
  }

  removeAlignment(id) {
    const it = this.items.get(id);
    if (!it) return;
    this._disposeGroup(it.group);
    this.group.remove(it.group);
    this.items.delete(id);
    this.viewer.invalidate();
  }

  setVisible(id, v) {
    const it = this.items.get(id);
    if (it) { it.group.visible = v; this.viewer.invalidate(); }
  }

  _disposeGroup(g) {
    g.traverse((o) => {
      if (o.isCSS2DObject && o.element) o.element.remove();
      if (!o.isSprite) o.geometry?.dispose?.(); // sprites share one geometry
      o.material?.dispose?.();
    });
  }

  /**
   * Show station/name labels within range, then declutter on screen: nearest labels win and any label that
   * would overlap one already placed is hidden (many alignments otherwise pile labels up on the horizon).
   */
  _updateLabels(cam) {
    const p = cam.position;
    const el = this.viewer.renderer.domElement;
    const W = el.clientWidth || 1, H = el.clientHeight || 1;
    const v = new THREE.Vector3();
    const cand = [];
    for (const it of this.items.values()) {
      if (!it.group.visible) continue;
      for (const lb of it.group.children) {
        if (!lb.isCSS2DObject || !lb.element?.classList.contains('cv-label-sta') && !lb.userData.always) continue;
        lb.getWorldPosition(v);
        const d = v.distanceTo(p);
        lb.visible = false;
        if (!lb.userData.always && d >= this.labelDistance) continue;
        v.project(cam);
        if (v.z > 1 || v.z < -1 || Math.abs(v.x) > 1.1 || Math.abs(v.y) > 1.1) continue;
        cand.push({ lb, d, x: (v.x * 0.5 + 0.5) * W, y: (-v.y * 0.5 + 0.5) * H });
      }
    }
    cand.sort((a, b) => a.d - b.d);
    const placed = [];
    for (const c of cand) {
      const w = (c.lb.element.textContent.length * 7 + 14) / 2, h = 11;
      const hit = placed.some((q) => Math.abs(q.x - c.x) < q.w + w && Math.abs(q.y - c.y) < q.h + h);
      if (hit) continue;
      placed.push({ x: c.x, y: c.y, w, h });
      c.lb.visible = true;
    }
  }

  /** Highlight the active drive route. */
  setRoute(route) {
    if (this.routeLine) { this._disposeGroup(this.routeLine); this.group.remove(this.routeLine); this.routeLine = null; }
    if (!route || !this.coords.has()) return;
    const pts = [];
    const stride = Math.max(1, Math.floor(route.n / 3000));
    for (let i = 0; i < route.n; i += stride) {
      const z = Number.isFinite(route.z[i]) ? route.z[i] : this.coords.Z0;
      pts.push(this.coords.toScene(route.x[i], route.y[i], z + LIFT * 1.5));
    }
    if (pts.length < 2) return;
    const g = new THREE.Group();
    g.add(makeLine(pts, { color: 0x38bdf8, width: 4, opacity: 0.9 }));
    this._fixResolution(g);
    this.routeLine = g;
    this.group.add(g);
    this.viewer.invalidate();
  }

  /** Show/position the vehicle marker. pose: { E, N, zBase, heading } */
  setVehicle(pose, units, visible) {
    if (!this.vehicle) {
      this.vehicle = makeVehicleMarker(units);
      this.viewer.overlays.add(this.vehicle);
    }
    this.vehicle.visible = !!(visible && pose);
    if (!pose || !visible) return;
    this.vehicle.position.copy(this.coords.toScene(pose.E, pose.N, pose.zBase));
    this.vehicle.rotation.set(0, pose.heading, 0);
  }

  // ---- tool overlays -----------------------------------------------------------------------------
  clearTool(name) {
    for (const o of [...this.toolGroup.children]) {
      if (!name || o.name === name) { this._disposeGroup(o); this.toolGroup.remove(o); }
    }
    this.viewer.invalidate();
  }

  addToolLine(name, points, opts = {}) {
    const g = new THREE.Group();
    g.name = name;
    g.add(makeLine(points, opts));
    if (opts.ghost !== false) g.add(makeLine(points, { ...opts, width: Math.max(1, (opts.width || 3) - 1), opacity: 0.3, depthTest: false }));
    this._fixResolution(g);
    this.toolGroup.add(g);
    this.viewer.invalidate();
    return g;
  }

  addToolPoint(name, p, { color = 0xff5252, size = 1.2, text = '' } = {}) {
    const g = new THREE.Group();
    g.name = name;
    // fixed on-screen size (about 10 px per unit of `size`), drawn on top
    const m = new THREE.Sprite(new THREE.SpriteMaterial({ map: dotTexture(), color, depthTest: false, depthWrite: false, transparent: true, sizeAttenuation: false }));
    m.scale.setScalar(0.0155 * size);
    m.renderOrder = 20;
    m.position.copy(p);
    g.add(m);
    if (text) { const lb = label(text, 'cv-label-tool'); lb.position.copy(p); g.add(lb); }
    this.toolGroup.add(g);
    this.viewer.invalidate();
    return g;
  }

  addToolLabel(name, p, text, cls = 'cv-label-tool') {
    const g = new THREE.Group();
    g.name = name;
    const lb = label(text, cls);
    lb.position.copy(p);
    g.add(lb);
    this.toolGroup.add(g);
    this.viewer.invalidate();
    return g;
  }
}
