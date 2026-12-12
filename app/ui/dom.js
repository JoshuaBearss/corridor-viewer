// Tiny DOM helpers.

export function h(tag, props, ...children) {
  const el = document.createElement(tag);
  if (props) {
    for (const [k, v] of Object.entries(props)) {
      if (v === undefined || v === null || v === false) continue;
      if (k === 'class') el.className = v;
      else if (k === 'style' && typeof v === 'object') Object.assign(el.style, v);
      else if (k === 'dataset') Object.assign(el.dataset, v);
      else if (k.startsWith('on') && typeof v === 'function') el.addEventListener(k.slice(2).toLowerCase(), v);
      else if (k === 'html') el.innerHTML = v;
      else if (k in el && typeof v !== 'string') el[k] = v;
      else if (k === 'value') el.value = v;
      else el.setAttribute(k, v === true ? '' : v);
    }
  }
  append(el, children);
  return el;
}

function append(el, children) {
  for (const c of children) {
    if (c === null || c === undefined || c === false) continue;
    if (Array.isArray(c)) append(el, c);
    else if (c instanceof Node) el.appendChild(c);
    else el.appendChild(document.createTextNode(String(c)));
  }
}

export const $ = (sel, root = document) => root.querySelector(sel);
export function clear(el) { while (el.firstChild) el.removeChild(el.firstChild); return el; }

// ---- icons (inline SVG, stroke = currentColor) ----
const ICONS = {
  play: '<path d="M7 4.5v15l12-7.5z" fill="currentColor" stroke="none"/>',
  pause: '<path d="M7 4h3.5v16H7zM13.5 4H17v16h-3.5z" fill="currentColor" stroke="none"/>',
  stop: '<rect x="6" y="6" width="12" height="12" rx="1" fill="currentColor" stroke="none"/>',
  rec: '<circle cx="12" cy="12" r="6" fill="currentColor" stroke="none"/>',
  open: '<path d="M3 7a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z"/>',
  save: '<path d="M5 3h11l3 3v13a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2z"/><path d="M7 3v6h8V3M7 21v-7h10v7"/>',
  add: '<path d="M12 5v14M5 12h14"/>',
  export: '<path d="M12 3v12M7 8l5-5 5 5"/><path d="M5 14v5a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2v-5"/>',
  eye: '<path d="M2 12s3.6-7 10-7 10 7 10 7-3.6 7-10 7S2 12 2 12z"/><circle cx="12" cy="12" r="3"/>',
  eyeOff: '<path d="M3 3l18 18M10.6 5.1A10 10 0 0 1 12 5c6.4 0 10 7 10 7a17 17 0 0 1-3.2 4.1M6.6 6.6A17 17 0 0 0 2 12s3.6 7 10 7a9.6 9.6 0 0 0 5.4-1.6"/><path d="M9.9 9.9a3 3 0 0 0 4.2 4.2"/>',
  trash: '<path d="M4 7h16M9 7V4h6v3M6 7l1 13h10l1-13"/>',
  target: '<circle cx="12" cy="12" r="8"/><circle cx="12" cy="12" r="2"/><path d="M12 2v4M12 18v4M2 12h4M18 12h4"/>',
  car: '<path d="M3 13l2-6h14l2 6v5h-3v-2H6v2H3z"/><circle cx="7.5" cy="14.5" r="1"/><circle cx="16.5" cy="14.5" r="1"/>',
  orbit: '<ellipse cx="12" cy="12" rx="10" ry="4"/><circle cx="12" cy="12" r="2.5"/>',
  look: '<circle cx="12" cy="12" r="9"/><path d="M12 3v3M12 18v3M3 12h3M18 12h3"/><circle cx="12" cy="12" r="1.5" fill="currentColor"/>',
  menu: '<path d="M4 6h16M4 12h16M4 18h16"/>',
  camera: '<path d="M3 8a2 2 0 0 1 2-2h2l2-2h6l2 2h2a2 2 0 0 1 2 2v9a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z"/><circle cx="12" cy="12.5" r="3.5"/>',
  ruler: '<path d="M3 17L17 3l4 4L7 21z"/><path d="M7 13l2 2M10 10l2 2M13 7l2 2"/>',
  swap: '<path d="M7 7h13l-3-3M17 17H4l3 3"/>',
  frame: '<path d="M4 9V4h5M15 4h5v5M20 15v5h-5M9 20H4v-5"/>',
  pin: '<path d="M12 21s-6-5.7-6-11a6 6 0 0 1 12 0c0 5.3-6 11-6 11z"/><circle cx="12" cy="10" r="2"/>',
  close: '<path d="M6 6l12 12M18 6L6 18"/>',
  map: '<path d="M9 4L3 6v14l6-2 6 2 6-2V4l-6 2z"/><path d="M9 4v14M15 6v14"/>',
  help: '<circle cx="12" cy="12" r="9"/><path d="M9.5 9a2.5 2.5 0 1 1 3.5 2.3c-.7.3-1 .9-1 1.7M12 17h.01"/>',
  chevronUp: '<path d="M6 15l6-6 6 6"/>',
  chevronDown: '<path d="M6 9l6 6 6-6"/>',
};

export function icon(name) {
  const span = document.createElement('span');
  span.style.display = 'inline-flex';
  span.innerHTML = `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round">${ICONS[name] || ''}</svg>`;
  return span.firstChild;
}

export function button(label, onClick, { cls = '', title = '', iconName = '', disabled = false } = {}) {
  const b = h('button', { class: 'btn ' + cls, title: title || undefined, type: 'button', disabled }, iconName ? icon(iconName) : null, label || null);
  if (onClick) b.addEventListener('click', onClick);
  return b;
}

export function select(options, value, onChange, props = {}) {
  const s = h('select', props);
  for (const o of options) {
    const opt = typeof o === 'object' ? o : { value: o, label: o };
    s.appendChild(h('option', { value: opt.value }, opt.label));
  }
  if (value !== undefined) s.value = value;
  if (onChange) s.addEventListener('change', () => onChange(s.value));
  return s;
}

export function num(value, onChange, { step = 'any', min, max, width, title } = {}) {
  const i = h('input', { type: 'number', step, min, max, title, value: Number.isFinite(value) ? String(value) : '' });
  if (width) i.style.width = width;
  if (onChange) i.addEventListener('change', () => { const v = parseFloat(i.value); if (Number.isFinite(v)) onChange(v); });
  return i;
}

export function text(value, onChange, props = {}) {
  const i = h('input', { type: 'text', value: value ?? '', ...props });
  if (onChange) i.addEventListener('change', () => onChange(i.value));
  return i;
}

export function check(checked, onChange, props = {}) {
  const c = h('input', { type: 'checkbox', ...props });
  c.checked = !!checked;
  if (onChange) c.addEventListener('change', () => onChange(c.checked));
  return c;
}

export function range(value, min, max, step, onInput) {
  const r = h('input', { type: 'range', min, max, step });
  r.value = String(value);
  if (onInput) r.addEventListener('input', () => onInput(parseFloat(r.value)));
  return r;
}

export function row(label, ...controls) {
  return h('div', { class: 'row' }, label ? h('label', { class: 'lbl' }, label) : null, ...controls);
}

export function section(title, body, open = true) {
  const d = h('details', { class: 'sec' }, h('summary', null, title), h('div', { class: 'body' }, body));
  d.open = open;
  return d;
}

/** Open a file picker. Resolves to an array of Files. */
export function pickFiles({ accept = '', multiple = true } = {}) {
  return new Promise((resolve) => {
    const i = h('input', { type: 'file', accept, multiple });
    i.style.display = 'none';
    document.body.appendChild(i);
    i.addEventListener('change', () => { resolve([...i.files]); i.remove(); });
    i.addEventListener('cancel', () => { resolve([]); i.remove(); });
    i.click();
  });
}

// ---- toasts ----
let toastHost = null;
export function setToastHost(el) { toastHost = el; }
export function toast(msg, type = 'info', ms = 4200) {
  if (!toastHost) { console.log('[toast]', msg); return; }
  const t = h('div', { class: `toast glass ${type}` }, msg);
  toastHost.appendChild(t);
  const kill = () => { t.style.transition = 'opacity .3s'; t.style.opacity = '0'; setTimeout(() => t.remove(), 300); };
  const timer = setTimeout(kill, ms);
  t.addEventListener('click', () => { clearTimeout(timer); kill(); });
  return t;
}

// ---- modal ----
export function modal(title, content, buttons = [{ label: 'Close' }]) {
  return new Promise((resolve) => {
    const close = (v) => { back.remove(); document.removeEventListener('keydown', onKey); resolve(v); };
    const onKey = (e) => { if (e.key === 'Escape') close(null); };
    const foot = h('footer', null, buttons.map((b) => button(b.label, () => {
      if (b.onClick && b.onClick() === false) return;
      close(b.value ?? b.label);
    }, { cls: b.primary ? 'primary' : b.danger ? 'danger' : '' })));
    const box = h('div', { class: 'modal' }, h('header', null, h('span', { class: 'grow' }, title), button('', () => close(null), { cls: 'ghost icon', iconName: 'close', title: 'Close' })), h('div', { class: 'content' }, content), foot);
    const back = h('div', { class: 'modal-back' }, box);
    back.addEventListener('mousedown', (e) => { if (e.target === back) close(null); });
    document.addEventListener('keydown', onKey);
    document.body.appendChild(back);
    const first = box.querySelector('input, select, textarea');
    if (first) first.focus();
  });
}

/**
 * Yes/no question in the app's own dialog. Use instead of window.confirm(), which some browsers and
 * embedded browser panes never show (they answer "Cancel" on their own, so the action silently fails).
 */
export async function askConfirm(message, { title = 'Please confirm', ok = 'OK', danger = false } = {}) {
  const r = await modal(title, h('p', null, message), [{ label: 'Cancel', value: false }, { label: ok, value: true, primary: !danger, danger }]);
  return r === true;
}
