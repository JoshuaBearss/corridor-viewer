// Export for Unreal Engine: a .zip with scene.glb (the placed model, one mesh per material class, plus trees and
// traffic) and views.json (saved views as camera positions). unreal/render-360.ps1 turns it into 360° images.
// The glTF is in meters, y up, x = east, z = south, with its origin at the project's scene origin.

import * as THREE from 'three';
import { zip, strToU8 } from 'fflate';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import { downloadBlob, yieldUI, DEG } from '../core/util.js';
import { unitInfo } from '../core/units.js';
import { TEX_SIZE } from '../model/textures.js';
import { toast } from '../ui/dom.js';

const lin = (v) => (v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4);
const srgb = (v) => (v <= 0.0031308 ? v * 12.92 : 1.055 * v ** (1 / 2.4) - 0.055);
const canvas = (px) => { const c = document.createElement('canvas'); c.width = c.height = TEX_SIZE; c.getContext('2d').putImageData(new ImageData(px, TEX_SIZE, TEX_SIZE), 0, 0); return c; };
function tiled(px, color) {
  const t = new THREE.CanvasTexture(canvas(px));
  t.wrapS = t.wrapT = THREE.RepeatWrapping;
  t.flipY = false;
  t.colorSpace = color ? THREE.SRGBColorSpace : THREE.NoColorSpace;
  return t;
}

/** The class look as texture pixels (TEX_SIZE square, RGBA): color (class color x texture detail) and a normal map
 * from its brightness. Null when the class has no texture. */
export function classTextures(c, lib) {
  const base = new THREE.Color(c.color), it = c.tex && lib.items.get(c.tex);
  if (!it) return null;
  const N = TEX_SIZE, out = new Uint8ClampedArray(N * N * 4), H = new Float32Array(N * N), s = c.texStrength ?? 0.8;
  const b = [base.r, base.g, base.b], avg = it.avg.map((v) => Math.max(v, 0.02));
  for (let i = 0; i < N * N; i++) {
    for (let k = 0; k < 3; k++) {
      const rel = lin(it.pixels[4 * i + k] / 255) / avg[k];
      H[i] += rel / 3;
      out[4 * i + k] = 255 * srgb(Math.min(1, b[k] * (1 - s + s * rel)));
    }
    out[4 * i + 3] = 255;
  }
  const nrm = new Uint8ClampedArray(N * N * 4), amp = 1.1 * s;
  for (let y = 0; y < N; y++) for (let x = 0; x < N; x++) {
    const i = y * N + x, dx = (H[y * N + ((x + 1) % N)] - H[y * N + ((x + N - 1) % N)]) * amp, dy = (H[((y + 1) % N) * N + x] - H[((y + N - 1) % N) * N + x]) * amp;
    const l = 1 / Math.hypot(dx, dy, 1);
    nrm[4 * i] = 127.5 - 127.5 * dx * l; nrm[4 * i + 1] = 127.5 + 127.5 * dy * l; nrm[4 * i + 2] = 127.5 + 127.5 * l; nrm[4 * i + 3] = 255;
  }
  return { color: out, normal: nrm, size: N };
}

/** The class look as a glTF material. */
function classMaterial(c, lib) {
  const mat = new THREE.MeshStandardMaterial({ name: `CV_${c.key}`, roughness: c.rough, metalness: c.metal ? 0.8 : 0, side: THREE.DoubleSide });
  const tx = classTextures(c, lib);
  if (!tx) { mat.color.set(c.color); mat.vertexColors = !!c.useSource; return mat; }
  mat.map = tiled(tx.color, true);
  mat.normalMap = tiled(tx.normal, false);
  return mat;
}

/**
 * Split the display tiles by class; world-scale texture coordinates come from the main direction of each triangle.
 * groupOf(layer, tile, vertex, cls) -> { key, name } splits further (construction phasing: by role and stage level);
 * materialOf(group) replaces the class material.
 */
export async function modelMeshes(app, m2, onProgress, { groupOf = null, materialOf = null } = {}) {
  const classes = app.materials.classes, parts = new Map(), v = new THREE.Vector3(), n = new THREE.Vector3(), nm = new THREE.Matrix3();
  const tiles = app.models.filter((m) => m.visible).flatMap((m) => m.tiles.map((tile) => ({ layer: m, tile })));
  for (let t = 0; t < tiles.length; t++) {
    if (t % 12 === 0) { onProgress?.('Collecting geometry', 0.05 + 0.4 * (t / tiles.length)); await yieldUI(); }
    const { layer, tile } = tiles[t], mesh = tile.mesh, g = mesh.geometry, I = g.index.array, M = mesh.matrixWorld, flip = M.determinant() < 0;
    const P = g.getAttribute('position'), Nn = g.getAttribute('normal'), C = g.getAttribute('srcColor'), K = g.getAttribute('classId').array;
    nm.getNormalMatrix(M);
    const seen = new Map(); // per tile: vertex + projection axis (+ group) -> index in its part
    for (let i = 0; i < I.length; i += 3) {
      const c = classes[K[I[i]]];
      if (!c || c.visible === false) continue;
      const grp = groupOf ? groupOf(layer, tile, I[i], c) : null;
      if (groupOf && !grp) continue;
      const gk = grp ? grp.key : c.key;
      let o = parts.get(gk);
      if (!o) parts.set(gk, (o = { c, grp, pos: [], nor: [], uv: [], col: [], idx: [] }));
      n.set(0, 0, 0);
      for (let k = 0; k < 3; k++) n.x += Nn.getX(I[i + k]), n.y += Nn.getY(I[i + k]), n.z += Nn.getZ(I[i + k]);
      n.applyMatrix3(nm);
      const ax = Math.abs(n.x), ay = Math.abs(n.y), az = Math.abs(n.z), axis = ay >= ax && ay >= az ? 1 : ax > az ? 0 : 2;
      for (const k of flip ? [0, 2, 1] : [0, 1, 2]) {
        const j = I[i + k], key = (j * 3 + axis) * (groupOf ? 64 : 1) + (grp ? grp.slot || 0 : 0);
        let q = seen.get(key);
        if (q === undefined) {
          q = o.pos.length / 3;
          seen.set(key, q);
          v.fromBufferAttribute(P, j).applyMatrix4(M);
          const s = 1 / (c.scale || 4);
          if (axis === 1) o.uv.push(v.x * s, v.z * s); else if (axis === 0) o.uv.push(v.z * s, -v.y * s); else o.uv.push(v.x * s, -v.y * s);
          o.pos.push(v.x * m2, v.y * m2, v.z * m2);
          v.fromBufferAttribute(Nn, j).applyMatrix3(nm).normalize();
          o.nor.push(v.x, v.y, v.z);
          if (c.useSource) o.col.push(lin(C.getX(j)), lin(C.getY(j)), lin(C.getZ(j)));
        }
        o.idx.push(q);
      }
    }
  }
  return [...parts.values()].map((o) => {
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.Float32BufferAttribute(o.pos, 3));
    g.setAttribute('normal', new THREE.Float32BufferAttribute(o.nor, 3));
    g.setAttribute('uv', new THREE.Float32BufferAttribute(o.uv, 2));
    if (o.col.length) g.setAttribute('color', new THREE.Float32BufferAttribute(o.col, 3));
    g.setIndex(o.idx);
    const mesh = new THREE.Mesh(g, materialOf ? materialOf(o) : classMaterial(o.c, app.materials.library));
    mesh.name = o.grp ? o.grp.name : 'CV_' + o.c.key;
    mesh.userData = { cls: o.c.key, group: o.grp };
    return mesh;
  });
}

/** Instanced scenery as ordinary meshes. */
function propMeshes(app, m2) {
  const out = [], M = new THREE.Matrix4(), S = new THREE.Matrix4().makeScale(m2, m2, m2), col = new THREE.Color();
  const eyes = app.views.filter((v) => !v.pano && v.camera?.position).map((v) => new THREE.Vector3().fromArray(v.camera.position)), at = new THREE.Vector3();
  const bake = (inst, name, clear = 0) => {
    const list = [];
    for (let i = 0; i < inst.count; i++) {
      inst.getMatrixAt(i, M);
      if (Math.abs(M.determinant()) < 1e-9) continue; // hidden near the camera
      at.setFromMatrixPosition(M);
      if (clear && eyes.some((e) => e.distanceTo(at) < clear)) continue; // no vehicle on top of a saved view
      const g = inst.geometry.clone().applyMatrix4(M.premultiply(S)), n = g.attributes.position.count;
      if (inst.instanceColor) inst.getColorAt(i, col); else col.set(1, 1, 1);
      const src = g.attributes.color, a = new Float32Array(n * 3);
      for (let v = 0; v < n; v++) { a[3 * v] = (src ? src.getX(v) : 1) * col.r; a[3 * v + 1] = (src ? src.getY(v) : 1) * col.g; a[3 * v + 2] = (src ? src.getZ(v) : 1) * col.b; }
      g.setAttribute('color', new THREE.BufferAttribute(a, 3));
      list.push(g);
    }
    if (!list.length) return;
    const src = inst.material, mat = new THREE.MeshStandardMaterial({ name, color: src.color, roughness: src.roughness, metalness: src.metalness, side: src.side, vertexColors: true });
    if (src.map) { mat.map = src.map; mat.alphaTest = 0.45; }
    const mesh = new THREE.Mesh(mergeGeometries(list), mat);
    mesh.name = name;
    out.push(mesh);
  };
  for (const o of app.props.trees.children) bake(o, 'CV_' + (o.material.map ? 'leaves' : 'trunks') + out.length);
  (app.props.groups || []).forEach((g, i) => { if (app.props.settings.traffic) bake(g.mesh, 'CV_vehicles' + i, 60 * app.viewer.unitScale); });
  return out;
}

export async function buildUnrealScene(app, onProgress) {
  const { GLTFExporter } = await import('three/addons/exporters/GLTFExporter.js');
  const m2 = 1 / unitInfo(app.units).perMeter;
  const scene = new THREE.Scene();
  for (const m of await modelMeshes(app, m2, onProgress)) scene.add(m);
  for (const m of propMeshes(app, m2)) scene.add(m);
  onProgress?.('Writing scene', 0.55);
  await yieldUI();
  const glb = await new GLTFExporter().parseAsync(scene, { binary: true, onlyVisible: false });
  scene.traverse((o) => { if (o.isMesh) { o.geometry.dispose(); if (/^CV_(?!leaves)/.test(o.material.name)) o.material.map?.dispose(); o.material.normalMap?.dispose(); o.material.dispose(); } });
  const meta = viewsMeta(app, m2);
  return { 'scene.glb': new Uint8Array(glb), 'views.json': strToU8(JSON.stringify(meta, null, 1)), count: meta.views.length };
}

/** views.json: saved views as camera positions (meters, glTF axes), the ground and the sun. */
export function viewsMeta(app, m2) {
  const O = app.coords.origin, env = app.viewer.env, dir = new THREE.Vector3();
  const views = app.views.filter((v) => !v.pano && v.camera?.position).map((v, i) => {
    const p = v.camera.position;
    if (v.camera.quaternion) dir.set(0, 0, -1).applyQuaternion(new THREE.Quaternion().fromArray(v.camera.quaternion));
    else dir.fromArray(v.camera.target).sub(new THREE.Vector3().fromArray(p));
    return {
      file: `360_${String(i + 1).padStart(2, '0')}_${v.name.replace(/[^\w\-]+/g, '_').slice(0, 60)}.jpg`, name: `${v.name} (360°)`,
      heading: +(((Math.atan2(dir.x, -dir.z) / DEG) % 360 + 360) % 360).toFixed(2),
      E: O[0] + p[0], N: O[1] - p[2], Z: O[2] + p[1], position_m: p.map((x) => x * m2),
    };
  });
  return { format: 'corridor-viewer-unreal', version: 1, ground_m: env.groundElevation * m2, ground_color: env.settings.groundColor, sun: { elevation: env.settings.sunElevation, azimuth: env.settings.sunAzimuth }, views };
}

export async function exportForUnreal(app) {
  if (!app.views.some((v) => !v.pano)) { toast('Save at least one view first. Each saved view becomes a 360° image.', 'warn', 7000); return; }
  const r = await app.run('Exporting for Unreal', async (p) => {
    const { count, ...files } = await buildUnrealScene(app, p);
    p('Compressing', 0.8);
    const data = await new Promise((res, rej) => zip(files, { level: 4 }, (e, d) => (e ? rej(e) : res(d))));
    downloadBlob(new Blob([data], { type: 'application/zip' }), `${app.project.name.replace(/[^\w\- ]+/g, '_')} unreal.zip`);
    return { count, mb: data.length / 1e6 };
  });
  if (r) toast(`Exported ${r.count} view${r.count > 1 ? 's' : ''} (${r.mb.toFixed(0)} MB). Render them with unreal/render-360.ps1, then use Add 360° images.`, 'good', 10000);
}
