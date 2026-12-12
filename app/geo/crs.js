// Project coordinate system: detect it from LandXML / .prj files or names, guess it from coordinates,
// and turn it into a proj4 definition. proj4 itself is loaded lazily from the CDN.
//
// A project CRS object looks like { epsg?: number, name: string, wkt?: string, source: 'file'|'prj'|'user'|'guess' }.

const PROJ4_URL = 'https://cdn.jsdelivr.net/npm/proj4@2.12.1/+esm';

const FL_E = '+proj=tmerc +lat_0=24.33333333333333 +lon_0=-81 +k=0.999941177 +x_0=200000.0001016002 +y_0=0 +ellps=GRS80 +towgs84=0,0,0,0,0,0,0';
const FL_W = '+proj=tmerc +lat_0=24.33333333333333 +lon_0=-82 +k=0.999941177 +x_0=200000.0001016002 +y_0=0 +ellps=GRS80 +towgs84=0,0,0,0,0,0,0';
const FL_N = '+proj=lcc +lat_1=30.75 +lat_2=29.58333333333333 +lat_0=29 +lon_0=-84.5 +x_0=600000 +y_0=0 +ellps=GRS80 +towgs84=0,0,0,0,0,0,0';
const FT = ' +units=us-ft +no_defs', M = ' +units=m +no_defs';
const FL_E_M = FL_E.replace('200000.0001016002', '200000');
const FL_W_M = FL_W.replace('200000.0001016002', '200000');

// Areas of use from the EPSG registry: [west lon, south lat, east lon, north lat].
const AREA = {
  E: [-82.33, 24.41, -79.97, 30.83],
  W: [-83.34, 26.27, -81.13, 29.6],
  N: [-87.63, 29.21, -82.04, 31.01],
  UTM16: [-90, 0, -84, 84],
  UTM17: [-84, 0, -78, 84],
};

/** Coordinate systems offered in the picker and used for guessing. Others can be entered by EPSG code. */
export const KNOWN_CRS = {
  2236: { name: 'NAD83 / Florida East (ftUS)', def: FL_E + FT, area: AREA.E, units: 'usft', guess: true },
  2237: { name: 'NAD83 / Florida West (ftUS)', def: FL_W + FT, area: AREA.W, units: 'usft', guess: true },
  2238: { name: 'NAD83 / Florida North (ftUS)', def: FL_N + FT, area: AREA.N, units: 'usft', guess: true },
  2881: { name: 'NAD83(HARN) / Florida East (ftUS)', def: FL_E + FT, area: AREA.E, units: 'usft' },
  2882: { name: 'NAD83(HARN) / Florida West (ftUS)', def: FL_W + FT, area: AREA.W, units: 'usft' },
  2883: { name: 'NAD83(HARN) / Florida North (ftUS)', def: FL_N + FT, area: AREA.N, units: 'usft' },
  6438: { name: 'NAD83(2011) / Florida East (ftUS)', def: FL_E + FT, area: AREA.E, units: 'usft' },
  6443: { name: 'NAD83(2011) / Florida West (ftUS)', def: FL_W + FT, area: AREA.W, units: 'usft' },
  6441: { name: 'NAD83(2011) / Florida North (ftUS)', def: FL_N + FT, area: AREA.N, units: 'usft' },
  26958: { name: 'NAD83 / Florida East (m)', def: FL_E_M + M, area: AREA.E, units: 'm', guess: true },
  26959: { name: 'NAD83 / Florida West (m)', def: FL_W_M + M, area: AREA.W, units: 'm', guess: true },
  26960: { name: 'NAD83 / Florida North (m)', def: FL_N + M, area: AREA.N, units: 'm', guess: true },
  26916: { name: 'NAD83 / UTM zone 16N', def: '+proj=utm +zone=16 +ellps=GRS80 +towgs84=0,0,0,0,0,0,0' + M, area: AREA.UTM16, units: 'm', guess: true },
  26917: { name: 'NAD83 / UTM zone 17N', def: '+proj=utm +zone=17 +ellps=GRS80 +towgs84=0,0,0,0,0,0,0' + M, area: AREA.UTM17, units: 'm', guess: true },
};

const ZONE_CODES = {
  // zone -> { NAD83: [ftUS, m], HARN: [ftUS], 2011: [ftUS] }
  E: { nad83: [2236, 26958], harn: [2881, null], y2011: [6438, null] },
  W: { nad83: [2237, 26959], harn: [2882, null], y2011: [6443, null] },
  N: { nad83: [2238, 26960], harn: [2883, null], y2011: [6441, null] },
};

/**
 * Recognize a coordinate system from free text: an EPSG code, a Bentley/CS-MAP key such as "FL83-EF",
 * a name such as "NAD83 / Florida East (ftUS)", or a WKT string (.prj). Returns a CRS object or null.
 */
export function crsFromText(s, source = 'user') {
  if (!s) return null;
  s = String(s).trim();
  if (!s) return null;
  // WKT (.prj files, LandXML ogcWktCode)
  if (/^(PROJCS|PROJCRS|GEOGCS|GEOGCRS|COMPD_CS|COMPOUNDCRS)\s*\[/i.test(s)) {
    const name = (/^\w+\s*\[\s*"([^"]+)"/.exec(s) || [])[1] || 'Custom (WKT)';
    const auth = /AUTHORITY\s*\[\s*"EPSG"\s*,\s*"?(\d{4,6})"?\s*\]\s*\]\s*$/i.exec(s) || /ID\s*\[\s*"EPSG"\s*,\s*(\d{4,6})\s*\]\s*\]\s*$/i.exec(s);
    const named = crsFromText(name, source);
    if (auth) return { epsg: +auth[1], name: KNOWN_CRS[+auth[1]]?.name || name, wkt: s, source };
    if (named?.epsg) return { ...named, wkt: s, source };
    return { name, wkt: s, source };
  }
  s = s.replace(/_/g, ' '); // ESRI-style names: NAD_1983_StatePlane_Florida_East_FIPS_0901_Feet
  const code = /^(?:EPSG\s*:?\s*)?(\d{4,6})\b/i.exec(s) || /\bEPSG\s*:?\s*(\d{4,6})\b/i.exec(s);
  if (code) return { epsg: +code[1], name: KNOWN_CRS[+code[1]]?.name || `EPSG:${code[1]}`, source };
  // Bentley / CS-MAP keys: FL83-EF, FL83-W, FLHP-NF, FL83/2011-EF, FL11-EF …
  const cs = /\bFL(83|HP|11|83\/2011|2011)?-?([EWN])(F)?\b/i.exec(s);
  // Names: "Florida East (ftUS)", "Florida State Plane West Zone, US Foot" …
  const nm = /florida\b[^,;]*?\b(east|west|north)\b/i.exec(s);
  const zone = cs ? cs[2].toUpperCase() : nm ? nm[1][0].toUpperCase() : null;
  if (zone) {
    const feet = cs ? !!cs[3] || /f(ee|oo)?t/i.test(s) : /(ft|feet|foot)/i.test(s) || !/\b(m|meters?|metres?)\b/i.test(s);
    const datum = /2011|\bFL11\b/i.test(s) ? 'y2011' : /HARN|\bFLHP\b|HPGN/i.test(s) ? 'harn' : 'nad83';
    const codes = ZONE_CODES[zone][datum];
    const epsg = (feet ? codes[0] : codes[1]) ?? (feet ? ZONE_CODES[zone].nad83[0] : ZONE_CODES[zone].nad83[1]);
    return { epsg, name: KNOWN_CRS[epsg].name, source };
  }
  const utm = /UTM\D{0,12}(\d{1,2})\s*N\b/i.exec(s) || /UTM-?(\d{1,2})N\b/i.exec(s);
  if (utm) {
    const z = +utm[1];
    const epsg = /WGS\s*-?84/i.test(s) ? 32600 + z : 26900 + z;
    return { epsg, name: KNOWN_CRS[epsg]?.name || (epsg > 32600 ? `WGS 84 / UTM zone ${z}N` : `NAD83 / UTM zone ${z}N`), source };
  }
  return null;
}

/** CRS from the attributes LandXML gives (see geom/landxml.js). */
export function crsFromLandXML(c) {
  if (!c) return null;
  if (c.epsg && /^\d{4,6}$/.test(String(c.epsg).trim())) {
    const epsg = +String(c.epsg).trim();
    return { epsg, name: KNOWN_CRS[epsg]?.name || c.name || `EPSG:${epsg}`, source: 'file' };
  }
  if (c.wkt) { const r = crsFromText(c.wkt, 'file'); if (r) return r; }
  return crsFromText(c.name, 'file');
}

export function crsLabel(c) {
  if (!c) return '';
  return c.epsg ? `EPSG:${c.epsg} · ${KNOWN_CRS[c.epsg]?.name || c.name || ''}`.replace(/ · $/, '') : c.name || 'Custom';
}

/** True when two CRS objects describe the same grid (datum realizations of one zone count as the same). */
export function sameGrid(a, b) {
  if (!a || !b) return false;
  if (a.epsg && b.epsg) {
    if (a.epsg === b.epsg) return true;
    const ka = KNOWN_CRS[a.epsg], kb = KNOWN_CRS[b.epsg];
    return !!(ka && kb && ka.def === kb.def);
  }
  return !!(a.wkt && a.wkt === b.wkt);
}

let proj4mod = null;
export async function getProj4() {
  if (!proj4mod) { const m = await import(PROJ4_URL); proj4mod = m.default || m; }
  return proj4mod;
}

const defCache = new Map();
/** Resolve to { name, def } where def is a proj4 string or WKT. Unknown EPSG codes are looked up on epsg.io. */
export async function resolveCRS(c) {
  if (typeof c === 'number' || typeof c === 'string') c = { epsg: +c };
  if (!c) throw new Error('No coordinate system set.');
  if (c.epsg && KNOWN_CRS[c.epsg]) return { name: KNOWN_CRS[c.epsg].name, def: KNOWN_CRS[c.epsg].def };
  if (c.wkt) return { name: c.name || 'Custom (WKT)', def: c.wkt };
  if (!c.epsg) throw new Error('The coordinate system has no EPSG code.');
  if (defCache.has(c.epsg)) return defCache.get(c.epsg);
  const r = await fetch(`https://epsg.io/${c.epsg}.proj4`);
  if (!r.ok) throw new Error(`Could not look up EPSG:${c.epsg}`);
  const def = (await r.text()).trim().replace(/\s*\+type=crs\b/, '');
  if (!def.startsWith('+proj')) throw new Error(`EPSG:${c.epsg} has no usable definition`);
  const out = { name: c.name && !/^EPSG:\d+$/.test(c.name) ? c.name : `EPSG:${c.epsg}`, def };
  defCache.set(c.epsg, out);
  return out;
}

/** Returns a function (E, N) => [lon, lat]. */
export async function projector(c) {
  const proj4 = await getProj4();
  const { def } = await resolveCRS(c);
  const p = proj4(def, 'EPSG:4326');
  return (E, N) => p.forward([E, N]);
}

/** The reverse of projector: (lat, lon) in degrees -> [E, N] in the coordinate system's units. */
export async function gridFromLatLon(c) {
  const proj4 = await getProj4();
  const { def } = await resolveCRS(c);
  const p = proj4(def, 'EPSG:4326');
  return (lat, lon) => p.inverse([lon, lat]);
}

/** Read "lat, lon" typed or pasted in almost any form (e.g. from Google Maps): "29.18, -81.13" or "29.18 N 81.13 W". */
export function parseLatLon(str) {
  const s = String(str || '').trim();
  const nums = s.match(/-?\d+(?:\.\d+)?/g);
  if (!nums || nums.length !== 2) return null;
  let lat = parseFloat(nums[0]), lon = parseFloat(nums[1]);
  if (/\bS\b/i.test(s) && lat > 0) lat = -lat;
  if (/\bW\b/i.test(s) && lon > 0) lon = -lon;
  if (!(Math.abs(lat) <= 90 && Math.abs(lon) <= 180)) return null;
  return { lat, lon };
}

function inside(area, lon, lat, pad = 0) {
  return lon >= area[0] - pad && lon <= area[2] + pad && lat >= area[1] - pad && lat <= area[3] + pad;
}
// How far inside the area a point is, in degrees (negative = outside).
function depth(area, lon, lat) {
  return Math.min(lon - area[0], area[2] - lon, lat - area[1], area[3] - lat);
}

/**
 * Guess the coordinate system from project coordinates. Only codes marked `guess` with matching units are
 * tried; a candidate wins when the bounds' center falls inside its area of use. Ties go to the last
 * coordinate system the user picked, then to the one where the point is deepest inside the area.
 * Returns { epsg, candidates:[epsg] } or null when nothing fits (e.g. local coordinates).
 */
export async function guessCRS(bounds, units, preferred = null) {
  const E = (bounds.minE + bounds.maxE) / 2, N = (bounds.minN + bounds.maxN) / 2;
  if (!Number.isFinite(E) || !Number.isFinite(N) || (Math.abs(E) < 1000 && Math.abs(N) < 1000)) return null;
  const proj4 = await getProj4();
  const want = units === 'm' ? 'm' : 'usft';
  const hits = [];
  for (const [code, k] of Object.entries(KNOWN_CRS)) {
    if (!k.guess || k.units !== want) continue;
    let ll;
    try { ll = proj4(k.def, 'EPSG:4326', [E, N]); } catch { continue; }
    if (!ll.every(Number.isFinite) || !inside(k.area, ll[0], ll[1])) continue;
    hits.push({ epsg: +code, d: depth(k.area, ll[0], ll[1]) });
  }
  if (!hits.length) return null;
  const pref = preferred && hits.find((x) => sameGrid({ epsg: x.epsg }, { epsg: preferred }));
  hits.sort((a, b) => b.d - a.d);
  return { epsg: pref ? preferred : hits[0].epsg, candidates: hits.map((x) => x.epsg) };
}

/**
 * Check that coordinates make sense in a CRS. Returns { ok, lon, lat, reason }.
 * Known zones are checked against their area of use (with ~0.5° slack); others only for valid lat/lon.
 */
export async function checkCRS(c, bounds) {
  const E = (bounds.minE + bounds.maxE) / 2, N = (bounds.minN + bounds.maxN) / 2;
  let lon, lat;
  try { [lon, lat] = (await projector(c))(E, N); } catch (e) { return { ok: false, reason: e.message }; }
  if (!Number.isFinite(lon) || !Number.isFinite(lat) || Math.abs(lat) > 85) return { ok: false, lon, lat, reason: 'not a valid location' };
  const k = c.epsg && KNOWN_CRS[c.epsg];
  if (k && !inside(k.area, lon, lat, 0.5)) return { ok: false, lon, lat, reason: `outside the area of ${k.name}` };
  return { ok: true, lon, lat };
}

const LAST_KEY = 'cv.lastCRS';
export function lastUsedEPSG() { try { return +localStorage.getItem(LAST_KEY) || null; } catch { return null; } }
export function rememberEPSG(epsg) { try { if (epsg) localStorage.setItem(LAST_KEY, String(epsg)); } catch { /* private mode */ } }
