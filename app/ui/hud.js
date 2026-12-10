// Live readout while driving: station, offset, elevations, grade, speed and geometry.

import { h, button } from './dom.js';
import { fmtNum } from '../core/util.js';
import { fmtStation, fmtOffset, fmtGrade, speedLabel } from '../core/units.js';

export function createHUD(app, viewport) {
  const name = h('div', { class: 'hud-name' });
  const big = h('div', { class: 'hud-big' });
  const grid = h('div', { class: 'hud-grid' });
  const geom = h('div', { class: 'hud-geom' });
  const hud = h('div', { id: 'hud', class: 'overlay glass' }, name, big, grid, geom);

  // camera mode chip (driver / look / orbit car / free)
  const mk = (label, iconName, title, fn) => button(label, fn, { cls: 'small', iconName, title });
  const bDrive = mk('Driver view', 'car', 'Driver view (V) — resumes looking straight ahead', () => {
    if (app.drive.playing) app.rig.resetLook();
    else { app.rig.resetLook(); app.rig.setMode('look'); }
  });
  const bLook = mk('Look around', 'look', 'Paused: drag to look, wheel to zoom', () => { app.drive.pause('look'); app.rig.setMode('look'); });
  const bOrbit = mk('Orbit car', 'orbit', 'Paused: orbit around the vehicle (O)', () => { app.drive.pause('vehicle'); app.rig.setMode('vehicle'); });
  const bFree = mk('Exit drive', 'close', 'Stop driving and return to the free camera (Esc)', () => app.drive.stop());
  const chip = h('div', { id: 'modechip', class: 'overlay glass' }, bDrive, bLook, bOrbit, bFree);
  viewport.append(hud, chip);

  const setChip = () => {
    const m = app.rig.mode, active = app.drive.active;
    chip.classList.toggle('show', active);
    hud.classList.toggle('show', active && !!app.drive.state);
    bDrive.classList.toggle('on', m === 'drive' || (m === 'look' && app.rig.lookYaw === 0 && app.rig.lookPitch === 0 && app.viewer.camera.fov === app.rig.baseFov));
    bLook.classList.toggle('on', m === 'look' && !bDrive.classList.contains('on'));
    bOrbit.classList.toggle('on', m === 'vehicle');
  };

  let last = 0;
  const kv = (k, v) => [h('span', { class: 'k' }, k), h('span', { class: 'v' }, v)];
  function update(st) {
    const now = performance.now();
    if (now - last < 80 && app.drive.playing) return;
    last = now;
    if (!st) return;
    const u = app.units, lu = app.unitLabel, d = app.drive;
    hud.classList.toggle('show', d.active);
    name.textContent = st.alignmentName + (st.conn ? ' (connector)' : '');
    big.textContent = Number.isFinite(st.sta) ? fmtStation(st.sta, u) : '—';
    grid.replaceChildren(
      ...kv('Offset', fmtOffset(st.offset, u, 1)),
      ...kv('Speed', `${fmtNum(d.settings.speed, 0)} ${speedLabel(u)}${d.playing ? '' : ' · paused'}`),
      ...kv('Eye height', `${fmtNum(d.settings.height, 1)} ${lu} above ${d.settings.heightRef === 'profile' && Number.isFinite(st.profileZ) ? 'PGL' : 'surface'}`),
      ...kv('Road elev.', `${fmtNum(st.zBase, 2)} ${lu}`),
      ...kv('Grade', fmtGrade(st.grade, 2)),
      ...kv('Direction', st.dirSta > 0 ? 'Ahead on station' : 'Back on station'),
    );
    const a = app.alignmentById(st.alignmentId);
    let g = '';
    if (a && Number.isFinite(st.sta)) {
      const s = a.h.distanceAt(st.sta);
      g = a.h.describeAt(s, u);
      const p = app.profileOf(a);
      if (p) g += ' · ' + p.describeAt(a.h.internalStation(s));
    }
    geom.textContent = g;
  }

  app.bus.on('drive-state', update);
  app.bus.on('camera-mode', setChip);
  app.bus.on('drive-play', () => { setChip(); update(app.drive.state); });
  app.bus.on('drive-stop', setChip);
  app.bus.on('fov', setChip);
  app.bus.on('drive-settings', () => update(app.drive.state));
  setInterval(setChip, 500);
  return hud;
}
