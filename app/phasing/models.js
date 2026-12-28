// Simple procedural models for the phasing preview in the viewer (Unreal gets detailed models). Built in feet,
// +X = forward (the placement's yaw), +Y = up, +Z = right; vertex colors in sRGB hex.

import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';

const YELLOW = '#e2a91c', DARK = '#2a2b2d', STEEL = '#6f7378', GLASS = '#1a2430', BLACK = '#121314';

function kit() {
  const parts = [];
  const color = (g, col) => {
    g = g.index ? g.toNonIndexed() : g;
    for (const k of Object.keys(g.attributes)) if (!['position', 'normal'].includes(k)) g.deleteAttribute(k);
    const n = g.attributes.position.count, a = new Float32Array(n * 3), c = new THREE.Color(col);
    for (let i = 0; i < n; i++) c.toArray(a, i * 3);
    g.setAttribute('color', new THREE.BufferAttribute(a, 3));
    parts.push(g);
    return g;
  };
  return {
    box(x, y, z, sx, sy, sz, col, rot = null) { const g = new THREE.BoxGeometry(sx, sy, sz); if (rot) g.rotateZ(rot); g.translate(x, y, z); return color(g, col); },
    cyl(x, y, z, r, len, col, axis = 'z', seg = 16, r2 = r) { const g = new THREE.CylinderGeometry(r2, r, len, seg); if (axis === 'z') g.rotateX(Math.PI / 2); else if (axis === 'x') g.rotateZ(Math.PI / 2); g.translate(x, y, z); return color(g, col); },
    sphere(x, y, z, r, col, half = false) { const g = new THREE.SphereGeometry(r, 14, 10, 0, Math.PI * 2, 0, half ? Math.PI / 2 : Math.PI); g.translate(x, y, z); return color(g, col); },
    extrude(pts, depth, col, z0 = 0) { const g = new THREE.ExtrudeGeometry(new THREE.Shape(pts.map(([x, y]) => new THREE.Vector2(x, y))), { depth, bevelEnabled: false }); g.translate(0, 0, z0 - depth / 2); return color(g, col); },
    done() { return mergeGeometries(parts); },
  };
}

const wheels = (k, xs, half, r, w = 1.4) => { for (const x of xs) for (const s of [-1, 1]) { k.cyl(x, r, s * half, r, w, BLACK); k.cyl(x, r, s * (half + 0.05), r * 0.5, w * 0.9, '#8e9094'); } };
const tracks = (k, len, half, h = 3) => { for (const s of [-1, 1]) { k.box(0, h / 2, s * half, len, h, 2.2, DARK); for (let x = -len / 2 + 1; x < len / 2; x += 1.2) k.box(x, 0.12, s * half, 0.5, 0.24, 2.3, BLACK); } };
const cab = (k, x, y, z, sx, sy, sz, col = YELLOW) => { k.box(x, y + sy / 2, z, sx, sy, sz, col); k.box(x + sx * 0.02, y + sy * 0.62, z, sx * 1.02, sy * 0.5, sz * 0.9, GLASS); k.box(x, y + sy + 0.1, z, sx * 1.05, 0.2, sz * 1.05, col); };

const BUILD = {
  excavator(k) {
    tracks(k, 15, 4.2, 3.2);
    k.cyl(0, 3.6, 0, 3.2, 0.8, DARK, 'y', 20);
    k.box(-1.2, 5.6, 0, 10.5, 3.4, 8.6, YELLOW);
    k.box(-6.2, 5.8, 0, 1.6, 3.6, 8.8, '#d39b14');
    cab(k, 2.2, 7.3, -2.6, 4.6, 5.6, 3.4);
    k.box(6.8, 10.2, 1.2, 13.5, 1.6, 1.5, YELLOW, 0.62);
    k.box(13.2, 9.3, 1.2, 1.4, 10, 1.3, YELLOW, -0.25);
    k.box(14.6, 3.6, 1.2, 3.2, 2.6, 3.6, DARK, 0.3);
    k.cyl(4.9, 8.1, 2.6, 0.32, 6, STEEL, 'x');
  },
  dozer(k) {
    tracks(k, 12, 4, 3);
    k.box(0.5, 4.4, 0, 8.5, 3, 6.6, YELLOW);
    k.box(-1.5, 6, 0, 4, 1, 6.4, YELLOW);
    cab(k, -2.4, 5.9, 0, 4.2, 5, 4.6);
    k.box(7.8, 2.6, 0, 0.8, 4.4, 11.6, YELLOW, 0.15);
    for (const s of [-1, 1]) k.box(5.6, 2.2, s * 4.4, 4.6, 0.7, 0.7, YELLOW);
    k.box(-7, 2.2, 0, 1.2, 3.6, 1.2, DARK, -0.3);
  },
  dump_truck(k, bed = '#d9d9d6') {
    wheels(k, [9.2, -3.2, -7.4], 3.5, 1.75);
    k.box(-1, 2.6, 0, 22, 1, 4.2, DARK);
    cab(k, 8.6, 2.6, 0, 5.2, 5.4, 7.6, '#e9e9e6');
    k.box(11.6, 3.6, 0, 1.4, 2.4, 7.4, '#cfd0cc');
    k.extrude([[-12, 3.2], [5, 3.2], [5.6, 8.6], [-12.3, 8.6]], 7.8, bed);
    k.box(-3.4, 8.7, 0, 16.6, 0.25, 7.9, '#bdbdb8');
  },
  articulated_hauler(k) {
    wheels(k, [11, -2.6, -8.8], 4, 2.6, 2);
    k.box(10.6, 4.4, 0, 7, 3.6, 7.6, YELLOW);
    cab(k, 9.6, 6.2, 0, 4.6, 5, 5.2);
    k.extrude([[-13, 4.4], [4.4, 4.4], [5.4, 11], [-13.6, 9.6]], 9.2, YELLOW);
  },
  motor_grader(k) {
    wheels(k, [13.4, -6.4, -10.8], 3.8, 2.3, 1.6);
    k.box(5.5, 4.4, 0, 18, 1.4, 1.6, YELLOW);
    k.box(-8.4, 4.2, 0, 9, 3.6, 6.4, YELLOW);
    cab(k, -3.6, 5, 0, 4.8, 5.6, 6.2);
    k.box(3, 1.4, 0, 1, 1.8, 12, '#3a3b3d', 0);
    k.box(15, 2.6, 0, 1.2, 2.2, 8, YELLOW);
  },
  padfoot_roller(k, smooth = false) {
    k.cyl(6.2, 2.7, 0, 2.7, 7, smooth ? '#3b3c3e' : '#2f3032', 'z', 24);
    if (!smooth) for (let a = 0; a < 6.28; a += 0.35) for (let z = -3; z <= 3; z += 1) k.box(6.2 + Math.cos(a) * 2.85, 2.7 + Math.sin(a) * 2.85, z, 0.35, 0.35, 0.35, '#2a2b2c');
    k.box(6.2, 4.4, 0, 3.4, 1.2, 7.6, YELLOW);
    wheels(k, [-4.4], 3.3, 2.6, 1.8);
    k.box(-3.2, 4.2, 0, 8, 3, 5.8, YELLOW);
    k.box(-2.2, 6, 0, 3.4, 0.4, 4.4, DARK);
    for (const s of [-1, 1]) for (const x of [-3.8, -0.8]) k.box(x, 8.4, s * 2.1, 0.3, 4.6, 0.3, DARK);
    k.box(-2.3, 10.7, 0, 3.8, 0.25, 4.8, YELLOW);
  },
  smooth_roller(k) { BUILD.padfoot_roller(k, true); },
  tandem_roller(k) {
    for (const x of [4.2, -4.2]) k.cyl(x, 2.1, 0, 2.1, 5.4, '#3b3c3e', 'z', 24);
    k.box(0, 4, 0, 11, 2.2, 5.8, YELLOW);
    k.box(0, 5.4, 0, 2.6, 0.4, 3.6, DARK);
    for (const s of [-1, 1]) for (const x of [-1.2, 1.2]) k.box(x, 7.6, s * 1.9, 0.25, 4.2, 0.25, DARK);
    k.box(0, 9.7, 0, 3.4, 0.22, 4.6, YELLOW);
  },
  water_truck(k) {
    wheels(k, [9.2, -3.2, -7.4], 3.5, 1.75);
    k.box(-1, 2.6, 0, 22, 1, 4.2, DARK);
    cab(k, 8.6, 2.6, 0, 5.2, 5.4, 7.6, '#e9e9e6');
    k.cyl(-3.2, 6, 0, 3.2, 15.5, '#d8d8d2', 'x', 20);
    k.box(-11.6, 3.2, 0, 0.6, 0.6, 7, DARK);
  },
  asphalt_paver(k) {
    tracks(k, 11, 3.6, 2.4);
    k.box(6.5, 3.4, 0, 4, 2.6, 10, YELLOW);
    k.box(0, 4.2, 0, 9, 3.6, 8.6, YELLOW);
    k.box(-6.4, 1.6, 0, 3, 2.2, 13, '#3f4042');
    k.box(-3.4, 6.6, 0, 4, 0.5, 8.6, DARK);
    for (const s of [-1, 1]) k.box(-3.4, 8.8, s * 3.6, 0.3, 4.2, 0.3, DARK);
    k.box(-3.4, 11, 0, 5.6, 0.3, 9.2, YELLOW);
    k.box(6.8, 4.9, 0, 3.6, 0.4, 9.6, '#191a1b');
  },
  wheel_loader(k) {
    wheels(k, [5.6, -5.6], 3.9, 2.8, 2);
    k.box(-5.4, 4.6, 0, 8, 4, 6.4, YELLOW);
    k.box(3.6, 4, 0, 5, 2.6, 5.4, YELLOW);
    cab(k, -1.6, 5.6, 0, 4.6, 5.4, 5);
    for (const s of [-1, 1]) k.box(8.4, 4.4, s * 2.6, 6.5, 1, 0.8, YELLOW, -0.35);
    k.extrude([[0, 0], [3.4, 0], [4, 3.6], [0, 3.2]], 10, YELLOW).translate(10.4, 0.6, 0);
  },
  pickup(k) {
    wheels(k, [5.6, -4.8], 2.85, 1.3, 1);
    k.extrude([[-9.4, 1.2], [9.4, 1.2], [9.6, 3.6], [6.2, 4], [-9.4, 4]], 6.4, '#f1f1ef');
    k.extrude([[-1.6, 4], [4.6, 4], [2.6, 6.4], [-1.4, 6.4]], 6, '#f1f1ef');
    k.extrude([[-1.4, 4.2], [4.2, 4.1], [2.4, 6.1], [-1.2, 6.1]], 6.1, GLASS);
    k.box(-1.2, 6.55, 0, 1, 0.3, 3.2, '#f08a12');
  },
  light_tower(k) {
    wheels(k, [-1], 2.6, 1.1, 0.8);
    k.box(0, 2.6, 0, 7, 2.4, 4.4, '#e8e8e4');
    k.box(0, 14, 0, 0.5, 22, 0.5, STEEL);
    k.box(0, 25, 0, 0.6, 1.6, 6.4, '#d8d8d2');
  },
  // ---- traffic control devices
  barrier(k) { // F-shape, 32" tall, 12.5 ft long (scaled along X to the segment)
    const s = [[-1, 0], [1, 0], [0.92, 0.25], [0.5, 1.08], [0.37, 2.67], [-0.37, 2.67], [-0.5, 1.08], [-0.92, 0.25]];
    k.extrude(s.map(([z, y]) => [z, y]), 12.3, '#c8c6c0').rotateY(Math.PI / 2);
    for (const x of [-4, 0, 4]) k.box(x, 2.3, -0.45, 0.4, 0.3, 0.05, '#f2c230');
  },
  drum(k) {
    k.cyl(0, 1.75, 0, 0.95, 3.1, '#f06a12', 'y', 16, 0.85);
    for (const y of [0.9, 1.6, 2.3, 2.9]) k.cyl(0, y, 0, 0.93, 0.28, '#f4f4f0', 'y', 16, 0.9);
    k.cyl(0, 0.08, 0, 1.4, 0.16, BLACK, 'y', 16);
  },
  crash_cushion(k) {
    k.box(-1, 1.6, 0, 20, 3, 2.6, '#f1c419');
    for (let x = -10; x < 9; x += 2.5) k.box(x, 1.7, 0, 0.25, 3.2, 2.8, '#b8b8b2');
    k.box(9.4, 1.6, 0, 1, 3, 3, '#f4f4f0');
    for (const y of [0.7, 1.6, 2.5]) k.box(9.95, y, 0, 0.05, 0.4, 2.8, BLACK);
  },
  arrow_board(k) {
    wheels(k, [-0.5], 2.6, 1, 0.8);
    k.box(-0.5, 2.2, 0, 5, 1.6, 4.4, '#e8e8e4');
    k.box(1.6, 3.8, 0, 0.3, 4, 0.3, STEEL);
    k.box(2, 7.2, 0, 0.3, 4, 8, BLACK);
    for (let z = -3; z <= 3; z += 1) k.box(2.17, 7.2, z, 0.05, 0.5, 0.5, '#ffb020');
  },
  pcms(k) {
    wheels(k, [-0.5], 3, 1.1, 0.9);
    k.box(-0.5, 2.4, 0, 6, 1.8, 5, '#e8e8e4');
    k.box(1.6, 5.4, 0, 0.35, 6, 0.35, STEEL);
    k.box(1.9, 9.8, 0, 0.6, 5.4, 10.6, BLACK);
  },
  worker(k, vest = '#f26a10', hat = '#f4f4f0') {
    for (const s of [-1, 1]) k.box(0, 1.45, s * 0.35, 0.55, 2.9, 0.5, '#2c3b55');
    for (const s of [-1, 1]) k.box(0.1, 0.15, s * 0.35, 0.95, 0.3, 0.5, '#3d2e22');
    k.box(0, 3.85, 0, 0.75, 1.95, 1.5, vest);
    for (const s of [-1, 1]) k.box(0, 3.75, s * 0.95, 0.42, 1.9, 0.38, '#7d6a5a');
    k.sphere(0, 5.25, 0, 0.42, '#c69c7c');
    k.sphere(0, 5.42, 0, 0.5, hat, true);
    k.box(0, 4.3, 0, 0.78, 0.18, 1.52, '#d8e04a');
  },
};

const cache = new Map();
/** Merged geometry (feet) for a model type; variant for workers' vest/hat colors. */
export function modelGeometry(type, variant = '') {
  const key = type + '|' + variant;
  if (cache.has(key)) return cache.get(key);
  const k = kit(), b = BUILD[type] || BUILD.pickup;
  if (type === 'worker') { const [vest, hat] = variant.split('/'); b(k, vest === 'lime' ? '#c6e02a' : '#f26a10', hat === 'yellow' ? '#f4d21c' : '#f4f4f0'); } else b(k);
  const g = k.done();
  g.computeBoundingSphere();
  cache.set(key, g);
  return g;
}

/** Canvas texture for a sign face or a message sign. */
export function signTexture(d) {
  const W = 256, c = document.createElement('canvas');
  c.width = c.height = W;
  const g = c.getContext('2d');
  if (d.type === 'pcms') {
    g.fillStyle = '#0c0c0c'; g.fillRect(0, 0, W, W);
    g.fillStyle = '#ffb21c'; g.font = 'bold 40px monospace'; g.textAlign = 'center'; g.textBaseline = 'middle';
    (d.lines || []).forEach((t, i, a) => g.fillText(t, W / 2, W / 2 + (i - (a.length - 1) / 2) * 56));
  } else {
    const orange = d.sign?.startsWith('W'), green = d.sign?.startsWith('G');
    g.fillStyle = 'rgba(0,0,0,0)'; g.clearRect(0, 0, W, W);
    g.fillStyle = orange ? '#f07c14' : green ? '#f07c14' : '#f6f6f2';
    if (d.shape === 'diamond') { g.beginPath(); g.moveTo(W / 2, 4); g.lineTo(W - 4, W / 2); g.lineTo(W / 2, W - 4); g.lineTo(4, W / 2); g.closePath(); g.fill(); g.lineWidth = 6; g.strokeStyle = '#111'; g.stroke(); }
    else { g.fillRect(28, 8, W - 56, W - 16); g.lineWidth = 6; g.strokeStyle = '#111'; g.strokeRect(34, 14, W - 68, W - 28); }
    g.fillStyle = '#111'; g.textAlign = 'center'; g.textBaseline = 'middle';
    const lines = d.text || [];
    lines.forEach((t, i) => { const big = /^\d+$/.test(t); g.font = `bold ${big ? 58 : t.length > 7 ? 24 : 34}px sans-serif`; g.fillText(t, W / 2, W / 2 + (i - (lines.length - 1) / 2) * (big ? 44 : 38)); });
  }
  const t = new THREE.CanvasTexture(c);
  t.colorSpace = THREE.SRGBColorSpace;
  t.anisotropy = 4;
  return t;
}
