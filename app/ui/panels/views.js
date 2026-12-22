import * as THREE from 'three';
import { h, button, text, clear, toast, modal, pickFiles } from '../dom.js';
import { importPanos } from '../../scene/pano.js';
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
  app.pano.close();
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
  app.pano.close();
  if (v.pano) app.pano.open(v).catch((e) => toast(`Could not open the 360° image: ${e.message || e}`, 'error', 8000));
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
  rig.flyTo(new THREE.Vector3().fromArray(cam.position), new THREE.Vector3().fromArray(cam.target), v.pano ? 0.01 : 1.2);
}

export function viewsPanel(app) {
  const el = h('div');

  async function rename(v) {
    const i = text(v.name, null, { class: 'grow' });
    if (await modal('Rename view', i, [{ label: 'Cancel', value: false }, { label: 'Rename', value: true, primary: true }]) !== true) return;
    if (i.value.trim()) { v.name = i.value.trim(); app.bus.emit('views-changed'); }
  }

  function render() {
    clear(el);
    const nameIn = text('', null, { placeholder: 'Name (optional)', class: 'grow' });
    const save = () => { app.views.push(captureView(app, nameIn.value.trim())); app.bus.emit('views-changed'); toast('View saved.', 'good', 2000); };
    nameIn.addEventListener('keydown', (e) => { if (e.key === 'Enter') save(); });
    el.append(h('h3', null, 'Saved views'));
    el.append(h('p', { class: 'hint' }, 'Save the current camera — including a paused drive position — and return to it later. Views are saved with the project.'));
    el.append(h('div', { class: 'row' }, nameIn, button('Save view', save, { cls: 'small primary', iconName: 'camera' })));
    el.append(h('div', { class: 'row' }, button('Add 360° images', async () => {
      const files = await pickFiles({ accept: '.jpg,.jpeg,.png,.webp,.json' });
      const added = await importPanos(app, files);
      if (added.length) restoreView(app, added[0]);
    }, { cls: 'small', iconName: 'look', title: 'Add finished 360° renders (2:1 images), for example from Unreal Engine. Include the .json list to place them automatically; otherwise they go where the camera is now.' }),
      button('Export for Unreal', async () => { const m = await import('../../project/unreal-export.js'); m.exportForUnreal(app); }, { cls: 'small', iconName: 'export', title: 'Save the scene and your saved views so Unreal Engine can render them as 360° images (see unreal/README.md)' })));
    if (!app.views.length) { el.append(h('div', { class: 'empty' }, 'No saved views yet.')); return; }
    const list = h('div', { class: 'list' });
    app.views.forEach((v, i) => {
      const nm = h('span', { class: 'name', title: 'Double-click to rename' }, v.name);
      nm.addEventListener('dblclick', () => { rename(v); });
      const item = h('div', { class: 'item', style: { cursor: 'pointer' } },
        v.thumb ? h('img', { class: 'thumb', src: v.thumb, alt: '' }) : null,
        h('div', { style: { flex: 1, minWidth: 0 } }, nm, h('div', { class: 'meta' }, v.pano ? '360° view' : v.drive ? 'Drive position' : 'Orbit view')),
        button('', (e) => { e.stopPropagation(); if (i > 0) { [app.views[i - 1], app.views[i]] = [app.views[i], app.views[i - 1]]; render(); } }, { cls: 'ghost icon small', iconName: 'chevronUp', title: 'Move up' }),
        button('', (e) => { e.stopPropagation(); if (app.pano.view === v) app.pano.close(); if (v.pano) app.panos.delete(v.pano.id); app.views.splice(i, 1); app.bus.emit('views-changed'); }, { cls: 'ghost icon small danger', iconName: 'trash', title: 'Delete' }));
      item.addEventListener('click', () => restoreView(app, v));
      list.append(item);
    });
    el.append(list);
  }

  app.bus.on('views-changed', render);
  render();
  return { id: 'views', title: 'Views', el };
}
