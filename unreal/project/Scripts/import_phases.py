"""First pass for construction phases: import the scene, the library, the phase files and the textures, then exit,
so the memory used by the importer is freed before the level is built."""
import os
import sys
import traceback
import unreal

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import corridor_common as cc  # noqa: E402
import corridor_phases as cp  # noqa: E402

try:
    cp.import_all(os.environ['CV_SCENE'])
    cc.log('done')
except Exception:
    cc.log('FAILED ' + traceback.format_exc())
unreal.SystemLibrary.quit_editor()
