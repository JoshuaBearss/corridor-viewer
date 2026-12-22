import { h, button, select, check, range, row, num, text, clear, pickFiles, icon, toast, askConfirm } from '../dom.js';
import { fmtInt, fmtNum, esc } from '../../core/util.js';
import { UNIT_INFO, speedLabel } from '../../core/units.js';
import { ACCEPT } from '../shell.js';
import { KNOWN_CRS, crsFromText, crsLabel } from '../../geo/crs.js';
import { guessDirection } from '../../scene/props.js';
import { IMAGERY_SOURCES } from '../../geo/imagery.js';

export function projectPanel(app) {
  const el = h('div');
  const filesBox = h('div');
  const envBox = h('div');
  const propsBox = h('div');

  function renderFiles() {
    clear(filesBox);
    filesBox.append(h('h3', null, 'Files', h('span', { class: 'grow' }),
      button('Add', async () => { const f = await pickFiles({ accept: ACCEPT }); if (f.length) app.addFiles(f); }, { cls: 'small', iconName: 'add' })));
    if (!app.models.length && !app.sources.length) {
      filesBox.append(h('div', { class: 'empty' }, 'No files yet. Drag FBX/OBJ models and LandXML files anywhere onto the window.'));
    }
    const list = h('div', { class: 'list' });
    for (const m of app.models) {
      const vis = check(m.visible, (v) => { m.visible = v; m.root.visible = v; app._refreshPickables(); app._updateGround(); app.viewer.invalidate(); app.bus.emit('models-changed'); }, { title: 'Show/hide' });
      list.append(h('div', { class: 'item' }, vis,
        h('span', { class: 'name', title: m.fileName }, m.name),
        h('span', { class: 'meta' }, `${m.format === 'landxml-surface' ? 'TIN' : m.format.toUpperCase()} · ${fmtInt(m.stats.drawTriangles)} tris`),
        button('', async () => { if (await askConfirm(`Remove ${m.name} from the project?`, { title: 'Remove model', ok: 'Remove', danger: true })) app.removeModel(m.id); }, { cls: 'ghost icon small danger', iconName: 'trash', title: 'Remove' })));
    }
    for (const s of app.sources) {
      const n = app.alignments.filter((a) => a.sourceId === s.id).length;
      list.append(h('div', { class: 'item' }, h('span', { class: 'swatch', style: { background: 'var(--align)' } }),
        h('span', { class: 'name', title: s.name }, s.name),
        h('span', { class: 'meta' }, `LandXML · ${n} alignment${n === 1 ? '' : 's'}`),
        button('', async () => { if (await askConfirm(`Remove ${s.name} and its alignments from the project?`, { title: 'Remove file', ok: 'Remove', danger: true })) app.removeSource(s.id); }, { cls: 'ghost icon small danger', iconName: 'trash', title: 'Remove' })));
    }
    if (list.children.length) filesBox.append(list);

    filesBox.append(h('h3', null, 'Project'));
    filesBox.append(row('Units', select(Object.entries(UNIT_INFO).map(([k, v]) => ({ value: k, label: v.label })), app.project.units, (u) => { app.setUnits(u); app.redrawAlignments(); })));
    filesBox.append(crsRows());
    filesBox.append(aerialRow());
    const desc = h('textarea', { rows: 2, placeholder: 'Notes shown to people who open this project', style: { width: '100%' } });
    desc.value = app.project.description || '';
    desc.addEventListener('change', () => { app.project.description = desc.value; });
    filesBox.append(desc);
    if (app.coords.has()) {
      const [E, N, Z] = app.coords.origin;
      filesBox.append(h('div', { class: 'kv', style: { marginTop: '6px' } },
        h('span', { class: 'k' }, 'Scene origin'), h('span', { class: 'v' }, `E ${fmtNum(E, 0)}  N ${fmtNum(N, 0)}  Z ${fmtNum(Z, 0)}`)));
    }
  }

  // Coordinate system: a known zone from the list, or any EPSG code / name / WKT typed in.
  function crsRows() {
    const box = h('div');
    const crs = app.project.crs;
    const known = Object.entries(KNOWN_CRS).map(([k, v]) => ({ value: k, label: `${v.name} · EPSG:${k}` }));
    const isKnown = crs?.epsg && KNOWN_CRS[crs.epsg];
    const opts = [{ value: '', label: 'Not set' }, ...known];
    if (crs && !isKnown) opts.push({ value: 'custom', label: crsLabel(crs) });
    opts.push({ value: 'other', label: 'Other EPSG code…' });
    const sel = select(opts, crs ? (isKnown ? String(crs.epsg) : 'custom') : '', (v) => {
      if (v === 'other') { other.style.display = ''; other.focus(); return; }
      if (v === 'custom') return;
      app.setCRS(v ? { epsg: +v, name: KNOWN_CRS[v].name, source: 'user' } : null);
    }, { class: 'grow', title: 'Coordinate system of the alignment and model coordinates' });
    const other = text('', (v) => {
      const c = crsFromText(v, 'user');
      if (!c) { toast('Enter an EPSG code (e.g. 2236), a name such as "Florida East ftUS", or paste WKT from a .prj file.', 'warn', 9000); return; }
      app.setCRS(c);
    }, { placeholder: 'EPSG code, e.g. 6438', class: 'grow', style: { display: 'none' } });
    box.append(row('Coordinate sys.', sel));
    box.append(row('', other));
    const why = !crs ? 'Set it so models and aerial imagery land in the right place. Dropping a LandXML or .prj file sets it automatically.'
      : crs.source === 'guess' ? `Guessed from the coordinates${crs.candidates?.length > 1 ? ` (also possible: ${crs.candidates.filter((c) => c !== crs.epsg).map((c) => 'EPSG:' + c).join(', ')})` : ''}. Check it with the aerial imagery.`
      : crs.source === 'file' ? 'From the LandXML file.' : crs.source === 'prj' ? 'From a .prj file.' : '';
    if (why) box.append(h('div', { class: crs?.source === 'guess' ? 'note info' : 'sub muted', style: { margin: '2px 0 6px' } }, why));
    return box;
  }

  function aerialRow() {
    const a = app.aerial, src = IMAGERY_SOURCES[a.settings.source] || IMAGERY_SOURCES.esri;
    const c = check(a.on, async (v) => { c.disabled = true; await a.set(v); renderFiles(); }, { disabled: a.loading || (!a.on && !app.project.crs) });
    return row('Aerial', h('label', { class: 'wrap', title: app.project.crs ? `Downloads ${src.label} tiles for the project area (reveals the location to ${src.host}). More options in Tools ▸ Aerial imagery.` : 'Set the coordinate system first' },
      c, a.loading ? 'Loading…' : src.label));
  }

  function renderEnv() {
    clear(envBox);
    const env = app.viewer.env, s = env.settings;
    const apply = () => env.apply();
    const val = (v, d = 0, u = '') => h('span', { class: 'val' }, fmtNum(v, d) + u);
    envBox.append(h('h3', null, 'Display'));
    envBox.append(row('Quality', select([{ value: 'low', label: 'Fast (older laptops)' }, { value: 'auto', label: 'Balanced' }, { value: 'high', label: 'Sharp (high-DPI)' }], app.viewer.quality, (q) => app.viewer.applyQuality(q))));
    const sunEl = val(s.sunElevation, 0, '°'), sunAz = val(s.sunAzimuth, 0, '°'), expo = val(s.exposure, 2);
    envBox.append(row('Sun height', range(s.sunElevation, 2, 89, 1, (v) => { s.sunElevation = v; sunEl.textContent = v + '°'; apply(); }), sunEl));
    envBox.append(row('Sun direction', range(s.sunAzimuth, 0, 359, 1, (v) => { s.sunAzimuth = v; sunAz.textContent = v + '°'; apply(); }), sunAz));
    envBox.append(row('Brightness', range(s.exposure, 0.4, 2, 0.05, (v) => { s.exposure = v; expo.textContent = v.toFixed(2); apply(); }), expo));
    envBox.append(row('Clouds', range(s.clouds, 0, 1, 0.05, (v) => { s.clouds = v; apply(); })));
    envBox.append(row('Shadows', check(s.shadows, (v) => { s.shadows = v; apply(); }), h('span', { class: 'muted' }, 'from the sun')));
    envBox.append(row('Contact shading', check(s.contact, (v) => { s.contact = v; apply(); }), h('span', { class: 'muted' }, 'off in Fast quality')));
    envBox.append(row('Surface detail', check(s.surfaceDetail, (v) => { s.surfaceDetail = v; apply(); }), h('span', { class: 'muted' }, 'relief and weathering')));
    envBox.append(row('Haze', check(s.fog, (v) => { s.fog = v; apply(); }), range(s.fogDistance, 1500, 30000, 500, (v) => { s.fogDistance = v; apply(); })));
    const gc = h('input', { type: 'color', value: s.groundColor });
    gc.addEventListener('input', () => { s.groundColor = gc.value; apply(); });
    envBox.append(row('Ground plane', check(s.ground, (v) => { s.ground = v; apply(); }), gc));
    envBox.append(row('Station labels', range(app.alignView.labelDistance, 300, 10000, 100, (v) => { app.alignView.labelDistance = v; app.viewer.invalidate(); }), h('span', { class: 'unit' }, 'range')));
  }

  function renderProps() {
    clear(propsBox);
    const s = app.props.settings, redo = () => { clearTimeout(redo.t); redo.t = setTimeout(() => app.props.refresh(), 200); };
    propsBox.append(h('h3', null, 'Scenery'));
    propsBox.append(h('p', { class: 'hint' }, 'Illustrative only, not part of the design. Measurements and sight distance ignore it.'));
    propsBox.append(row('Trees', check(s.trees, (v) => { s.trees = v; redo(); }), h('span', { class: 'muted' }, s.trees ? `${fmtInt(app.props.treeCount || 0)} on grass, clear of pavement` : 'on grass, clear of pavement')));
    if (s.trees) {
      propsBox.append(row('Tree type', select([{ value: 'mixed', label: 'Mixed' }, { value: 'broadleaf', label: 'Broadleaf' }, { value: 'palm', label: 'Palms' }], s.treeKind, (v) => { s.treeKind = v; redo(); })));
      propsBox.append(row('How many', range(s.treeDensity, 0.1, 1.5, 0.1, (v) => { s.treeDensity = v; redo(); })));
    }
    propsBox.append(row('Traffic', check(s.traffic, (v) => { s.traffic = v; redo(); }), h('span', { class: 'muted' }, s.traffic ? `${fmtInt(app.props.carCount || 0)} vehicles` : 'follows the alignments')));
    if (s.traffic) {
      propsBox.append(row('How busy', range(s.trafficDensity, 0, 1, 0.05, (v) => { s.trafficDensity = v; redo(); })));
      propsBox.append(row('Speed', num(s.trafficSpeed || null, (v) => { s.trafficSpeed = Math.max(0, v); app.viewer.invalidate(); }, { step: 5, min: 0, width: '80px', title: '0 = by road type' }), h('span', { class: 'unit' }, `${speedLabel(app.units)} (0 = by road)`)));
      const dirs = app.alignments.map((a) => row(a.name, select([{ value: 'ahead', label: 'With stationing' }, { value: 'back', label: 'Against stationing' }, { value: 'off', label: 'No traffic' }], s.trafficDir[a.id] || guessDirection(a), (v) => { s.trafficDir[a.id] = v; redo(); })));
      const box = h('details', { class: 'sec' }, h('summary', null, 'Traffic direction'), h('div', { class: 'body' }, dirs));
      box.open = !!renderProps.open;
      box.addEventListener('toggle', () => { renderProps.open = box.open; });
      propsBox.append(box);
    }
  }

  const help = h('details', { class: 'sec' }, h('summary', null, 'Keyboard & mouse'), h('div', { class: 'body', html: `
    <div class="kv">
      <span class="k"><kbd>Space</kbd></span><span class="v">Start / pause / resume drive</span>
      <span class="k"><kbd>↑</kbd> <kbd>↓</kbd></span><span class="v">Speed ± 5</span>
      <span class="k"><kbd>←</kbd> <kbd>→</kbd></span><span class="v">Move one lane left / right</span>
      <span class="k"><kbd>PgUp</kbd> <kbd>PgDn</kbd></span><span class="v">Eye height ± 5 (Shift ± 25)</span>
      <span class="k"><kbd>V</kbd></span><span class="v">Driver view (reset look)</span>
      <span class="k"><kbd>O</kbd></span><span class="v">Orbit around the vehicle</span>
      <span class="k"><kbd>Home</kbd> <kbd>End</kbd></span><span class="v">Jump to start / end</span>
      <span class="k"><kbd>F</kbd></span><span class="v">Frame everything</span>
      <span class="k"><kbd>Esc</kbd></span><span class="v">Stop driving / clear selection</span>
      <span class="k">Drag</span><span class="v">Orbit (or look around while driving/paused)</span>
      <span class="k">Right-drag</span><span class="v">Pan</span>
      <span class="k">Wheel</span><span class="v">Zoom (field of view in driver view)</span>
      <span class="k">Click</span><span class="v">Select an element (shows its material class)</span>
    </div>` }));

  el.append(filesBox, envBox, propsBox, help);
  renderFiles();
  renderEnv();
  renderProps();
  app.bus.on('props-changed', renderProps);
  for (const ev of ['models-changed', 'alignments-changed', 'units-changed', 'project-changed', 'imagery-changed']) app.bus.on(ev, renderFiles);
  app.bus.on('env-changed', renderEnv);
  void icon; void num; void esc;
  return { id: 'project', title: 'Project', el };
}
