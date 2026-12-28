"""Construction phases in Unreal, from the viewer's Phasing > Export phases for Unreal (.zip, unpacked in CV_SCENE).

Builds /Game/CorridorPhases: the model with phased materials (a plan mask per phase decides, per pixel, what is built),
and per phase its earthwork, shoring, temporary striping, signs, devices, equipment, crews and traffic, in the
Outliner folders "Phase <n> ...". Switch phases in the editor's Python console:

    import corridor_phases as cp; cp.show_phase(2)

Detailed models: unreal/blender/make_library.py builds them (Blender), imported into /Game/CorridorLibrary/Generated.
A static mesh of your own in /Game/CorridorLibrary/Realistic with a library name (barrier, excavator, car_3,
worker_orange_white or worker_orange_white_shovel, ...) wins over both; same size, +X forward, origin on the ground.
"""
import json
import os
import unreal

import corridor_common as cc

ROOT = '/Game/Phasing'
SCENE = ROOT + '/Scene'
LIB = ROOT + '/Library'
GEN = '/Game/CorridorLibrary/Generated'
REAL = '/Game/CorridorLibrary/Realistic'
MAP = '/Game/CorridorPhases'
eal, mel = cc.eal, cc.mel
tools = unreal.AssetToolsHelpers.get_asset_tools()
log = cc.log


def load_meta(folder):
    with open(os.path.join(folder, 'phasing.json'), encoding='utf-8') as f:
        return json.load(f)


# ---- import --------------------------------------------------------------------------------------------------------
def import_textures(folder, files, dest):
    tasks = []
    for rel in files:
        t = unreal.AssetImportTask()
        t.filename, t.destination_path = os.path.join(folder, rel), dest
        t.automated, t.save, t.replace_existing = True, True, True
        tasks.append(t)
    if tasks:
        tools.import_asset_tasks(tasks)


def texture(path, kind):
    """kind: 'mask' (exact values: no sRGB, no compression, no mips), 'normal' or 'color'."""
    tex = eal.load_asset(path)
    if not tex:
        raise RuntimeError('Missing texture ' + path)
    if kind == 'mask':
        tex.set_editor_property('srgb', False)
        tex.set_editor_property('compression_settings', unreal.TextureCompressionSettings.TC_VECTOR_DISPLACEMENTMAP)
        tex.set_editor_property('mip_gen_settings', unreal.TextureMipGenSettings.TMGS_NO_MIPMAPS)
        tex.set_editor_property('address_x', unreal.TextureAddress.TA_CLAMP)
        tex.set_editor_property('address_y', unreal.TextureAddress.TA_CLAMP)
        tex.set_editor_property('never_stream', True)
    elif kind == 'normal':
        tex.set_editor_property('srgb', False)
        tex.set_editor_property('compression_settings', unreal.TextureCompressionSettings.TC_NORMALMAP)
    eal.save_loaded_asset(tex)
    return tex


def import_all(folder):
    meta = load_meta(folder)
    cc.import_scene(folder, SCENE, 'phases-scene.txt')
    cc.import_glb(os.path.join(folder, 'library.glb'), LIB, 'phases-library.txt')
    real = os.environ.get('CV_REALISTIC')
    if real and os.path.exists(real):
        cc.import_glb(real, GEN, 'phases-generated.txt')
    for p in meta['phases']:
        if p.get('glb'):
            n = p['index'] + 1
            cc.import_glb(os.path.join(folder, p['glb']), '%s/Phase_%d' % (ROOT, n), 'phases-%d.txt' % n, allow_empty=True)
    import_textures(folder, [p['mask'] for p in meta['phases']], ROOT + '/Masks')
    import_textures(folder, [m[k] for m in meta['materials'] for k in ('color_tex', 'normal_tex') if m.get(k)], ROOT + '/Textures')
    log('imported %d phases' % len(meta['phases']))


def asset_name(rel):
    return os.path.splitext(os.path.basename(rel))[0]


# ---- materials -----------------------------------------------------------------------------------------------------
def new_material(name, two_sided=True, masked=False):
    path = '%s/%s' % (ROOT, name)
    if eal.does_asset_exist(path):
        eal.delete_asset(path)
    m = tools.create_asset(name, ROOT, unreal.Material, unreal.MaterialFactoryNew())
    m.set_editor_property('two_sided', two_sided)
    if masked:
        m.set_editor_property('blend_mode', unreal.BlendMode.BLEND_MASKED)
    return m


def graph(m):
    def node(cls, x, y, **props):
        n = mel.create_material_expression(m, cls, x, y)
        for k, v in props.items():
            n.set_editor_property(k, v)
        return n

    def link(a, b, pin='', out=''):
        mel.connect_material_expressions(a, out, b, pin)
        return b
    return node, link


def look(m, node, link, textured):
    """Base color = BaseTex x Tint x (vertex color when UseVertex = 1), NormalTex, Roughness, Metallic."""
    E = unreal
    tint = node(E.MaterialExpressionVectorParameter, -900, -300, parameter_name='Tint', default_value=unreal.LinearColor(1, 1, 1, 1))
    usev = node(E.MaterialExpressionScalarParameter, -900, -140, parameter_name='UseVertex', default_value=0.0)
    vcol = node(E.MaterialExpressionVertexColor, -900, -60)
    vmix = node(E.MaterialExpressionLinearInterpolate, -600, -120, const_a=1.0)
    link(vcol, vmix, 'B')
    link(usev, vmix, 'Alpha')
    col = node(E.MaterialExpressionMultiply, -400, -220)
    link(tint, col, 'A')
    link(vmix, col, 'B')
    if textured:
        base = node(E.MaterialExpressionTextureSampleParameter2D, -900, -560, parameter_name='BaseTex', texture=eal.load_asset('/Engine/EngineResources/WhiteSquareTexture'))
        col2 = node(E.MaterialExpressionMultiply, -220, -300)
        link(base, col2, 'A', 'RGB')
        link(col, col2, 'B')
        col = col2
        nrm = node(E.MaterialExpressionTextureSampleParameter2D, -900, 120, parameter_name='NormalTex', texture=eal.load_asset('/Engine/EngineMaterials/DefaultNormal'), sampler_type=unreal.MaterialSamplerType.SAMPLERTYPE_NORMAL)
        mel.connect_material_property(nrm, 'RGB', unreal.MaterialProperty.MP_NORMAL)
    mel.connect_material_property(col, '', unreal.MaterialProperty.MP_BASE_COLOR)
    mel.connect_material_property(node(E.MaterialExpressionScalarParameter, -400, 120, parameter_name='Roughness', default_value=0.8), '', unreal.MaterialProperty.MP_ROUGHNESS)
    mel.connect_material_property(node(E.MaterialExpressionScalarParameter, -400, 220, parameter_name='Metallic', default_value=0.0), '', unreal.MaterialProperty.MP_METALLIC)


def phased_master(mask):
    """M_CV_Phased: the class look, plus an opacity mask from the phase texture at this pixel's plan position.

    u = (X - MaskX0) * MaskInvW, v = (-Y - MaskN0) * MaskInvH (cm; Unreal Y points south).
    Proposed: shown where R x 4 >= Level - 0.5. Existing roadway: G. Existing ground: B. Outside the mask only the
    proposed model shows. PhaseOn = 0 shows everything.
    """
    E = unreal
    m = new_material('M_CV_Phased', masked=True)
    node, link = graph(m)
    look(m, node, link, True)
    par = lambda name, x, y, v=0.0: node(E.MaterialExpressionScalarParameter, x, y, parameter_name=name, default_value=v)  # noqa: E731
    wp = node(E.MaterialExpressionWorldPosition, -2400, 600)
    wx = link(wp, node(E.MaterialExpressionComponentMask, -2200, 560, r=True, g=False, b=False, a=False))
    wy = link(wp, node(E.MaterialExpressionComponentMask, -2200, 700, r=False, g=True, b=False, a=False))
    u = node(E.MaterialExpressionSubtract, -2000, 560)
    link(wx, u, 'A')
    link(par('MaskX0', -2200, 620), u, 'B')
    u2 = node(E.MaterialExpressionMultiply, -1800, 560)
    link(u, u2, 'A')
    link(par('MaskInvW', -2000, 640, 1.0), u2, 'B')
    ny = node(E.MaterialExpressionMultiply, -2000, 720, const_b=-1.0)
    link(wy, ny, 'A')
    v = node(E.MaterialExpressionSubtract, -1800, 720)
    link(ny, v, 'A')
    link(par('MaskN0', -2000, 800), v, 'B')
    v2 = node(E.MaterialExpressionMultiply, -1600, 720)
    link(v, v2, 'A')
    link(par('MaskInvH', -1800, 800, 1.0), v2, 'B')
    uv = node(E.MaterialExpressionAppendVector, -1400, 640)
    link(u2, uv, 'A')
    link(v2, uv, 'B')
    # the default must be a linear texture like the masks themselves (an sRGB one does not compile)
    tex = node(E.MaterialExpressionTextureSampleParameter2D, -1200, 600, parameter_name='PhaseMask', texture=mask, sampler_type=unreal.MaterialSamplerType.SAMPLERTYPE_LINEAR_COLOR)
    link(uv, tex, 'UVs')
    # proposed: saturate((R * 4 + 0.5 - Level) * 1000)
    r4 = node(E.MaterialExpressionMultiply, -900, 520, const_b=4.0)
    link(tex, r4, 'A', 'R')
    r5 = node(E.MaterialExpressionAdd, -760, 520, const_b=0.5)
    link(r4, r5, 'A')
    rl = node(E.MaterialExpressionSubtract, -620, 520)
    link(r5, rl, 'A')
    link(par('Level', -760, 600, 4.0), rl, 'B')
    rk = node(E.MaterialExpressionMultiply, -480, 520, const_b=1000.0)
    link(rl, rk, 'A')
    prop = link(rk, node(E.MaterialExpressionSaturate, -340, 520))
    isp, ise, isg = par('IsProposed', -340, 600, 1.0), par('IsExisting', -340, 680), par('IsGround', -340, 760)
    a = node(E.MaterialExpressionMultiply, -180, 520)
    link(prop, a, 'A')
    link(isp, a, 'B')
    b = node(E.MaterialExpressionMultiply, -180, 640)
    link(tex, b, 'A', 'G')
    link(ise, b, 'B')
    c = node(E.MaterialExpressionMultiply, -180, 760)
    link(tex, c, 'A', 'B')
    link(isg, c, 'B')
    ab = node(E.MaterialExpressionAdd, -40, 580)
    link(a, ab, 'A')
    link(b, ab, 'B')
    abc = node(E.MaterialExpressionAdd, 80, 640)
    link(ab, abc, 'A')
    link(c, abc, 'B')
    # inside the mask: saturate(min(u, 1 - u, v, 1 - v) * 1e5)
    ou = link(u2, node(E.MaterialExpressionOneMinus, -1400, 860))
    ov = link(v2, node(E.MaterialExpressionOneMinus, -1400, 940))
    m1 = node(E.MaterialExpressionMin, -1200, 880)
    link(u2, m1, 'A')
    link(ou, m1, 'B')
    m2 = node(E.MaterialExpressionMin, -1200, 960)
    link(v2, m2, 'A')
    link(ov, m2, 'B')
    m3 = node(E.MaterialExpressionMin, -1040, 920)
    link(m1, m3, 'A')
    link(m2, m3, 'B')
    m4 = node(E.MaterialExpressionMultiply, -900, 920, const_b=100000.0)
    link(m3, m4, 'A')
    inside = link(m4, node(E.MaterialExpressionSaturate, -760, 920))
    vis = node(E.MaterialExpressionLinearInterpolate, 220, 700)
    link(isp, vis, 'A')
    link(abc, vis, 'B')
    link(inside, vis, 'Alpha')
    final = node(E.MaterialExpressionLinearInterpolate, 380, 700, const_a=1.0)
    link(vis, final, 'B')
    link(par('PhaseOn', 220, 820, 1.0), final, 'Alpha')
    mel.connect_material_property(final, '', unreal.MaterialProperty.MP_OPACITY_MASK)
    mel.recompile_material(m)
    eal.save_asset(m.get_path_name())
    return m


def plain_master():
    """M_CV_Plain: Tint x vertex color, for earthwork, shoring, striping and the library models."""
    m = new_material('M_CV_Plain')
    node, link = graph(m)
    look(m, node, link, False)
    mel.recompile_material(m)
    eal.save_asset(m.get_path_name())
    return m


def instance(name, parent, scalars=None, vectors=None, textures=None):
    path = '%s/MI/%s' % (ROOT, name)
    if eal.does_asset_exist(path):
        eal.delete_asset(path)
    mi = tools.create_asset(name, ROOT + '/MI', unreal.MaterialInstanceConstant, unreal.MaterialInstanceConstantFactoryNew())
    mel.set_material_instance_parent(mi, parent)
    for k, v in (scalars or {}).items():
        mel.set_material_instance_scalar_parameter_value(mi, k, float(v))
    for k, v in (vectors or {}).items():
        mel.set_material_instance_vector_parameter_value(mi, k, v)
    for k, v in (textures or {}).items():
        mel.set_material_instance_texture_parameter_value(mi, k, v)
    eal.save_asset(mi.get_path_name())
    return mi


def linear(hex_color):
    c = [int(hex_color[i:i + 2], 16) / 255.0 for i in (1, 3, 5)]
    c = [v / 12.92 if v <= 0.04045 else ((v + 0.055) / 1.055) ** 2.4 for v in c]
    return unreal.LinearColor(c[0], c[1], c[2], 1)


def build_materials(meta):
    """MI_CV_PhaseState (the current phase's mask) and one instance of it per model mesh; plain instances."""
    phased, plain = phased_master(texture('%s/Masks/%s' % (ROOT, asset_name(meta['phases'][0]['mask'])), 'mask')), plain_master()
    mk = meta['mask']
    state = instance('MI_CV_PhaseState', phased, {
        'MaskX0': mk['x0'], 'MaskN0': mk['n0'], 'MaskInvW': 1.0 / mk['width'], 'MaskInvH': 1.0 / mk['height'], 'PhaseOn': 1,
    })
    looks = {m['key']: m for m in meta['materials']}
    out = {}
    for info in meta['meshes']:
        lk = looks.get(info['cls'], {'color': '#808080', 'rough': 0.8, 'metal': 0, 'vertex': False})
        role = info['role']
        tex = {}
        if lk.get('color_tex'):
            tex['BaseTex'] = texture('%s/Textures/%s' % (ROOT, asset_name(lk['color_tex'])), 'color')
            tex['NormalTex'] = texture('%s/Textures/%s' % (ROOT, asset_name(lk['normal_tex'])), 'normal')
        sc = {'Roughness': lk['rough'], 'Metallic': lk['metal'], 'UseVertex': 1 if lk.get('vertex') else 0, 'Level': info['level'],
              'IsProposed': 1 if role == 'proposed' else 0, 'IsExisting': 1 if role == 'existing' else 0, 'IsGround': 1 if role == 'ground' else 0}
        if role == 'off':
            sc['PhaseOn'] = 0
        out[info['name']] = instance('MI_' + info['name'], state, sc, {'Tint': unreal.LinearColor(1, 1, 1, 1) if tex else linear(lk['color'])}, tex)
    # earth: the vertex colors are the viewer's sand; under the level's fixed exposure they would render near white,
    # so the tint takes them down to a sand albedo of about (0.12, 0.065, 0.02)
    for name, color, rough, metal, vertex in (('earth', '#886d49', 0.97, 0, 1), ('shoring', '#9a9288', 0.55, 0.6, 0),
                                              ('stripe_white', '#f2f2ee', 0.5, 0, 0), ('stripe_yellow', '#e9b520', 0.5, 0, 0), ('solid', '#ffffff', 0.6, 0, 1)):
        out['plain_' + name] = instance('MI_CV_' + name, plain, {'Roughness': rough, 'Metallic': metal, 'UseVertex': vertex}, {'Tint': linear(color)})
    return state, out


# ---- level ---------------------------------------------------------------------------------------------------------
def meshes_in(path):
    if not eal.does_directory_exist(path):
        return []
    return [m for m in (eal.load_asset(p) for p in eal.list_assets(path, recursive=True, include_folder=False)) if isinstance(m, unreal.StaticMesh)]


def plain_name(m):
    """The mesh name from the export (the importer may add an SM_ prefix)."""
    n = m.get_name()
    return n[3:] if n.startswith('SM_') else n


_LIB = {}


def library(name, solid, pose=None):
    """Best model for a library name: your own (Realistic), then generated, then the simple one; a model for the
    pose (worker_orange_white_shovel) wins over the plain name in the same folder."""
    if not _LIB:
        for rank, folder in enumerate((LIB, GEN, REAL)):
            for m in meshes_in(folder):
                _LIB[plain_name(m)] = (m, rank)
    keys = ([name + '_' + pose] if pose else []) + [name]
    found = [(_LIB[k][1], -i, _LIB[k][0]) for i, k in enumerate(keys) if k in _LIB]
    if not found:
        return None
    rank, _, m = max(found, key=lambda f: f[:2])
    if rank == 0 and m.get_material(0) != solid:
        m.set_material(0, solid)
        eal.save_loaded_asset(m)
    return m


def tag(a, folder, name):
    a.set_folder_path(folder)
    a.set_editor_property('tags', [unreal.Name(name)])
    cc.no_collision(a.static_mesh_component)


def build(folder):
    meta = load_meta(folder)
    state, mats = build_materials(meta)
    for m in meshes_in(SCENE):  # the model meshes take their phased material
        mi = mats.get(plain_name(m))
        if mi:
            for i in range(m.get_num_sections(0)):
                m.set_material(i, mi)
            eal.save_loaded_asset(m)
    views = cc.build_level(folder, SCENE, MAP, 'phases-scene.txt')
    spawn = cc.actors().spawn_actor_from_class
    zero = unreal.Vector(0, 0, 0)
    count = 0
    for p in meta['phases']:
        n = p['index'] + 1
        fold, name = 'Phase %d - %s' % (n, p['name']), 'cv_phase_%d' % n
        for m in meshes_in('%s/Phase_%d' % (ROOT, n)):
            nm = plain_name(m)
            kind = 'earth' if '_earth' in nm else 'shoring' if '_shoring' in nm else 'stripe_yellow' if 'stripes_yellow' in nm else 'stripe_white' if '_stripes_' in nm else None
            if kind:
                m.set_material(0, mats['plain_' + kind])
                eal.save_loaded_asset(m)
            a = spawn(unreal.StaticMeshActor, zero)
            a.set_actor_label(nm)
            a.static_mesh_component.set_static_mesh(m)
            tag(a, fold, name)
        for it in p['items']:
            mesh = library(it['mesh'], mats['plain_solid'], it.get('pose'))
            if not mesh:
                continue
            x, y, z = it['loc']
            a = spawn(unreal.StaticMeshActor, unreal.Vector(x, y, z), unreal.Rotator(roll=0, pitch=0, yaw=it['yaw']))
            a.static_mesh_component.set_static_mesh(mesh)
            if it.get('sx', 1) != 1:
                a.set_actor_scale3d(unreal.Vector(it['sx'], 1, 1))
            a.set_actor_label('%s %d' % (it['mesh'], count))
            tag(a, fold, name)
            count += 1
    log('placed %d items in %d phases' % (count, len(meta['phases'])))
    show_phase(int(os.environ.get('CV_PHASE', '1')), meta)
    return views


def show_phase(n, meta=None, save=True):
    """Show phase n (1-based; the last one is the finished project): its mask and its actors."""
    meta = meta or load_meta(os.environ.get('CV_SCENE') or os.path.join(unreal.Paths.convert_relative_path_to_full(unreal.Paths.project_dir()), 'scene'))
    p = meta['phases'][max(0, min(len(meta['phases']), n) - 1)]
    n = p['index'] + 1
    state = eal.load_asset('%s/MI/MI_CV_PhaseState' % ROOT)
    mel.set_material_instance_texture_parameter_value(state, 'PhaseMask', texture('%s/Masks/%s' % (ROOT, asset_name(p['mask'])), 'mask'))
    eal.save_loaded_asset(state)
    want = 'cv_phase_%d' % n
    for a in cc.actors().get_all_level_actors():
        tags = [str(t) for t in a.get_editor_property('tags')]
        if not any(t.startswith('cv_phase_') for t in tags):
            continue
        hide = want not in tags
        a.set_actor_hidden_in_game(hide)
        a.static_mesh_component.set_visibility(not hide)
    if save:
        unreal.get_editor_subsystem(unreal.LevelEditorSubsystem).save_current_level()
    log('showing %s' % p['name'])
    return p
