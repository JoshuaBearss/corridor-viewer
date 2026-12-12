import { h, button, select, check, range, row, num, text, clear, section, pickFiles, toast, askConfirm } from '../dom.js';
import { rgbToHex } from '../../core/util.js';
import { cloneDefaultClasses } from '../../model/classes.js';
import { sampleMedia, matchClassColor } from '../../tools/colormatch.js';

export function materialsPanel(app) {
  const el = h('div');
  const mm = app.materials;
  const classBox = h('div');
  const matchBox = h('div');
  const openSet = new Set();

  function texOptions() {
    return [{ value: '', label: '(no texture)' }, ...mm.library.list().map((t) => ({ value: t.key, label: t.name }))];
  }

  function renderClasses() {
    clear(classBox);
    classBox.append(h('h3', null, 'Material classes', h('span', { class: 'grow' }),
      button('Add', () => { const name = prompt('Name of the new class', 'Custom'); if (name) { mm.addClass(name); renderClasses(); app.bus.emit('classes-list-changed'); } }, { cls: 'small', iconName: 'add' })));
    classBox.append(h('p', { class: 'hint' }, 'Colors and textures apply to every element in a class. Textures embedded in FBX exports (e.g. FDOT patterns) are used automatically.'));
    const list = h('div', { class: 'list' });
    const texOpts = texOptions();
    mm.classes.forEach((c, i) => {
      const color = h('input', { type: 'color', value: c.color, title: 'Base color' });
      color.addEventListener('input', () => { c.color = color.value; mm.updateUniforms(); });
      const vis = check(c.visible !== false, (v) => { c.visible = v; mm.updateUniforms(); }, { title: 'Show/hide this class' });
      const name = h('span', { class: 'name', title: c.key }, c.name);
      const more = button('', null, { cls: 'ghost icon small', iconName: openSet.has(i) ? 'chevronUp' : 'chevronDown', title: 'Texture & finish' });
      const item = h('div', { class: 'item' }, vis, color, name, more);
      const details = h('div', { style: { padding: '4px 8px 8px 32px', display: openSet.has(i) ? 'block' : 'none', borderTop: '1px solid var(--border)' } });
      more.addEventListener('click', () => { if (openSet.has(i)) openSet.delete(i); else openSet.add(i); renderClasses(); });
      if (openSet.has(i)) {
        details.append(row('Name', text(c.name, (v) => { c.name = v || c.name; renderClasses(); app.bus.emit('classes-list-changed'); }, { class: 'grow' })));
        details.append(row('Texture', select(texOpts, c.tex || '', (v) => { c.tex = v; c.texLocked = true; mm.updateUniforms(); }, { class: 'grow' })));
        const sv = h('span', { class: 'val' }, String(c.scale));
        details.append(row('Texture size', range(c.scale, 0.5, 40, 0.5, (v) => { c.scale = v; sv.textContent = String(v); mm.updateUniforms(); }), sv));
        const tv = h('span', { class: 'val' }, (c.texStrength ?? 0).toFixed(2));
        details.append(row('Texture amount', range(c.texStrength ?? 0, 0, 1, 0.05, (v) => { c.texStrength = v; tv.textContent = v.toFixed(2); mm.updateUniforms(); }), tv));
        const rv = h('span', { class: 'val' }, (c.rough ?? 0.9).toFixed(2));
        details.append(row('Roughness', range(c.rough ?? 0.9, 0.05, 1, 0.01, (v) => { c.rough = v; rv.textContent = v.toFixed(2); mm.updateUniforms(); }), rv));
        details.append(row('Options',
          h('label', { class: 'wrap' }, check(c.metal, (v) => { c.metal = v; mm.updateUniforms(); }), 'metal'),
          h('label', { class: 'wrap' }, check(c.useSource, (v) => { c.useSource = v; mm.updateUniforms(); }), 'tint by file colors'),
          h('label', { class: 'wrap' }, check(c.castShadow !== false, (v) => { c.castShadow = v; mm.updateUniforms(); }), 'shadows')));
      }
      list.append(h('div', null, item, details));
    });
    classBox.append(list);
    classBox.append(h('div', { class: 'wrap', style: { marginTop: '8px' } },
      button('Reset to defaults', async () => {
        if (!(await askConfirm('Reset all class colors and textures to the defaults?', { title: 'Reset classes', ok: 'Reset', danger: true }))) return;
        mm.classes = cloneDefaultClasses();
        mm.adoptSourceTextures();
        mm.updateUniforms();
        for (const m of app.models) { m.classify(mm); m.refreshClassIds(); }
        renderClasses();
        app.bus.emit('classes-list-changed');
      }, { cls: 'small' }),
      button('Add texture image…', async () => {
        const files = await pickFiles({ accept: 'image/*' });
        for (const f of files) await mm.library.addImage(f.name, await f.arrayBuffer(), f.type);
        if (files.length) { mm.updateUniforms(); renderClasses(); toast(`Added ${files.length} texture(s).`, 'good'); }
      }, { cls: 'small' }),
      h('label', { class: 'wrap', style: { alignItems: 'center', marginLeft: 'auto' } }, check(mm.uniforms.uTexOn.value > 0, (v) => { mm.uniforms.uTexOn.value = v ? 1 : 0; app.viewer.invalidate(); }), 'textures')));
  }

  // ---------------------------------------------------------------- color match
  let media = null, target = null;
  function renderMatch() {
    clear(matchBox);
    const body = h('div');
    body.append(h('p', { class: 'hint' }, 'Load a frame or video from the Civil Engine rendering, click a material in it, then click the same material in the 3D view. The class color is tuned until the rendered result matches.'));
    body.append(h('div', { class: 'wrap' }, button('Load image or video…', async () => {
      const f = await pickFiles({ accept: 'image/*,video/*', multiple: false });
      if (f[0]) setMedia(f[0]);
    }, { cls: 'small' })));
    if (media) {
      body.append(media.el);
      const clsSel = select(mm.classes.map((c, i) => ({ value: String(i), label: c.name })), String(matchBox.dataset.cls || 0), (v) => { matchBox.dataset.cls = v; });
      const sw = h('span', { class: 'swatch', style: { width: '28px', height: '20px', background: target ? rgbToHex(target) : 'transparent' } });
      body.append(row('Class', clsSel));
      body.append(row('Sampled', sw, h('span', { class: 'mono muted' }, target ? rgbToHex(target) : 'click the image')));
      body.append(h('div', { class: 'wrap' },
        button('Use sampled color as-is', () => {
          if (!target) return toast('Click the reference first.', 'warn');
          const c = mm.classes[+clsSel.value];
          c.color = rgbToHex(target);
          mm.updateUniforms();
          renderClasses();
        }, { cls: 'small' }),
        button('Match in 3D view…', () => {
          if (!target) return toast('Click the reference first.', 'warn');
          const ci = +clsSel.value;
          app.setTool({
            name: 'colormatch',
            hint: `Click "${mm.classes[ci].name}" in the 3D view where it looks like the sampled spot (similar lighting).`,
            click: ({ ev }) => {
              const r = app.viewer.renderer.domElement.getBoundingClientRect();
              const res = matchClassColor(app, ci, target, ev.clientX - r.left, ev.clientY - r.top);
              app.setTool(null);
              renderClasses();
              toast(`Adjusted ${mm.classes[ci].name}: ${res.color}`, 'good');
            },
          });
        }, { cls: 'small primary' })));
    }
    matchBox.append(section('Color match to rendering', body, !!media));
  }

  function setMedia(file) {
    const url = URL.createObjectURL(file);
    const isVideo = /^video\//.test(file.type) || /\.(mp4|webm|mov)$/i.test(file.name);
    const m = isVideo ? h('video', { class: 'ref-media', src: url, controls: true, muted: true, playsInline: true }) : h('img', { class: 'ref-media', src: url });
    m.addEventListener(isVideo ? 'pointerdown' : 'click', (e) => {
      if (isVideo && e.offsetY > m.clientHeight - 40) return; // leave the video controls usable
      e.preventDefault();
      if (isVideo) m.pause();
      const w = m.videoWidth || m.naturalWidth, hh = m.videoHeight || m.naturalHeight;
      const x = (e.offsetX / m.clientWidth) * w, y = (e.offsetY / m.clientHeight) * hh;
      try { target = sampleMedia(m, x, y, 3); } catch (err) { toast('Could not read that frame: ' + err.message, 'error'); return; }
      renderMatch();
    });
    media = { el: m, file };
    renderMatch();
    app.shell.showTab('materials');
  }

  app.bus.on('reference-media', (f) => setMedia(f));
  app.bus.on('classes-changed', () => { /* uniforms updated; nothing to redraw */ });
  app.bus.on('textures-changed', renderClasses);
  app.bus.on('models-changed', renderClasses);
  el.append(classBox, matchBox);
  renderClasses();
  renderMatch();
  void num;
  return { id: 'materials', title: 'Look', el };
}
