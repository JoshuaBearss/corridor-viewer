// LandXML 1.x reader: alignments (Line/Curve/Spiral), profiles (PVI/ParaCurve/UnsymParaCurve/CircCurve),
// station equations, coordinate system and (optionally) TIN surfaces.
// LandXML points are "northing easting [elevation]"; we store plan points as [easting, northing].

import { HorizontalAlignment, LineEl, ArcEl, SpiralEl, spiralShape } from './alignment.js';
import { VerticalProfile } from './profile.js';
import { TAU } from '../core/util.js';

const kids = (el, name) => (el ? [...el.children].filter((c) => c.localName === name) : []);
const kid = (el, name) => (el ? [...el.children].find((c) => c.localName === name) || null : null);
const num = (v, d = NaN) => { const x = parseFloat(v); return Number.isFinite(x) ? x : d; };
const posmod = (a, m) => ((a % m) + m) % m;

function isInfiniteRadius(v) {
  if (v == null || v === '') return true;
  if (/inf/i.test(v)) return true;
  const x = parseFloat(v);
  return !Number.isFinite(x) || x === 0 || Math.abs(x) > 1e9;
}

const METRIC_FACTOR = { meter: 1, millimeter: 0.001, centimeter: 0.01, kilometer: 1000 };

/**
 * Parse LandXML text.
 * @returns {{units:string, crs:object|null, alignments:Array, surfaces:Array, warnings:string[], application:string}}
 */
export function parseLandXML(text, { swapNE = false, fileName = '', readSurfaces = true } = {}) {
  const doc = new DOMParser().parseFromString(text, 'application/xml');
  const perr = doc.getElementsByTagName('parsererror')[0];
  if (perr) throw new Error('This file is not valid XML. ' + perr.textContent.slice(0, 160));
  const root = doc.documentElement;
  if (root.localName !== 'LandXML') throw new Error(`Not a LandXML file (root element is <${root.localName}>).`);
  const warnings = [];

  // ---- units
  let units = 'usft', lin = 1;
  const unitsEl = kid(root, 'Units');
  const imp = kid(unitsEl, 'Imperial'), met = kid(unitsEl, 'Metric');
  if (imp) {
    const lu = (imp.getAttribute('linearUnit') || '').toLowerCase();
    units = lu.includes('survey') ? 'usft' : 'ft';
  } else if (met) {
    units = 'm';
    const lu = (met.getAttribute('linearUnit') || 'meter').toLowerCase();
    lin = METRIC_FACTOR[lu] ?? 1;
  } else {
    warnings.push('No <Units> element; assuming US survey feet.');
  }

  // ---- coordinate system
  let crs = null;
  const cs = root.getElementsByTagNameNS('*', 'CoordinateSystem')[0];
  if (cs) {
    crs = {
      epsg: cs.getAttribute('epsgCode') || '',
      wkt: cs.getAttribute('ogcWktCode') || '',
      name: cs.getAttribute('horizontalCoordinateSystemName') || cs.getAttribute('name') || cs.getAttribute('desc') || '',
      horizontalDatum: cs.getAttribute('horizontalDatum') || '',
      verticalDatum: cs.getAttribute('verticalDatum') || '',
    };
  }

  const app = kid(root, 'Application');
  const application = app ? `${app.getAttribute('name') || ''} ${app.getAttribute('version') || ''}`.trim() : '';

  // ---- named points (pntRef support)
  const cg = new Map();
  for (const p of root.getElementsByTagNameNS('*', 'CgPoint')) {
    const nm = p.getAttribute('name');
    if (nm) cg.set(nm, p.textContent);
  }

  const pt = (el) => {
    if (!el) return null;
    let t = el.textContent.trim();
    if (!t && el.getAttribute('pntRef')) t = (cg.get(el.getAttribute('pntRef')) || '').trim();
    if (!t) return null;
    const v = t.split(/[\s,]+/).map(Number);
    if (v.length < 2 || !Number.isFinite(v[0]) || !Number.isFinite(v[1])) return null;
    const n = v[0] * lin, e = v[1] * lin;
    return swapNE ? [n, e] : [e, n];
  };

  // ---- alignments
  const alignments = [];
  for (const al of root.getElementsByTagNameNS('*', 'Alignment')) {
    try {
      const a = parseAlignment(al, { pt, lin, warnings });
      if (a) alignments.push(a);
    } catch (e) {
      warnings.push(`Alignment "${al.getAttribute('name')}": ${e.message}`);
    }
  }

  // ---- surfaces (TIN)
  const surfaces = [];
  if (readSurfaces) {
    for (const sf of root.getElementsByTagNameNS('*', 'Surface')) {
      try {
        const s = parseSurface(sf, { lin, swapNE });
        if (s) surfaces.push(s);
      } catch (e) {
        warnings.push(`Surface "${sf.getAttribute('name')}": ${e.message}`);
      }
    }
  }

  if (!alignments.length) warnings.push('No alignments were found in this file.');
  return { units, crs, alignments, surfaces, warnings, application, fileName };
}

function parseAlignment(al, { pt, lin, warnings }) {
  const name = al.getAttribute('name') || 'Alignment';
  const staStart = num(al.getAttribute('staStart'), 0) * lin;
  const cgeo = kid(al, 'CoordGeom');
  const raw = [];
  if (cgeo) {
    for (const e of cgeo.children) {
      const ln = e.localName;
      if (ln === 'Line') {
        const p0 = pt(kid(e, 'Start')), p1 = pt(kid(e, 'End'));
        if (!p0 || !p1) { warnings.push(`${name}: a Line is missing Start/End and was skipped.`); continue; }
        raw.push({ kind: 'line', p0, p1 });
      } else if (ln === 'Curve') {
        raw.push({
          kind: 'arc', p0: pt(kid(e, 'Start')), pc: pt(kid(e, 'Center')), p1: pt(kid(e, 'End')), ppi: pt(kid(e, 'PI')),
          rot: (e.getAttribute('rot') || '').toLowerCase(), R: num(e.getAttribute('radius')) * lin, L: num(e.getAttribute('length')) * lin,
        });
      } else if (ln === 'Spiral') {
        raw.push({
          kind: 'spiral', p0: pt(kid(e, 'Start')), p1: pt(kid(e, 'End')), ppi: pt(kid(e, 'PI')),
          rot: (e.getAttribute('rot') || '').toLowerCase(), L: num(e.getAttribute('length')) * lin,
          rS: e.getAttribute('radiusStart'), rE: e.getAttribute('radiusEnd'), spiType: e.getAttribute('spiType') || 'clothoid',
        });
      } else if (ln === 'IrregularLine' || ln === 'Chain') {
        warnings.push(`${name}: <${ln}> is not supported and was skipped.`);
      }
    }
  }

  const els = [];
  let maxGap = 0;
  for (let i = 0; i < raw.length; i++) {
    const r = raw[i];
    const prev = els[els.length - 1];
    if (r.kind === 'line') {
      const L = new LineEl(r.p0, r.p1);
      if (L.length > 1e-9) els.push(L);
    } else if (r.kind === 'arc') {
      const el = buildArc(r, name, warnings);
      if (el) els.push(el);
    } else {
      const el = buildSpiral(r, prev, raw[i + 1], name, warnings, lin);
      if (el) els.push(el);
    }
    const cur = els[els.length - 1];
    if (prev && cur && cur !== prev) {
      const o = {};
      prev.eval(prev.length, o);
      const c0 = cur.eval(0, {});
      maxGap = Math.max(maxGap, Math.hypot(o.x - c0.x, o.y - c0.y));
    }
  }
  if (maxGap > 0.1 * (lin === 1 ? 1 : 1)) warnings.push(`${name}: geometry has a gap of ${maxGap.toFixed(3)} between elements.`);

  const hTmp = new HorizontalAlignment({ name, staStart, elements: els });
  const equations = [];
  for (const q of kids(al, 'StaEquation')) {
    const staAhead = num(q.getAttribute('staAhead')) * lin;
    const staBack = num(q.getAttribute('staBack')) * lin;
    const staInternal = num(q.getAttribute('staInternal')) * lin;
    let s = Number.isFinite(staInternal) ? staInternal - staStart : NaN;
    if (!Number.isFinite(s) && Number.isFinite(staBack)) {
      const tmp = new HorizontalAlignment({ name, staStart, elements: els, equations });
      s = tmp.distanceAt(staBack);
    }
    if (Number.isFinite(s) && Number.isFinite(staAhead)) equations.push({ s, staAhead, staBack });
  }
  const h = new HorizontalAlignment({ name, staStart, elements: els, equations });
  void hTmp;

  // ---- profiles
  const profiles = [];
  for (const pr of kids(al, 'Profile')) {
    for (const pa of kids(pr, 'ProfAlign')) {
      const pvis = [];
      for (const c of pa.children) {
        const t = (c.textContent || '').trim().split(/[\s,]+/).map(Number);
        const sta = t[0] * lin, elev = t[1] * lin;
        if (!Number.isFinite(sta) || !Number.isFinite(elev)) continue;
        switch (c.localName) {
          case 'PVI': pvis.push({ sta, elev, kind: 'pvi' }); break;
          case 'ParaCurve': pvis.push({ sta, elev, kind: 'para', L: num(c.getAttribute('length'), 0) * lin }); break;
          case 'UnsymParaCurve': pvis.push({ sta, elev, kind: 'unsym', Lin: num(c.getAttribute('lengthIn'), 0) * lin, Lout: num(c.getAttribute('lengthOut'), 0) * lin }); break;
          case 'CircCurve': pvis.push({ sta, elev, kind: 'circ', L: num(c.getAttribute('length'), 0) * lin, R: num(c.getAttribute('radius'), 0) * lin }); break;
          default: break;
        }
      }
      if (pvis.length >= 2) profiles.push(new VerticalProfile({ name: pa.getAttribute('name') || pr.getAttribute('name') || 'Profile', pvis }));
    }
    for (const ps of kids(pr, 'ProfSurf')) {
      const pl = kid(ps, 'PntList2D');
      if (!pl) continue;
      const v = pl.textContent.trim().split(/[\s,]+/).map(Number);
      const pvis = [];
      for (let i = 0; i + 1 < v.length; i += 2) {
        if (Number.isFinite(v[i]) && Number.isFinite(v[i + 1])) pvis.push({ sta: v[i] * lin, elev: v[i + 1] * lin, kind: 'pvi' });
      }
      if (pvis.length >= 2) profiles.push(new VerticalProfile({ name: `${ps.getAttribute('name') || 'Surface'} (surface)`, pvis, surface: true }));
    }
  }
  if (!els.length) { warnings.push(`${name}: no horizontal geometry; skipped.`); return null; }
  return { name, desc: al.getAttribute('desc') || '', h, profiles, gap: maxGap };
}

function buildArc(r, name, warnings) {
  let { p0, pc, p1, ppi, rot, R, L } = r;
  let dir = rot === 'ccw' ? 1 : rot === 'cw' ? -1 : 0;
  if (!dir && p0 && p1 && ppi) {
    const cr = (ppi[0] - p0[0]) * (p1[1] - ppi[1]) - (ppi[1] - p0[1]) * (p1[0] - ppi[0]);
    dir = cr >= 0 ? 1 : -1;
  }
  if (!p0 || !p1) { warnings.push(`${name}: a Curve is missing Start/End and was skipped.`); return null; }
  if (!pc) {
    if (!(R > 0) || !dir) { warnings.push(`${name}: a Curve has no center and was skipped.`); return null; }
    const mx = (p0[0] + p1[0]) / 2, my = (p0[1] + p1[1]) / 2;
    const cx = p1[0] - p0[0], cy = p1[1] - p0[1], c = Math.hypot(cx, cy);
    const h = Math.sqrt(Math.max(0, R * R - (c / 2) ** 2));
    // left normal of chord
    const nx = -cy / c, ny = cx / c;
    const major = L > Math.PI * R;
    const side = (dir > 0 ? 1 : -1) * (major ? -1 : 1);
    pc = [mx + nx * h * side, my + ny * h * side];
  }
  if (!dir) {
    const cr = (p0[0] - pc[0]) * (p1[1] - pc[1]) - (p0[1] - pc[1]) * (p1[0] - pc[0]);
    dir = cr >= 0 ? 1 : -1;
  }
  const Rg = Math.hypot(p0[0] - pc[0], p0[1] - pc[1]);
  const phi0 = Math.atan2(p0[1] - pc[1], p0[0] - pc[0]);
  const phi1 = Math.atan2(p1[1] - pc[1], p1[0] - pc[0]);
  let sweep = dir > 0 ? posmod(phi1 - phi0, TAU) : posmod(phi0 - phi1, TAU);
  if (sweep < 1e-12 && L > 0) sweep = L / Rg;
  const Lg = Rg * sweep;
  let length = Lg;
  if (L > 0 && Math.abs(L - Lg) <= Math.max(0.02, 1e-4 * Lg)) length = L;
  else if (L > 0) warnings.push(`${name}: curve length ${L.toFixed(3)} disagrees with its points (${Lg.toFixed(3)}); using the points.`);
  return new ArcEl(p0, pc, dir, length);
}

function buildSpiral(r, prev, next, name, warnings, lin) {
  const { p0, p1, ppi, rot } = r;
  let L = r.L;
  if (!p0) { warnings.push(`${name}: a Spiral is missing its Start and was skipped.`); return null; }
  if (!(L > 0) && p1) L = Math.hypot(p1[0] - p0[0], p1[1] - p0[1]);
  let dir = rot === 'ccw' ? 1 : rot === 'cw' ? -1 : 0;
  if (!dir && ppi && p1) {
    const cr = (ppi[0] - p0[0]) * (p1[1] - ppi[1]) - (ppi[1] - p0[1]) * (p1[0] - ppi[0]);
    dir = cr >= 0 ? 1 : -1;
  }
  if (!dir) dir = 1;
  const R0 = isInfiniteRadius(r.rS) ? Infinity : parseFloat(r.rS) * lin;
  const R1 = isInfiniteRadius(r.rE) ? Infinity : parseFloat(r.rE) * lin;
  const k0 = Number.isFinite(R0) ? dir / R0 : 0, k1 = Number.isFinite(R1) ? dir / R1 : 0;
  let theta0 = NaN;
  if (ppi && Math.hypot(ppi[0] - p0[0], ppi[1] - p0[1]) > 1e-6) theta0 = Math.atan2(ppi[1] - p0[1], ppi[0] - p0[0]);
  else if (prev) theta0 = prev.theta1;
  else if (next && next.kind === 'line' && next.p0 && next.p1) {
    const { F } = spiralShape(r.spiType);
    const defl = k0 * L + (k1 - k0) * L * F(1);
    theta0 = Math.atan2(next.p1[1] - next.p0[1], next.p1[0] - next.p0[0]) - defl;
  } else if (p1) {
    theta0 = Math.atan2(p1[1] - p0[1], p1[0] - p0[0]);
  }
  let sp = new SpiralEl(p0, theta0, k0, k1, L, r.spiType);
  if (p1) {
    const e = sp.endPoint();
    let err = Math.hypot(e[0] - p1[0], e[1] - p1[1]);
    const tol = 0.05 * (lin === 1 ? 1 : 1);
    if (err > tol) {
      // try the opposite rotation in case rot was written the other way
      const alt = new SpiralEl(p0, theta0, -k0, -k1, L, r.spiType);
      const e2 = alt.endPoint();
      const err2 = Math.hypot(e2[0] - p1[0], e2[1] - p1[1]);
      if (err2 < err * 0.5) { sp = alt; err = err2; }
      if (err > tol) warnings.push(`${name}: spiral end misses its End point by ${err.toFixed(3)}.`);
    }
  }
  return sp;
}

function parseSurface(sf, { lin, swapNE }) {
  const def = kid(sf, 'Definition');
  if (!def) return null;
  const pnts = kid(def, 'Pnts'), faces = kid(def, 'Faces');
  if (!pnts || !faces) return null;
  const idMap = new Map();
  const P = [];
  for (const p of pnts.children) {
    const v = p.textContent.trim().split(/[\s,]+/).map(Number);
    if (v.length < 3) continue;
    const n = v[0] * lin, e = v[1] * lin, z = v[2] * lin;
    idMap.set(p.getAttribute('id'), P.length / 3);
    if (swapNE) P.push(n, e, z); else P.push(e, n, z);
  }
  const F = [];
  for (const f of faces.children) {
    if (f.getAttribute('i') === '1') continue; // invisible face
    const ids = f.textContent.trim().split(/[\s,]+/);
    if (ids.length < 3) continue;
    const a = idMap.get(ids[0]), b = idMap.get(ids[1]), c = idMap.get(ids[2]);
    if (a == null || b == null || c == null) continue;
    F.push(a, b, c);
  }
  if (!F.length) return null;
  return { name: sf.getAttribute('name') || 'Surface', points: Float64Array.from(P), faces: Uint32Array.from(F) };
}
