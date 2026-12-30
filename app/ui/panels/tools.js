import { h, button, select, check, row, num, text, clear, section, toast } from '../dom.js';
import { fmtNum } from '../../core/util.js';
import { fmtStation, isImperial, speedLabel } from '../../core/units.js';
import { MeasureTool } from '../../tools/measure.js';
import { checkSightDistance, drawSightChart, SIGHT_DEFAULTS_US, SIGHT_DEFAULTS_SI } from '../../tools/sight.js';
import { LiveRecorder, renderSmoothVideo, smoothRenderSupported } from '../../tools/recorder.js';
import { IMAGERY_SOURCES } from '../../geo/imagery.js';
import { crsLabel } from '../../geo/crs.js';

export function toolsPanel(app) {
  const el = h('div');
  const measure = new MeasureTool(app);
  const recorder = new LiveRecorder(app);
  app.recorder = recorder;
  app.measure = measure;
  let sightRes = null, sightOpts = null, sightAbort = null;
  const recOpts = { size: '1920x1080', fps: 30, overlay: true, title: '', toSta: '' };

  // ------------------------------------------------------------------ measure
  const measureBox = h('div');
  function renderMeasure() {
    clear(measureBox);
    const r = measure.result;
    measureBox.append(h('div', { class: 'wrap' },
      button('Distance', () => measure.start('distance'), { cls: 'small' + (app.tool?.name === 'measure' && measure.mode === 'distance' ? ' on' : ''), iconName: 'ruler' }),
      button('Point info', () => measure.start('point'), { cls: 'small' + (app.tool?.name === 'measure' && measure.mode === 'point' ? ' on' : ''), iconName: 'pin' }),
      button('Undo', () => measure.undo(), { cls: 'small', disabled: !measure.points.length }),
      button('Clear', () => measure.clear(), { cls: 'small', disabled: !measure.points.length })));
    if (r && r.count) {
      const u = app.unitLabel;
      const kv = h('div', { class: 'kv', style: { marginTop: '6px' } });
      if (measure.mode === 'distance' && r.segs.length) {
        const last = r.segs[r.segs.length - 1];
        kv.append(h('span', { class: 'k' }, 'Total'), h('span', { class: 'v' }, `${fmtNum(r.total, 2)} ${u} (plan ${fmtNum(r.totalH, 2)})`));
        kv.append(h('span', { class: 'k' }, 'Last segment'), h('span', { class: 'v' }, `${fmtNum(last.d3, 2)} · H ${fmtNum(last.dh, 2)} · V ${last.dz >= 0 ? '+' : ''}${fmtNum(last.dz, 2)}`));
      }
      if (r.info) r.info.lines.forEach((l, i) => kv.append(h('span', { class: 'k' }, i === 0 ? 'Point' : ''), h('span', { class: 'v' }, l)));
      measureBox.append(kv);
    }
  }
  app.bus.on('measure', renderMeasure);
  app.bus.on('tool-changed', renderMeasure);
  app.bus.on('origin-changed', () => { if (measure.points.length) measure.update(); });

  // ------------------------------------------------------------------ cross section
  const xsBox = h('div');
  function renderXS() {
    clear(xsBox);
    const xs = app.xsection;
    if (!xs) return;
    xsBox.append(h('p', { class: 'hint' }, 'Cuts the model at right angles to an alignment and shows the section below the 3D view. Step along the stationing, click two points to measure horizontal and vertical distance and slope; straight pieces get their cross slope.'));
    xsBox.append(h('div', { class: 'wrap' },
      button(xs.open ? 'Close cross section' : 'Open cross section', () => xs.toggle(), { cls: 'small' + (xs.open ? ' on' : ' primary'), iconName: 'ruler', disabled: !app.alignments.length && !xs.open }),
      button('Pick station', () => xs.pickIn3D(), { cls: 'small' + (app.tool?.name === 'xsection-pick' ? ' on' : ''), iconName: 'pin', disabled: !app.alignments.length, title: 'Click the model or an alignment to put the section there' })));
    if (!app.alignments.length) xsBox.append(h('div', { class: 'note info' }, 'Load a LandXML file with alignments first.'));
  }
  app.bus.on('xsection-open', renderXS);
  app.bus.on('alignments-changed', renderXS);
  app.bus.on('tool-changed', renderXS);
  app.bus.on('ready', renderXS); // the section panel is created after the side panels

  // ------------------------------------------------------------------ sight distance
  const sightBox = h('div');
  function renderSight() {
    clear(sightBox);
    const u = app.units, imp = isImperial(u), lu = app.unitLabel;
    if (!sightOpts || sightOpts._units !== u) sightOpts = { ...(imp ? SIGHT_DEFAULTS_US : SIGHT_DEFAULTS_SI), _units: u };
    const o = sightOpts;
    sightBox.append(h('p', { class: 'hint' }, `Stopping sight distance along the drive route in the current lane (offset ${fmtNum(app.drive.settings.offset, 1)} ${lu}). Anything visible in the model can block the view.`));
    sightBox.append(row('Design speed', num(o.speed, (v) => { o.speed = v; }, { width: '70px' }), h('span', { class: 'unit' }, speedLabel(u))));
    sightBox.append(row('Eye / object', num(o.eye, (v) => { o.eye = v; }, { width: '70px' }), num(o.object, (v) => { o.object = v; }, { width: '70px' }), h('span', { class: 'unit' }, lu)));
    sightBox.append(row('Reaction / decel.', num(o.reaction, (v) => { o.reaction = v; }, { width: '70px', title: 'seconds' }), num(o.decel, (v) => { o.decel = v; }, { width: '70px', title: imp ? 'ft/s²' : 'm/s²' }), h('span', { class: 'unit' }, imp ? 's, ft/s²' : 's, m/s²')));
    sightBox.append(row('Every / max.', num(o.interval, (v) => { o.interval = v; }, { width: '70px' }), num(o.maxDist, (v) => { o.maxDist = v; }, { width: '70px' }), h('span', { class: 'unit' }, lu)));
    const runBtn = button(sightAbort ? 'Cancel' : 'Check route', async () => {
      if (sightAbort) { sightAbort.abort(); return; }
      if (!app.drive.route) { toast('Choose a route on the Drive tab first.', 'warn'); return; }
      sightAbort = new AbortController();
      renderSight();
      try {
        sightRes = await app.run('Checking sight distance', (p) => checkSightDistance(app, o, (f) => p('Casting sight lines…', f), sightAbort.signal));
        if (sightRes) drawSightOverlay();
      } finally { sightAbort = null; renderSight(); }
    }, { cls: 'small primary' });
    sightBox.append(h('div', { class: 'wrap' }, runBtn, button('Clear', () => { sightRes = null; app.alignView.clearTool('sight'); renderSight(); }, { cls: 'small', disabled: !sightRes })));
    if (sightRes) {
      const res = sightRes;
      const chart = h('canvas', { class: 'chart' });
      sightBox.append(h('div', { style: { marginTop: '8px' } }, chart));
      requestAnimationFrame(() => drawSightChart(chart, res, u));
      const bad = res.deficient;
      sightBox.append(h('div', { class: bad.length ? 'note' : 'note info' }, bad.length
        ? `${bad.length} location${bad.length > 1 ? 's' : ''} below required SSD (${fmtNum(res.samples[0]?.required ?? 0, 0)} ${lu} on level grade at ${o.speed} ${speedLabel(u)}).`
        : `Available sight distance meets the requirement along ${res.routeName}.`));
      if (bad.length) {
        const list = h('div', { class: 'list' });
        for (const r of bad.slice(0, 50)) {
          const it = h('div', { class: 'item', style: { cursor: 'pointer' } },
            h('span', { class: 'badge bad' }, 'SSD'),
            h('span', { class: 'name' }, `${fmtStation(r.from.sta, u)} – ${fmtStation(r.to.sta, u)}`),
            h('span', { class: 'meta' }, `${fmtNum(r.worst.available, 0)} / ${fmtNum(r.worst.required, 0)} ${lu}`));
          it.addEventListener('click', () => { if (!app.drive.active) { app.startDrive(); } app.drive.pause(); app.drive.seek(r.worst.d); });
          list.append(it);
        }
        sightBox.append(list);
      }
    }
  }

  function drawSightOverlay() {
    const av = app.alignView, res = sightRes, route = app.drive.route;
    av.clearTool('sight');
    if (!res || !route) return;
    const pts = [], cols = [];
    const tmp = {};
    for (const s of res.samples) {
      const p = app.drive._point(s.d, tmp);
      const z = Number.isFinite(p.z) ? p.z : app.surfaceZ(p.E, p.N, NaN);
      pts.push(app.coords.toScene(p.E, p.N, (Number.isFinite(z) ? z : app.coords.Z0) + 1.2));
      const c = s.ok ? [0.31, 0.82, 0.55] : [1, 0.42, 0.37];
      cols.push(...c);
    }
    if (pts.length >= 2) av.addToolLine('sight', pts, { width: 5, vertexColors: cols, ghost: false });
  }

  // ------------------------------------------------------------------ imagery
  const imgBox = h('div');
  function renderImagery() {
    clear(imgBox);
    const aerial = app.aerial, s = aerial.settings, crs = app.project.crs;
    const src = IMAGERY_SOURCES[s.source] || IMAGERY_SOURCES.esri;
    imgBox.append(h('p', { class: 'hint' }, 'Adds aerial photos draped on terrain around the project. It uses the project coordinate system to place them.'));
    imgBox.append(h('div', { class: 'note' }, `Privacy: this downloads map tiles for the project area from ${src.host} and AWS (terrain), so those servers can infer the location. Nothing else is sent.`));
    imgBox.append(row('Coordinates', h('span', { class: crs ? 'grow' : 'grow muted' }, crs ? crsLabel(crs) : 'Not set: choose it in Project ▸ Coordinate system')));
    imgBox.append(row('Source', select(Object.entries(IMAGERY_SOURCES).map(([k, v]) => ({ value: k, label: v.label })), s.source, (v) => { s.source = v; renderImagery(); })));
    imgBox.append(row('Terrain', h('label', { class: 'wrap' }, check(s.terrain, (v) => { s.terrain = v; }), 'use real ground elevations')));
    imgBox.append(row('Lower by', num(s.shift, (v) => { s.shift = v; }, { width: '70px', title: 'Shift the terrain down so it does not poke through the model' }), h('span', { class: 'unit' }, app.unitLabel)));
    imgBox.append(row('Margin', num(s.margin, (v) => { s.margin = v; }, { width: '70px' }), h('span', { class: 'unit' }, app.unitLabel)));
    imgBox.append(h('div', { class: 'wrap' },
      button(aerial.on ? 'Reload imagery' : 'Load imagery', () => aerial.load(), { cls: 'small primary', iconName: 'map', disabled: !crs || aerial.loading }),
      button('Remove', () => aerial.remove(), { cls: 'small', disabled: !aerial.on })));
    if (aerial.layer) imgBox.append(h('div', { class: 'sub muted', style: { marginTop: '6px' } }, `${aerial.layer.crsName} · zoom ${aerial.layer.zoom} · ${aerial.layer.tiles} tiles`));
  }

  // ------------------------------------------------------------------ recording
  const recBox = h('div');
  let renderAbort = null;
  function renderRec() {
    clear(recBox);
    const u = app.units;
    recBox.append(h('p', { class: 'hint' }, 'Record a drive to share. "Smooth MP4" renders every frame at a steady frame rate — it looks perfect even on slow laptops (it takes as long as it takes).'));
    recBox.append(row('Overlay', h('label', { class: 'wrap' }, check(recOpts.overlay, (v) => { recOpts.overlay = v; }), 'station / offset / speed')));
    recBox.append(row('Title', text(recOpts.title, (v) => { recOpts.title = v; }, { placeholder: 'optional, top-right', class: 'grow' })));
    recBox.append(h('div', { class: 'wrap' },
      button(recorder.active ? 'Stop recording' : 'Record live (WebM)', () => {
        if (recorder.active) recorder.stop();
        else { recorder.start({ overlay: recOpts.overlay, title: recOpts.title }); if (!app.drive.active && app.drive.route) app.startDrive(); }
        renderRec();
      }, { cls: 'small' + (recorder.active ? ' on' : ''), iconName: 'rec' })));
    recBox.append(h('h3', null, 'Smooth MP4'));
    recBox.append(row('Size', select(['1280x720', '1920x1080', '2560x1440', '3840x2160'], recOpts.size, (v) => { recOpts.size = v; })));
    recBox.append(row('Frame rate', select(['24', '30', '60'], String(recOpts.fps), (v) => { recOpts.fps = +v; })));
    recBox.append(row('Until station', text(recOpts.toSta, (v) => { recOpts.toSta = v; }, { placeholder: 'end of route', class: 'grow' })));
    const sup = smoothRenderSupported();
    recBox.append(h('div', { class: 'wrap' }, button(renderAbort ? 'Cancel render' : 'Render from current position', async () => {
      if (renderAbort) { renderAbort.abort(); return; }
      if (!app.drive.route) { toast('Choose a route on the Drive tab first.', 'warn'); return; }
      const [w, hh] = recOpts.size.split('x').map(Number);
      let toD;
      if (recOpts.toSta) {
        const { parseStation } = await import('../../core/units.js');
        const sta = parseStation(recOpts.toSta, u);
        const r = app.drive.route;
        let best = -1, bd = Infinity;
        for (let i = 0; i < r.n; i++) { const dd = Math.abs(r.sta[i] - sta); if (dd < bd) { bd = dd; best = i; } }
        if (best >= 0) toD = r.d[best];
      }
      renderAbort = new AbortController();
      renderRec();
      try {
        const res = await app.run('Rendering video', (p) => renderSmoothVideo(app, { width: w, height: hh, fps: recOpts.fps, bitrate: w >= 3840 ? 45e6 : w >= 2560 ? 28e6 : w >= 1920 ? 16e6 : 9e6, toD, overlay: recOpts.overlay, title: recOpts.title }, (f, frames) => p(`Frame ${frames}`, f), renderAbort.signal));
        if (res) toast(`Saved ${fmtNum(res.seconds, 1)} s video (${(res.bytes / 1e6).toFixed(1)} MB).`, 'good');
      } finally { renderAbort = null; renderRec(); }
    }, { cls: 'small primary', disabled: !sup })));
    if (!sup) recBox.append(h('div', { class: 'note' }, 'This browser does not support video encoding (WebCodecs). Use Chrome or Edge, or record live.'));
  }

  el.append(
    section('Measure', measureBox, true),
    section('Cross section', xsBox, true),
    section('Sight distance check', sightBox, false),
    section('Video recording', recBox, false),
    section('Aerial imagery & terrain', imgBox, false),
  );
  renderMeasure(); renderXS(); renderSight(); renderImagery(); renderRec();
  app.bus.on('units-changed', () => { renderSight(); renderImagery(); renderRec(); });
  app.bus.on('project-changed', renderImagery);
  app.bus.on('imagery-changed', renderImagery);
  app.bus.on('recording', renderRec);
  app.bus.on('drive-route', () => { if (sightRes) { sightRes = null; app.alignView.clearTool('sight'); renderSight(); } });
  return { id: 'tools', title: 'Tools', el };
}
