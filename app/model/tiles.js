// Spatial tiles: model triangles are split by plan location into tiles, and each tile becomes one mesh
// (one draw call). Each element owns contiguous vertex/index ranges ("pieces") inside the tiles it
// touches, so its class or visibility can be changed later by rewriting a small attribute range.

import * as THREE from 'three';
import { HIDDEN_CLASS_ID } from './classes.js';

/**
 * @param {Array} elements  model elements (positions are in model-local coordinates)
 * @param {object} o  { planAxes:[ia, ib], tileSize, isDetail(el)->bool, classOf(el)->int }
 * @returns {Array} tiles: [{ key, geometry, pieces:[{el, vStart, vCount, iStart, iCount}], majorCount, bbox }]
 */
export function buildTiles(elements, o) {
  const [ia, ib] = o.planAxes;
  const size = o.tileSize;
  const buckets = new Map(); // key -> {parts: [{el, tris:Uint32Array, n}], major, detail}

  // 1. assign triangles to tiles by centroid
  for (const el of elements) {
    if (el.excluded) continue;
    const P = el.positions, I = el.indices;
    const nt = I.length / 3;
    const local = new Map();
    for (let t = 0; t < nt; t++) {
      const a = 3 * I[3 * t], b = 3 * I[3 * t + 1], c = 3 * I[3 * t + 2];
      const ca = (P[a + ia] + P[b + ia] + P[c + ia]) / 3, cb = (P[a + ib] + P[b + ib] + P[c + ib]) / 3;
      const key = Math.floor(ca / size) + ',' + Math.floor(cb / size);
      let arr = local.get(key);
      if (!arr) { arr = []; local.set(key, arr); }
      arr.push(t);
    }
    for (const [key, tris] of local) {
      let bk = buckets.get(key);
      if (!bk) { bk = { parts: [] }; buckets.set(key, bk); }
      bk.parts.push({ el, tris });
    }
  }

  // 2. build each tile: major elements first, then detail (enables cheap distance LOD via drawRange)
  const tiles = [];
  for (const [key, bk] of buckets) {
    bk.parts.sort((p, q) => (o.isDetail(p.el) ? 1 : 0) - (o.isDetail(q.el) ? 1 : 0));
    let nv = 0, ni = 0;
    const remaps = [];
    for (const part of bk.parts) {
      // count unique vertices for the piece
      const I = part.el.indices;
      const remap = new Map();
      for (const t of part.tris) for (let k = 0; k < 3; k++) { const v = I[3 * t + k]; if (!remap.has(v)) remap.set(v, remap.size); }
      remaps.push(remap);
      nv += remap.size; ni += part.tris.length * 3;
    }
    const pos = new Float32Array(nv * 3), nrm = new Int8Array(nv * 3), cls = new Uint8Array(nv), src = new Uint8Array(nv * 3);
    const idx = nv > 65535 ? new Uint32Array(ni) : new Uint16Array(ni);
    let v0 = 0, i0 = 0, majorCount = 0;
    const pieces = [];
    const box = new THREE.Box3();
    bk.parts.forEach((part, pi) => {
      const el = part.el, remap = remaps[pi], P = el.positions, N = el.normals, I = el.indices;
      const cId = el.hidden ? HIDDEN_CLASS_ID : o.classOf(el);
      const col = el.srcColor8 || [255, 255, 255];
      for (const [v, lv] of remap) {
        const d = 3 * (v0 + lv);
        pos[d] = P[3 * v]; pos[d + 1] = P[3 * v + 1]; pos[d + 2] = P[3 * v + 2];
        if (N) { nrm[d] = N[3 * v]; nrm[d + 1] = N[3 * v + 1]; nrm[d + 2] = N[3 * v + 2]; }
        cls[v0 + lv] = cId;
        src[d] = col[0]; src[d + 1] = col[1]; src[d + 2] = col[2];
      }
      const iStart = i0;
      for (const t of part.tris) {
        idx[i0++] = v0 + remap.get(I[3 * t]);
        idx[i0++] = v0 + remap.get(I[3 * t + 1]);
        idx[i0++] = v0 + remap.get(I[3 * t + 2]);
      }
      if (!N) computeNormals(pos, nrm, idx, iStart, i0, v0, v0 + remap.size);
      const piece = { el, vStart: v0, vCount: remap.size, iStart, iCount: i0 - iStart, tile: null };
      pieces.push(piece);
      (el.pieces || (el.pieces = [])).push(piece);
      if (!o.isDetail(el)) majorCount = i0;
      v0 += remap.size;
    });
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.BufferAttribute(pos, 3));
    g.setAttribute('normal', new THREE.BufferAttribute(nrm, 3, true));
    g.setAttribute('classId', new THREE.BufferAttribute(cls, 1, false));
    g.setAttribute('srcColor', new THREE.BufferAttribute(src, 3, true));
    g.setIndex(new THREE.BufferAttribute(idx, 1));
    g.computeBoundingBox();
    g.computeBoundingSphere();
    box.copy(g.boundingBox);
    const tile = { key, geometry: g, pieces, majorCount: majorCount || ni, indexCount: ni, bbox: box, triangles: ni / 3 };
    for (const p of pieces) p.tile = tile;
    tiles.push(tile);
  }
  return tiles;
}

/** Flat-ish normals for elements that came without normals. */
function computeNormals(pos, nrm, idx, i0, i1, v0, v1) {
  const acc = new Float32Array((v1 - v0) * 3);
  for (let i = i0; i < i1; i += 3) {
    const a = idx[i], b = idx[i + 1], c = idx[i + 2];
    const ax = pos[3 * a], ay = pos[3 * a + 1], az = pos[3 * a + 2];
    const ux = pos[3 * b] - ax, uy = pos[3 * b + 1] - ay, uz = pos[3 * b + 2] - az;
    const vx = pos[3 * c] - ax, vy = pos[3 * c + 1] - ay, vz = pos[3 * c + 2] - az;
    const nx = uy * vz - uz * vy, ny = uz * vx - ux * vz, nz = ux * vy - uy * vx;
    for (const v of [a, b, c]) { const k = 3 * (v - v0); acc[k] += nx; acc[k + 1] += ny; acc[k + 2] += nz; }
  }
  for (let v = v0; v < v1; v++) {
    const k = 3 * (v - v0);
    const l = Math.hypot(acc[k], acc[k + 1], acc[k + 2]) || 1;
    nrm[3 * v] = Math.round((acc[k] / l) * 127); nrm[3 * v + 1] = Math.round((acc[k + 1] / l) * 127); nrm[3 * v + 2] = Math.round((acc[k + 2] / l) * 127);
  }
}

/** Write a class id into all vertices of an element (all tiles). */
export function setElementClassId(el, classId) {
  for (const p of el.pieces || []) {
    const attr = p.tile.geometry.getAttribute('classId');
    attr.array.fill(classId, p.vStart, p.vStart + p.vCount);
    attr.addUpdateRange(p.vStart, p.vCount);
    attr.needsUpdate = true;
  }
}

/** Find the piece containing a vertex index in a tile (pieces are sorted by vStart). */
export function pieceForVertex(tile, v) {
  const ps = tile.pieces;
  let lo = 0, hi = ps.length - 1;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1, p = ps[mid];
    if (v < p.vStart) hi = mid - 1;
    else if (v >= p.vStart + p.vCount) lo = mid + 1;
    else return p;
  }
  return null;
}
