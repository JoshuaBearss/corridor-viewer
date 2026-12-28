// Phasing tab: set up construction phases and work zones, the role of each file, temporary traffic (MOT)
// alignments, then step through the phases in 3D and export them for Unreal.

import * as THREE from 'three';
import { h, button, select, check, row, num, text, clear, toast, pickFiles, askConfirm, section } from '../dom.js';
import { ROLES } from '../../phasing/phasing.js';
import { STAGES } from '../../phasing/stages.js';
import { ringArea, ringBounds } from '../../phasing/geom2d.js';
import { downloadBlob, fmtInt } from '../../core/util.js';

export function workzonesPanel(app) {
  const el = h('div');
  const ph = app.phasing;
  let building = false;

  async function build(index = ph.view.index) {
    if (building) return;
    if (!ph.phases.length || !ph.zones.length) { toast('Add work zones first: import a DXF or draw them.', 'warn'); return; }
    building = true;
    try {
      if (!ph.result) {
        const { composePhases } = await import('../../phasing/compose.js');
        ph.result = await app.run('Building the construction phases', (p) => composePhases(app, ph, p));
        for (const w of ph.result?.warnings || []) toast(w, 'warn', 10000);
      }
      if (!ph.result) return;
      ph.view.on = true;
      ph.view.index = Math.max(0, Math.min(ph.phases.length, index));
      app.phasingPreview.show(ph.result, ph.view.index);
      app.bus.emit('phasing-view');
    } catch (e) {
      console.error(e);
      toast(`Could not build the phases: ${e.message || e}`, 'error', 10000);
    } finally { building = false; render(); }
  }
  function stop() { ph.view.on = false; app.phasingPreview.hide(); app.bus.emit('phasing-view'); render(); }
  const step = (by) => build(ph.view.index + by);

  function frameZone(z) {
    const b = ringBounds(z.ring), Z = app.surfaceZ((b.x0 + b.x1) / 2, (b.y0 + b.y1) / 2);
    const c = app.coords.toScene((b.x0 + b.x1) / 2, (b.y0 + b.y1) / 2, Number.isFinite(Z) ? Z : app.coords.Z0);
    const r = Math.max(b.x1 - b.x0, b.y1 - b.y0);
    app.rig.flyTo(c.clone().add(new THREE.Vector3(r * 0.45, r * 0.6, r * 0.55)), c);
  }

  // ---- drawing a zone on the model
  function drawZone() {
    const pts = [], v = new THREE.Vector3();
    let line = null;
    const redraw = () => {
      if (line) { app.viewer.scene.remove(line); line.geometry.dispose(); }
      if (!pts.length) return;
      const p3 = pts.map((p) => app.coords.toScene(p[0], p[1], p[2] + 1.5 * app.viewer.unitScale, v).clone());
      line = new THREE.Line(new THREE.BufferGeometry().setFromPoints([...p3, p3[0]]), new THREE.LineBasicMaterial({ color: '#ff9b2a', depthTest: false }));
      line.renderOrder = 10;
      app.viewer.scene.add(line);
      app.viewer.invalidate();
    };
    const finish = () => {
      app.setTool(null);
      if (pts.length >= 3) {
        const z = ph.addZone({ ring: pts.map((p) => [p[0], p[1]]), phaseId: ph.phases[Math.min(ph.view.index, ph.phases.length - 1)]?.id, source: 'drawn' });
        if (z) toast(`Added ${z.name} to ${ph.phaseOf(z)?.name}. Set its phase and stage in the list.`, 'good');
      }
    };
    const tool = {
      hint: 'Click points around the work zone on the model. Click the first point (or press Enter) to close it; Backspace removes the last point; Esc cancels.',
      click({ hit }) {
        if (!hit) return;
        const w = app.coords.fromScene(hit.point);
        if (pts.length >= 3) {
          const a = app.coords.toScene(pts[0][0], pts[0][1], pts[0][2]).project(app.viewer.camera), b = hit.point.clone().project(app.viewer.camera);
          if (Math.hypot(a.x - b.x, a.y - b.y) < 0.03) { finish(); return; }
        }
        pts.push(w);
        redraw();
      },
      cancel() { pts.length = 0; redraw(); window.removeEventListener('keydown', key, true); },
    };
    const key = (e) => {
      if (app.tool !== tool) return;
      if (e.key === 'Enter') { e.preventDefault(); finish(); }
      else if (e.key === 'Backspace') { e.preventDefault(); pts.pop(); redraw(); }
    };
    window.addEventListener('keydown', key, true);
    app.setTool(tool);
  }

  async function importDXF() {
    const files = await pickFiles({ accept: '.dxf' });
    for (const f of files) {
      const r = ph.importDXF(await f.text(), f.name);
      toast(`${f.name}: ${r.added.length} work zone(s) in ${new Set(r.added.map((z) => z.phaseId)).size} phase(s).`, r.added.length ? 'good' : 'warn', 7000);
      for (const w of r.warnings) toast(w, 'warn', 9000);
    }
  }

  // ---- UI
  function render() {
    clear(el);
    const u = app.units, ft = app.viewer.unitScale;
    el.append(h('h3', null, 'Construction phasing'));
    el.append(h('p', { class: 'hint' }, 'Work zones (closed shapes) are built phase by phase. Zones of earlier phases are finished, zones of the current phase are under construction at their stage, later zones still show the existing roadway. Traffic follows the temporary traffic (MOT) alignments of each phase.'));

    // phase stepper
    if (ph.view.on && ph.result) {
      const opts = [...ph.phases.map((p, i) => ({ value: String(i), label: p.name })), { value: String(ph.phases.length), label: 'Finished project' }];
      const cur = ph.result.phases[ph.view.index];
      el.append(h('div', { class: 'card sel' },
        h('div', { class: 'title' },
          button('', () => step(-1), { cls: 'ghost icon small', iconName: 'chevronUp', title: 'Previous phase', disabled: ph.view.index <= 0 }),
          select(opts, String(ph.view.index), (v) => build(+v), { class: 'grow' }),
          button('', () => step(1), { cls: 'ghost icon small', iconName: 'chevronDown', title: 'Next phase', disabled: ph.view.index >= ph.phases.length }),
          button('Off', stop, { cls: 'small' })),
        cur ? h('div', { class: 'sub' }, [
          `${cur.zoneStatus.filter((z) => z.status === 'active').length} zone(s) under construction`,
          cur.devices.length ? `${cur.devices.filter((d) => d.type === 'barrier').length} barrier segments, ${cur.devices.filter((d) => !['barrier'].includes(d.type)).length} other devices` : null,
          cur.stats.shoredEdges ? `${cur.stats.shoredEdges} shored edge(s)` : null,
          `${cur.equipment.length} machines, ${cur.crews.length} workers, ${cur.vehicles.length} vehicles`,
        ].filter(Boolean).join(' · ')) : null));
    } else {
      el.append(h('div', { class: 'row' }, button('Show phases', () => build(0), { cls: 'primary small', iconName: 'play', disabled: !ph.zones.length })));
    }

    // files
    const fileBody = h('div');
    if (!app.models.length) fileBody.append(h('div', { class: 'empty' }, 'Load the proposed model, the existing roadway model and the existing ground (LandXML TIN).'));
    for (const m of app.models) {
      fileBody.append(row(m.name.length > 26 ? m.name.slice(0, 25) + '…' : m.name,
        select(ROLES.map((r) => ({ value: r.key, label: r.name })), ph.roleOf(m), (v) => { ph.setRole(m, v); render(); }, { class: 'grow', title: m.name })));
    }
    el.append(section('Files', fileBody, true));

    // phases and zones
    const pz = h('div');
    pz.append(h('div', { class: 'wrap' },
      button('Import DXF', importDXF, { cls: 'small', iconName: 'open', title: 'Closed polylines (shapes). Layer names like PH1_ZoneA set the phase and the zone name.' }),
      button('Draw zone', drawZone, { cls: 'small', iconName: 'pin', title: 'Click the corners of a work zone on the model' }),
      button('Add phase', () => { ph.addPhase(); render(); }, { cls: 'small', iconName: 'add' }),
      ph.zones.length ? button('Save DXF', () => downloadBlob(new Blob([ph.exportDXF()], { type: 'application/dxf' }), `${app.project.name.replace(/[^\w\- ]+/g, '_')} work zones.dxf`), { cls: 'small', iconName: 'save', title: 'Save the work zones as a DXF (one layer per zone, PH<n>_<name>)' }) : null));
    if (!ph.phases.length) pz.append(h('div', { class: 'empty' }, 'No phases yet.'));
    ph.phases.forEach((p, pi) => {
      const card = h('div', { class: 'card' });
      card.append(h('div', { class: 'title' },
        h('span', { class: 'badge' }, String(pi + 1)),
        text(p.name, (v) => { p.name = v.trim() || p.name; ph.changed('phases'); }, { class: 'grow' }),
        button('', () => { ph.movePhase(p.id, -1); render(); }, { cls: 'ghost icon small', iconName: 'chevronUp', title: 'Earlier', disabled: pi === 0 }),
        button('', async () => { if (await askConfirm(`Remove ${p.name} and its ${ph.zones.filter((z) => z.phaseId === p.id).length} zone(s)?`, { title: 'Remove phase', ok: 'Remove', danger: true })) { ph.removePhase(p.id); render(); } }, { cls: 'ghost icon small danger', iconName: 'trash', title: 'Remove phase' })));
      for (const z of ph.zones.filter((q) => q.phaseId === p.id)) {
        const area = Math.abs(ringArea(z.ring)) / (ft * ft);
        card.append(h('div', { class: 'row' },
          text(z.name, (v) => ph.updateZone(z.id, { name: v.trim() || z.name }), { style: { width: '84px' }, title: `${fmtInt(area)} sq ft · ${z.source}` }),
          select(STAGES.map((s) => ({ value: s.key, label: s.name })), z.stage, (v) => ph.updateZone(z.id, { stage: v }), { class: 'grow', title: 'Stage while this phase is under construction' }),
          select(ph.phases.map((q, i) => ({ value: q.id, label: `Ph ${i + 1}` })), z.phaseId, (v) => { ph.updateZone(z.id, { phaseId: v }); render(); }, { style: { width: '62px' }, title: 'Phase' }),
          button('', () => frameZone(z), { cls: 'ghost icon small', iconName: 'frame', title: 'Zoom to zone' }),
          button('', () => { ph.removeZone(z.id); render(); }, { cls: 'ghost icon small danger', iconName: 'trash', title: 'Remove zone' })));
      }
      pz.append(card);
    });
    el.append(section(`Phases and work zones (${ph.zones.length})`, pz, true));

    // temporary traffic
    const tr = h('div');
    tr.append(h('p', { class: 'hint' }, 'Tick the alignments that carry traffic during construction (from the TCP design) and the phases they are used in. Lanes are laid out from the alignment: to its right, left or centered on it.'));
    tr.append(h('div', { class: 'wrap' }, button('Find by name', () => { const n = ph.guessMOT(); toast(n ? `Set up ${n} traffic alignment(s) from names with MOT, TCP, TEMP, DETOUR…` : 'No alignment names look like temporary traffic alignments.', n ? 'good' : 'info'); render(); }, { cls: 'small' })));
    for (const a of app.alignments) {
      const m = ph.motOf(a);
      const card = h('div', { class: 'card' + (m ? ' sel' : '') });
      card.append(h('div', { class: 'title' }, check(!!m, (v) => { ph.setMOT(a, v ? { phases: ph.phases.map((q) => q.id) } : null); render(); }, { title: 'Carries traffic during construction' }), h('span', { class: 'name' }, a.name)));
      if (m) {
        card.append(h('div', { class: 'wrap' }, ...[...ph.phases.map((q, i) => ({ id: q.id, label: `Ph ${i + 1}` })), { id: 'final', label: 'Finished' }].map((q) =>
          h('label', { class: 'chip' }, check(m.phases.includes(q.id), (v) => ph.setMOT(a, { phases: v ? [...m.phases, q.id] : m.phases.filter((x) => x !== q.id) })), q.label))));
        card.append(row('Lanes', num(m.lanes, (v) => ph.setMOT(a, { lanes: Math.max(1, Math.min(6, Math.round(v))) }), { step: 1, min: 1, max: 6, width: '48px' }),
          num(m.width, (v) => ph.setMOT(a, { width: v }), { step: 0.5, width: '56px', title: `Lane width (${u === 'm' ? 'm' : 'ft'})` }),
          select([{ value: 'right', label: 'right of it' }, { value: 'center', label: 'centered' }, { value: 'left', label: 'left of it' }], m.side, (v) => ph.setMOT(a, { side: v }), { class: 'grow' })));
        card.append(row('Traffic', select([{ value: 'ahead', label: 'ahead on station' }, { value: 'back', label: 'back on station' }], m.dir, (v) => ph.setMOT(a, { dir: v }), { class: 'grow' }),
          num(m.mph, (v) => ph.setMOT(a, { mph: v }), { step: 5, width: '52px', title: 'Work zone speed (mph)' })));
      }
      tr.append(card);
    }
    el.append(section('Temporary traffic (MOT)', tr, false));

    // settings
    const S = ph.settings, st = h('div');
    const set = (k) => (v) => { S[k] = v; ph.changed('settings'); };
    st.append(row('Temporary slope 1:', num(S.slope, set('slope'), { step: 0.5, min: 0.5, width: '60px' })));
    st.append(row('Shore edges over', num(S.shoreHeight, set('shoreHeight'), { step: 0.5, min: 0, width: '60px' }), h('span', { class: 'muted' }, 'ft high next to traffic')));
    st.append(row('Next to traffic', num(S.trafficBuffer, set('trafficBuffer'), { step: 1, min: 0, width: '60px' }), h('span', { class: 'muted' }, 'ft from a lane')));
    st.append(row('Grid', num(S.cell, set('cell'), { step: 0.5, min: 0.5, width: '60px' }), h('span', { class: 'muted' }, 'ft cells')));
    st.append(h('div', { class: 'wrap' }, ...[['devices', 'Devices and signs'], ['equipment', 'Equipment'], ['crews', 'Crews'], ['traffic', 'Traffic']].map(([k, label]) => h('label', { class: 'chip' }, check(S[k], set(k)), label))));
    el.append(section('Settings', st, false));

    // Unreal
    el.append(h('div', { class: 'row', style: { marginTop: '8px' } }, button('Export phases for Unreal', async () => {
      if (!ph.result) await build(ph.view.index);
      if (!ph.result) return;
      const m = await import('../../phasing/unreal-phases.js');
      m.exportPhasesForUnreal(app);
    }, { cls: 'small', iconName: 'export', disabled: !ph.zones.length, title: 'A .zip with the scene, each phase and the placements; unreal/workzones builds the phased level from it' })));
  }

  app.bus.on('phasing-changed', (what) => {
    if (ph.view.on) { app.phasingPreview.hide(); ph.view.on = false; }
    if (!['zones', 'mot', 'settings'].includes(what) || !el.contains(document.activeElement)) render();
  });
  for (const ev of ['models-changed', 'alignments-changed']) app.bus.on(ev, () => { ph.changed('files'); });
  app.bus.on('origin-changed', () => { if (ph.view.on) build(ph.view.index); });
  app.bus.on('phasing-view', () => { if (!building) render(); });
  render();
  return { id: 'workzones', title: 'Phasing', el, onShow: render };
}
