// Page layout: top bar, sidebar with tabbed panels, viewport overlays.

import { h, icon, button, toast, setToastHost, pickFiles, clear } from './dom.js';
import { projectPanel } from './panels/project.js';
import { modelPanel } from './panels/model.js';
import { materialsPanel } from './panels/materials.js';
import { alignmentsPanel } from './panels/alignments.js';
import { drivePanel } from './panels/drive.js';
import { viewsPanel } from './panels/views.js';
import { toolsPanel } from './panels/tools.js';
import { createHUD } from './hud.js';
import { createDriveBar } from './drivebar.js';
import { createMinimap } from './minimap.js';
import { createXSectionPanel } from './xsection-panel.js';
import { installInteraction } from './interact.js';

const LOGO = `<svg viewBox="0 0 24 24" fill="none"><path d="M3 20 C 8 14, 10 9, 12 4" stroke="#ffd54a" stroke-width="2.2" stroke-linecap="round"/><path d="M21 20 C 16 14, 14 9, 12 4" stroke="#3b9eff" stroke-width="2.2" stroke-linecap="round"/><path d="M12 8v2M12 13v2M12 18v2" stroke="#dbe3ea" stroke-width="1.6" stroke-linecap="round"/></svg>`;

export const ACCEPT = '.fbx,.obj,.mtl,.prj,.xml,.landxml,.cdproj,.zip,.jpg,.jpeg,.png,.mp4,.webm,.dgn,.ce';

export function createShell(app, root) {
  clear(root);
  const brand = h('div', { class: 'brand', html: LOGO + '<span>Corridor Viewer</span>' });
  const projName = h('input', { class: 'proj-name', type: 'text', value: app.project.name, title: 'Project name' });
  projName.addEventListener('change', () => { app.project.name = projName.value.trim() || 'Untitled project'; app.bus.emit('project-changed'); });
  const stats = h('div', { class: 'stats' });
  const topbar = h('header', { id: 'topbar' },
    button('', () => root.classList.toggle('collapsed'), { cls: 'ghost icon', iconName: 'menu', title: 'Show/hide side panel' }),
    brand, projName, h('div', { class: 'spacer' }), stats,
    button('Add files', async () => { const f = await pickFiles({ accept: ACCEPT }); if (f.length) app.addFiles(f); }, { iconName: 'add', title: 'Add FBX/OBJ models, LandXML alignments, textures or a project' }),
    button('Open', async () => { const f = await pickFiles({ accept: '.cdproj,.zip', multiple: false }); if (f.length) app.addFiles(f); }, { iconName: 'open', title: 'Open a project package (.cdproj)' }),
    button('Save', async () => { const m = await import('../project/package.js'); m.saveProject(app); }, { iconName: 'save', title: 'Save project package (.cdproj) with all files' }),
    button('Share', async () => { const m = await import('../project/standalone.js'); m.exportStandalone(app); }, { cls: 'primary', iconName: 'export', title: 'Export a single HTML file that opens the whole project in any browser' }),
  );

  const tabsEl = h('div', { class: 'tabs', role: 'tablist' });
  const panelsEl = h('div', { style: { flex: '1', minHeight: '0', display: 'flex', flexDirection: 'column' } });
  const sidebar = h('aside', { id: 'sidebar' }, tabsEl, panelsEl);

  const viewport = h('main', { id: 'viewport' });
  const toasts = h('div', { id: 'toasts', class: 'overlay' });
  setToastHost(toasts);
  const pTitle = h('div', { class: 'p-title' }), pPhase = h('div', { class: 'p-phase' }), pBar = h('div');
  const progressEl = h('div', { id: 'progress', class: 'overlay glass' }, pTitle, pPhase, h('div', { class: 'bar' }, pBar));
  const dropzone = h('div', { id: 'dropzone', class: 'overlay' }, 'Drop models, LandXML or a project file');
  const toolhint = h('div', { id: 'toolhint', class: 'overlay glass' });
  const empty = h('div', { id: 'emptystate', class: 'overlay' }, h('div', { class: 'box glass' },
    h('h2', null, 'Load a corridor model'),
    h('p', null, 'Drop an FBX or OBJ export from OpenRoads Designer and a LandXML file with alignments & profiles — or open a saved project package.'),
    h('div', { class: 'wrap' },
      button('Add files…', async () => { const f = await pickFiles({ accept: ACCEPT }); if (f.length) app.addFiles(f); }, { cls: 'primary', iconName: 'add' }),
      button('Open project…', async () => { const f = await pickFiles({ accept: '.cdproj,.zip', multiple: false }); if (f.length) app.addFiles(f); }, { iconName: 'open' })),
    h('p', { class: 'muted', style: { fontSize: '12px', marginTop: '14px' } }, 'Everything runs locally in this browser — files are not uploaded anywhere.')));
  viewport.append(toasts, progressEl, dropzone, toolhint, empty);
  root.append(topbar, sidebar, viewport);

  const panels = [];
  const shell = {
    root, viewport, dropzone, toolhint, sidebar,
    progress(title, phase, frac) {
      if (!title) { progressEl.classList.remove('show'); return; }
      progressEl.classList.add('show');
      pTitle.textContent = title;
      pPhase.textContent = phase || '';
      pBar.style.width = `${Math.round((frac || 0) * 100)}%`;
    },
    showTab(id) {
      for (const p of panels) {
        const on = p.id === id;
        p.tab.classList.toggle('active', on);
        p.el.classList.toggle('active', on);
        if (on) p.onShow?.();
      }
      shell.activeTab = id;
      root.classList.remove('collapsed');
      app.bus.emit('tab-changed', id);
    },
    setToolHint(text) {
      toolhint.textContent = text || '';
      toolhint.classList.toggle('show', !!text);
    },
    mount() {
      const defs = [projectPanel, modelPanel, materialsPanel, alignmentsPanel, drivePanel, viewsPanel, toolsPanel];
      for (const make of defs) {
        const p = make(app);
        p.el.classList.add('panel');
        p.tab = h('button', { class: 'tab', role: 'tab', onclick: () => shell.showTab(p.id) }, p.title);
        tabsEl.appendChild(p.tab);
        panelsEl.appendChild(p.el);
        panels.push(p);
      }
      shell.showTab('project');
      createHUD(app, viewport);
      createDriveBar(app, viewport);
      createMinimap(app, viewport);
      createXSectionPanel(app, viewport);
      installInteraction(app);
      const updateEmpty = () => empty.classList.toggle('hide', app.models.length > 0 || app.alignments.length > 0);
      app.bus.on('models-changed', updateEmpty);
      app.bus.on('alignments-changed', updateEmpty);
      app.bus.on('project-changed', () => { projName.value = app.project.name; document.title = `${app.project.name} — Corridor Viewer`; });
      setInterval(() => {
        const v = app.viewer.stats;
        // the viewer renders on demand, so frame rate only means something while it animates
        const rate = app.viewer._animating > 0 ? `${Math.round(v.fps)} fps · ` : '';
        stats.textContent = `${rate}${(v.triangles / 1e6).toFixed(2)}M tris · ${v.calls} draws`;
      }, 1000);
      app.bus.on('drive-play', (on) => { if (on && window.innerWidth < 1100) root.classList.add('collapsed'); });
    },
  };
  return shell;
}

export { toast, icon };
