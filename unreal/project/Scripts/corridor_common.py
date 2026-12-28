"""Shared by render_360.py and build_map.py: import a Corridor Viewer scene and light it.

Input folder: scene.glb + views.json from the viewer's Views > Export for Unreal.
Axes: glTF x = east, y = up, z = south (meters) -> Unreal X = east, Y = south, Z = up (centimeters).
"""
import json
import os
import unreal

DEST = '/Game/CorridorScene'
MAP = '/Game/Corridor'
eal = unreal.EditorAssetLibrary
mel = unreal.MaterialEditingLibrary


def log(msg):
    unreal.log('[corridor] ' + str(msg))


def actors():
    return unreal.get_editor_subsystem(unreal.EditorActorSubsystem)


def import_scene(folder, dest=DEST, mark_name='corridor-import.txt'):
    return import_glb(os.path.join(folder, 'scene.glb'), dest, mark_name)


def import_glb(glb, dest, mark_name, allow_empty=False):
    """Import a .glb into the content folder dest (skipped when that file was imported there already)."""
    DEST = dest
    stamp = '%d-%d' % (os.path.getsize(glb), int(os.path.getmtime(glb)))
    mark = os.path.join(unreal.Paths.convert_relative_path_to_full(unreal.Paths.project_saved_dir()), mark_name)
    done = os.path.exists(mark) and open(mark).read() == stamp
    if not done or not eal.does_directory_exist(DEST):
        if eal.does_directory_exist(DEST):
            eal.delete_directory(DEST)
        t = unreal.AssetImportTask()
        t.filename, t.destination_path = glb, DEST
        t.automated, t.save, t.replace_existing = True, True, True
        pipe = unreal.InterchangeGenericAssetsPipeline()
        pipe.mesh_pipeline.set_editor_property('build_nanite', False)
        opt = unreal.InterchangePipelineStackOverride()
        opt.add_pipeline(pipe)
        t.options = opt
        log('importing ' + glb)
        unreal.AssetToolsHelpers.get_asset_tools().import_asset_tasks([t])
        eal.save_directory(DEST, only_if_is_dirty=False, recursive=True)
        with open(mark, 'w') as f:
            f.write(stamp)
    meshes = [eal.load_asset(p) for p in eal.list_assets(DEST, recursive=True, include_folder=False)]
    meshes = [m for m in meshes if isinstance(m, unreal.StaticMesh)]
    log('%d meshes from %s' % (len(meshes), os.path.basename(glb)))
    if not meshes and not allow_empty:
        raise RuntimeError('No meshes were imported from ' + glb)
    return meshes


def ground_material(hex_color):
    path = '/Game/M_CorridorGround'
    if eal.does_asset_exist(path):
        eal.delete_asset(path)
    m = unreal.AssetToolsHelpers.get_asset_tools().create_asset('M_CorridorGround', '/Game', unreal.Material, unreal.MaterialFactoryNew())
    c = [int(hex_color[i:i + 2], 16) / 255.0 for i in (1, 3, 5)]
    c = [v / 12.92 if v <= 0.04045 else ((v + 0.055) / 1.055) ** 2.4 for v in c]

    def node(cls, x, y, **props):
        n = mel.create_material_expression(m, cls, x, y)
        for k, v in props.items():
            n.set_editor_property(k, v)
        return n
    a = node(unreal.MaterialExpressionConstant3Vector, -700, 0, constant=unreal.LinearColor(c[0] * 0.40, c[1] * 0.50, c[2] * 0.34, 1))
    b = node(unreal.MaterialExpressionConstant3Vector, -700, 160, constant=unreal.LinearColor(c[0] * 0.70, c[1] * 0.68, c[2] * 0.56, 1))
    big = node(unreal.MaterialExpressionNoise, -700, 320, scale=0.00025, levels=5, output_min=0.0, output_max=1.0)
    mix = node(unreal.MaterialExpressionLinearInterpolate, -400, 80)
    mel.connect_material_expressions(a, '', mix, 'A')
    mel.connect_material_expressions(b, '', mix, 'B')
    mel.connect_material_expressions(big, '', mix, 'Alpha')
    fine = node(unreal.MaterialExpressionNoise, -700, 520, scale=0.03, levels=4, output_min=0.55, output_max=1.35)
    mul = node(unreal.MaterialExpressionMultiply, -200, 160)
    mel.connect_material_expressions(mix, '', mul, 'A')
    mel.connect_material_expressions(fine, '', mul, 'B')
    mel.connect_material_property(mul, '', unreal.MaterialProperty.MP_BASE_COLOR)
    r = node(unreal.MaterialExpressionConstant, -200, 360, r=0.95)
    mel.connect_material_property(r, '', unreal.MaterialProperty.MP_ROUGHNESS)
    mel.recompile_material(m)
    eal.save_asset(path)
    return m


def no_collision(c):
    """Otherwise the walkthrough camera is stuck inside the hulls of the merged meshes."""
    c.set_editor_property('use_default_collision', False)  # else the mesh's own setting comes back on load
    c.set_collision_profile_name('NoCollision')


def build_level(folder, dest=DEST, map_path=MAP, mark_name='corridor-import.txt'):
    """New level with the scene, ground, sun, sky, clouds and fixed exposure. Returns the views.json data."""
    MAP = map_path
    with open(os.path.join(folder, 'views.json'), encoding='utf-8') as f:
        meta = json.load(f)
    meshes = import_scene(folder, dest, mark_name)
    les = unreal.get_editor_subsystem(unreal.LevelEditorSubsystem)
    if eal.does_asset_exist(MAP):
        les.load_level(MAP)
        for a in actors().get_all_level_actors():
            if not isinstance(a, unreal.WorldSettings) and type(a) is not unreal.Brush:  # volumes are brushes too: remove those
                actors().destroy_actor(a)
    else:
        les.new_level(MAP)
    spawn = actors().spawn_actor_from_class
    zero = unreal.Vector(0, 0, 0)
    lo, hi = [1e18] * 3, [-1e18] * 3
    for m in meshes:
        a = spawn(unreal.StaticMeshActor, zero)
        a.set_actor_label(m.get_name())
        c = a.static_mesh_component
        c.set_static_mesh(m)
        no_collision(c)
        o, e = a.get_actor_bounds(False)
        for i, (p, q) in enumerate(((o.x, e.x), (o.y, e.y), (o.z, e.z))):
            lo[i], hi[i] = min(lo[i], p - q), max(hi[i], p + q)
    log('scene bounds cm %s .. %s' % ([round(v) for v in lo], [round(v) for v in hi]))
    g = spawn(unreal.StaticMeshActor, unreal.Vector(0, 0, meta['ground_m'] * 100))
    g.set_actor_label('Ground')
    g.static_mesh_component.set_static_mesh(eal.load_asset('/Engine/BasicShapes/Plane'))
    g.static_mesh_component.set_material(0, ground_material(meta['ground_color']))
    no_collision(g.static_mesh_component)
    g.set_actor_scale3d(unreal.Vector(20000, 20000, 1))
    sun = spawn(unreal.DirectionalLight, zero, unreal.Rotator(roll=0, pitch=-meta['sun']['elevation'], yaw=meta['sun']['azimuth'] + 90))
    lc = sun.light_component
    lc.set_mobility(unreal.ComponentMobility.MOVABLE)
    lc.set_editor_property('intensity', 9.0)
    lc.set_editor_property('atmosphere_sun_light', True)
    lc.set_editor_property('light_source_angle', 0.6)
    spawn(unreal.SkyAtmosphere, zero)
    spawn(unreal.VolumetricCloud, zero)
    sky = spawn(unreal.SkyLight, zero)
    sky.light_component.set_mobility(unreal.ComponentMobility.MOVABLE)
    sky.light_component.set_editor_property('real_time_capture', True)
    fog = spawn(unreal.ExponentialHeightFog, unreal.Vector(0, 0, meta['ground_m'] * 100))
    fog.component.set_editor_property('fog_density', 0.004)
    pp = spawn(unreal.PostProcessVolume, zero)
    pp.set_editor_property('unbound', True)
    pp.set_editor_property('settings', post_settings())
    if meta['views']:
        p = meta['views'][0]['position_m']
        spawn(unreal.PlayerStart, unreal.Vector(p[0] * 100, p[2] * 100, p[1] * 100 + 60), unreal.Rotator(roll=0, pitch=0, yaw=meta['views'][0]['heading'] - 90))
    les.save_current_level()
    return meta


def post_settings():
    s = unreal.PostProcessSettings()
    for k, v in {
        'auto_exposure_method': unreal.AutoExposureMethod.AEM_MANUAL,
        'auto_exposure_apply_physical_camera_exposure': False,
        'auto_exposure_bias': float(os.environ.get('CV_EXPOSURE', '0')),
        'vignette_intensity': 0.0, 'bloom_intensity': 0.0, 'lens_flare_intensity': 0.0, 'motion_blur_amount': 0.0,
        'dynamic_global_illumination_method': unreal.DynamicGlobalIlluminationMethod.NONE,
        'reflection_method': unreal.ReflectionMethod.NONE,
        'ambient_occlusion_intensity': 0.7, 'ambient_occlusion_radius': 150.0,
    }.items():
        s.set_editor_property('override_' + k, True)
        s.set_editor_property(k, v)
    return s
