import * as THREE from 'three';
import { h, button, select, check, row, num, text, clear, section } from '../dom.js';
import { fmtInt, fmtNum } from '../../core/util.js';
import { MODEL_UNITS, fmtStation, parseStation } from '../../core/units.js';
import { UP_AXES } from '../../model/layer.js';
import { materialSource } from '../../model/classes.js';
import { Registration } from '../../tools/registration.js';
import { toast } from '../dom.js';
import { gridFromLatLon, parseLatLon } from '../../geo/crs.js';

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
    card.append(h('div', { class: 'sub' }, `${fmtInt(s.elements)} elements · ${fmtInt(s.drawTriangles)} triangles · ${s.tiles} tiles`));
    if (notes.length) card.append(h('div', { class: 'sub' }, notes.join(' · ')));
    if (layer.format !== 'landxml-surface') {
      card.append(keepOpen(layer.id + ':place', placementSection(layer)));
      const d = registrationSection(layer);
      if (!openState.has(layer.id + ':reg')) d.open = !layer.registered && (app.alignments.length > 0 || layer.coordsLocal === true);
      card.append(keepOpen(layer.id + ':reg', d));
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
    body.append(row('Mirror', h('label', { class: 'wrap', style: { alignItems: 'center' }, title: 'Flip north/south (some exports are mirrored)' },
      check(!!pl.mirror, (v) => mirrorAboutCenter(layer, v)), 'flip north / south')));
    body.append(row('Nudge', h('div', { class: 'wrap' },
      button('W', () => nudge(-1, 0, 0), { cls: 'small' }), button('E', () => nudge(1, 0, 0), { cls: 'small' }),
      button('S', () => nudge(0, -1, 0), { cls: 'small' }), button('N', () => nudge(0, 1, 0), { cls: 'small' }),
      button('Down', () => nudge(0, 0, -1), { cls: 'small' }), button('Up', () => nudge(0, 0, 1), { cls: 'small' }), step)));
    body.append(h('div', { class: 'wrap', style: { marginTop: '6px' } },
      button('Reset placement', () => {
        layer.registered = false; layer.autoPlaced = false; layer.fitTried = false; layer.fitReport = null;
        app.setPlacement(layer, { rotationDeg: 0, scale: 1, tE: 0, tN: 0, tZ: 0, mirror: false });
        app._autoPlaceModels();
      }, { cls: 'small', title: 'Back to the file\'s own coordinates, then place it on the alignments again' })));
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

  function mirrorAboutCenter(layer, on) {
    const before = layer.modelToWorld(layer.modelCenter());
    layer.placement.mirror = !!on;
    const after = layer.modelToWorld(layer.modelCenter());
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

  /** Typed real-world position for the pending pair: project grid E/N/Z, or lat/long (needs the project coordinate system). */
  function coordinateEntry(reg) {
    const box = h('div');
    const mode = reg.coordMode || (app.project.crs ? 'latlon' : 'grid');
    const modeSel = select([{ value: 'grid', label: `Grid E / N (${app.unitLabel})` }, { value: 'latlon', label: 'Latitude, longitude' }], mode, (v) => { reg.coordMode = v; reg.changed(); });
    box.append(row('Type', modeSel));
    const zIn = num(NaN, null, { width: '90px', title: 'Elevation (blank = keep the model\'s elevation)' });
    let read;
    if (mode === 'grid') {
      const eIn = num(NaN, null, { width: '120px', title: 'Easting' });
      const nIn = num(NaN, null, { width: '120px', title: 'Northing' });
      box.append(row('Easting', eIn), row('Northing', nIn));
      read = async () => {
        const E = parseFloat(eIn.value), N = parseFloat(nIn.value);
        if (!Number.isFinite(E) || !Number.isFinite(N)) { toast('Enter both an Easting and a Northing.', 'warn'); return null; }
        return { E, N, desc: `E ${fmtNum(E, 2)} N ${fmtNum(N, 2)}` };
      };
    } else {
      const ll = text('', null, { placeholder: 'e.g. 29.18512, -81.13702', class: 'grow', title: 'Paste from Google Maps (right-click a spot ▸ copy the numbers)' });
      box.append(row('Lat, long', ll));
      if (!app.project.crs) box.append(h('div', { class: 'note warn' }, 'Set Project ▸ Coordinate sys. first, so lat/long can be turned into project coordinates.'));
      read = async () => {
        const p = parseLatLon(ll.value);
        if (!p) { toast('Enter latitude and longitude, e.g. 29.18512, -81.13702', 'warn'); return null; }
        if (!app.project.crs) { toast('Set the coordinate system first (Project ▸ Coordinate sys.).', 'warn', 8000); return null; }
        try {
          const [E, N] = (await gridFromLatLon(app.project.crs))(p.lat, p.lon);
          return { E, N, desc: `${p.lat.toFixed(6)}, ${p.lon.toFixed(6)}` };
        } catch (e) { toast(`Could not convert lat/long: ${e.message}`, 'error', 9000); return null; }
      };
    }
    box.append(row('Elevation', zIn, h('span', { class: 'muted' }, 'optional')));
    box.append(h('div', { class: 'wrap' }, button('Use these coordinates', async () => {
      const r = await read();
      if (!r) return;
      reg.addWorldPoint([r.E, r.N, parseFloat(zIn.value)], r.desc);
    }, { cls: 'small primary' })));
    return box;
  }

  /** Auto-fit: run it, see every check, apply or undo. */
  function autoFitBlock(layer) {
    const box = h('div', { class: 'autofit' });
    const r = layer.fitReport;
    const ICON = { pass: ['✓', 'good'], warn: ['!', 'warn'], fail: ['✕', 'bad'], info: ['i', ''] };
    if (!r) box.append(h('p', { class: 'hint' }, 'Finds the model\'s position, rotation, mirroring, units and elevation from its road surfaces and the alignments\' profiles, and reports every check it makes.'));
    else {
      const conf = { high: 'good', medium: 'warn', low: 'bad' }[r.confidence] || '';
      const state = !r.ok ? 'Could not run' : r.reverted ? 'Undone: failed the final check' : r.applied ? 'Applied' : r.decision?.confirmed ? `Not needed: ${r.decision.reason}` : `Not applied: ${r.decision?.reason || 'not run yet'}`;
      box.append(h('div', { class: 'wrap', style: { alignItems: 'center', marginBottom: '4px' } },
        r.ok ? h('span', { class: `badge ${conf}`, title: 'How certain the fit is' }, `${r.confidence} confidence`) : null,
        h('span', { class: 'muted' }, state)));
      const list = h('div', { class: 'list checks' });
      for (const c of r.checks) {
        const [ic, cls] = ICON[c.status] || ICON.info;
        list.append(h('div', { class: 'item' }, h('span', { class: `badge ${cls}`, title: c.status }, ic),
          h('div', { class: 'name' }, h('b', null, c.label), h('div', { class: 'detail' }, c.detail))));
      }
      box.append(list);
      if (r.ok) box.append(h('div', { class: 'sub muted', style: { marginTop: '4px' } }, `Checked in ${fmtNum(r.ms / 1000, 1)} s · ${fmtInt(r.stats.samples)} alignment points · ${fmtInt(r.stats.triangles)} pavement triangles`));
    }
    box.append(h('div', { class: 'wrap', style: { marginTop: '6px' } },
      button(r ? 'Run again' : 'Auto-fit to alignments', () => app.autoFitModel(layer, { mode: 'global' }), { cls: 'small primary', title: 'Search all positions, rotations and mirroring' }),
      r?.ok && !r.applied && r.placement ? button('Apply', () => app.applyFit(layer), { cls: 'small', title: 'Use this placement anyway' }) : null,
      r?.applied ? button('Undo', () => app.undoFit(layer), { cls: 'small', title: 'Back to the placement before the auto-fit' }) : null,
      r?.applied || layer.registered ? button('Check in place', () => app.autoFitModel(layer, { mode: 'verify' }), { cls: 'small', title: 'Re-run the checks around the current placement' }) : null));
    return box;
  }

  function registrationSection(layer) {
    const reg = regFor(layer);
    const body = h('div');
    const draw = () => {
      clear(body);
      if (app.alignments.length) body.append(autoFitBlock(layer), h('h4', null, 'Or by point pairs'));
      body.append(h('p', { class: 'hint' }, app.alignments.length
        ? 'Exports from OpenRoads often use different coordinates than the LandXML. Pick a spot on the model, then the same spot on an alignment, the aerial photo, or by its coordinates (2+ pairs, far apart). One pair fixes the shift only.'
        : 'Put a model with local coordinates in its real place: pick a spot on the model, then type that spot\'s real coordinates (grid or lat/long) or click it on the aerial photo. One pair moves the model; a second pair far from the first also fixes its rotation.'));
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
        const where = [app.alignments.length ? 'an alignment line' : null, app.aerial.on ? 'the aerial photo' : null].filter(Boolean).join(' or ');
        body.append(h('div', { class: 'note info' }, `Model point picked. ${where ? `Click the matching spot on ${where}, or enter` : 'Enter'} its real-world position:`));
        body.append(coordinateEntry(reg));
      }
      if (reg.pending && app.alignments.length) {
        body.append(h('h4', null, 'Or by station / offset'));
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
        }, { cls: 'small primary' })));
      }
      if (reg.pending) body.append(h('div', { class: 'wrap' }, button('Cancel this point', () => { reg.pending = null; app.setTool(null); reg.changed(); }, { cls: 'small' })));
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
    const d = section(app.alignments.length ? 'Align to alignments' : 'Place by points', body, false);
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
      layer.bvhReady = app._prepareBVH(layer);
      await layer.bvhReady;
    });
    app.bus.emit('models-changed');
    app.viewer.invalidate();
  };

  for (const ev of ['models-changed', 'alignments-changed', 'units-changed', 'classes-list-changed']) app.bus.on(ev, render);
  render();
  return { id: 'model', title: 'Model', el };
}
