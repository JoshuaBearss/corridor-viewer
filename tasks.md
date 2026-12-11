# Shared task log: 3D Roadway Visualization

> **Every Claude instance: read this whole file (and `git log --oneline -10`) before starting a task.**
> Rules are in `CLAUDE.md`, under "Handoff rules". Newest entries go on top of each section.

## In progress

_Nothing in progress._

## Up next

- [ ] Test the blank-viewer HTML (Share with nothing loaded) by double-clicking it from disk. Only the
      export step is tested so far.
- [ ] Test live screen recording (WebM) in Tools ▸ Video recording. Only the smooth MP4 export is tested.
- [ ] Load the real LandXML for I-95 and P5 when the user provides it. Check alignment/profile parsing,
      registration of the model to the alignments, and driving at offsets.
- [ ] Check the GitHub Pages site (https://joshuabearss.github.io/corridor-viewer/) loads and works.
- [ ] Ask the user: keep `test/data/i95-traced.*` (traced from the I-95 model) in the now-public repo?
- [ ] Optional: use the CE render colors (color match tool) to set default class colors.

## Done log

### 2026-12-11 · Claude Code: handover doc + restored git
- Added `HANDOVER.md` (full catch-up for new sessions) and pointed `CLAUDE.md` at it.
- The folder move hadn't copied `.git` or `.claude`. Re-linked git to origin/main and restored `.claude/launch.json` from the repo.
- Found on GitHub: the user made the repo **public** and enabled Pages (3 CNAME commits; custom domain removed). Updated `CLAUDE.md` to match.
- Not pushed (push only when asked).

### 2026-12-10 · Claude Code: GitHub repo + shared-folder handoff
- Installed Git and GitHub CLI (winget). Signed in as JoshuaBearss.
- Created private repo github.com/JoshuaBearss/corridor-viewer and pushed `main`. Commits use the GitHub noreply email.
- Added `.gitignore` (secrets, keys, tokens, client model data, `out/`), `CLAUDE.md` (handoff rules), and this file.
- Moved the project into `C:\Users\bears\OneDrive\Documents\claude\3D-Roadway-Visualization`.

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
