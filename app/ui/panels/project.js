import { h, button, select, check, range, row, num, text, clear, pickFiles, icon } from '../dom.js';
import { fmtInt, fmtNum, esc } from '../../core/util.js';
import { UNIT_INFO } from '../../core/units.js';
import { ACCEPT } from '../shell.js';

export function projectPanel(app) {
  const el = h('div');
  const filesBox = h('div');
  const envBox = h('div');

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
        button('', () => { if (confirm(`Remove ${m.name}?`)) app.removeModel(m.id); }, { cls: 'ghost icon small danger', iconName: 'trash', title: 'Remove' })));
    }
    for (const s of app.sources) {
      const n = app.alignments.filter((a) => a.sourceId === s.id).length;
      list.append(h('div', { class: 'item' }, h('span', { class: 'swatch', style: { background: 'var(--align)' } }),
        h('span', { class: 'name', title: s.name }, s.name),
        h('span', { class: 'meta' }, `LandXML · ${n} alignment${n === 1 ? '' : 's'}`),
        button('', () => { if (confirm(`Remove ${s.name} and its alignments?`)) app.removeSource(s.id); }, { cls: 'ghost icon small danger', iconName: 'trash', title: 'Remove' })));
    }
    if (list.children.length) filesBox.append(list);

    filesBox.append(h('h3', null, 'Project'));
    filesBox.append(row('Units', select(Object.entries(UNIT_INFO).map(([k, v]) => ({ value: k, label: v.label })), app.project.units, (u) => { app.setUnits(u); app.redrawAlignments(); })));
    const crs = app.project.crs;
    filesBox.append(row('Coordinate sys.', text(crs?.epsg ? `EPSG:${crs.epsg}` : crs?.name || '', (v) => {
      const m = /(\d{4,6})/.exec(v);
      app.project.crs = m ? { epsg: +m[1], name: v } : v ? { name: v } : null;
      app.bus.emit('project-changed');
    }, { placeholder: 'e.g. EPSG:2236 (FL East ftUS)', class: 'grow' })));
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
    envBox.append(row('Shadows', check(s.shadows, (v) => { s.shadows = v; apply(); }), h('span', { class: 'muted' }, 'costs some speed')));
    envBox.append(row('Haze', check(s.fog, (v) => { s.fog = v; apply(); }), range(s.fogDistance, 1500, 30000, 500, (v) => { s.fogDistance = v; apply(); })));
    const gc = h('input', { type: 'color', value: s.groundColor });
    gc.addEventListener('input', () => { s.groundColor = gc.value; apply(); });
    envBox.append(row('Ground plane', check(s.ground, (v) => { s.ground = v; apply(); }), gc));
    envBox.append(row('Station labels', range(app.alignView.labelDistance, 300, 10000, 100, (v) => { app.alignView.labelDistance = v; app.viewer.invalidate(); }), h('span', { class: 'unit' }, 'range')));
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

  el.append(filesBox, envBox, help);
  renderFiles();
  renderEnv();
  for (const ev of ['models-changed', 'alignments-changed', 'units-changed', 'project-changed']) app.bus.on(ev, renderFiles);
  app.bus.on('env-changed', renderEnv);
  void icon; void num; void esc;
  return { id: 'project', title: 'Project', el };
}
