// Construction equipment and crews inside the zones under construction, chosen by stage and placed on level
// ground away from the zone edges, lined up with the nearest alignment where the machine works along the road.

import { rng, hashStr, distToRing, ringBounds, ringArea } from './geom2d.js';

export const EQUIPMENT = {
  excavator: { name: 'Hydraulic excavator', len: 32, along: false },
  dozer: { name: 'Crawler dozer', len: 20, along: true },
  dump_truck: { name: 'Dump truck', len: 26, along: true },
  articulated_hauler: { name: 'Articulated hauler', len: 34, along: true },
  motor_grader: { name: 'Motor grader', len: 30, along: true },
  padfoot_roller: { name: 'Padfoot roller', len: 20, along: true },
  smooth_roller: { name: 'Smooth drum roller', len: 20, along: true },
  water_truck: { name: 'Water truck', len: 28, along: true },
  asphalt_paver: { name: 'Asphalt paver', len: 22, along: true },
  tandem_roller: { name: 'Tandem roller', len: 15, along: true },
  wheel_loader: { name: 'Wheel loader', len: 28, along: false },
  pickup: { name: 'Pickup truck', len: 19, along: false },
  light_tower: { name: 'Light tower', len: 12, along: false },
};

const BY_STAGE = {
  clearing: ['excavator', 'dozer', 'dump_truck', 'wheel_loader', 'dump_truck'],
  earthwork: ['dozer', 'excavator', 'articulated_hauler', 'padfoot_roller', 'motor_grader', 'dump_truck', 'water_truck'],
  base: ['motor_grader', 'smooth_roller', 'dump_truck', 'water_truck', 'wheel_loader'],
  pavement: ['asphalt_paver', 'tandem_roller', 'dump_truck', 'tandem_roller', 'dump_truck'],
  final: ['pickup', 'light_tower'],
};

export function placeSite(ctx) {
  const { app, ph, p, G, zst, zVis, ft } = ctx, S = ph.settings;
  const equipment = [], crews = [];
  if (!S.equipment && !S.crews) return { equipment, crews };
  const roads = app.alignments.filter((a) => !ph.motOf(a) && a.visible !== false);
  const tangent = (x, y) => {
    let best = null;
    for (const a of roads) { const pr = a.h.project(x, y); if (!best || pr.dist < best.dist) best = pr; }
    return best && best.dist < 400 * ft ? best.theta : null;
  };
  const level = (x, y) => {
    const z = G.sample(zVis, x, y), d = 4 * ft;
    const gx = (G.sample(zVis, x + d, y) - G.sample(zVis, x - d, y)) / (2 * d), gy = (G.sample(zVis, x, y + d) - G.sample(zVis, x, y - d)) / (2 * d);
    return { z, ok: Number.isFinite(z) && Math.hypot(gx, gy) < 0.12 };
  };
  ph.zones.forEach((zone, zi) => {
    if (zst[zi] !== 3) return;
    const r = rng(hashStr(zone.id + ':' + p)), b = ringBounds(zone.ring), area = Math.abs(ringArea(zone.ring)) / (ft * ft);
    const inside = (x, y, m) => { const c = G.at(x, y); return c >= 0 && ctx.zoneIdx[c] === zi && distToRing(x, y, zone.ring) >= m * ft; };
    const list = BY_STAGE[zone.stage] || BY_STAGE.earthwork;
    const sets = Math.max(1, Math.min(3, Math.round(area / 70000)));
    const want = Math.min(list.length * sets, 2 + 2 * sets);
    const placed = [];
    const spot = (minEdge, minSep) => {
      for (let t = 0; t < 300; t++) {
        const x = b.x0 + r() * (b.x1 - b.x0), y = b.y0 + r() * (b.y1 - b.y0);
        if (!inside(x, y, minEdge)) continue;
        if (placed.some((q) => Math.hypot(q.x - x, q.y - y) < minSep * ft)) continue;
        const lv = level(x, y);
        if (!lv.ok) continue;
        return { x, y, z: lv.z };
      }
      return null;
    };
    if (S.equipment) {
      for (let k = 0; k < want; k++) {
        const type = list[k % list.length], s = spot(14, 50);
        if (!s) break;
        const th = tangent(s.x, s.y), info = EQUIPMENT[type];
        const yaw = info.along && th != null ? th + (r() < 0.5 ? 0 : Math.PI) + (r() - 0.5) * 0.15 : r() * 6.283;
        const e = { type, x: s.x, y: s.y, z: s.z, yaw, zone: zone.id, work: r() };
        placed.push(e);
        equipment.push(e);
        // a paver works with a truck feeding it and a roller behind
        if (type === 'asphalt_paver') {
          for (const [kind, back] of [['dump_truck', -26], ['tandem_roller', 70]]) {
            const x = s.x - Math.cos(yaw) * back * ft, y = s.y - Math.sin(yaw) * back * ft;
            if (inside(x, y, 8)) { const q = { type: kind, x, y, z: level(x, y).z, yaw, zone: zone.id, work: r() }; placed.push(q); equipment.push(q); }
          }
        }
      }
      // the crew's pickup, parked near the edge
      const s = spot(10, 40);
      if (s) { const q = { type: 'pickup', x: s.x, y: s.y, z: s.z, yaw: r() * 6.283, zone: zone.id, work: 0 }; placed.push(q); equipment.push(q); }
    }
    if (S.crews) {
      const poses = ['stand', 'shovel', 'point', 'walk', 'grade_check', 'stand'];
      const add = (x, y, face) => {
        if (!inside(x, y, 3)) return;
        const lv = level(x, y);
        if (!Number.isFinite(lv.z)) return;
        crews.push({ type: 'worker', pose: poses[Math.floor(r() * poses.length)], x, y, z: lv.z, yaw: face, vest: r() < 0.6 ? 'orange' : 'lime', hat: r() < 0.7 ? 'white' : 'yellow', zone: zone.id });
      };
      for (const e of [...placed]) {
        if (e.type === 'light_tower') continue;
        const n = 1 + Math.floor(r() * 2);
        for (let i = 0; i < n; i++) {
          const a = r() * 6.283, d = (14 + r() * 14) * ft, x = e.x + Math.cos(a) * d, y = e.y + Math.sin(a) * d;
          add(x, y, Math.atan2(e.y - y, e.x - x) + (r() - 0.5) * 0.8);
        }
      }
      const s = spot(8, 25);
      if (s) for (let i = 0; i < 3; i++) add(s.x + (r() - 0.5) * 12 * ft, s.y + (r() - 0.5) * 12 * ft, r() * 6.283);
    }
  });
  return { equipment, crews };
}
