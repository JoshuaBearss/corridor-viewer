"""Second pass for construction phases: phased materials, the /Game/CorridorPhases level with every phase in its own
Outliner folder, and phase CV_PHASE (default 1) shown. Then exit."""
import os
import sys
import traceback
import unreal

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import corridor_common as cc  # noqa: E402
import corridor_phases as cp  # noqa: E402

try:
    cp.build(os.environ['CV_SCENE'])
    cc.log('done')
except Exception:
    cc.log('FAILED ' + traceback.format_exc())
unreal.SystemLibrary.quit_editor()
