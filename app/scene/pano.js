// 360° views: finished equirectangular images (2:1), e.g. rendered in Unreal Engine, shown around the camera.
// Image bytes live in app.panos (id -> {bytes, mime}); a saved view points at one with view.pano = {id, heading}.
// heading = compass direction (degrees clockwise from north) at the middle of the image.

import * as THREE from 'three';
import { h, button, range, toast } from '../ui/dom.js';
import { clamp, uid, DEG, extOf } from '../core/util.js';

export const SIDECAR_FORMAT = 'corridor-viewer-360';
const MIME = { jpg: 'image/jpeg', jpeg: 'image/jpeg', png: 'image/png', webp: 'image/webp' };
const COMPASS = ['N', 'NE', 'E', 'SE', 'S', 'SW', 'W', 'NW'];

async function thumbOf(bmp, w = 192, hgt = 108) {
  const c = document.createElement('canvas');
  c.width = w; c.height = hgt;
  const sw = bmp.width / 3.2, sh = (sw * hgt) / w;
  c.getContext('2d').drawImage(bmp, (bmp.width - sw) / 2, (bmp.height - sh) / 2, sw, sh, 0, 0, w, hgt);
  return c.toDataURL('image/jpeg', 0.75);
}

/** Read an image file into app.panos. Returns {id, thumb}; throws when it isn't a full 360° image. */
export async function addPanoImage(app, file) {
  const bmp = await createImageBitmap(file);
  try {
    if (Math.abs(bmp.width / bmp.height - 2) > 0.02) throw new Error(`${file.name} is ${bmp.width} × ${bmp.height}. A 360° image must be twice as wide as it is high.`);
    const id = uid('pano');
    app.panos.set(id, { bytes: new Uint8Array(await file.arrayBuffer()), mime: MIME[extOf(file.name)] || file.type || 'image/jpeg' });
    return { id, thumb: await thumbOf(bmp) };
  } finally { bmp.close(); }
}

/**
 * Add 360° images as saved views. A .json sidecar ({format, panos:[{file, name, E, N, Z, heading}]}) places them;
 * images without one are placed at the current camera, facing the way it looks.
 */
export async function importPanos(app, files) {
  const side = new Map();
  for (const f of files.filter((x) => extOf(x.name) === 'json')) {
    let j = null;
    try { j = JSON.parse(await f.text()); } catch { /* reported below */ }
    if (j?.format !== SIDECAR_FORMAT || !Array.isArray(j.panos)) { toast(`${f.name} is not a list of 360° views.`, 'warn', 7000); continue; }
    for (const p of j.panos) side.set(String(p.file).toLowerCase(), p);
  }
  const cam = app.viewer.camera, dir = cam.getWorldDirection(new THREE.Vector3());
  const added = [];
  for (const f of files.filter((x) => MIME[extOf(x.name)])) {
    try {
      const { id, thumb } = await addPanoImage(app, f);
      const p = side.get(f.name.toLowerCase());
      let pos = cam.position.clone(), heading = Math.atan2(dir.x, -dir.z) / DEG;
      if (p && Number.isFinite(p.heading)) heading = p.heading;
      if (p && [p.E, p.N, p.Z].every(Number.isFinite)) {
        if (app.coords.has()) pos = app.coords.toScene(p.E, p.N, p.Z);
        else toast('Load the model or alignments first so the 360° views land in the right place.', 'warn', 8000);
      }
      heading = ((heading % 360) + 360) % 360;
      const ahead = new THREE.Vector3(Math.sin(heading * DEG), 0, -Math.cos(heading * DEG)).multiplyScalar(60 * app.viewer.unitScale);
      const v = {
        id: uid('view'), name: p?.name || f.name.replace(/\.\w+$/, ''), thumb, drive: null, created: new Date().toISOString(),
        camera: { mode: 'orbit', position: pos.toArray(), target: pos.clone().add(ahead).toArray(), fov: 55 },
        pano: { id, heading },
      };
      app.views.push(v);
      added.push(v);
    } catch (e) { toast(e.message || String(e), 'error', 9000); }
  }
  if (added.length) app.bus.emit('views-changed');
  return added;
}

export class PanoViewer {
  constructor(app) {
    this.app = app;
    this.view = null;
    this.yaw = 0; this.pitch = 0;
    this.scene = new THREE.Scene();
    this.camera = new THREE.PerspectiveCamera(70, 1, 0.1, 100);
    const g = new THREE.SphereGeometry(20, 96, 48).scale(-1, 1, 1); // seen from inside
    this.mesh = new THREE.Mesh(g, new THREE.MeshBasicMaterial({ toneMapped: false }));
    this.scene.add(this.mesh);
    app.bus.on('drive-play', (on) => { if (on) this.close(); });
    app.bus.on('resize', () => this._aim());
  }

  get active() { return !!this.view; }

  async open(view) {
    const src = this.app.panos.get(view.pano?.id);
    if (!src) { toast('The 360° image for this view is missing from the project.', 'warn', 7000); return false; }
    const token = (this._token = {});
    const max = this.app.viewer.renderer.capabilities.maxTextureSize;
    let bmp = await createImageBitmap(new Blob([src.bytes], { type: src.mime }));
    if (bmp.width > max) { const b = bmp; bmp = await createImageBitmap(b, { resizeWidth: max, resizeHeight: max / 2, resizeQuality: 'high' }); b.close(); }
    if (this._token !== token) { bmp.close(); return false; } // another view was opened meanwhile
    this._free();
    const c = document.createElement('canvas');
    c.width = bmp.width; c.height = bmp.height;
    c.getContext('2d').drawImage(bmp, 0, 0);
    bmp.close();
    const t = new THREE.CanvasTexture(c);
    t.colorSpace = THREE.SRGBColorSpace;
    t.wrapS = THREE.RepeatWrapping;
    t.generateMipmaps = false;
    t.minFilter = THREE.LinearFilter;
    this.mesh.material.map = t;
    this.mesh.material.needsUpdate = true;
    this.view = view;
    this.yaw = view.pano.heading || 0;
    this.pitch = 0;
    this.camera.fov = 70;
    this._ui();
    this._aim();
    this.app.viewer.override = { scene: this.scene, camera: this.camera };
    this.app.viewer.invalidate();
    return true;
  }

  close() {
    this._token = null;
    if (!this.view) return;
    this.view = null;
    this.app.viewer.override = null;
    this.el?.remove();
    this.el = null;
    this.app.shell.viewport.classList.remove('pano-on');
    window.removeEventListener('keydown', this._key, true);
    this._free();
    this.app.viewer.invalidate();
  }

  _free() { const m = this.mesh.material; m.map?.dispose(); m.map = null; }

  _aim() {
    if (!this.view) return;
    const c = this.camera, el = this.app.shell.viewport, y = this.yaw * DEG, p = this.pitch * DEG;
    c.aspect = Math.max(1, el.clientWidth) / Math.max(1, el.clientHeight);
    c.updateProjectionMatrix();
    c.lookAt(Math.sin(y) * Math.cos(p), Math.sin(p), -Math.cos(y) * Math.cos(p));
    // unrotated, the middle of the image faces west (270°)
    this.mesh.rotation.y = -((this.view.pano.heading || 0) - 270) * DEG;
    const d = ((this.yaw % 360) + 360) % 360;
    if (this.dirEl) this.dirEl.textContent = `${COMPASS[Math.round(d / 45) % 8]} ${Math.round(d) % 360}°`;
    this.app.viewer.invalidate();
  }

  _ui() {
    this.el?.remove();
    window.removeEventListener('keydown', this._key, true);
    const v = this.view;
    this.dirEl = h('span', { class: 'val' });
    const turn = range(v.pano.heading || 0, 0, 360, 0.5, (x) => { this.yaw += x - v.pano.heading; v.pano.heading = x; this._aim(); });
    turn.title = 'Compass direction at the middle of the image';
    const bar = h('div', { class: 'pano-bar glass' }, h('b', null, v.name), this.dirEl, h('label', { class: 'wrap' }, 'Line up', turn), button('Back to 3D', () => this.close(), { cls: 'small primary', iconName: 'close' }));
    this.el = h('div', { class: 'pano' }, bar);
    let drag = null;
    this.el.addEventListener('pointerdown', (e) => { if (bar.contains(e.target)) return; drag = [e.clientX, e.clientY]; this.el.setPointerCapture(e.pointerId); });
    this.el.addEventListener('pointermove', (e) => {
      if (!drag) return;
      const k = this.camera.fov / this.el.clientHeight;
      this.yaw -= (e.clientX - drag[0]) * k;
      this.pitch = clamp(this.pitch + (e.clientY - drag[1]) * k, -89, 89);
      drag = [e.clientX, e.clientY];
      this._aim();
    });
    const up = () => { drag = null; };
    this.el.addEventListener('pointerup', up);
    this.el.addEventListener('pointercancel', up);
    this.el.addEventListener('wheel', (e) => { e.preventDefault(); this.camera.fov = clamp(this.camera.fov * Math.exp(e.deltaY * 0.001), 25, 100); this._aim(); }, { passive: false });
    this._key = (e) => {
      if (/^(INPUT|SELECT|TEXTAREA)$/.test(e.target?.tagName) || document.querySelector('.modal-back')) return;
      const s = { ArrowLeft: [-6, 0], ArrowRight: [6, 0], ArrowUp: [0, 4], ArrowDown: [0, -4] }[e.key];
      if (e.key === 'Escape') this.close();
      else if (s) { this.yaw += s[0]; this.pitch = clamp(this.pitch + s[1], -89, 89); this._aim(); }
      else return;
      e.preventDefault();
      e.stopImmediatePropagation();
    };
    window.addEventListener('keydown', this._key, true);
    this.app.shell.viewport.append(this.el);
    this.app.shell.viewport.classList.add('pano-on');
  }
}
