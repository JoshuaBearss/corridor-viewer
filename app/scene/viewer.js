// Renderer, scene, camera and the render loop (renders on demand, continuously while animating).

import * as THREE from 'three';
import { CSS2DRenderer } from 'three/addons/renderers/CSS2DRenderer.js';
import { computeBoundsTree, disposeBoundsTree, acceleratedRaycast } from 'three-mesh-bvh';
import { Environment } from './environment.js';
import { PostPass } from './post.js';

THREE.BufferGeometry.prototype.computeBoundsTree = computeBoundsTree;
THREE.BufferGeometry.prototype.disposeBoundsTree = disposeBoundsTree;
THREE.Mesh.prototype.raycast = acceleratedRaycast;

export class Viewer {
  constructor(container, bus) {
    this.container = container;
    this.bus = bus;
    const renderer = new THREE.WebGLRenderer({ antialias: true, logarithmicDepthBuffer: true, powerPreference: 'high-performance', preserveDrawingBuffer: false });
    renderer.outputColorSpace = THREE.SRGBColorSpace;
    renderer.toneMapping = THREE.NeutralToneMapping;
    renderer.shadowMap.type = THREE.PCFSoftShadowMap;
    renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 1.75));
    renderer.domElement.className = 'cv-canvas';
    renderer.domElement.tabIndex = 0;
    container.appendChild(renderer.domElement);
    this.renderer = renderer;

    this.labels = new CSS2DRenderer();
    this.labels.domElement.className = 'cv-labels';
    container.appendChild(this.labels.domElement);

    this.scene = new THREE.Scene();
    this.camera = new THREE.PerspectiveCamera(55, 1, 0.3, 400000);
    this.camera.position.set(600, 500, 600);
    this.camera.lookAt(0, 0, 0);
    this.scene.add(this.camera);

    this.content = new THREE.Group(); // models
    this.content.name = 'content';
    this.overlays = new THREE.Group(); // alignments, markers, measurements
    this.overlays.name = 'overlays';
    this.scene.add(this.content, this.overlays);

    this.unitScale = 1; // project units per foot (1 or 0.3048), used for real-world sizes
    this.env = new Environment(this);
    this.post = new PostPass(renderer);
    this.override = null; // { scene, camera } rendered instead of the model (360° views)
    this.raycaster = new THREE.Raycaster();
    this.raycaster.firstHitOnly = false;

    this._needs = true;
    this._animating = 0;
    this._last = performance.now();
    this.frameHooks = new Set(); // (dt) => void, before render
    this.postHooks = new Set(); // () => void, after render
    this.quality = 'auto';
    this.stats = { fps: 0, frames: 0, t0: performance.now(), calls: 0, triangles: 0 };

    this._ro = new ResizeObserver(() => this.resize());
    this._ro.observe(container);
    this.resize();
    this._loop = this._loop.bind(this);
    requestAnimationFrame(this._loop);
  }

  resize() {
    const w = Math.max(1, this.container.clientWidth), h = Math.max(1, this.container.clientHeight);
    if (this.fixedSize) return;
    this.renderer.setSize(w, h, false);
    this.renderer.domElement.style.width = w + 'px';
    this.renderer.domElement.style.height = h + 'px';
    this.labels.setSize(w, h);
    this.camera.aspect = w / h;
    this.camera.updateProjectionMatrix();
    this.invalidate();
    this.bus?.emit('resize', { w, h });
  }

  /** Force a fixed render size (video export); pass null to restore. */
  setFixedSize(size) {
    if (size) {
      this.fixedSize = size;
      this.renderer.setPixelRatio(1);
      this.renderer.setSize(size.w, size.h, false);
      this.camera.aspect = size.w / size.h;
      this.camera.updateProjectionMatrix();
    } else {
      this.fixedSize = null;
      this.applyQuality(this.quality);
      this.resize();
    }
  }

  applyQuality(q) {
    this.quality = q;
    const dpr = window.devicePixelRatio || 1;
    const r = q === 'low' ? Math.min(dpr, 1) * 0.75 : q === 'high' ? Math.min(dpr, 2) : Math.min(dpr, 1.5);
    this.renderer.setPixelRatio(r);
    this.resize();
  }

  invalidate() { this._needs = true; }
  /** Begin/end continuous rendering (e.g. while driving). Calls are counted. */
  animate(on) { this._animating = Math.max(0, this._animating + (on ? 1 : -1)); this._needs = true; }

  _loop(now) {
    requestAnimationFrame(this._loop);
    const dt = Math.min(0.1, (now - this._last) / 1000);
    this._last = now;
    if (this.paused) return;
    for (const f of this.frameHooks) f(dt, now);
    if (!this._needs && this._animating === 0) return;
    this._needs = false;
    this.renderFrame();
  }

  renderFrame() {
    this.bus?.emit('before-render', this.camera);
    let info = this.renderer.info.render;
    if (this.override) this.renderer.render(this.override.scene, this.override.camera);
    else if (this.env.settings.contact && this.quality !== 'low') { this.post.render(this.scene, this.camera, this.unitScale); info = this.post.info; }
    else this.renderer.render(this.scene, this.camera);
    if (!this.override) this.labels.render(this.scene, this.camera);
    this.stats.calls = info.calls;
    this.stats.triangles = info.triangles;
    this.stats.frames++;
    const now = performance.now();
    if (now - this.stats.t0 > 1000) { this.stats.fps = (this.stats.frames * 1000) / (now - this.stats.t0); this.stats.frames = 0; this.stats.t0 = now; }
    for (const f of this.postHooks) f();
  }

  /** Normalized device coords from a pointer event. */
  ndc(ev) {
    const r = this.renderer.domElement.getBoundingClientRect();
    return new THREE.Vector2(((ev.clientX - r.left) / r.width) * 2 - 1, -((ev.clientY - r.top) / r.height) * 2 + 1);
  }

  /**
   * Raycast against model meshes; returns the first hit on a visible class, or null.
   * filter(hit) -> bool can reject hits.
   */
  pick(ndc, filter) {
    this.raycaster.setFromCamera(ndc, this.camera);
    return this.raycastFirst(this.raycaster.ray.origin, this.raycaster.ray.direction, Infinity, filter);
  }

  raycastFirst(origin, dir, far = Infinity, filter) {
    const rc = this.raycaster;
    rc.ray.origin.copy(origin);
    rc.ray.direction.copy(dir).normalize();
    rc.near = 0;
    rc.far = far;
    rc.camera = this.camera;
    const hits = rc.intersectObjects(this.pickables || [], false);
    for (const h of hits) if (!filter || filter(h)) return h;
    return null;
  }

  dispose() {
    this._ro.disconnect();
    this.renderer.dispose();
  }
}
