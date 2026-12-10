// Material classes (what an element "is": asphalt, concrete, sod...) and the rules that assign them.

import { rgbToHsv } from '../core/util.js';

export const MAX_CLASSES = 32;
export const HIDDEN_CLASS_ID = 255; // written into vertices of individually hidden elements

/**
 * Class fields:
 *  key, name, color (sRGB hex), rough (0..1), metal (bool), tex (texture library key or ''),
 *  scale (texture repeat size in world units), texStrength (0..1), useSource (multiply by the file's own color),
 *  visible, castShadow
 *  preferTextures: source texture file names that suit this class (picked automatically when present)
 */
export const DEFAULT_CLASSES = [
  { key: 'asphalt', name: 'Asphalt', color: '#3a3c40', rough: 0.92, tex: 'proc:asphalt', scale: 6, texStrength: 0.8, preferTextures: ['asphalt_top_course.jpg'] },
  { key: 'concrete', name: 'Concrete', color: '#c4c2bc', rough: 0.85, tex: 'proc:concrete', scale: 10, texStrength: 0.7, preferTextures: ['concrete.jpg', 'concrete_pavement.jpg'] },
  { key: 'sidewalk', name: 'Sidewalk / curb', color: '#cfccc4', rough: 0.85, tex: 'proc:concrete', scale: 8, texStrength: 0.6, preferTextures: ['concrete_sidewalk.jpg', 'concrete_curb_and_gutter.jpg'] },
  { key: 'barrier', name: 'Barrier / wall', color: '#b9b7b1', rough: 0.8, tex: 'proc:concrete', scale: 10, texStrength: 0.6, preferTextures: ['concrete_barrier.jpg', 'concrete_retaining_wall_1.jpg'] },
  { key: 'sod', name: 'Sod / grass', color: '#4e7f2a', rough: 0.95, tex: 'proc:grass', scale: 8, texStrength: 0.9, preferTextures: ['grass_areas.jpg', 'grass_areas_2.jpg'] },
  { key: 'stripeWhite', name: 'Striping (white)', color: '#ecece6', rough: 0.6, tex: '', scale: 4, texStrength: 0 },
  { key: 'stripeYellow', name: 'Striping (yellow)', color: '#e3b51e', rough: 0.6, tex: '', scale: 4, texStrength: 0 },
  { key: 'aggregate', name: 'Aggregate / base', color: '#8f8676', rough: 0.95, tex: 'proc:gravel', scale: 4, texStrength: 0.8, preferTextures: ['aggr_base_1.jpg'] },
  { key: 'steel', name: 'Steel / guardrail', color: '#a3a8ad', rough: 0.45, metal: true, tex: 'proc:steel', scale: 4, texStrength: 0.5, preferTextures: ['steel_galvanized.jpg', 'steel.jpg'] },
  { key: 'water', name: 'Water', color: '#5d7c8c', rough: 0.08, tex: 'proc:water', scale: 30, texStrength: 0.3 },
  { key: 'terrain', name: 'Terrain / existing ground', color: '#77804f', rough: 0.95, tex: 'proc:grass', scale: 12, texStrength: 0.6 },
  { key: 'signs', name: 'Signs / signals', color: '#ffffff', rough: 0.5, tex: '', scale: 4, texStrength: 0, useSource: true },
  { key: 'construction', name: 'Construction lines / design aids', color: '#ffd54a', rough: 0.8, tex: '', scale: 4, texStrength: 0, useSource: true, visible: false },
  { key: 'other', name: 'Other (original colors)', color: '#ffffff', rough: 0.8, tex: '', scale: 4, texStrength: 0, useSource: true },
];

/** Ordered rules; first match wins. `field`: 'material' | 'name' | 'texture' | 'any'. */
export const DEFAULT_RULES = [
  // InfraWorks terrain tiles carry aerial photos named like "4_02_1.5B9E5B19B796....jpg"
  { pattern: '^\\d+_\\d+_\\d+\\.[0-9a-f]{16,}\\.(jpe?g|png)$', field: 'texture', cls: 'terrain' },
  // ORD construction-class geometry and annotation that renderings leave out
  { pattern: '^(const(ruction)?[ _]?(lines?|limits?|class)|clip[ _]?border|non[ _]?plotting|design[ _]?aid)', field: 'material', cls: 'construction' },
  { pattern: 'stencil.*255_255_0(?!\\d)|yellow', field: 'any', cls: 'stripeYellow' },
  { pattern: 'stencil|strip(e|ing)|pavement.?mark|skip.?line|lane.?line|edge.?line|raised.?pavement', field: 'any', cls: 'stripeWhite' },
  { pattern: 'asph|hma|bitum|friction|leveling|binder|milling|overlay|blacktop|shldr.?paved|paved.?sh(ou)?ld', field: 'any', cls: 'asphalt' },
  { pattern: 'aggregate|\\bagg\\b|base_typ|limerock|stabiliz|subgrade|gravel|shell', field: 'any', cls: 'aggregate' },
  { pattern: 'sidewalk|curb|gutter|driveway|ped(estrian)?_|detectable|ada.?ramp', field: 'any', cls: 'sidewalk' },
  { pattern: 'barrier|parapet|retaining|wall|mse|jersey|f.?shape|single.?slope|noise', field: 'any', cls: 'barrier' },
  { pattern: 'concrete|conc[._ ]|\\bpcc\\b|cement|bridge|deck|pier|abut|footing|girder|culvert|headwall|endwall', field: 'any', cls: 'concrete' },
  { pattern: 'grass|\\bsod\\b|turf|seed|lawn|vegetat|landscap|mulch', field: 'any', cls: 'sod' },
  { pattern: 'guard.?rail|steel|metal|galvan|cable.?rail|\\bpost\\b|pole|mast.?arm|luminaire', field: 'any', cls: 'steel' },
  { pattern: 'water|pond|lake|river|canal|stream', field: 'any', cls: 'water' },
  { pattern: 'dtm|terrain|existing.?ground|\\beg\\b|topo|\\btin\\b|ground', field: 'any', cls: 'terrain' },
  { pattern: 'sign|signal|gscolor|gsbw|gsoutline|charcoal', field: 'any', cls: 'signs' },
];

export function cloneDefaultClasses() {
  return DEFAULT_CLASSES.map((c) => ({ visible: true, castShadow: true, metal: false, useSource: false, ...c, preferTextures: [...(c.preferTextures || [])] }));
}
export function cloneDefaultRules() { return DEFAULT_RULES.map((r) => ({ ...r })); }

const GENERIC_NAME = /^(mat(erial)?[-_ ]?\d+([-_]\d+)*|default|\(no material\)|none|node_\d+(_\d+)*)$/i;

/** Material part used for rules: ORD exports look like "Asphalt_Top_Course__FILE.dgn_Model_..." */
export function materialKey(name) { return String(name || ''); }

/** Short display name for an ORD/MicroStation material: "Asphalt_Top_Course__X.dgn_..." -> "Asphalt Top Course". */
export function shortMaterialName(name) {
  const s = String(name || '');
  let base;
  // copies from reference attachments: "Grass_Areas_Ref-2_File.dgn_...", "Grass_Areas_2_-7_File.dgn_..."
  const ref = s.match(/^(.+?)_(?:Ref(?:-\d+)?|-\d+)_/i);
  if (ref) base = ref[1];
  else {
    const cut = s.indexOf('__');
    base = cut > 0 ? s.slice(0, cut) : s.replace(/_[A-Z0-9_-]+\.dgn.*$/i, '');
  }
  base = base.replace(/_+/g, ' ').trim();
  return base || s;
}

/** The DGN file a material came from ("Grass_Areas__MODLRD_Pond_01.dgn_..." -> "MODLRD_Pond_01"), or ''. */
export function materialSource(name) {
  const m = String(name || '').match(/(?:__|_Ref(?:-\d+)?_|_-\d+_)(.+?)\.dgn/i);
  return m ? m[1] : '';
}

/**
 * Pick a class for an element.
 * @param {{name:string, material:string, color:number[]|null, texture:string}} el
 * @param {Array} rules  ordered rules
 * @param {Array} classes
 * @param {{useColor:boolean}} opts
 */
export function classifyElement(el, rules, classes, opts = {}) {
  const idx = (key) => classes.findIndex((c) => c.key === key);
  const mat = el.material || '', nm = el.name || '', tex = el.texture || '';
  // Pass 1 looks only at the material's own name ("DTMTriangles"), pass 2 at the full string, which also
  // contains the source DGN file name ("..._Pond_01.dgn") — useful as a hint, but it must not win over the material.
  // Underscores become spaces so \b word boundaries work ("Sod__X.dgn").
  const short = shortMaterialName(mat);
  const tidy = (s) => s.replace(/_/g, ' ');
  for (const full of [false, true]) {
    const m = full ? mat : short;
    for (const r of rules) {
      let re;
      try { re = new RegExp(r.pattern, 'i'); } catch { continue; }
      const hay = r.field === 'material' ? m : r.field === 'name' ? nm : r.field === 'texture' ? tex : `${m} ${nm} ${tex}`;
      if (re.test(hay) || (r.field !== 'texture' && re.test(tidy(hay)))) {
        let key = r.cls;
        // stencils/striping come in one material name for both colors; the diffuse color or name suffix tells them apart
        if (key === 'stripeWhite' && (isYellow(el.color) || /_255_255_0(?!\d)/.test(mat))) key = 'stripeYellow';
        const i = idx(key);
        if (i >= 0) return i;
      }
    }
  }
  if (opts.useColor !== false && el.color && (GENERIC_NAME.test(mat) || !mat)) {
    const guess = classifyByColor(el.color);
    if (guess) { const i = idx(guess); if (i >= 0) return i; }
  }
  const o = idx('other');
  return o >= 0 ? o : 0;
}

function isYellow(rgb) {
  if (!rgb) return false;
  const [h, s, v] = rgbToHsv(rgb);
  return h >= 38 && h <= 66 && s > 0.5 && v > 0.5;
}

/** Guess a class from an sRGB diffuse color (used for generic material names, e.g. InfraWorks "mat_12"). */
export function classifyByColor(rgb) {
  const [h, s, v] = rgbToHsv(rgb);
  if (s > 0.25 && h >= 180 && h <= 250 && v > 0.25) return 'water';
  if (s > 0.18 && h >= 65 && h < 170) return 'sod';
  if (s > 0.18 && h >= 20 && h < 65 && v < 0.75) return 'terrain';
  if (s < 0.16) {
    if (v < 0.42) return 'asphalt';
    if (v > 0.62) return 'concrete';
  }
  return null;
}
