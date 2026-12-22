"""Build the /Game/Corridor map (scene, sun, sky, start position) for Pixel Streaming, then exit."""
import os
import sys
import traceback
import unreal

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import corridor_common as cc  # noqa: E402

try:
    cc.build_level(os.environ['CV_SCENE'])
    cc.log('done')
except Exception:
    cc.log('FAILED ' + traceback.format_exc())
unreal.SystemLibrary.quit_editor()
