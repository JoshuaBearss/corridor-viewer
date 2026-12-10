// Drive-through controller: moves a virtual driver along a RoutePath at a user offset/height/speed.

import * as THREE from 'three';
import { clamp, normAngle } from '../core/util.js';
import { speedToUnitsPerSec, isImperial } from '../core/units.js';

export const DRIVE_DEFAULTS = {
  offset: 0, // + right of stationing, - left (project units)
  height: 3.5, // eye height above the reference surface (project units)
  speed: 45, // mph or km/h
  ahead: true, // travel ahead on station (false = back on station)
  heightRef: 'profile', // 'profile' | 'surface'
  loop: false,
  lookAhead: 1.2, // seconds of travel used to aim the view
};

export class DriveController {
  /**
   * @param {object} o { viewer, rig, bus, unitsFn:()=>string, toScene:(E,N,Z)=>Vector3, surfaceZ:(E,N,zHint)=>number }
   */
  constructor(o) {
    Object.assign(this, o);
    this.settings = { ...DRIVE_DEFAULTS };
    this.route = null;
    this.d = 0;
    this.playing = false;
    this.active = false;
    this._yaw = 0;
    this._pitch = 0;
    this._z = NaN;
    this._animOn = false;
    this.pose = null;
    this.state = null;
    this._s = {};
    this._t = {};
    this.viewer.frameHooks.add((dt) => this.update(dt));
  }

  get units() { return this.unitsFn ? this.unitsFn() : 'usft'; }

  setRoute(route, { keepPosition = false } = {}) {
    this.route = route;
    if (!keepPosition) this.d = 0;
    this.d = clamp(this.d, 0, route ? route.length : 0);
    this._z = NaN;
    this._snap = true;
    this.computePose(0);
    this.bus.emit('drive-route', route);
  }

  start() {
    if (!this.route) return;
    if (this.d >= this.route.length - 0.01) this.d = 0;
    this.active = true;
    this.rig.resetLook();
    this.rig.setMode('drive');
    this._snap = true;
    this.play();
  }

  play() {
    if (!this.route) return;
    if (!this.active) { this.start(); return; }
    if (this.d >= this.route.length - 0.01 && !this.settings.loop) this.d = 0;
    this.playing = true;
    if (this.rig.mode !== 'drive') { this.rig.resetLook(); this.rig.setMode('drive'); }
    if (!this._animOn) { this._animOn = true; this.viewer.animate(true); }
    this.bus.emit('drive-play', true);
  }

  pause(mode = 'look') {
    this.playing = false;
    if (this._animOn) { this._animOn = false; this.viewer.animate(false); }
    if (this.active && (this.rig.mode === 'drive' || mode === 'vehicle')) this.rig.setMode(mode);
    this.bus.emit('drive-play', false);
    this.viewer.invalidate();
  }

  toggle() { if (this.playing) this.pause(); else this.play(); }

  stop() {
    this.pause();
    this.active = false;
    this.rig.setMode('orbit');
    this.bus.emit('drive-stop');
  }

  /** Jump to a travel distance. */
  seek(d) {
    if (!this.route) return;
    this.d = clamp(d, 0, this.route.length);
    this._snap = true;
    this.computePose(0);
    this.viewer.invalidate();
  }

  /** Jump to an alignment station (first route segment that contains it). */
  seekStation(sta) {
    if (!this.route) return false;
    const r = this.route;
    let best = -1, bd = Infinity;
    for (let i = 0; i < r.n; i++) {
      const s = r.sta[i];
      if (!Number.isFinite(s)) continue;
      const dd = Math.abs(s - sta);
      if (dd < bd) { bd = dd; best = i; }
    }
    if (best < 0) return false;
    this.seek(r.d[best]);
    return true;
  }

  speedUnitsPerSec() { return speedToUnitsPerSec(this.settings.speed, this.units); }

  update(dt) {
    if (!this.route || !this.active) return;
    if (this.playing) {
      const v = this.speedUnitsPerSec();
      const s = this.route.sampleAt(this.d, this._s);
      const offR = this.settings.offset * s.dirSta + s.offT;
      const denom = Math.max(0.2, 1 + s.k * offR);
      this.d += (v * dt) / denom;
      if (this.d >= this.route.length) {
        if (this.settings.loop) { this.d = 0; this._snap = true; }
        else { this.d = this.route.length; this.computePose(dt); this.pause(); return; }
      }
    }
    if (this.playing || this.rig.mode === 'drive' || this._snap || this._dirty) this.computePose(dt);
  }

  /** Mark settings changed (offset/height) so the pose updates even while paused. */
  touch() { this._dirty = true; this.viewer.invalidate(); }

  _point(d, out) {
    const s = this.route.sampleAt(d, out);
    const offR = this.settings.offset * s.dirSta + s.offT;
    out.E = s.x + s.hy * offR;
    out.N = s.y - s.hx * offR;
    out.offR = offR;
    return out;
  }

  computePose(dt) {
    const r = this.route;
    if (!r) return;
    const set = this.settings, u = this.units;
    const p = this._point(this.d, this._s);
    // reference elevation
    let zBase = NaN;
    const useProfile = set.heightRef === 'profile' && Number.isFinite(p.z);
    if (useProfile) zBase = p.z;
    else {
      const hint = Number.isFinite(this._z) ? this._z : Number.isFinite(p.z) ? p.z : NaN;
      const zs = this.surfaceZ ? this.surfaceZ(p.E, p.N, hint) : NaN;
      if (Number.isFinite(zs)) zBase = zs;
      else zBase = Number.isFinite(hint) ? hint : Number.isFinite(p.z) ? p.z : 0;
    }
    if (!useProfile && Number.isFinite(this._z) && !this._snap && dt > 0) zBase = this._z + (zBase - this._z) * (1 - Math.exp(-dt * 10));
    this._z = zBase;
    const eyeZ = zBase + set.height;

    // aim: a point ahead along the path
    const v = Math.max(this.speedUnitsPerSec(), isImperial(u) ? 30 : 9);
    const L = clamp(v * set.lookAhead, isImperial(u) ? 40 : 12, isImperial(u) ? 220 : 70);
    const t = this._point(Math.min(this.d + L, r.length + L), this._t);
    let yaw = Math.atan2(t.N - p.N, t.E - p.E);
    if (!Number.isFinite(yaw)) yaw = Math.atan2(p.hy, p.hx);
    let grade = 0;
    if (Number.isFinite(t.z) && Number.isFinite(p.z)) grade = (t.z - p.z) / L;
    else if (Number.isFinite(p.g)) grade = p.g;
    const autoPitch = -Math.atan(set.height / (Math.max(L, isImperial(u) ? 150 : 45) * 3));
    const pitch = Math.atan(grade) + autoPitch;

    if (this._snap || !(dt > 0)) { this._yaw = yaw; this._pitch = pitch; this._snap = false; }
    else {
      const k = 1 - Math.exp(-dt * 6);
      this._yaw = normAngle(this._yaw + normAngle(yaw - this._yaw) * k);
      this._pitch += (pitch - this._pitch) * k;
    }
    this._dirty = false;
    const pos = this.toScene(p.E, p.N, eyeZ);
    this.pose = { pos, yaw: this._yaw, pitch: this._pitch, E: p.E, N: p.N, zBase, eyeZ, heading: Math.atan2(p.hy, p.hx) };
    this.rig.setPose(this.pose);

    const seg = r.segInfo[p.seg] || null;
    this.state = {
      d: this.d, length: r.length,
      sta: p.sta, conn: !!p.conn,
      offset: this.settings.offset, offR: p.offR,
      E: p.E, N: p.N, zBase, eyeZ, profileZ: p.z, grade: p.g,
      speed: set.speed, playing: this.playing,
      alignmentId: seg?.alignmentId, alignmentName: seg?.name || r.name,
      dirSta: p.dirSta, k: p.k,
    };
    this.bus.emit('drive-state', this.state);
  }

  toJSON() { return { ...this.settings, d: this.d }; }
  fromJSON(j) {
    if (!j) return;
    for (const k of Object.keys(DRIVE_DEFAULTS)) if (j[k] !== undefined) this.settings[k] = j[k];
    if (Number.isFinite(j.d)) this.d = j.d;
  }
}

/** A small car body used to show the driver position in orbit views. */
export function makeVehicleMarker(units) {
  const s = isImperial(units) ? 1 : 0.3048;
  const g = new THREE.Group();
  const body = new THREE.Mesh(new THREE.BoxGeometry(15 * s, 4.2 * s, 6.2 * s), new THREE.MeshStandardMaterial({ color: 0xd23b2f, roughness: 0.35, metalness: 0.3 }));
  body.position.y = 2.6 * s;
  const cabin = new THREE.Mesh(new THREE.BoxGeometry(7.5 * s, 2.6 * s, 5.6 * s), new THREE.MeshStandardMaterial({ color: 0x1d2733, roughness: 0.15, metalness: 0.5 }));
  cabin.position.set(-1 * s, 5.8 * s, 0);
  g.add(body, cabin);
  const wheelGeo = new THREE.CylinderGeometry(1.25 * s, 1.25 * s, 0.9 * s, 14);
  const wm = new THREE.MeshStandardMaterial({ color: 0x111111, roughness: 0.8 });
  for (const [x, z] of [[4.6, 3], [4.6, -3], [-4.6, 3], [-4.6, -3]]) {
    const w = new THREE.Mesh(wheelGeo, wm);
    w.rotation.x = Math.PI / 2;
    w.position.set(x * s, 1.25 * s, z * s);
    g.add(w);
  }
  g.traverse((o) => { if (o.isMesh) { o.castShadow = true; } });
  g.name = 'vehicle';
  return g;
}
