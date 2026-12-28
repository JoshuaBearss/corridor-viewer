# Unreal Engine with Corridor Viewer

The viewer itself stays a web page (three.js). Unreal is used beside it, on your own computer, for two things.
People who open your project install nothing in either case.

**Status:** the 360° renders work (tested with Unreal 5.9). The live walkthrough works on one computer
(two browser viewers at 30 frames per second); it has not been tried from other computers yet.

## 360° images (best quality, works offline)

1. In the viewer, save a view at each spot you want (Views tab), then **Views > Export for Unreal**. You get a `.zip`.
2. In PowerShell, from this folder: `.\render-360.ps1 -Scene "C:\path\My project unreal.zip"`
3. In the viewer: **Views > Add 360° images**, and pick everything in `Documents\CorridorViewerUnreal\360`
   (the images and `views-360.json`, which puts each one in the right place).
4. Save or Share as usual. The images are stored inside the `.cdproj` or the single `.html` file.

Useful options: `-Only "1,3"` (some views), `-Exposure 1` (brighter), `-Width 8192`, `-Face 1024` (quick test).

Needs Unreal Engine 5.6+ (written for 5.9), Python 3 with `numpy` and `Pillow`, and about **8 GB of free memory**.
Close other Unreal projects and games first. The script refuses to start with less than 5 GB free and stops its own
Unreal process (never another one) if free memory falls below 2 GB. It works in its own project,
`Documents\CorridorViewerUnreal`, and doesn't touch your other Unreal projects.

## Construction phases (work zones)

1. In the viewer, set up the phases in the **Phasing** tab (work zones, stages, traffic alignments), **Show phases**,
   then **Export phases for Unreal**. You get a `... phases unreal.zip`.
2. In PowerShell, from this folder: `.\build-phases.ps1 -Scene "C:\path\My project phases unreal.zip"` (`-Phase 2`
   opens on phase 2).
3. Open `Documents\CorridorViewerUnreal\CorridorViewerUnreal.uproject`, then the `CorridorPhases` level. Each phase is
   an Outliner folder. Switch phases in the Python console: `import corridor_phases as cp; cp.show_phase(2)`.

The model is not cut: a plan mask per phase (one pixel per grid cell) decides, per pixel, which stage layers show.
**Equipment, devices, crews and traffic.** With Blender 4.2 or later installed (found in `Program Files\Blender Foundation`,
or pass `-Blender`), the script first builds detailed models with `blender\make_library.py`: 13 machines, barrier wall,
drums, crash cushion, arrow board, light tower, cars, SUVs, tractor-trailers in several paints, and workers in five
poses (standing, walking, pointing, shoveling, holding a grade rod) with orange or lime vests and white or yellow hard
hats. They go to `/Game/CorridorLibrary/Generated`. Without Blender (or with `-Simple`) the simple models from the
viewer are used. A static mesh of your own in `/Game/CorridorLibrary/Realistic` with the same name (for example
`excavator`, `car_3`, `worker_orange_white` or `worker_orange_white_shovel`) wins over both: meters, +X forward,
origin on the ground. To look at the detailed models without Unreal:
`blender -b --factory-startup -P blender\make_library.py -- out.glb --preview previews`.

Snapshots: add `-Snapshots` to save a wide and a close image of each phase in `Documents\CorridorViewerUnreal\render\phases`.
Each phase is seen from the south-west, centered on its equipment and crews; the finished project is seen where the
work was, as the "after" view.

**Status:** works with the I-95 sample (UE 5.9, about 3 minutes with 10+ GB free): 151 meshes imported, 1,132 items
placed in 4 phases, the phased material compiles, and the snapshots of all 4 phases were checked (stages, earthwork,
temporary slopes, barrier wall, crash cushions, arrow board, crews, equipment and traffic). If a pavement layer shows as
terrain, set its class in the viewer's Model tab before exporting (the class decides the look in Unreal too).

## Live walkthrough for an event (Pixel Streaming)

Your computer renders and sends video; viewers only need a browser and must be on the same network.

1. Once: `.\stream-event.ps1 -Setup` asks, then downloads Epic's web server (GitHub), a portable Node.js (nodejs.org) and about
   1,000 npm packages (registry.npmjs.org): 600 MB in `Documents\CorridorViewerUnreal\WebServers`. Delete that folder to remove it all.
2. Rehearse: `.\stream-event.ps1 -Scene "C:\path\My project unreal.zip" -ThisComputerOnly`. Nobody else can connect.
3. For the event: `.\stream-event.ps1`. It prints a presenter address (with the controls) and a watch-only address to share.
   Press Enter to stop, or add `-Minutes 60` to stop by itself.

Move with W A S D, up and down with E and Q, look with the mouse or the left/right arrow keys. The start is the first saved view.
If PowerShell says that running scripts is disabled, start it with `powershell -ExecutionPolicy Bypass -File .\stream-event.ps1`.

- **All viewers see one shared camera.** The watch-only address has the controls turned off, but that is only a setting in the
  address, so someone could change it back.
- Each start makes a new access code, which is part of the addresses. Without it the video is refused. The connection is plain
  `http`, so use it on a trusted network only, and don't forward the port to the internet.
- Rehearse on the same computer and network as the event. Office and hotel Wi-Fi often block computers from each other.
- Use a computer with an NVIDIA or AMD graphics card if you can. Other cards (such as Intel) encode video on the
  processor, so keep to a few viewers.
- Too dark or bright: `-Rebuild -Exposure 1` (default 0.4). Traffic stands still in the walkthrough.
