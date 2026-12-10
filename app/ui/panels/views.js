import * as THREE from 'three';
import { h, button, text, clear, toast } from '../dom.js';
import { uid } from '../../core/util.js';
import { fmtStation } from '../../core/units.js';

/** Small JPEG of the current view. */
export function captureThumb(app, w = 192, hgt = 108) {
  app.viewer.renderFrame();
  const src = app.viewer.renderer.domElement;
  const cv = document.createElement('canvas');
  cv.width = w; cv.height = hgt;
  const g = cv.getContext('2d');
  const sa = src.width / src.height, da = w / hgt;
  let sw = src.width, sh = src.height, sx = 0, sy = 0;
  if (sa > da) { sw = sh * da; sx = (src.width - sw) / 2; } else { sh = sw / da; sy = (src.height - sh) / 2; }
  g.drawImage(src, sx, sy, sw, sh, 0, 0, w, hgt);
  return cv.toDataURL('image/jpeg', 0.72);
}

export function captureView(app, name) {
  const d = app.drive;
  const v = {
    id: uid('view'),
    name: name || `View ${app.views.length + 1}`,
    thumb: captureThumb(app),
    camera: app.rig.getState(),
    drive: d.active ? { routeKey: app.activeRouteKey, d: d.d, settings: { ...d.settings } } : null,
    created: new Date().toISOString(),
  };
  if (d.active && d.state && Number.isFinite(d.state.sta)) v.name = name || `${d.state.alignmentName} ${fmtStation(d.state.sta, app.units)}`;
  return v;
}

export function restoreView(app, v) {
  const rig = app.rig, d = app.drive, cam = v.camera;
  if (v.drive && v.drive.routeKey) {
    Object.assign(d.settings, v.drive.settings || {});
    app.setActiveRoute(v.drive.routeKey);
    if (!d.route) { toast('The route for this view is no longer available.', 'warn'); return; }
    if (!d.active) { d.active = true; }
    d.pause(cam.mode === 'vehicle' ? 'vehicle' : 'look');
    d.seek(v.drive.d);
    rig.setMode(cam.mode === 'vehicle' ? 'vehicle' : 'look');
    rig.lookYaw = cam.lookYaw || 0;
    rig.lookPitch = cam.lookPitch || 0;
    app.viewer.camera.fov = cam.fov || rig.baseFov;
    app.viewer.camera.updateProjectionMatrix();
    if (cam.mode === 'vehicle') {
      app.viewer.camera.position.fromArray(cam.position);
      rig.controls.target.fromArray(cam.target);
      rig.controls.update();
    }
    app.bus.emit('drive-settings');
    app.viewer.invalidate();
    return;
  }
  if (d.active) d.stop();
  rig.flyTo(new THREE.Vector3().fromArray(cam.position), new THREE.Vector3().fromArray(cam.target), 1.2);
}

export function viewsPanel(app) {
  const el = h('div');

  function render() {
    clear(el);
    const nameIn = text('', null, { placeholder: 'Name (optional)', class: 'grow' });
    const save = () => { app.views.push(captureView(app, nameIn.value.trim())); app.bus.emit('views-changed'); toast('View saved.', 'good', 2000); };
    nameIn.addEventListener('keydown', (e) => { if (e.key === 'Enter') save(); });
    el.append(h('h3', null, 'Saved views'));
    el.append(h('p', { class: 'hint' }, 'Save the current camera — including a paused drive position — and return to it later. Views are saved with the project.'));
    el.append(h('div', { class: 'row' }, nameIn, button('Save view', save, { cls: 'small primary', iconName: 'camera' })));
    if (!app.views.length) { el.append(h('div', { class: 'empty' }, 'No saved views yet.')); return; }
    const list = h('div', { class: 'list' });
    app.views.forEach((v, i) => {
      const nm = h('span', { class: 'name', title: 'Double-click to rename' }, v.name);
      nm.addEventListener('dblclick', () => { const n = prompt('Rename view', v.name); if (n) { v.name = n; render(); } });
      const item = h('div', { class: 'item', style: { cursor: 'pointer' } },
        v.thumb ? h('img', { class: 'thumb', src: v.thumb, alt: '' }) : null,
        h('div', { style: { flex: 1, minWidth: 0 } }, nm, h('div', { class: 'meta' }, v.drive ? 'Drive position' : 'Orbit view')),
        button('', (e) => { e.stopPropagation(); if (i > 0) { [app.views[i - 1], app.views[i]] = [app.views[i], app.views[i - 1]]; render(); } }, { cls: 'ghost icon small', iconName: 'chevronUp', title: 'Move up' }),
        button('', (e) => { e.stopPropagation(); app.views.splice(i, 1); app.bus.emit('views-changed'); }, { cls: 'ghost icon small danger', iconName: 'trash', title: 'Delete' }));
      item.addEventListener('click', () => restoreView(app, v));
      list.append(item);
    });
    el.append(list);
  }

  app.bus.on('views-changed', render);
  render();
  return { id: 'views', title: 'Views', el };
}
