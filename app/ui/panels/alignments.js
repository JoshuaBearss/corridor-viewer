import * as THREE from 'three';
import { h, button, select, check, row, text, clear, modal, toast, askConfirm } from '../dom.js';
import { fmtNum, uid } from '../../core/util.js';
import { fmtStation, parseStation, fmtLen } from '../../core/units.js';

export function alignmentsPanel(app) {
  const el = h('div');

  function render() {
    clear(el);
    el.append(h('h3', null, 'Alignments', h('span', { class: 'grow' }), h('span', { class: 'badge' }, String(app.alignments.length))));
    if (!app.alignments.length) {
      el.append(h('div', { class: 'empty' }, 'No alignments. Add a LandXML file exported from OpenRoads / Civil 3D (alignments with profiles).'));
    }
    const u = app.units;
    for (const a of app.alignments) {
      const active = app.activeRouteKey === 'a:' + a.id;
      const card = h('div', { class: 'card' + (active ? ' sel' : '') });
      const color = h('input', { type: 'color', value: a.color, title: 'Line color' });
      color.addEventListener('change', () => { a.color = color.value; app._drawAlignment(a); });
      card.append(h('div', { class: 'title' },
        check(a.visible, (v) => { a.visible = v; app.alignView.setVisible(a.id, v); }, { title: 'Show/hide' }),
        color,
        h('span', { class: 'name', title: a.desc || a.name }, a.name),
        button('', () => frameAlignment(a), { cls: 'ghost icon small', iconName: 'frame', title: 'Zoom to alignment' }),
        button('', async () => { if (await askConfirm(`Remove alignment ${a.name} from the project?`, { title: 'Remove alignment', ok: 'Remove', danger: true })) app.removeAlignment(a.id); }, { cls: 'ghost icon small danger', iconName: 'trash', title: 'Remove' })));
      card.append(h('div', { class: 'sub' }, `${fmtStation(a.h.staStart, u)} → ${fmtStation(a.h.staEnd, u)} · ${fmtLen(a.h.length, u, 0)}${a.h.equations.length ? ` · ${a.h.equations.length} sta. eq.` : ''}`));
      const profOpts = [{ value: '-1', label: a.profiles.length ? '(none — follow the model surface)' : '(no profile — follows model surface)' },
        ...a.profiles.map((p, i) => ({ value: String(i), label: (p.surface ? 'Surface: ' : '') + p.name }))];
      card.append(row('Profile', select(profOpts, String(a.profileIndex), (v) => {
        a.profileIndex = +v;
        app._drawAlignment(a);
        if (app.activeRouteKey) app._rebuildActiveRoute();
        app.bus.emit('alignments-changed');
      }, { class: 'grow' })));
      card.append(h('div', { class: 'wrap', style: { marginTop: '4px' } },
        button(active && app.drive.active ? 'Driving' : 'Drive', () => { app.setActiveRoute('a:' + a.id); app.startDrive(); render(); }, { cls: 'small primary', iconName: 'car' }),
        button(active ? 'Selected for drive' : 'Use for drive', () => { app.setActiveRoute('a:' + a.id); render(); }, { cls: 'small' + (active ? ' on' : '') })));
      el.append(card);
    }

    // ---- routes
    el.append(h('h3', null, 'Linked routes', h('span', { class: 'grow' }),
      button('New', () => editRoute(null), { cls: 'small', iconName: 'add', disabled: app.alignments.length < 1 })));
    el.append(h('p', { class: 'hint' }, 'Chain alignments (e.g. mainline → off-ramp → crossroad) into one continuous drive. Gaps between pieces are bridged smoothly.'));
    if (!app.routes.length) el.append(h('div', { class: 'empty' }, 'No linked routes yet.'));
    for (const r of app.routes) {
      const active = app.activeRouteKey === 'r:' + r.id;
      const parts = r.segments.map((s) => app.alignmentById(s.alignmentId)?.name || '?').join(' → ');
      el.append(h('div', { class: 'card' + (active ? ' sel' : '') },
        h('div', { class: 'title' }, h('span', { class: 'name' }, r.name),
          button('', () => { app.routes = app.routes.filter((x) => x !== r); if (active) app.setActiveRoute(null); app.bus.emit('routes-changed'); }, { cls: 'ghost icon small danger', iconName: 'trash', title: 'Delete route' })),
        h('div', { class: 'sub' }, parts),
        h('div', { class: 'wrap', style: { marginTop: '4px' } },
          button('Drive', () => { app.setActiveRoute('r:' + r.id); app.startDrive(); }, { cls: 'small primary', iconName: 'car' }),
          button('Edit', () => editRoute(r), { cls: 'small' }))));
    }
  }

  function frameAlignment(a) {
    const it = app.alignView.items.get(a.id);
    if (!it) return;
    const box = new THREE.Box3().setFromPoints(it.points);
    app.rig.frameBox(box, { pitchDeg: 55 });
  }

  async function editRoute(r) {
    const draft = r ? JSON.parse(JSON.stringify(r)) : { id: uid('rt'), name: `Route ${app.routes.length + 1}`, segments: [] };
    if (!draft.segments.length && app.alignments[0]) {
      const a = app.alignments[0];
      draft.segments.push({ alignmentId: a.id, staFrom: a.h.staStart, staTo: a.h.staEnd });
    }
    const box = h('div');
    const u = app.units;
    const draw = () => {
      clear(box);
      box.append(row('Name', text(draft.name, (v) => { draft.name = v; }, { class: 'grow' })));
      box.append(h('p', { class: 'hint' }, 'Pieces are driven in order. Set "from" greater than "to" to drive a piece back on station.'));
      draft.segments.forEach((s, i) => {
        const al = app.alignmentById(s.alignmentId);
        const aSel = select(app.alignments.map((a) => ({ value: a.id, label: a.name })), s.alignmentId, (v) => {
          const a = app.alignmentById(v);
          s.alignmentId = v; s.staFrom = a.h.staStart; s.staTo = a.h.staEnd; draw();
        });
        const from = text(fmtStation(s.staFrom, u), (v) => { const x = parseStation(v, u); if (Number.isFinite(x)) s.staFrom = x; }, { style: { width: '100px' } });
        const to = text(fmtStation(s.staTo, u), (v) => { const x = parseStation(v, u); if (Number.isFinite(x)) s.staTo = x; }, { style: { width: '100px' } });
        box.append(h('div', { class: 'card' },
          h('div', { class: 'title' }, h('span', { class: 'badge' }, String(i + 1)), aSel,
            button('', () => { if (i > 0) { [draft.segments[i - 1], draft.segments[i]] = [draft.segments[i], draft.segments[i - 1]]; draw(); } }, { cls: 'ghost icon small', iconName: 'chevronUp', title: 'Move up' }),
            button('', () => { draft.segments.splice(i, 1); draw(); }, { cls: 'ghost icon small danger', iconName: 'trash', title: 'Remove' })),
          row('From / to', from, to, button('', () => { [s.staFrom, s.staTo] = [s.staTo, s.staFrom]; draw(); }, { cls: 'ghost icon small', iconName: 'swap', title: 'Reverse' })),
          al ? h('div', { class: 'sub' }, `Range ${fmtStation(al.h.staStart, u)} – ${fmtStation(al.h.staEnd, u)}`) : null));
      });
      box.append(button('Add piece', () => {
        const last = draft.segments[draft.segments.length - 1];
        const lastA = last ? app.alignmentById(last.alignmentId) : null;
        // suggest the alignment that starts nearest to where the route ends
        let best = app.alignments[0], bd = Infinity;
        if (lastA) {
          const end = lastA.h.evaluate(lastA.h.distanceAt(last.staTo));
          for (const a of app.alignments) {
            if (a === lastA) continue;
            const p = a.h.project(end.x, end.y);
            if (p.dist < bd) { bd = p.dist; best = a; }
          }
        }
        let start = best.h.staStart;
        if (lastA) {
          const e = lastA.h.evaluate(lastA.h.distanceAt(last.staTo));
          start = best.h.stationAt(best.h.project(e.x, e.y).s);
        }
        draft.segments.push({ alignmentId: best.id, staFrom: start, staTo: best.h.staEnd });
        draw();
      }, { cls: 'small', iconName: 'add' }));
    };
    draw();
    const res = await modal(r ? 'Edit route' : 'New linked route', box, [{ label: 'Cancel', value: null }, { label: 'Save route', value: 'save', primary: true }]);
    if (res !== 'save') return;
    if (!draft.segments.length) { toast('A route needs at least one piece.', 'warn'); return; }
    const i = app.routes.findIndex((x) => x.id === draft.id);
    if (i >= 0) app.routes[i] = draft; else app.routes.push(draft);
    app.bus.emit('routes-changed');
    app.setActiveRoute('r:' + draft.id);
  }

  for (const ev of ['alignments-changed', 'routes-changed', 'route-changed', 'units-changed', 'drive-stop', 'drive-play']) app.bus.on(ev, render);
  render();
  void fmtNum;
  return { id: 'alignments', title: 'Alignments', el };
}
