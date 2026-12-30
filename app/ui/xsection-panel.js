// Cross-section sheet: a panel docked at the bottom of the viewport with the station controls, the 2D section
// (offset across, elevation up, looking ahead on station), click-to-measure, automatic slope labels and exports.

import { h, button, select, check, num, range, clear } from './dom.js';
import { fmtNum, downloadBlob } from '../core/util.js';
import { fmtStation, parseStation, fmtOffset, fmtGrade } from '../core/units.js';
import { XSectionTool } from '../tools/xsection-tool.js';
import { snapPoint, measureBetween, fmtSlope, sectionCSV } from '../tools/xsection.js';

const PAD = { l: 58, r: 12, t: 22, b: 24 };
const EXAG = [1, 2, 5, 10, 20];
const SKIN = new Set(['stripeWhite', 'stripeYellow', 'construction']);
const FONT = '11px ui-monospace, "Cascadia Mono", Consolas, monospace';

/** Class colors are made for lit 3D surfaces; lift dark ones (asphalt) so they read on the dark sheet. */
const colCache = new Map();
function lineColor(hex) {
  if (colCache.has(hex)) return colCache.get(hex);
  let out = '#c8d0d8';
  const m = /^#?([0-9a-f]{6})$/i.exec(String(hex || ''));
  if (m) {
    const n = parseInt(m[1], 16);
    let r = (n >> 16) & 255, g = (n >> 8) & 255, b = n & 255;
    const lum = (0.2126 * r + 0.7152 * g + 0.0722 * b) / 255;
    if (lum < 0.5) { const t = (0.5 - lum) / (1 - lum); r += (255 - r) * t; g += (255 - g) * t; b += (255 - b) * t; }
    out = `rgb(${Math.round(r)},${Math.round(g)},${Math.round(b)})`;
  }
  colCache.set(hex, out);
  return out;
}

function niceStep(raw) {
  if (!(raw > 0)) return 1;
  const p = Math.pow(10, Math.floor(Math.log10(raw))), m = raw / p;
  return (m <= 1 ? 1 : m <= 2 ? 2 : m <= 5 ? 5 : 10) * p;
}

const decimalsFor = (step) => (step >= 1 ? 0 : step >= 0.1 ? 1 : 2);

export function createXSectionPanel(app, viewport) {
  const tool = new XSectionTool(app);
  app.xsection = tool;

  // ---------------------------------------------------------------- controls
  const alignSel = h('select', { title: 'Alignment', class: 'xs-align' });
  alignSel.addEventListener('change', () => tool.setAlignment(alignSel.value));
  const staIn = h('input', { type: 'text', class: 'xs-sta', title: 'Station: type one (e.g. 125+50) and press Enter' });
  staIn.addEventListener('change', () => {
    const v = parseStation(staIn.value, app.units);
    if (Number.isFinite(v)) tool.setStation(v); else syncHeader();
  });
  const prev = button('◀', (e) => tool.step(-1, e.shiftKey ? 5 : 1), { cls: 'small icon', title: 'Previous station (← key, Shift for 5 steps)' });
  const next = button('▶', (e) => tool.step(1, e.shiftKey ? 5 : 1), { cls: 'small icon', title: 'Next station (→ key, Shift for 5 steps)' });
  const stepSel = h('select', { title: 'Station step' });
  stepSel.addEventListener('change', () => tool.set({ step: +stepSel.value }));
  const scrub = range(0, 0, 1, 'any', (v) => tool.setS(v));
  scrub.classList.add('xs-scrub');
  scrub.title = 'Move the section along the alignment';
  const closeBtn = button('', () => tool.show(false), { cls: 'ghost icon small xs-close', iconName: 'close', title: 'Close the cross section' });

  const widthIn = num(tool.settings.width, (v) => tool.set({ width: Math.abs(v) }), { width: '62px', title: 'Half width: the section reaches this far left and right of the alignment' });
  const widthUnit = h('span', { class: 'unit' });
  const exagSel = select(EXAG.map((v) => ({ value: String(v), label: `${v}×` })), String(tool.settings.exag), (v) => { tool.set({ exag: +v }); fit(); draw(); }, { title: 'Vertical exaggeration (measurements stay true)' });
  const chk = (key, label, title) => {
    const c = check(tool.settings[key], (v) => tool.set({ [key]: v }));
    return { c, el: h('label', { class: 'xs-chk', title }, c, label) };
  };
  const cFollow = chk('follow', 'Follow', 'Follow the drive: move the section with the vehicle');
  const cCut = chk('cutaway', 'Cutaway', 'Hide the model on the camera side of the section so the cut face shows');
  const cPlane = chk('plane', 'Plane', 'Show the section plane in 3D');
  const cLabels = chk('labels', 'Slopes', 'Label the cross slope of each straight piece (signed away from the alignment)');
  const tb = (label, fn, iconName, title) => button(label, fn, { cls: 'small' + (label ? '' : ' icon'), iconName, title });
  const sizeBtn = button('', () => { panel.classList.toggle('large'); sizeBtn.replaceChildren(); sizeBtn.append(iconFor()); }, { cls: 'small icon', title: 'Taller / shorter panel' });
  const iconFor = () => { const s = h('span'); s.innerHTML = panel.classList.contains('large') ? '▾' : '▴'; return s; };
  const info = h('span', { class: 'xs-info' });

  const canvas = h('canvas', { tabIndex: 0 });
  const readout = h('div', { class: 'xs-read' });
  const measBox = h('div', { class: 'xs-meas' });
  const body = h('div', { class: 'xs-body' }, canvas, readout, measBox);
  const panel = h('div', { id: 'xsection', class: 'overlay glass', tabIndex: -1 },
    h('div', { class: 'xs-row xs-head' }, h('span', { class: 'xs-title' }, 'Cross section'), alignSel, prev, staIn, next, stepSel, scrub), closeBtn,
    h('div', { class: 'xs-row xs-tools' },
      h('span', { class: 'xs-ctl' }, 'Width ±', widthIn, widthUnit),
      h('span', { class: 'xs-ctl' }, 'Vert.', exagSel),
      cFollow.el, cCut.el, cPlane.el, cLabels.el,
      tb('Pick', () => tool.pickIn3D(), 'pin', 'Click the model or an alignment to put the section there'),
      tb('', () => tool.lookAtSection(), 'target', 'Fly the 3D camera to look at the section, ahead on station'),
      tb('', () => { view.auto = true; fit(); draw(); }, 'frame', 'Fit the section in the panel (F or double-click)'),
      tb('CSV', exportCSV, 'save', 'Save the cut lines as a CSV table'),
      tb('PNG', exportPNG, 'camera', 'Save the section sheet as an image'),
      sizeBtn, info),
    body);
  sizeBtn.append(iconFor());
  viewport.append(panel);

  // ---------------------------------------------------------------- state
  const view = { cu: 0, cz: 0, ppu: 2, auto: true };
  let last = { s: NaN, align: null, pgl: NaN };
  let meas = [];
  let hover = null;
  const ex = () => tool.settings.exag || 1;

  function syncHeader() {
    const a = tool.alignment, r = tool.result, u = app.units, lu = app.unitLabel;
    if (document.activeElement !== staIn) staIn.value = a ? fmtStation(a.h.stationAt(tool.s), u) : '';
    scrub.max = String(a ? a.h.length : 1);
    scrub.value = String(tool.s);
    [prev, next, staIn, scrub, stepSel].forEach((e) => { e.disabled = !a; });
    let t = '';
    if (r) {
      t = `${r.desc}`;
      if (Number.isFinite(r.pgl)) t += ` · PGL ${fmtNum(r.pgl, 2)} ${lu}, grade ${fmtGrade(r.grade, 2)}`;
      t += ` · ${r.groups.length} element${r.groups.length === 1 ? '' : 's'} cut`;
    }
    info.textContent = t;
    info.title = r ? `${r.triangles.toLocaleString('en-US')} triangles cut in ${r.ms.toFixed(1)} ms` : '';
  }

  function syncControls() {
    const s = tool.settings, lu = app.unitLabel;
    widthIn.value = String(s.width);
    widthUnit.textContent = lu;
    exagSel.value = String(s.exag);
    cFollow.c.checked = !!s.follow; cCut.c.checked = !!s.cutaway; cPlane.c.checked = !!s.plane; cLabels.c.checked = !!s.labels;
    clear(stepSel);
    const steps = [...new Set([...tool.D.steps, s.step])].sort((a, b) => a - b);
    for (const v of steps) stepSel.append(h('option', { value: String(v) }, `${v} ${lu}`));
    stepSel.value = String(s.step);
    syncHeader();
  }

  function syncAlignments() {
    clear(alignSel);
    for (const a of app.alignments) alignSel.append(h('option', { value: a.id }, a.name));
    if (tool.alignmentId) alignSel.value = tool.alignmentId;
    alignSel.disabled = !app.alignments.length;
  }

  // ---------------------------------------------------------------- drawing
  const size = () => ({ w: canvas.clientWidth || 600, h: canvas.clientHeight || 200 });
  const plot = () => { const { w, h: hh } = size(); return { x0: PAD.l, x1: w - PAD.r, y0: PAD.t, y1: hh - PAD.b }; };
  const X = (u) => { const p = plot(); return (p.x0 + p.x1) / 2 + (u - view.cu) * view.ppu; };
  const Y = (z) => { const p = plot(); return (p.y0 + p.y1) / 2 - (z - view.cz) * view.ppu * ex(); };
  const U = (x) => { const p = plot(); return view.cu + (x - (p.x0 + p.x1) / 2) / view.ppu; };
  const Zf = (y) => { const p = plot(); return view.cz - (y - (p.y0 + p.y1) / 2) / (view.ppu * ex()); };

  function fit() {
    const r = tool.result;
    if (!r) return;
    const p = plot();
    let z0 = r.zMin, z1 = r.zMax;
    if (!Number.isFinite(z0)) z0 = z1 = Number.isFinite(r.pgl) ? r.pgl : 0;
    if (Number.isFinite(r.pgl)) { z0 = Math.min(z0, r.pgl); z1 = Math.max(z1, r.pgl); }
    const spanZ = Math.max(z1 - z0, r.width * 0.02);
    view.ppu = Math.max(1e-3, Math.min((p.x1 - p.x0) / (2 * r.width * 1.03), (p.y1 - p.y0) / (spanZ * 1.3 * ex())));
    view.cu = 0;
    view.cz = (z0 + z1) / 2;
  }

  function onResult(r) {
    if (!r) { meas = []; hover = null; syncHeader(); draw(); return; }
    const moved = r.s !== last.s || r.alignmentId !== last.align;
    if (moved) { meas = []; hover = null; }
    if (view.auto || r.alignmentId !== last.align) { view.auto = true; fit(); }
    else if (moved && Number.isFinite(r.pgl) && Number.isFinite(last.pgl)) view.cz += r.pgl - last.pgl; // keep the framing, follow the grade
    last = { s: r.s, align: r.alignmentId, pgl: r.pgl };
    if (alignSel.value !== r.alignmentId) alignSel.value = r.alignmentId;
    syncHeader();
    draw();
  }

  function draw() {
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    const { w, h: hh } = size();
    if (canvas.width !== Math.round(w * dpr) || canvas.height !== Math.round(hh * dpr)) { canvas.width = Math.round(w * dpr); canvas.height = Math.round(hh * dpr); }
    const g = canvas.getContext('2d');
    g.setTransform(dpr, 0, 0, dpr, 0, 0);
    g.fillStyle = '#0b1015';
    g.fillRect(0, 0, w, hh);
    const r = tool.result, lu = app.unitLabel, units = app.units;
    g.font = FONT;
    if (!r) {
      g.fillStyle = '#8d9aa7'; g.textAlign = 'center'; g.textBaseline = 'middle';
      g.fillText(!app.alignments.length ? 'Load a LandXML file with alignments to cut cross sections.' : 'Choose an alignment and a station.', w / 2, hh / 2);
      return;
    }
    const p = plot();
    // grid
    const su = niceStep(80 / view.ppu), sz = niceStep(36 / (view.ppu * ex()));
    g.lineWidth = 1;
    g.textBaseline = 'top'; g.textAlign = 'center';
    for (let u = Math.ceil(U(p.x0) / su) * su; u <= U(p.x1) + 1e-9; u += su) {
      const x = Math.round(X(u)) + 0.5;
      const isCL = Math.abs(u) < su * 1e-6;
      g.strokeStyle = isCL ? 'rgba(255,213,74,0.45)' : 'rgba(255,255,255,0.07)';
      g.setLineDash(isCL ? [5, 4] : []);
      g.beginPath(); g.moveTo(x, p.y0); g.lineTo(x, p.y1); g.stroke();
      g.fillStyle = isCL ? '#ffd54a' : '#8d9aa7';
      g.fillText(isCL ? 'CL' : `${fmtNum(Math.abs(u), decimalsFor(su))} ${u < 0 ? 'LT' : 'RT'}`, x, p.y1 + 5);
    }
    g.setLineDash([]);
    g.textAlign = 'right'; g.textBaseline = 'middle';
    for (let z = Math.ceil(Zf(p.y1) / sz) * sz; z <= Zf(p.y0) + 1e-9; z += sz) {
      const y = Math.round(Y(z)) + 0.5;
      g.strokeStyle = 'rgba(255,255,255,0.07)';
      g.beginPath(); g.moveTo(p.x0, y); g.lineTo(p.x1, y); g.stroke();
      g.fillStyle = '#8d9aa7';
      g.fillText(fmtNum(Math.abs(z) < sz * 1e-6 ? 0 : z, decimalsFor(sz)), p.x0 - 6, y);
    }
    g.strokeStyle = 'rgba(255,255,255,0.18)';
    g.strokeRect(p.x0 + 0.5, p.y0 + 0.5, p.x1 - p.x0 - 1, p.y1 - p.y0 - 1);

    g.save();
    g.beginPath(); g.rect(p.x0, p.y0, p.x1 - p.x0, p.y1 - p.y0); g.clip();
    // cut lines: all edges thin, then each element's top line on top
    for (const gr of r.groups) {
      const col = lineColor(gr.color), S = gr.segs;
      g.strokeStyle = col; g.globalAlpha = 0.55; g.lineWidth = 1;
      g.beginPath();
      for (let i = 0; i < S.length; i += 4) { g.moveTo(X(S[i]), Y(S[i + 1])); g.lineTo(X(S[i + 2]), Y(S[i + 3])); }
      g.stroke();
    }
    g.globalAlpha = 1;
    for (const gr of r.groups) {
      g.strokeStyle = lineColor(gr.color); g.lineWidth = SKIN.has(gr.cls) ? 3 : 2;
      for (const L of gr.lines || []) {
        g.beginPath();
        L.forEach(([u, z], i) => (i ? g.lineTo(X(u), Y(z)) : g.moveTo(X(u), Y(z))));
        g.stroke();
      }
    }
    // profile grade point (its label goes first, so slope labels keep clear of it)
    const placed = [];
    if (Number.isFinite(r.pgl)) {
      const x = X(0), y = Y(r.pgl);
      g.fillStyle = '#ffd54a';
      g.beginPath(); g.moveTo(x, y); g.lineTo(x - 6, y - 10); g.lineTo(x + 6, y - 10); g.closePath(); g.fill();
      pill(g, `PGL ${fmtNum(r.pgl, 2)}`, x, y - 12, '#ffd54a', placed);
      placed.push({ x: x - 7, y: y - 11, w: 14, h: 11 });
    }
    if (tool.settings.labels) drawSlopeLabels(g, r, placed);
    drawMeasure(g);
    drawHover(g);
    g.restore();

    // sheet title (also in the PNG export)
    g.textAlign = 'right'; g.textBaseline = 'top'; g.fillStyle = '#dbe3ea';
    g.fillText(`${r.alignmentName}  STA ${fmtStation(r.sta, units)}  ·  ${ex()}× vertical  ·  ${lu}`, p.x1, 5);
    if (!r.groups.length) {
      g.textAlign = 'center'; g.textBaseline = 'middle'; g.fillStyle = '#8d9aa7';
      g.fillText('Nothing visible in the model is cut here.', (p.x0 + p.x1) / 2, (p.y0 + p.y1) / 2 + 18);
    }
  }

  function pill(g, text, x, y, fg, placed) {
    const tw = g.measureText(text).width + 8, th = 15;
    const box = { x: x - tw / 2, y: y - th, w: tw, h: th };
    if (placed.some((q) => box.x < q.x + q.w + 2 && q.x < box.x + box.w + 2 && box.y < q.y + q.h + 1 && q.y < box.y + box.h + 1)) return false;
    placed.push(box);
    g.fillStyle = 'rgba(11,16,21,0.82)';
    g.fillRect(box.x, box.y, box.w, box.h);
    g.fillStyle = fg;
    g.textAlign = 'center'; g.textBaseline = 'middle';
    g.fillText(text, x, y - th / 2 + 0.5);
    return true;
  }

  function drawSlopeLabels(g, r, placed) {
    const list = r.pieces.filter((q) => q.exposed).sort((a, b) => (a.kind === b.kind ? b.run - a.run : a.kind === 'paved' ? -1 : 1));
    for (const q of list) {
      const px = (q.u1 - q.u0) * view.ppu;
      if (px < 10) continue; // too short on screen; zoom in to see it
      const text = fmtSlope(q.out, { asPercent: q.kind === 'paved' });
      const x = X((q.u0 + q.u1) / 2), y = Y((q.z0 + q.z1) / 2), fg = q.kind === 'paved' ? '#ffffff' : '#bfe39a';
      if (!pill(g, text, x, y - 5, fg, placed)) pill(g, text, x, y + 20, fg, placed);
    }
  }

  function dot(g, u, z, col, text) {
    const x = X(u), y = Y(z);
    g.fillStyle = col; g.strokeStyle = '#0b1015'; g.lineWidth = 2;
    g.beginPath(); g.arc(x, y, 4.5, 0, Math.PI * 2); g.fill(); g.stroke();
    if (text) { g.fillStyle = col; g.textAlign = 'left'; g.textBaseline = 'bottom'; g.fillText(text, x + 6, y - 4); }
  }

  function drawMeasure(g) {
    if (!meas.length) { measBox.classList.remove('show'); return; }
    const [A, B] = meas;
    const green = '#4fd18b';
    if (B) {
      const m = measureBetween([A.u, A.z], [B.u, B.z]);
      g.setLineDash([4, 4]); g.strokeStyle = 'rgba(219,227,234,0.6)'; g.lineWidth = 1;
      g.beginPath(); g.moveTo(X(A.u), Y(A.z)); g.lineTo(X(B.u), Y(A.z)); g.lineTo(X(B.u), Y(B.z)); g.stroke();
      g.setLineDash([]);
      g.strokeStyle = green; g.lineWidth = 2;
      g.beginPath(); g.moveTo(X(A.u), Y(A.z)); g.lineTo(X(B.u), Y(B.z)); g.stroke();
      const placed = [];
      pill(g, `H ${fmtNum(m.dh, 2)}`, X((A.u + B.u) / 2), Y(A.z) + (B.z >= A.z ? 17 : -3), '#dbe3ea', placed);
      pill(g, `V ${m.dv >= 0 ? '+' : ''}${fmtNum(m.dv, 2)}`, X(B.u) + (B.u >= A.u ? 34 : -34), Y((A.z + B.z) / 2) + 7, '#dbe3ea', placed);
      pill(g, fmtSlope(m.slope, { asPercent: Math.abs(m.slope) < 0.1 }), X((A.u + B.u) / 2), Y((A.z + B.z) / 2) - 6, green, placed);
    }
    dot(g, A.u, A.z, green, 'A');
    if (B) dot(g, B.u, B.z, green, 'B');
    renderMeasBox();
  }

  function pointText(P) {
    const r = tool.result, lu = app.unitLabel;
    let t = `${fmtOffset(P.u, app.units, 2)} · El ${fmtNum(P.z, 2)}`;
    if (r && Number.isFinite(r.pgl)) { const d = P.z - r.pgl; t += ` · ${d >= 0 ? '+' : ''}${fmtNum(d, 2)} ${lu} to PGL`; }
    return t;
  }

  function renderMeasBox() {
    clear(measBox);
    const [A, B] = meas, lu = app.unitLabel;
    const pt = (P) => `${fmtOffset(P.u, app.units, 2)} · El ${fmtNum(P.z, 2)}`;
    measBox.append(h('div', null, h('b', null, 'A '), pt(A), B ? [h('b', null, '   B '), pt(B)] : h('span', { class: 'muted' }, '   click a second point · Esc clears')));
    if (B) {
      const m = measureBetween([A.u, A.z], [B.u, B.z]);
      const slope = Number.isFinite(m.slope) ? `${fmtSlope(m.slope, { asPercent: true })} (${fmtSlope(m.slope, { steep: 0 })} V:H)` : 'vertical';
      measBox.append(h('div', null,
        h('b', null, 'H '), `${fmtNum(m.dh, 3)}`, h('b', null, '   V '), `${m.dv >= 0 ? '+' : ''}${fmtNum(m.dv, 3)}`,
        h('b', null, '   Slope A→B '), slope, h('b', null, '   Dist. '), `${fmtNum(m.dist, 3)} ${lu}`));
    }
    measBox.classList.add('show');
  }

  function drawHover(g) {
    if (!hover) { readout.textContent = ''; return; }
    const p = plot();
    g.strokeStyle = 'rgba(255,255,255,0.18)'; g.lineWidth = 1;
    const x = X(hover.u), y = Y(hover.z);
    g.beginPath(); g.moveTo(x, p.y0); g.lineTo(x, p.y1); g.moveTo(p.x0, y); g.lineTo(p.x1, y); g.stroke();
    if (hover.kind !== 'free') {
      g.strokeStyle = hover.kind === 'vertex' ? '#ffd54a' : '#ffffff'; g.lineWidth = 1.5;
      g.beginPath(); g.arc(x, y, 6, 0, Math.PI * 2); g.stroke();
    }
    readout.textContent = pointText(hover) + (hover.g ? ` · ${hover.g.name} (${hover.g.clsName})` : '');
  }

  // ---------------------------------------------------------------- interaction
  const local = (e) => { const b = canvas.getBoundingClientRect(); return { x: e.clientX - b.left, y: e.clientY - b.top }; };
  const snapAt = (x, y) => {
    const r = tool.result;
    if (!r) return null;
    const u = U(x), z = Zf(y);
    const s = snapPoint(r.groups, u, z, view.ppu, view.ppu * ex(), 10);
    return s || { u, z, kind: 'free', g: null };
  };
  let drag = null;
  canvas.addEventListener('pointerdown', (e) => {
    if (e.button !== 0) return;
    canvas.setPointerCapture(e.pointerId);
    canvas.focus({ preventScroll: true });
    drag = { ...local(e), cu: view.cu, cz: view.cz, moved: false };
  });
  canvas.addEventListener('pointermove', (e) => {
    const q = local(e);
    if (drag) {
      const dx = q.x - drag.x, dy = q.y - drag.y;
      if (!drag.moved && Math.hypot(dx, dy) > 4) drag.moved = true;
      if (drag.moved) {
        view.cu = drag.cu - dx / view.ppu;
        view.cz = drag.cz + dy / (view.ppu * ex());
        view.auto = false;
        hover = null;
        draw();
        return;
      }
    }
    hover = snapAt(q.x, q.y);
    draw();
  });
  canvas.addEventListener('pointerup', (e) => {
    if (!drag) return;
    const wasDrag = drag.moved;
    drag = null;
    if (wasDrag || e.button !== 0) return;
    const q = local(e), P = snapAt(q.x, q.y);
    if (!P) return;
    if (meas.length >= 2) meas = [];
    meas.push(P);
    draw();
  });
  canvas.addEventListener('pointerleave', () => { if (!drag) { hover = null; draw(); } });
  canvas.addEventListener('dblclick', () => { view.auto = true; fit(); draw(); });
  canvas.addEventListener('wheel', (e) => {
    if (!tool.result) return;
    e.preventDefault();
    const q = local(e), u = U(q.x), z = Zf(q.y);
    const f = Math.exp(-e.deltaY * 0.0015);
    view.ppu = Math.max(1e-3, Math.min(5000, view.ppu * f));
    const p = plot();
    view.cu = u - (q.x - (p.x0 + p.x1) / 2) / view.ppu;
    view.cz = z + (q.y - (p.y0 + p.y1) / 2) / (view.ppu * ex());
    view.auto = false;
    hover = snapAt(q.x, q.y);
    draw();
  }, { passive: false });
  panel.addEventListener('keydown', (e) => {
    const t = e.target;
    if (t && (t.tagName === 'INPUT' || t.tagName === 'SELECT' || t.tagName === 'TEXTAREA')) return;
    let handled = true;
    switch (e.key) {
      case 'ArrowLeft': tool.step(-1, e.shiftKey ? 5 : 1); break;
      case 'ArrowRight': tool.step(1, e.shiftKey ? 5 : 1); break;
      case 'f': case 'F': view.auto = true; fit(); draw(); break;
      case 'Escape': if (meas.length) { meas = []; draw(); } else handled = false; break;
      default: handled = false;
    }
    if (handled) { e.preventDefault(); e.stopPropagation(); }
  });
  new ResizeObserver(() => { if (view.auto) fit(); draw(); }).observe(body);
  // the drive bar, minimap and pick card sit above the panel
  new ResizeObserver(() => viewport.style.setProperty('--xs-h', `${panel.offsetHeight}px`)).observe(panel);

  // ---------------------------------------------------------------- exports
  function fileBase() {
    const r = tool.result;
    return `${app.project.name.replace(/[^\w\- ]+/g, '_')} XS ${r ? r.alignmentName.replace(/[^\w\- ]+/g, '_') + ' ' + fmtStation(r.sta, app.units) : ''}`.trim();
  }
  function exportCSV() {
    const r = tool.result;
    if (!r) return;
    downloadBlob(new Blob([sectionCSV(r, (s) => fmtStation(s, app.units), app.unitLabel)], { type: 'text/csv' }), `${fileBase()}.csv`);
  }
  function exportPNG() {
    if (!tool.result) return;
    const keep = hover;
    hover = null; draw();
    canvas.toBlob((b) => { if (b) downloadBlob(b, `${fileBase()}.png`); hover = keep; draw(); }, 'image/png');
  }

  // ---------------------------------------------------------------- wiring
  const bus = app.bus;
  bus.on('xsection', onResult);
  bus.on('xsection-settings', () => { syncControls(); draw(); });
  bus.on('xsection-open', (on) => {
    panel.classList.toggle('show', on);
    viewport.classList.toggle('xs-on', on);
    if (on) { syncAlignments(); syncControls(); view.auto = true; setTimeout(() => { fit(); draw(); }, 0); }
  });
  bus.on('alignments-changed', () => { syncAlignments(); syncHeader(); });
  bus.on('units-changed', syncControls);
  bus.on('classes-changed', draw);
  syncAlignments();
  syncControls();
  return { panel, tool, draw };
}
