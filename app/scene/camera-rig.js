// Camera modes:
//   'orbit'   free orbit / pan / zoom around the project
//   'drive'   camera follows the drive controller (drag to glance around; it eases back)
//   'look'    paused: look around and zoom from the driver's point of view
//   'vehicle' paused: orbit around the vehicle position

import * as THREE from 'three';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import { clamp, DEG } from '../core/util.js';

export class CameraRig {
  constructor(viewer, bus) {
    this.viewer = viewer;
    this.bus = bus;
    this.camera = viewer.camera;
    this.dom = viewer.renderer.domElement;
    this.mode = 'orbit';
    this.baseFov = 55;

    const c = new OrbitControls(this.camera, this.dom);
    c.enableDamping = true;
    c.dampingFactor = 0.12;
    c.zoomToCursor = true;
    c.screenSpacePanning = false;
    c.maxPolarAngle = 89 * DEG;
    c.minDistance = 2;
    c.maxDistance = 120000;
    c.addEventListener('change', () => viewer.invalidate());
    c.addEventListener('start', () => { this._interacting = true; viewer.animate(true); });
    c.addEventListener('end', () => { this._interacting = false; viewer.animate(false); });
    this.controls = c;

    // look offsets (radians) applied on top of the driver's heading/pitch
    this.lookYaw = 0;
    this.lookPitch = 0;
    this.pose = null; // { pos: Vector3, yaw, pitch } supplied by the drive controller
    this._drag = null;

    this.dom.addEventListener('pointerdown', (e) => this._down(e));
    window.addEventListener('pointermove', (e) => this._move(e));
    window.addEventListener('pointerup', (e) => this._up(e));
    this.dom.addEventListener('wheel', (e) => this._wheel(e), { passive: false });

    this._fly = null;
    viewer.frameHooks.add((dt) => this.update(dt));
  }

  setMode(mode) {
    const prev = this.mode;
    if (prev === mode) return;
    this.mode = mode;
    const c = this.controls;
    if (mode === 'orbit') {
      c.enabled = true;
      c.minDistance = 2;
      this.camera.fov = this.baseFov;
      this.camera.updateProjectionMatrix();
      // keep looking at what was in front of the camera
      const dir = new THREE.Vector3();
      this.camera.getWorldDirection(dir);
      c.target.copy(this.camera.position).addScaledVector(dir, 150);
      c.update();
    } else if (mode === 'vehicle') {
      c.enabled = true;
      c.minDistance = 8;
      this.camera.fov = this.baseFov;
      this.camera.updateProjectionMatrix();
      if (this.pose) {
        c.target.copy(this.pose.pos);
        // step back behind and above the driver so the vehicle is visible
        const back = new THREE.Vector3(-Math.cos(this.pose.yaw), 0, Math.sin(this.pose.yaw));
        this.camera.position.copy(this.pose.pos).addScaledVector(back, 60).add(new THREE.Vector3(0, 25, 0));
      }
      c.update();
    } else {
      c.enabled = false;
      if (mode === 'drive' && prev !== 'look') { this.lookYaw = 0; this.lookPitch = 0; }
    }
    this.viewer.invalidate();
    this.bus?.emit('camera-mode', mode);
  }

  /** Called by the drive controller every frame with the driver pose. */
  setPose(pose) { this.pose = pose; }

  resetLook() {
    this.lookYaw = 0;
    this.lookPitch = 0;
    this.camera.fov = this.baseFov;
    this.camera.updateProjectionMatrix();
    this.viewer.invalidate();
  }

  _down(e) {
    if (this.mode !== 'drive' && this.mode !== 'look') return;
    if (e.button !== 0 && e.button !== 2) return;
    if (this._drag) return; // second finger / button: keep the first drag
    this._drag = { x: e.clientX, y: e.clientY };
    this.dom.setPointerCapture?.(e.pointerId);
    this.viewer.animate(true);
  }
  _move(e) {
    if (!this._drag) return;
    const dx = e.clientX - this._drag.x, dy = e.clientY - this._drag.y;
    this._drag.x = e.clientX; this._drag.y = e.clientY;
    const k = (this.camera.fov / this.baseFov) * 0.0042;
    this.lookYaw += dx * k;
    this.lookPitch = clamp(this.lookPitch - dy * k, -85 * DEG, 85 * DEG);
    this.viewer.invalidate();
  }
  _up() {
    if (!this._drag) return;
    this._drag = null;
    this.viewer.animate(false);
  }
  _wheel(e) {
    if (this.mode !== 'drive' && this.mode !== 'look') return;
    e.preventDefault();
    const f = Math.exp(e.deltaY * 0.0012);
    this.camera.fov = clamp(this.camera.fov * f, 4, 100);
    this.camera.updateProjectionMatrix();
    this.viewer.invalidate();
    this.bus?.emit('fov', this.camera.fov);
  }

  /** Smoothly fly the orbit camera to a position/target. */
  flyTo(position, target, seconds = 1.1) {
    if (this.mode !== 'orbit') this.setMode('orbit');
    if (!this._fly) this.viewer.animate(true); // one animate() per flight, even if a new one replaces it
    this._fly = {
      p0: this.camera.position.clone(), t0: this.controls.target.clone(),
      p1: position.clone(), t1: target.clone(), t: 0, dur: Math.max(0.01, seconds),
    };
  }

  /** Move the camera and everything it aims at by d (the scene origin moved). */
  shift(d) {
    const f = this._fly;
    for (const p of [this.camera.position, this.controls.target, f?.p0, f?.p1, f?.t0, f?.t1]) p?.add(d);
    if (this.pose) this.pose = { ...this.pose, pos: this.pose.pos.clone().add(d) };
  }

  /** Frame a scene-space box. */
  frameBox(box, { pitchDeg = 50, yawDeg = 30, seconds = 1 } = {}) {
    const center = box.getCenter(new THREE.Vector3());
    const size = box.getSize(new THREE.Vector3());
    const radius = Math.max(50, 0.5 * Math.hypot(size.x, size.z, size.y * 0.3));
    const dist = radius / Math.tan((this.camera.fov * DEG) / 2) * 1.05;
    const p = pitchDeg * DEG, y = yawDeg * DEG;
    const pos = center.clone().add(new THREE.Vector3(Math.sin(y) * Math.cos(p), Math.sin(p), Math.cos(y) * Math.cos(p)).multiplyScalar(dist));
    this.flyTo(pos, center, seconds);
  }

  update(dt) {
    const cam = this.camera;
    if (this._fly) {
      const f = this._fly;
      f.t += dt;
      const u = Math.min(1, f.t / f.dur);
      const s = u * u * (3 - 2 * u);
      cam.position.lerpVectors(f.p0, f.p1, s);
      this.controls.target.lerpVectors(f.t0, f.t1, s);
      this.controls.update();
      this.viewer.invalidate();
      if (u >= 1) { this._fly = null; this.viewer.animate(false); }
      return;
    }
    if (this.mode === 'orbit' || this.mode === 'vehicle') {
      if (this.controls.enabled) this.controls.update();
      return;
    }
    if (!this.pose) return;
    // ease glances back to straight ahead while driving
    if (this.mode === 'drive' && !this._drag && (this.lookYaw || this.lookPitch)) {
      const k = Math.exp(-dt * 1.6);
      this.lookYaw *= k; this.lookPitch *= k;
      if (Math.abs(this.lookYaw) < 1e-4) this.lookYaw = 0;
      if (Math.abs(this.lookPitch) < 1e-4) this.lookPitch = 0;
      this.viewer.invalidate();
    }
    const yaw = this.pose.yaw + this.lookYaw;
    const pitch = clamp(this.pose.pitch + this.lookPitch, -89 * DEG, 89 * DEG);
    cam.position.copy(this.pose.pos);
    // yaw measured counter-clockwise from +x (east) in plan; scene z = -north
    const dir = new THREE.Vector3(Math.cos(yaw) * Math.cos(pitch), Math.sin(pitch), -Math.sin(yaw) * Math.cos(pitch));
    cam.up.set(0, 1, 0);
    cam.lookAt(cam.position.clone().add(dir));
  }

  /** Current camera state for saved views. */
  getState() {
    return {
      mode: this.mode,
      position: this.camera.position.toArray(),
      target: this.controls.target.toArray(),
      quaternion: this.camera.quaternion.toArray(),
      fov: this.camera.fov,
      lookYaw: this.lookYaw,
      lookPitch: this.lookPitch,
    };
  }
}
