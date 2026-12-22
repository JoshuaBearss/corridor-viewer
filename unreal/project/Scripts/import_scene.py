"""First pass: import scene.glb and exit, so the memory used by the importer is freed before rendering."""
import os
import sys
import traceback
import unreal

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import corridor_common as cc  # noqa: E402

try:
    cc.import_scene(os.environ['CV_SCENE'])
    cc.log('done')
except Exception:
    cc.log('FAILED ' + traceback.format_exc())
unreal.SystemLibrary.quit_editor()
