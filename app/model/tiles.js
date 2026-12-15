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

  // 1. assign triangles to tiles by centroid (numeric tile keys: no per-triangle strings)
  const k3 = 1 / (3 * size); // tile = floor(centroid / size) = floor(sum of 3 corners / (3 size))
  const cell = (v) => Math.max(-0x8000, Math.min(0x7fff, Math.floor(v * k3)));
  for (const el of elements) {
    if (el.excluded) continue;
    const P = el.positions, I = el.indices;
    const nt = I.length / 3;
    const local = new Map();
    let lastKey = NaN, lastArr = null;
    for (let t = 0; t < nt; t++) {
      const a = 3 * I[3 * t], b = 3 * I[3 * t + 1], c = 3 * I[3 * t + 2];
      const tx = cell(P[a + ia] + P[b + ia] + P[c + ia]), ty = cell(P[a + ib] + P[b + ib] + P[c + ib]);
      const key = (tx + 0x8000) * 0x10000 + (ty + 0x8000);
      let arr = key === lastKey ? lastArr : local.get(key);
      if (!arr) { arr = []; local.set(key, arr); }
      arr.push(t);
      lastKey = key; lastArr = arr;
    }
    for (const [key, tris] of local) {
      let bk = buckets.get(key);
      if (!bk) { bk = { parts: [], key: `${Math.floor(key / 0x10000) - 0x8000},${(key % 0x10000) - 0x8000}` }; buckets.set(key, bk); }
      bk.parts.push({ el, tris });
    }
  }

  // 2. build each tile: major elements first, then detail (enables cheap distance LOD via drawRange)
  // Vertex renumbering uses one shared stamp/local array pair (generation stamps) instead of a Map per piece;
  // each piece keeps its unique vertices and the local index of every triangle corner until it is written.
  const tiles = [], detail = new Map();
  const isDetail = (el) => { let d = detail.get(el); if (d === undefined) { d = !!o.isDetail(el); detail.set(el, d); } return d; };
  let maxV = 0;
  for (const el of elements) if (!el.excluded) maxV = Math.max(maxV, el.positions.length / 3);
  const stamp = new Int32Array(maxV), loc = new Int32Array(maxV);
  let gen = 0;
  for (const bk of buckets.values()) {
    const key = bk.key;
    bk.parts.sort((p, q) => (isDetail(p.el) ? 1 : 0) - (isDetail(q.el) ? 1 : 0));
    let nv = 0, ni = 0;
    for (const part of bk.parts) {
      // unique vertices of the piece in first-use order, and the local index of each triangle corner
      const el = part.el, I = el.indices, nV = el.positions.length / 3;
      const g = ++gen, tris = part.tris;
      const uniq = new Int32Array(Math.min(nV, tris.length * 3)), corner = new Int32Array(tris.length * 3);
      let nu = 0;
      for (let q = 0, j = 0; q < tris.length; q++) {
        const b = 3 * tris[q];
        for (let k = 0; k < 3; k++, j++) {
          const v = I[b + k];
          if (stamp[v] !== g) { stamp[v] = g; loc[v] = nu; uniq[nu++] = v; }
          corner[j] = loc[v];
        }
      }
      part.uniq = uniq.subarray(0, nu);
      part.corner = corner;
      nv += nu; ni += corner.length;
    }
    const pos = new Float32Array(nv * 3), nrm = new Int8Array(nv * 3), cls = new Uint8Array(nv), src = new Uint8Array(nv * 3);
    const idx = nv > 65535 ? new Uint32Array(ni) : new Uint16Array(ni);
    let v0 = 0, i0 = 0, majorCount = 0;
    const pieces = [];
    const box = new THREE.Box3();
    for (const part of bk.parts) {
      const el = part.el, uniq = part.uniq, corner = part.corner, P = el.positions, N = el.normals;
      const cId = el.hidden ? HIDDEN_CLASS_ID : o.classOf(el);
      const col = el.srcColor8 || [255, 255, 255];
      const nu = uniq.length;
      for (let lv = 0; lv < nu; lv++) {
        const v = uniq[lv], d = 3 * (v0 + lv);
        pos[d] = P[3 * v]; pos[d + 1] = P[3 * v + 1]; pos[d + 2] = P[3 * v + 2];
        if (N) { nrm[d] = N[3 * v]; nrm[d + 1] = N[3 * v + 1]; nrm[d + 2] = N[3 * v + 2]; }
        src[d] = col[0]; src[d + 1] = col[1]; src[d + 2] = col[2];
      }
      cls.fill(cId, v0, v0 + nu);
      const iStart = i0;
      for (let j = 0; j < corner.length; j++) idx[i0++] = v0 + corner[j];
      if (!N) computeNormals(pos, nrm, idx, iStart, i0, v0, v0 + nu);
      const piece = { el, vStart: v0, vCount: nu, iStart, iCount: i0 - iStart, tile: null };
      pieces.push(piece);
      (el.pieces || (el.pieces = [])).push(piece);
      if (!isDetail(el)) majorCount = i0;
      v0 += nu;
      part.uniq = part.corner = part.tris = null;
    }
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
