# Handover: Corridor Viewer (3D Roadway Visualization)

Read this once when you join the project. It explains what was asked for, what exists, and why.
Then read `tasks.md` for the current state, and follow the handoff rules in `CLAUDE.md`.
_Last updated 2026-12-11 by Claude Code._

## 1. What the user wants

A browser app for the user's engineering team and their clients to view 3D roadway/interchange models and
"drive" them:

- **Inputs:** FBX or OBJ models exported from Bentley OpenRoads Designer (ORD). DGN can't be read directly;
  the user agreed to export from ORD to FBX/OBJ. Alignments and profiles come from **LandXML**.
- **Drive:** toggle an alignment on, set offset Lt/Rt (ahead or back on station), a fixed eye height
  above profile grade (0–200 ft) and speed, then drive. Pause anywhere, then orbit around the vehicle
  **and** look around from the driver's seat. Resume returns to the driver view.
- **Looks:** recognize element types (concrete, sod, asphalt, stripes…) and color them like the team's
  **Civil Engine** (`.ce`) renderings. `.ce` is a proprietary binary and is **not parsed**. Matching uses
  material-name rules, FBX-embedded FDOT textures, and an eyedropper color-match tool against CE stills/videos.
- **Scale:** interchanges can be miles long and must run on ordinary laptops (tiling, LOD, render on demand).
- **Sharing:** an engineer sets up a project and ships it as one package. Anyone can also open an empty
  viewer and load files by hand.
- **Extras (all requested):** linked routes (ramp → mainline), video recording, saved viewpoints, plan
  minimap, live station/offset/elevation readout, measuring, sight-distance checks, aerial imagery/terrain.
- **Hard constraint: no software installs for users.** The app is plain static files. For end users it is
  a single offline `.html` file.
- Model coordinates usually **don't** match the LandXML, so there is a registration tool.

## 2. Where things are

| What | Where |
|---|---|
| Source + shared log | this folder (`Documents\claude\3D-Roadway-Visualization` in the user's OneDrive) |
| Git repo | github.com/JoshuaBearss/corridor-viewer, branch `main`. **Now public** (the user changed it on 2026-12-10). |
| Live site | GitHub Pages: https://joshuabearss.github.io/corridor-viewer/ (built from `main` /root). A custom domain was tried and then removed. Not yet checked in a browser. |
| Sample data (not in git) | `..\i95\` (I-95 at US-1: `MODLRD_ARD_00-1.fbx`, InfraWorks OBJ, CE videos, `CivilEngine_Default_BasicRender_(17).png`) and `..\p5\` (`IM_Export.obj/.mtl`, `MODLRDiTwin01.fbx`, `P5.ce`) |
| Test outputs (not in git) | `out\` (exported HTML, `.cdproj`, MP4). Safe to delete. |

**Tools on this PC:** Python 3.12 (dev server only). Git and the GitHub CLI were installed with winget on
2026-12-10 and are signed in as JoshuaBearss. If `git`/`gh` aren't on PATH in your shell, use
`C:\Program Files\Git\cmd\git.exe` and `C:\Program Files\GitHub CLI\gh.exe`. No Node/npm. Don't add a
build step. Commits use the GitHub noreply email (already set in this repo's git config).

## 3. Run and test

- Dev server: the `corridor-viewer` entry in your local `.claude/launch.json` (gitignored; create it if missing), or
  from this folder `python -I dev/serve.py --port 5173 --samples ..` (the parent folder holds the sample data).
  - Maps `/samples/...` to the sample folder, supports Range requests, and has a dev-only `PUT /__out/<name>`
    that writes into `out\` (used by tests to save exports).
- Handy URL params: `?model=/samples/i95/MODLRD_ARD_00-1.fbx`, `?landxml=/test/data/i95-traced.xml`,
  `?with=...`, `?project=...`. In the console, `window.cv` is the App object.
- Tests: http://localhost:5173/test/geom-test.html. The page title must be `PASS 84` (alignment/spiral/profile
  geometry, station equations, material classification). Regenerate the fixtures with
  `python -I dev/make_test_data.py`.
- The browser pane throttles rendering when it is hidden. Low fps there is not an app bug.

## 4. Architecture (short)

- **No build:** ES modules plus an import map in `index.html`, using jsDelivr: three@0.170.0,
  three-mesh-bvh@0.8.3, fflate@0.8.2. These load lazily from the CDN: proj4@2.12.1 (imagery) and
  mp4-muxer@5.1.3 (video).
- **Coordinates:** world (E, N, Z) in project units. Scene x = E−E0, y = Z−Z0, z = −(N−N0).
  Model layer: world = R(rot)·s·model + t.
- **`app/geom`:** LandXML parser, horizontal alignment (lines/arcs/clothoids), profiles, station equations,
  linked routes, best-fit for registration.
- **`app/model`:** FBX/OBJ parsing in a web worker (`model-worker.js`), duplicate/"Ref" copy removal,
  up-axis detection, material **classes** + ordered regex **rules** (`classes.js`), plan-grid tiles + LOD,
  BVH picking, textures.
- **`app/scene`:** viewer (render on demand, log depth, tone mapping), camera rig (orbit/drive/look/vehicle
  modes), environment (sky, sun, altitude-adaptive fog), alignment lines and labels.
- **`app/drive`:** drive state machine (play/pause/look/orbit, offset, eye height, speed, seek by station).
- **`app/tools`:** measure, sight distance (AASHTO SSD), registration, color match, recorder (live WebM +
  smooth MP4 via WebCodecs).
- **`app/geo/`:** `crs.js` detects/guesses the project coordinate system (LandXML, `.prj`, names, coordinates);
  `imagery.js` builds Esri World Imagery (default) or USGS imagery on AWS terrarium elevation, reprojected with
  proj4; `aerial.js` is the shared on/off layer. **Opt-in only**, because it reveals the project location to
  those servers. Everything loaded is assumed to be in the one project CRS (no reprojection between CRSs).
- **`app/project`:** `.cdproj` = zip of `project.json` + LandXML + models as compact binary `CVM1` + textures.
  `standalone.js` builds one self-contained HTML file (app + libraries + optional embedded project; boots
  from blob URLs and works offline from file://). With nothing loaded, it exports a blank viewer.
- **Look and scenery:** `app/scene/post.js` (contact shading), `props.js` (trees, traffic), `pano.js` (360° views). `unreal/` has the
  scripts for 360° renders and Pixel Streaming; see `unreal/README.md`.
- **`app/ui`:** shell (tabs Project/Model/Look/Alignments/Drive/Views/Tools), drive bar, HUD, minimap, panels.

## 5. Status

**Verified in the browser (2026-12-09/10):** I-95 FBX (1.57M triangles, 23 tiles), P5 OBJ+MTL, P5 FBX
(2.9M triangles); drag-and-drop; registration; drive incl. pause/look/orbit/resume; linked route
(ramp → US-1); HUD and minimap; measure; sight distance; saved views; color match (rendered grass came
within 1/255 of the CE sample); smooth MP4 export (valid 720p file); aerial imagery + terrain;
`.cdproj` save/open round trip; single-file HTML opened from file:// in headless Edge. 84/84 tests pass.

**Not verified:** the blank-viewer HTML opened by double-click; live WebM recording; **real project
LandXML** (the user's samples had none; testing used `test/data/i95-traced.xml`, traced from the model);
the GitHub Pages site.

**Known limits:** DGN must be exported; `.ce` isn't read; InfraWorks OBJ aerial-photo textures aren't used
(the terrain gets the terrain class color instead).

## 6. Decisions and gotchas worth knowing

- Classification is two-pass: the short material name (ORD names look like
  `Grass_Areas__MODLRD_ARD_Pond_01.dgn_Default-3D_…`, trimmed at `__`, `_Ref-N_` or `_-N_`), then the
  full string. Underscores count as spaces for `\b`. Yellow stripes are detected by color or a `_255_255_0`
  suffix. Construction lines/limits and clip borders go to a hidden `construction` class.
- Reference copies (`…_Ref-2_…`) are de-duplicated by footprint + short name.
- `flyTo` must not stack `viewer.animate(true)` calls, or the viewer never goes idle.
- Registration markers only show while the Model tab's registration section is open, and not in
  drive/look modes.
- **Privacy:** never put the user's name or email in external requests. Imagery stays opt-in.
- **The repo is public now:** client models, `.cdproj`, `.env` files and keys must never be committed
  (`.gitignore` blocks them). `test/data/i95-traced.*` holds alignment coordinates traced from the I-95
  model; ask the user whether that's OK to keep public.
- Moving this folder with the Claude app doesn't copy `.git` or `.claude`. They were restored from
  GitHub on 2026-12-11.

## 7. Open questions for the user

- Real LandXML files for I-95 and P5 (and their EPSG codes).
- Is the public repo + Pages intentional, and should the traced I-95 test data stay public?
- Should CE-matched colors become the default class colors?
