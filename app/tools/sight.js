// Stopping sight distance check along the active drive route.
// Available sight distance: from the driver's eye to an object on the road ahead, blocked by any visible
// model geometry (barriers, walls, crest pavement, bridge piers…) or, without a model, by the profile.
// Required: AASHTO SSD = 1.47 V t + V^2 / (30 (a/32.2 + G))   (US)   |  0.278 V t + V^2 / (254 (a/9.81 + G))  (metric)

import * as THREE from 'three';
import { isImperial } from '../core/units.js';
import { yieldUI } from '../core/util.js';

export const SIGHT_DEFAULTS_US = { speed: 45, reaction: 2.5, decel: 11.2, eye: 3.5, object: 2.0, interval: 25, maxDist: 1200 };
export const SIGHT_DEFAULTS_SI = { speed: 70, reaction: 2.5, decel: 3.4, eye: 1.08, object: 0.6, interval: 10, maxDist: 400 };

export function requiredSSD(V, grade, o, units) {
  const G = Number.isFinite(grade) ? grade : 0;
  if (isImperial(units)) {
    const denom = Math.max(0.05, o.decel / 32.2 + G);
    return 1.47 * V * o.reaction + (V * V) / (30 * denom);
  }
  const denom = Math.max(0.05, o.decel / 9.81 + G);
  return 0.278 * V * o.reaction + (V * V) / (254 * denom);
}

/**
 * @returns {Promise<{samples:Array, deficient:Array}>}
 *   samples: { d, sta, available, required, ok, grade }
 */
export async function checkSightDistance(app, o, onProgress, signal) {
  const drive = app.drive, route = drive.route;
  if (!route) throw new Error('Choose a route on the Drive tab first.');
  const units = app.units;
  const step = Math.max(2, Math.min(o.interval, isImperial(units) ? 10 : 3));
  const n = Math.floor(route.length / step) + 1;
  // positions and surface elevations along the travel path at the current lane offset
  const E = new Float64Array(n), N = new Float64Array(n), Z = new Float64Array(n), G = new Float64Array(n), STA = new Float64Array(n);
  const tmp = {};
  let zPrev = NaN;
  const useSurface = app.viewer.pickables.length > 0;
  for (let i = 0; i < n; i++) {
    const p = drive._point(i * step, tmp);
    E[i] = p.E; N[i] = p.N; STA[i] = p.sta; G[i] = p.g;
    let z = NaN;
    if (useSurface) z = app.surfaceZ(p.E, p.N, Number.isFinite(p.z) ? p.z : zPrev);
    if (!Number.isFinite(z)) z = Number.isFinite(p.z) ? p.z : zPrev;
    Z[i] = Number.isFinite(z) ? z : 0;
    zPrev = Z[i];
    if (i % 200 === 0) { onProgress?.(0.15 * (i / n)); await yieldUI(); if (signal?.aborted) throw new Error('Cancelled'); }
  }
  const coords = app.coords;
  const eye = new THREE.Vector3(), tgt = new THREE.Vector3(), dir = new THREE.Vector3();
  const maxSteps = Math.ceil(o.maxDist / step);
  const every = Math.max(1, Math.round(o.interval / step));
  const samples = [];
  const blocked = (i, j) => {
    coords.toScene(E[i], N[i], Z[i] + o.eye, eye);
    coords.toScene(E[j], N[j], Z[j] + o.object, tgt);
    dir.subVectors(tgt, eye);
    const L = dir.length();
    if (L < 1e-6) return false;
    if (useSurface) {
      const hit = app.viewer.raycastFirst(eye, dir, L - 0.3, app.hitFilter);
      if (hit && hit.distance > 0.3) return true;
    } else {
      // profile-only check: the sight line must stay above the road between eye and object
      for (let k = i + 1; k < j; k++) {
        const t = (k - i) / (j - i);
        const zl = Z[i] + o.eye + (Z[j] + o.object - Z[i] - o.eye) * t;
        if (zl < Z[k]) return true;
      }
    }
    return false;
  };
  const coarse = Math.max(1, Math.round((isImperial(units) ? 20 : 6) / step));
  for (let i = 0; i < n; i += every) {
    let lastOk = i;
    let j = i + coarse;
    let hitBlock = false;
    for (; j <= Math.min(n - 1, i + maxSteps); j += coarse) {
      if (blocked(i, j)) { hitBlock = true; break; }
      lastOk = j;
    }
    if (hitBlock && coarse > 1) {
      for (let k = lastOk + 1; k < j; k++) { if (blocked(i, k)) break; lastOk = k; }
    }
    const reachedEnd = !hitBlock && j > n - 1 && i + maxSteps > n - 1;
    const available = (lastOk - i) * step;
    // grade averaged over the braking distance
    const gi = G[i];
    const required = requiredSSD(o.speed, gi, o, units);
    samples.push({ d: i * step, sta: STA[i], available, required, ok: available >= required || (reachedEnd && available < required ? null : false), grade: gi, endLimited: reachedEnd });
    if (samples.length % 10 === 0) { onProgress?.(0.15 + 0.85 * (i / n)); await yieldUI(); if (signal?.aborted) throw new Error('Cancelled'); }
  }
  for (const s of samples) if (s.ok === null) s.ok = true; // limited by the end of the route, not by an obstruction
  // group deficient runs
  const deficient = [];
  let run = null;
  for (const s of samples) {
    if (!s.ok) { if (!run) run = { from: s, to: s, worst: s }; else { run.to = s; if (s.available - s.required < run.worst.available - run.worst.required) run.worst = s; } }
    else if (run) { deficient.push(run); run = null; }
  }
  if (run) deficient.push(run);
  onProgress?.(1);
  return { samples, deficient, options: { ...o }, offset: drive.settings.offset, routeName: route.name, step };
}

/** Draw available vs required along the route on a canvas. */
export function drawSightChart(canvas, res, units) {
  const dpr = window.devicePixelRatio || 1;
  const w = canvas.clientWidth, h = canvas.clientHeight;
  canvas.width = w * dpr; canvas.height = h * dpr;
  const g = canvas.getContext('2d');
  g.scale(dpr, dpr);
  g.clearRect(0, 0, w, h);
  const S = res.samples;
  if (!S.length) return;
  const pad = { l: 38, r: 8, t: 8, b: 18 };
  const maxY = Math.max(...S.map((s) => Math.max(s.available, s.required))) * 1.08 || 1;
  const d0 = S[0].d, d1 = S[S.length - 1].d || 1;
  const X = (d) => pad.l + ((d - d0) / Math.max(1e-9, d1 - d0)) * (w - pad.l - pad.r);
  const Y = (v) => h - pad.b - (v / maxY) * (h - pad.t - pad.b);
  g.font = '10px system-ui'; g.fillStyle = '#8d9aa7'; g.strokeStyle = '#2a3541'; g.lineWidth = 1;
  for (let k = 0; k <= 4; k++) {
    const v = (maxY * k) / 4, y = Y(v);
    g.beginPath(); g.moveTo(pad.l, y); g.lineTo(w - pad.r, y); g.stroke();
    g.fillText(Math.round(v).toString(), 4, y + 3);
  }
  // deficient shading
  g.fillStyle = 'rgba(255,107,94,0.18)';
  for (const r of res.deficient) g.fillRect(X(r.from.d) - 1, pad.t, Math.max(2, X(r.to.d) - X(r.from.d) + 2), h - pad.t - pad.b);
  const line = (key, color, width) => {
    g.strokeStyle = color; g.lineWidth = width; g.beginPath();
    S.forEach((s, i) => { const x = X(s.d), y = Y(s[key]); if (i) g.lineTo(x, y); else g.moveTo(x, y); });
    g.stroke();
  };
  line('available', '#3b9eff', 1.6);
  line('required', '#f5b942', 1.4);
  g.fillStyle = '#3b9eff'; g.fillText('available', w - 110, 16);
  g.fillStyle = '#f5b942'; g.fillText('required', w - 52, 16);
  void units;
}
