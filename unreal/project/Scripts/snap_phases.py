"""Snapshots of the built phases (build_phases.py first): for each phase a wide and a close view of where the work is,
saved as phase_<n>_wide.png and phase_<n>_near.png in render/phases. Environment: CV_SCENE, CV_OUT, CV_SNAP_W/H."""
import math
import os
import sys
import traceback
import unreal

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import corridor_common as cc  # noqa: E402
import corridor_phases as cp  # noqa: E402

OUT = os.path.join(os.path.dirname(os.environ['CV_OUT']), 'phases')
W, H = int(os.environ.get('CV_SNAP_W', '1600')), int(os.environ.get('CV_SNAP_H', '900'))
TRAFFIC = ('car_', 'suv_', 'truck_', 'barrier', 'drum')
SHOTS = (('wide', 9000, 4500), ('near', 2600, 900))  # distance and height in cm


def work(items):
    return [i['loc'] for i in items if not i['mesh'].startswith(TRAFFIC)]


def focus(phase, phases):
    """The placed item nearest the middle of the work (equipment and crews). A phase without work (the finished
    project) looks at where the work of all phases was, so it reads as the "after" view."""
    pts = work(phase['items']) or work([i for p in phases for i in p['items']]) or [i['loc'] for i in phase['items']]
    if not pts:
        return None
    mid = [sorted(p[k] for p in pts)[len(pts) // 2] for k in range(2)]
    return min(pts, key=lambda p: (p[0] - mid[0]) ** 2 + (p[1] - mid[1]) ** 2)


class Job:
    def __init__(self):
        self.meta = cp.load_meta(os.environ['CV_SCENE'])
        unreal.get_editor_subsystem(unreal.LevelEditorSubsystem).load_level(cp.MAP)
        self.world = unreal.get_editor_subsystem(unreal.UnrealEditorSubsystem).get_editor_world()
        self.rt = unreal.RenderingLibrary.create_render_target2d(self.world, W, H, unreal.TextureRenderTargetFormat.RTF_RGBA8_SRGB)
        self.todo = [(p, s) for p in self.meta['phases'] for s in SHOTS if focus(p, self.meta['phases'])]
        self.cam, self.n, self.settle = None, -1, 240
        self.handle = unreal.register_slate_post_tick_callback(self.tick)

    def aim(self):
        p, (_, dist, height) = self.todo[0]
        cp.show_phase(p['index'] + 1, self.meta, save=False)
        x, y, z = focus(p, self.meta['phases'])
        a = math.radians(225)  # from the south-west (Unreal Y points south)
        eye = unreal.Vector(x + dist * math.cos(a), y - dist * math.sin(a), z + height)
        yaw = math.degrees(math.atan2(y - eye.y, x - eye.x))
        pitch = -math.degrees(math.atan2(height, math.hypot(x - eye.x, y - eye.y)))
        if self.cam:
            cc.actors().destroy_actor(self.cam)
        self.cam = cc.actors().spawn_actor_from_class(unreal.SceneCapture2D, eye, unreal.Rotator(roll=0, pitch=pitch, yaw=yaw))
        c = self.cam.capture_component2d
        for k, v in {
            'texture_target': self.rt, 'capture_source': unreal.SceneCaptureSource.SCS_FINAL_COLOR_LDR, 'fov_angle': 60.0,
            'capture_every_frame': False, 'capture_on_movement': False, 'always_persist_rendering_state': True,
            'post_process_settings': cc.post_settings(), 'post_process_blend_weight': 1.0,
        }.items():
            c.set_editor_property(k, v)

    def tick(self, _dt):
        try:
            if self.n < 0:
                self.aim()
                self.n = 0
                return
            self.n += 1
            self.cam.capture_component2d.capture_scene()
            if self.n < 60 + self.settle:
                return
            self.settle = 0
            p, (shot, _, _) = self.todo.pop(0)
            name = 'phase_%d_%s.png' % (p['index'] + 1, shot)
            unreal.RenderingLibrary.export_render_target(self.world, self.rt, OUT, name)
            cc.log('saved %s (%s)' % (name, p['name']))
            self.n = -1
            if not self.todo:
                self.stop('done')
        except Exception:
            self.stop('FAILED ' + traceback.format_exc())

    def stop(self, msg):
        unreal.unregister_slate_post_tick_callback(self.handle)
        if self.cam:
            cc.actors().destroy_actor(self.cam)
        cc.log(msg)
        unreal.SystemLibrary.quit_editor()


try:
    JOB = Job()
except Exception:
    cc.log('FAILED ' + traceback.format_exc())
    unreal.SystemLibrary.quit_editor()
