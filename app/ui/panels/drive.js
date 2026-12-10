import { h, button, select, check, range, row, num, text, clear, toast } from '../dom.js';
import { fmtNum } from '../../core/util.js';
import { isImperial, speedLabel, parseStation, fmtStation } from '../../core/units.js';

export function heightPresets(units) {
  return isImperial(units)
    ? [{ label: 'Car', v: 3.5 }, { label: 'Truck', v: 7.6 }, { label: 'Bus', v: 6.5 }, { label: '50', v: 50 }, { label: '100', v: 100 }, { label: '200', v: 200 }]
    : [{ label: 'Car', v: 1.08 }, { label: 'Truck', v: 2.33 }, { label: 'Bus', v: 2 }, { label: '15', v: 15 }, { label: '30', v: 30 }, { label: '60', v: 60 }];
}
export const maxHeight = (u) => (isImperial(u) ? 200 : 61);
export const maxSpeed = (u) => (isImperial(u) ? 100 : 160);
export const laneWidth = (u) => (isImperial(u) ? 12 : 3.6);

export function drivePanel(app) {
  const el = h('div');
  const d = app.drive, s = d.settings;
  let refs = {};

  let quiet = false;
  function emit() { d.touch(); app.bus.emit('drive-settings'); }
  /** Notify others without re-rendering this panel (keeps a slider usable while dragging). */
  function emitQuiet() { d.touch(); quiet = true; try { app.bus.emit('drive-settings'); } finally { quiet = false; } }

  function render() {
    clear(el);
    const u = app.units, lu = app.unitLabel;
    el.append(h('h3', null, 'Route'));
    const opts = app.routeOptions();
    if (!opts.length) { el.append(h('div', { class: 'empty' }, 'Load a LandXML file with alignments to drive.')); return; }
    el.append(row('Drive along', select(opts, app.activeRouteKey || opts[0].value, (v) => app.setActiveRoute(v), { class: 'grow' })));
    const dirGroup = h('div', { class: 'btn-group' },
      button('Ahead on station', () => app.setDirection(true), { cls: 'small' + (s.ahead ? ' on' : '') }),
      button('Back on station', () => app.setDirection(false), { cls: 'small' + (!s.ahead ? ' on' : '') }));
    el.append(row('Direction', dirGroup));

    el.append(h('h3', null, 'Position'));
    // offset: magnitude + side
    const side = s.offset > 0.0001 ? 'RT' : s.offset < -0.0001 ? 'LT' : 'CL';
    const mag = num(+Math.abs(s.offset).toFixed(2), (v) => { const sg = s.offset < 0 ? -1 : 1; s.offset = Math.abs(v) * (side === 'CL' ? 1 : sg); emit(); }, { width: '80px', min: 0, step: 0.5 });
    const sideGroup = h('div', { class: 'btn-group' },
      button('LT', () => { s.offset = -Math.abs(s.offset || laneWidth(u) / 2); emit(); }, { cls: 'small' + (side === 'LT' ? ' on' : ''), title: 'Left of stationing direction' }),
      button('CL', () => { s.offset = 0; emit(); }, { cls: 'small' + (side === 'CL' ? ' on' : ''), title: 'On the alignment' }),
      button('RT', () => { s.offset = Math.abs(s.offset || laneWidth(u) / 2); emit(); }, { cls: 'small' + (side === 'RT' ? ' on' : ''), title: 'Right of stationing direction' }));
    el.append(row('Offset', mag, h('span', { class: 'unit' }, lu), sideGroup));
    const lw = laneWidth(u);
    el.append(row('', h('div', { class: 'wrap' }, ...[-2.5, -1.5, -0.5, 0.5, 1.5, 2.5].map((k) => button(`${k < 0 ? 'LT' : 'RT'} ${fmtNum(Math.abs(k * lw), u === 'm' ? 1 : 0)}`, () => { s.offset = k * lw; emit(); }, { cls: 'small', title: 'Lane centers for ' + lw + ' ' + lu + ' lanes' })))));
    el.append(h('p', { class: 'hint' }, 'Offset is measured from the alignment, left/right looking up-station — it stays on the same side when you drive back on station.'));

    const hv = h('span', { class: 'val' }, `${fmtNum(s.height, 1)} ${lu}`);
    const hr = range(s.height, 0, maxHeight(u), u === 'm' ? 0.1 : 0.5, (v) => { s.height = v; hv.textContent = `${fmtNum(v, 1)} ${lu}`; emitQuiet(); });
    el.append(row('Eye height', hr, hv));
    el.append(row('', h('div', { class: 'wrap' }, ...heightPresets(u).map((p) => button(p.label, () => { s.height = p.v; emit(); }, { cls: 'small' + (Math.abs(s.height - p.v) < 1e-6 ? ' on' : '') })))));
    el.append(row('Height above', select([{ value: 'profile', label: 'Profile grade (PGL)' }, { value: 'surface', label: 'Model surface under the car' }], s.heightRef, (v) => { s.heightRef = v; emit(); }, { class: 'grow' })));

    el.append(h('h3', null, 'Speed'));
    const sv = h('span', { class: 'val' }, `${fmtNum(s.speed, 0)} ${speedLabel(u)}`);
    el.append(row('Speed', range(s.speed, 0, maxSpeed(u), 1, (v) => { s.speed = v; sv.textContent = `${fmtNum(v, 0)} ${speedLabel(u)}`; emitQuiet(); }), sv));
    el.append(row('', h('div', { class: 'wrap' }, ...(isImperial(u) ? [15, 25, 35, 45, 55, 70] : [30, 50, 70, 90, 110]).map((v) => button(String(v), () => { s.speed = v; app.bus.emit('drive-settings'); }, { cls: 'small' + (s.speed === v ? ' on' : '') })))));
    const la = h('span', { class: 'val' }, `${s.lookAhead.toFixed(1)} s`);
    el.append(row('Look ahead', range(s.lookAhead, 0.3, 4, 0.1, (v) => { s.lookAhead = v; la.textContent = `${v.toFixed(1)} s`; emitQuiet(); }), la));
    el.append(row('At the end', h('label', { class: 'wrap', style: { alignItems: 'center' } }, check(s.loop, (v) => { s.loop = v; }), 'loop back to the start')));

    el.append(h('h3', null, 'Go'));
    const staIn = text('', null, { placeholder: 'Station e.g. 105+00', class: 'grow' });
    staIn.addEventListener('keydown', (e) => { if (e.key === 'Enter') go(); });
    const go = () => {
      const v = parseStation(staIn.value, u);
      if (!Number.isFinite(v)) return toast('Enter a station like 105+00', 'warn');
      if (!d.active) { app.startDrive(); d.pause(); }
      if (!d.seekStation(v)) toast('That station is not on this route.', 'warn');
    };
    el.append(row('Jump to station', staIn, button('Go', go, { cls: 'small' })));
    el.append(h('div', { class: 'wrap', style: { marginTop: '8px' } },
      button(d.active ? (d.playing ? 'Pause' : 'Resume') : 'Start drive', () => { if (!d.active) app.startDrive(); else d.toggle(); }, { cls: 'primary', iconName: d.playing ? 'pause' : 'play' }),
      button('Stop', () => d.stop(), { disabled: !d.active, iconName: 'stop' })));
    if (d.state && Number.isFinite(d.state.sta)) el.append(h('p', { class: 'hint' }, `Now at ${fmtStation(d.state.sta, u)}`));
    el.append(h('p', { class: 'hint' }, 'While paused: drag to look around, wheel to zoom, or switch to "Orbit car" at the top of the view. Resume returns to the driver view.'));
    refs = { hv, sv };
  }

  app.bus.on('drive-settings', () => { if (!quiet) render(); });
  for (const ev of ['route-changed', 'alignments-changed', 'routes-changed', 'units-changed', 'drive-play', 'drive-stop']) app.bus.on(ev, render);
  render();
  void refs;
  return { id: 'drive', title: 'Drive', el };
}
