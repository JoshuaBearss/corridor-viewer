// Plan rasters for construction phasing: surfaces sampled at cell centers, zone ids, and the temporary-slope
// envelope (a 1:n slope from the existing ground at the edge of what is built). Pure JS, no three.js.

export class Grid {
  /** x0, y0: plan coordinates (E, N) of the lower-left corner; cell: size in project units. */
  constructor(x0, y0, cell, nx, ny) {
    Object.assign(this, { x0, y0, cell, nx, ny, n: nx * ny });
  }
  static around(b, cell, maxCells = 4e6) {
    const w = b.x1 - b.x0, hgt = b.y1 - b.y0;
    cell = Math.max(cell, Math.sqrt((w * hgt) / maxCells));
    const nx = Math.max(2, Math.ceil(w / cell)), ny = Math.max(2, Math.ceil(hgt / cell));
    return new Grid(b.x0, b.y0, cell, nx, ny);
  }
  floatArray(fill = NaN) { return new Float32Array(this.n).fill(fill); }
  cx(i) { return this.x0 + (i + 0.5) * this.cell; }
  cy(j) { return this.y0 + (j + 0.5) * this.cell; }
  /** Cell index containing (x, y), or -1 outside. */
  at(x, y) {
    const i = Math.floor((x - this.x0) / this.cell), j = Math.floor((y - this.y0) / this.cell);
    return i < 0 || j < 0 || i >= this.nx || j >= this.ny ? -1 : j * this.nx + i;
  }
  /** Bilinear sample of a raster at (x, y) (NaN cells are skipped). */
  sample(A, x, y) {
    const fx = (x - this.x0) / this.cell - 0.5, fy = (y - this.y0) / this.cell - 0.5;
    const i = Math.max(0, Math.min(this.nx - 2, Math.floor(fx))), j = Math.max(0, Math.min(this.ny - 2, Math.floor(fy)));
    const tx = Math.max(0, Math.min(1, fx - i)), ty = Math.max(0, Math.min(1, fy - j));
    let s = 0, w = 0;
    const add = (k, wt) => { const v = A[k]; if (Number.isFinite(v) && wt > 0) { s += v * wt; w += wt; } };
    const k = j * this.nx + i;
    add(k, (1 - tx) * (1 - ty)); add(k + 1, tx * (1 - ty)); add(k + this.nx, (1 - tx) * ty); add(k + this.nx + 1, tx * ty);
    return w > 0 ? s / w : NaN;
  }
}

/**
 * Rasterize a triangle (plan coordinates, z values) into A at the cell centers it covers, keeping the max
 * (mode 'max') or min ('min'). Triangles smaller than a cell write to the cell at their centroid.
 */
export function rasterTriangle(G, A, ax, ay, az, bx, by, bz, cx, cy, cz, mode) {
  const c = G.cell;
  const i0 = Math.max(0, Math.ceil((Math.min(ax, bx, cx) - G.x0) / c - 0.5)), i1 = Math.min(G.nx - 1, Math.floor((Math.max(ax, bx, cx) - G.x0) / c - 0.5));
  const j0 = Math.max(0, Math.ceil((Math.min(ay, by, cy) - G.y0) / c - 0.5)), j1 = Math.min(G.ny - 1, Math.floor((Math.max(ay, by, cy) - G.y0) / c - 0.5));
  const det = (bx - ax) * (cy - ay) - (cx - ax) * (by - ay);
  const put = (k, z) => { const v = A[k]; if (!(v === v) || (mode === 'max' ? z > v : z < v)) A[k] = z; };
  if (Math.abs(det) < 1e-12) return;
  if (i0 > i1 || j0 > j1) { // no cell center inside: use the centroid's cell
    const k = G.at((ax + bx + cx) / 3, (ay + by + cy) / 3);
    if (k >= 0) put(k, (az + bz + cz) / 3);
    return;
  }
  const inv = 1 / det;
  for (let j = j0; j <= j1; j++) {
    const y = G.y0 + (j + 0.5) * c;
    for (let i = i0; i <= i1; i++) {
      const x = G.x0 + (i + 0.5) * c;
      const w1 = ((x - ax) * (cy - ay) - (cx - ax) * (y - ay)) * inv, w2 = ((bx - ax) * (y - ay) - (x - ax) * (by - ay)) * inv, w0 = 1 - w1 - w2;
      if (w0 < -1e-9 || w1 < -1e-9 || w2 < -1e-9) continue;
      put(j * G.nx + i, w0 * az + w1 * bz + w2 * cz);
    }
  }
}

/** Zone index per cell (-1 = none); later zones win where zones overlap. rings: arrays of [E, N]. */
export function rasterRings(G, rings) {
  const Z = new Int16Array(G.n).fill(-1);
  rings.forEach((r, zi) => {
    if (!r || r.length < 3) return;
    for (let j = 0; j < G.ny; j++) {
      const y = G.cy(j), xs = [];
      for (let a = 0, b = r.length - 1; a < r.length; b = a++) {
        const ya = r[a][1], yb = r[b][1];
        if ((ya > y) !== (yb > y)) xs.push(r[a][0] + ((y - ya) / (yb - ya)) * (r[b][0] - r[a][0]));
      }
      xs.sort((p, q) => p - q);
      for (let k = 0; k + 1 < xs.length; k += 2) {
        const i0 = Math.max(0, Math.ceil((xs[k] - G.x0) / G.cell - 0.5)), i1 = Math.min(G.nx - 1, Math.floor((xs[k + 1] - G.x0) / G.cell - 0.5));
        for (let i = i0; i <= i1; i++) Z[j * G.nx + i] = zi;
      }
    }
  });
  return Z;
}

/** Fill NaN cells from their nearest filled neighbours (a few sweeps; far gaps take the mean). */
export function fillHoles(G, A) {
  const { nx, ny } = G;
  let mean = 0, cnt = 0;
  for (let k = 0; k < A.length; k++) if (A[k] === A[k]) { mean += A[k]; cnt++; }
  if (!cnt) return false;
  mean /= cnt;
  for (let pass = 0; pass < 64; pass++) {
    let open = 0;
    const B = A.slice();
    for (let j = 0; j < ny; j++) for (let i = 0; i < nx; i++) {
      const k = j * nx + i;
      if (A[k] === A[k]) continue;
      let s = 0, w = 0;
      if (i > 0 && A[k - 1] === A[k - 1]) { s += A[k - 1]; w++; }
      if (i < nx - 1 && A[k + 1] === A[k + 1]) { s += A[k + 1]; w++; }
      if (j > 0 && A[k - nx] === A[k - nx]) { s += A[k - nx]; w++; }
      if (j < ny - 1 && A[k + nx] === A[k + nx]) { s += A[k + nx]; w++; }
      if (w) B[k] = s / w; else open++;
    }
    A.set(B);
    if (!open) return true;
  }
  for (let k = 0; k < A.length; k++) if (!(A[k] === A[k])) A[k] = mean;
  return true;
}

// 5x5 chamfer neighbourhood (16 directions): good enough to make the slope cones round.
const NB = (() => {
  const out = [];
  for (let dj = -2; dj <= 2; dj++) for (let di = -2; di <= 2; di++) {
    if (!di && !dj) continue;
    if ((Math.abs(di) === 2 || Math.abs(dj) === 2) && (Math.abs(di) + Math.abs(dj)) % 2 === 0) continue; // (2,0),(2,2) are covered by others
    out.push([di, dj, Math.hypot(di, dj)]);
  }
  return out;
})();

/**
 * Temporary-slope envelope. `src` marks the cells that stay at the existing ground (value `zSrc`). For all other
 * cells: upper = min over sources (z + d * k), lower = max (z - d * k), d = plan distance, k = 1/n for a 1:n slope.
 * Cells with block[k] set never pass the slope on (shored edges). Returns { upper, lower }.
 */
export function slopeEnvelope(G, src, zSrc, k, block = null) {
  const { nx, ny } = G, U = new Float32Array(G.n), L = new Float32Array(G.n);
  for (let i = 0; i < G.n; i++) { if (src[i]) { U[i] = L[i] = zSrc[i]; } else { U[i] = Infinity; L[i] = -Infinity; } }
  const prep = (f) => NB.filter(f).map(([di, dj, d]) => [di, dj, d * G.cell * k]);
  const fwd = prep(([di, dj]) => dj < 0 || (dj === 0 && di < 0)), bwd = prep(([di, dj]) => dj > 0 || (dj === 0 && di > 0));
  for (let it = 0; it < 3; it++) {
    let changed = false;
    for (const [list, sign] of [[fwd, 1], [bwd, -1]]) {
      const j0 = sign > 0 ? 0 : ny - 1, j1 = sign > 0 ? ny : -1, i0 = sign > 0 ? 0 : nx - 1, i1 = sign > 0 ? nx : -1;
      for (let j = j0; j !== j1; j += sign) for (let i = i0; i !== i1; i += sign) {
        const c = j * nx + i;
        if (src[c]) continue;
        let u = U[c], l = L[c];
        for (let q = 0; q < list.length; q++) {
          const ii = i + list[q][0], jj = j + list[q][1];
          if (ii < 0 || jj < 0 || ii >= nx || jj >= ny) continue;
          const o = jj * nx + ii;
          if (block && block[o]) continue;
          const s = list[q][2];
          if (U[o] + s < u) u = U[o] + s;
          if (L[o] - s > l) l = L[o] - s;
        }
        if (u !== U[c] || l !== L[c]) { U[c] = u; L[c] = l; changed = true; }
      }
    }
    if (!changed) break;
  }
  return { upper: U, lower: L };
}
