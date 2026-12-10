// Measuring: point information (coordinates, station/offset) and multi-point distances.

import * as THREE from 'three';
import { fmtNum } from '../core/util.js';
import { fmtStation, fmtOffset, fmtGrade } from '../core/units.js';

/** Station/offset of a world point against the nearest visible alignment. */
export function stationOffset(app, E, N, Z) {
  let best = null;
  for (const a of app.alignments) {
    if (!a.visible) continue;
    const p = a.h.project(E, N);
    if (!best || p.dist < best.p.dist) best = { a, p };
  }
  if (!best) return null;
  const { a, p } = best;
  const sta = a.h.stationAt(p.s);
  const prof = app.profileOf(a);
  const pgl = prof ? prof.elevationAt(a.h.internalStation(p.s)) : NaN;
  return { alignment: a, sta, offset: p.offset, s: p.s, pgl, dz: Number.isFinite(pgl) && Number.isFinite(Z) ? Z - pgl : NaN, onAlignment: p.onAlignment };
}

export function describePoint(app, w) {
  const u = app.units;
  const so = stationOffset(app, w[0], w[1], w[2]);
  const lines = [`E ${fmtNum(w[0], 3)}  N ${fmtNum(w[1], 3)}  Z ${fmtNum(w[2], 3)}`];
  if (so) {
    lines.push(`${so.alignment.name}: ${fmtStation(so.sta, u)}, ${fmtOffset(so.offset, u)}${so.onAlignment ? '' : ' (beyond ends)'}`);
    if (Number.isFinite(so.dz)) lines.push(`${fmtNum(Math.abs(so.dz), 2)} ${app.unitLabel} ${so.dz >= 0 ? 'above' : 'below'} profile grade`);
  }
  return { lines, so };
}

export class MeasureTool {
  constructor(app) {
    this.app = app;
    this.points = []; // world [E,N,Z]
    this.mode = 'distance';
    this.result = null;
  }

  start(mode = 'distance') {
    this.mode = mode;
    this.clear(false);
    const app = this.app;
    app.setTool({
      name: 'measure',
      hint: mode === 'point' ? 'Click anywhere on the model for coordinates and station/offset. Esc to finish.' : 'Click points on the model to measure (snaps to surfaces). Esc to finish.',
      click: ({ hit, ndc }) => {
        let w = null;
        if (hit) w = app.coords.fromScene(hit.point);
        else {
          const ap = app.pickAlignmentPoint(ndc, 20);
          if (ap) w = [ap.E, ap.N, ap.Z];
        }
        if (!w) return;
        if (this.mode === 'point') this.points = [w]; else this.points.push(w);
        this.update();
      },
      cancel: () => {},
    });
  }

  update() {
    const app = this.app, av = app.alignView, u = app.unitLabel;
    av.clearTool('measure');
    const sc = this.points.map((w) => app.coords.toScene(w[0], w[1], w[2]));
    sc.forEach((p, i) => av.addToolPoint('measure', p, { color: 0x4fd18b, size: 0.9, text: this.mode === 'point' ? '' : String(i + 1) }));
    const segs = [];
    let total = 0, totalH = 0;
    for (let i = 1; i < this.points.length; i++) {
      const a = this.points[i - 1], b = this.points[i];
      const dh = Math.hypot(b[0] - a[0], b[1] - a[1]), dz = b[2] - a[2], d3 = Math.hypot(dh, dz);
      total += d3; totalH += dh;
      segs.push({ d3, dh, dz, slope: dh > 1e-9 ? dz / dh : NaN });
      const mid = sc[i - 1].clone().add(sc[i]).multiplyScalar(0.5);
      av.addToolLabel('measure', mid, `${fmtNum(d3, 2)} ${u}  (H ${fmtNum(dh, 2)}, V ${dz >= 0 ? '+' : ''}${fmtNum(dz, 2)}${Number.isFinite(dz / dh) ? ', ' + fmtGrade(dz / dh, 1) : ''})`);
    }
    if (sc.length >= 2) av.addToolLine('measure', sc, { color: 0x4fd18b, width: 3 });
    const info = this.points.length ? describePoint(app, this.points[this.points.length - 1]) : null;
    if (this.mode === 'point' && sc[0] && info) av.addToolLabel('measure', sc[0], info.lines.join('  ·  '));
    this.result = { segs, total, totalH, info, count: this.points.length };
    app.bus.emit('measure', this.result);
  }

  undo() { this.points.pop(); this.update(); }

  clear(stop = true) {
    this.points = [];
    this.result = null;
    this.app.alignView.clearTool('measure');
    if (stop && this.app.tool?.name === 'measure') this.app.setTool(null);
    this.app.bus.emit('measure', null);
  }
}

export { THREE };
