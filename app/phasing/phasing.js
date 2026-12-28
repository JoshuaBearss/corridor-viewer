// Construction phasing state: phases, work zones (plan shapes with a stage), the role of each loaded file
// (proposed / existing / existing ground), and the temporary traffic (MOT) alignments used in each phase.
// Everything is stored in world coordinates (E, N), so moving the scene origin changes nothing here.

import { uid } from '../core/util.js';
import { shortMaterialName } from '../model/classes.js';
import { parseDXF, phaseFromLayer, writeDXF } from './dxf.js';
import { tidyRing, ringArea } from './geom2d.js';
import { STAGE_BY_KEY } from './stages.js';
import { guessDirection } from '../geom/alignment.js';

export const ROLES = [
  { key: 'proposed', name: 'Proposed' },
  { key: 'existing', name: 'Existing roadway' },
  { key: 'ground', name: 'Existing ground' },
  { key: 'off', name: 'Always shown' },
];

export const PHASING_DEFAULTS = {
  slope: 2,          // temporary slopes 1:n (vertical:horizontal)
  shoreHeight: 5,    // ft: edges next to traffic with a bigger drop get temporary shoring instead of a slope
  trafficBuffer: 15, // ft: a zone edge this close to a traffic lane edge is "next to traffic"
  cell: 1.5,         // ft: grid used for earthwork, slopes and the phase textures
  devices: true, equipment: true, crews: true, traffic: true, trafficDensity: 0.5,
};

export const MOT_DEFAULTS = { lanes: 2, width: 12, side: 'right', dir: 'ahead', mph: 45 };

/** Is an alignment a temporary traffic (maintenance of traffic) alignment, judging by its name? */
export function looksLikeMOT(name) { return /(^|[^A-Z])(MOT|TCP|TTC|TEMP|TEMPORARY|DETOUR|SHIFT|CROSSOVER)([^A-Z]|$)/i.test(String(name)); }

export class Phasing {
  constructor(app) {
    this.app = app;
    this.phases = []; // { id, name }
    this.zones = []; // { id, name, phaseId, stage, ring: [[E, N]], source }
    this.roles = {}; // model layer id -> role key (missing = guessed)
    this.mot = {}; // alignment id -> { phases: [phaseId], lanes, width, side, dir, mph }
    this.settings = { ...PHASING_DEFAULTS };
    this.view = { on: false, index: 0 }; // index 0..phases.length-1, or phases.length = finished project
    this.result = null; // last composition (compose.js), dropped when anything changes
  }

  changed(what = 'phasing') {
    this.result = null;
    this.app.bus.emit('phasing-changed', what);
  }

  // ---- files --------------------------------------------------------------------------------------
  roleOf(layer) {
    const r = this.roles[layer.id];
    if (r) return r;
    if (layer.format === 'landxml-surface') return 'ground';
    if (/exist/i.test(layer.name)) return 'existing';
    return 'proposed';
  }
  setRole(layer, role) { this.roles[layer.id] = role; this.changed('roles'); }

  // ---- phases and zones ------------------------------------------------------------------------------
  phaseIndex(id) { return this.phases.findIndex((p) => p.id === id); }
  phaseOf(zone) { return this.phases.find((p) => p.id === zone.phaseId) || null; }
  addPhase(name) {
    const p = { id: uid('ph'), name: name || `Phase ${this.phases.length + 1}` };
    this.phases.push(p);
    this.changed('phases');
    return p;
  }
  /** Phase numbered n (1-based), created along with any missing phases before it. */
  phaseNumber(n) {
    while (this.phases.length < n) this.addPhase();
    return this.phases[n - 1];
  }
  removePhase(id) {
    this.phases = this.phases.filter((p) => p.id !== id);
    this.zones = this.zones.filter((z) => z.phaseId !== id);
    for (const m of Object.values(this.mot)) m.phases = m.phases.filter((p) => p !== id);
    this.view.index = Math.min(this.view.index, this.phases.length);
    this.changed('phases');
  }
  movePhase(id, by) {
    const i = this.phaseIndex(id), j = i + by;
    if (i < 0 || j < 0 || j >= this.phases.length) return;
    [this.phases[i], this.phases[j]] = [this.phases[j], this.phases[i]];
    this.changed('phases');
  }
  addZone({ name, phaseId, stage = 'earthwork', ring, source = 'drawn' }) {
    const r = tidyRing(ring);
    if (r.length < 3 || Math.abs(ringArea(r)) < 1) return null;
    const z = { id: uid('wz'), name: name || `Zone ${this.zones.length + 1}`, phaseId: phaseId || this.phases[0]?.id || this.addPhase().id, stage, ring: r, source };
    this.zones.push(z);
    this.changed('zones');
    return z;
  }
  removeZone(id) { this.zones = this.zones.filter((z) => z.id !== id); this.changed('zones'); }
  updateZone(id, patch) { const z = this.zones.find((q) => q.id === id); if (z) { Object.assign(z, patch); this.changed('zones'); } }

  /** Status of a zone in phase index p: 'done' | 'active' | 'future'. */
  statusIn(zone, p) {
    const i = this.phaseIndex(zone.phaseId);
    return i < p ? 'done' : i === p ? 'active' : 'future';
  }
  stageIn(zone, p) {
    const st = this.statusIn(zone, p);
    return st === 'done' ? 'final' : st === 'active' ? zone.stage : null;
  }

  /** Read work zones from DXF text. Layers name the phase and zone ("PH1_ZoneA"); others go to phase 1. */
  importDXF(text, fileName) {
    const r = parseDXF(text), added = [];
    const units = this.app.project.units;
    if (r.units && !((r.units === 'ft' || r.units === 'usft') ? units !== 'm' : r.units === units)) {
      r.warnings.push(`${fileName} says its units are ${r.units}; the project uses ${units}. Coordinates are used as they are.`);
    }
    const used = new Map();
    for (const pl of r.polylines) {
      const { phase, zone } = phaseFromLayer(pl.layer);
      const ph = this.phaseNumber(phase || 1);
      const base = zone || pl.layer || 'Zone';
      const k = (used.get(ph.id + base) || 0) + 1;
      used.set(ph.id + base, k);
      const z = this.addZone({ name: k > 1 ? `${base} (${k})` : base, phaseId: ph.id, stage: 'earthwork', ring: pl.points.map((p) => [p[0], p[1]]), source: fileName });
      if (z) added.push(z);
    }
    if (!r.polylines.length) r.warnings.unshift(`${fileName} has no closed polylines.`);
    return { added, warnings: r.warnings };
  }

  exportDXF() {
    return writeDXF(this.zones.map((z) => {
      const i = this.phaseIndex(z.phaseId);
      return { layer: `PH${i + 1}_${z.name.replace(/\s+/g, '_')}`, points: z.ring };
    }));
  }

  // ---- temporary traffic --------------------------------------------------------------------------------
  motOf(a) { return this.mot[a.id] || null; }
  setMOT(a, patch) {
    if (patch === null) delete this.mot[a.id];
    else this.mot[a.id] = { ...MOT_DEFAULTS, phases: [], ...(this.mot[a.id] || {}), ...patch };
    this.changed('mot');
  }
  /** Alignments named like MOT alignments get a traffic setup, with the phase taken from the name. */
  guessMOT() {
    let n = 0;
    for (const a of this.app.alignments) {
      if (this.mot[a.id] || !looksLikeMOT(a.name)) continue;
      const phases = this.phasesFromName(a.name);
      const lanes = +(a.name.match(/(?:^|[^A-Z0-9])(\d)\s*-?\s*(?:L|LN|LNS|LANES?)(?:[^A-Z]|$)/i)?.[1] || 0);
      this.mot[a.id] = { ...MOT_DEFAULTS, phases, dir: guessDirection(a), mph: /(^|[^A-Z])(I|IH)[\s_-]?\d|interstate|freeway|expressway|turnpike/i.test(a.name) ? 55 : 45, ...(lanes >= 1 && lanes <= 6 ? { lanes } : {}) };
      n++;
    }
    if (n) this.changed('mot');
    return n;
  }
  /** Phases named in an alignment name: "PH2", "PH1-3", "Phase 2 & 3", "FINAL"; none named = every phase. */
  phasesFromName(name) {
    const s = String(name), out = [];
    const m = s.match(/(?:^|[^A-Z])(?:PH(?:ASE)?|STAGE)[\s_.]*(\d{1,2})(?:[\s_.]*(?:-|TO|&|AND|,)[\s_.]*(\d{1,2}))?/i);
    if (m) { const a = +m[1], b = m[2] ? +m[2] : a; for (let n = Math.min(a, b); n <= Math.max(a, b); n++) out.push(this.phaseNumber(n).id); }
    if (/(^|[^A-Z])(FINAL|ULTIMATE|FINISHED)([^A-Z]|$)/i.test(s)) out.push('final');
    return out.length ? out : this.phases.map((p) => p.id);
  }

  /** Traffic alignments used in phase index p. */
  motIn(p) {
    const ph = this.phases[p];
    return this.app.alignments.filter((a) => { const m = this.mot[a.id]; return m && (ph ? m.phases.includes(ph.id) : m.phases.includes('final')); });
  }

  // ---- proposed elements -------------------------------------------------------------------------------
  /** Short names of the proposed materials, for the stage table in the panel. */
  proposedMaterials() {
    const out = new Map();
    for (const m of this.app.models) {
      if (this.roleOf(m) !== 'proposed') continue;
      for (const el of m.elements) out.set(shortMaterialName(el.material), (out.get(shortMaterialName(el.material)) || 0) + el.indices.length / 3);
    }
    return out;
  }

  // ---- save / open -----------------------------------------------------------------------------------
  toJSON() {
    return {
      phases: this.phases, zones: this.zones, roles: this.roles, mot: this.mot, settings: this.settings,
      view: { index: this.view.index },
    };
  }
  fromJSON(j) {
    this.phases = j?.phases || [];
    this.zones = (j?.zones || []).filter((z) => z.ring?.length >= 3).map((z) => ({ ...z, stage: STAGE_BY_KEY[z.stage] ? z.stage : 'earthwork' }));
    this.roles = j?.roles || {};
    this.mot = j?.mot || {};
    this.settings = { ...PHASING_DEFAULTS, ...(j?.settings || {}) };
    this.view = { on: false, index: Math.min(j?.view?.index || 0, this.phases.length) };
    this.changed('open');
  }
}
