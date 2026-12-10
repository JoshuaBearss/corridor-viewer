// Point-pair registration: the plan rotation + translation (+ optional scale) and vertical shift that best
// map model points onto world (LandXML) points, in the least-squares sense.
//
// Input points are [E, N, Z] - model points already converted to project units and axes.
// Result maps a model point p to world:  E = s(cos r * pE - sin r * pN) + tE,  N = s(sin r * pE + cos r * pN) + tN,
// Z = s * pZ + tZ.

export function fitSimilarity(src, dst, { allowScale = false, allowRotation = true, fixedRotation = 0, fitZ = true } = {}) {
  const n = Math.min(src.length, dst.length);
  if (n === 0) return null;
  let sx = 0, sy = 0, dx = 0, dy = 0;
  for (let i = 0; i < n; i++) { sx += src[i][0]; sy += src[i][1]; dx += dst[i][0]; dy += dst[i][1]; }
  sx /= n; sy /= n; dx /= n; dy /= n;
  let a = 0, b = 0, ss = 0;
  for (let i = 0; i < n; i++) {
    const x = src[i][0] - sx, y = src[i][1] - sy, X = dst[i][0] - dx, Y = dst[i][1] - dy;
    a += x * X + y * Y;
    b += x * Y - y * X;
    ss += x * x + y * y;
  }
  let rot = fixedRotation;
  if (allowRotation && n >= 2 && Math.hypot(a, b) > 1e-12) rot = Math.atan2(b, a);
  let scale = 1;
  if (allowScale && n >= 2 && ss > 1e-12) {
    const c = Math.cos(rot), s = Math.sin(rot);
    scale = (a * c + b * s) / ss;
    if (!(scale > 0)) scale = 1;
  }
  const c = Math.cos(rot) * scale, s = Math.sin(rot) * scale;
  const tE = dx - (c * sx - s * sy);
  const tN = dy - (s * sx + c * sy);
  let tZ = 0, nz = 0;
  if (fitZ) {
    for (let i = 0; i < n; i++) {
      const zs = src[i][2], zd = dst[i][2];
      if (Number.isFinite(zs) && Number.isFinite(zd)) { tZ += zd - zs * scale; nz++; }
    }
    tZ = nz ? tZ / nz : 0;
  }
  const residuals = [];
  let sumH = 0, sumV = 0;
  for (let i = 0; i < n; i++) {
    const p = src[i], q = dst[i];
    const E = c * p[0] - s * p[1] + tE, N = s * p[0] + c * p[1] + tN, Z = scale * p[2] + tZ;
    const h = Math.hypot(E - q[0], N - q[1]);
    const v = Number.isFinite(q[2]) && Number.isFinite(p[2]) ? Z - q[2] : NaN;
    residuals.push({ h, v });
    sumH += h * h;
    if (Number.isFinite(v)) sumV += v * v;
  }
  return {
    rotationDeg: (rot * 180) / Math.PI,
    scale,
    tE, tN, tZ: fitZ && nz ? tZ : null,
    residuals,
    rmsH: Math.sqrt(sumH / n),
    rmsV: nz ? Math.sqrt(sumV / nz) : NaN,
    count: n,
  };
}

/** Apply a fit result (or placement-like object) to a model-space point [E,N,Z]. */
export function applyFit(f, p) {
  const r = ((f.rotationDeg || 0) * Math.PI) / 180, s = f.scale || 1;
  const c = Math.cos(r) * s, sn = Math.sin(r) * s;
  return [c * p[0] - sn * p[1] + (f.tE || 0), sn * p[0] + c * p[1] + (f.tN || 0), s * p[2] + (f.tZ || 0)];
}
