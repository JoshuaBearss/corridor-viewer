// Plan-view minimap: top-down model snapshot, alignments, route, vehicle and camera.

import * as THREE from 'three';
import { h, button } from './dom.js';
import { debounce } from '../core/util.js';

export function createMinimap(app, viewport) {
  const canvas = h('canvas');
  const btnFit = button('⤢', () => { fit(); draw(); }, { cls: 'small', title: 'Fit everything' });
  const btnFollow = button('◎', () => { follow = !follow; btnFollow.classList.toggle('on', follow); draw(); }, { cls: 'small on', title: 'Follow the vehicle while driving' });
  const btnMin = button('–', () => { box.classList.toggle('min'); btnMin.textContent = box.classList.contains('min') ? '+' : '–'; draw(); }, { cls: 'small', title: 'Minimize' });
  const box = h('div', { id: 'minimap', class: 'overlay glass' }, canvas, h('div', { class: 'mm-title' }, 'Plan'), h('div', { class: 'mm-tools' }, btnFollow, btnFit, btnMin));
  viewport.append(box);

  let view = { E: 0, N: 0, upp: 10 }; // center and world units per CSS pixel
  let follow = true;
  let snap = null; // { img: canvas, E0, N0, E1, N1 } top-left / bottom-right world coords
  const lines = new Map(); // alignment id -> Float64Array [E,N,...]

  const W = () => canvas.clientWidth || 230, H = () => canvas.clientHeight || 230;
  const toPx = (E, N) => [W() / 2 + (E - view.E) / view.upp, H() / 2 - (N - view.N) / view.upp];
  const toWorld = (x, y) => [view.E + (x - W() / 2) * view.upp, view.N - (y - H() / 2) * view.upp];

  function bounds() {
    let minE = Infinity, minN = Infinity, maxE = -Infinity, maxN = -Infinity;
    for (const pts of lines.values()) for (let i = 0; i < pts.length; i += 2) {
      minE = Math.min(minE, pts[i]); maxE = Math.max(maxE, pts[i]); minN = Math.min(minN, pts[i + 1]); maxN = Math.max(maxN, pts[i + 1]);
    }
    for (const m of app.models) {
      if (!m.visible) continue;
      const b = m.worldBounds();
      if (!b) continue;
      minE = Math.min(minE, b.minE); maxE = Math.max(maxE, b.maxE); minN = Math.min(minN, b.minN); maxN = Math.max(maxN, b.maxN);
    }
    return Number.isFinite(minE) ? { minE, minN, maxE, maxN } : null;
  }

  function fit() {
    const b = bounds();
    if (!b) return;
    view.E = (b.minE + b.maxE) / 2; view.N = (b.minN + b.maxN) / 2;
    view.upp = Math.max((b.maxE - b.minE) / (W() - 16), (b.maxN - b.minN) / (H() - 16), 0.05);
  }

  /** Fit again when what is loaded is out of view or only a speck (e.g. a file was replaced by one somewhere else). */
  function fitIfLost() {
    const b = bounds();
    if (!b) return;
    const hw = (W() / 2) * view.upp, hh = (H() / 2) * view.upp;
    const out = b.minE > view.E + hw || b.maxE < view.E - hw || b.minN > view.N + hh || b.maxN < view.N - hh;
    if (out || Math.max((b.maxE - b.minE) / hw, (b.maxN - b.minN) / hh) < 0.1) fit();
  }

  function rebuildLines() {
    lines.clear();
    for (const a of app.alignments) {
      const n = Math.max(2, Math.min(1500, Math.ceil(a.h.length / 10)));
      const arr = new Float64Array(n * 2);
      const o = {};
      for (let i = 0; i < n; i++) { a.h.evaluate((a.h.length * i) / (n - 1), o); arr[2 * i] = o.x; arr[2 * i + 1] = o.y; }
      lines.set(a.id, arr);
    }
  }

  /** Render the models from straight above into an image (north up). */
  function snapshot() {
    const v = app.viewer;
    const vis = app.models.filter((m) => m.visible && m.meshes.length);
    if (!vis.length || !app.coords.has()) { snap = null; draw(); return; }
    const box3 = new THREE.Box3();
    for (const m of vis) for (const mesh of m.meshes) { mesh.updateMatrixWorld(); box3.union(mesh.geometry.boundingBox.clone().applyMatrix4(mesh.matrixWorld)); }
    if (box3.isEmpty()) return;
    const c = box3.getCenter(new THREE.Vector3()), sz = box3.getSize(new THREE.Vector3());
    const cw = v.renderer.domElement.width, ch = v.renderer.domElement.height;
    if (!cw || !ch) return;
    const aspect = cw / ch;
    let halfW = sz.x / 2 * 1.02, halfH = sz.z / 2 * 1.02;
    if (halfW / halfH > aspect) halfH = halfW / aspect; else halfW = halfH * aspect;
    const cam = new THREE.OrthographicCamera(-halfW, halfW, halfH, -halfH, 1, sz.y + 4000);
    cam.position.set(c.x, box3.max.y + 1000, c.z);
    cam.up.set(0, 0, -1);
    cam.lookAt(c.x, box3.min.y, c.z);
    cam.updateMatrixWorld();
    const sc = v.scene;
    const saved = { bg: sc.background, fog: sc.fog, ov: v.overlays.visible, ground: v.env.ground.visible };
    sc.background = new THREE.Color(0x10161c); sc.fog = null; v.overlays.visible = false; v.env.ground.visible = false;
    for (const m of app.models) m.updateLOD(new THREE.Vector3(c.x, box3.max.y + 1000, c.z));
    v.renderer.render(sc, cam);
    const maxSide = 1024, k = Math.min(1, maxSide / Math.max(cw, ch));
    const img = document.createElement('canvas');
    img.width = Math.round(cw * k); img.height = Math.round(ch * k);
    img.getContext('2d').drawImage(v.renderer.domElement, 0, 0, img.width, img.height);
    sc.background = saved.bg; sc.fog = saved.fog; v.overlays.visible = saved.ov; v.env.ground.visible = saved.ground;
    v.renderFrame();
    const tl = app.coords.fromScene(new THREE.Vector3(c.x - halfW, 0, c.z - halfH));
    const br = app.coords.fromScene(new THREE.Vector3(c.x + halfW, 0, c.z + halfH));
    snap = { img, E0: tl[0], N0: tl[1], E1: br[0], N1: br[1] };
    draw();
  }
  const snapshotSoon = debounce(snapshot, 700);

  function draw() {
    if (box.classList.contains('min')) return;
    const dpr = window.devicePixelRatio || 1, w = W(), hh = H();
    if (canvas.width !== Math.round(w * dpr)) { canvas.width = Math.round(w * dpr); canvas.height = Math.round(hh * dpr); }
    const g = canvas.getContext('2d');
    g.setTransform(dpr, 0, 0, dpr, 0, 0);
    g.fillStyle = '#0c1116';
    g.fillRect(0, 0, w, hh);
    const d = app.drive;
    if (follow && d.active && d.pose) { view.E = d.pose.E; view.N = d.pose.N; }
    if (snap) {
      const [x0, y0] = toPx(snap.E0, snap.N0), [x1, y1] = toPx(snap.E1, snap.N1);
      g.globalAlpha = 0.9;
      g.drawImage(snap.img, x0, y0, x1 - x0, y1 - y0);
      g.globalAlpha = 1;
    }
    for (const a of app.alignments) {
      if (!a.visible) continue;
      const pts = lines.get(a.id);
      if (!pts) continue;
      g.strokeStyle = a.color; g.lineWidth = 1.6; g.beginPath();
      for (let i = 0; i < pts.length; i += 2) { const [x, y] = toPx(pts[i], pts[i + 1]); if (i) g.lineTo(x, y); else g.moveTo(x, y); }
      g.stroke();
    }
    const r = d.route;
    if (r) {
      g.strokeStyle = 'rgba(56,189,248,0.95)'; g.lineWidth = 3; g.beginPath();
      const stride = Math.max(1, Math.floor(r.n / 1500));
      for (let i = 0; i < r.n; i += stride) { const [x, y] = toPx(r.x[i], r.y[i]); if (i) g.lineTo(x, y); else g.moveTo(x, y); }
      g.stroke();
    }
    // camera / vehicle
    const cam = app.viewer.camera;
    const cw = app.coords.has() ? app.coords.fromScene(cam.position) : null;
    const dir = new THREE.Vector3(); cam.getWorldDirection(dir);
    const heading = Math.atan2(-dir.z, dir.x);
    if (cw) {
      const [x, y] = toPx(cw[0], cw[1]);
      const fov = (cam.fov * Math.PI) / 180 * cam.aspect * 0.5;
      g.fillStyle = 'rgba(255,255,255,0.14)';
      g.beginPath(); g.moveTo(x, y);
      g.arc(x, y, 34, -heading - fov, -heading + fov);
      g.closePath(); g.fill();
    }
    if (d.active && d.pose) {
      const [x, y] = toPx(d.pose.E, d.pose.N);
      const th = -d.pose.yaw;
      g.save(); g.translate(x, y); g.rotate(th);
      g.fillStyle = '#ff5a4a'; g.strokeStyle = '#fff'; g.lineWidth = 1.5;
      g.beginPath(); g.moveTo(9, 0); g.lineTo(-6, 5.5); g.lineTo(-3, 0); g.lineTo(-6, -5.5); g.closePath(); g.fill(); g.stroke();
      g.restore();
    }
    // north arrow + scale bar
    g.fillStyle = '#8d9aa7'; g.font = '10px system-ui'; g.fillText('N ↑', w - 26, hh - 8);
    const target = view.upp * 60;
    const p10 = 10 ** Math.floor(Math.log10(target));
    const nice = [1, 2, 5, 10].map((m) => m * p10).find((v) => v >= target * 0.6) || p10;
    const px = nice / view.upp;
    g.strokeStyle = '#8d9aa7'; g.lineWidth = 1.5; g.beginPath(); g.moveTo(8, hh - 10); g.lineTo(8 + px, hh - 10); g.stroke();
    g.fillText(`${nice >= 1 ? Math.round(nice) : nice} ${app.unitLabel}`, 8, hh - 14);
  }

  // interaction
  let drag = null;
  canvas.addEventListener('pointerdown', (e) => { drag = { x: e.clientX, y: e.clientY, moved: false }; canvas.setPointerCapture(e.pointerId); });
  canvas.addEventListener('pointermove', (e) => {
    if (!drag) return;
    const dx = e.clientX - drag.x, dy = e.clientY - drag.y;
    if (Math.abs(dx) + Math.abs(dy) > 3) drag.moved = true;
    if (drag.moved) { view.E -= dx * view.upp; view.N += dy * view.upp; drag.x = e.clientX; drag.y = e.clientY; follow = false; btnFollow.classList.remove('on'); draw(); }
  });
  canvas.addEventListener('pointerup', (e) => {
    const wasDrag = drag?.moved;
    drag = null;
    if (wasDrag) return;
    const rect = canvas.getBoundingClientRect();
    const [E, N] = toWorld(e.clientX - rect.left, e.clientY - rect.top);
    const d = app.drive;
    if (d.route) {
      const near = d.route.nearest(E, N);
      if (near.dist / view.upp < 25) {
        if (!d.active) { app.startDrive(); d.pause(); }
        d.seek(near.d);
        draw();
        return;
      }
    }
    // fly the orbit camera there
    const z = app.surfaceZ(E, N, NaN);
    const tgt = app.coords.toScene(E, N, Number.isFinite(z) ? z : app.coords.Z0);
    const cam = app.viewer.camera;
    const offs = cam.position.clone().sub(app.rig.controls.target);
    if (offs.length() > 2000 || offs.length() < 50) offs.set(300, 350, 300);
    if (d.active) d.stop();
    app.rig.flyTo(tgt.clone().add(offs), tgt, 0.9);
  });
  canvas.addEventListener('wheel', (e) => {
    e.preventDefault();
    const rect = canvas.getBoundingClientRect();
    const mx = e.clientX - rect.left, my = e.clientY - rect.top;
    const before = toWorld(mx, my);
    view.upp *= Math.exp(e.deltaY * 0.0015);
    view.upp = Math.min(Math.max(view.upp, 0.02), 1000);
    const after = toWorld(mx, my);
    if (!(follow && app.drive.active)) { view.E += before[0] - after[0]; view.N += before[1] - after[1]; }
    draw();
  }, { passive: false });
  canvas.addEventListener('dblclick', () => { fit(); draw(); });

  app.bus.on('alignments-changed', () => { rebuildLines(); if (snap) fitIfLost(); else fit(); draw(); });
  app.bus.on('models-changed', () => { snapshotSoon(); if (lines.size === 0) fit(); else fitIfLost(); });
  app.bus.on('classes-changed', snapshotSoon);
  app.bus.on('drive-route', draw);
  let lastDraw = 0;
  app.bus.on('before-render', () => { const now = performance.now(); if (now - lastDraw > 120) { lastDraw = now; draw(); } });
  app.bus.on('resize', draw);
  rebuildLines(); fit(); draw();
  return box;
}
