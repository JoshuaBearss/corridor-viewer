// Viewport clicks: element selection (with class reassignment) and tool point picking.

import * as THREE from 'three';
import { h, button, select, clear } from './dom.js';
import { fmtInt } from '../core/util.js';
import { shortMaterialName } from '../model/classes.js';
import { describePoint } from '../tools/measure.js';

export function installInteraction(app) {
  const canvas = app.viewer.renderer.domElement;
  app.tool = null;

  app.setTool = (tool) => {
    const prev = app.tool;
    app.tool = tool;
    if (prev && prev !== tool) prev.cancel?.();
    app.shell.setToolHint(tool?.hint || '');
    canvas.style.cursor = tool ? 'crosshair' : '';
    app.bus.emit('tool-changed', tool);
  };

  /** Nearest point on a visible alignment line to a screen position (within maxPx). */
  app.pickAlignmentPoint = (ndc, maxPx = 25) => {
    const cam = app.viewer.camera, rect = canvas.getBoundingClientRect();
    const sx = ((ndc.x + 1) / 2) * rect.width, sy = ((1 - ndc.y) / 2) * rect.height;
    const v = new THREE.Vector3();
    let best = null;
    for (const a of app.alignments) {
      if (!a.visible) continue;
      const it = app.alignView.items.get(a.id);
      if (!it) continue;
      let prev = null;
      for (const p of it.points) {
        v.copy(p).project(cam);
        const cur = v.z < 1 ? { x: ((v.x + 1) / 2) * rect.width, y: ((1 - v.y) / 2) * rect.height, p } : null;
        if (cur && prev) {
          const dx = cur.x - prev.x, dy = cur.y - prev.y, L2 = dx * dx + dy * dy || 1;
          const t = Math.max(0, Math.min(1, ((sx - prev.x) * dx + (sy - prev.y) * dy) / L2));
          const d = Math.hypot(prev.x + dx * t - sx, prev.y + dy * t - sy);
          if (d < maxPx && (!best || d < best.d)) best = { d, a, p: prev.p.clone().lerp(cur.p, t) };
        }
        prev = cur;
      }
    }
    if (!best) return null;
    const w = app.coords.fromScene(best.p);
    const pr = best.a.h.project(w[0], w[1]);
    const prof = app.profileOf(best.a);
    const Z = prof ? prof.elevationAt(best.a.h.internalStation(pr.s)) : NaN;
    return { alignment: best.a, s: pr.s, sta: best.a.h.stationAt(pr.s), E: pr.x, N: pr.y, Z };
  };

  // ---- click detection (ignores drags used for orbiting/looking)
  let down = null;
  canvas.addEventListener('pointerdown', (e) => { if (e.button === 0) down = { x: e.clientX, y: e.clientY, t: performance.now() }; });
  canvas.addEventListener('pointerup', (e) => {
    if (!down || e.button !== 0) return;
    const moved = Math.hypot(e.clientX - down.x, e.clientY - down.y);
    const dt = performance.now() - down.t;
    down = null;
    if (moved > 5 || dt > 700) return;
    onClick(e);
  });

  function onClick(ev) {
    const ndc = app.viewer.ndc(ev);
    if (app.tool) {
      const hit = app.viewer.pick(ndc, app.hitFilter);
      app.tool.click?.({ ndc, ev, hit });
      return;
    }
    if (app.rig.mode === 'drive') return; // clicks while driving are for looking around
    const hit = app.viewer.pick(ndc, app.hitFilter);
    if (!hit) { app.select(null); return; }
    const layer = hit.object.userData.layer;
    const index = layer.elementFromHit(hit);
    if (index < 0) { app.select(null); return; }
    app.select({ layer, index, point: app.coords.fromScene(hit.point) });
  }

  window.addEventListener('keydown', (e) => {
    if (e.key === 'Escape' && app.tool) { app.setTool(null); e.stopPropagation(); }
  }, true);

  // ---- selection info card
  const card = h('div', { id: 'pickinfo', class: 'overlay glass' });
  app.shell.viewport.append(card);
  function renderCard(sel) {
    clear(card);
    card.classList.toggle('show', !!sel);
    if (!sel) return;
    const el = sel.layer.elements[sel.index];
    const mm = app.materials;
    const cls = mm.classes[el.cls];
    card.append(h('div', { class: 'pi-title' }, h('span', { class: 'swatch', style: { background: cls?.color } }), h('span', { class: 'name', title: el.name }, el.name || '(unnamed element)'),
      button('', () => app.select(null), { cls: 'ghost icon small', iconName: 'close', title: 'Close (Esc)' })));
    card.append(h('div', { class: 'kv' },
      h('span', { class: 'k' }, 'Material'), h('span', { class: 'v', title: el.material }, shortMaterialName(el.material)),
      h('span', { class: 'k' }, 'Triangles'), h('span', { class: 'v' }, fmtInt(el.indices.length / 3)),
      h('span', { class: 'k' }, 'Model'), h('span', { class: 'v' }, sel.layer.name)));
    if (sel.point) {
      const info = describePoint(app, sel.point);
      card.append(h('div', { class: 'kv', style: { marginTop: '4px' } }, ...info.lines.flatMap((l, i) => [h('span', { class: 'k' }, i ? '' : 'Clicked'), h('span', { class: 'v' }, l)])));
    }
    const opts = mm.classes.map((c, i) => ({ value: String(i), label: c.name }));
    card.append(h('div', { class: 'row' }, h('label', { class: 'lbl' }, 'All "' + shortMaterialName(el.material).slice(0, 18) + '"'),
      select(opts, String(el.cls), (v) => {
        sel.layer.setMaterialClass(el.material, mm.classes[+v].key, mm);
        app.viewer.invalidate();
        app.bus.emit('models-changed');
        renderCard(app.selection);
      }, { class: 'grow' })));
    card.append(h('div', { class: 'row' }, h('label', { class: 'lbl' }, 'Only this element'),
      select([{ value: '', label: '(same as material)' }, ...opts], sel.layer.elementOverrides[sel.index] ? String(el.cls) : '', (v) => {
        sel.layer.setElementClass(sel.index, v === '' ? null : mm.classes[+v].key, mm);
        app.viewer.invalidate();
        app.bus.emit('models-changed');
        renderCard(app.selection);
      }, { class: 'grow' })));
    card.append(h('div', { class: 'wrap', style: { marginTop: '4px' } },
      button('Hide element', () => { sel.layer.setElementHidden(sel.index, true); app.select(null); app.viewer.invalidate(); }, { cls: 'small' }),
      button('Show all hidden', () => { sel.layer.elements.forEach((x, i) => { if (x.hidden) sel.layer.setElementHidden(i, false); }); app.viewer.invalidate(); }, { cls: 'small' })));
  }
  app.bus.on('selection-changed', renderCard);
}
