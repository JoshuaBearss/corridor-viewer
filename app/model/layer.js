// A loaded 3D model: its elements, placement (axes, units, registration) and display tiles.

import * as THREE from 'three';
import { unitScale } from '../core/units.js';
import { buildTiles, setElementClassId, pieceForVertex } from './tiles.js';
import { classifyElement, shortMaterialName, HIDDEN_CLASS_ID } from './classes.js';

export const UP_AXES = [
  { key: 'z', label: 'Z up (MicroStation / ORD / Civil 3D)' },
  { key: 'y', label: 'Y up, north = -Z (glTF / InfraWorks)' },
  { key: 'y-north', label: 'Y up, north = +Z' },
];

const DETAIL_CLASSES = new Set(['stripeWhite', 'stripeYellow', 'signs', 'steel']);

export class ModelLayer {
  constructor({ id, name, fileName, format, origin, elements, header, source }) {
    this.id = id;
    this.name = name;
    this.fileName = fileName;
    this.format = format;
    this.origin = origin; // model file coordinates of local (0,0,0), double precision
    this.elements = elements;
    this.header = header || {};
    this.source = source || null; // { file: Blob, companions: [{name, blob}] } for packaging
    this.placement = { upAxis: 'z', units: 'usft', rotationDeg: 0, scale: 1, tE: 0, tN: 0, tZ: 0, mirror: false };
    this.materialOverrides = {}; // material name -> class key
    this.elementOverrides = {}; // element index -> class key
    this.visible = true;
    this.root = new THREE.Group();
    this.root.name = 'model:' + name;
    this.root.matrixAutoUpdate = false;
    this.tiles = [];
    this.meshes = [];
    this.stats = {};
    this.ctx = { origin: [0, 0, 0], units: 'usft' };
    this.lodDistance = 2500;
  }

  get vAxis() { return this.placement.upAxis === 'z' ? 2 : 1; }
  get planAxes() { return this.placement.upAxis === 'z' ? [0, 1] : [0, 2]; }

  /** Factor from model units to project units. */
  get k() {
    const u = this.placement.units;
    return (u === 'same' ? 1 : unitScale(u, this.ctx.units)) * 1;
  }

  /**
   * Axis map from model file coordinates to [E, N, Z] (rows). `mirror` (placement.mirror) flips north for
   * exports whose plan is mirrored; three.js flips the triangle winding itself for a negative determinant.
   */
  axisRows(mirror = !!this.placement.mirror) {
    let A;
    switch (this.placement.upAxis) {
      case 'y': A = [[1, 0, 0], [0, 0, -1], [0, 1, 0]]; break;
      case 'y-north': A = [[1, 0, 0], [0, 0, 1], [0, 1, 0]]; break;
      default: A = [[1, 0, 0], [0, 1, 0], [0, 0, 1]];
    }
    if (mirror) A[1] = A[1].map((v) => -v);
    return A;
  }

  /** Local (rebased) model coordinates -> model [E,N,Z] in project units, before registration. */
  localToModel(p) {
    const A = this.axisRows(), k = this.k;
    const f = [p[0] + this.origin[0], p[1] + this.origin[1], p[2] + this.origin[2]];
    return [k * (A[0][0] * f[0] + A[0][1] * f[1] + A[0][2] * f[2]), k * (A[1][0] * f[0] + A[1][1] * f[1] + A[1][2] * f[2]), k * (A[2][0] * f[0] + A[2][1] * f[1] + A[2][2] * f[2])];
  }

  modelToWorld(m) {
    const pl = this.placement, r = (pl.rotationDeg * Math.PI) / 180, s = pl.scale || 1;
    const c = Math.cos(r) * s, sn = Math.sin(r) * s;
    return [c * m[0] - sn * m[1] + pl.tE, sn * m[0] + c * m[1] + pl.tN, s * m[2] + pl.tZ];
  }

  worldToModel(w) {
    const pl = this.placement, r = (pl.rotationDeg * Math.PI) / 180, s = pl.scale || 1;
    const x = w[0] - pl.tE, y = w[1] - pl.tN;
    const c = Math.cos(-r) / s, sn = Math.sin(-r) / s;
    return [c * x - sn * y, sn * x + c * y, (w[2] - pl.tZ) / s];
  }

  localToWorld(p) { return this.modelToWorld(this.localToModel(p)); }

  /** World [E,N,Z] -> scene coordinates. */
  static worldToScene(w, origin) { return [w[0] - origin[0], w[2] - origin[2], -(w[1] - origin[1])]; }

  /** Recompute the root matrix (local -> scene). ctx: { origin:[E0,N0,Z0], units } */
  updateMatrix(ctx) {
    if (ctx) this.ctx = ctx;
    const A = this.axisRows(), k = this.k, pl = this.placement;
    const r = (pl.rotationDeg * Math.PI) / 180, s = pl.scale || 1;
    const c = Math.cos(r), sn = Math.sin(r);
    const R = [[c, -sn, 0], [sn, c, 0], [0, 0, 1]];
    const S = [[1, 0, 0], [0, 0, 1], [0, -1, 0]]; // ENZ -> scene xyz
    const mul = (X, Y) => X.map((row) => [0, 1, 2].map((j) => row[0] * Y[0][j] + row[1] * Y[1][j] + row[2] * Y[2][j]));
    const L = mul(S, mul(R, A)).map((row) => row.map((v) => v * k * s));
    // translation: S * (R*k*s*A*origin + t - W0)
    const o = this.origin;
    const RA = mul(R, A).map((row) => row.map((v) => v * k * s));
    const w = [0, 1, 2].map((i) => RA[i][0] * o[0] + RA[i][1] * o[1] + RA[i][2] * o[2]);
    const W0 = this.ctx.origin;
    const tw = [w[0] + pl.tE - W0[0], w[1] + pl.tN - W0[1], w[2] + pl.tZ - W0[2]];
    const t = [tw[0], tw[2], -tw[1]];
    this.root.matrix.set(L[0][0], L[0][1], L[0][2], t[0], L[1][0], L[1][1], L[1][2], t[1], L[2][0], L[2][1], L[2][2], t[2], 0, 0, 0, 1);
    this.root.matrixWorldNeedsUpdate = true;
    this.root.updateMatrixWorld(true);
  }

  /** Model element bounding box center in model [E,N,Z] (before registration). */
  modelCenter() {
    const b = this.stats.bbox;
    if (!b) return [0, 0, 0];
    return this.localToModel([(b[0] + b[3]) / 2, (b[1] + b[4]) / 2, (b[2] + b[5]) / 2]);
  }

  /** World-space plan extents [minE, minN, maxE, maxN] (approximate: transformed bbox corners). */
  worldBounds() {
    const b = this.stats.bbox;
    if (!b) return null;
    let e0 = Infinity, n0 = Infinity, e1 = -Infinity, n1 = -Infinity, z0 = Infinity, z1 = -Infinity;
    for (const x of [b[0], b[3]]) for (const y of [b[1], b[4]]) for (const z of [b[2], b[5]]) {
      const w = this.localToWorld([x, y, z]);
      e0 = Math.min(e0, w[0]); e1 = Math.max(e1, w[0]); n0 = Math.min(n0, w[1]); n1 = Math.max(n1, w[1]); z0 = Math.min(z0, w[2]); z1 = Math.max(z1, w[2]);
    }
    return { minE: e0, minN: n0, maxE: e1, maxN: n1, minZ: z0, maxZ: z1 };
  }

  // ---------------------------------------------------------------------------------------------
  // classification & display
  // ---------------------------------------------------------------------------------------------

  classify(materials) {
    const classes = materials.classes;
    for (let i = 0; i < this.elements.length; i++) {
      const el = this.elements[i];
      const key = this.elementOverrides[i] || this.materialOverrides[el.material];
      let idx = key ? classes.findIndex((c) => c.key === key) : -1;
      if (idx < 0) idx = classifyElement(el, materials.rules, classes);
      el.cls = idx;
    }
  }

  isDetail(el, materials) {
    const c = materials.classes[el.cls];
    if (c && DETAIL_CLASSES.has(c.key)) return true;
    const b = el.bbox;
    return Math.hypot(b[3] - b[0], b[4] - b[1], b[5] - b[2]) * this.k < 25;
  }

  buildDisplay(materials) {
    this.disposeDisplay();
    for (const el of this.elements) el.pieces = [];
    const b = this.stats.bbox;
    const [ia, ib] = this.planAxes;
    const ext = Math.max(b[3 + ia] - b[ia], b[3 + ib] - b[ib]);
    const tileSize = Math.max(ext / 8, 120 / Math.max(this.k, 1e-6));
    this.tiles = buildTiles(this.elements, {
      planAxes: this.planAxes,
      tileSize,
      isDetail: (el) => this.isDetail(el, materials),
      classOf: (el) => el.cls,
    });
    for (const tile of this.tiles) {
      const mesh = new THREE.Mesh(tile.geometry, materials.material);
      mesh.customDepthMaterial = materials.depthMaterial;
      mesh.castShadow = true;
      mesh.receiveShadow = true;
      mesh.matrixAutoUpdate = false;
      mesh.userData.tile = tile;
      mesh.userData.layer = this;
      tile.mesh = mesh;
      this.meshes.push(mesh);
      this.root.add(mesh);
    }
    this.stats.tiles = this.tiles.length;
    this.stats.drawTriangles = this.tiles.reduce((s, t) => s + t.triangles, 0);
    this.root.updateMatrixWorld(true);
  }

  disposeDisplay() {
    for (const m of this.meshes) {
      this.root.remove(m);
      m.geometry.disposeBoundsTree?.();
      m.geometry.dispose();
    }
    this.meshes = [];
    this.tiles = [];
  }

  /** Re-write class ids into the tiles after reclassification (no geometry rebuild). */
  refreshClassIds() {
    for (const el of this.elements) {
      if (!el.pieces) continue;
      setElementClassId(el, el.hidden ? HIDDEN_CLASS_ID : el.cls);
    }
  }

  setElementClass(index, classKey, materials) {
    const el = this.elements[index];
    if (!el) return;
    if (classKey) this.elementOverrides[index] = classKey; else delete this.elementOverrides[index];
    this.classify(materials);
    setElementClassId(el, el.hidden ? HIDDEN_CLASS_ID : el.cls);
  }

  setMaterialClass(materialName, classKey, materials) {
    if (classKey) this.materialOverrides[materialName] = classKey; else delete this.materialOverrides[materialName];
    this.classify(materials);
    this.refreshClassIds();
  }

  setElementHidden(index, hidden) {
    const el = this.elements[index];
    if (!el) return;
    el.hidden = !!hidden;
    setElementClassId(el, el.hidden ? HIDDEN_CLASS_ID : el.cls);
  }

  /** Distance-based detail LOD: far tiles draw only their major (non-detail) part. */
  updateLOD(cameraPos) {
    const v = new THREE.Vector3();
    for (const tile of this.tiles) {
      const s = tile.geometry.boundingSphere;
      v.copy(s.center).applyMatrix4(this.root.matrixWorld);
      const d = Math.max(0, v.distanceTo(cameraPos) - s.radius * this.k);
      const count = d > this.lodDistance ? tile.majorCount : tile.indexCount;
      if (tile.geometry.drawRange.count !== count) tile.geometry.setDrawRange(0, count);
    }
  }

  /** Material groups for the UI: name -> { name, short, count, triangles, cls }. */
  materialGroups() {
    const map = new Map();
    this.elements.forEach((el, i) => {
      if (el.excluded) return;
      let g = map.get(el.material);
      if (!g) { g = { name: el.material, short: shortMaterialName(el.material), count: 0, triangles: 0, cls: el.cls, mixed: false, indices: [], color: el.color, texture: el.texture }; map.set(el.material, g); }
      g.count++;
      g.triangles += el.indices.length / 3;
      if (g.cls !== el.cls) g.mixed = true;
      g.indices.push(i);
    });
    return [...map.values()].sort((a, b) => b.triangles - a.triangles);
  }

  /** Resolve a raycast hit on one of this layer's meshes to an element index. */
  elementFromHit(hit) {
    const tile = hit.object?.userData?.tile;
    if (!tile || !hit.face) return -1;
    const p = pieceForVertex(tile, hit.face.a);
    return p ? this.elements.indexOf(p.el) : -1;
  }

  /** True if the vertex's class is currently visible (used to skip hidden hits). */
  hitVisible(hit, materials) {
    const tile = hit.object?.userData?.tile;
    if (!tile || !hit.face) return false;
    const c = tile.geometry.getAttribute('classId').array[hit.face.a];
    if (c >= materials.classes.length || c === HIDDEN_CLASS_ID) return false;
    return materials.classes[c].visible !== false;
  }

  /** Geometry with only one element's triangles (for selection highlight). */
  elementGeometry(index) {
    const el = this.elements[index];
    if (!el?.pieces?.length) return null;
    let n = 0;
    for (const p of el.pieces) n += p.iCount;
    const pos = new Float32Array(n * 3);
    let o = 0;
    for (const p of el.pieces) {
      const g = p.tile.geometry, P = g.getAttribute('position').array, I = g.index.array;
      for (let i = p.iStart; i < p.iStart + p.iCount; i++) { const v = 3 * I[i]; pos[o++] = P[v]; pos[o++] = P[v + 1]; pos[o++] = P[v + 2]; }
    }
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.BufferAttribute(pos, 3));
    g.computeVertexNormals();
    return g;
  }

  toJSON() {
    const hidden = [];
    this.elements.forEach((el, i) => { if (el.hidden) hidden.push(i); });
    return {
      id: this.id, name: this.name, fileName: this.fileName, format: this.format,
      placement: { ...this.placement }, materialOverrides: { ...this.materialOverrides },
      elementOverrides: { ...this.elementOverrides }, hidden, visible: this.visible,
    };
  }

  applyJSON(j, materials) {
    if (!j) return;
    if (j.placement) Object.assign(this.placement, j.placement);
    this.materialOverrides = { ...(j.materialOverrides || {}) };
    this.elementOverrides = { ...(j.elementOverrides || {}) };
    for (const i of j.hidden || []) if (this.elements[i]) this.elements[i].hidden = true;
    if (j.visible === false) this.visible = false;
    if (j.name) this.name = j.name;
    this.classify(materials);
  }
}
