// On-screen drive controls: play/pause, scrubber, direction, speed, offset, height, record.

import { h, button, icon, range } from './dom.js';
import { fmtNum } from '../core/util.js';
import { fmtStation, speedLabel } from '../core/units.js';
import { heightPresets, maxHeight, maxSpeed, laneWidth } from './panels/drive.js';

export function createDriveBar(app, viewport) {
  const d = app.drive, s = d.settings;
  const play = button('', () => { if (!d.active) app.startDrive(); else d.toggle(); }, { cls: 'primary play', iconName: 'play', title: 'Play / pause (Space)' });
  const stop = button('', () => d.stop(), { cls: 'icon', iconName: 'stop', title: 'Stop driving (Esc)' });
  const scrub = range(0, 0, 1000, 1, (v) => { if (d.route) { if (d.playing) d.pause(); d.seek((v / 1000) * d.route.length); } });
  const sta0 = h('span', { class: 'db-sta' }), sta1 = h('span', { class: 'db-sta' });
  const dirBtn = button('', () => app.setDirection(!s.ahead), { cls: 'small', iconName: 'swap', title: 'Drive ahead / back on station' });

  const speedVal = h('span', { class: 'val' });
  const speed = range(s.speed, 0, maxSpeed(app.units), 1, (v) => { s.speed = v; sync(); app.bus.emit('drive-settings'); });
  const off = h('input', { type: 'number', step: '0.5', title: 'Offset: negative = left (LT), positive = right (RT) of stationing' });
  off.addEventListener('change', () => { const v = parseFloat(off.value); if (Number.isFinite(v)) { s.offset = v; d.touch(); app.bus.emit('drive-settings'); } });
  const laneL = button('◀', () => { s.offset = +(s.offset - laneWidth(app.units)).toFixed(3); d.touch(); app.bus.emit('drive-settings'); }, { cls: 'small icon', title: 'One lane left (←)' });
  const laneR = button('▶', () => { s.offset = +(s.offset + laneWidth(app.units)).toFixed(3); d.touch(); app.bus.emit('drive-settings'); }, { cls: 'small icon', title: 'One lane right (→)' });
  const offSide = h('span', { class: 'val', style: { minWidth: '22px' } });
  const hVal = h('span', { class: 'val' });
  const height = range(s.height, 0, maxHeight(app.units), 0.5, (v) => { s.height = v; d.touch(); sync(); app.bus.emit('drive-settings'); });
  const presetBox = h('span', { class: 'wrap' });
  const rec = button('', () => {
    const r = app.recorder;
    if (!r) return;
    if (r.active) r.stop(); else r.start({ overlay: true });
  }, { cls: 'icon rec', iconName: 'rec', title: 'Record the drive (WebM)' });

  const bar = h('div', { id: 'drivebar', class: 'overlay glass' },
    h('div', { class: 'db-scrub' }, play, stop, sta0, scrub, sta1, rec),
    h('div', { class: 'db-row' },
      h('span', { class: 'ctl' }, dirBtn, h('span', { class: 'val dir' })),
      h('span', { class: 'ctl' }, 'Speed', speed, speedVal),
      h('span', { class: 'ctl' }, 'Offset', laneL, off, laneR, offSide),
      h('span', { class: 'ctl' }, 'Height', height, hVal, presetBox)));
  viewport.append(bar);

  function sync() {
    const u = app.units;
    bar.classList.toggle('show', !!d.route && app.alignments.length > 0);
    play.replaceChildren(icon(d.playing ? 'pause' : 'play'));
    stop.disabled = !d.active;
    speed.max = String(maxSpeed(u));
    speed.value = String(s.speed);
    speedVal.textContent = `${fmtNum(s.speed, 0)} ${speedLabel(u)}`;
    if (document.activeElement !== off) off.value = String(+s.offset.toFixed(2));
    offSide.textContent = Math.abs(s.offset) < 0.005 ? 'CL' : s.offset > 0 ? 'RT' : 'LT';
    height.max = String(maxHeight(u));
    height.value = String(s.height);
    hVal.textContent = `${fmtNum(s.height, 1)} ${app.unitLabel}`;
    bar.querySelector('.dir').textContent = s.ahead ? 'Ahead' : 'Back';
    presetBox.replaceChildren(...heightPresets(u).slice(0, 4).map((p) => button(p.label, () => { s.height = p.v; d.touch(); sync(); app.bus.emit('drive-settings'); }, { cls: 'small' + (Math.abs(s.height - p.v) < 1e-6 ? ' on' : '') })));
    rec.classList.toggle('on', !!app.recorder?.active);
  }

  function syncPos(st) {
    if (!d.route) return;
    if (document.activeElement !== scrub) scrub.value = String(Math.round((d.d / Math.max(1e-9, d.route.length)) * 1000));
    const r = d.route;
    let a = NaN, b = NaN;
    for (let i = 0; i < r.n && !Number.isFinite(a); i++) a = r.sta[i];
    for (let i = r.n - 1; i >= 0 && !Number.isFinite(b); i--) b = r.sta[i];
    sta0.textContent = fmtStation(a, app.units, 0);
    sta1.textContent = fmtStation(b, app.units, 0);
    void st;
  }

  let last = 0;
  app.bus.on('drive-state', (st) => { const now = performance.now(); if (now - last > 100) { last = now; syncPos(st); } });
  for (const ev of ['drive-settings', 'drive-play', 'drive-stop', 'drive-route', 'units-changed', 'alignments-changed', 'recording']) app.bus.on(ev, () => { sync(); syncPos(); });
  sync();
  return bar;
}
