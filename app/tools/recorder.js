// Video recording of drive-throughs.
//  - live: records what's on screen (with a station overlay) using MediaRecorder -> WebM
//  - smooth: renders frame by frame at a fixed frame rate with WebCodecs -> MP4 (independent of laptop speed)

import { downloadBlob, sleep } from '../core/util.js';
import { fmtStation, fmtOffset, speedLabel, fmtGrade } from '../core/units.js';
import { toast } from '../ui/dom.js';

const MP4_MUXER = 'https://cdn.jsdelivr.net/npm/mp4-muxer@5.1.3/build/mp4-muxer.mjs';

function drawOverlay(g, app, w, h, opts) {
  if (!opts.overlay) return;
  const st = app.drive.state;
  if (!st) return;
  const u = app.units;
  const s = Math.max(1, h / 720);
  const lines = [
    `${st.alignmentName || ''}`,
    `${fmtStation(st.sta, u)}   ${fmtOffset(st.offset, u, 1)}   ${Math.round(app.drive.settings.speed)} ${speedLabel(u)}`,
  ];
  if (Number.isFinite(st.grade)) lines[1] += `   ${fmtGrade(st.grade, 1)}`;
  g.save();
  g.font = `600 ${Math.round(16 * s)}px Segoe UI, system-ui, sans-serif`;
  const pad = 10 * s, lh = 22 * s;
  const bw = Math.max(...lines.map((l) => g.measureText(l).width)) + pad * 2, bh = lines.length * lh + pad;
  g.fillStyle = 'rgba(14,19,24,0.72)';
  g.fillRect(14 * s, h - bh - 14 * s, bw, bh);
  g.fillStyle = '#ffd54a';
  g.fillText(lines[0], 14 * s + pad, h - bh - 14 * s + lh);
  g.fillStyle = '#ffffff';
  g.font = `500 ${Math.round(15 * s)}px Cascadia Mono, Consolas, monospace`;
  g.fillText(lines[1], 14 * s + pad, h - bh - 14 * s + lh * 2);
  if (opts.title) {
    g.font = `600 ${Math.round(15 * s)}px Segoe UI, system-ui, sans-serif`;
    g.fillStyle = 'rgba(14,19,24,0.6)';
    const tw = g.measureText(opts.title).width + pad * 2;
    g.fillRect(w - tw - 14 * s, 14 * s, tw, lh + pad * 0.5);
    g.fillStyle = '#fff';
    g.fillText(opts.title, w - tw - 14 * s + pad, 14 * s + lh * 0.85);
  }
  g.restore();
}

export class LiveRecorder {
  constructor(app) { this.app = app; this.rec = null; }
  get active() { return !!this.rec; }

  start(opts = { overlay: true, title: '' }) {
    const app = this.app, v = app.viewer;
    const src = v.renderer.domElement;
    const cv = document.createElement('canvas');
    cv.width = src.width; cv.height = src.height;
    const g = cv.getContext('2d');
    this.hook = () => {
      if (cv.width !== src.width || cv.height !== src.height) { cv.width = src.width; cv.height = src.height; }
      g.drawImage(src, 0, 0);
      drawOverlay(g, app, cv.width, cv.height, opts);
    };
    v.postHooks.add(this.hook);
    v.animate(true);
    const stream = cv.captureStream(30);
    const types = ['video/webm;codecs=vp9', 'video/webm;codecs=vp8', 'video/webm', 'video/mp4'];
    const mimeType = types.find((t) => window.MediaRecorder && MediaRecorder.isTypeSupported(t)) || '';
    const rec = new MediaRecorder(stream, { mimeType, videoBitsPerSecond: 14e6 });
    const chunks = [];
    rec.ondataavailable = (e) => { if (e.data.size) chunks.push(e.data); };
    rec.onstop = () => {
      const blob = new Blob(chunks, { type: rec.mimeType || 'video/webm' });
      const ext = /mp4/.test(blob.type) ? 'mp4' : 'webm';
      downloadBlob(blob, `${app.project.name.replace(/[^\w\- ]+/g, '_')} drive.${ext}`);
      toast(`Saved recording (${(blob.size / 1e6).toFixed(1)} MB).`, 'good');
    };
    rec.start(500);
    this.rec = rec;
    app.bus.emit('recording', true);
  }

  stop() {
    if (!this.rec) return;
    this.rec.stop();
    this.rec = null;
    this.app.viewer.postHooks.delete(this.hook);
    this.app.viewer.animate(false);
    this.app.bus.emit('recording', false);
  }
}

export function smoothRenderSupported() { return typeof window.VideoEncoder === 'function' && typeof window.VideoFrame === 'function'; }

/**
 * Render the drive from the current position to `toD` (travel distance) at a fixed frame rate.
 * opts: { width, height, fps, bitrate, toD, overlay, title }
 */
export async function renderSmoothVideo(app, opts, onProgress, signal) {
  if (!smoothRenderSupported()) throw new Error('This browser cannot encode video (WebCodecs missing). Use live recording instead.');
  const { Muxer, ArrayBufferTarget } = await import(MP4_MUXER);
  const v = app.viewer, d = app.drive;
  if (!d.route) throw new Error('Choose a route first.');
  const W = opts.width & ~1, H = opts.height & ~1, fps = opts.fps || 30;
  let codec = 'avc1.640033';
  for (const c of ['avc1.640033', 'avc1.640028', 'avc1.4d0028', 'avc1.42001f']) {
    const ok = await VideoEncoder.isConfigSupported({ codec: c, width: W, height: H, bitrate: opts.bitrate, framerate: fps });
    if (ok.supported) { codec = c; break; }
  }
  const muxer = new Muxer({ target: new ArrayBufferTarget(), video: { codec: 'avc', width: W, height: H, frameRate: fps }, fastStart: 'in-memory' });
  let encErr = null;
  const enc = new VideoEncoder({ output: (chunk, meta) => muxer.addVideoChunk(chunk, meta), error: (e) => { encErr = e; } });
  enc.configure({ codec, width: W, height: H, bitrate: opts.bitrate || 16e6, framerate: fps, latencyMode: 'quality' });

  const wasPlaying = d.playing;
  app.pano.close();
  d.pause();
  if (!d.active) d.active = true;
  app.rig.resetLook();
  app.rig.setMode('drive');
  v.setFixedSize({ w: W, h: H });
  v.paused = true; // stop the interactive loop while we drive the renderer manually
  const comp = document.createElement('canvas');
  comp.width = W; comp.height = H;
  const g = comp.getContext('2d');
  const startD = d.d, endD = Math.min(d.route.length, opts.toD ?? d.route.length);
  const dt = 1 / fps;
  let frame = 0;
  try {
    d._snap = true;
    while (d.d < endD - 1e-6) {
      if (signal?.aborted) throw new Error('Cancelled');
      if (encErr) throw encErr;
      // advance like real time
      const s = d.route.sampleAt(d.d);
      const offR = d.settings.offset * s.dirSta + s.offT;
      d.d = Math.min(endD, d.d + (d.speedUnitsPerSec() * dt) / Math.max(0.2, 1 + s.k * offR));
      d.computePose(dt);
      app.rig.update(dt);
      for (const m of app.models) m.updateLOD(v.camera.position);
      v.env.update(v.camera.position);
      app.props.update(dt);
      v.renderFrame();
      g.drawImage(v.renderer.domElement, 0, 0, W, H);
      drawOverlay(g, app, W, H, opts);
      const vf = new VideoFrame(comp, { timestamp: Math.round((frame * 1e6) / fps), duration: Math.round(1e6 / fps) });
      enc.encode(vf, { keyFrame: frame % (fps * 2) === 0 });
      vf.close();
      frame++;
      while (enc.encodeQueueSize > 6) await sleep(4);
      if (frame % 5 === 0) { onProgress?.((d.d - startD) / Math.max(1e-6, endD - startD), frame); await sleep(0); }
      if (d.speedUnitsPerSec() <= 0) throw new Error('Speed is zero.');
    }
    await enc.flush();
    muxer.finalize();
    const blob = new Blob([muxer.target.buffer], { type: 'video/mp4' });
    downloadBlob(blob, `${app.project.name.replace(/[^\w\- ]+/g, '_')} drive ${W}x${H}.mp4`);
    return { frames: frame, seconds: frame / fps, bytes: blob.size };
  } finally {
    try { enc.close(); } catch { /* already closed */ }
    v.paused = false;
    v.setFixedSize(null);
    d.pause();
    if (wasPlaying) d.play();
    v.invalidate();
  }
}
