// Linear units, station/offset formatting and speed conversions.
// World units follow the LandXML file: 'usft' (US survey foot), 'ft' (international foot) or 'm'.

export const UNIT_INFO = {
  usft: { label: 'US survey ft', short: 'ft', perMeter: 3937 / 1200, imperial: true },
  ft: { label: 'International ft', short: 'ft', perMeter: 1 / 0.3048, imperial: true },
  m: { label: 'Meters', short: 'm', perMeter: 1, imperial: false },
};

export function unitInfo(u) { return UNIT_INFO[u] || UNIT_INFO.usft; }
export const isImperial = (u) => unitInfo(u).imperial;
export const lenLabel = (u) => unitInfo(u).short;
export const speedLabel = (u) => (isImperial(u) ? 'mph' : 'km/h');

/** Convert a user speed (mph or km/h) to world units per second. */
export function speedToUnitsPerSec(speed, u) {
  const info = unitInfo(u);
  const metersPerSec = isImperial(u) ? speed * 0.44704 : speed / 3.6;
  return metersPerSec * info.perMeter;
}

/** Factor that converts a model unit into world units, e.g. meters -> US ft. */
export function unitScale(fromUnit, toUnit) {
  const per = { usft: 3937 / 1200, ft: 1 / 0.3048, m: 1, cm: 100, mm: 1000, in: 1 / 0.0254 };
  const a = per[fromUnit], b = per[toUnit] ?? per.usft;
  if (!a) return 1;
  return b / a;
}

export const MODEL_UNITS = [
  { key: 'same', label: 'Same as alignments' },
  { key: 'usft', label: 'US survey feet' },
  { key: 'ft', label: 'International feet' },
  { key: 'm', label: 'Meters' },
  { key: 'cm', label: 'Centimeters' },
  { key: 'mm', label: 'Millimeters' },
  { key: 'in', label: 'Inches' },
];

/** Format a station value: imperial 12+34.56 (100 ft stations), metric 1+234.567 (1000 m). */
export function fmtStation(sta, u = 'usft', decimals) {
  if (!Number.isFinite(sta)) return '—';
  const imp = isImperial(u);
  const div = imp ? 100 : 1000;
  const d = decimals ?? (imp ? 2 : 3);
  const sign = sta < 0 ? '-' : '';
  let a = Math.abs(sta);
  // round first to avoid 12+100.00 artifacts
  const p = Math.pow(10, d);
  a = Math.round(a * p) / p;
  const major = Math.floor(a / div + 1e-9);
  const minor = a - major * div;
  const width = (imp ? 2 : 3) + (d ? d + 1 : 0);
  return `${sign}${major}+${minor.toFixed(d).padStart(width, '0')}`;
}

/** Parse "12+34.56", "1234.56" or "-0+50" into a numeric station. */
export function parseStation(text, u = 'usft') {
  const s = String(text).trim();
  if (!s) return NaN;
  const m = /^(-?)(\d+)\+(\d+(?:\.\d*)?)$/.exec(s);
  if (m) {
    const div = isImperial(u) ? 100 : 1000;
    const v = parseInt(m[2], 10) * div + parseFloat(m[3]);
    return m[1] ? -v : v;
  }
  const v = parseFloat(s);
  return Number.isFinite(v) ? v : NaN;
}

export function fmtOffset(off, u = 'usft', d = 2) {
  if (!Number.isFinite(off)) return '—';
  const side = Math.abs(off) < 0.005 ? 'CL' : off > 0 ? 'RT' : 'LT';
  return `${Math.abs(off).toFixed(d)} ${lenLabel(u)} ${side}`;
}

export function fmtLen(v, u = 'usft', d = 2) {
  if (!Number.isFinite(v)) return '—';
  return `${v.toLocaleString('en-US', { minimumFractionDigits: d, maximumFractionDigits: d })} ${lenLabel(u)}`;
}

export function fmtGrade(g, d = 2) {
  if (!Number.isFinite(g)) return '—';
  const v = g * 100;
  return `${v >= 0 ? '+' : ''}${v.toFixed(d)}%`;
}
