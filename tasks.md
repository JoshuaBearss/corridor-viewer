# Shared task log: 3D Roadway Visualization

> **Every Claude instance: read this whole file (and `git log --oneline -10`) before starting a task.**
> Rules are in `CLAUDE.md`, under "Handoff rules". Newest entries go on top of each section.

## In progress

## Up next

- [ ] Phasing: small islands of a built layer can float over a temporary slope (I-95 sample, phase 2, D1 loop by the
      bridge: a base-course slab about 15 x 6 ft beside the pickup). Same in the viewer, so it comes from `compose.js`
      (unclamped cells surrounded by clamped ones); clean up small unclamped islands. Then per-phase 360° renders.
      Ideas: existing-roadway removal by stage.
- [ ] Pixel Streaming from a second computer: only tried on one computer. Run `unreal/stream-event.ps1` on the event network and open the
      watch-only address elsewhere (Windows firewall: private networks only). Epic had no UE 5.9 web server branch on 2026-12-22; 5.8 is pinned.
- [ ] Optional: UE 5.9 has an *experimental* web (WebAssembly/WebGPU) export. It makes a set of files for a web server, so it
      wouldn't replace the single HTML; untested here.
- [ ] Test the blank-viewer HTML (Share with nothing loaded) by double-clicking it from disk. Only the
      export step is tested so far. While there, load an FBX in it: from `file://` the FBX inflate helper workers
      may be blocked (the worker then inflates by itself, slower but correct); only a blob-URL worker on localhost is tested.
- [ ] Auto-fit follow-ups: the fit report isn't saved in `.cdproj` (a reopened model is `registered`, so no re-fit and no
      report until "Run again"); models with no profiles get at most medium confidence (plan only) and are never auto-applied;
      an alignment fully outside the model (I-95 SB here) only warns.
- [ ] Test live screen recording (WebM) in Tools ▸ Video recording. Only the smooth MP4 export is tested.
- [ ] Load the real P5 LandXML when the user provides it (I-95 done 2026-12-15).
- [ ] LandXML gap warnings report only the first gap per alignment (BL_Ramp_D5 has two: 1.39 ft and 1.26 ft).
- [ ] Test placement + Esri imagery with real ORD data (FBX in state plane + LandXML with `<CoordinateSystem>`).
      The I-95 sample FBX is in **local** coordinates and `test/data/i95-traced.xml` is shifted by a fake offset,
      so neither lands on the real site.
- [ ] Optional: reproject between different coordinate systems (today a mismatch only warns).
- [ ] Ask the user: keep `test/data/i95-traced.*` (traced from the I-95 model) in the now-public repo?
- [ ] Optional: use the CE render colors (color match tool) to set default class colors.

## Done log

### 2026-12-28 · Claude Code: phasing in Unreal checked with snapshots
- Ran `build-phases.ps1 -Snapshots` on the I-95 sample (UE 5.9, ~3 min, lowest free memory 10.4 GB): the phased
  material compiles, 1,132 items placed, 8 snapshots. Fixed what they showed:
  - earthwork rendered near white: its vertex colors are tuned for the viewer and the level's fixed exposure lifts them
    to white; `corridor_phases.py` now tints the earth instance (`#886d49`), so it renders as sand like the viewer.
  - `snap_phases.py` aimed the finished project at the per-axis median of all traffic (an empty field at the wrong
    height); it now centers on the placed item nearest the middle of the work, and the finished project looks where the
    work of all phases was ("after" view).
  - finished-project cars drove on a terrain-colored road: the model's I-95 NB pavement is a DTM
    (`DTMTriangles_ep_...`) that classifies as terrain, in the viewer too. Not a phasing bug; the sample setup
    (`out/make-i95-workzones.js`, not committed) now sets it to asphalt, and the README says to fix classes in the Model tab.
- Verified: all 8 snapshots looked at (contact sheet `out/phases_unreal_snapshots.jpg`): stages, sand earthwork and
  1:2 slopes, barrier wall, crash cushions, arrow board, crews and equipment at the right scale and yaw, traffic on
  asphalt, finished ramp. Compared with the viewer at the same spots. **Not verified:** opening the level in the editor
  by hand and switching phases there with `cp.show_phase(n)`; a floating base-course slab remains (see Up next).

### 2026-12-27 · Claude Code: phasing part 2, detailed models and the Unreal build run
- `unreal/blender/make_library.py` (Blender 5.3, headless, ~13 s): 62 models named as the viewer's library, in meters,
  +X forward: barrier (F-shape), drum, crash cushion, arrow board (caution bar), 13 machines, light tower, pickup,
  car/suv x9 paints, tractor-trailer x3, workers in 5 poses x 2 vests x 2 hats (skin-modifier bodies, vest stripes,
  gloves, boots, shovel / grade rod + clipboard). `--preview <folder>` renders Eevee previews. No logos or brand names.
- Export: crew items carry `pose`; Unreal looks up `worker_<vest>_<hat>_<pose>` first. Lookup order: your own meshes in
  `/Game/CorridorLibrary/Realistic` > generated (`/Game/CorridorLibrary/Generated`, from `CV_REALISTIC`) > simple.
  `build-phases.ps1` finds Blender, builds `$Work\library\realistic.glb` when missing or older than the script
  (`-Simple` skips, `-Blender` path), `-Snapshots` runs new `snap_phases.py` (wide + near PNG per phase).
- `corridor_phases.py`: phase switching now sets component visibility (saved, seen by scene captures), not the
  editor-only temporary hide; `show_phase(n, save=False)` for scripts.
- Verified: previews of every model looked right (after thickening the workers). First Unreal run on the I-95 export:
  imports OK (151 meshes incl. the 62 detailed), level built, 1,122 items placed, phase 1 shown. Its log showed
  **M_CV_Phased failing to compile**: the PhaseMask default texture was sRGB with a linear-color sampler. Fixed (the
  first phase mask is the default). **Not verified:** the rerun with the fix was stopped by the memory guard at 1.8 GB
  free (the user's PeopleLibrary editor used 24 GB), so the fixed material, the look in Unreal and `snap_phases.py`
  are untested, and the work project's phase materials may be half rebuilt until the next full run.

### 2026-12-27 · Claude Code: construction phasing (work zones) in the viewer, export for Unreal
- New **Phasing** tab (`app/ui/panels/workzones.js`) and `app/phasing/`: phases contain work zones (DXF closed polylines,
  layer names like `PH1_ZoneA` give phase and zone; or drawn on the model); each zone has a stage while under construction
  (clearing, earthwork, base, pavement and structures, final). File roles: proposed, existing roadway, existing ground (TIN).
  Traffic (MOT) alignments: tick them, set phases ("Find by name" reads `PH1-2`, `FINAL`, `3L` from names), lanes, side, direction.
- `compose.js` rasters everything on a 1.5 ft plan grid per phase: a mask (R stage level, G existing, B ground) that the
  shader uses to discard per pixel (`material.js` `phasedMaterials(role)`; the model is never cut), an earthwork mesh with
  1:2 temporary slopes (envelope from not-started zones and from unchanged ground; finished zones only slope to
  not-started ones), sheet-pile shoring where an edge next to traffic drops > 5 ft. `traffic.js`: lanes, barrier wall
  (drums while clearing), crash cushion, arrow board, advance signs and message sign, temporary striping, vehicles.
  `site.js` + `models.js`: equipment by stage and crews (simple procedural models). `preview.js` shows a phase in 3D.
- Saved in `.cdproj` (`phasing` key). `.dxf` files can be dropped. `guessDirection` moved to `app/geom/alignment.js`
  (props.js re-exports it) so the phasing logic has no three.js import.
- Export: Phasing > **Export phases for Unreal** (`unreal-phases.js`): scene.glb split by role/level/class, per-phase
  masks + glb + placements, library.glb, class textures. Unreal: `unreal/build-phases.ps1` → `corridor_phases.py`.
- Verified: geom-test **PASS 153** (31 new phasing checks). In the browser with the I-95 model and sample data: 3 phases
  + finished build in 1.3–3.8 s; checked phases 1–3 up close (paver train on C2, grader on base, barrier wall and crash
  cushion beside US-1 traffic, phase 3 widening with barrier along its full length, temporary striping on shifted lanes).
  Export zip built (42 MB). **Not verified:** the Unreal scripts were not run (an open Unreal editor used 39 GB; only
  1.8 GB free); the drawing tool was not tried by hand; Share (single HTML) with phasing not tried.
- Sample data (I-95, private, never commit): `out/make-i95-workzones.js` writes `out/I95 existing ground sample.xml`
  (synthesized TIN), `out/I95 MOT alignments sample.xml`, `out/I95 work zones sample.dxf`. In the browser console:
  `(await import('/out/make-i95-workzones.js')).setup(cv)` loads them.

### 2026-12-22 · Claude Code: Pixel Streaming trial (Unreal walkthrough in the browser)
- Works on this computer: UE 5.9 with Epic's **UE5.8** web server (pinned commit), VP8, 1280x720. Two viewers at 30 fps each;
  Unreal used about 1.6 processor cores (one viewer) and 3.2 GB. Turning and moving tested with keys.
- `unreal/stream-event.ps1` rewritten: `-Setup` installs without Epic's start script (no TURN relay, no public address lookup, npm
  install scripts off), starts the server directly, new access code each start, separate watch-only address, `-Minutes`, `-Rebuild`,
  memory guard. `unreal/local-only.cjs` makes `-ThisComputerOnly` listen on 127.0.0.1 only (checked).
- Unreal gotchas: `use_default_collision` puts mesh collision back on load (camera was stuck); `PostProcessVolume` is a `Brush`, so
  rebuilds left old exposure volumes behind; with engine plugins off by default, the input classes need `Config/DefaultInput.ini`.
- `-Setup` was run in a second folder from the files already downloaded, not from an empty start.
- **Not verified:** viewers on other computers or phones, the firewall prompt, more than two viewers, NVIDIA/AMD encoding,
  stopping with Enter (only `-Minutes` and a stopped Unreal).

### 2026-12-22 · Claude Code: I-95 360° renders finished
- Rendered views 3 to 5 (ramps A2 and D5, I-95 overview) with `render-360.ps1 -Only "3,4,5"`; lowest free memory 10.2 GB.
  The vehicle on top of the ramp D5 view is gone. No code changes.
- Local only (client model, never commit): `out/360/` (five images + `views-360.json`) and
  `out/I-95 at US-1 with 360 views.html` (38 MB).
- Verified: all five line up with the 3D view at the same spot; the HTML reopened from localhost with all five 360° views,
  trees and traffic, no outside requests, no console errors. **Not verified:** double-clicking the HTML from disk; phones.

### 2026-12-21 · Claude Code: realistic graphics, scenery, 360° views, Unreal scripts
- Graphics: `app/scene/post.js` (contact shading: half-resolution AO from the log depth on a 4x MSAA HDR target; skipped in Fast
  quality), clouds and a sharp 1024 px sky cube (was the blurred PMREM), sun shadows **on by default** with an area that follows
  camera height, relief/anti-repeat/weathering in `material.js` (`uDetail`, `uFeet`, program key `cv-road-v2`), ground plane variation.
  Toggles in Project ▸ Display, saved with the project; older projects keep their saved shadow setting.
- `app/scene/props.js`: trees (on sod/terrain, ≥30 ft from everything else) and moving traffic (lanes found by ray casting pavement
  along alignments with a profile; direction guessed from NB/SB/EB/WB, else with stationing). Off by default, Project ▸ Scenery.
  Not pickable, so measure/sight distance/auto-fit ignore them. Shadow maps redraw only when needed: call
  `env.shadowsDirty()` after changing anything that casts shadows.
- `app/scene/pano.js`: 360° images as saved views (Views ▸ Add 360° images, optional `views-360.json` places them). Bytes in
  `app.panos`, files in `panos/` of the package. `viewer.override` renders another scene instead of the model.
- `app/project/unreal-export.js` + `unreal/`: scene.glb + views.json, render, stitch and streaming scripts (see `unreal/README.md`).
- Rename view now uses the app's dialog instead of `prompt()`.
- Verified: PASS 122; I-95 before/after renders; ~10 ms per frame with everything on (Intel Arc B390, 807×987); compass test image shows
  the right directions; single HTML with a 360° view, trees and traffic reopens with no network requests (served from localhost, not
  double-clicked from disk); 1 s of smooth MP4; stitcher vs a synthetic sphere (mean error 0.5%); PowerShell syntax only.
- Unreal render (UE 5.9, Intel Arc, second windowless process): works end to end. A first full set of five rendered (6144 px, about 4 min);
  after that, vehicles within 60 ft of a saved view are left out of the export and the ground is darker, and views 1 and 2 were re-rendered.
  In the viewer they match the 3D view at the same spot. The memory guard stopped the re-render at view 3 (another editor was opened).
- Unreal gotchas: a scene capture kept its first direction in the editor, so each face gets a new capture actor and
  `capture_scene()` every tick; Lumen made shaded sides of the big merged meshes black, so sky light + SSAO instead.
- **Not verified:** Pixel Streaming; metric projects with scenery; phones.
- Gotchas: in the I-95 FBX the mainline is `DTMTriangles…NB95`, classed as terrain, so I-95 looks like grass and gets no traffic until
  that material is set to Asphalt in Look. The test Unreal project is `Documents\CorridorViewerUnreal` (holds the client model: never commit).

### 2026-12-15 · Claude Code: site redeployed; personal path out of the repo
- The user asked to redeploy the site: merged PR #2 then PR #3 into `main` (on the user's explicit yes; the standing rule
  is still that the user merges). Pages built `1bea803`. Live site checked: `test/geom-test.html` PASS 122, app starts with
  no console errors and serves the new auto-fit code. (The Pages build for the in-between commit shows "failed"; it was
  superseded 9 s later and doesn't matter.)
- `.claude/launch.json` held the user's local folder path and was public: untracked it and gitignored it (the local
  file stays). Replaced the same path in `CLAUDE.md`, `HANDOVER.md` and an old log line; the dev server now runs with
  `--samples ..` from this folder (tested: sample files and range requests served). The path is still in older commits.
- I-95 example files stay off GitHub (the user decided, 2026-12-15).

### 2026-12-15 · Claude Code: auto-fit placement with redundant checks + faster model loading
- New `app/tools/autofit.js`: puts a model on the loaded alignments + profiles (plan shift, rotation, mirror/north flip,
  units, vertical shift). Pavement triangles → 2.5 ft height raster; road-direction histograms (triangle edges) give
  rotation + mirror; FFT cross-correlation of alignments vs pavement gives the shift (per orientation and plausible unit);
  candidates are screened by how well the profiles follow the road surface (Gaussian score, per-alignment sqrt weights so
  a long mainline can't outvote ramps), then a ±0.75° rotation scan and a local polish. Modes: `global` (local coordinates)
  and `verify` (model already overlaps: searches ±30 ft around the current placement).
- Checks listed in Model ▸ Align to alignments (badge + detail each): road surfaces, coordinates, up axis, rotation &
  mirror (vs best other orientation), units, unique match, on the pavement, profile vs road surface, elevations (tZ snaps
  back to 0/current within 0.2 ft), plan and elevation agree, repeatable (rival within 30 ft), each alignment, profiles that
  match (≥2 alignments follow the surface for half their length), change. After applying, **ray casts through the app's own
  `surfaceZ`** must find the surface the fit predicted, or the placement is reverted.
- `fitDecision`: auto-apply only at **high** confidence and when clearly better than the current placement; otherwise a
  toast and Apply / Undo / Run again / Check in place in the panel. Runs once per model on load (`_autoPlaceModels` →
  `_queueFit`, one fit at a time). New `placement.mirror` (`axisRows` negates N) + Mirror checkbox; saved in `.cdproj`.
- Loading: FBX inflate spread over helper workers (nested, falls back to inflating in place), parallel prefetch,
  allocation-free triangulation (same output as before); `yieldUI` uses MessageChannel (setTimeout is throttled in
  background tabs); `tiles.js` numeric tile keys + typed-array vertex renumbering (2× faster, identical output hash);
  `cleanup()` with typed arrays (identical output on a synthetic test).
- Verified: geom-test **PASS 122** (new: FFT vs DFT, correlation shift, orientation, synthetic interchange in local coords
  and rotated 63° + mirrored + meters + Z 100 ft off, verify in place, verify after a 6 ft / 1 ft nudge, wrong roads refused).
  App: I-95 FBX + LandXML auto-placed, high, ~1.2–1.8 s, same placement as the manual fit (ray check 92%); the I-95
  Infraworks OBJ (other export, meters) placed high and agrees with the FBX (median 0.002 ft, 97% within 0.3 ft);
  I-95 geometry rotated 37° + mirrored + meters placed high within 0.46 ft; P5 FBX + I-95 alignments (wrong project)
  refused, low, 3 fails; P5 with no alignments: no fit, no errors; mirrored placement survives `.cdproj` save/reopen with no
  re-fit (identical surface hits). Load A/B old vs new worker, same session: I-95 FBX 2.1 → 1.25 s; P5 FBX (174 MB)
  3.6 → 2.2 s (fresh pages); P5 OBJ ~0.75 s both. Blob-URL worker (as in the single-file export) works with helpers.
- Not verified: the single-file HTML opened from disk with an FBX (see Up next); the UI after a fit on a phone-size screen.
- Gotchas: timings swing 2–3× with other load on this PC (an Unreal Editor process was running), so only compare A/B runs
  made back to back. After editing `autofit.js`, reload the app page (a `?v=` import is a separate module). The test page
  has no import map, so `autofit.js` must not import three.js. Placement values for the real I-95 site stay out of the repo.

### 2026-12-15 · Claude Code: real I-95 LandXML test + label declutter
- `..\i95\I95Alignments.xml` (ORD 10.12, 11 alignments, no `<CoordinateSystem>`) loads in ~3 s with no errors. Every alignment
  got its profile. CRS guessed EPSG:2236. One real geometry warning: BL_Ramp_D5 has gaps of 1.39 ft and 1.26 ft in the file itself.
- `MODLRD_ARD_00-1.fbx` is in **local** XY, but its Z is already real elevation. The FBX header says Y-up, but the geometry
  is Z-up (detection handles it). It is **not** mirrored or rotated: the fit to the real alignments needs 0° and no mirror.
  App auto-placement was ~560 ft off and added a wrong +12.6 ft Z. The correct placement is a pure XY shift with Z 0. It was
  found by searching where profile grades match the road surface: 97% of points on ramps A1/D1/D5 within 0.25 ft.
  The shift values were given to the user in chat, not stored here (public repo).
- Drove BL_RAMP_A1 in the driver view: eye on the pavement, HUD station/grade/curve data correct.
- Fixed: station labels from many alignments piled up on screen. `AlignmentView._updateLabels` now declutters in screen space
  (nearest first, overlapping labels hidden). Overview went to 5 readable labels, driver view to 9. Labels still show through
  walls (no occlusion test). Tests: PASS 110.
- Not verified: driving at offsets on this data; `.cdproj` save/reopen with this placement.

### 2026-12-11 · Claude Code: delete buttons did nothing in embedded browsers
- Cause: removing files/alignments asked with `window.confirm()`. The Claude app's browser pane (and some embedded
  browsers) never shows it and answers Cancel, so nothing was removed. New `askConfirm()` in `app/ui/dom.js` uses
  the app's own dialog; replaced every `confirm()` (Project files, Alignments, Look ▸ Reset classes, opening a `.cdproj`
  over a loaded project — that question now comes before the progress overlay). **Don't use `confirm/alert/prompt`.**
- Browser-checked: remove model, remove LandXML, Cancel keeps the file, remove alignment, Reset classes. Not
  clicked through: opening a `.cdproj` over a loaded project.

### 2026-12-11 · Claude Code: Place by points (models with local coordinates, no alignment needed)
- Model ▸ **Place by points** (the old "Align to alignments" section, now shown even without alignments): pick a
  model point, then its real position by typing grid E/N(/Z), typing or pasting lat/long (converted with the
  project CRS; new `gridFromLatLon` + `parseLatLon` in `app/geo/crs.js`), clicking the aerial photo (XY only),
  clicking another model, or an alignment/station as before. 1 pair = shift, 2+ = shift + rotation.
- `app/tools/registration.js`: aerial/other-model picks; after Apply, if there are no alignments and the model moved
  >5000 units from the scene origin, `app.recenterOn()` (new in `main.js`) moves the origin and reframes; the aerial
  reloads if the model moved off it. Models loaded near 0,0 get `layer.coordsLocal` and a toast pointing to the tool.
- Fixed a stray "null" line in the model card. Tests: PASS 110 (+8 lat/long). Browser-checked with a synthetic
  local OBJ: lat/long pair landed on Daytona Speedway in Esri imagery; an aerial-click second pair solved a 30.0°
  rotation; grid E/N/Z entry placed exactly. Not checked: real ORD files, `.cdproj` save/reopen after recentering.

### 2026-12-11 · Claude Code: push-after-every-change workflow
- User decision: push after each finished change to a branch + PR into `main`; never push to `main` or merge (Pages is public). New rule 6 in `CLAUDE.md`.
- Mac setup: aamenstein-cell is now a collaborator (push works). Installed GitHub CLI 2.107.0 (official release, checksum verified) to `~/.local/bin/gh`; no Homebrew on this Mac. `gh auth login` still to be run by the user.
- `gh` signed in as aamenstein-cell; PR JoshuaBearss/corridor-viewer#1 opened for this branch.

### 2026-12-11 · Claude Code: project coordinate system + Esri aerial imagery
- New `app/geo/crs.js`: detects the CRS from LandXML `<CoordinateSystem>` (epsgCode, WKT, or names such as
  `FL83-EF` / "NAD83 / Florida East (ftUS)"), from a dropped `.prj`, or guesses it from coordinates (Florida
  zones + UTM 16/17, by EPSG area of use; ties go to the last CRS the user picked). Guesses are labeled as such.
- New `app/geo/aerial.js`: one shared imagery layer. Project tab has a Coordinate sys. picker and an
  **Aerial** on/off switch; Tools ▸ Aerial imagery adds Source (Esri World Imagery default, USGS), terrain, margin.
  Esri credit is shown on the viewport while imagery is on. Imagery settings save with the project; imagery is never auto-loaded (privacy).
- `main.js`: models whose coordinates fall inside the project CRS are no longer "auto-placed" next to the
  alignments (they're already in their real place). LandXML whose CRS differs from the project warns.
- Verified: test page `PASS 102` (18 new CRS tests); in the browser, I-95 traced alignment guessed EPSG:2236;
  geometry-test.xml took EPSG:2236 from the file; a test line through Daytona Speedway built from lat/lon
  landed on the speedway in Esri imagery; on/off restores the ground plane; no console errors.
- Not verified: `.prj` drop and model-only guess with a real file (no samples on this Mac); `.cdproj` save/open
  of the new settings; single-file HTML export with the new modules.

### 2026-12-11 · Claude Code: handover doc + restored git
- Added `HANDOVER.md` (full catch-up for new sessions) and pointed `CLAUDE.md` at it.
- The folder move hadn't copied `.git` or `.claude`. Re-linked git to origin/main and restored `.claude/launch.json` from the repo.
- Found on GitHub: the user made the repo **public** and enabled Pages (3 CNAME commits; custom domain removed). Updated `CLAUDE.md` to match.
- Not pushed (push only when asked).

### 2026-12-10 · Claude Code: GitHub repo + shared-folder handoff
- Installed Git and GitHub CLI (winget). Signed in as JoshuaBearss.
- Created private repo github.com/JoshuaBearss/corridor-viewer and pushed `main`. Commits use the GitHub noreply email.
- Added `.gitignore` (secrets, keys, tokens, client model data, `out/`), `CLAUDE.md` (handoff rules), and this file.
- Moved the project into `Documents\claude\3D-Roadway-Visualization` (OneDrive).

### 2026-12-09 · Claude Code: built Corridor Viewer v1
- Built the whole app: FBX/OBJ import (web worker, tiles, BVH picking), LandXML alignments and profiles,
  drive mode (offset, eye height 0-200 ft, speed, pause/look/orbit), linked routes, HUD and minimap,
  measure, sight distance, saved views, video (MP4 via WebCodecs), USGS aerial imagery and terrain (opt-in),
  material classes plus color match, registration of the model to the alignments,
  `.cdproj` packages, and single-file HTML export (works offline from file://).
- Verified in the browser with the sample I-95 FBX, P5 OBJ and P5 FBX (in `..\i95` and `..\p5`). 84/84 tests pass.
- Not verified: the blank-viewer HTML opened by double-click, live WebM recording, and real project LandXML
  (testing used a traced alignment in `test/data/i95-traced.xml`).
- Gotchas: DGN must be exported from ORD to FBX/OBJ. `.ce` (Civil Engine) files are not parsed.
  InfraWorks OBJ aerial textures aren't used. A hidden browser pane throttles fps, so low fps there isn't an app bug.
