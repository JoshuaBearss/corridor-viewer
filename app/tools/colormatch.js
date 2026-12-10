// Color matching against reference renderings (e.g. Civil Engine videos / stills).
// 1. sample a color from the reference image or video frame (eyedropper),
// 2. click the same material in the 3D view; the class base color is adjusted until the rendered
//    pixel matches the reference (a few render/read iterations, so lighting and textures are included).

import { srgbToLinear, linearToSrgb, rgbToHex, hexToRgb, clamp } from '../core/util.js';

/** Average sRGB color (0..1) of a (2r+1)^2 block from a canvas-drawable source at pixel (x, y). */
export function sampleMedia(source, x, y, r = 3) {
  const w = source.videoWidth || source.naturalWidth || source.width, hgt = source.videoHeight || source.naturalHeight || source.height;
  const cv = new OffscreenCanvas(w, hgt);
  const g = cv.getContext('2d', { willReadFrequently: true });
  g.drawImage(source, 0, 0, w, hgt);
  const x0 = clamp(Math.round(x) - r, 0, w - 1), y0 = clamp(Math.round(y) - r, 0, hgt - 1);
  const ww = Math.min(2 * r + 1, w - x0), hh = Math.min(2 * r + 1, hgt - y0);
  const d = g.getImageData(x0, y0, ww, hh).data;
  let R = 0, G = 0, B = 0;
  const n = d.length / 4;
  for (let i = 0; i < d.length; i += 4) { R += srgbToLinear(d[i] / 255); G += srgbToLinear(d[i + 1] / 255); B += srgbToLinear(d[i + 2] / 255); }
  return [linearToSrgb(R / n), linearToSrgb(G / n), linearToSrgb(B / n)];
}

/** Render the scene and read the average output color (sRGB 0..1) around canvas CSS pixel (cx, cy). */
export function readRendered(viewer, cx, cy, r = 2) {
  viewer.renderFrame();
  const gl = viewer.renderer.getContext();
  const dpr = viewer.renderer.getPixelRatio();
  const W = gl.drawingBufferWidth, H = gl.drawingBufferHeight;
  const px = clamp(Math.round(cx * dpr) - r, 0, W - 1), py = clamp(H - Math.round(cy * dpr) - r, 0, H - 1);
  const n = 2 * r + 1;
  const buf = new Uint8Array(n * n * 4);
  gl.bindFramebuffer(gl.FRAMEBUFFER, null);
  gl.readPixels(px, py, n, n, gl.RGBA, gl.UNSIGNED_BYTE, buf);
  let R = 0, G = 0, B = 0;
  for (let i = 0; i < buf.length; i += 4) { R += srgbToLinear(buf[i] / 255); G += srgbToLinear(buf[i + 1] / 255); B += srgbToLinear(buf[i + 2] / 255); }
  const k = n * n;
  return [linearToSrgb(R / k), linearToSrgb(G / k), linearToSrgb(B / k)];
}

/**
 * Iteratively adjust a class color so the rendered pixel at (cx, cy) matches target (sRGB 0..1).
 * Returns { before, after, color }.
 */
export function matchClassColor(app, classIndex, target, cx, cy, iterations = 4) {
  const mm = app.materials, cls = mm.classes[classIndex];
  const before = readRendered(app.viewer, cx, cy);
  let rendered = before;
  const tl = target.map(srgbToLinear);
  for (let it = 0; it < iterations; it++) {
    const base = hexToRgb(cls.color).map(srgbToLinear);
    const rl = rendered.map(srgbToLinear);
    const next = base.map((b, i) => clamp(b * clamp(tl[i] / Math.max(rl[i], 1e-4), 0.2, 5), 0.003, 1));
    cls.color = rgbToHex(next.map(linearToSrgb));
    mm.updateUniforms();
    rendered = readRendered(app.viewer, cx, cy);
    const err = Math.max(...rendered.map((v, i) => Math.abs(v - target[i])));
    if (err < 0.01) break;
  }
  return { before, after: rendered, color: cls.color };
}
