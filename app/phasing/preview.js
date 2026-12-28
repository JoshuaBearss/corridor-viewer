// Shows one composed phase in the viewer: the phase texture on the model materials, earthwork, temporary
// shoring, traffic devices, signs, temporary striping, equipment, crews and moving traffic.

import * as THREE from 'three';
import { modelGeometry, signTexture } from './models.js';
import { elementLevel } from './stages.js';
import { shortMaterialName } from '../model/classes.js';
import { vehicleGeometry } from '../scene/props.js';
import { isImperial, speedToUnitsPerSec } from '../core/units.js';

const STATUS_COLOR = { done: '#3fbf6a', active: '#ff9b2a', future: '#8b95a1' };
const PAINT = ['#e9eaec', '#c9ccd0', '#8b9097', '#1c1e22', '#2b2f36', '#7c1d1f', '#21406b', '#d9d4c7', '#4a5a4c'];

function sandTexture() {
  const N = 256, c = document.createElement('canvas');
  c.width = c.height = N;
  const g = c.getContext('2d'), img = g.createImageData(N, N);
  let s = 7;
  const r = () => ((s = (Math.imul(s, 1664525) + 1013904223) >>> 0) / 4294967296);
  for (let i = 0; i < N * N; i++) { const v = 200 + r() * 55; img.data[4 * i] = v; img.data[4 * i + 1] = v * 0.97; img.data[4 * i + 2] = v * 0.92; img.data[4 * i + 3] = 255; }
  g.putImageData(img, 0, 0);
  g.strokeStyle = 'rgba(70,55,40,0.18)'; g.lineWidth = 3;
  for (let k = 0; k < 10; k++) { const y = r() * N; g.beginPath(); g.moveTo(0, y); g.bezierCurveTo(N / 3, y + (r() - 0.5) * 40, (2 * N) / 3, y + (r() - 0.5) * 40, N, y); g.stroke(); }
  const t = new THREE.CanvasTexture(c);
  t.wrapS = t.wrapT = THREE.RepeatWrapping;
  t.colorSpace = THREE.SRGBColorSpace;
  t.anisotropy = 8;
  return t;
}

function sheetPileTexture() {
  const c = document.createElement('canvas');
  c.width = 64; c.height = 8;
  const g = c.getContext('2d');
  for (let x = 0; x < 64; x++) { const v = 95 + 50 * Math.abs(Math.sin((x / 64) * Math.PI * 2)); g.fillStyle = `rgb(${v},${v * 0.92},${v * 0.82})`; g.fillRect(x, 0, 1, 8); }
  const t = new THREE.CanvasTexture(c);
  t.wrapS = t.wrapT = THREE.RepeatWrapping;
  t.colorSpace = THREE.SRGBColorSpace;
  return t;
}

export class PhasingPreview {
  constructor(app) {
    this.app = app;
    this.group = new THREE.Group();
    this.group.name = 'phasing';
    app.viewer.scene.add(this.group);
    this.active = false;
    this.index = -1;
    this.cars = [];
    this.mats = {
      solid: new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.62, metalness: 0.08 }),
      earth: new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.97, map: sandTexture() }),
      wall: new THREE.MeshStandardMaterial({ color: '#9a9288', roughness: 0.55, metalness: 0.55, map: sheetPileTexture(), side: THREE.DoubleSide }),
      white: new THREE.MeshStandardMaterial({ color: '#f2f2ee', roughness: 0.5, polygonOffset: true, polygonOffsetFactor: -4, polygonOffsetUnits: -4 }),
      yellow: new THREE.MeshStandardMaterial({ color: '#e9b520', roughness: 0.5, polygonOffset: true, polygonOffsetFactor: -4, polygonOffsetUnits: -4 }),
      car: new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.32, metalness: 0.25 }),
    };
    app.viewer.frameHooks.add((dt) => this.update(dt));
    const again = () => { if (this.active) this._applyMaterials(true); };
    app.bus.on('models-changed', again);
    app.bus.on('classes-changed', again);
  }

  get ft() { return this.app.viewer.unitScale; }

  /** World (E, N, Z) to scene. */
  toScene(x, y, z, v = new THREE.Vector3()) {
    const O = this.app.coords.origin;
    return v.set(x - O[0], z - O[2], -(y - O[1]));
  }

  show(result, index) {
    const app = this.app, ph = app.phasing, phase = result.phases[index];
    if (!phase) return;
    this._clear();
    this.active = true;
    this.index = index;
    // phase texture
    const g = result.grid, O = app.coords.origin;
    this.tex?.dispose();
    this.tex = new THREE.DataTexture(phase.mask, g.nx, g.ny, THREE.RGBAFormat, THREE.UnsignedByteType);
    this.tex.magFilter = THREE.LinearFilter;
    this.tex.minFilter = THREE.LinearFilter;
    this.tex.needsUpdate = true;
    const U = app.materials.phaseUniforms;
    U.uPhaseTex.value = this.tex;
    U.uPhaseRect.value.set(g.x0 - O[0], g.y0 - O[1], 1 / (g.nx * g.cell), 1 / (g.ny * g.cell));
    U.uPhaseOn.value = 1;
    this._applyMaterials(true);
    if (app.props?.cars) app.props.cars.visible = false;
    // earthwork
    if (phase.earth) this.group.add(this._earth(phase.earth));
    for (const w of phase.walls) this.group.add(this._wall(w));
    for (const m of this._stripes(phase.stripes)) this.group.add(m);
    this._instances(phase.devices.filter((d) => !['sign', 'pcms'].includes(d.type)), (d) => d.type);
    for (const d of phase.devices.filter((q) => q.type === 'sign' || q.type === 'pcms')) this.group.add(this._sign(d));
    this._instances(phase.equipment, (d) => d.type);
    this._instances(phase.crews, (d) => 'worker', (d) => `${d.vest}/${d.hat}`);
    this._outlines(phase, ph);
    this._traffic(phase);
    app.viewer.env.shadowsDirty?.();
    app.viewer.invalidate();
  }

  hide() {
    if (!this.active) return;
    this._clear();
    this.active = false;
    this.index = -1;
    this.app.materials.phaseUniforms.uPhaseOn.value = 0;
    this._applyMaterials(false);
    if (this.app.props?.cars) this.app.props.cars.visible = true;
    this.app.viewer.env.shadowsDirty?.();
    this.app.viewer.invalidate();
  }

  _clear() {
    if (this._anim) { this._anim = false; this.app.viewer.animate(false); }
    this.cars = [];
    for (const o of [...this.group.children]) {
      this.group.remove(o);
      o.traverse?.((q) => { if (q.geometry && !q.userData.shared) q.geometry.dispose(); if (q.userData.ownMaterial) { q.material.map?.dispose(); q.material.dispose(); } });
    }
  }

  /** Swap the model meshes to the phased materials (or back), and give proposed tiles their stage levels. */
  _applyMaterials(on) {
    const app = this.app, mm = app.materials, ph = app.phasing;
    for (const m of app.models) {
      const role = on ? ph.roleOf(m) : null, pair = mm.phasedMaterials(role);
      if (role === 'proposed') this._levels(m);
      for (const mesh of m.meshes) { mesh.material = pair.material; mesh.customDepthMaterial = pair.depth; }
    }
    app.viewer.invalidate();
  }

  _levels(layer) {
    const cls = this.app.materials.classes;
    const stamp = layer.elements.map((el) => el.cls).join(',');
    if (layer._cvLevelStamp === stamp && layer.tiles.every((t) => t.geometry.getAttribute('cvLevel'))) return;
    for (const t of layer.tiles) if (!t.geometry.getAttribute('cvLevel')) t.geometry.setAttribute('cvLevel', new THREE.BufferAttribute(new Float32Array(t.geometry.getAttribute('position').count), 1));
    for (const el of layer.elements) {
      const lvl = elementLevel(shortMaterialName(el.material), cls[el.cls]?.key);
      for (const p of el.pieces || []) {
        const a = p.tile.geometry.getAttribute('cvLevel');
        a.array.fill(lvl, p.vStart, p.vStart + p.vCount);
        a.needsUpdate = true;
      }
    }
    layer._cvLevelStamp = stamp;
  }

  _earth(e) {
    const n = e.positions.length / 3, pos = new Float32Array(n * 3), uv = new Float32Array(n * 2), v = new THREE.Vector3(), ft = this.ft;
    for (let i = 0; i < n; i++) {
      this.toScene(e.positions[3 * i], e.positions[3 * i + 1], e.positions[3 * i + 2], v);
      pos[3 * i] = v.x; pos[3 * i + 1] = v.y; pos[3 * i + 2] = v.z;
      uv[2 * i] = e.positions[3 * i] / (7 * ft); uv[2 * i + 1] = e.positions[3 * i + 1] / (7 * ft);
    }
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.BufferAttribute(pos, 3));
    g.setAttribute('color', new THREE.BufferAttribute(e.colors, 3));
    g.setAttribute('uv', new THREE.BufferAttribute(uv, 2));
    g.setIndex(new THREE.BufferAttribute(e.indices, 1));
    g.computeVertexNormals();
    const mesh = new THREE.Mesh(g, this.mats.earth);
    mesh.receiveShadow = mesh.castShadow = true;
    mesh.name = 'earthwork';
    return mesh;
  }

  _wall(w) {
    const pos = [], uv = [], idx = [], v = new THREE.Vector3(), ft = this.ft;
    let d = 0;
    w.pts.forEach((q, i) => {
      if (i) d += Math.hypot(q[0] - w.pts[i - 1][0], q[1] - w.pts[i - 1][1]);
      this.toScene(q[0], q[1], q[2], v); pos.push(v.x, v.y, v.z);
      this.toScene(q[0], q[1], q[3], v); pos.push(v.x, v.y, v.z);
      uv.push(d / (2 * ft), q[2] / ft, d / (2 * ft), q[3] / ft);
      if (i) { const a = 2 * (i - 1); idx.push(a, a + 1, a + 2, a + 1, a + 3, a + 2); }
    });
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
    g.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2));
    g.setIndex(idx);
    g.computeVertexNormals();
    const m = new THREE.Mesh(g, this.mats.wall);
    m.castShadow = m.receiveShadow = true;
    m.name = 'shoring';
    return m;
  }

  _stripes(list) {
    const ft = this.ft, half = 0.25 * ft, sets = { white: [[], []], yellow: [[], []] }, v = new THREE.Vector3();
    for (const s of list) {
      const [pos, idx] = sets[s.kind === 'yellow' ? 'yellow' : 'white'];
      let d = 0;
      for (let i = 1; i < s.pts.length; i++) {
        const a = s.pts[i - 1], b = s.pts[i], L = Math.hypot(b[0] - a[0], b[1] - a[1]);
        if (L < 1e-6) continue;
        const ux = (b[0] - a[0]) / L, uy = (b[1] - a[1]) / L;
        const pieces = s.kind === 'skip' ? [] : [[0, L]];
        if (s.kind === 'skip') for (let t = -(d % (40 * ft)); t < L; t += 40 * ft) { const t0 = Math.max(0, t), t1 = Math.min(L, t + 10 * ft); if (t1 > t0) pieces.push([t0, t1]); }
        for (const [t0, t1] of pieces) {
          const base = pos.length / 3;
          for (const [t, s2] of [[t0, -1], [t0, 1], [t1, -1], [t1, 1]]) {
            const f = t / L;
            this.toScene(a[0] + ux * t + uy * half * s2, a[1] + uy * t - ux * half * s2, a[2] + (b[2] - a[2]) * f, v);
            pos.push(v.x, v.y, v.z);
          }
          idx.push(base, base + 2, base + 1, base + 1, base + 2, base + 3);
        }
        d += L;
      }
    }
    const out = [];
    for (const [k, [pos, idx]] of Object.entries(sets)) {
      if (!idx.length) continue;
      const g = new THREE.BufferGeometry();
      g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
      g.setIndex(idx);
      g.computeVertexNormals();
      const m = new THREE.Mesh(g, this.mats[k]);
      m.receiveShadow = true;
      m.name = 'temporary striping ' + k;
      m.userData.kind = k;
      out.push(m);
    }
    return out;
  }

  _matrix(d, sx = 1, M = new THREE.Matrix4()) {
    const ft = this.ft, q = new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 1, 0), d.yaw || 0);
    return M.compose(this.toScene(d.x, d.y, d.z), q, new THREE.Vector3(ft * sx, ft, ft));
  }

  _instances(list, typeOf, variantOf = () => '') {
    const by = new Map();
    for (const d of list) { const k = typeOf(d) + '|' + variantOf(d); if (!by.has(k)) by.set(k, []); by.get(k).push(d); }
    const M = new THREE.Matrix4();
    for (const [k, items] of by) {
      const [type, variant] = k.split('|');
      const mesh = new THREE.InstancedMesh(modelGeometry(type, variant), this.mats.solid, items.length);
      mesh.userData.shared = true;
      items.forEach((d, i) => mesh.setMatrixAt(i, this._matrix(d, type === 'barrier' ? (d.len || 12.5 * this.ft) / (12.5 * this.ft) : 1, M)));
      mesh.castShadow = mesh.receiveShadow = true;
      mesh.computeBoundingSphere();
      mesh.name = type;
      this.group.add(mesh);
    }
  }

  _sign(d) {
    const ft = this.ft, root = new THREE.Group();
    if (d.type === 'pcms') {
      const body = new THREE.Mesh(modelGeometry('pcms'), this.mats.solid);
      body.userData.shared = true;
      const face = new THREE.Mesh(new THREE.PlaneGeometry(10, 5), new THREE.MeshBasicMaterial({ map: signTexture(d), toneMapped: false }));
      face.userData.ownMaterial = true;
      face.rotation.y = Math.PI / 2; face.position.set(2.25, 9.8, 0);
      root.add(body, face);
    } else {
      const post = new THREE.Mesh(new THREE.BoxGeometry(0.3, 7, 0.3).translate(0, 3.5, 0), new THREE.MeshStandardMaterial({ color: '#8b8f94', metalness: 0.6, roughness: 0.4 }));
      post.userData.ownMaterial = true;
      const size = d.shape === 'diamond' ? 4 : 3.6;
      const face = new THREE.Mesh(new THREE.PlaneGeometry(size, size), new THREE.MeshStandardMaterial({ map: signTexture(d), transparent: true, alphaTest: 0.5, side: THREE.DoubleSide, roughness: 0.5 }));
      face.userData.ownMaterial = true;
      face.rotation.y = Math.PI / 2; face.position.set(0.2, 7 + size / 2, 0);
      root.add(post, face);
    }
    root.position.copy(this.toScene(d.x, d.y, d.z));
    root.rotation.y = d.yaw;
    root.scale.setScalar(ft);
    root.traverse((o) => { o.castShadow = true; });
    return root;
  }

  _outlines(phase, ph) {
    const v = new THREE.Vector3();
    phase.outlines.forEach((ring, i) => {
      const st = phase.zoneStatus[i]?.status;
      const pts = ring.map((q) => this.toScene(q[0], q[1], q[2], v).clone());
      const line = new THREE.LineLoop(new THREE.BufferGeometry().setFromPoints(pts), new THREE.LineBasicMaterial({ color: STATUS_COLOR[st] || '#fff', transparent: true, opacity: st === 'future' ? 0.5 : 0.9, depthTest: true }));
      line.userData.ownMaterial = true;
      line.renderOrder = 2;
      line.name = 'zone ' + ph.zones[i]?.name;
      this.group.add(line);
    });
  }

  _traffic(phase) {
    this.lanes = phase.lanes;
    const by = { car: [], suv: [], truck: [] };
    for (const c of phase.vehicles) by[c.kind]?.push({ ...c });
    this.geo ||= { car: vehicleGeometry('car'), suv: vehicleGeometry('suv'), truck: vehicleGeometry('truck') };
    const col = new THREE.Color();
    for (const [kind, cars] of Object.entries(by)) {
      if (!cars.length) continue;
      const mesh = new THREE.InstancedMesh(this.geo[kind], this.mats.car, cars.length);
      mesh.userData.shared = true;
      cars.forEach((c, i) => mesh.setColorAt(i, col.set(kind === 'truck' ? PAINT[c.color % 3] : PAINT[c.color])));
      mesh.castShadow = mesh.receiveShadow = true;
      mesh.frustumCulled = false;
      mesh.name = 'traffic';
      this.group.add(mesh);
      this.cars.push({ mesh, cars });
    }
    if (this.cars.length) { this._anim = true; this.app.viewer.animate(true); }
    this.update(0, true);
  }

  update(dt, force = false) {
    if (!this.active || !this.cars.length || (!this._anim && !force)) return;
    const app = this.app, u = app.units, ft = this.ft, M = new THREE.Matrix4(), P = new THREE.Vector3(), A = new THREE.Vector3(), B = new THREE.Vector3();
    const X = new THREE.Vector3(), Y = new THREE.Vector3(), Z = new THREE.Vector3(), up = new THREE.Vector3(0, 1, 0);
    for (const g of this.cars) {
      g.cars.forEach((c, i) => {
        const L = this.lanes[c.lane];
        if (!L) return;
        const len = L.cum[L.cum.length - 1], mph = L.mph || 45;
        c.d = (c.d + speedToUnitsPerSec(isImperial(u) ? mph : mph * 1.609, u) * dt) % len;
        let lo = c.i ?? 0;
        if (L.cum[lo] > c.d) lo = 0;
        while (lo < L.cum.length - 2 && L.cum[lo + 1] < c.d) lo++;
        c.i = lo;
        const t = (c.d - L.cum[lo]) / Math.max(1e-6, L.cum[lo + 1] - L.cum[lo]);
        const a = L.pts[lo], b = L.pts[lo + 1];
        this.toScene(a[0], a[1], a[2], A); this.toScene(b[0], b[1], b[2], B);
        P.lerpVectors(A, B, t);
        X.subVectors(B, A).normalize();
        Z.crossVectors(X, up).normalize();
        Y.crossVectors(Z, X);
        const end = Math.min(1, c.d / (30 * ft), (len - c.d) / (30 * ft)), k = ft * Math.max(0, end);
        M.makeBasis(X.multiplyScalar(k), Y.multiplyScalar(k), Z.multiplyScalar(k)).setPosition(P);
        g.mesh.setMatrixAt(i, M);
      });
      g.mesh.instanceMatrix.needsUpdate = true;
    }
    if (dt) app.viewer.invalidate();
  }
}
