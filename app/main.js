// Corridor Viewer - application state and operations.

import * as THREE from 'three';
import { Emitter } from './core/events.js';
import { uid, extOf, basename, stripExt, yieldUI, fmtNum, farFrom } from './core/util.js';
import { lenLabel } from './core/units.js';
import { Viewer } from './scene/viewer.js';
import { Props } from './scene/props.js';
import { PanoViewer, importPanos } from './scene/pano.js';
import { CameraRig } from './scene/camera-rig.js';
import { Coords } from './scene/coords.js';
import { AlignmentView } from './scene/alignment-view.js';
import { MaterialManager } from './model/material.js';
import { importModel, MODEL_EXTENSIONS, cleanup } from './model/importer.js';
import { autoFit, fitDecision, verifyWithRays } from './tools/autofit.js';
import { ModelLayer } from './model/layer.js';
import { parseLandXML } from './geom/landxml.js';
import { HorizontalAlignment } from './geom/alignment.js';
import { VerticalProfile } from './geom/profile.js';
import { RoutePath } from './geom/route.js';
import { DriveController } from './drive/drive.js';
import { createShell } from './ui/shell.js';
import { toast } from './ui/dom.js';
import { AerialController } from './geo/aerial.js';
import { crsFromLandXML, crsFromText, crsLabel, sameGrid, guessCRS, checkCRS, lastUsedEPSG, rememberEPSG, KNOWN_CRS } from './geo/crs.js';

const ALIGN_COLORS = ['#ffd54a', '#ff8a65', '#81d4fa', '#c5e1a5', '#ce93d8', '#ffab91', '#80cbc4', '#f48fb1', '#b0bec5', '#fff59d'];

export class App {
  constructor(root) {
    this.bus = new Emitter();
    this.project = { name: 'Untitled project', units: 'usft', unitsFromFile: false, crs: null, description: '' };
    this.coords = new Coords();
    this.materials = new MaterialManager(this.bus);
    this.alignments = []; // { id, name, h, profiles:[], profileIndex, color, visible, sourceId }
    this.models = []; // ModelLayer
    this.routes = []; // { id, name, segments:[{alignmentId, staFrom, staTo}] }
    this.views = []; // saved viewpoints
    this.panos = new Map(); // 360° images: id -> { bytes, mime }
    this.sources = []; // LandXML sources { id, name, text }
    this.selection = null; // { layer, index }
    this.activeRouteKey = null; // 'a:<alignmentId>' or 'r:<routeId>'
    this.busy = 0;

    this.shell = createShell(this, root);
    this.viewer = new Viewer(this.shell.viewport, this.bus);
    this.viewer.pickables = [];
    this.materials.attachRenderer(this.viewer.renderer);
    this.viewer.env.onDetail = (on) => { this.materials.uniforms.uDetail.value = on ? 1 : 0; };
    const setUnitScale = () => { this.viewer.unitScale = this.project.units === 'm' ? 0.3048 : 1; this.materials.uniforms.uFeet.value = this.viewer.unitScale; };
    this.bus.on('units-changed', setUnitScale);
    this.bus.on('project-changed', setUnitScale);
    this.bus.on('models-changed', () => this.viewer.env.shadowsDirty());
    this.rig = new CameraRig(this.viewer, this.bus);
    this.aerial = new AerialController(this);
    this.alignView = new AlignmentView(this.viewer, this.coords, this.bus);
    this.drive = new DriveController({
      viewer: this.viewer, rig: this.rig, bus: this.bus,
      unitsFn: () => this.project.units,
      toScene: (E, N, Z) => this.coords.toScene(E, N, Z),
      surfaceZ: (E, N, hint) => this.surfaceZ(E, N, hint),
    });
    this.bus.on('classes-changed', () => this.viewer.env.shadowsDirty());
    this.bus.on('camera-mode', () => this._updateVehicle());
    this.bus.on('drive-state', () => this._updateVehicle());
    this.viewer.frameHooks.add(() => {
      const cam = this.viewer.camera.position;
      for (const m of this.models) m.updateLOD(cam);
      const focus = this.rig.mode === 'orbit' || this.rig.mode === 'vehicle' ? this.rig.controls.target : cam;
      this.viewer.env.update(focus);
    });
    this.props = new Props(this);
    this.pano = new PanoViewer(this);
    this.shell.mount();
    this._installDragDrop();
    this._installKeys();
  }

  get units() { return this.project.units; }
  get unitLabel() { return lenLabel(this.project.units); }

  // ---------------------------------------------------------------------------------------------
  // busy / progress
  // ---------------------------------------------------------------------------------------------
  progress(title, phase, frac) { this.shell.progress(title, phase, frac); }
  progressDone() { this.shell.progress(null); }

  async run(title, fn) {
    this.busy++;
    this.progress(title, 'Starting…', 0);
    try { return await fn((phase, f) => this.progress(title, phase, f)); }
    catch (e) { console.error(e); toast(`${title} failed: ${e.message || e}`, 'error', 9000); return null; }
    finally { this.busy--; if (!this.busy) this.progressDone(); }
  }

  // ---------------------------------------------------------------------------------------------
  // files
  // ---------------------------------------------------------------------------------------------
  /** Load any mix of files: models (+mtl/textures), LandXML, project packages. */
  async addFiles(files) {
    files = [...files];
    const byName = new Map(files.map((f) => [f.name.toLowerCase(), f]));
    const proj = files.find((f) => ['cdproj', 'zip'].includes(extOf(f.name)));
    if (proj) { const { openProjectFile } = await import('./project/package.js'); await openProjectFile(this, proj); return; }
    const xmls = files.filter((f) => ['xml', 'landxml'].includes(extOf(f.name)));
    const models = files.filter((f) => MODEL_EXTENSIONS.includes(extOf(f.name)) || extOf(f.name) === 'dgn');
    let images = files.filter((f) => /^(jpe?g|png|webp)$/.test(extOf(f.name)));
    const lists = files.filter((f) => extOf(f.name) === 'json');
    const videos = files.filter((f) => /^(mp4|webm|mov)$/.test(extOf(f.name)));
    const ce = files.filter((f) => extOf(f.name) === 'ce');
    const prjs = files.filter((f) => extOf(f.name) === 'prj');
    for (const f of prjs) await this.loadPrjFile(f);
    for (const f of xmls) await this.loadLandXMLFile(f);
    for (const f of models) await this.loadModelFile(f, byName);
    if (lists.length && images.length) { // 360° images with their positions
      const n = (await importPanos(this, [...lists, ...images])).length;
      if (n) toast(`Added ${n} 360° view${n > 1 ? 's' : ''} to Views.`, 'good');
      images = [];
    }
    if (images.length && !models.length) {
      for (const f of images) await this.materials.library.addImage(f.name, await f.arrayBuffer(), f.type);
      this.materials.updateUniforms();
      toast(`Added ${images.length} texture image(s) to the material library.`, 'good');
      this.bus.emit('textures-changed');
    }
    if (videos.length) this.bus.emit('reference-media', videos[0]);
    if (ce.length) toast('Civil Engine (.ce) files can\'t be read directly. Load an FBX/OBJ export of the model, then use Materials ▸ Color match with a rendered video or image to match the look.', 'warn', 12000);
  }

  /** A .prj (WKT) file next to a model or alignment sets the project coordinate system. */
  async loadPrjFile(file) {
    const c = crsFromText(await file.text(), 'prj');
    if (!c) { toast(`Could not recognize the coordinate system in ${file.name}.`, 'warn', 9000); return; }
    this.setCRS(c);
    toast(`Coordinate system from ${file.name}: ${crsLabel(c)}.`, 'good', 7000);
  }

  /** Set the project coordinate system (all alignments and models are assumed to use it). */
  setCRS(c, { silent = false } = {}) {
    this.project.crs = c || null;
    if (c?.epsg && c.source !== 'guess') rememberEPSG(c.epsg);
    this.bus.emit('project-changed');
    if (!silent) { this._autoPlaceModels(); this.aerial.refresh(); }
  }

  /**
   * After an import: if the project has no coordinate system yet, guess one from the coordinates;
   * if it has one, check the new data falls inside it.
   */
  async _checkCoordinates(bounds, what) {
    if (!bounds) return;
    try {
      if (!this.project.crs) {
        const g = await guessCRS(bounds, this.project.units, lastUsedEPSG());
        if (this.project.crs) return; // set meanwhile (e.g. a LandXML with a coordinate system)
        if (g) {
          this.setCRS({ epsg: g.epsg, name: KNOWN_CRS[g.epsg]?.name || `EPSG:${g.epsg}`, source: 'guess', candidates: g.candidates }, { silent: true });
          toast(`${what} looks like ${crsLabel(this.project.crs)}. If that's wrong, change it in Project ▸ Coordinate system.`, 'info', 10000);
        } else {
          toast(this.alignments.length
            ? `${what} doesn't match a known coordinate system (it may use local coordinates). Set one in Project ▸ Coordinate system to place aerial imagery.`
            : `${what} uses local coordinates, so its real location isn't in the file. Set Project ▸ Coordinate sys., then use Model ▸ Place by points to put it in place.`, 'info', 12000);
        }
        return;
      }
      const r = await checkCRS(this.project.crs, bounds);
      if (!r.ok && !this.alignments.length) toast(`${what} doesn't fall inside ${crsLabel(this.project.crs)} (${r.reason}). It may use local coordinates or a different coordinate system.`, 'warn', 12000);
    } catch (e) { console.warn('coordinate check skipped', e); }
  }

  async loadLandXMLFile(file) {
    const text = await file.text();
    return this.loadLandXMLText(text, file.name);
  }

  loadLandXMLText(text, name, { silent = false, sourceId, presets = null } = {}) {
    let res;
    try { res = parseLandXML(text, { fileName: name }); } catch (e) { toast(`Could not read ${name}: ${e.message}`, 'error', 9000); return null; }
    const src = { id: sourceId || uid('lx'), name, text };
    this.sources.push(src);
    if (!this.project.unitsFromFile && res.units) {
      this.setUnits(res.units, { fromFile: true });
    } else if (res.units && res.units !== this.project.units && !silent) {
      toast(`${name} is in ${res.units}; the project uses ${this.project.units}. Coordinates are used as-is.`, 'warn', 9000);
    }
    const fileCRS = crsFromLandXML(res.crs);
    if (fileCRS) {
      if (!this.project.crs || this.project.crs.source === 'guess') this.setCRS(fileCRS, { silent: true });
      else if (!sameGrid(fileCRS, this.project.crs) && !silent) {
        toast(`${name} uses ${crsLabel(fileCRS)}, but the project is set to ${crsLabel(this.project.crs)}. Coordinates are used as-is — check Project ▸ Coordinate system.`, 'warn', 12000);
      }
    }
    const added = [];
    for (const a of res.alignments) {
      const item = {
        id: uid('al'), name: a.name, desc: a.desc || '', h: a.h, profiles: a.profiles || [],
        profileIndex: Math.max(0, (a.profiles || []).findIndex((p) => !p.surface)),
        color: ALIGN_COLORS[this.alignments.length % ALIGN_COLORS.length], visible: true, sourceId: src.id,
      };
      if (!item.profiles.length) item.profileIndex = -1;
      else if (item.profiles[item.profileIndex]?.surface) item.profileIndex = item.profiles.findIndex((p) => !p.surface);
      const pre = presets ? presets[added.length] : null;
      if (pre) {
        item.id = pre.id || item.id;
        if (pre.color) item.color = pre.color;
        if (pre.visible === false) item.visible = false;
        if (Number.isInteger(pre.profileIndex) && pre.profileIndex < item.profiles.length) item.profileIndex = pre.profileIndex;
      }
      this.alignments.push(item);
      added.push(item);
    }
    if (!this.coords.has() && added.length) {
      const b = this._alignmentBounds(added);
      const mid = added[0];
      const prof = this.profileOf(mid);
      const z = prof ? prof.elevationAt(mid.h.internalStation(mid.h.length / 2)) : 0;
      this.coords.set(Math.round((b.minE + b.maxE) / 2), Math.round((b.minN + b.maxN) / 2), Math.round(Number.isFinite(z) ? z : 0));
      this._onOriginSet();
    }
    const recentered = !silent && added.length > 0 && this.followContent();
    // LandXML surfaces become display layers
    for (const s of res.surfaces || []) this._addSurfaceLayer(s, name);
    for (const a of added) this._drawAlignment(a);
    if (!silent) {
      const w = res.warnings?.length ? ` (${res.warnings.length} warning${res.warnings.length > 1 ? 's' : ''})` : '';
      toast(`Loaded ${added.length} alignment(s) from ${name}${w}.`, added.length ? 'good' : 'warn');
      for (const msg of (res.warnings || []).slice(0, 3)) toast(msg, 'warn', 9000);
    }
    this._autoPlaceModels();
    if (!silent && added.length) this._checkCoordinates(this._alignmentBounds(added), name);
    if (!this.activeRouteKey && added.length) this.setActiveRoute('a:' + added[0].id);
    this.bus.emit('alignments-changed');
    if (recentered || (!silent && added.length && !this.models.length)) this.frameAll();
    return added;
  }

  async loadModelFile(file, companions = new Map(), opts = {}) {
    if (extOf(file.name) === 'dgn') {
      toast('DGN files can\'t be opened in a browser. In OpenRoads Designer use File ▸ Export ▸ FBX (or OBJ) for the 3D model, then load that file here.', 'warn', 12000);
      return null;
    }
    const layer = await this.run(`Loading ${file.name}`, (p) => importModel(file, {
      companions, materials: this.materials, projectUnits: this.project.units, onProgress: p, json: opts.json, id: opts.id,
    }));
    if (!layer) return null;
    layer.unitsAuto = !opts.json;
    const b0 = layer.worldBounds();
    // real-world grids put the project hundreds of thousands of units from 0; local exports sit near 0
    layer.coordsLocal = !!b0 && Math.max(Math.abs((b0.minE + b0.maxE) / 2), Math.abs((b0.minN + b0.maxN) / 2)) < 50000;
    const added = this._addLayer(layer, opts);
    if (!opts.silent) this._checkCoordinates(layer.worldBounds(), layer.name);
    return added;
  }

  /** Add a built model layer to the scene and wire it up. */
  _addLayer(layer, opts = {}) {
    this.models.push(layer);
    this.viewer.content.add(layer.root);
    if (!this.coords.has()) {
      layer.updateMatrix({ origin: [0, 0, 0], units: this.project.units });
      const b = layer.worldBounds();
      this.coords.set(Math.round((b.minE + b.maxE) / 2), Math.round((b.minN + b.maxN) / 2), Math.round(b.minZ));
      this._onOriginSet();
    }
    layer.updateMatrix({ origin: this.coords.origin, units: this.project.units });
    layer.root.visible = layer.visible;
    this._refreshPickables();
    this._updateGround();
    if (!opts.silent) this.followContent();
    if (!opts.silent) {
      const s = layer.stats;
      const extra = [];
      if (s.duplicates) extra.push(`${s.duplicates} duplicate element(s) skipped`);
      if (s.strayTriangles) extra.push(`${s.strayTriangles.toLocaleString()} stray triangle(s) removed`);
      toast(`Loaded ${layer.name}: ${s.drawTriangles.toLocaleString()} triangles in ${s.tiles} tiles${extra.length ? ' — ' + extra.join(', ') : ''}.`, 'good', 7000);
      if (layer.header.mtlMissing) toast(`The OBJ refers to "${layer.header.mtlMissing}", which wasn't loaded. Drop the .mtl together with the .obj for original colors.`, 'warn', 9000);
    }
    layer.bvhReady = this._prepareBVH(layer);
    this._autoPlaceModels();
    this.bus.emit('models-changed');
    if (!opts.silent && !opts.noFrame) this.frameAll();
    return layer;
  }

  _addSurfaceLayer(s, fileName) {
    if (!s.faces?.length) return;
    const P = s.points, F = s.faces;
    const ox = P[0], oy = P[1], oz = P[2];
    const pos = new Float32Array(P.length);
    for (let i = 0; i < P.length; i += 3) { pos[i] = P[i] - ox; pos[i + 1] = P[i + 1] - oy; pos[i + 2] = P[i + 2] - oz; }
    const bbox = [Infinity, Infinity, Infinity, -Infinity, -Infinity, -Infinity];
    for (let i = 0; i < pos.length; i += 3) for (let a = 0; a < 3; a++) { bbox[a] = Math.min(bbox[a], pos[i + a]); bbox[3 + a] = Math.max(bbox[3 + a], pos[i + a]); }
    const material = 'LandXML surface ' + s.name;
    const el = { name: s.name, material, color: null, texture: '', positions: pos, normals: null, indices: Uint32Array.from(F), bbox, fp: 'surf:' + s.name, srcColor8: [255, 255, 255] };
    const layer = new ModelLayer({ id: uid('surf'), name: `${s.name} (surface)`, fileName, format: 'landxml-surface', origin: [ox, oy, oz], elements: [el], header: {} });
    layer.placement = { upAxis: 'z', units: 'same', rotationDeg: 0, scale: 1, tE: 0, tN: 0, tZ: 0 };
    layer.materialOverrides[material] = 'terrain';
    layer.registered = true;
    layer.ctx.units = this.project.units;
    cleanup(layer);
    layer.classify(this.materials);
    layer.buildDisplay(this.materials);
    this.models.push(layer);
    this.viewer.content.add(layer.root);
    if (this.coords.has()) layer.updateMatrix({ origin: this.coords.origin, units: this.project.units });
    this._refreshPickables();
    layer.bvhReady = this._prepareBVH(layer);
  }

  removeModel(id) {
    const i = this.models.findIndex((m) => m.id === id);
    if (i < 0) return;
    const m = this.models[i];
    m.disposeDisplay();
    this.viewer.content.remove(m.root);
    this.models.splice(i, 1);
    if (this.selection?.layer === m) this.select(null);
    this._refreshPickables();
    this._updateGround();
    this.bus.emit('models-changed');
    this.followContent();
    this.viewer.invalidate();
  }

  removeAlignment(id) {
    const i = this.alignments.findIndex((a) => a.id === id);
    if (i < 0) return;
    this.alignView.removeAlignment(id);
    this.alignments.splice(i, 1);
    this.routes.forEach((r) => { r.segments = r.segments.filter((s) => s.alignmentId !== id); });
    if (this.activeRouteKey === 'a:' + id) { this.drive.stop(); this.setActiveRoute(this.alignments[0] ? 'a:' + this.alignments[0].id : null); }
    this.bus.emit('alignments-changed');
    this.bus.emit('routes-changed');
  }

  removeSource(id) {
    for (const a of this.alignments.filter((x) => x.sourceId === id)) this.removeAlignment(a.id);
    this.sources = this.sources.filter((s) => s.id !== id);
    this.bus.emit('alignments-changed');
  }

  setUnits(u, { fromFile = false } = {}) {
    const old = this.project.units;
    this.project.units = u;
    if (fromFile) this.project.unitsFromFile = true;
    for (const m of this.models) {
      if (m.unitsAuto && m.placement.units === old) m.placement.units = u;
      m.updateMatrix({ origin: this.coords.origin || [0, 0, 0], units: u });
    }
    this.bus.emit('units-changed', u);
    this.viewer.invalidate();
  }

  // ---------------------------------------------------------------------------------------------
  // geometry helpers
  // ---------------------------------------------------------------------------------------------
  profileOf(a) {
    if (!a || a.profileIndex < 0) return null;
    const p = a.profiles[a.profileIndex];
    return p && p.valid ? p : null;
  }

  alignmentById(id) { return this.alignments.find((a) => a.id === id) || null; }

  _alignmentBounds(list = this.alignments) {
    let minE = Infinity, minN = Infinity, maxE = -Infinity, maxN = -Infinity;
    for (const a of list) {
      const b = a.h.bbox();
      const bb = Array.isArray(b) ? { minX: b[0], minY: b[1], maxX: b[2], maxY: b[3] } : b;
      minE = Math.min(minE, bb.minX ?? bb.minE ?? bb[0]); minN = Math.min(minN, bb.minY ?? bb.minN);
      maxE = Math.max(maxE, bb.maxX ?? bb.maxE); maxN = Math.max(maxN, bb.maxY ?? bb.maxN);
    }
    return { minE, minN, maxE, maxN };
  }

  _drawAlignment(a) {
    this.alignView.setAlignment({ ...a, profile: this.profileOf(a) }, (E, N, hint) => this.surfaceZ(E, N, hint), this.project.units);
  }

  redrawAlignments() { for (const a of this.alignments) this._drawAlignment(a); this._rebuildActiveRoute(); }

  /** Move the scene origin to (E, N, Z); everything, including the camera and saved views, keeps its real-world place. */
  recenterOn(E, N, Z) {
    const old = this.coords.has() ? new THREE.Vector3() : null;
    const [E0, N0, Z0] = this.coords.origin || [0, 0, 0];
    this.coords.set(Math.round(E), Math.round(N), Math.round(Number.isFinite(Z) ? Z : 0));
    if (old) {
      const d = this.coords.toScene(E0, N0, Z0, old); // where the old origin is now
      this.rig.shift(d);
      const move = (p) => { if (Array.isArray(p)) { p[0] += d.x; p[1] += d.y; p[2] += d.z; } };
      for (const v of this.views) { move(v.camera?.position); move(v.camera?.target); }
    }
    this._onOriginSet();
    if (this.alignments.length) this.redrawAlignments();
    this.bus.emit('origin-changed'); // tools redraw their markers
    this.aerial.refresh();
    this.bus.emit('models-changed'); // scenery, plan map and panels
    this.viewer.invalidate();
  }

  /**
   * Keep the scene origin near what is loaded. It is set by the first file, so after that file is removed, or when
   * real-world alignments follow a model in local coordinates, it can be hundreds of thousands of units away, where
   * graphics precision breaks down. Alignments decide when there are any. Returns true if the origin moved.
   */
  followContent() {
    if (!this.coords.has()) return false;
    const boxes = this.alignments.length ? [this._alignmentBounds()] : this.models.map((m) => m.worldBounds()).filter(Boolean);
    const c = farFrom(this.coords.origin, boxes);
    if (!c) return false;
    const a = this.alignments[0], prof = a && this.profileOf(a);
    const z = prof ? prof.elevationAt(a.h.internalStation(a.h.length / 2)) : Math.min(...boxes.map((b) => b.minZ ?? NaN));
    this.recenterOn(c[0], c[1], z);
    return true;
  }

  _onOriginSet() {
    for (const m of this.models) m.updateMatrix({ origin: this.coords.origin, units: this.project.units });
    this._updateGround();
  }

  _refreshPickables() {
    this.viewer.pickables = this.models.filter((m) => m.visible).flatMap((m) => m.meshes);
  }

  async _prepareBVH(layer) {
    for (const mesh of layer.meshes) {
      if (!mesh.geometry.boundsTree) {
        try { mesh.geometry.computeBoundsTree({ indirect: true, maxLeafTris: 8 }); } catch (e) { console.warn('BVH failed', e); }
        await yieldUI();
      }
    }
    // alignments without profiles follow the model surface
    if (this.alignments.some((a) => !this.profileOf(a))) this.redrawAlignments();
  }

  _updateGround() {
    let minZ = Infinity;
    for (const m of this.models) {
      if (!m.visible || m.format === 'landxml-surface') continue;
      const b = m.worldBounds();
      if (b) minZ = Math.min(minZ, b.minZ);
    }
    if (!Number.isFinite(minZ)) {
      const a = this.alignments[0];
      const p = this.profileOf(a);
      minZ = p ? Math.min(...p.pvis.map((v) => v.elev)) - 15 : this.coords.Z0;
    }
    this.viewer.env.setGroundElevation(minZ - this.coords.Z0 - 1.5);
  }

  /** Visible-surface filter for raycasts. */
  hitFilter = (hit) => {
    const layer = hit.object?.userData?.layer;
    return !!layer && layer.visible && layer.hitVisible(hit, this.materials);
  };

  /** Class key of a raycast hit. */
  hitClass(hit) { return this.materials.classes[hit.object.userData.tile.geometry.getAttribute('classId').array[hit.face.a]]?.key; }

  /** Model surface elevation at (E, N), preferring the surface nearest to zHint. */
  surfaceZ(E, N, zHint) {
    if (!this.viewer.pickables.length || !this.coords.has()) return NaN;
    const top = Number.isFinite(zHint) ? zHint + 25 : this._maxZ() + 10;
    const o = this.coords.toScene(E, N, top);
    const rc = this.viewer.raycaster;
    rc.ray.origin.copy(o);
    rc.ray.direction.set(0, -1, 0);
    rc.near = 0;
    rc.far = Number.isFinite(zHint) ? 400 : 5000;
    const hits = rc.intersectObjects(this.viewer.pickables, false);
    let best = NaN, bd = Infinity;
    for (const h of hits) {
      if (!this.hitFilter(h)) continue;
      const z = h.point.y + this.coords.Z0;
      if (!Number.isFinite(zHint)) return z;
      const d = Math.abs(z - zHint);
      if (d < bd) { bd = d; best = z; }
    }
    return best;
  }

  _maxZ() {
    let z = -Infinity;
    for (const m of this.models) { const b = m.worldBounds(); if (b) z = Math.max(z, b.maxZ); }
    return Number.isFinite(z) ? z : this.coords.Z0 + 500;
  }

  /**
   * Place models on the alignments. A model whose coordinates don't overlap the alignments is first moved roughly
   * into place (bounding boxes), then auto-fit runs every positioning check (app/tools/autofit.js) and applies the
   * result when it is trustworthy. A model that already overlaps is checked in place ("verify"). Models whose
   * coordinates and the alignments' both fall inside the project coordinate system are never moved far: they are
   * in their real place (e.g. a different section of the corridor). Runs once per model; Model ▸ Align to
   * alignments runs it again on request.
   */
  async _autoPlaceModels() {
    if (!this.alignments.length) return;
    const crs = this.project.crs;
    const geo = new Map();
    if (crs) {
      for (const m of this.models) {
        if (m.registered || m.format === 'landxml-surface' || (m.autoPlaced && m.fitTried)) continue;
        const b = m.worldBounds();
        if (b) { try { geo.set(m, (await checkCRS(crs, b)).ok); } catch { /* offline: fall back to overlap test */ } }
      }
    }
    if (!this.alignments.length) return;
    const ab = this._alignmentBounds();
    const alignGeo = [...geo.values()].some(Boolean) ? (await checkCRS(crs, ab).catch(() => ({ ok: false }))).ok : false;
    const span = Math.max(ab.maxE - ab.minE, ab.maxN - ab.minN, 100);
    let moved = false;
    for (const m of this.models) {
      if (m.registered || m.format === 'landxml-surface') continue;
      const b = m.worldBounds();
      if (!b) continue;
      const overlapE = Math.min(b.maxE, ab.maxE) - Math.max(b.minE, ab.minE);
      const overlapN = Math.min(b.maxN, ab.maxN) - Math.max(b.minN, ab.minN);
      const apart = !(overlapE > -span * 0.5 && overlapN > -span * 0.5);
      const real = !!(geo.get(m) && alignGeo); // both in real-world coordinates
      if (apart && real) continue;
      if (apart && !m.autoPlaced) {
        const a = this.alignments[0], prof = this.profileOf(a);
        const zA = prof ? prof.elevationAt(a.h.internalStation(a.h.length / 2)) : NaN;
        m.placement.tE += (ab.minE + ab.maxE) / 2 - (b.minE + b.maxE) / 2;
        m.placement.tN += (ab.minN + ab.maxN) / 2 - (b.minN + b.maxN) / 2;
        if (Number.isFinite(zA)) m.placement.tZ += zA - (b.minZ + (b.maxZ - b.minZ) * 0.3);
        m.autoPlaced = true;
        m.updateMatrix({ origin: this.coords.origin, units: this.project.units });
        this.bus.emit('models-changed');
        this._updateGround();
        moved = true;
      }
      if (!m.fitTried) {
        m.fitTried = true;
        this._queueFit(m, { mode: real ? 'verify' : apart ? 'global' : 'auto', auto: true });
      }
    }
    if (moved && geo.size) this.frameAll(); // the move happened after the import already framed the view
  }

  /** Run auto-fits one at a time (each reads the whole model). */
  _queueFit(layer, opts) {
    this._fitChain = (this._fitChain || Promise.resolve())
      .then(() => (this.models.includes(layer) ? this.autoFitModel(layer, opts) : null))
      .catch((e) => console.error('auto-fit failed', e));
    return this._fitChain;
  }

  /**
   * Run the positioning checks for a model against the alignments and apply the result when it is trustworthy and
   * better than the current placement (or always, with opts.force). The report stays on layer.fitReport for the
   * Model panel. opts: { mode: 'auto' | 'global' | 'verify', force, auto (true when the app started it) }
   */
  async autoFitModel(layer, opts = {}) {
    if (!this.alignments.length || !layer || layer.format === 'landxml-surface') return null;
    const report = await this.run(`Placing ${layer.name} on the alignments`, (p) => autoFit(this, layer, { mode: opts.mode, onProgress: p }));
    if (!report) return null;
    layer.fitReport = report;
    report.decision = fitDecision(report, { force: opts.force });
    if (report.decision.apply) await this.applyFit(layer, { quiet: true });
    this._announceFit(layer, report, opts);
    this.bus.emit('models-changed');
    return report;
  }

  /** Apply layer.fitReport's placement, then confirm it with ray casts on the displayed model (undone if that fails). */
  async applyFit(layer, { quiet = false } = {}) {
    const r = layer.fitReport;
    if (!r?.placement) return;
    const p = r.placement;
    if (p.units !== layer.placement.units) layer.unitsAuto = false;
    this.setPlacement(layer, { units: p.units, scale: p.scale, rotationDeg: p.rotationDeg, mirror: p.mirror, tE: p.tE, tN: p.tN, tZ: p.tZ });
    layer.registered = true;
    layer.autoPlaced = true;
    r.applied = true;
    r.reverted = false;
    await layer.bvhReady;
    const ray = await verifyWithRays(this, r);
    if (ray.status === 'fail') {
      this.setPlacement(layer, { ...r.previous });
      layer.registered = false;
      r.applied = false;
      r.reverted = true;
    }
    if (r.mode === 'global' && r.applied && !['drive', 'look', 'vehicle'].includes(this.rig.mode)) this.frameAll();
    if (!quiet) { this._announceFit(layer, r, {}); this.bus.emit('models-changed'); }
  }

  /** Put the model back where it was before the auto-fit was applied. */
  undoFit(layer) {
    const r = layer.fitReport;
    if (!r?.applied) return;
    r.applied = false;
    layer.registered = false;
    this.setPlacement(layer, { ...r.previous });
    toast(`"${layer.name}" is back where it was before the auto-fit.`, 'info');
  }

  _announceFit(layer, r, opts) {
    const u = this.unitLabel, name = layer.name, sec = (r.ms / 1000).toFixed(1);
    const where = 'Model ▸ Align to alignments lists every check.';
    if (!r.ok) {
      const why = r.checks.find((c) => c.status === 'fail');
      if (opts.auto && r.mode !== 'verify') toast(`"${name}" and the alignments use different coordinates. It was moved roughly into place; automatic placement wasn't possible${why ? ` (${why.detail})` : ''}. Use Model ▸ Align to alignments to register it with point pairs.`, 'warn', 14000);
      else if (!opts.auto) toast(`Auto-fit couldn't run: ${why ? why.detail : 'unknown reason'}`, 'warn', 9000);
      return;
    }
    const m = r.moved, pl = r.placement;
    const parts = [`moved ${fmtNum(m.plan, m.plan > 100 ? 0 : 1)} ${u}`];
    if (Math.abs(m.z) >= 0.05) parts.push(`${m.z > 0 ? 'raised' : 'lowered'} ${fmtNum(Math.abs(m.z), 2)} ${u}`);
    if (Math.abs(pl.rotationDeg) >= 0.01 || Math.abs(m.rotation) >= 0.01) parts.push(`rotated ${fmtNum(pl.rotationDeg, 2)}°`);
    if (pl.mirror && !r.previous.mirror) parts.push('mirrored');
    if (pl.units !== r.previous.units) parts.push(`units ${pl.units}`);
    const ray = r.checks.find((c) => c.key === 'ray');
    if (r.reverted) {
      toast(`Auto-fit for "${name}" failed its final check on the displayed model, so it was undone. ${ray ? ray.detail + ' ' : ''}Use point pairs in Model ▸ Align to alignments.`, 'warn', 14000);
    } else if (r.applied) {
      const warn = ray && ray.status !== 'pass';
      toast(`Placed "${name}" on the alignments (${r.confidence} confidence, ${sec} s): ${parts.join(', ')}. ${warn ? 'The final surface check has a warning. ' : ''}${where}`, warn || r.confidence !== 'high' ? 'warn' : 'good', 12000);
    } else if (r.decision?.confirmed) {
      if (opts.auto && r.mode === 'verify') toast(`Checked "${name}" against the alignments: its placement is confirmed (${Math.round((r.current.elev ?? r.current.cover) * 100)}% of profile points on the road surface).`, 'good', 7000);
      else if (!opts.auto) toast(`"${name}" is already in the right place (${r.decision.reason}). ${where}`, 'good', 8000);
    } else if (r.mode === 'verify') {
      toast(`"${name}" may be slightly off: a placement ${parts.join(', ')} fits the profiles better, but not certainly (${r.decision.reason}). Review it in Model ▸ Align to alignments.`, 'warn', 12000);
    } else {
      toast(`"${name}" uses different coordinates than the alignments. It was moved roughly into place, but the automatic fit isn't certain (${r.decision.reason}). Check it in Model ▸ Align to alignments: Apply the suggestion or add point pairs.`, 'warn', 14000);
    }
  }

  /** Apply a new placement to a model and refresh everything that depends on the surface. */
  setPlacement(layer, patch) {
    Object.assign(layer.placement, patch);
    layer.updateMatrix({ origin: this.coords.origin, units: this.project.units });
    this._updateGround();
    if (this.alignments.some((a) => !this.profileOf(a))) this.redrawAlignments();
    this.drive.touch();
    this.bus.emit('models-changed');
    this.viewer.invalidate();
  }

  sceneBounds() {
    const box = new THREE.Box3();
    for (const m of this.models) {
      if (!m.visible) continue;
      for (const mesh of m.meshes) {
        mesh.updateMatrixWorld();
        const b = mesh.geometry.boundingBox.clone().applyMatrix4(mesh.matrixWorld);
        box.union(b);
      }
    }
    for (const it of this.alignView.items.values()) for (const p of it.points) box.expandByPoint(p);
    return box;
  }

  frameAll() {
    const box = this.sceneBounds();
    if (box.isEmpty()) return;
    if (this.drive.active) this.drive.stop();
    this.rig.frameBox(box);
  }

  // ---------------------------------------------------------------------------------------------
  // selection
  // ---------------------------------------------------------------------------------------------
  select(sel) {
    if (this._selMesh) {
      this._selMesh.parent?.remove(this._selMesh);
      this._selMesh.geometry.dispose();
      this._selMesh = null;
    }
    this.selection = sel;
    if (sel) {
      const g = sel.layer.elementGeometry(sel.index);
      if (g) {
        const mat = new THREE.MeshBasicMaterial({ color: 0x3b9eff, transparent: true, opacity: 0.38, depthTest: true, polygonOffset: true, polygonOffsetFactor: -2, polygonOffsetUnits: -2, side: THREE.DoubleSide });
        this._selMesh = new THREE.Mesh(g, mat);
        this._selMesh.matrixAutoUpdate = false;
        this._selMesh.renderOrder = 5;
        sel.layer.root.add(this._selMesh);
      }
    }
    this.bus.emit('selection-changed', sel);
    this.viewer.invalidate();
  }

  // ---------------------------------------------------------------------------------------------
  // routes & drive
  // ---------------------------------------------------------------------------------------------
  /** Route choices: every alignment, plus user-linked routes. */
  routeOptions() {
    const opts = this.alignments.map((a) => ({ value: 'a:' + a.id, label: a.name }));
    for (const r of this.routes) opts.push({ value: 'r:' + r.id, label: '⛓ ' + r.name });
    return opts;
  }

  buildRoute(key) {
    if (!key) return null;
    const ahead = this.drive.settings.ahead;
    if (key.startsWith('a:')) {
      const a = this.alignmentById(key.slice(2));
      if (!a) return null;
      const h = a.h;
      const seg = { alignment: a, profile: this.profileOf(a), staFrom: ahead ? h.staStart : h.staEnd, staTo: ahead ? h.staEnd : h.staStart };
      return new RoutePath([seg], { name: a.name, step: 2 });
    }
    const r = this.routes.find((x) => 'r:' + x.id === key);
    if (!r || !r.segments.length) return null;
    let segs = r.segments.map((s) => {
      const a = this.alignmentById(s.alignmentId);
      return a ? { alignment: a, profile: this.profileOf(a), staFrom: s.staFrom, staTo: s.staTo } : null;
    }).filter(Boolean);
    if (!ahead) segs = segs.reverse().map((s) => ({ ...s, staFrom: s.staTo, staTo: s.staFrom }));
    return segs.length ? new RoutePath(segs, { name: r.name, step: 2 }) : null;
  }

  setActiveRoute(key, { keepPosition = false } = {}) {
    this.activeRouteKey = key;
    const route = this.buildRoute(key);
    const wasActive = this.drive.active;
    const frac = this.drive.route && keepPosition ? this.drive.d / Math.max(1, this.drive.route.length) : 0;
    this.drive.setRoute(route);
    if (route && keepPosition) this.drive.seek(frac * route.length);
    this.alignView.setRoute(route);
    if (!route && wasActive) this.drive.stop();
    this.bus.emit('route-changed', key);
  }

  _rebuildActiveRoute() {
    if (!this.activeRouteKey) return;
    const d = this.drive.d;
    const route = this.buildRoute(this.activeRouteKey);
    this.drive.setRoute(route, { keepPosition: true });
    if (route) this.drive.seek(Math.min(d, route.length));
    this.alignView.setRoute(route);
  }

  /** Flip travel direction while keeping the current location. */
  setDirection(ahead) {
    if (this.drive.settings.ahead === ahead) return;
    const r = this.drive.route;
    const pos = r ? r.sampleAt(this.drive.d) : null;
    this.drive.settings.ahead = ahead;
    const route = this.buildRoute(this.activeRouteKey);
    this.drive.setRoute(route);
    if (route && pos) this.drive.seek(route.nearest(pos.x, pos.y).d);
    this.alignView.setRoute(route);
    this.bus.emit('drive-settings');
  }

  startDrive() {
    if (!this.drive.route) {
      if (!this.alignments.length) { toast('Load a LandXML file with alignments to drive.', 'warn'); return; }
      this.setActiveRoute(this.activeRouteKey || 'a:' + this.alignments[0].id);
    }
    this.drive.start();
  }

  _updateVehicle() {
    const show = this.drive.active && this.rig.mode !== 'drive' && this.rig.mode !== 'look';
    this.alignView.setVehicle(this.drive.pose, this.project.units, show);
  }

  // ---------------------------------------------------------------------------------------------
  // drag & drop, keys
  // ---------------------------------------------------------------------------------------------
  _installDragDrop() {
    const dz = this.shell.dropzone;
    let depth = 0;
    window.addEventListener('dragenter', (e) => { if (e.dataTransfer?.types?.includes('Files')) { depth++; dz.classList.add('show'); e.preventDefault(); } });
    window.addEventListener('dragleave', () => { depth = Math.max(0, depth - 1); if (!depth) dz.classList.remove('show'); });
    window.addEventListener('dragover', (e) => { if (e.dataTransfer?.types?.includes('Files')) e.preventDefault(); });
    window.addEventListener('drop', (e) => {
      e.preventDefault();
      depth = 0;
      dz.classList.remove('show');
      const files = [...(e.dataTransfer?.files || [])];
      if (files.length) this.addFiles(files);
    });
  }

  _installKeys() {
    window.addEventListener('keydown', (e) => {
      const t = e.target;
      if (t && (t.tagName === 'INPUT' || t.tagName === 'SELECT' || t.tagName === 'TEXTAREA' || t.isContentEditable)) return;
      const d = this.drive, s = d.settings, imp = this.project.units !== 'm';
      const lane = imp ? 12 : 3.6;
      let handled = true;
      switch (e.key) {
        case ' ': if (d.route) { if (!d.active) this.startDrive(); else d.toggle(); } break;
        case 'ArrowUp': s.speed = Math.min(150, s.speed + 5); this.bus.emit('drive-settings'); break;
        case 'ArrowDown': s.speed = Math.max(0, s.speed - 5); this.bus.emit('drive-settings'); break;
        case 'ArrowLeft': s.offset = +(s.offset - lane).toFixed(3); d.touch(); this.bus.emit('drive-settings'); break;
        case 'ArrowRight': s.offset = +(s.offset + lane).toFixed(3); d.touch(); this.bus.emit('drive-settings'); break;
        case 'PageUp': s.height = Math.min(200, s.height + (e.shiftKey ? 25 : 5)); d.touch(); this.bus.emit('drive-settings'); break;
        case 'PageDown': s.height = Math.max(0, s.height - (e.shiftKey ? 25 : 5)); d.touch(); this.bus.emit('drive-settings'); break;
        case 'v': case 'V': if (d.active) { if (d.playing) this.rig.resetLook(); else { this.rig.resetLook(); this.rig.setMode('look'); } } break;
        case 'o': case 'O': if (d.active) { if (d.playing) d.pause('vehicle'); else this.rig.setMode(this.rig.mode === 'vehicle' ? 'look' : 'vehicle'); } break;
        case 'Escape': if (d.active) d.stop(); else this.select(null); break;
        case 'f': case 'F': this.frameAll(); break;
        case 'Home': d.seek(0); break;
        case 'End': d.seek(d.route ? d.route.length : 0); break;
        default: handled = false;
      }
      if (handled) e.preventDefault();
    });
  }
}

// ---- boot ---------------------------------------------------------------------------------------
async function boot() {
  const app = new App(document.getElementById('app'));
  window.cv = app; // handy for debugging from the console
  const q = new URLSearchParams(location.search);
  const embedded = document.getElementById('cv-project');
  try {
    if (embedded) {
      const { openEmbeddedProject } = await import('./project/package.js');
      await openEmbeddedProject(app, embedded);
    } else if (q.get('project')) {
      const r = await fetch(q.get('project'));
      const blob = await r.blob();
      await app.addFiles([new File([blob], basename(q.get('project')))]);
    } else {
      for (const u of q.getAll('landxml')) {
        const t = await (await fetch(u)).text();
        app.loadLandXMLText(t, basename(u));
      }
      for (const u of q.getAll('model')) {
        const r = await fetch(u);
        if (!r.ok) throw new Error(`${u}: HTTP ${r.status}`);
        const blob = await r.blob();
        const companions = new Map();
        for (const c of q.getAll('with')) {
          const cr = await fetch(c);
          if (cr.ok) companions.set(basename(c).toLowerCase(), new File([await cr.blob()], basename(c)));
        }
        await app.loadModelFile(new File([blob], basename(u)), companions);
      }
    }
  } catch (e) {
    console.error(e);
    toast('Startup load failed: ' + (e.message || e), 'error', 9000);
  }
  app.bus.emit('ready');
}

boot();
export { stripExt };
