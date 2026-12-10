import * as THREE from 'three';
import { h, button, select, check, row, num, text, clear, section } from '../dom.js';
import { fmtInt, fmtNum } from '../../core/util.js';
import { MODEL_UNITS, fmtStation, parseStation } from '../../core/units.js';
import { UP_AXES } from '../../model/layer.js';
import { materialSource } from '../../model/classes.js';
import { Registration } from '../../tools/registration.js';
import { toast } from '../dom.js';

export function modelPanel(app) {
  const el = h('div');
  const regs = new WeakMap();
  const openState = new Map(); // remember open <details>
  const filters = new Map();

  const regFor = (layer) => { let r = regs.get(layer); if (!r) { r = new Registration(app, layer); regs.set(layer, r); } return r; };

  function keepOpen(key, d) {
    if (openState.has(key)) d.open = openState.get(key);
    d.addEventListener('toggle', () => openState.set(key, d.open));
    return d;
  }

  let subs = [];
  function render() {
    for (const off of subs) off();
    subs = [];
    clear(el);
    if (!app.models.length) {
      el.append(h('h3', null, 'Models'), h('div', { class: 'empty' }, 'No model loaded. Add an FBX or OBJ export of the 3D model (OpenRoads Designer: File ▸ Export ▸ FBX).'));
      return;
    }
    for (const layer of app.models) el.append(layerCard(layer));
  }

  function layerCard(layer) {
    const s = layer.stats;
    const card = h('div', { class: 'card' });
    const name = text(layer.name, (v) => { layer.name = v || layer.name; app.bus.emit('models-changed'); }, { class: 'grow', style: { fontWeight: 600 } });
    card.append(h('div', { class: 'title' },
      check(layer.visible, (v) => { layer.visible = v; layer.root.visible = v; app._refreshPickables(); app.viewer.invalidate(); app.bus.emit('models-changed'); }, { title: 'Show/hide' }),
      name,
      button('', () => app.rig.frameBox(boxOf(layer)), { cls: 'ghost icon small', iconName: 'frame', title: 'Zoom to model' })));
    const notes = [];
    if (s.duplicates) notes.push(`${s.duplicates} duplicate element${s.duplicates > 1 ? 's' : ''} skipped`);
    if (s.strayTriangles) notes.push(`${fmtInt(s.strayTriangles)} stray triangles removed`);
    card.append(h('div', { class: 'sub' }, `${fmtInt(s.elements)} elements · ${fmtInt(s.drawTriangles)} triangles · ${s.tiles} tiles`), notes.length ? h('div', { class: 'sub' }, notes.join(' · ')) : null);
    if (layer.format !== 'landxml-surface') {
      card.append(keepOpen(layer.id + ':place', placementSection(layer)));
      if (app.alignments.length) {
        const d = registrationSection(layer);
        if (!openState.has(layer.id + ':reg')) d.open = !layer.registered;
        card.append(keepOpen(layer.id + ':reg', d));
      }
    }
    card.append(keepOpen(layer.id + ':mat', materialsSection(layer)));
    return card;
  }

  function boxOf(layer) {
    const box = new THREE.Box3();
    for (const m of layer.meshes) box.union(m.geometry.boundingBox.clone().applyMatrix4(m.matrixWorld));
    return box;
  }

  function placementSection(layer) {
    const pl = layer.placement;
    const body = h('div');
    body.append(row('Up axis', select(UP_AXES.map((a) => ({ value: a.key, label: a.label })), pl.upAxis, async (v) => {
      pl.upAxis = v;
      await app.rebuildLayer(layer);
    })));
    body.append(row('Model units', select(MODEL_UNITS.filter((u) => u.key !== 'same').map((u) => ({ value: u.key, label: u.label })), pl.units === 'same' ? app.units : pl.units, (v) => {
      layer.unitsAuto = false;
      app.setPlacement(layer, { units: v });
    })));
    const step = select(['0.1', '1', '10', '100', '1000'], '1');
    const nudge = (dE, dN, dZ) => { const k = parseFloat(step.value); app.setPlacement(layer, { tE: pl.tE + dE * k, tN: pl.tN + dN * k, tZ: pl.tZ + dZ * k }); layer.registered = true; };
    const u = app.unitLabel;
    body.append(row('Shift E', num(+pl.tE.toFixed(3), (v) => app.setPlacement(layer, { tE: v })), h('span', { class: 'unit' }, u)));
    body.append(row('Shift N', num(+pl.tN.toFixed(3), (v) => app.setPlacement(layer, { tN: v })), h('span', { class: 'unit' }, u)));
    body.append(row('Shift Z', num(+pl.tZ.toFixed(3), (v) => app.setPlacement(layer, { tZ: v })), h('span', { class: 'unit' }, u)));
    body.append(row('Rotation', num(+pl.rotationDeg.toFixed(5), (v) => rotateAboutCenter(layer, v)), h('span', { class: 'unit' }, '°')));
    body.append(row('Scale', num(+pl.scale.toFixed(7), (v) => scaleAboutCenter(layer, v)), h('span', { class: 'unit' }, '×')));
    body.append(row('Nudge', h('div', { class: 'wrap' },
      button('W', () => nudge(-1, 0, 0), { cls: 'small' }), button('E', () => nudge(1, 0, 0), { cls: 'small' }),
      button('S', () => nudge(0, -1, 0), { cls: 'small' }), button('N', () => nudge(0, 1, 0), { cls: 'small' }),
      button('Down', () => nudge(0, 0, -1), { cls: 'small' }), button('Up', () => nudge(0, 0, 1), { cls: 'small' }), step)));
    body.append(h('div', { class: 'wrap', style: { marginTop: '6px' } },
      button('Reset placement', () => { layer.registered = false; layer.autoPlaced = false; app.setPlacement(layer, { rotationDeg: 0, scale: 1, tE: 0, tN: 0, tZ: 0 }); app._autoPlaceModels(); }, { cls: 'small' })));
    return section('Placement', body, false);
  }

  function rotateAboutCenter(layer, deg) {
    const c = layer.modelCenter();
    const before = layer.modelToWorld(c);
    layer.placement.rotationDeg = deg;
    const after = layer.modelToWorld(c);
    layer.registered = true;
    app.setPlacement(layer, { tE: layer.placement.tE + before[0] - after[0], tN: layer.placement.tN + before[1] - after[1] });
  }

  function scaleAboutCenter(layer, sc) {
    if (!(sc > 0)) return;
    const c = layer.modelCenter();
    const before = layer.modelToWorld(c);
    layer.placement.scale = sc;
    const after = layer.modelToWorld(c);
    app.setPlacement(layer, { tE: layer.placement.tE + before[0] - after[0], tN: layer.placement.tN + before[1] - after[1], tZ: layer.placement.tZ + before[2] - after[2] });
  }

  function registrationSection(layer) {
    const reg = regFor(layer);
    const body = h('div');
    const draw = () => {
      clear(body);
      body.append(h('p', { class: 'hint' }, 'Exports from OpenRoads often use different coordinates than the LandXML. Pick the same spot on the model and on an alignment (2+ pairs, far apart). One pair fixes the shift only.'));
      if (layer.registered) body.append(h('div', { class: 'note info' }, 'This model has been registered. Add pairs to refine it.'));
      const list = h('div', { class: 'list' });
      reg.pairs.forEach((p, i) => {
        const res = reg.result?.residuals?.[i];
        list.append(h('div', { class: 'item' }, h('span', { class: 'badge' }, `#${i + 1}`), h('span', { class: 'name', title: p.desc }, p.desc || `E ${fmtNum(p.world[0], 2)} N ${fmtNum(p.world[1], 2)}`),
          res ? h('span', { class: 'meta', title: 'Horizontal / vertical residual after the fit' }, `${fmtNum(res.h, 2)} / ${Number.isFinite(res.v) ? fmtNum(res.v, 2) : '—'}`) : null,
          button('', () => reg.removePair(i), { cls: 'ghost icon small danger', iconName: 'trash', title: 'Remove pair' })));
      });
      if (reg.pairs.length) body.append(list);
      if (reg.pending) {
        body.append(h('div', { class: 'note info' }, 'Model point picked. Click the matching spot on an alignment line, or enter it here:'));
        const alSel = select(app.alignments.map((a) => ({ value: a.id, label: a.name })), app.alignments[0]?.id);
        const sta = text('', null, { placeholder: 'Station e.g. 12+34.50', class: 'grow' });
        const off = num(0, null, { width: '80px', title: 'Offset: + right, - left' });
        const zIn = num(NaN, null, { width: '80px', title: 'Elevation (blank = from profile)' });
        body.append(row('Alignment', alSel));
        body.append(row('Station / offset', sta, off));
        body.append(row('Elevation', zIn, h('span', { class: 'muted' }, 'blank = profile')));
        body.append(h('div', { class: 'wrap' }, button('Use this point', () => {
          const a = app.alignmentById(alSel.value);
          const st = parseStation(sta.value, app.units);
          if (!a || !Number.isFinite(st)) { toast('Enter a valid station.', 'warn'); return; }
          const w = reg.worldFromStation(a, st, parseFloat(off.value) || 0, parseFloat(zIn.value));
          reg.addWorldPoint(w, `${a.name} ${fmtStation(st, app.units)} ${off.value && +off.value ? `off ${off.value}` : ''}`);
        }, { cls: 'small primary' }), button('Cancel', () => { reg.pending = null; app.setTool(null); reg.changed(); }, { cls: 'small' })));
      }
      body.append(row('Solve', h('label', { class: 'wrap', style: { alignItems: 'center' } }, check(reg.opts.rotation, (v) => { reg.opts.rotation = v; reg.solve(); draw(); }), 'rotation'),
        h('label', { class: 'wrap', style: { alignItems: 'center' } }, check(reg.opts.scale, (v) => { reg.opts.scale = v; reg.solve(); draw(); }), 'scale'),
        h('label', { class: 'wrap', style: { alignItems: 'center' } }, check(reg.opts.fitZ, (v) => { reg.opts.fitZ = v; reg.solve(); draw(); }), 'elevation')));
      if (reg.result) {
        const r = reg.result;
        body.append(h('div', { class: 'kv' },
          h('span', { class: 'k' }, 'Rotation'), h('span', { class: 'v' }, `${fmtNum(r.rotationDeg, 4)}°`),
          h('span', { class: 'k' }, 'Shift E / N'), h('span', { class: 'v' }, `${fmtNum(r.tE, 3)} / ${fmtNum(r.tN, 3)}`),
          h('span', { class: 'k' }, 'Shift Z'), h('span', { class: 'v' }, r.tZ === null ? 'unchanged' : fmtNum(r.tZ, 3)),
          h('span', { class: 'k' }, 'Scale'), h('span', { class: 'v' }, fmtNum(r.scale, 6)),
          h('span', { class: 'k' }, 'RMS error'), h('span', { class: 'v' }, `${fmtNum(r.rmsH, 3)} H${Number.isFinite(r.rmsV) ? ` · ${fmtNum(r.rmsV, 3)} V` : ''} ${app.unitLabel}`)));
      }
      body.append(h('div', { class: 'wrap', style: { marginTop: '8px' } },
        button(reg.pending ? 'Re-pick model point' : 'Add point pair', () => reg.pickModelPoint(), { cls: 'small primary', iconName: 'target' }),
        button('Apply', () => reg.apply(), { cls: 'small', disabled: !reg.pairs.length }),
        button('Clear', () => reg.clear(), { cls: 'small', disabled: !reg.pairs.length && !reg.pending })));
    };
    subs.push(app.bus.on('registration-changed', (r) => { if (r === reg) draw(); }));
    draw();
    const d = section('Align to alignments', body, false);
    // pair markers only while this section is in use (never in the driver's view)
    const showMarkers = () => {
      reg.visible = d.open && app.shell.activeTab === 'model' && !['drive', 'look', 'vehicle'].includes(app.rig.mode);
      reg.drawMarkers();
    };
    d.addEventListener('toggle', showMarkers);
    subs.push(app.bus.on('tab-changed', showMarkers), app.bus.on('camera-mode', showMarkers));
    return d;
  }

  function materialsSection(layer) {
    const body = h('div');
    const groups = layer.materialGroups();
    const filter = text(filters.get(layer.id) || '', null, { placeholder: `Filter ${groups.length} materials…`, type: 'search', class: 'grow' });
    const list = h('div', { class: 'list' });
    const classOpts = app.materials.classes.map((c, i) => ({ value: String(i), label: c.name }));
    const draw = () => {
      clear(list);
      const q = filter.value.trim().toLowerCase();
      filters.set(layer.id, filter.value);
      let shown = 0;
      for (const g of groups) {
        if (q && !g.name.toLowerCase().includes(q) && !g.short.toLowerCase().includes(q)) continue;
        if (++shown > 400) break;
        const cls = app.materials.classes[g.cls];
        const sel = select(classOpts, String(g.cls), (v) => {
          const c = app.materials.classes[+v];
          app.materials && layer.setMaterialClass(g.name, c.key, app.materials);
          g.cls = +v; g.mixed = false;
          sw.style.background = c.color;
          app.viewer.invalidate();
          app.bus.emit('model-classes-changed', layer);
        });
        const sw = h('span', { class: 'swatch', style: { background: cls?.color || '#888' } });
        const src = materialSource(g.name);
        list.append(h('div', { class: 'item', title: g.name }, sw,
          h('span', { class: 'name' }, g.short, g.mixed ? h('span', { class: 'badge warn', title: 'Some elements have their own class' }, 'mixed') : null,
            src ? h('span', { class: 'src' }, src) : null),
          h('span', { class: 'meta' }, `${g.count}×`), sel));
      }
      if (!shown) list.append(h('div', { class: 'item muted' }, 'No matches'));
    };
    filter.addEventListener('input', draw);
    body.append(h('p', { class: 'hint' }, 'Each material from the file is assigned a class (asphalt, concrete, sod…). Change a class here, or click an element in the view.'), row(null, filter), list);
    draw();
    return section(`Materials (${groups.length})`, body, true);
  }

  // rebuild helper shared with others
  app.rebuildLayer = async (layer) => {
    await app.run('Rebuilding model', async () => {
      layer.classify(app.materials);
      layer.buildDisplay(app.materials);
      layer.updateMatrix({ origin: app.coords.origin || [0, 0, 0], units: app.units });
      app._refreshPickables();
      app._updateGround();
      await app._prepareBVH(layer);
    });
    app.bus.emit('models-changed');
    app.viewer.invalidate();
  };

  for (const ev of ['models-changed', 'alignments-changed', 'units-changed', 'classes-list-changed']) app.bus.on(ev, render);
  render();
  return { id: 'model', title: 'Model', el };
}
