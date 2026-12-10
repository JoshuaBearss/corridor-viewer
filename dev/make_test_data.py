"""Generate test data for Corridor Viewer.

1. test/data/geometry-test.xml + .expect.json : synthetic alignment (tangent, spirals, arc, station
   equation) and profile (symmetric + unsymmetric vertical curves), computed independently here.
2. test/data/i95-traced.xml : approximate centerline alignments traced from the I-95 sample FBX
   (US-1 and two ramps), shifted by a known offset so the registration tool can be tested.

Usage: python dev/make_test_data.py [path-to-I95.fbx]
"""
import json, math, os, struct, sys, zlib
from array import array

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
OUT = os.path.join(ROOT, 'test', 'data')
os.makedirs(OUT, exist_ok=True)

# Fake state-plane shift applied to traced alignments (model coords + SHIFT = LandXML coords)
SHIFT_E, SHIFT_N, SHIFT_Z = 612345.67, 1765432.10, 0.0


# ----------------------------------------------------------------------------------------------
# 1. Synthetic geometry
# ----------------------------------------------------------------------------------------------

def integrate(theta, a, b, n=4000):
    """Simpson integration of (cos th, sin th) over [a, b]."""
    if b == a:
        return 0.0, 0.0
    if n % 2: n += 1
    h = (b - a) / n
    sx = sy = 0.0
    for i in range(n + 1):
        t = a + i * h
        w = 1 if i in (0, n) else (4 if i % 2 else 2)
        th = theta(t)
        sx += w * math.cos(th); sy += w * math.sin(th)
    return sx * h / 3, sy * h / 3


def synth():
    E0, N0 = 600000.0, 1800000.0
    th0 = math.radians(45.0)          # heading (math angle from east)
    R, Ls, defl_arc = 1500.0, 300.0, math.radians(30.0)
    k = -1.0 / R                      # right-hand (clockwise) curve
    L1, Larc, L2 = 1000.0, R * defl_arc, 1500.0
    sta0 = 1000.0
    els = []                          # (kind, s0, length, fn(s_local)->(x,y,theta))
    # tangent 1
    def mk_line(x0, y0, th, L):
        return lambda s: (x0 + math.cos(th) * s, y0 + math.sin(th) * s, th)
    def mk_spiral(x0, y0, th, ka, kb, L):
        theta = lambda s: th + ka * s + (kb - ka) * s * s / (2 * L)
        def f(s):
            dx, dy = integrate(theta, 0.0, s, 2000)
            return x0 + dx, y0 + dy, theta(s)
        return f
    def mk_arc(x0, y0, th, kk, L):
        def f(s):
            t = th + kk * s
            return x0 + (math.sin(t) - math.sin(th)) / kk, y0 - (math.cos(t) - math.cos(th)) / kk, t
        return f
    segs = []
    x, y, th = E0, N0, th0
    def add(kind, L, fn, extra):
        nonlocal x, y, th
        segs.append((kind, L, fn, extra, (x, y, th)))
        x, y, th = fn(L)
    add('line', L1, mk_line(x, y, th, L1), {})
    add('spiral_in', Ls, mk_spiral(x, y, th, 0.0, k, Ls), {})
    add('arc', Larc, mk_arc(x, y, th, k, Larc), {})
    add('spiral_out', Ls, mk_spiral(x, y, th, k, 0.0, Ls), {})
    add('line', L2, mk_line(x, y, th, L2), {})
    total = sum(s[1] for s in segs)

    def point(s):
        acc = 0.0
        for kind, L, fn, extra, start in segs:
            if s <= acc + L + 1e-9:
                return fn(s - acc)
            acc += L
        return segs[-1][2](segs[-1][1])

    ne = lambda xx, yy: '%.6f %.6f' % (yy, xx)   # LandXML: northing easting
    xml = []
    xml.append('<?xml version="1.0" encoding="UTF-8"?>')
    xml.append('<LandXML xmlns="http://www.landxml.org/schema/LandXML-1.2" version="1.2" date="2026-12-09" time="12:00:00">')
    xml.append('  <Units><Imperial areaUnit="squareFoot" linearUnit="USSurveyFoot" volumeUnit="cubicYard" temperatureUnit="fahrenheit" pressureUnit="inHG" angularUnit="decimal degrees" directionUnit="decimal degrees"/></Units>')
    xml.append('  <CoordinateSystem epsgCode="2236" name="NAD83 / Florida East (ftUS)"/>')
    xml.append('  <Application name="make_test_data.py" version="1"/>')
    xml.append('  <Alignments name="Test">')
    xml.append('    <Alignment name="TEST-ML" length="%.6f" staStart="%.6f">' % (total, sta0))
    xml.append('      <CoordGeom>')
    acc = 0.0
    for kind, L, fn, extra, start in segs:
        sx, sy, sth = start
        ex, ey, eth = fn(L)
        if kind == 'line':
            xml.append('        <Line staStart="%.6f" length="%.6f"><Start>%s</Start><End>%s</End></Line>' % (sta0 + acc, L, ne(sx, sy), ne(ex, ey)))
        elif kind == 'arc':
            cx = sx + math.cos(sth - math.pi / 2) * R   # right turn: center on the right
            cy = sy + math.sin(sth - math.pi / 2) * R
            # PI of arc
            T = R * math.tan(defl_arc / 2)
            pix, piy = sx + math.cos(sth) * T, sy + math.sin(sth) * T
            xml.append('        <Curve rot="cw" crvType="arc" radius="%.6f" length="%.6f" staStart="%.6f"><Start>%s</Start><Center>%s</Center><End>%s</End><PI>%s</PI></Curve>'
                       % (R, L, sta0 + acc, ne(sx, sy), ne(cx, cy), ne(ex, ey), ne(pix, piy)))
        else:
            # PI = intersection of start tangent and end tangent
            d1 = (math.cos(sth), math.sin(sth)); d2 = (math.cos(eth), math.sin(eth))
            den = d1[0] * d2[1] - d1[1] * d2[0]
            t = ((ex - sx) * d2[1] - (ey - sy) * d2[0]) / den
            pix, piy = sx + d1[0] * t, sy + d1[1] * t
            rs, re = ('INF', '%.6f' % R) if kind == 'spiral_in' else ('%.6f' % R, 'INF')
            xml.append('        <Spiral rot="cw" spiType="clothoid" length="%.6f" radiusStart="%s" radiusEnd="%s" staStart="%.6f"><Start>%s</Start><PI>%s</PI><End>%s</End></Spiral>'
                       % (L, rs, re, sta0 + acc, ne(sx, sy), ne(pix, piy), ne(ex, ey)))
        acc += L
    xml.append('      </CoordGeom>')
    # station equation at internal station 3000: back 30+00 ahead 31+00
    xml.append('      <StaEquation staAhead="3100.0" staBack="3000.0" staInternal="3000.0" desc="test"/>')
    # profile
    pvis = [(1000.0, 100.0, None), (2200.0, 124.0, ('para', 600.0)), (3800.0, 108.0, ('unsym', 400.0, 500.0)), (sta0 + total, 115.0, None)]
    xml.append('      <Profile name="TEST-ML"><ProfAlign name="TEST-ML PGL">')
    for sta, el, c in pvis:
        if c is None: xml.append('        <PVI>%.4f %.4f</PVI>' % (sta, el))
        elif c[0] == 'para': xml.append('        <ParaCurve length="%.4f">%.4f %.4f</ParaCurve>' % (c[1], sta, el))
        else: xml.append('        <UnsymParaCurve lengthIn="%.4f" lengthOut="%.4f">%.4f %.4f</UnsymParaCurve>' % (c[1], c[2], sta, el))
    xml.append('      </ProfAlign></Profile>')
    xml.append('    </Alignment>')
    xml.append('  </Alignments>')
    xml.append('</LandXML>')
    with open(os.path.join(OUT, 'geometry-test.xml'), 'w', encoding='utf-8') as f:
        f.write('\n'.join(xml) + '\n')

    # expectations: plan points at distances, elevations at stations (brute-force evaluation)
    def elev(sta):
        g = [(pvis[i + 1][1] - pvis[i][1]) / (pvis[i + 1][0] - pvis[i][0]) for i in range(len(pvis) - 1)]
        # sym curve at PVI1
        s1, e1 = pvis[1][0], pvis[1][1]; Lc = 600.0
        if s1 - Lc / 2 <= sta <= s1 + Lc / 2:
            x = sta - (s1 - Lc / 2)
            return e1 - g[0] * Lc / 2 + g[0] * x + (g[1] - g[0]) * x * x / (2 * Lc)
        s2, e2 = pvis[2][0], pvis[2][1]; l1, l2 = 400.0, 500.0
        if s2 - l1 <= sta <= s2 + l2:
            ga, gb = g[1], g[2]
            gm = (ga * l1 + gb * l2) / (l1 + l2)
            yB = e2 - ga * l1
            if sta <= s2:
                x = sta - (s2 - l1)
                return yB + ga * x + (gm - ga) * x * x / (2 * l1)
            yJ = e2 + (gm - ga) * l1 / 2
            u = sta - s2
            return yJ + gm * u + (gb - gm) * u * u / (2 * l2)
        for i in range(len(pvis) - 1):
            if pvis[i][0] <= sta <= pvis[i + 1][0]:
                return pvis[i][1] + g[i] * (sta - pvis[i][0])
        return float('nan')
    pts = []
    for s in [0, 500, 1000, 1150, 1300, 1450, 1600, 1850, 2085.3, 2400, 2600, 3000, total]:
        s = min(s, total)
        px, py, pth = point(s)
        pts.append({'s': s, 'x': px, 'y': py, 'theta': pth})
    els_exp = [{'sta': st, 'elev': elev(st)} for st in [1000, 1500, 1900, 2000, 2200, 2400, 2500, 3000, 3400, 3600, 3800, 4000, 4300, 4600, 4880]]
    exp = {'total': total, 'staStart': sta0, 'points': pts, 'elevations': els_exp,
           'equation': {'s': 2000.0, 'staAhead': 3100.0}}
    with open(os.path.join(OUT, 'geometry-test.expect.json'), 'w', encoding='utf-8') as f:
        json.dump(exp, f, indent=1)
    print('wrote geometry-test.xml (length %.3f)' % total)


# ----------------------------------------------------------------------------------------------
# 2. Traced alignments from the I-95 FBX
# ----------------------------------------------------------------------------------------------

def read_fbx(path):
    with open(path, 'rb') as f:
        data = f.read()
    assert data[:20] == b'Kaydara FBX Binary  '
    version = struct.unpack_from('<I', data, 23)[0]
    is64 = version >= 7500

    def read_node(pos):
        if is64:
            end, nprops, plen = struct.unpack_from('<QQQ', data, pos); pos += 24
        else:
            end, nprops, plen = struct.unpack_from('<III', data, pos); pos += 12
        nlen = data[pos]; pos += 1
        if end == 0:
            return None, pos
        name = data[pos:pos + nlen].decode('ascii', 'replace'); pos += nlen
        props = []
        for _ in range(nprops):
            t = chr(data[pos]); pos += 1
            if t == 'Y': v = struct.unpack_from('<h', data, pos)[0]; pos += 2
            elif t == 'C': v = data[pos] != 0; pos += 1
            elif t == 'I': v = struct.unpack_from('<i', data, pos)[0]; pos += 4
            elif t == 'F': v = struct.unpack_from('<f', data, pos)[0]; pos += 4
            elif t == 'D': v = struct.unpack_from('<d', data, pos)[0]; pos += 8
            elif t == 'L': v = struct.unpack_from('<q', data, pos)[0]; pos += 8
            elif t in 'fdlib':
                alen, enc, clen = struct.unpack_from('<III', data, pos); pos += 12
                v = ('arr', t, alen, enc, data[pos:pos + clen]); pos += clen
            elif t in 'SR':
                slen = struct.unpack_from('<I', data, pos)[0]; pos += 4
                v = data[pos:pos + slen]; pos += slen
                if t == 'S': v = v.decode('utf-8', 'replace')
            props.append(v)
        children = []
        while pos < end:
            c, pos = read_node(pos)
            if c is None: break
            children.append(c)
        return (name, props, children), end

    nodes, pos = [], 27
    while pos < len(data) - 200:
        n, pos = read_node(pos)
        if n is None: break
        nodes.append(n)
    return nodes


def arr(v):
    _, t, alen, enc, raw = v
    if enc == 1: raw = zlib.decompress(raw)
    a = array({'f': 'f', 'd': 'd', 'l': 'q', 'i': 'i', 'b': 'b'}[t]); a.frombytes(raw)
    return a


def child(node, name):
    for c in node[2]:
        if c[0] == name: return c
    return None


def mesh_points(nodes, needle):
    top = {n[0]: n for n in nodes}
    objs = top['Objects'][2]
    byid = {o[1][0]: o for o in objs}
    parents, children = {}, {}
    for c in top['Connections'][2]:
        parents.setdefault(c[1][1], []).append(c[1][2]); children.setdefault(c[1][2], []).append(c[1][1])
    pts = []
    for o in objs:
        if o[0] != 'Geometry': continue
        model = next((p for p in parents.get(o[1][0], []) if p in byid and byid[p][0] == 'Model'), None)
        mats = [byid[c][1][1].split('\x00\x01')[0] for c in children.get(model, []) if c in byid and byid[c][0] == 'Material']
        if not any(needle in m for m in mats): continue
        v = arr(child(o, 'Vertices')[1][0])
        for i in range(0, len(v), 3):
            pts.append((v[i], v[i + 1], v[i + 2]))
    return pts


def trace(points, step=30.0, start_hint=None):
    """Walk along a strip of road vertices, returning a centerline polyline."""
    # dedupe & grid index
    cell = 25.0
    grid = {}
    for p in points:
        grid.setdefault((int(p[0] // cell), int(p[1] // cell)), []).append(p)

    def near(cx, cy, r):
        out = []
        i0, i1 = int((cx - r) // cell), int((cx + r) // cell)
        j0, j1 = int((cy - r) // cell), int((cy + r) // cell)
        for i in range(i0, i1 + 1):
            for j in range(j0, j1 + 1):
                for p in grid.get((i, j), ()):
                    if (p[0] - cx) ** 2 + (p[1] - cy) ** 2 <= r * r: out.append(p)
        return out
    # principal axis
    n = len(points)
    mx = sum(p[0] for p in points) / n; my = sum(p[1] for p in points) / n
    sxx = sum((p[0] - mx) ** 2 for p in points); syy = sum((p[1] - my) ** 2 for p in points); sxy = sum((p[0] - mx) * (p[1] - my) for p in points)
    ang = 0.5 * math.atan2(2 * sxy, sxx - syy)
    ax, ay = math.cos(ang), math.sin(ang)
    if start_hint == 'max':
        ax, ay = -ax, -ay
    proj = [((p[0] - mx) * ax + (p[1] - my) * ay, p) for p in points]
    pmin = min(proj)[0]
    seed = [p for t, p in proj if t < pmin + 20]
    cx = sum(p[0] for p in seed) / len(seed); cy = sum(p[1] for p in seed) / len(seed)
    dx, dy = ax, ay
    line = [(cx, cy)]
    for _ in range(2000):
        cand = [p for p in near(cx, cy, step + 20) if (p[0] - cx) * dx + (p[1] - cy) * dy > step * 0.5]
        if len(cand) < 6: break
        nx = sum(p[0] for p in cand) / len(cand); ny = sum(p[1] for p in cand) / len(cand)
        vx, vy = nx - cx, ny - cy
        L = math.hypot(vx, vy)
        if L < 1: break
        vx, vy = vx / L, vy / L
        dx, dy = 0.6 * dx + 0.4 * vx, 0.6 * dy + 0.4 * vy
        dl = math.hypot(dx, dy); dx, dy = dx / dl, dy / dl
        cx, cy = cx + dx * step, cy + dy * step
        # re-center laterally on the strip
        loc = near(cx, cy, 45)
        if loc:
            lx = sum(p[0] for p in loc) / len(loc); ly = sum(p[1] for p in loc) / len(loc)
            nrm = (-dy, dx)
            off = (lx - cx) * nrm[0] + (ly - cy) * nrm[1]
            cx += nrm[0] * off * 0.7; cy += nrm[1] * off * 0.7
        line.append((cx, cy))
    # smooth
    for _ in range(3):
        line = [line[0]] + [((line[i - 1][0] + 2 * line[i][0] + line[i + 1][0]) / 4, (line[i - 1][1] + 2 * line[i][1] + line[i + 1][1]) / 4) for i in range(1, len(line) - 1)] + [line[-1]]
    # elevation: median z of nearby vertices
    out = []
    for x, y in line:
        loc = sorted(p[2] for p in near(x, y, 18))
        if not loc: loc = sorted(p[2] for p in near(x, y, 45))
        z = loc[len(loc) // 2] if loc else float('nan')
        out.append((x, y, z))
    return out


def write_traced(fbx_path):
    nodes = read_fbx(fbx_path)
    roads = [
        ('US-1', 'Asphalt_Top_Course__MODLRD_ARD_US1_01', None),
        ('SB Ramp On 2', 'Asphalt_Top_Course__MODLRD01_ARD_SB_RampOn2.', 'max'),
        ('NB Ramp Off 2', 'Asphalt_Top_Course__MODLRD01_ARD_NB_RampOff2.', None),
    ]
    xml = ['<?xml version="1.0" encoding="UTF-8"?>',
           '<LandXML xmlns="http://www.landxml.org/schema/LandXML-1.2" version="1.2">',
           '  <Units><Imperial linearUnit="USSurveyFoot" areaUnit="squareFoot" volumeUnit="cubicYard" angularUnit="decimal degrees" directionUnit="decimal degrees"/></Units>',
           '  <Application name="make_test_data.py (traced from I-95 sample model)" version="1"/>',
           '  <Alignments name="I95 traced">']
    for name, needle, hint in roads:
        pts = mesh_points(nodes, needle)
        if not pts:
            print('no points for', name); continue
        line = trace(pts, start_hint=hint)
        line = [p for p in line if not math.isnan(p[2])]
        if len(line) < 3: print('trace failed for', name); continue
        sta0 = 1000.0
        total = sum(math.hypot(line[i + 1][0] - line[i][0], line[i + 1][1] - line[i][1]) for i in range(len(line) - 1))
        xml.append('    <Alignment name="%s" staStart="%.4f" length="%.4f">' % (name, sta0, total))
        xml.append('      <CoordGeom>')
        acc = 0.0
        for i in range(len(line) - 1):
            a, b = line[i], line[i + 1]
            L = math.hypot(b[0] - a[0], b[1] - a[1])
            xml.append('        <Line staStart="%.4f" length="%.4f"><Start>%.4f %.4f</Start><End>%.4f %.4f</End></Line>'
                       % (sta0 + acc, L, a[1] + SHIFT_N, a[0] + SHIFT_E, b[1] + SHIFT_N, b[0] + SHIFT_E))
            acc += L
        xml.append('      </CoordGeom>')
        xml.append('      <Profile name="%s"><ProfAlign name="%s PGL">' % (name, name))
        acc = 0.0
        stas = [sta0]
        for i in range(len(line) - 1):
            acc += math.hypot(line[i + 1][0] - line[i][0], line[i + 1][1] - line[i][1]); stas.append(sta0 + acc)
        # PVIs every ~120 ft with short vertical curves
        last = -1e9
        pv = []
        for i, (s, p) in enumerate(zip(stas, line)):
            if i == 0 or i == len(line) - 1 or s - last >= 120:
                pv.append((s, p[2] + SHIFT_Z)); last = s
        for i, (s, z) in enumerate(pv):
            if 0 < i < len(pv) - 1:
                xml.append('        <ParaCurve length="80">%.4f %.4f</ParaCurve>' % (s, z))
            else:
                xml.append('        <PVI>%.4f %.4f</PVI>' % (s, z))
        xml.append('      </ProfAlign></Profile>')
        xml.append('    </Alignment>')
        print('traced', name, 'length %.1f ft, %d points' % (total, len(line)))
    xml.append('  </Alignments>')
    xml.append('</LandXML>')
    with open(os.path.join(OUT, 'i95-traced.xml'), 'w', encoding='utf-8') as f:
        f.write('\n'.join(xml) + '\n')
    with open(os.path.join(OUT, 'i95-traced.shift.json'), 'w', encoding='utf-8') as f:
        json.dump({'E': SHIFT_E, 'N': SHIFT_N, 'Z': SHIFT_Z, 'note': 'LandXML = model + shift'}, f)


if __name__ == '__main__':
    synth()
    if len(sys.argv) > 1:
        write_traced(sys.argv[1])
