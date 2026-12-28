// Work-zone shapes from DXF: closed LWPOLYLINE / POLYLINE entities (arcs from bulges are subdivided), and a
// writer for exporting zones back to DXF (R12, readable by MicroStation, ORD and AutoCAD). Pure JS.

const BULGE_STEP = 5 * (Math.PI / 180); // one point per 5° of arc

function pairs(text) {
  const lines = text.split(/\r?\n/), out = [];
  for (let i = 0; i + 1 < lines.length; i += 2) out.push([parseInt(lines[i].trim(), 10), lines[i + 1].replace(/\s+$/, '')]);
  return out;
}

/** Append the arc from a to b (bulge = tan(angle / 4), positive = counter-clockwise), without b. */
function arcPoints(a, b, bulge, out) {
  out.push(a);
  if (!bulge || Math.abs(bulge) < 1e-9) return;
  const ang = 4 * Math.atan(bulge), dx = b[0] - a[0], dy = b[1] - a[1], c = Math.hypot(dx, dy);
  if (c < 1e-9) return;
  const r = c / (2 * Math.sin(Math.abs(ang) / 2)), mx = (a[0] + b[0]) / 2, my = (a[1] + b[1]) / 2;
  const hgt = r * Math.cos(Math.abs(ang) / 2), s = Math.sign(bulge);
  const cx = mx - (s * dy / c) * hgt, cy = my + (s * dx / c) * hgt; // center to the left of a->b for ccw arcs
  const a0 = Math.atan2(a[1] - cy, a[0] - cx), n = Math.max(1, Math.ceil(Math.abs(ang) / BULGE_STEP));
  for (let k = 1; k < n; k++) {
    const t = a0 + (ang * k) / n;
    out.push([cx + r * Math.cos(t), cy + r * Math.sin(t), a[2] ?? 0]);
  }
}

function finish(e, list) {
  if (!e || e.v.length < 2) return;
  const closed = !!(e.flags & 1) || (Math.hypot(e.v[0].p[0] - e.v[e.v.length - 1].p[0], e.v[0].p[1] - e.v[e.v.length - 1].p[1]) < 1e-6);
  const pts = [];
  for (let i = 0; i < e.v.length; i++) {
    const a = e.v[i], b = e.v[(i + 1) % e.v.length];
    if (i === e.v.length - 1 && !closed) { pts.push(a.p); break; }
    arcPoints(a.p, b.p, a.bulge, pts);
  }
  list.push({ layer: e.layer || '0', closed, points: pts, handle: e.handle || '' });
}

/**
 * Read polylines from DXF text.
 * @returns {{ polylines: Array<{layer, closed, points: number[][]}>, units: string|null, warnings: string[] }}
 */
export function parseDXF(text) {
  const P = pairs(text), list = [], warnings = [];
  let units = null, section = '', i = 0, cur = null, poly = null, skipped = 0;
  const INS = { 1: 'in', 2: 'ft', 6: 'm', 21: 'usft' };
  for (; i < P.length; i++) {
    const [code, val] = P[i];
    if (code === 0 && val === 'SECTION') { section = P[i + 1]?.[1] || ''; continue; }
    if (section === 'HEADER' && code === 9 && val === '$INSUNITS') { const u = parseInt(P[i + 1]?.[1], 10); units = INS[u] || null; continue; }
    if (section !== 'ENTITIES') continue; // block definitions are in their own coordinates: not zones
    if (code === 0) {
      // close the entity in progress
      if (cur && cur.kind === 'LWPOLYLINE') { finish(cur, list); cur = null; }
      if (val === 'LWPOLYLINE') { cur = { kind: 'LWPOLYLINE', v: [], flags: 0, elev: 0 }; continue; }
      if (val === 'POLYLINE') { poly = { kind: 'POLYLINE', v: [], flags: 0 }; cur = poly; continue; }
      if (val === 'VERTEX' && poly) { cur = { kind: 'VERTEX', p: [0, 0, 0], bulge: 0 }; poly.v.push(cur); continue; }
      if (val === 'SEQEND' && poly) { finish(poly, list); poly = null; cur = null; continue; }
      if (val === 'ENDSEC') section = '';
      if (['LINE', 'ARC', 'CIRCLE', 'SPLINE', 'HATCH'].includes(val) && section === 'ENTITIES') skipped++;
      cur = null;
      continue;
    }
    if (!cur) continue;
    if (cur.kind === 'LWPOLYLINE') {
      if (code === 8) cur.layer = val;
      else if (code === 5) cur.handle = val;
      else if (code === 70) cur.flags = parseInt(val, 10) || 0;
      else if (code === 38) cur.elev = parseFloat(val) || 0;
      else if (code === 10) cur.v.push({ p: [parseFloat(val), 0, cur.elev], bulge: 0 });
      else if (code === 20 && cur.v.length) cur.v[cur.v.length - 1].p[1] = parseFloat(val);
      else if (code === 42 && cur.v.length) cur.v[cur.v.length - 1].bulge = parseFloat(val) || 0;
    } else if (cur.kind === 'POLYLINE') {
      if (code === 8) cur.layer = val;
      else if (code === 5) cur.handle = val;
      else if (code === 70) cur.flags = parseInt(val, 10) || 0;
    } else if (cur.kind === 'VERTEX') {
      if (code === 10) cur.p[0] = parseFloat(val);
      else if (code === 20) cur.p[1] = parseFloat(val);
      else if (code === 30) cur.p[2] = parseFloat(val) || 0;
      else if (code === 42) cur.bulge = parseFloat(val) || 0;
      else if (code === 70 && (parseInt(val, 10) & 16)) { poly.v.pop(); cur = null; } // spline frame point
    }
  }
  if (cur && cur.kind === 'LWPOLYLINE') finish(cur, list);
  const open = list.filter((p) => !p.closed).length;
  if (open) warnings.push(`${open} open polyline(s) were skipped. Work zones must be closed shapes.`);
  if (skipped) warnings.push(`${skipped} line, arc, circle or hatch element(s) were skipped. Draw work zones as closed polylines (shapes).`);
  return { polylines: list.filter((p) => p.closed && p.points.length >= 3), units, warnings };
}

/**
 * Phase and zone from a layer name: "PH1_ZoneA", "Phase 2 - Zone B", "P3-WZ1", "STAGE_2A". Returns
 * { phase: number|null, zone: string }.
 */
export function phaseFromLayer(name) {
  const s = String(name || '').trim();
  const m = s.match(/(?:^|[^A-Z])(?:PH(?:ASE)?|P|STAGE|STG)[\s_\-.]*(\d{1,2})(?:[\s_\-.]*(?:ZONE|ZN|WZ|AREA|Z(?=[\s_\-.]))?[\s_\-.]*([A-Z0-9][\w\-. ]*))?/i);
  if (!m) return { phase: null, zone: s };
  return { phase: parseInt(m[1], 10), zone: m[2] ? m[2].trim() : '' };
}

/** DXF (R12) with one closed POLYLINE per zone, on its own layer. rings: [{ layer, points:[[E,N]] }] */
export function writeDXF(rings) {
  const out = ['0', 'SECTION', '2', 'HEADER', '9', '$ACADVER', '1', 'AC1009', '0', 'ENDSEC', '0', 'SECTION', '2', 'ENTITIES'];
  for (const r of rings) {
    const layer = String(r.layer || '0').replace(/[<>/\\":;?*|=,]/g, '_');
    out.push('0', 'POLYLINE', '8', layer, '66', '1', '70', '1', '10', '0.0', '20', '0.0', '30', '0.0');
    for (const p of r.points) out.push('0', 'VERTEX', '8', layer, '10', p[0].toFixed(4), '20', p[1].toFixed(4), '30', (p[2] || 0).toFixed(4));
    out.push('0', 'SEQEND', '8', layer);
  }
  out.push('0', 'ENDSEC', '0', 'EOF');
  return out.join('\r\n') + '\r\n';
}
