"""Realistic models for the phased Unreal scene: construction equipment, traffic control devices, crews and traffic.

    blender -b --factory-startup -P make_library.py -- <out.glb> [--preview <folder>] [--only name,name]

Written for Blender 5.3 (4.2 or later should work). Every model is one mesh named as in the viewer's library
(barrier, excavator, worker_orange_white_shovel, car_3, ...), in meters, +X forward, +Y left, Z up, origin on the
ground, plain PBR colors (no textures, no brand names or logos). The Unreal build imports the file into
/Game/CorridorLibrary/Realistic, where a model replaces the simple one with the same name.
"""
import math
import os
import sys

import bmesh
import bpy
from mathutils import Matrix, Vector

ARGS = sys.argv[sys.argv.index('--') + 1:] if '--' in sys.argv else []


def arg(flag, default=None):
    return ARGS[ARGS.index(flag) + 1] if flag in ARGS else default


OUT = os.path.abspath(ARGS[0]) if ARGS and not ARGS[0].startswith('--') else os.path.join(os.path.dirname(os.path.abspath(__file__)), 'realistic.glb')
PREVIEW = arg('--preview')
ONLY = set(arg('--only').split(',')) if arg('--only') else None
R = math.radians
T = Matrix.Translation

for o in list(bpy.data.objects):
    bpy.data.objects.remove(o)
SCENE = bpy.context.scene
SCRATCH = bpy.data.collections.new('scratch')
SCENE.collection.children.link(SCRATCH)


# ---- materials -----------------------------------------------------------------------------------------------------
def lin(h):
    c = [int(h[i:i + 2], 16) / 255 for i in (1, 3, 5)]
    return tuple(v / 12.92 if v <= 0.04045 else ((v + 0.055) / 1.055) ** 2.4 for v in c)


def mat(name, color, rough=0.5, metal=0.0, emit=0.0, coat=0.0):
    key = 'CVR_' + name
    m = bpy.data.materials.get(key)
    if m:
        return m
    m = bpy.data.materials.new(key)
    if m.node_tree is None:
        m.use_nodes = True
    b = next(n for n in m.node_tree.nodes if n.type == 'BSDF_PRINCIPLED')
    b.inputs['Base Color'].default_value = (*lin(color), 1)
    b.inputs['Roughness'].default_value = rough
    b.inputs['Metallic'].default_value = metal
    if emit:
        b.inputs['Emission Color'].default_value = (*lin(color), 1)
        b.inputs['Emission Strength'].default_value = emit
    if coat:
        b.inputs['Coat Weight'].default_value = coat
        b.inputs['Coat Roughness'].default_value = 0.04
    m.diffuse_color = (*lin(color), 1)
    return m


YEL = mat('yellow', '#e8a50f', 0.4)
BLACK = mat('black', '#1f2022', 0.55, 0.25)
STEEL = mat('steel', '#55585c', 0.45, 0.85)
WORN = mat('steel_worn', '#8a867e', 0.5, 0.9)
GALV = mat('galvanized', '#a7aaab', 0.45, 0.9)
ALU = mat('aluminum', '#c4c7ca', 0.3, 0.95)
CHROME = mat('chrome', '#e2e4e6', 0.08, 1.0)
RUBBER = mat('rubber', '#141414', 0.9)
TRACK = mat('track', '#2b2b2b', 0.7, 0.6)
DRUM_P = mat('drum_padfoot', '#2f3133', 0.6, 0.6)
DRUM_S = mat('drum_smooth', '#55595d', 0.3, 0.85)
GLASS = mat('glass', '#0d151c', 0.04)
RIM = mat('rim', '#a9adb1', 0.3, 0.9)
TRIM = mat('trim', '#121314', 0.6)
LENS = mat('headlight', '#e4ebef', 0.05, 0.6)
RED = mat('taillight', '#8c0c0c', 0.2)
AMBER = mat('amber_lit', '#ffa21a', 0.3, 0, emit=6)
LAMP_OFF = mat('lamp_off', '#3b3020', 0.25)
WHITE = mat('white', '#ececea', 0.35, coat=0.6)
CAB_W = mat('cab_white', '#eeeeec', 0.3, coat=1)
BED = mat('dump_body', '#9a9da0', 0.5, 0.7)
TANK = mat('tank', '#d9d9d3', 0.35, 0.2)
CONCRETE = mat('concrete', '#bab6ad', 0.92)
ORANGE = mat('orange', '#f2560a', 0.45)
REFL = mat('reflective', '#f2f2f0', 0.3, 0.3)
REFL_Y = mat('reflective_yellow', '#f4c20d', 0.3)
CC_YEL = mat('cushion_yellow', '#f2c318', 0.45)
SOLAR = mat('solar', '#1a2a46', 0.12, 0.4)
PLATE = mat('plate', '#e8e8e2', 0.4)
WOOD = mat('wood', '#9c7447', 0.7)
PAINT_P = mat('paint', '#ffffff', 0.3, coat=1)  # placeholder, swapped per vehicle color
VEST_P, HAT_P = mat('vest', '#ff5a00', 0.6), mat('hat', '#f4f4f0', 0.3)  # placeholders per crew colors
SKIN_P, SHIRT_P = mat('skin', '#c58c66', 0.55), mat('shirt', '#6b6f78', 0.85)
PANTS = mat('pants', '#2d3a52', 0.85)
BOOTS = mat('boots', '#3b2b1e', 0.7)
GLOVES = mat('gloves', '#c2a679', 0.8)


# ---- geometry helpers ----------------------------------------------------------------------------------------------
AX = {'z': Matrix(), 'x': Matrix.Rotation(R(90), 4, 'Y'), 'y': Matrix.Rotation(R(-90), 4, 'X')}


def rot(rx=0, ry=0, rz=0):
    return (Matrix.Rotation(R(rz), 4, 'Z') @ Matrix.Rotation(R(ry), 4, 'Y') @ Matrix.Rotation(R(rx), 4, 'X'))


def ang(a0, a1, n):
    return [R(a0 + (a1 - a0) * i / (n - 1)) for i in range(n)]


def box(sx, sy, sz, c=(0, 0, 0)):
    bm = bmesh.new()
    bmesh.ops.create_cube(bm, size=1.0)
    bmesh.ops.transform(bm, matrix=T(c) @ Matrix.Diagonal((sx, sy, sz, 1)), verts=bm.verts[:])
    return bm


def span(x0, x1, y0, y1, z0, z1):
    x0, x1 = sorted((x0, x1))
    y0, y1 = sorted((y0, y1))
    z0, z1 = sorted((z0, z1))
    return box(x1 - x0, y1 - y0, z1 - z0, ((x0 + x1) / 2, (y0 + y1) / 2, (z0 + z1) / 2))


def prism(pts, a0, a1, axis='y'):
    """Polygon extruded from a0 to a1 along axis: pts are (x, z) for 'y', (x, y) for 'z', (y, z) for 'x'."""
    def P(u, v, w):
        return (u, w, v) if axis == 'y' else (u, v, w) if axis == 'z' else (w, u, v)
    bm = bmesh.new()
    lo = [bm.verts.new(P(u, v, a0)) for u, v in pts]
    hi = [bm.verts.new(P(u, v, a1)) for u, v in pts]
    bm.faces.new(lo)
    bm.faces.new(hi[::-1])
    n = len(pts)
    for i in range(n):
        j = (i + 1) % n
        bm.faces.new((lo[i], lo[j], hi[j], hi[i]))
    bmesh.ops.recalc_face_normals(bm, faces=bm.faces[:])
    return bm


def cyl(r, length, axis='z', seg=24, r2=None, c=(0, 0, 0)):
    bm = bmesh.new()
    bmesh.ops.create_cone(bm, cap_ends=True, cap_tris=False, segments=seg, radius1=r, radius2=r if r2 is None else r2, depth=length)
    bmesh.ops.transform(bm, matrix=T(c) @ AX[axis], verts=bm.verts[:])
    return bm


def tube(p0, p1, r, seg=12):
    p0, p1 = Vector(p0), Vector(p1)
    d = p1 - p0
    bm = cyl(r, d.length, 'z', seg)
    q = Vector((0, 0, 1)).rotation_difference(d.normalized())
    bmesh.ops.transform(bm, matrix=T((p0 + p1) / 2) @ q.to_matrix().to_4x4(), verts=bm.verts[:])
    return bm


def sphere(r, c=(0, 0, 0), scale=(1, 1, 1), seg=16, half=False):
    bm = bmesh.new()
    bmesh.ops.create_uvsphere(bm, u_segments=seg, v_segments=seg // 2, radius=r)
    if half:
        bmesh.ops.delete(bm, geom=[v for v in bm.verts if v.co.z < -1e-5], context='VERTS')
        bmesh.ops.holes_fill(bm, edges=bm.edges[:], sides=0)
    bmesh.ops.transform(bm, matrix=T(c) @ Matrix.Diagonal((*scale, 1)), verts=bm.verts[:])
    return bm


def lathe(prof, seg=24, closed=False):
    """Surface of revolution about Z of prof [(radius, height)]; ends at radius 0 close it."""
    bm = bmesh.new()
    cols = []
    for r, h in prof:
        if r < 1e-6:
            v = bm.verts.new((0, 0, h))
            cols.append([v] * seg)
        else:
            cols.append([bm.verts.new((r * math.cos(2 * math.pi * i / seg), r * math.sin(2 * math.pi * i / seg), h)) for i in range(seg)])
    n = len(cols)
    for k in range(n if closed else n - 1):
        A, B = cols[k], cols[(k + 1) % n]
        for i in range(seg):
            j = (i + 1) % seg
            q = []
            for v in (A[i], A[j], B[j], B[i]):
                if v not in q:
                    q.append(v)
            if len(q) >= 3:
                try:
                    bm.faces.new(q)
                except ValueError:
                    pass
    bmesh.ops.recalc_face_normals(bm, faces=bm.faces[:])
    return bm


def beam(pts, w):
    """Outline of a bar along the polyline pts [(x, z)] with thickness w[i] at each point."""
    left, right = [], []
    for i, p in enumerate(pts):
        a, b = Vector(pts[max(i - 1, 0)]), Vector(pts[min(i + 1, len(pts) - 1)])
        t = (b - a).normalized()
        n = Vector((-t.y, t.x))
        left.append(Vector(p) + n * w[i] / 2)
        right.append(Vector(p) - n * w[i] / 2)
    return [tuple(v) for v in left + right[::-1]]


def arch(cx, cz, r_in, r_out, a0=0, a1=180, n=12):
    """Fender: ring sector in the XZ plane."""
    return ([(cx + r_out * math.cos(a), cz + r_out * math.sin(a)) for a in ang(a0, a1, n)]
            + [(cx + r_in * math.cos(a), cz + r_in * math.sin(a)) for a in ang(a1, a0, n)])


def side_profile(x0, x1, bz, wheels, ra, top):
    """Vehicle body seen from the side: flat bottom at bz with an arch over each wheel (xw, wheel center z), then the
    upper outline top [(x, z)] from front to rear."""
    pts = [(x0, bz)]
    for xw, zw in sorted(wheels):
        pts.append((xw - ra, bz))
        pts += [(xw + ra * math.cos(a), zw + ra * math.sin(a)) for a in ang(180, 0, 11)]
        pts.append((xw + ra, bz))
    pts.append((x1, bz))
    return pts + top


class Model:
    """One output mesh, built from parts (each a bmesh with one material, optional bevel/subdivision/skin)."""

    def __init__(self, name):
        self.name, self.bm, self.mats = name, bmesh.new(), []

    def add(self, part, m, matrix=None, bevel=0.0, seg=2, subsurf=0, skin=False, angle=30, mat_fn=None):
        mods = []
        if skin:
            mods.append(('SKIN', {'use_smooth_shade': True}))
        if bevel:
            mods.append(('BEVEL', {'width': bevel, 'segments': seg, 'limit_method': 'ANGLE', 'angle_limit': R(angle), 'use_clamp_overlap': True}))
        if subsurf:
            mods.append(('SUBSURF', {'levels': subsurf, 'render_levels': subsurf}))
        if mods:
            part = evaluate(part, mods)
        idx = {}
        for f in part.faces:
            mm = mat_fn(f.calc_center_median()) if mat_fn else m
            if mm not in self.mats:
                self.mats.append(mm)
            idx[f] = self.mats.index(mm)
        if matrix is not None:
            bmesh.ops.transform(part, matrix=matrix, verts=part.verts[:])
        vmap = {v: self.bm.verts.new(v.co) for v in part.verts}
        for f in part.faces:
            try:
                nf = self.bm.faces.new([vmap[v] for v in f.verts])
            except ValueError:
                continue
            nf.material_index = idx[f]
        part.free()
        return self

    def finish(self):
        bm = self.bm
        bm.normal_update()
        for f in bm.faces:
            f.smooth = True
        for e in bm.edges:
            if len(e.link_faces) != 2 or e.calc_face_angle(0) > R(40):
                e.smooth = False
        me = bpy.data.meshes.new(self.name)
        bm.to_mesh(me)
        bm.free()
        for m in self.mats:
            me.materials.append(m)
        ob = bpy.data.objects.new(self.name, me)
        SCENE.collection.objects.link(ob)
        return ob


def evaluate(part, mods):
    me = bpy.data.meshes.new('_part')
    part.to_mesh(me)
    part.free()
    ob = bpy.data.objects.new('_part', me)
    SCRATCH.objects.link(ob)
    for kind, kw in mods:
        md = ob.modifiers.new(kind.lower(), kind)
        for k, v in kw.items():
            setattr(md, k, v)
    out = bmesh.new()
    out.from_object(ob, bpy.context.evaluated_depsgraph_get())
    bpy.data.objects.remove(ob)
    bpy.data.meshes.remove(me)
    return out


def variant(ob, name, swaps):
    """Copy of a finished model with materials swapped: swaps {placeholder: material}."""
    o = ob.copy()
    o.data = ob.data.copy()
    o.name = o.data.name = name
    for i, m in enumerate(o.data.materials):
        if m in swaps:
            o.data.materials[i] = swaps[m]
    SCENE.collection.objects.link(o)
    return o


# ---- shared parts --------------------------------------------------------------------------------------------------
def wheel(M, x, y, r, w, rim=0.6, rim_mat=RIM, hub_mat=STEEL, lugs=False, z=None):
    z = r if z is None else z
    k = 0.18 * min(w, r)
    rr = r * rim
    prof = [(rr, -w / 2), (r - k, -w / 2), (r - 0.3 * k, -w / 2 + 0.3 * k), (r, -w / 2 + k), (r, w / 2 - k),
            (r - 0.3 * k, w / 2 - 0.3 * k), (r - k, w / 2), (rr, w / 2)]
    M.add(lathe(prof, 32, closed=True), RUBBER, matrix=T((x, y, z)) @ AX['y'])
    d = w * 0.12
    M.add(cyl(rr, w - 2 * d, 'y', 28, c=(x, y, z)), rim_mat)
    M.add(cyl(rr * 0.32, w - 2 * d + 0.03, 'y', 16, c=(x, y, z)), hub_mat)
    if lugs:
        n = int(2 * math.pi * r / 0.17)
        for i in range(n):
            a = 2 * math.pi * i / n
            off = w * (0.2 if i % 2 else -0.2)
            M.add(box(0.1, w * 0.5, 0.06), RUBBER, matrix=T((x + r * math.cos(a), y + off, z + r * math.sin(a))) @ Matrix.Rotation(-(a + math.pi / 2), 4, 'Y'))


def track(M, x0, x1, y, w, h, g=0.035):
    """Crawler track on its side frame: stadium loop with grousers, idler and sprocket hubs."""
    r = h / 2
    xa, xb, zc = x0 + r, x1 - r, r + g
    pts = ([(xb + r * math.cos(a), zc + r * math.sin(a)) for a in ang(-90, 90, 10)]
           + [(xa + r * math.cos(a), zc + r * math.sin(a)) for a in ang(90, 270, 10)])
    M.add(prism(pts, y - w / 2, y + w / 2), TRACK, bevel=0.015)
    L = xb - xa
    per = 2 * L + 2 * math.pi * r
    n = int(per / 0.2)
    for i in range(n):
        d = per * i / n
        if d < L:
            px, pz, a = xa + d, zc - r, R(-90)
        elif d < L + math.pi * r:
            a = R(-90) + (d - L) / r
            px, pz = xb + r * math.cos(a), zc + r * math.sin(a)
        elif d < 2 * L + math.pi * r:
            px, pz, a = xb - (d - L - math.pi * r), zc + r, R(90)
        else:
            a = R(90) + (d - 2 * L - math.pi * r) / r
            px, pz = xa + r * math.cos(a), zc + r * math.sin(a)
        M.add(box(0.05, w, g * 1.6), TRACK, matrix=T((px + math.cos(a) * g * 0.5, y, pz + math.sin(a) * g * 0.5)) @ Matrix.Rotation(-(a + math.pi / 2), 4, 'Y'))
    s = 1 if y > 0 else -1
    yo = y + s * (w / 2 + 0.012)
    for xc in (xa, xb):
        M.add(cyl(r * 0.72, 0.03, 'y', 20, c=(xc, yo, zc)), STEEL)
        M.add(cyl(r * 0.25, 0.06, 'y', 12, c=(xc, yo, zc)), BLACK)
    M.add(span(xa, xb, yo - 0.02, yo + 0.01, zc - r * 0.55, zc + r * 0.35), BLACK, bevel=0.01)


def cab(M, x0, x1, y0, y1, z0, z1, paint=YEL, post=BLACK, lower=0.3, roof=0.1, beacon=True):
    """Operator cab: lower panel, glass all round, corner and door posts, overhanging roof, amber beacon."""
    zg, zr, t = z0 + lower, z1 - roof, 0.07
    M.add(span(x0, x1, y0, y1, z0, zg), paint, bevel=0.03)
    M.add(span(x0 + 0.012, x1 - 0.012, y0 + 0.012, y1 - 0.012, zg, zr), GLASS)
    for x in (x0, x1 - t):
        for y in (y0, y1 - t):
            M.add(span(x, x + t, y, y + t, zg, zr), post)
    xm = x0 + (x1 - x0) * 0.45
    for y in (y0, y1 - 0.035):
        M.add(span(xm, xm + 0.05, y, y + 0.035, zg, zr), post)
    M.add(span(x0 - 0.05, x1 + 0.05, y0 - 0.05, y1 + 0.05, zr, z1), paint, bevel=0.03)
    if beacon:
        M.add(cyl(0.06, 0.04, c=(x0 + 0.18, y1 - 0.18, z1 + 0.02)), BLACK)
        M.add(cyl(0.055, 0.1, c=(x0 + 0.18, y1 - 0.18, z1 + 0.09)), AMBER)


def hyd(M, p0, p1, r, barrel=BLACK):
    """Hydraulic cylinder: barrel and chrome rod."""
    p0, p1 = Vector(p0), Vector(p1)
    m = p0.lerp(p1, 0.58)
    M.add(tube(p0, m, r, 14), barrel)
    M.add(tube(m, p1, r * 0.55, 12), CHROME)


def rail(M, pts, r=0.02, m=YEL):
    for a, b in zip(pts, pts[1:]):
        M.add(tube(a, b, r, 8), m)


# ---- construction equipment ----------------------------------------------------------------------------------------
def excavator():
    M = Model('excavator')
    for s in (1, -1):
        track(M, -2.3, 2.3, s * 1.28, 0.6, 0.92)
    M.add(span(-1.6, 1.6, -0.98, 0.98, 0.3, 0.85), BLACK, bevel=0.04)
    M.add(cyl(0.95, 0.18, 'z', 32, c=(0, 0, 0.94)), BLACK)
    z0, z1 = 1.03, 2.12
    M.add(span(-2.3, 0.3, -1.45, 1.45, z0, z1), YEL, bevel=0.08, seg=3)
    cw = [(-2.2 + 0.72 * math.cos(a), 1.45 * math.sin(a)) for a in ang(90, 270, 16)]
    M.add(prism(cw, z0 - 0.05, z1 - 0.03, 'z'), YEL, bevel=0.06, seg=3)
    M.add(span(0.3, 1.6, -1.45, -0.72, z0, 1.82), YEL, bevel=0.06)
    for i in range(7):
        M.add(span(-2.1 + i * 0.2, -2.0 + i * 0.2, -1.25, -0.15, z1 - 0.02, z1 + 0.012), BLACK)
    M.add(tube((-1.2, -1.05, z1), (-1.2, -1.05, z1 + 0.5), 0.055), BLACK)
    rail(M, [(-2.1, -1.38, z1), (-2.1, -1.38, z1 + 0.45), (0.2, -1.38, z1 + 0.45), (0.2, -1.38, z1)])
    cab(M, -0.3, 1.55, 0.32, 1.42, z0, 2.98)
    yb0, yb1 = -0.62, -0.08
    yc = (yb0 + yb1) / 2
    M.add(prism(beam([(1.0, 1.55), (1.9, 2.9), (2.9, 3.75), (4.55, 3.4)], [0.62, 0.74, 0.72, 0.46]), yb0, yb1), YEL, bevel=0.04)
    M.add(prism(beam([(4.2, 4.3), (4.5, 3.4), (4.8, 2.25), (5.05, 1.1)], [0.36, 0.44, 0.4, 0.3]), yb0 + 0.06, yb1 - 0.06), YEL, bevel=0.03)
    bucket = [(4.8, 1.25), (5.25, 1.32), (5.75, 0.85), (5.92, 0.35), (5.8, 0.06), (5.45, 0.03), (5.05, 0.3), (4.82, 0.78)]
    M.add(prism(bucket, yc - 0.62, yc + 0.62), BLACK, bevel=0.03)
    for i in range(5):
        M.add(box(0.2, 0.08, 0.06), WORN, matrix=T((5.36, yc - 0.48 + 0.24 * i, 0.05)) @ rot(ry=-20))
    for y in (yb0 - 0.09, yb1 + 0.09):
        hyd(M, (1.25, y, 1.2), (2.55, y, 2.85), 0.085)
    hyd(M, (2.85, yc, 4.15), (4.22, yc, 4.42), 0.08)
    hyd(M, (4.62, yc, 3.7), (5.2, yc, 1.5), 0.07)
    for p in ((1.0, 1.55), (4.5, 3.4), (5.05, 1.1)):
        M.add(cyl(0.07, 0.68, 'y', 12, c=(p[0], yc, p[1])), CHROME)
    return M.finish()


def dozer():
    M = Model('dozer')
    for s in (1, -1):
        track(M, -1.85, 1.85, s * 1.2, 0.56, 0.85)
        M.add(span(-1.95, 1.5, s * 0.88, s * 1.5, 0.93, 0.98), YEL)
    M.add(span(-1.9, 1.75, -0.75, 0.75, 0.35, 0.95), BLACK, bevel=0.03)
    hood = [(-0.3, 0.95), (1.55, 0.95), (1.75, 1.25), (1.65, 1.7), (-0.3, 1.78)]
    M.add(prism(hood, -0.72, 0.72), YEL, bevel=0.05, seg=3)
    M.add(span(1.7, 1.76, -0.55, 0.55, 1.05, 1.6), BLACK)
    M.add(tube((0.9, -0.4, 1.76), (0.9, -0.4, 2.35), 0.05), BLACK)
    cab(M, -1.75, -0.35, -0.85, 0.85, 0.97, 3.15, lower=0.35)
    M.add(span(-2.05, -1.75, -0.7, 0.7, 0.95, 1.6), YEL, bevel=0.04)
    M.add(span(-2.4, -2.05, -0.55, 0.55, 0.45, 0.8), BLACK)
    for y in (-0.35, 0.35):
        M.add(prism([(-2.45, 0.78), (-2.25, 0.78), (-2.5, 0.05), (-2.62, 0.12)], y - 0.05, y + 0.05), STEEL)
    blade = ([(3.25 + 0.95 * math.cos(a), 0.7 + 0.95 * math.sin(a)) for a in ang(135, 225, 10)]
             + [(3.25 + 1.07 * math.cos(a), 0.7 + 1.07 * math.sin(a)) for a in ang(225, 135, 10)])
    M.add(prism(blade, -1.77, 1.77), YEL, bevel=0.02)
    M.add(span(2.58, 2.66, -1.77, 1.77, 0.0, 0.1), WORN)
    for s in (1, -1):
        M.add(prism([(2.3, 0.0), (2.75, 0.0), (2.62, 0.5), (2.3, 1.3)], s * 1.77, s * 1.82), YEL)
        M.add(tube((2.35, s * 1.55, 0.45), (-0.2, s * 1.55, 0.5), 0.08), YEL)
        hyd(M, (1.5, s * 0.62, 1.65), (2.4, s * 0.62, 1.2), 0.07)
    return M.finish()


def chassis(M, paint, wheels_x=(2.8, -0.98, -2.26)):
    """Three-axle truck: frame, wheels, conventional cab and hood."""
    xf, xr1, xr2 = wheels_x
    for s in (1, -1):
        M.add(span(-4.25, 3.6, s * 0.36, s * 0.48, 0.72, 1.0), BLACK)
        wheel(M, xf, s * 1.05, 0.53, 0.32, rim=0.55)
        for x in (xr1, xr2):
            for yy in (0.82, 1.1):
                wheel(M, x, s * yy, 0.53, 0.27, rim=0.55)
        M.add(prism(arch(xf, 0.53, 0.6, 0.66, 0, 180, 12), s * 0.72, s * 1.24), paint)
        M.add(span(-2.88, -2.86, s * 0.7, s * 1.25, 0.25, 0.85), RUBBER)
        M.add(span(-4.27, -4.25, s * 0.95, s * 1.15, 0.85, 0.95), RED)
        M.add(cyl(0.28, 0.9, 'x', 24, c=(1.15, s * 0.85, 0.72)), ALU)
        M.add(span(2.72, 2.78, s * 1.36, s * 1.46, 1.95, 2.35), BLACK)
        M.add(tube((2.72, s * 1.15, 2.2), (2.75, s * 1.38, 2.2), 0.015), BLACK)
        M.add(span(3.94, 3.99, s * 0.5, s * 0.6, 1.2, 1.36), LENS)
    M.add(prism([(2.75, 1.0), (3.95, 1.0), (3.98, 1.2), (3.92, 1.72), (3.55, 1.86), (2.75, 1.9)], -0.62, 0.62), paint, bevel=0.06, seg=3)
    M.add(span(3.93, 3.975, -0.48, 0.48, 1.08, 1.7), CHROME)
    M.add(span(3.95, 4.12, -1.22, 1.22, 0.55, 0.86), CHROME, bevel=0.03)
    M.add(prism([(1.72, 0.98), (2.78, 0.98), (2.78, 1.88), (2.66, 2.68), (1.72, 2.74)], -1.15, 1.15), paint, bevel=0.06, seg=3)
    M.add(prism([(2.783, 1.93), (2.8, 1.93), (2.684, 2.6), (2.667, 2.6)], -1.02, 1.02), GLASS)
    for s in (1, -1):
        M.add(span(1.95, 2.6, s * 1.149, s * 1.162, 1.93, 2.55), GLASS)
    M.add(span(1.71, 1.722, -0.6, 0.6, 2.0, 2.5), GLASS)
    M.add(tube((1.62, -1.0, 1.0), (1.62, -1.0, 3.1), 0.07), CHROME)
    M.add(span(1.0, 1.7, -0.33, 0.33, 0.6, 1.0), BLACK)


def dump_truck():
    M = Model('dump_truck')
    chassis(M, CAB_W)
    x0, x1, zb, zt, hw = -4.25, 1.55, 1.1, 2.55, 1.22
    M.add(span(x0, x1, -0.5, 0.5, 1.0, zb), BLACK)
    M.add(span(x0, x1, -hw, hw, zb, zb + 0.08), BED)
    for s in (1, -1):
        M.add(span(x0, x1, s * (hw - 0.06), s * hw, zb, zt), BED)
        M.add(span(x0, x1, s * (hw - 0.03), s * (hw + 0.05), zt - 0.08, zt), BED, bevel=0.015)
        for i in range(6):
            x = x0 + 0.35 + i * (x1 - x0 - 0.7) / 5
            M.add(span(x - 0.04, x + 0.04, s * hw, s * (hw + 0.045), zb, zt - 0.08), BED)
    M.add(span(x1 - 0.06, x1, -hw, hw, zb, zt + 0.25), BED)
    M.add(span(x1, x1 + 0.65, -1.0, 1.0, zt + 0.25, zt + 0.31), BED)
    M.add(span(x0, x0 + 0.07, -hw, hw, zb, zt), BED)
    for z in (1.5, 2.0):
        M.add(span(x0 - 0.04, x0, -hw, hw, z - 0.04, z + 0.04), BED)
    return M.finish()


def water_truck():
    M = Model('water_truck')
    chassis(M, CAB_W)
    ell = [(1.12 * math.cos(a), 2.0 + 0.82 * math.sin(a)) for a in ang(0, 345, 24)]
    M.add(prism(ell, -4.05, 0.95, 'x'), TANK, bevel=0.14, seg=4)
    for x in (-3.2, -1.55, 0.1):
        M.add(prism([(1.15 * math.cos(a), 2.0 + 0.85 * math.sin(a)) for a in ang(0, 345, 24)], x - 0.04, x + 0.04, 'x'), STEEL)
    M.add(span(-4.0, 0.9, -0.5, 0.5, 1.0, 1.25), BLACK)
    M.add(cyl(0.22, 0.1, c=(-1.5, 0, 2.85)), STEEL)
    M.add(span(-3.2, 0.2, -0.25, 0.25, 2.82, 2.86), GALV)
    M.add(tube((-4.18, -1.2, 0.62), (-4.18, 1.2, 0.62), 0.05), STEEL)
    for y in (-1.0, 0.0, 1.0):
        M.add(span(-4.26, -4.18, y - 0.06, y + 0.06, 0.55, 0.62), BLACK)
    rail(M, [(-4.15, 0.55, 0.9), (-4.15, 0.55, 2.8)], 0.02, STEEL)
    rail(M, [(-4.15, 0.85, 0.9), (-4.15, 0.85, 2.8)], 0.02, STEEL)
    for z in (1.2, 1.6, 2.0, 2.4):
        M.add(tube((-4.15, 0.55, z), (-4.15, 0.85, z), 0.015), STEEL)
    return M.finish()


def articulated_hauler():
    M = Model('articulated_hauler')
    for s in (1, -1):
        for x in (3.35, -0.79, -2.68):
            wheel(M, x, s * 1.22, 0.79, 0.62, rim=0.5, rim_mat=YEL, lugs=True)
        M.add(prism(arch(3.35, 0.79, 0.86, 0.92, 0, 180, 14), s * 0.88, s * 1.56), YEL)
        M.add(span(-2.9, -0.55, s * 0.55, s * 0.72, 0.55, 0.95), BLACK)
        M.add(span(4.6, 4.64, s * 0.55, s * 0.75, 1.55, 1.7), LENS)
    M.add(span(2.0, 4.5, -0.6, 0.6, 0.6, 1.05), BLACK)
    M.add(prism([(2.55, 1.0), (4.55, 1.0), (4.62, 1.25), (4.5, 2.05), (2.55, 2.15)], -0.85, 0.85), YEL, bevel=0.07, seg=3)
    M.add(span(4.57, 4.61, -0.45, 0.45, 1.15, 1.9), BLACK)
    cab(M, 2.0, 3.3, -1.0, 1.0, 1.95, 3.55, lower=0.35)
    M.add(span(1.05, 2.0, -0.4, 0.4, 0.55, 1.2), BLACK)
    M.add(span(-3.3, 1.1, -0.5, 0.5, 0.6, 1.4), BLACK)
    M.add(tube((2.3, -0.75, 2.1), (2.3, -0.75, 2.75), 0.06), BLACK)
    side = [(-3.95, 1.45), (1.3, 1.45), (1.72, 3.35), (-4.15, 2.95)]
    for s in (1, -1):
        M.add(prism(side, s * 1.32, s * 1.42), YEL, bevel=0.02)
        M.add(tube((-4.15, s * 1.42, 2.95), (1.72, s * 1.42, 3.35), 0.05), YEL)
    M.add(prism([(-3.95, 1.4), (1.3, 1.4), (1.3, 1.52), (-3.95, 1.52)], -1.32, 1.32), YEL)
    M.add(prism([(-3.95, 1.4), (-3.95, 1.52), (-4.3, 1.95), (-4.32, 1.85)], -1.32, 1.32), YEL)
    M.add(prism([(1.3, 1.4), (1.42, 1.4), (1.86, 3.38), (1.72, 3.38)], -1.42, 1.42), YEL)
    return M.finish()


def motor_grader():
    M = Model('motor_grader')
    for s in (1, -1):
        for x in (4.08, -1.95, -3.29):
            wheel(M, x, s * 1.16, 0.7, 0.45, rim=0.55, rim_mat=YEL, lugs=True)
        M.add(span(-3.55, -1.7, s * 0.78, s * 0.92, 0.45, 1.0), BLACK, bevel=0.03)
        hyd(M, (1.0, s * 0.3, 1.85), (1.05, s * 1.2, 0.85), 0.06)
        M.add(span(-4.18, -4.15, s * 0.6, s * 0.75, 1.3, 1.42), RED)
    M.add(prism(beam([(-0.9, 1.6), (1.2, 1.72), (3.2, 1.62), (3.95, 1.32), (4.3, 1.1)], [0.42, 0.42, 0.4, 0.36, 0.3]), -0.24, 0.24), YEL, bevel=0.04)
    M.add(span(3.95, 4.22, -0.98, 0.98, 0.58, 0.8), YEL, bevel=0.03)
    M.add(span(4.3, 4.55, -0.55, 0.55, 0.65, 1.05), YEL, bevel=0.04)
    M.add(prism([(-4.15, 0.95), (-1.35, 0.95), (-1.35, 2.05), (-3.85, 1.95), (-4.2, 1.55)], -0.88, 0.88), YEL, bevel=0.07, seg=3)
    for i in range(6):
        M.add(span(-3.6 + i * 0.3, -3.45 + i * 0.3, 0.88, 0.89, 1.3, 1.8), BLACK)
    cab(M, -1.45, -0.05, -0.92, 0.92, 1.2, 3.3, lower=0.25)
    M.add(span(-1.9, 0.0, -0.6, 0.6, 0.6, 1.25), BLACK)
    M.add(tube((-2.8, -0.5, 1.98), (-2.8, -0.5, 2.6), 0.055), BLACK)
    M.add(cyl(0.8, 0.07, 'z', 32, c=(1.2, 0, 0.98)), BLACK)
    M.add(prism([(1.0, 0.9), (4.0, 1.12), (4.0, 1.22), (1.0, 1.02)], -0.12, 0.12), BLACK)
    mb = ([(0.45 + 0.42 * math.cos(a), 0.42 + 0.42 * math.sin(a)) for a in ang(125, 235, 9)]
          + [(0.45 + 0.5 * math.cos(a), 0.42 + 0.5 * math.sin(a)) for a in ang(235, 125, 9)])
    place = T((0.95, 0, 0)) @ rot(rz=-28)
    M.add(prism(mb, -1.83, 1.83), BLACK, matrix=place, bevel=0.01)
    M.add(span(0.05, 0.12, -1.83, 1.83, 0.0, 0.1), WORN, matrix=place)
    return M.finish()


def single_drum(name, pads):
    M = Model(name)
    xd, rd, wd = 1.9, 0.76 if pads else 0.82, 2.13
    M.add(cyl(rd, wd, 'y', 40, c=(xd, 0, 0.82)), DRUM_P if pads else DRUM_S, bevel=0.02)
    if pads:
        for i in range(20):
            a = 2 * math.pi * i / 20
            for j in range(7):
                y = -0.9 + 0.3 * j + (0.15 if i % 2 else 0)
                if abs(y) < 1.0:
                    M.add(box(0.11, 0.1, 0.12), DRUM_P, matrix=T((xd + (rd + 0.05) * math.cos(a), y, 0.82 + (rd + 0.05) * math.sin(a))) @ Matrix.Rotation(-(a + math.pi / 2), 4, 'Y'))
    for s in (1, -1):
        M.add(prism([(1.0, 0.55), (2.6, 0.55), (2.78, 1.1), (2.45, 1.75), (1.2, 1.75), (0.95, 1.2)], s * 1.1, s * 1.22), YEL, bevel=0.03)
        M.add(cyl(0.33, 0.06, 'y', 24, c=(xd, s * 1.25, 0.82)), BLACK)
        wheel(M, -1.34, s * 1.0, 0.79, 0.6, rim=0.5, rim_mat=YEL, lugs=True)
        M.add(prism(arch(-1.34, 0.79, 0.86, 0.92, 0, 180, 12), s * 0.72, s * 1.32), YEL)
        for x in (-0.95, 0.15):
            M.add(span(x, x + 0.08, s * 0.78, s * 0.86, 1.8, 3.12), BLACK)
    M.add(span(1.1, 2.6, -1.22, 1.22, 1.65, 1.82), YEL, bevel=0.03)
    M.add(span(2.72, 2.8, -1.05, 1.05, 0.42, 0.56), STEEL)
    M.add(span(0.45, 1.1, -0.35, 0.35, 0.8, 1.3), BLACK)
    M.add(prism([(-2.45, 0.85), (-0.25, 0.85), (0.35, 1.15), (0.3, 1.5), (-0.6, 1.72), (-2.35, 1.85), (-2.55, 1.4)], -0.8, 0.8), YEL, bevel=0.07, seg=3)
    M.add(span(-1.0, 0.25, -0.8, 0.8, 1.72, 1.8), BLACK)
    M.add(span(-0.75, -0.35, -0.25, 0.25, 1.8, 2.25), BLACK, bevel=0.04)
    M.add(tube((0.12, 0, 1.8), (0.0, 0, 2.25), 0.03), BLACK)
    M.add(cyl(0.18, 0.03, c=(0.0, 0, 2.27)), BLACK)
    M.add(span(-1.1, 0.35, -0.95, 0.95, 3.12, 3.26), YEL, bevel=0.03)
    M.add(cyl(0.055, 0.1, c=(-0.9, 0.75, 3.31)), AMBER)
    M.add(tube((-2.2, -0.5, 1.85), (-2.2, -0.5, 2.6), 0.05), BLACK)
    return M.finish()


def tandem_roller():
    M = Model('tandem_roller')
    for x in (1.28, -1.28):
        M.add(cyl(0.64, 1.65, 'y', 40, c=(x, 0, 0.64)), DRUM_S, bevel=0.015)
        for s in (1, -1):
            M.add(prism([(x - 0.75, 0.45), (x + 0.75, 0.45), (x + 0.85, 0.85), (x + 0.6, 1.35), (x - 0.6, 1.35), (x - 0.85, 0.85)], s * 0.84, s * 0.92), YEL, bevel=0.02)
        M.add(tube((x + 0.8 * (1 if x > 0 else -1), -0.85, 1.0), (x + 0.8 * (1 if x > 0 else -1), 0.85, 1.0), 0.025), STEEL)
    M.add(prism([(-2.05, 1.0), (2.05, 1.0), (2.1, 1.2), (1.9, 1.45), (-1.9, 1.45), (-2.1, 1.2)], -0.92, 0.92), YEL, bevel=0.06)
    M.add(span(-0.65, 0.65, -0.75, 0.75, 0.55, 1.05), YEL)
    for x0 in (-1.9, 0.8):
        M.add(span(x0, x0 + 1.1, -0.85, 0.85, 1.45, 1.7), YEL, bevel=0.05)
    M.add(span(-0.75, 0.75, -0.85, 0.85, 1.45, 1.5), BLACK)
    M.add(span(-0.25, 0.2, -0.25, 0.25, 1.5, 1.95), BLACK, bevel=0.04)
    M.add(tube((0.5, 0, 1.5), (0.4, 0, 1.95), 0.03), BLACK)
    M.add(cyl(0.17, 0.03, c=(0.4, 0, 1.97)), BLACK)
    for s in (1, -1):
        for x in (-0.6, 0.6):
            M.add(span(x - 0.04, x + 0.04, s * 0.74, s * 0.82, 1.5, 2.85), BLACK)
    M.add(span(-0.85, 0.85, -0.95, 0.95, 2.85, 2.98), YEL, bevel=0.03)
    M.add(cyl(0.055, 0.1, c=(-0.6, 0.75, 3.03)), AMBER)
    return M.finish()


def asphalt_paver():
    M = Model('asphalt_paver')
    for s in (1, -1):
        track(M, -1.7, 1.65, s * 1.08, 0.42, 0.7)
        M.add(prism([(s * 0.88, 0.58), (s * 0.94, 0.58), (s * 1.58, 1.22), (s * 1.52, 1.25)], 1.35, 3.0, 'x'), YEL)
        for x in (1.35, 2.95):
            M.add(prism([(s * 0.9, 0.6), (s * 1.55, 1.22), (s * 0.9, 1.22)], x, x + 0.05, 'x'), YEL)
        M.add(cyl(0.14, 0.35, 'y', 16, c=(3.12, s * 0.7, 0.45)), BLACK)
        M.add(span(-1.55, -1.25, s * 0.95, s * 1.3, 1.92, 2.35), BLACK, bevel=0.03)
        M.add(span(-1.8, -1.4, s * 0.45, s * 0.85, 1.92, 2.3), BLACK, bevel=0.04)
        for x in (-2.15, -0.75):
            M.add(tube((x, s * 1.25, 1.92), (x, s * 1.25, 3.25), 0.035), BLACK)
        M.add(span(-2.7, -1.6, s * 1.98, s * 2.03, 0.0, 0.55), STEEL)
    M.add(span(-1.6, 1.4, -0.85, 0.85, 0.35, 0.75), BLACK)
    M.add(prism([(-1.75, 0.75), (1.35, 0.75), (1.35, 1.6), (0.9, 1.85), (-1.5, 1.85), (-1.75, 1.6)], -1.05, 1.05), YEL, bevel=0.07, seg=3)
    M.add(span(1.35, 3.0, -0.9, 0.9, 0.55, 0.65), STEEL)
    M.add(span(2.95, 3.02, -0.9, 0.9, 0.55, 0.85), STEEL)
    M.add(span(-2.0, -0.9, -1.35, 1.35, 1.85, 1.92), BLACK)
    M.add(span(-2.45, -0.45, -1.45, 1.45, 3.25, 3.35), YEL, bevel=0.03)
    M.add(span(-2.65, -1.95, -1.98, 1.98, 0.05, 0.6), YEL, bevel=0.03)
    M.add(span(-2.6, -2.0, -1.9, 1.9, 0.6, 0.72), BLACK)
    M.add(span(-2.95, -2.65, -1.9, 1.9, 0.38, 0.43), GALV)
    rail(M, [(-2.93, -1.85, 0.43), (-2.93, -1.85, 1.2), (-2.93, 1.85, 1.2), (-2.93, 1.85, 0.43)], 0.02, YEL)
    M.add(cyl(0.17, 3.4, 'y', 16, c=(-1.82, 0, 0.22)), STEEL)
    M.add(tube((0.6, 0.7, 1.85), (0.6, 0.7, 2.6), 0.06), BLACK)
    M.add(cyl(0.055, 0.1, c=(-0.6, 1.3, 3.4)), AMBER)
    return M.finish()


def wheel_loader():
    M = Model('wheel_loader')
    for s in (1, -1):
        for x in (1.71, -1.71):
            wheel(M, x, s * 1.19, 0.85, 0.6, rim=0.5, rim_mat=YEL, lugs=True)
            M.add(prism(arch(x, 0.85, 0.93, 0.98, 10, 170, 12), s * 0.85, s * 1.52), YEL)
        M.add(prism(beam([(0.75, 2.05), (1.8, 1.85), (2.75, 1.2), (3.2, 0.75)], [0.3, 0.32, 0.3, 0.24]), s * 0.72, s * 0.86), YEL, bevel=0.03)
        hyd(M, (0.9, s * 0.6, 1.0), (1.9, s * 0.62, 1.75), 0.08)
        M.add(prism([(4.32, 0.02), (3.5, 0.05), (3.18, 0.35), (3.13, 0.9), (3.28, 1.3), (3.66, 1.44), (3.75, 1.2)], s * 1.47, s * 1.53), YEL)
    M.add(prism([(-3.3, 0.85), (-0.55, 0.85), (-0.55, 2.0), (-2.9, 1.95), (-3.3, 1.6)], -0.82, 0.82), YEL, bevel=0.07, seg=3)
    M.add(span(-3.45, -3.2, -1.0, 1.0, 0.6, 1.5), YEL, bevel=0.05)
    M.add(span(-3.47, -3.44, -0.6, 0.6, 0.9, 1.4), BLACK)
    M.add(span(-0.6, 0.7, -0.55, 0.55, 0.55, 1.15), BLACK)
    M.add(span(0.6, 2.3, -0.6, 0.6, 0.75, 1.35), YEL, bevel=0.05)
    cab(M, -0.8, 0.5, -0.85, 0.85, 1.35, 3.35)
    M.add(tube((2.2, -0.72, 1.55), (2.2, 0.72, 1.55), 0.09), YEL)
    hyd(M, (1.1, 0, 1.55), (2.35, 0, 1.85), 0.08)
    M.add(prism(beam([(2.3, 1.9), (2.75, 1.65), (3.3, 1.35)], [0.16, 0.18, 0.14]), -0.1, 0.1), YEL)
    M.add(prism(beam([(4.3, 0.04), (3.5, 0.08), (3.2, 0.35), (3.15, 0.9), (3.3, 1.3), (3.65, 1.42)], [0.05] * 6), -1.5, 1.5), YEL, bevel=0.01)
    M.add(span(4.1, 4.38, -1.5, 1.5, 0.0, 0.04), WORN)
    M.add(tube((-2.5, -0.5, 1.95), (-2.5, -0.5, 2.55), 0.055), BLACK)
    return M.finish()


def light_tower():
    M = Model('light_tower')
    for s in (1, -1):
        wheel(M, -0.3, s * 0.8, 0.33, 0.2, rim=0.55)
        M.add(prism(arch(-0.3, 0.33, 0.38, 0.42, 0, 180, 10), s * 0.68, s * 0.92), BLACK)
        for x in (-1.0, 1.15):
            M.add(tube((x, s * 0.65, 0.7), (x, s * 1.1, 0.02), 0.035), YEL)
    M.add(span(-1.05, 1.2, -0.68, 0.68, 0.45, 1.3), WHITE, bevel=0.04)
    rail(M, [(1.2, 0.4, 0.55), (2.1, 0.0, 0.5), (1.2, -0.4, 0.55)], 0.04, BLACK)
    M.add(tube((2.0, 0, 0.5), (2.0, 0, 0.05), 0.04), BLACK)
    M.add(span(-0.12, 0.12, -0.12, 0.12, 1.3, 2.0), STEEL)
    M.add(tube((0, 0, 2.0), (0, 0, 7.0), 0.06, 10), STEEL)
    M.add(span(-0.06, 0.06, -0.95, 0.95, 6.95, 7.05), STEEL)
    for y in (-0.72, -0.24, 0.24, 0.72):
        M.add(span(-0.1, 0.12, y - 0.2, y + 0.2, 6.6, 6.93), BLACK, bevel=0.02)
        M.add(span(0.12, 0.13, y - 0.17, y + 0.17, 6.63, 6.9), LENS)
    return M.finish()


def pickup():
    M = Model('pickup')
    W, bz, ra, r = 0.98, 0.38, 0.46, 0.4
    wx = (-1.46, 1.71)
    top = [(2.93, 0.62), (2.92, 1.0), (2.75, 1.13), (1.5, 1.22), (-0.8, 1.25), (-0.8, 0.9), (-2.87, 0.9)]
    M.add(prism(side_profile(-2.87, 2.93, bz, [(x, r) for x in wx], ra, top), -W, W), PAINT_P, bevel=0.07, seg=4)
    M.add(prism([(1.52, 1.18), (0.85, 1.82), (-0.45, 1.86), (-0.72, 1.82), (-0.75, 1.18)], -0.88, 0.88), GLASS, bevel=0.05)
    M.add(prism(beam([(0.87, 1.81), (-0.45, 1.85), (-0.73, 1.8)], [0.05] * 3), -0.886, 0.886), PAINT_P, bevel=0.015)
    for s in (1, -1):
        M.add(tube((1.5, s * 0.87, 1.2), (0.86, s * 0.86, 1.8), 0.035), PAINT_P)
        M.add(span(0.05, 0.13, s * 0.88, s * 0.89, 1.2, 1.82), TRIM)
        M.add(span(-2.87, -0.8, s * (W - 0.07), s * W, 0.9, 1.25), PAINT_P, bevel=0.02)
        for x in wx:
            wheel(M, x, s * (W - 0.15), r, 0.27, rim=0.6)
        M.add(span(2.9, 2.94, s * 0.6, s * 0.88, 0.85, 0.98), LENS)
        M.add(span(-2.9, -2.86, s * 0.82, s * 0.96, 0.95, 1.2), RED)
        M.add(span(0.95, 1.08, s * W, s * (W + 0.22), 1.12, 1.35), BLACK)
    M.add(span(-2.87, -2.8, -W, W, 0.9, 1.25), PAINT_P, bevel=0.02)
    M.add(span(-2.8, -0.85, -W + 0.07, W - 0.07, 0.9, 0.91), TRIM)
    M.add(span(2.92, 2.96, -0.55, 0.55, 0.62, 0.95), CHROME)
    M.add(span(2.88, 3.02, -W + 0.02, W - 0.02, 0.42, 0.62), CHROME, bevel=0.03)
    M.add(span(-2.97, -2.85, -W + 0.02, W - 0.02, 0.45, 0.6), CHROME, bevel=0.03)
    M.add(span(-2.88, -2.87, -0.18, 0.18, 0.65, 0.8), PLATE)
    M.add(span(-0.2, 0.1, -0.65, 0.65, 1.86, 1.94), AMBER, bevel=0.015)
    return M.finish()


# ---- traffic control devices ---------------------------------------------------------------------------------------
def barrier():
    """F-shape concrete barrier, 32 in tall, 12.5 ft segment (scaled along X to each run)."""
    M = Model('barrier')
    f = [(-0.305, 0), (0.305, 0), (0.305, 0.076), (0.18, 0.254), (0.12, 0.813), (-0.12, 0.813), (-0.18, 0.254), (-0.305, 0.076)]
    M.add(prism(f, -1.875, 1.875, 'x'), CONCRETE, bevel=0.012)
    for x in (-0.95, 0.95):
        for s in (1, -1):
            M.add(span(x - 0.2, x + 0.2, s * 0.3, s * 0.309, 0.0, 0.08), TRIM)
    for x in (-1.86, 1.86):
        M.add(span(x - 0.03, x + 0.03, -0.1, 0.1, 0.6, 0.7), STEEL)
    M.add(span(-0.03, 0.03, -0.05, 0.05, 0.813, 0.9), BLACK)
    for s in (1, -1):
        M.add(span(-0.035, 0.035, s * 0.05, s * 0.055, 0.83, 0.89), REFL_Y if s > 0 else REFL)
    return M.finish()


def drum():
    """Channelizing drum: orange with white retroreflective bands, rubber ballast ring."""
    M = Model('drum')
    def rad(h):
        return 0.27 - 0.03 * (h - 0.04) / 0.92
    M.add(lathe([(0, 0.04), (0.27, 0.04), (0.265, 0.2), (0.258, 0.5), (0.25, 0.8), (0.243, 0.96), (0.2, 0.99), (0.07, 1.0), (0.07, 1.04), (0, 1.04)], 32), ORANGE)
    for h0, h1 in ((0.34, 0.49), (0.62, 0.77)):
        M.add(lathe([(rad(h0), h0), (rad(h0) + 0.006, h0), (rad(h1) + 0.006, h1), (rad(h1), h1)], 32, closed=True), REFL)
    M.add(lathe([(0.2, 0.0), (0.43, 0.0), (0.44, 0.035), (0.43, 0.07), (0.2, 0.07)], 32, closed=True), RUBBER)
    return M.finish()


def crash_cushion():
    """Redirective crash cushion: steel diaphragms, yellow cartridges, galvanized fender panels, nose with marker."""
    M = Model('crash_cushion')
    x0, x1, hw = -3.35, 2.8, 0.38
    M.add(span(x0, x1, -0.2, 0.2, 0.0, 0.08), STEEL)
    M.add(span(x0 - 0.25, x0, -0.42, 0.42, 0.0, 0.86), STEEL, bevel=0.02)
    bays = 8
    step = (x1 - x0) / bays
    zs = [0.15 + 0.69 * i / 15 for i in range(16)]
    for i in range(bays):
        xa = x0 + i * step
        M.add(span(xa, xa + 0.05, -hw - 0.03, hw + 0.03, 0.06, 0.86), STEEL)
        M.add(span(xa + 0.07, xa + step - 0.03, -hw + 0.04, hw - 0.04, 0.1, 0.8), CC_YEL, bevel=0.03)
        for s in (1, -1):
            o = hw + 0.03 + 0.008 * (i % 2)
            outer = [(s * (o + 0.03 * (0.5 + 0.5 * math.cos(2 * math.pi * (z - 0.15) / 0.23))), z) for z in zs]
            inner = [(y - s * 0.006, z) for y, z in outer[::-1]]
            M.add(prism(outer + inner, xa - 0.02, xa + step + 0.1, 'x'), GALV)
    nose = [(x1, hw + 0.03), (x1 + 0.2, hw), (x1 + 0.32, 0.2), (x1 + 0.35, 0), (x1 + 0.32, -0.2), (x1 + 0.2, -hw), (x1, -hw - 0.03)]
    M.add(prism(nose, 0.06, 0.86, 'z'), CC_YEL, bevel=0.02)
    M.add(span(x1 + 0.36, x1 + 0.38, -0.23, 0.23, 0.25, 0.75), CC_YEL)
    for y in (-0.15, -0.05, 0.05, 0.15):
        M.add(box(0.012, 0.06, 0.22), BLACK, matrix=T((x1 + 0.385, y, 0.5)) @ rot(rx=45))
    return M.finish()


def arrow_board():
    """Trailer-mounted arrow board in caution (bar) mode, with solar panel."""
    M = Model('arrow_board')
    for s in (1, -1):
        wheel(M, -0.15, s * 0.8, 0.3, 0.18, rim=0.55)
        M.add(prism(arch(-0.15, 0.3, 0.35, 0.39, 0, 180, 10), s * 0.68, s * 0.9), BLACK)
        M.add(tube((-0.6, s * 0.6, 0.4), (-0.6, s * 0.95, 0.02), 0.03), YEL)
    M.add(span(-0.75, 0.6, -0.68, 0.68, 0.35, 0.85), WHITE, bevel=0.03)
    rail(M, [(-0.75, 0.4, 0.45), (-1.8, 0.0, 0.42), (-0.75, -0.4, 0.45)], 0.04, BLACK)
    M.add(tube((-1.7, 0, 0.42), (-1.7, 0, 0.05), 0.035), BLACK)
    M.add(span(-0.7, 0.3, -0.6, 0.6, 0.86, 0.9), STEEL)
    M.add(box(0.9, 1.15, 0.03), SOLAR, matrix=T((-0.25, 0, 1.0)) @ rot(ry=-20))
    M.add(span(0.42, 0.52, -0.05, 0.05, 0.85, 1.65), STEEL)
    M.add(span(0.52, 0.64, -1.22, 1.22, 1.6, 2.82), BLACK, bevel=0.01)
    for i in range(9):
        M.add(cyl(0.075, 0.05, 'x', 16, c=(0.665, -1.0 + 0.25 * i, 2.21)), AMBER)
    for y, z in ((-0.75, 0.25), (-0.5, 0.5), (-0.75, -0.25), (-0.5, -0.5), (0.75, 0.25), (0.5, 0.5), (0.75, -0.25), (0.5, -0.5)):
        M.add(cyl(0.075, 0.05, 'x', 16, c=(0.665, y, 2.21 + z)), LAMP_OFF)
    return M.finish()


# ---- traffic -------------------------------------------------------------------------------------------------------
PAINT = ['#e9eaec', '#c9ccd0', '#8b9097', '#1c1e22', '#2b2f36', '#7c1d1f', '#21406b', '#d9d4c7', '#4a5a4c']


def paint(k):
    metallic = k in (1, 2, 4)
    return mat('paint_%d' % k, PAINT[k], 0.28, 0.6 if metallic else 0.1, coat=1)


def passenger(kind):
    """Sedan (car) or SUV, front at +X, painted with the placeholder material."""
    M = Model(kind)
    if kind == 'car':
        x0, x1, W, bz, ra, r, wx = -2.33, 2.37, 0.9, 0.22, 0.38, 0.32, (-1.42, 1.5)
        top = [(2.37, 0.48), (2.36, 0.68), (2.2, 0.8), (1.1, 0.93), (-1.85, 0.99), (-2.28, 0.93), (-2.33, 0.62)]
        gh, ghw = [(1.12, 0.9), (0.2, 1.39), (-1.0, 1.43), (-1.62, 1.28), (-1.9, 0.95)], 0.79
        roof = [(0.22, 1.385), (-1.0, 1.425), (-1.6, 1.28)]
        cp = [(-1.02, 1.42), (-1.62, 1.285), (-1.9, 0.97), (-1.42, 0.97), (-1.2, 1.35)]
    else:
        x0, x1, W, bz, ra, r, wx = -2.37, 2.38, 0.95, 0.28, 0.43, 0.37, (-1.45, 1.5)
        top = [(2.38, 0.55), (2.37, 0.85), (2.2, 0.98), (1.25, 1.08), (-2.3, 1.12), (-2.37, 0.95)]
        gh, ghw = [(1.27, 1.06), (0.45, 1.7), (-2.12, 1.72), (-2.3, 1.12)], 0.85
        roof = [(0.47, 1.695), (-2.12, 1.715), (-2.27, 1.2)]
        cp = [(-1.75, 1.72), (-2.12, 1.72), (-2.3, 1.12), (-1.95, 1.12)]
    M.add(prism(side_profile(x0, x1, bz, [(x, r) for x in wx], ra, top), -W, W), PAINT_P, bevel=0.09, seg=4)
    M.add(prism(gh, -ghw, ghw), GLASS, bevel=0.06, seg=3)
    M.add(prism(beam(roof, [0.05] * len(roof)), -ghw - 0.006, ghw + 0.006), PAINT_P, bevel=0.02)
    for s in (1, -1):
        M.add(tube((gh[0][0] - 0.02, s * (ghw - 0.01), gh[0][1] + 0.03), (roof[0][0], s * (ghw - 0.02), roof[0][1]), 0.035), PAINT_P)
        M.add(prism(cp, s * ghw, s * (ghw + 0.008)), PAINT_P)
        bx = -0.35 if kind == 'car' else -0.55
        M.add(span(bx, bx + 0.08, s * ghw, s * (ghw + 0.008), top[3][1], roof[1][1] - 0.02), TRIM)
        for x in wx:
            wheel(M, x, s * (W - 0.12), r, 0.22 if kind == 'car' else 0.25, rim=0.62)
        M.add(span(x1 - 0.05, x1 + 0.005, s * 0.52, s * 0.8, top[1][1] - 0.1, top[1][1] - 0.01), LENS)
        M.add(span(x0 - 0.005, x0 + 0.04, s * 0.55, s * 0.85, top[-1][1] + 0.12, top[-1][1] + 0.24), RED)
        M.add(span(gh[0][0] - 0.15, gh[0][0] - 0.05, s * W, s * (W + 0.13), top[3][1], top[3][1] + 0.1), PAINT_P)
        M.add(span(wx[0] + ra, wx[1] - ra, s * W, s * (W + 0.004), bz, bz + 0.09), TRIM)
        if kind == 'suv':
            M.add(tube((0.2, s * 0.7, 1.75), (-1.95, s * 0.7, 1.77), 0.018), TRIM)
    M.add(span(x1 - 0.02, x1 + 0.005, -0.45, 0.45, bz + 0.14, bz + 0.3), TRIM)
    M.add(span(x1 - 0.1, x1 + 0.01, -W + 0.06, W - 0.06, bz, bz + 0.12), TRIM)
    M.add(span(x0 - 0.01, x0 + 0.1, -W + 0.06, W - 0.06, bz, bz + 0.12), TRIM)
    M.add(span(x0 - 0.008, x0, -0.26, 0.26, bz + 0.2, bz + 0.33), PLATE)
    return M.finish()


def tractor_trailer():
    """Sleeper tractor and 53 ft van trailer, 70 ft overall; tractor painted with the placeholder."""
    M = Model('truck')
    for s in (1, -1):
        for x in (-9.14, -7.92, 5.18, 6.4):
            for yy in (0.8, 1.07):
                wheel(M, x, s * yy, 0.52, 0.27, rim=0.55)
        wheel(M, 9.9, s * 1.03, 0.52, 0.3, rim=0.55)
        M.add(prism(arch(9.9, 0.52, 0.58, 0.64, 0, 180, 12), s * 0.72, s * 1.25), PAINT_P)
        M.add(span(4.2, 11.0, s * 0.38, s * 0.5, 0.7, 1.0), BLACK)
        M.add(cyl(0.32, 1.2, 'x', 24, c=(7.6, s * 1.05, 0.72)), CHROME)
        M.add(tube((6.42, s * 1.12, 1.0), (6.42, s * 1.12, 4.25), 0.07), CHROME)
        M.add(span(9.3, 9.36, s * 1.4, s * 1.5, 2.0, 2.5), BLACK)
        M.add(tube((9.3, s * 1.25, 2.25), (9.33, s * 1.42, 2.25), 0.015), BLACK)
        M.add(span(8.35, 9.2, s * 1.249, s * 1.262, 2.0, 2.7), GLASS)
        M.add(span(11.02, 11.06, s * 0.6, s * 0.95, 1.2, 1.35), LENS)
        M.add(span(-10.4, -10.37, s * 0.9, s * 1.2, 1.15, 1.3), RED)
        M.add(tube((4.8, s * 0.95, 1.1), (4.8, s * 0.95, 0.12), 0.05), STEEL)
        M.add(span(-9.6, -7.5, s * 0.6, s * 0.75, 0.55, 1.1), BLACK)
        M.add(span(-7.0, 3.5, s * 1.27, s * 1.29, 0.45, 1.05), BLACK)
    M.add(span(-10.36, 6.7, -1.28, 1.28, 1.1, 4.05), WHITE, bevel=0.03)
    for x in list(range(-10, 7, 1)):
        for s in (1, -1):
            M.add(span(x - 0.02, x + 0.02, s * 1.28, s * 1.29, 1.1, 4.05), ALU)
    M.add(span(-10.37, -10.36, -0.01, 0.01, 1.15, 4.0), TRIM)
    M.add(span(-10.45, -10.3, -1.2, 1.2, 0.45, 0.6), STEEL)
    M.add(span(-10.36, 6.7, -1.28, 1.28, 1.0, 1.1), ALU)
    M.add(prism([(9.35, 1.05), (10.95, 1.0), (11.05, 1.35), (10.85, 1.75), (9.45, 1.95)], -1.05, 1.05), PAINT_P, bevel=0.08, seg=3)
    M.add(span(11.0, 11.07, -0.6, 0.6, 1.0, 1.68), CHROME)
    M.add(span(11.0, 11.2, -1.25, 1.25, 0.5, 0.85), CHROME, bevel=0.04)
    M.add(prism([(6.5, 1.05), (9.45, 1.05), (9.45, 1.95), (9.12, 2.95), (8.4, 3.25), (7.6, 3.85), (6.5, 3.95)], -1.25, 1.25), PAINT_P, bevel=0.08, seg=3)
    M.add(prism([(9.455, 2.0), (9.475, 2.0), (9.155, 2.9), (9.135, 2.9)], -1.1, 1.1), GLASS)
    return M.finish()


# ---- crews ---------------------------------------------------------------------------------------------------------
# joint positions in meters, facing +X (+Y is the worker's left). Upper body: pelvis pivot and forward lean.
POSES = {
    'stand': dict(pelvis=(0, 0, 0.95), lean=0, legs=[((0.02, 0.105, 0.5), (0.0, 0.11, 0.09)), ((0.02, -0.105, 0.5), (0.0, -0.11, 0.09))],
                  arms=[((-0.01, 0.25, 1.15), (0.03, 0.27, 0.88)), ((-0.01, -0.25, 1.15), (0.03, -0.27, 0.88))]),
    'walk': dict(pelvis=(0, 0, 0.94), lean=4, legs=[((0.16, 0.1, 0.52), (0.22, 0.1, 0.1)), ((-0.06, -0.1, 0.5), (-0.24, -0.1, 0.13))],
                 arms=[((-0.1, 0.23, 1.16), (-0.13, 0.25, 0.9)), ((0.1, -0.23, 1.16), (0.24, -0.25, 0.94))]),
    'point': dict(pelvis=(0, 0, 0.95), lean=0, legs=[((0.02, 0.11, 0.5), (0.02, 0.13, 0.09)), ((0.0, -0.11, 0.5), (-0.03, -0.13, 0.09))],
                  arms=[((-0.01, 0.25, 1.15), (0.03, 0.27, 0.88)), ((0.26, -0.24, 1.44), (0.53, -0.28, 1.47))]),
    'shovel': dict(pelvis=(-0.05, 0, 0.9), lean=35, legs=[((0.14, 0.12, 0.5), (0.08, 0.13, 0.09)), ((0.05, -0.12, 0.49), (-0.1, -0.13, 0.09))],
                   arms=[((0.24, 0.26, 1.05), (0.42, 0.05, 0.98)), ((0.45, -0.25, 1.06), (0.58, -0.03, 0.75))],
                   tool='shovel'),
    'grade_check': dict(pelvis=(0, 0, 0.95), lean=6, legs=[((0.02, 0.11, 0.5), (0.0, 0.12, 0.09)), ((0.03, -0.11, 0.5), (0.04, -0.12, 0.09))],
                        arms=[((0.1, 0.3, 1.12), (0.24, 0.3, 1.25)), ((0.12, -0.22, 1.08), (0.3, -0.06, 1.17))], tool='rod'),
}


def worker(pose):
    p = POSES[pose]
    M = Model('worker_' + pose)
    piv = Vector(p['pelvis'])
    U = T(piv) @ Matrix.Rotation(R(p['lean']), 4, 'Y')
    S = Matrix.Diagonal((0.68, 1.12, 1, 1))
    up = lambda x, y, z: U @ Vector((x, y, z))  # noqa: E731

    def chain(pts):
        bm = bmesh.new()
        sk = bm.verts.layers.skin.verify()
        vs = []
        for co, r in pts:
            v = bm.verts.new(co)
            v[sk].radius = (r, r)
            vs.append(v)
        for a, b in zip(vs, vs[1:]):
            bm.edges.new((a, b))
        vs[0][sk].use_root = True
        return bm
    M.add(chain([((0, 0, 0.04), 0.17), ((0, 0, 0.2), 0.175), ((0, 0, 0.34), 0.2), ((0, 0, 0.45), 0.18), ((0, 0, 0.53), 0.08)]), SHIRT_P, matrix=U @ S, skin=True, subsurf=2)
    stripe = lambda c: REFL if 0.11 < c.z < 0.15 or 0.26 < c.z < 0.3 else VEST_P  # noqa: E731
    M.add(chain([((0, 0, 0.04), 0.185), ((0, 0, 0.2), 0.19), ((0, 0, 0.34), 0.213), ((0, 0, 0.44), 0.19)]), VEST_P, matrix=U @ S, skin=True, subsurf=2, mat_fn=stripe)
    M.add(chain([((0, 0.1, -0.04), 0.15), ((0, 0, 0.03), 0.17), ((0, -0.1, -0.04), 0.15)]), PANTS, matrix=U @ Matrix.Diagonal((0.85, 1, 1, 1)), skin=True, subsurf=2)
    M.add(tube((0, 0, 0.5), (0.012, 0, 0.6), 0.055), SKIN_P, matrix=U)
    M.add(sphere(0.1, (0.015, 0, 0.67), (1.0, 0.85, 1.15)), SKIN_P, matrix=U, subsurf=1)
    M.add(sphere(0.02, (0.115, 0, 0.66), (1, 0.8, 1.2), 8), SKIN_P, matrix=U)
    M.add(sphere(0.13, (0.02, 0, 0.715), (1.12, 0.97, 0.88), 20, half=True), HAT_P, matrix=U, subsurf=1)
    M.add(cyl(0.135, 0.012, 'z', 24, c=(0, 0, 0)), HAT_P, matrix=U @ T((0.045, 0, 0.72)) @ Matrix.Diagonal((1.2, 1.0, 1, 1)))
    for k, s in enumerate((1, -1)):
        hip = up(0, s * 0.1, -0.03)
        knee, ankle = (Vector(v) for v in p['legs'][k])
        M.add(chain([(hip, 0.115), (knee, 0.085), (ankle, 0.066)]), PANTS, skin=True, subsurf=2)
        M.add(span(-0.08, 0.2, -0.055, 0.055, -0.07, 0.05), BOOTS, matrix=T(ankle), bevel=0.03)
        sh = up(0, s * 0.2, 0.47)
        el, wr = (Vector(v) for v in p['arms'][k])
        M.add(chain([(sh, 0.078), (el, 0.062), (wr, 0.05)]), SHIRT_P, skin=True, subsurf=2)
        d = (wr - el).normalized()
        q = Vector((0, 0, 1)).rotation_difference(d).to_matrix().to_4x4()
        M.add(sphere(0.045, (0, 0, 0), (0.85, 0.65, 1.3), 12), GLOVES, matrix=T(wr + d * 0.06) @ q)
    if p.get('tool') == 'shovel':
        a, b = Vector(p['arms'][0][1]), Vector(p['arms'][1][1])
        d = (b - a).normalized()
        top, end = a - d * 0.15, a + d * ((a.z - 0.12) / -d.z)
        M.add(tube(top, end, 0.017, 8), WOOD)
        q = Vector((1, 0, 0)).rotation_difference(d).to_matrix().to_4x4()
        M.add(box(0.3, 0.23, 0.015), STEEL, matrix=T(end + d * 0.13) @ q, bevel=0.005)
    elif p.get('tool') == 'rod':
        x, y = p['arms'][0][1][0] + 0.02, p['arms'][0][1][1]
        M.add(cyl(0.02, 2.4, 'z', 10, c=(x, y, 1.2)), REFL_Y)
        for z in (0.3, 0.8, 1.3, 1.8, 2.3):
            M.add(cyl(0.021, 0.1, 'z', 10, c=(x, y, z)), BLACK)
        M.add(box(0.03, 0.24, 0.32), WHITE, matrix=T((0.36, -0.1, 1.22)) @ rot(ry=-35))
    return M.finish()


# ---- build ---------------------------------------------------------------------------------------------------------
BUILDERS = [
    ('barrier', barrier), ('drum', drum), ('crash_cushion', crash_cushion), ('arrow_board', arrow_board),
    ('excavator', excavator), ('dozer', dozer), ('dump_truck', dump_truck), ('water_truck', water_truck),
    ('articulated_hauler', articulated_hauler), ('motor_grader', motor_grader),
    ('padfoot_roller', lambda: single_drum('padfoot_roller', True)), ('smooth_roller', lambda: single_drum('smooth_roller', False)),
    ('tandem_roller', tandem_roller), ('asphalt_paver', asphalt_paver), ('wheel_loader', wheel_loader),
    ('light_tower', light_tower), ('pickup', pickup),
]
VESTS = {'orange': mat('vest_orange', '#ff5a00', 0.6), 'lime': mat('vest_lime', '#cdee12', 0.6)}
HATS = {'white': mat('hat_white', '#f4f4f0', 0.3), 'yellow': mat('hat_yellow', '#f6d21a', 0.3)}
SKINS = [mat('skin_%d' % i, c, 0.55) for i, c in enumerate(['#c58c66', '#8a5a3c', '#e2b48f', '#5c3a26', '#a8714f'])]
SHIRTS = [mat('shirt_%d' % i, c, 0.85) for i, c in enumerate(['#5d6b7a', '#7a6a58', '#e4e2dc', '#3f4b40', '#8a8f96'])]


def want(name):
    return ONLY is None or any(name.startswith(o) for o in ONLY)


def build_all():
    made = []
    for name, fn in BUILDERS:
        if want(name):
            made.append(fn())
            print('[library] %s' % name)
    PAINT_WHITE = mat('paint_trailer', '#ececea', 0.35, coat=0.6)
    for kind, count in (('car', 9), ('suv', 9), ('truck', 3)):
        if not want(kind):
            continue
        base = passenger(kind) if kind != 'truck' else tractor_trailer()
        for k in range(count):
            swaps = {PAINT_P: paint([5, 6, 0][k] if kind == 'truck' else k)}
            if kind == 'truck':
                swaps[WHITE] = [PAINT_WHITE, mat('paint_trailer_1', '#c9ccd0', 0.3, 0.6, coat=0.6), mat('paint_trailer_2', '#e9eaec', 0.35, coat=0.6)][k]
            made.append(variant(base, '%s_%d' % (kind, k), swaps))
        bpy.data.objects.remove(base)
        print('[library] %s x%d' % (kind, count))
    for pi, pose in enumerate(POSES):
        if not (want('worker') or want('worker_' + pose)):
            continue
        base = worker(pose)
        for vi, vest in enumerate(VESTS):
            for hi, hat in enumerate(HATS):
                c = vi * 2 + hi
                swaps = {VEST_P: VESTS[vest], HAT_P: HATS[hat], SKIN_P: SKINS[(pi + 2 * c) % 5], SHIRT_P: SHIRTS[(pi * 3 + c) % 5]}
                made.append(variant(base, 'worker_%s_%s_%s' % (vest, hat, pose), swaps))
                if pose == 'stand':
                    made.append(variant(base, 'worker_%s_%s' % (vest, hat), swaps))
        bpy.data.objects.remove(base)
        print('[library] worker %s' % pose)
    return made


def export(path):
    os.makedirs(os.path.dirname(path), exist_ok=True)
    bpy.data.collections.remove(SCRATCH)
    bpy.ops.export_scene.gltf(filepath=path, export_format='GLB', use_selection=False, export_apply=False, export_yup=True,
                              export_cameras=False, export_lights=False, export_materials='EXPORT')


def preview(made, folder):
    """Render a 3/4 view of one model of each kind into folder (Eevee)."""
    os.makedirs(folder, exist_ok=True)
    scn = SCENE
    scn.render.engine = 'BLENDER_EEVEE'
    scn.render.resolution_x, scn.render.resolution_y = 720, 460
    scn.render.film_transparent = False
    w = bpy.data.worlds.new('sky')
    if w.node_tree is None:
        w.use_nodes = True
    bg = next(n for n in w.node_tree.nodes if n.type == 'BACKGROUND')
    bg.inputs['Color'].default_value = (0.55, 0.68, 0.88, 1)
    bg.inputs['Strength'].default_value = 0.9
    scn.world = w
    sun = bpy.data.objects.new('sun', bpy.data.lights.new('sun', 'SUN'))
    sun.data.energy = 4.0
    sun.data.angle = R(1.5)
    sun.rotation_euler = (R(42), 0, R(-35))
    scn.collection.objects.link(sun)
    me = bpy.data.meshes.new('ground')
    me.from_pydata([(-200, -200, 0), (200, -200, 0), (200, 200, 0), (-200, 200, 0)], [], [(0, 1, 2, 3)])
    me.materials.append(mat('ground', '#8a857b', 0.95))
    g = bpy.data.objects.new('ground', me)
    scn.collection.objects.link(g)
    cam = bpy.data.objects.new('cam', bpy.data.cameras.new('cam'))
    cam.data.lens = 50
    scn.collection.objects.link(cam)
    scn.camera = cam
    shots = [o for o in made if not o.name.startswith(('car_', 'suv_', 'truck_', 'worker_')) or o.name in
             ('car_5', 'car_1', 'suv_6', 'truck_0', 'worker_orange_white_stand', 'worker_lime_yellow_walk', 'worker_orange_yellow_shovel',
              'worker_lime_white_point', 'worker_orange_white_grade_check')]
    for o in made:
        o.hide_render = True
    fov = 2 * math.atan(18 * scn.render.resolution_y / scn.render.resolution_x / cam.data.lens)
    for o in shots:
        o.hide_render = False
        pts = [o.matrix_world @ Vector(c) for c in o.bound_box]
        c = sum(pts, Vector()) / 8
        rad = max((p - c).length for p in pts)
        d = Vector((math.cos(R(35)) * math.cos(R(16)), math.sin(R(35)) * math.cos(R(16)), math.sin(R(16))))
        cam.location = c + d * (rad / math.sin(fov / 2) * 1.02)
        cam.rotation_euler = (c - cam.location).to_track_quat('-Z', 'Y').to_euler()
        scn.render.filepath = os.path.join(folder, o.name + '.png')
        bpy.ops.render.render(write_still=True)
        o.hide_render = True
        print('[preview] %s' % o.name)


made = build_all()
for o in made:
    print('[tris] %s %d' % (o.name, sum(len(p.vertices) - 2 for p in o.data.polygons)))
export(OUT)
print('[library] wrote %s (%d models)' % (OUT, len(made)))
if PREVIEW:
    preview(made, PREVIEW)
