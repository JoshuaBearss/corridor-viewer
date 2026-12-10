// Single-file export: one .html containing the viewer code, the 3D libraries and the whole project.
// Recipients double-click it — no install, no server, no upload.

import { buildPackage } from './package.js';
import { downloadBlob } from '../core/util.js';
import { toast, modal, h, check, row } from '../ui/dom.js';

const LIBS = {
  three: { root: 'three/build/three.module.js', base: 'https://cdn.jsdelivr.net/npm/three@0.170.0/' },
  'three-mesh-bvh': { root: 'three-mesh-bvh/build/index.module.js', base: 'https://cdn.jsdelivr.net/npm/three-mesh-bvh@0.8.3/' },
  fflate: { root: 'fflate/esm/browser.js', base: 'https://cdn.jsdelivr.net/npm/fflate@0.8.2/' },
};
const CDN_IMPORTS = {
  three: 'https://cdn.jsdelivr.net/npm/three@0.170.0/build/three.module.js',
  'three/addons/': 'https://cdn.jsdelivr.net/npm/three@0.170.0/examples/jsm/',
  'three-mesh-bvh': 'https://cdn.jsdelivr.net/npm/three-mesh-bvh@0.8.3/build/index.module.js',
  fflate: 'https://cdn.jsdelivr.net/npm/fflate@0.8.2/esm/browser.js',
};

const REL_RE = /(\bfrom\s*|\bimport\s*\(\s*|\bimport\s+)(['"])(\.\.?\/[^'"]+)\2/g;
const BARE_RE = /(\bfrom\s*|\bimport\s*\(\s*|\bimport\s+)(['"])((?:three|three-mesh-bvh|fflate)(?:\/[^'"]*)?)\2/g;

function resolve(base, rel) {
  const p = base.split('/');
  p.pop();
  for (const s of rel.split('/')) { if (s === '..') p.pop(); else if (s !== '.' && s !== '') p.push(s); }
  return p.join('/');
}

/** Map a bare specifier to a virtual library path. */
function libPath(spec) {
  if (spec === 'three') return LIBS.three.root;
  if (spec.startsWith('three/addons/')) return 'three/examples/jsm/' + spec.slice('three/addons/'.length);
  if (LIBS[spec]) return LIBS[spec].root;
  return spec;
}
function libURL(vpath) {
  const name = vpath.split('/')[0];
  return LIBS[name].base + vpath.slice(name.length + 1);
}

async function fetchText(url) {
  const r = await fetch(url);
  if (!r.ok) throw new Error(`${url}: HTTP ${r.status}`);
  return r.text();
}

/** Gather app sources (and optionally library sources). Re-uses the bundle when running standalone. */
export async function collectBundle({ embedLibs = true } = {}) {
  if (globalThis.CV_BUNDLE) {
    const b = globalThis.CV_BUNDLE;
    if (!embedLibs || Object.keys(b.libs || {}).length) return b;
  }
  const app = {}, bare = new Set();
  if (globalThis.CV_BUNDLE) Object.assign(app, globalThis.CV_BUNDLE.app);
  else {
    const queue = ['app/main.js', 'app/model/model-worker.js'];
    while (queue.length) {
      const path = queue.shift();
      if (app[path] !== undefined) continue;
      const code = await fetchText(new URL(path, location.href));
      app[path] = code;
      for (const m of code.matchAll(REL_RE)) queue.push(resolve(path, m[3]));
    }
    app['css/app.css'] = await fetchText(new URL('css/app.css', location.href));
  }
  for (const code of Object.values(app)) for (const m of code.matchAll(BARE_RE)) bare.add(m[3]);
  const bundle = { app, libs: {}, aliases: {}, cdn: { ...CDN_IMPORTS } };
  if (embedLibs) {
    try {
      const queue = [];
      for (const spec of bare) { const vp = libPath(spec); bundle.aliases[spec] = vp; queue.push(vp); }
      while (queue.length) {
        const vp = queue.shift();
        if (bundle.libs[vp] !== undefined) continue;
        const code = await fetchText(libURL(vp));
        bundle.libs[vp] = code;
        for (const m of code.matchAll(REL_RE)) queue.push(resolve(vp, m[3]));
        for (const m of code.matchAll(BARE_RE)) { const v2 = libPath(m[3]); if (!bundle.aliases[m[3]]) { bundle.aliases[m[3]] = v2; queue.push(v2); } }
      }
    } catch (e) {
      console.warn('Library embedding failed; the file will load libraries from the internet.', e);
      bundle.libs = {}; bundle.aliases = {};
      toast('Could not embed the 3D libraries (offline?). The exported file will need internet access to open.', 'warn', 9000);
    }
  }
  return bundle;
}

const BOOT = `(function () {
  var el = document.getElementById('cv-bundle');
  var bundle = JSON.parse(el.textContent); el.textContent = '';
  var imports = {};
  function resolve(base, rel) { var p = base.split('/'); p.pop(); rel.split('/').forEach(function (s) { if (s === '..') p.pop(); else if (s !== '.' && s !== '') p.push(s); }); return p.join('/'); }
  var RE = /(\\bfrom\\s*|\\bimport\\s*\\(\\s*|\\bimport\\s+)(['"])(\\.\\.?\\/[^'"]+)\\2/g;
  function rewrite(code, path, prefix) { return code.replace(RE, function (m, pre, q, rel) { return pre + q + prefix + resolve(path, rel) + q; }); }
  function blob(code) { return URL.createObjectURL(new Blob([code], { type: 'text/javascript' })); }
  var k;
  for (k in bundle.libs) imports[k] = blob(rewrite(bundle.libs[k], k, ''));
  for (k in bundle.aliases) if (imports[bundle.aliases[k]]) imports[k] = imports[bundle.aliases[k]];
  for (k in bundle.cdn) if (!imports[k]) imports[k] = bundle.cdn[k];
  var assets = {};
  for (k in bundle.app) {
    if (k === 'app/model/model-worker.js') assets['model-worker.js'] = blob(bundle.app[k]);
    else if (/\\.js$/.test(k)) imports['@cv/' + k] = blob(rewrite(bundle.app[k], k, '@cv/'));
  }
  window.CV_ASSETS = assets; window.CV_BUNDLE = bundle;
  var im = document.createElement('script'); im.type = 'importmap'; im.textContent = JSON.stringify({ imports: imports }); document.head.appendChild(im);
  var m = document.createElement('script'); m.type = 'module'; m.textContent = 'import "@cv/app/main.js";'; document.body.appendChild(m);
})();`;

function blobToBase64(blob) {
  return new Promise((res, rej) => {
    const r = new FileReader();
    r.onload = () => { const s = String(r.result); res(s.slice(s.indexOf(',') + 1)); };
    r.onerror = () => rej(r.error);
    r.readAsDataURL(blob);
  });
}

const escJSON = (o) => JSON.stringify(o).replace(/</g, '\\u003c');
const escHTML = (s) => String(s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));

/** Assemble the single-file page. `pkg` (project package bytes) may be null for an empty viewer. */
export async function buildStandaloneHTML(bundle, pkg, title) {
  const b64 = pkg ? await blobToBase64(new Blob([pkg])) : '';
  const parts = [
    '<!doctype html>\n<html lang="en">\n<head>\n<meta charset="utf-8">\n<meta name="viewport" content="width=device-width, initial-scale=1">\n',
    `<title>${escHTML(title)}</title>\n<style>\n${bundle.app['css/app.css'] || ''}\n</style>\n</head>\n<body>\n<div id="app"></div>\n`,
    '<noscript>Corridor Viewer needs a modern browser with JavaScript (Chrome, Edge, Firefox or Safari).</noscript>\n',
    '<script id="cv-bundle" type="application/json">', escJSON(bundle), '</script>\n',
    pkg ? '<script id="cv-project" type="application/octet-stream">' : '', b64, pkg ? '</script>\n' : '',
    `<script>${BOOT}</script>\n</body>\n</html>\n`,
  ];
  return new Blob(parts, { type: 'text/html' });
}

export async function exportStandalone(app) {
  const empty = !app.models.length && !app.alignments.length;
  const opts = { embedLibs: true };
  const body = h('div', null,
    empty
      ? h('p', null, 'Nothing is loaded, so this creates the empty viewer as one .html file. Anyone can double-click it and drag in FBX/OBJ and LandXML files — nothing to install, nothing uploaded.')
      : h('p', null, 'Creates one .html file with the viewer, the 3D libraries and this whole project (models, alignments, materials, routes and saved views). Recipients just double-click it — nothing to install, nothing uploaded.'),
    row('Offline', h('label', { class: 'wrap' }, check(true, (v) => { opts.embedLibs = v; }), 'include 3D libraries (works without internet)')),
    empty ? null : h('p', { class: 'hint' }, 'Tip: save a view first — the file opens at the first saved view. Large models make large files (roughly the size of the saved project).'));
  const go = await modal(empty ? 'Download the viewer as a single HTML file' : 'Share as a single HTML file', body, [{ label: 'Cancel', value: null }, { label: 'Export', value: 'go', primary: true }]);
  if (go !== 'go') return;
  const result = await app.run('Exporting HTML', async (p) => {
    const pkg = empty ? null : await buildPackage(app, (phase, f) => p(phase, f * 0.7));
    p('Collecting viewer code', 0.75);
    const bundle = await collectBundle(opts);
    p('Writing file', 0.85);
    const title = empty ? 'Corridor Viewer' : `${app.project.name || 'Corridor project'} — Corridor Viewer`;
    const blob = await buildStandaloneHTML(bundle, pkg, title);
    const name = empty ? 'Corridor Viewer' : (app.project.name || 'project').replace(/[^\w\- ]+/g, '_');
    downloadBlob(blob, `${name}.html`);
    return blob.size;
  });
  if (result) toast(`Exported ${(result / 1e6).toFixed(1)} MB HTML. Share it by email, Teams, SharePoint or a USB stick.`, 'good', 9000);
}
