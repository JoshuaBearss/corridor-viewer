// Minimal event emitter used as the app-wide message bus.
export class Emitter {
  constructor() { this._h = new Map(); }
  on(evt, fn) {
    if (!this._h.has(evt)) this._h.set(evt, new Set());
    this._h.get(evt).add(fn);
    return () => this.off(evt, fn);
  }
  once(evt, fn) {
    const off = this.on(evt, (...a) => { off(); fn(...a); });
    return off;
  }
  off(evt, fn) { this._h.get(evt)?.delete(fn); }
  emit(evt, ...args) {
    const hs = this._h.get(evt);
    if (!hs) return;
    for (const fn of [...hs]) {
      try { fn(...args); } catch (e) { console.error(`[event ${evt}]`, e); }
    }
  }
}
