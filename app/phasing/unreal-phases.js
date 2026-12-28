// Export the construction phases for Unreal Engine (unreal/build-phases.ps1 builds the phased level from it).
// A .zip with:
//   scene.glb        the model, one mesh per role + stage level + material class (CVP_<role>_<level x10>_<class>)
//   views.json       saved views, ground and sun (same as Views > Export for Unreal, so render-360 works too)
//   phase_<n>.glb    per phase: earthwork, shoring, temporary striping and signs (baked, with their faces)
//   masks/phase_<n>.png  per phase: the plan mask (R = stage level built / 4, G = existing roadway shown,
//                    B = existing ground shown), row 0 = the south edge
//   library.glb      the simple models of devices, equipment, crews and vehicles, 1 unit = 1 m, +X forward
//   textures/        the class looks (color + normal), for the phased materials
//   phasing.json     everything else: mask rectangle, meshes, materials, and per phase the placements
// glTF is in meters, y up, x = east, z = south; Unreal: X = east, Y = south, Z = up, centimeters.

import * as THREE from 'three';
import { zip, strToU8 } from 'fflate';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import { downloadBlob, yieldUI, DEG } from '../core/util.js';
import { unitInfo } from '../core/units.js';
import { toast } from '../ui/dom.js';
import { modelMeshes, classTextures, viewsMeta } from '../project/unreal-export.js';
import { modelGeometry } from './models.js';
import { vehicleGeometry } from '../scene/props.js';

const ROLE_SLOT = { proposed: 0, existing: 1, ground: 2, off: 3 };
const PAINT = ['#e9eaec', '#c9ccd0', '#8b9097', '#1c1e22', '#2b2f36', '#7c1d1f', '#21406b', '#d9d4c7', '#4a5a4c'];
const lin = (v) => (v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4);

async function png(pixels, w, h) {
  const c = document.createElement('canvas');
  c.width = w; c.height = h;
  c.getContext('2d').putImageData(new ImageData(pixels, w, h), 0, 0);
  const blob = await new Promise((res) => c.toBlob(res, 'image/png'));
  return new Uint8Array(await blob.arrayBuffer());
}

async function glb(scene) {
  const { GLTFExporter } = await import('three/addons/exporters/GLTFExporter.js');
  return new Uint8Array(await new GLTFExporter().parseAsync(scene, { binary: true, onlyVisible: false }));
}

const fmt = (v) => +v.toFixed(1);

export async function buildPhasesForUnreal(app, onProgress) {
  const ph = app.phasing, res = ph.result, prev = app.phasingPreview;
  const m2 = 1 / unitInfo(app.units).perMeter, ft = app.viewer.unitScale, O = app.coords.origin;
  const files = {};
  // --- the model, split by role and stage level
  for (const m of app.models) if (ph.roleOf(m) === 'proposed') prev._levels(m);
  const plain = new Map();
  const groupOf = (layer, tile, j, c) => {
    const role = ph.roleOf(layer);
    const lv = role === 'proposed' ? tile.geometry.getAttribute('cvLevel')?.getX(j) ?? 4 : 0;
    return { key: `${role}|${lv}|${c.key}`, name: `CVP_${role}_${Math.round(lv * 10)}_${c.key}`, role, level: lv, slot: ROLE_SLOT[role] * 16 + Math.round(lv * 2) };
  };
  const materialOf = (o) => {
    if (!plain.has(o.c.key)) plain.set(o.c.key, new THREE.MeshStandardMaterial({ name: 'CV_' + o.c.key, color: o.c.color, roughness: o.c.rough, metalness: o.c.metal ? 0.8 : 0, vertexColors: !!o.c.useSource }));
    return plain.get(o.c.key);
  };
  const meshes = await modelMeshes(app, m2, (t, f) => onProgress?.(t, f * 0.6), { groupOf, materialOf });
  const scene = new THREE.Scene();
  for (const m of meshes) scene.add(m);
  onProgress?.('Writing the model', 0.3);
  await yieldUI();
  files['scene.glb'] = await glb(scene);
  const meshInfo = meshes.map((m) => ({ name: m.name, role: m.userData.group.role, level: m.userData.group.level, cls: m.userData.cls }));
  for (const m of meshes) m.geometry.dispose();
  // --- class looks
  const materials = [];
  for (const key of new Set(meshInfo.map((q) => q.cls))) {
    const c = app.materials.classes.find((q) => q.key === key);
    if (!c) continue;
    const tx = classTextures(c, app.materials.library), e = { key, color: c.color, rough: c.rough, metal: c.metal ? 0.8 : 0, vertex: !!c.useSource, scale_m: (c.scale || 4) * m2 };
    if (tx) {
      files[`textures/${key}_color.png`] = await png(tx.color, tx.size, tx.size);
      files[`textures/${key}_normal.png`] = await png(tx.normal, tx.size, tx.size);
      Object.assign(e, { color_tex: `textures/${key}_color.png`, normal_tex: `textures/${key}_normal.png` });
    }
    materials.push(e);
  }
  // --- phases
  const G = res.grid, cm = m2 * 100;
  const ue = (x, y, z) => { const v = prev.toScene(x, y, z); return [fmt(v.x * cm), fmt(v.z * cm), fmt(v.y * cm)]; };
  const yaw = (t) => fmt(-(t || 0) / DEG);
  const used = new Map(); // library mesh name -> builder
  const phases = [];
  for (const P of res.phases) {
    onProgress?.(`Writing ${P.name}`, 0.62 + 0.3 * (P.index / res.phases.length));
    await yieldUI();
    const n = P.index + 1, mask = P.mask.slice();
    for (let i = 3; i < mask.length; i += 4) mask[i] = 255; // opaque: a transparent PNG pixel loses its color
    files[`masks/phase_${n}.png`] = await png(new Uint8ClampedArray(mask.buffer), G.nx, G.ny);
    const ps = new THREE.Scene(), S = new THREE.Matrix4().makeScale(m2, m2, m2);
    const add = (mesh, name, mat) => { mesh.geometry.applyMatrix4(S); mesh.name = name; if (mat) mesh.material = mat; ps.add(mesh); };
    if (P.earth) add(prev._earth(P.earth), `P${n}_earth`, new THREE.MeshStandardMaterial({ name: 'CV_earth', vertexColors: true, roughness: 0.97 }));
    if (P.walls.length) {
      const walls = P.walls.map((w) => prev._wall(w));
      const g = mergeGeometries(walls.map((w) => w.geometry));
      walls.forEach((w) => w.geometry.dispose());
      add(new THREE.Mesh(g), `P${n}_shoring`, new THREE.MeshStandardMaterial({ name: 'CV_shoring', color: '#9a9288', metalness: 0.55, roughness: 0.55 }));
    }
    for (const s of prev._stripes(P.stripes)) add(s, `P${n}_stripes_${s.userData.kind}`, new THREE.MeshStandardMaterial({ name: 'CV_stripe_' + s.userData.kind, color: s.userData.kind === 'yellow' ? '#e9b520' : '#f2f2ee', roughness: 0.5 }));
    P.devices.filter((d) => d.type === 'sign' || d.type === 'pcms').forEach((d, k) => {
      const root = prev._sign(d);
      root.updateMatrixWorld(true);
      root.traverse((o) => {
        if (!o.isMesh) return;
        const g = o.geometry.clone().applyMatrix4(o.matrixWorld);
        const mat = o.material.map ? new THREE.MeshStandardMaterial({ name: `CV_sign_${n}_${k}`, map: o.material.map, transparent: false, alphaTest: 0.5, side: THREE.DoubleSide, roughness: 0.5 }) : o.material;
        add(new THREE.Mesh(g, mat), `P${n}_sign_${k}_${o.material.map ? 'face' : 'body'}`);
      });
    });
    const hasGlb = ps.children.length > 0;
    if (hasGlb) files[`phase_${n}.glb`] = await glb(ps);
    ps.traverse((o) => { if (o.isMesh) o.geometry.dispose(); });
    // placements from the library (signs are baked above)
    const items = [];
    const put = (mesh, build, d, sx = 1) => {
      if (!used.has(mesh)) used.set(mesh, build);
      const it = { mesh, loc: ue(d.x, d.y, d.z), yaw: yaw(d.yaw) };
      if (sx !== 1) it.sx = +sx.toFixed(3);
      items.push(it);
      return it;
    };
    for (const d of P.devices) {
      if (d.type === 'sign' || d.type === 'pcms') continue;
      put(d.type, () => modelGeometry(d.type), d, d.type === 'barrier' ? (d.len || 12.5 * ft) / (12.5 * ft) : 1);
    }
    for (const e of P.equipment) put(e.type, () => modelGeometry(e.type), e);
    for (const c of P.crews) {
      const it = put(`worker_${c.vest}_${c.hat}`, () => modelGeometry('worker', `${c.vest}/${c.hat}`), c);
      if (c.pose) it.pose = c.pose; // detailed models come per pose: worker_orange_white_shovel
    }
    for (const v of P.vehicles) {
      const paint = v.kind === 'truck' ? v.color % 3 : v.color;
      put(`${v.kind}_${paint}`, () => tinted(vehicleGeometry(v.kind), PAINT[paint]), v);
    }
    phases.push({
      index: P.index, name: P.name, mask: `masks/phase_${n}.png`, glb: hasGlb ? `phase_${n}.glb` : null, items,
      zones: P.zoneStatus.map((z, i) => ({ name: ph.zones[i]?.name, status: z.status, stage: z.stage })),
    });
  }
  // --- library of simple models (the Unreal script prefers realistic ones of the same name)
  const lib = new THREE.Scene(), libMat = new THREE.MeshStandardMaterial({ name: 'CV_solid', vertexColors: true, roughness: 0.6 });
  const toM = new THREE.Matrix4().makeScale(ft * m2, ft * m2, ft * m2);
  for (const [name, build] of used) {
    const g = build().clone().applyMatrix4(toM);
    const mesh = new THREE.Mesh(g, libMat);
    mesh.name = name;
    lib.add(mesh);
  }
  files['library.glb'] = await glb(lib);
  lib.traverse((o) => { if (o.isMesh) o.geometry.dispose(); });
  // --- metadata
  const meta = viewsMeta(app, m2);
  files['views.json'] = strToU8(JSON.stringify(meta, null, 1));
  files['phasing.json'] = strToU8(JSON.stringify({
    format: 'corridor-viewer-phasing', version: 1, units: app.units, m_per_unit: m2, origin: O,
    // u = (X - x0) / width, v = (-Y - n0) / height, with Unreal X, Y in cm (Y points south)
    mask: { x0: fmt((G.x0 - O[0]) * cm), n0: fmt((G.y0 - O[1]) * cm), width: fmt(G.nx * G.cell * cm), height: fmt(G.ny * G.cell * cm), nx: G.nx, ny: G.ny },
    meshes: meshInfo, materials, library: [...used.keys()], phases,
  }, null, 1));
  return { files, phases: phases.length, items: phases.reduce((a, p) => a + p.items.length, 0) };
}

function tinted(g, paint) {
  const out = g.clone(), c = out.getAttribute('color'), p = new THREE.Color(paint);
  if (c) { const a = c.array.slice(); for (let i = 0; i < a.length; i += 3) { a[i] *= p.r; a[i + 1] *= p.g; a[i + 2] *= p.b; } out.setAttribute('color', new THREE.BufferAttribute(a, 3)); }
  return out;
}

export async function exportPhasesForUnreal(app) {
  const ph = app.phasing;
  if (!ph.result) { toast('Build the phases first (Show phases).', 'warn'); return; }
  const r = await app.run('Exporting phases for Unreal', async (p) => {
    const { files, phases, items } = await buildPhasesForUnreal(app, p);
    p('Compressing', 0.95);
    const data = await new Promise((res, rej) => zip(files, { level: 4 }, (e, d) => (e ? rej(e) : res(d))));
    downloadBlob(new Blob([data], { type: 'application/zip' }), `${app.project.name.replace(/[^\w\- ]+/g, '_')} phases unreal.zip`);
    return { phases, items, mb: data.length / 1e6 };
  });
  if (r) toast(`Exported ${r.phases} phases with ${r.items} placed items (${r.mb.toFixed(0)} MB). Build the phased level with unreal/build-phases.ps1.`, 'good', 10000);
}
