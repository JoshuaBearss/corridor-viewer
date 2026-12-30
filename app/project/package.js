// Project packages (.cdproj): a zip with project.json, LandXML files, processed models and textures.
// Models are stored in a compact binary form (already cleaned and welded), so packages open fast.

import { zip, unzip, strToU8, strFromU8 } from 'fflate';
import { downloadBlob, yieldUI, extOf } from '../core/util.js';
import { toast, askConfirm } from '../ui/dom.js';
import { importElements } from '../model/importer.js';

export const FORMAT = 'corridor-viewer-project';

// ---------------------------------------------------------------------------------------------
// binary model (CVM1)
// ---------------------------------------------------------------------------------------------
export function encodeModel(layer) {
  const meta = {
    v: 1, format: layer.format, origin: layer.origin, header: layer.header,
    elements: layer.elements.map((el) => el.excluded
      ? { name: el.name, material: el.material, excluded: true, dup: el.duplicateOf ?? null, np: 0, ni: 0 }
      : { name: el.name, material: el.material, color: el.color || null, texture: el.texture || '', bbox: el.bbox, fp: el.fp, np: el.positions.length / 3, ni: el.indices.length, nrm: !!el.normals }),
  };
  const metaBytes = strToU8(JSON.stringify(meta));
  let size = 8 + metaBytes.length;
  const pad4 = (n) => (n + 3) & ~3;
  size = pad4(size);
  for (const el of layer.elements) {
    if (el.excluded) continue;
    size += el.positions.byteLength;
    if (el.normals) size = pad4(size + el.normals.byteLength);
    size += el.indices.byteLength;
  }
  const buf = new ArrayBuffer(size), u8 = new Uint8Array(buf), dv = new DataView(buf);
  dv.setUint32(0, 0x314d5643, true); // 'CVM1'
  dv.setUint32(4, metaBytes.length, true);
  u8.set(metaBytes, 8);
  let off = pad4(8 + metaBytes.length);
  for (const el of layer.elements) {
    if (el.excluded) continue;
    u8.set(new Uint8Array(el.positions.buffer, el.positions.byteOffset, el.positions.byteLength), off); off += el.positions.byteLength;
    if (el.normals) { u8.set(new Uint8Array(el.normals.buffer, el.normals.byteOffset, el.normals.byteLength), off); off = pad4(off + el.normals.byteLength); }
    u8.set(new Uint8Array(el.indices.buffer, el.indices.byteOffset, el.indices.byteLength), off); off += el.indices.byteLength;
  }
  return u8;
}

export function decodeModel(u8) {
  const buf = u8.buffer.slice(u8.byteOffset, u8.byteOffset + u8.byteLength);
  const dv = new DataView(buf);
  if (dv.getUint32(0, true) !== 0x314d5643) throw new Error('Not a Corridor Viewer model block');
  const mlen = dv.getUint32(4, true);
  const meta = JSON.parse(strFromU8(new Uint8Array(buf, 8, mlen)));
  const pad4 = (n) => (n + 3) & ~3;
  let off = pad4(8 + mlen);
  const elements = meta.elements.map((m) => {
    if (m.excluded) return { name: m.name, material: m.material, excluded: true, duplicateOf: m.dup, positions: new Float32Array(0), normals: null, indices: new Uint32Array(0), bbox: [0, 0, 0, 0, 0, 0], fp: 'x', color: null, texture: '' };
    const positions = new Float32Array(buf, off, m.np * 3); off += m.np * 12;
    let normals = null;
    if (m.nrm) { normals = new Int8Array(buf, off, m.np * 3); off = pad4(off + m.np * 3); }
    const indices = new Uint32Array(buf, off, m.ni); off += m.ni * 4;
    return { name: m.name, material: m.material, color: m.color, texture: m.texture, bbox: m.bbox, fp: m.fp, positions, normals, indices };
  });
  return { format: meta.format, origin: meta.origin, header: meta.header || {}, elements };
}

// ---------------------------------------------------------------------------------------------
// save
// ---------------------------------------------------------------------------------------------
export async function buildPackage(app, onProgress) {
  const files = {};
  const safe = (s) => String(s).replace(/[^\w.\- ]+/g, '_');
  const project = {
    format: FORMAT, version: 1, saved: new Date().toISOString(),
    project: { ...app.project },
    origin: app.coords.toJSON(),
    sources: [], models: [], textures: [],
    alignments: app.alignments.map((a) => ({ id: a.id, name: a.name, color: a.color, visible: a.visible, profileIndex: a.profileIndex, sourceId: a.sourceId })),
    routes: app.routes, views: app.views, activeRouteKey: app.activeRouteKey,
    materials: app.materials.toJSON(), texOn: app.materials.uniforms.uTexOn.value,
    panos: [], props: app.props.toJSON(),
    env: app.viewer.env.toJSON(), quality: app.viewer.quality, labelDistance: app.alignView.labelDistance,
    drive: app.drive.toJSON(),
    xsection: app.xsection?.toJSON(),
    camera: app.rig.getState(),
  };
  app.sources.forEach((s, i) => {
    const path = `landxml/${i}_${safe(s.name)}`;
    files[path] = [strToU8(s.text), { level: 6 }];
    project.sources.push({ id: s.id, name: s.name, path });
  });
  let k = 0;
  for (const m of app.models) {
    if (m.format === 'landxml-surface') continue;
    onProgress?.(`Packing ${m.name}`, 0.1 + 0.6 * (k++ / Math.max(1, app.models.length)));
    await yieldUI();
    const path = `models/${safe(m.id)}.cvm`;
    files[path] = [encodeModel(m), { level: 4 }];
    project.models.push({ ...m.toJSON(), path, stats: { triangles: m.stats.triangles, duplicates: m.stats.duplicates, strayTriangles: m.stats.strayTriangles }, registered: !!m.registered, autoPlaced: !!m.autoPlaced });
  }
  for (const t of app.materials.library.exportFiles()) {
    const path = `textures/${safe(t.name)}`;
    files[path] = [t.bytes, { level: 0 }];
    project.textures.push({ name: t.name, mime: t.mime, path });
  }
  const used = new Set(app.views.map((v) => v.pano?.id));
  for (const [id, p] of app.panos) {
    if (!used.has(id)) continue;
    const path = `panos/${safe(id)}.${p.mime.split('/')[1]}`;
    files[path] = [p.bytes, { level: 0 }];
    project.panos.push({ id, mime: p.mime, path });
  }
  files['project.json'] = [strToU8(JSON.stringify(project, null, 1)), { level: 6 }];
  onProgress?.('Compressing', 0.75);
  const out = await new Promise((res, rej) => zip(files, { level: 6 }, (err, data) => (err ? rej(err) : res(data))));
  onProgress?.('Done', 1);
  return out;
}

export async function saveProject(app) {
  const data = await app.run('Saving project', (p) => buildPackage(app, p));
  if (!data) return;
  const name = (app.project.name || 'project').replace(/[^\w\- ]+/g, '_');
  downloadBlob(new Blob([data], { type: 'application/zip' }), `${name}.cdproj`);
  toast(`Saved ${name}.cdproj (${(data.length / 1e6).toFixed(1)} MB). Anyone can open it with this viewer.`, 'good', 7000);
}

// ---------------------------------------------------------------------------------------------
// open
// ---------------------------------------------------------------------------------------------
export async function openProjectFile(app, file) {
  const bytes = new Uint8Array(await file.arrayBuffer());
  return openPackageBytes(app, bytes, file.name);
}

export async function openEmbeddedProject(app, el) {
  const b64 = el.textContent.trim();
  if (!b64) return;
  const res = await fetch('data:application/octet-stream;base64,' + b64);
  const bytes = new Uint8Array(await res.arrayBuffer());
  el.textContent = ''; // free the text
  return openPackageBytes(app, bytes, 'embedded project');
}

export async function openPackageBytes(app, bytes, label) {
  const replacing = !!(app.models.length || app.alignments.length);
  if (replacing && !(await askConfirm('Replace the current project with the one being opened?', { title: 'Open project', ok: 'Replace' }))) return null;
  return app.run(`Opening ${label}`, async (p) => {
    p('Unpacking', 0.02);
    const files = await new Promise((res, rej) => unzip(bytes, (err, data) => (err ? rej(err) : res(data))));
    if (!files['project.json']) throw new Error('This file is not a Corridor Viewer project (project.json missing).');
    const pj = JSON.parse(strFromU8(files['project.json']));
    if (pj.format !== FORMAT) throw new Error('Unknown project format.');
    if (replacing) resetApp(app);
    Object.assign(app.project, pj.project || {});
    app.bus.emit('project-changed');
    if (pj.origin) { app.coords.set(...pj.origin); }
    if (pj.materials) app.materials.fromJSON(pj.materials);
    if (pj.texOn !== undefined) app.materials.uniforms.uTexOn.value = pj.texOn;
    for (const t of pj.textures || []) {
      const b = files[t.path];
      if (b) { try { await app.materials.library.addImage(t.name, b.slice().buffer, t.mime); } catch { /* skip */ } }
    }
    app.materials.updateUniforms();
    if (pj.env) app.viewer.env.fromJSON(pj.env);
    if (pj.quality) app.viewer.applyQuality(pj.quality);
    if (pj.labelDistance) app.alignView.labelDistance = pj.labelDistance;
    // alignments
    for (const s of pj.sources || []) {
      const b = files[s.path];
      if (!b) continue;
      const presets = (pj.alignments || []).filter((a) => a.sourceId === s.id);
      app.loadLandXMLText(strFromU8(b), s.name, { silent: true, sourceId: s.id, presets });
    }
    // models
    let i = 0;
    for (const m of pj.models || []) {
      const b = files[m.path];
      if (!b) continue;
      p(`Loading ${m.name}`, 0.1 + 0.8 * (i++ / pj.models.length));
      const data = decodeModel(b);
      const layer = await importElements(data, { materials: app.materials, projectUnits: app.project.units, json: m, id: m.id, name: m.name, fileName: m.fileName });
      layer.registered = !!m.registered;
      layer.autoPlaced = !!m.autoPlaced;
      layer.unitsAuto = false;
      if (m.stats) Object.assign(layer.stats, { triangles: m.stats.triangles, duplicates: m.stats.duplicates, strayTriangles: m.stats.strayTriangles });
      app._addLayer(layer, { silent: true });
    }
    app.routes = pj.routes || [];
    for (const p of pj.panos || []) if (files[p.path]) app.panos.set(p.id, { bytes: files[p.path].slice(), mime: p.mime });
    app.views = pj.views || [];
    if (pj.drive) app.drive.fromJSON(pj.drive);
    app.bus.emit('routes-changed');
    app.bus.emit('views-changed');
    app.bus.emit('models-changed');
    app.bus.emit('alignments-changed');
    app.redrawAlignments();
    const key = pj.activeRouteKey && app.buildRoute(pj.activeRouteKey) ? pj.activeRouteKey : (app.alignments[0] ? 'a:' + app.alignments[0].id : null);
    app.setActiveRoute(key, {});
    if (pj.drive && Number.isFinite(pj.drive.d)) app.drive.seek(pj.drive.d);
    app.bus.emit('drive-settings');
    await app.props.fromJSON(pj.props);
    if (pj.xsection) app.xsection?.fromJSON(pj.xsection);
    // camera: first saved view, else the saved camera, else frame all
    if (app.views.length) {
      const { restoreView } = await import('../ui/panels/views.js');
      restoreView(app, app.views[0]);
    } else if (pj.camera?.position) {
      const THREE = await import('three');
      app.rig.flyTo(new THREE.Vector3().fromArray(pj.camera.position), new THREE.Vector3().fromArray(pj.camera.target), 0.01);
    } else app.frameAll();
    app.followContent(); // projects saved with an origin far from their content
    if (app.project.description) toast(app.project.description, 'info', 12000);
    return pj;
  });
}

function resetApp(app) {
  app.pano.close();
  app.panos.clear();
  app.drive.stop();
  app.aerial?.remove(); // before the files, so it isn't reloaded while they go
  app.xsection?.show(false);
  for (const m of [...app.models]) app.removeModel(m.id);
  for (const a of [...app.alignments]) app.removeAlignment(a.id);
  app.sources = [];
  app.routes = [];
  app.views = [];
  app.coords.origin = null;
  app.project.unitsFromFile = false;
  app.project.crs = null;
  delete app.project.imagery;
  app.setActiveRoute(null);
}

export { extOf };
