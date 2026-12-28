// Construction stages and which proposed elements each stage has built. Pure JS.
//
// A zone under construction is at one stage. Proposed elements carry a level: an element shows once the zone's
// stage level reaches it. Earthwork (level 1) has no proposed elements: the ground is shown as graded dirt.

export const STAGES = [
  { key: 'clearing', name: 'Clearing and grubbing', level: 0, hint: 'Existing ground stripped; nothing built yet' },
  { key: 'earthwork', name: 'Earthwork (embankment / excavation)', level: 1, hint: 'Graded to subgrade, 1:2 temporary slopes at the edges' },
  { key: 'base', name: 'Base', level: 2, hint: 'Aggregate base and stabilized subgrade in place' },
  { key: 'pavement', name: 'Pavement and structures', level: 3, hint: 'Structural asphalt, concrete, curbs, walls and barriers' },
  { key: 'final', name: 'Final surface', level: 4, hint: 'Friction course, striping, signs, sod and guardrail' },
];
export const STAGE_BY_KEY = Object.fromEntries(STAGES.map((s) => [s.key, s]));
export const FINAL_LEVEL = 4;

// Ordered (first match wins) on the element's short material name; otherwise by class.
const MATERIAL_LEVELS = [
  [/friction|top.?course|wearing|\bfc[-_ ]?\d|open.?graded|stencil|strip|pavement.?mark|sign|signal|guard.?rail|sod|grass|seed|mulch|landscap/i, 4],
  [/aggregate|\bagg\b|base.?typ|limerock|stabiliz|subgrade|graded.?aggregate|crushed|\bgab\b/i, 2],
  [/asph|binder|leveling|base.?course|structural|\bsp[-_ ]?\d|concrete|conc[._ ]|curb|gutter|sidewalk|barrier|wall|bridge|deck|pier|abut|girder|substruct|culvert|pipe|inlet/i, 3],
];
const CLASS_LEVELS = {
  asphalt: 3, concrete: 3, sidewalk: 3, barrier: 3, aggregate: 2, steel: 4, sod: 4, terrain: 4, water: 4,
  stripeWhite: 4, stripeYellow: 4, signs: 4, construction: 4, other: 4,
};

/** Stage level (0..4) at which a proposed element appears. */
export function elementLevel(shortName, classKey) {
  if (isPermanentStriping(classKey)) return 4.5;
  for (const [re, lvl] of MATERIAL_LEVELS) if (re.test(shortName) || re.test(shortName.replace(/_/g, ' '))) return lvl;
  return CLASS_LEVELS[classKey] ?? 4;
}

// Surfaces that make up the proposed grade (sampled for earthwork); bridges and walls stand above it.
const STRUCTURE = /bridge|deck|girder|pier|abut|substruct|retaining|wall|barrier|parapet|sign|signal|pole|mast|luminaire|traffic|hardscape/i;

/** Permanent striping is hidden under temporary traffic lanes (level 4.5: above the friction course). */
export function isPermanentStriping(classKey) { return classKey === 'stripeWhite' || classKey === 'stripeYellow'; }
export const EARTH_CLASSES = new Set(['sod', 'terrain', 'water']);
export const PAVE_CLASSES = new Set(['asphalt', 'concrete', 'sidewalk', 'aggregate']);

/** How a proposed element is used for the grade rasters: 'earth', 'pave', or null (ignored). */
export function gradeRole(shortName, fullName, classKey) {
  if (STRUCTURE.test(fullName) || STRUCTURE.test(shortName)) return null;
  if (EARTH_CLASSES.has(classKey)) return 'earth';
  if (PAVE_CLASSES.has(classKey)) return 'pave';
  return null;
}
