"""Render every view in views.json as six overlapping cube faces (PNG). stitch_360.py joins them into 360° images.

Environment: CV_SCENE (folder with scene.glb + views.json), CV_OUT, CV_FACE (pixels), CV_WARMUP (frames per face), CV_ONLY.
"""
import os
import sys
import traceback
import unreal

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import corridor_common as cc  # noqa: E402

SCENE, OUT = os.environ['CV_SCENE'], os.environ['CV_OUT']
FACE = int(os.environ.get('CV_FACE', '2048'))
WARMUP = int(os.environ.get('CV_WARMUP', '60'))
FOV = 100.0  # wider than 90 so neighbouring faces can be blended
FACES = [('f', 0, 0), ('r', 90, 0), ('b', 180, 0), ('l', 270, 0), ('u', 0, 90), ('d', 0, -90)]


class Job:
    def __init__(self):
        meta = cc.build_level(SCENE)
        only = os.environ.get('CV_ONLY')
        views = [v for i, v in enumerate(meta['views']) if not only or str(i + 1) in only.split(',')]
        self.todo = [(v, f) for v in views for f in FACES]
        world = unreal.get_editor_subsystem(unreal.UnrealEditorSubsystem).get_editor_world()
        self.world = world
        self.rt = unreal.RenderingLibrary.create_render_target2d(world, FACE, FACE, unreal.TextureRenderTargetFormat.RTF_RGBA8_SRGB)
        self.cam = cc.actors().spawn_actor_from_class(unreal.SceneCapture2D, unreal.Vector(0, 0, 0))
        c = self.cam.capture_component2d
        c.set_editor_property('texture_target', self.rt)
        c.set_editor_property('capture_source', unreal.SceneCaptureSource.SCS_FINAL_TONE_CURVE_HDR if os.environ.get('CV_HDR') else unreal.SceneCaptureSource.SCS_FINAL_COLOR_LDR)
        c.set_editor_property('fov_angle', FOV)
        c.set_editor_property('capture_every_frame', True)
        c.set_editor_property('capture_on_movement', False)
        c.set_editor_property('always_persist_rendering_state', True)
        c.set_editor_property('post_process_settings', cc.post_settings())
        c.set_editor_property('post_process_blend_weight', 1.0)
        self.n = -1
        self.settle = int(os.environ.get('CV_SETTLE', '240'))  # shaders, distance fields, sky
        self.handle = unreal.register_slate_post_tick_callback(self.tick)

    def aim(self):
        v, (_, yaw, pitch) = self.todo[0]
        p = v['position_m']
        self.cam.set_actor_location_and_rotation(unreal.Vector(p[0] * 100, p[2] * 100, p[1] * 100), unreal.Rotator(roll=0, pitch=pitch, yaw=v['heading'] - 90 + yaw), False, True)

    def tick(self, _dt):
        try:
            if self.n < 0:
                self.aim()
                self.n = 0
                return
            self.n += 1
            if self.n < WARMUP + self.settle:
                return
            self.settle = 0
            v, (face, _, _) = self.todo.pop(0)
            name = os.path.splitext(v['file'])[0] + '_' + face + '.png'
            unreal.RenderingLibrary.export_render_target(self.world, self.rt, OUT, name)
            cc.log('saved ' + name)
            self.n = -1
            if not self.todo:
                self.stop('done')
        except Exception:
            self.stop('FAILED ' + traceback.format_exc())

    def stop(self, msg):
        unreal.unregister_slate_post_tick_callback(self.handle)
        cc.actors().destroy_actor(self.cam)
        cc.log(msg)
        unreal.SystemLibrary.quit_editor()


try:
    JOB = Job()
except Exception:
    cc.log('FAILED ' + traceback.format_exc())
    unreal.SystemLibrary.quit_editor()
