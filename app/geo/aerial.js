// Aerial imagery layer: one shared on/off switch used by the Project and Tools panels.
// Opt-in only: turning it on downloads map tiles for the project area, which reveals the location to the
// tile servers. Settings are kept in app.project.imagery (saved with the project); the imagery itself is not,
// and it is never loaded automatically.

import { h, toast } from '../ui/dom.js';
import { crsLabel } from './crs.js';

export const IMAGERY_DEFAULTS = { source: 'esri', terrain: true, margin: 1500, shift: 0 };

export class AerialController {
  constructor(app) {
    this.app = app;
    this.layer = null; // result of buildImageryMesh
    this.loading = false;
    this.credit = h('div', { class: 'imagery-credit', style: { display: 'none' } });
    app.shell.viewport.append(this.credit);
  }

  get settings() {
    const p = this.app.project;
    if (!p.imagery) p.imagery = { ...IMAGERY_DEFAULTS };
    for (const [k, v] of Object.entries(IMAGERY_DEFAULTS)) if (p.imagery[k] === undefined) p.imagery[k] = v;
    return p.imagery;
  }

  get on() { return !!this.layer; }

  /** Area to cover: alignments plus visible models, in project coordinates. */
  bounds() {
    const app = this.app;
    let minE = Infinity, minN = Infinity, maxE = -Infinity, maxN = -Infinity;
    const add = (b) => { if (!b) return; minE = Math.min(minE, b.minE); minN = Math.min(minN, b.minN); maxE = Math.max(maxE, b.maxE); maxN = Math.max(maxN, b.maxN); };
    if (app.alignments.length) add(app._alignmentBounds());
    for (const m of app.models) if (m.visible && m.format !== 'landxml-surface') add(m.worldBounds());
    return Number.isFinite(minE) ? { minE, minN, maxE, maxN } : null;
  }

  async set(on) { return on ? this.load() : this.remove(); }

  async load() {
    const app = this.app, s = this.settings;
    if (this.loading) return false;
    if (!app.project.crs) { toast('Set the coordinate system first (Project ▸ Coordinate system) so the imagery lands in the right place.', 'warn', 9000); return false; }
    const bounds = this.bounds();
    if (!bounds) { toast('Load alignments or a model first.', 'warn'); return false; }
    this.loading = true;
    app.bus.emit('imagery-changed');
    try {
      const flatZ = app.viewer.env.groundElevation + app.coords.Z0;
      const res = await app.run('Loading aerial imagery', async (p) => {
        const { buildImageryMesh } = await import('./imagery.js');
        return buildImageryMesh({ crs: app.project.crs, source: s.source, bounds, units: app.units, margin: s.margin, terrain: s.terrain, terrainShift: -Math.abs(s.shift || 0), flatZ, coords: app.coords, onProgress: (f) => p('Downloading tiles…', f) });
      });
      if (!res) return false;
      this._dispose();
      this.layer = res;
      app.viewer.overlays.add(res.mesh);
      app.viewer.env.ground.visible = false;
      this.credit.textContent = res.attribution;
      this.credit.style.display = '';
      s.on = true;
      app.viewer.invalidate();
      toast(`Aerial imagery loaded (${crsLabel(app.project.crs)}).`, 'good');
      return true;
    } finally {
      this.loading = false;
      app.bus.emit('imagery-changed');
    }
  }

  remove() {
    this._dispose();
    this.settings.on = false;
    this.app.bus.emit('imagery-changed');
    return true;
  }

  /** Rebuild with the current settings if imagery is showing (e.g. after the coordinate system changed). */
  async refresh() { if (this.layer) return this.load(); return false; }

  _dispose() {
    if (!this.layer) return;
    const app = this.app, mesh = this.layer.mesh;
    app.viewer.overlays.remove(mesh);
    mesh.geometry.dispose(); mesh.material.map?.dispose(); mesh.material.dispose();
    this.layer = null;
    this.credit.style.display = 'none';
    app.viewer.env.ground.visible = app.viewer.env.settings.ground;
    app.viewer.invalidate();
  }
}
