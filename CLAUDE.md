# 3D Roadway Visualization (Corridor Viewer)

This folder is shared by several Claude instances (Claude Code and Claude Cowork) and by people.
**`tasks.md` is the handoff log between them.** New to the project? Read `HANDOVER.md` first.

## Handoff rules: follow these every time

1. **Before starting any task**, read `tasks.md` from top to bottom. Also run `git log --oneline -10`
   and `git status`. Find out what the last instance built, what is in progress, and what it left
   for you. If someone else has a task marked *In progress* that overlaps yours, stop and ask the
   user before touching those files.
2. **When you start**, add your task under **In progress** with the date, who you are
   (`Claude Code` or `Claude Cowork`), and the files you expect to touch.
3. **When you finish (or stop)**, move the task from **In progress** into **Done log**, newest first. Say:
   - what you built or changed, and the main files
   - how you verified it (tests run, what you checked in the browser), and what is *not* verified
   - anything the next instance must know (gotchas, half-done work, decisions the user made)
   Then update **Up next**: remove what you finished and add follow-ups you found.
4. Keep entries short and factual. Don't delete other instances' entries. Trim Done log entries
   older than ~30 days into a one-line summary each.
5. Commit `tasks.md` together with the work it describes.
6. **Push after every finished change** (the user decided this on 2026-12-11): push the working branch and open
   a pull request into `main`, or update the existing one (`gh pr create` / plain `git push`). **Never push to
   `main` directly and never merge**: `main` is the live public GitHub Pages site, so the user merges each PR.
   Before pushing, check `git diff --cached` for anything that must not be public (see "Never commit", plus
   personal paths such as a local `.claude/launch.json`).

## Project quick facts

- Plain browser app: ES modules, no build step, no npm. Libraries (three.js, three-mesh-bvh, fflate)
  come from jsDelivr through the import map in `index.html`.
- Run locally from this folder: `python -I dev/serve.py --port 5173 --samples ..` (the parent folder holds the sample
  data, `i95\` and `p5\`), then open http://localhost:5173. Your local `.claude/launch.json` (gitignored, not in the
  repo) has it as `corridor-viewer`. Keep personal paths out of committed files.
- Tests: open http://localhost:5173/test/geom-test.html. The page title must read `PASS <n>`.
- End users install nothing: they get a single `.html` file (Share button) or a `.cdproj` package (Save).
- Code map: `app/geom` (LandXML, alignments, profiles, routes), `app/model` (FBX/OBJ import, material
  classes, tiles), `app/scene` (viewer, camera, environment), `app/drive`, `app/tools`, `app/ui`,
  `app/project` (package + single-file export).
- Coordinates: world (E, N, Z); scene x = E-E0, y = Z-Z0, z = -(N-N0).

## Never commit

`.env` files, API keys, tokens, client model/project data (`.fbx .obj .dgn .ce .cdproj`) or `out/`.
`.gitignore` already blocks these; don't override it. Repo: github.com/JoshuaBearss/corridor-viewer (**public**, GitHub Pages on `main`).
