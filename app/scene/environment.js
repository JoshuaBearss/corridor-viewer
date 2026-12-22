// Sky, sun, ambient light, fog and an optional ground plane.

import * as THREE from 'three';
import { Sky } from 'three/addons/objects/Sky.js';
import { DEG } from '../core/util.js';

export const ENV_DEFAULTS = {
  sunElevation: 42, // degrees above horizon
  sunAzimuth: 215, // degrees clockwise from north
  turbidity: 6,
  rayleigh: 1.4,
  exposure: 1.0,
  fog: true,
  fogDistance: 9000, // project units at which fog is ~50%
  ground: true,
  groundColor: '#6f7a4a',
  shadows: true,
  contact: true, // contact shading (screen-space ambient occlusion)
  clouds: 0.45, // cloud cover 0..1
  surfaceDetail: true, // relief, large-scale color variation and less visible texture repeats
};

const CLOUD_FRAG = /* glsl */ `
varying vec3 vDir; uniform float uCover; uniform vec3 uSun; uniform vec3 uTint;
float hash(vec2 p) { p = fract(p * vec2(123.34, 456.21)); p += dot(p, p + 45.32); return fract(p.x * p.y); }
float noise(vec2 p) { vec2 i = floor(p), f = fract(p); f = f * f * (3.0 - 2.0 * f);
  return mix(mix(hash(i), hash(i + vec2(1, 0)), f.x), mix(hash(i + vec2(0, 1)), hash(i + vec2(1, 1)), f.x), f.y); }
float fbm(vec2 p) { float s = 0.0, a = 0.5; for (int i = 0; i < 6; i++) { s += a * noise(p); p = mat2(1.6, 1.2, -1.2, 1.6) * p; a *= 0.5; } return s; }
float dens(vec2 p) { return fbm(p + 0.6 * fbm(p * 0.7 + 3.1)); }
void main() {
  vec3 d = normalize(vDir);
  if (d.y < 0.015) discard;
  vec2 p = d.xz / (d.y + 0.12) * 1.5;
  float lo = mix(0.85, 0.32, uCover), n = dens(p);
  float a = smoothstep(lo, lo + 0.24, n);
  float shade = clamp((dens(p + uSun.xz * 0.16) - n) * 2.2 + 0.25, 0.0, 1.0); // thicker toward the sun = darker
  float glow = pow(max(dot(d, uSun), 0.0), 12.0);
  vec3 c = uTint * mix(1.0, 0.62, shade * a) * (1.0 + 0.5 * glow);
  gl_FragColor = vec4(c, a * 0.94 * smoothstep(0.015, 0.14, d.y));
}`;

export class Environment {
  constructor(viewer) {
    this.viewer = viewer;
    this.settings = { ...ENV_DEFAULTS };
    const scene = viewer.scene;

    this.hemi = new THREE.HemisphereLight(0xdfe9f3, 0x5b5a48, 0.55);
    scene.add(this.hemi);
    this.sun = new THREE.DirectionalLight(0xfff4e5, 2.4);
    this.sun.shadow.mapSize.set(2048, 2048);
    this.sun.shadow.bias = -0.0004;
    this.sun.shadow.normalBias = 0.6;
    const sc = this.sun.shadow.camera;
    sc.left = -600; sc.right = 600; sc.top = 600; sc.bottom = -600; sc.near = 10; sc.far = 6000;
    scene.add(this.sun, this.sun.target);

    this.sky = new Sky();
    this.sky.scale.setScalar(10000);
    this.skyScene = new THREE.Scene();
    this.skyScene.add(this.sky);
    this.clouds = new THREE.Mesh(new THREE.SphereGeometry(4000, 32, 16), new THREE.ShaderMaterial({
      side: THREE.BackSide, transparent: true, depthWrite: false, depthTest: false, toneMapped: false,
      uniforms: { uCover: { value: 0.4 }, uSun: { value: new THREE.Vector3() }, uTint: { value: new THREE.Color(1, 1, 1) } },
      vertexShader: 'varying vec3 vDir; void main() { vDir = position; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }',
      fragmentShader: CLOUD_FRAG,
    }));
    this.clouds.renderOrder = 1;
    this.skyScene.add(this.clouds);
    this.skyRT = new THREE.WebGLCubeRenderTarget(1024, { type: THREE.HalfFloatType, generateMipmaps: false });
    this.skyCam = new THREE.CubeCamera(1, 30000, this.skyRT);
    this.pmrem = new THREE.PMREMGenerator(viewer.renderer);
    this.envRT = null;

    const gmat = new THREE.MeshStandardMaterial({ color: this.settings.groundColor, roughness: 1, metalness: 0, polygonOffset: true, polygonOffsetFactor: 4, polygonOffsetUnits: 4 });
    // fields and grass patches instead of one flat color (fades out with distance)
    this.groundU = { uOn: { value: 1 }, uFt: { value: 1 } };
    gmat.onBeforeCompile = (sh) => {
      Object.assign(sh.uniforms, this.groundU);
      sh.vertexShader = sh.vertexShader.replace('#include <common>', '#include <common>\nvarying vec2 vGnd;')
        .replace('#include <begin_vertex>', '#include <begin_vertex>\nvGnd = (modelMatrix * vec4(position, 1.0)).xz;');
      sh.fragmentShader = sh.fragmentShader.replace('#include <common>', `#include <common>
        varying vec2 vGnd; uniform float uOn; uniform float uFt;
        float gh(vec2 p) { p = fract(p * vec2(123.34, 456.21)); p += dot(p, p + 45.32); return fract(p.x * p.y); }
        float gn(vec2 p) { vec2 i = floor(p), f = fract(p); f = f * f * (3.0 - 2.0 * f);
          return mix(mix(gh(i), gh(i + vec2(1.0, 0.0)), f.x), mix(gh(i + vec2(0.0, 1.0)), gh(i + vec2(1.0, 1.0)), f.x), f.y); }`)
        .replace('#include <color_fragment>', `#include <color_fragment>
        if (uOn > 0.5) {
          vec2 q = vGnd / uFt; float px = length(fwidth(q)) + 1e-4, m = 0.0;
          m += 0.34 * (gn(q / 420.0) - 0.5) * smoothstep(420.0, 60.0, px);
          m += 0.26 * (gn(q / 70.0 + 9.1) - 0.5) * smoothstep(70.0, 12.0, px);
          m += 0.22 * (gn(q / 9.0) - 0.5) * smoothstep(9.0, 1.5, px);
          m += 0.34 * (gn(q * 2.2) - 0.5) * smoothstep(0.5, 0.08, px);
          m += 0.30 * (gn(q * 7.0) - 0.5) * smoothstep(0.15, 0.03, px);
          diffuseColor.rgb *= (1.0 + m) * mix(vec3(0.94, 1.03, 0.92), vec3(1.10, 1.0, 0.94), gn(q / 230.0 + 3.7));
        }`);
    };
    this.ground = new THREE.Mesh(new THREE.CircleGeometry(1, 96), gmat);
    this.ground.rotation.x = -Math.PI / 2;
    this.ground.scale.setScalar(60000);
    this.ground.receiveShadow = true;
    this.ground.name = 'ground';
    this.groundElevation = 0; // scene y
    scene.add(this.ground);
    this.apply();
  }

  sunDirection() {
    const el = this.settings.sunElevation * DEG, az = this.settings.sunAzimuth * DEG;
    // scene: x = east, y = up, z = south
    return new THREE.Vector3(Math.sin(az) * Math.cos(el), Math.sin(el), -Math.cos(az) * Math.cos(el)).normalize();
  }

  apply() {
    const s = this.settings, v = this.viewer;
    const u = this.sky.material.uniforms;
    u.turbidity.value = s.turbidity;
    u.rayleigh.value = s.rayleigh;
    u.mieCoefficient.value = 0.004;
    u.mieDirectionalG.value = 0.8;
    const dir = this.sunDirection();
    u.sunPosition.value.copy(dir);
    const cu = this.clouds.material.uniforms, warm = 1 - Math.min(1, s.sunElevation / 25);
    this.clouds.visible = s.clouds > 0.01;
    cu.uCover.value = s.clouds;
    cu.uSun.value.copy(dir);
    cu.uTint.value.setRGB(1.0 - 0.15 * warm, 0.98 - 0.35 * warm, 0.97 - 0.5 * warm).multiplyScalar(0.95);
    this.skyCam.update(v.renderer, this.skyScene);
    if (this.envRT) this.envRT.dispose();
    this.envRT = this.pmrem.fromCubemap(this.skyRT.texture);
    v.scene.background = this.skyRT.texture;
    v.scene.environment = this.envRT.texture;
    v.scene.environmentIntensity = 0.55;
    v.scene.backgroundIntensity = 1;
    v.renderer.toneMappingExposure = s.exposure;
    this.sunDir = dir;
    this._shadowHalf = 0; // re-aim the shadow camera
    const elev = Math.max(0, Math.sin(s.sunElevation * DEG));
    this.sun.intensity = 0.6 + 2.2 * Math.min(1, elev * 1.6);
    this.hemi.intensity = 0.35 + 0.35 * Math.min(1, elev * 2);
    // horizon color for fog: sample the sky near the horizon opposite the sun (approximation)
    const fogCol = new THREE.Color().setRGB(0.70, 0.78, 0.86, THREE.SRGBColorSpace);
    if (s.fog) {
      const density = Math.sqrt(Math.LN2) / Math.max(500, s.fogDistance);
      v.scene.fog = new THREE.FogExp2(fogCol, density);
    } else v.scene.fog = null;
    this.ground.visible = !!s.ground;
    this.ground.material.color.set(s.groundColor);
    this.groundU.uOn.value = s.surfaceDetail ? 1 : 0;
    this.onDetail?.(!!s.surfaceDetail);
    v.renderer.shadowMap.enabled = !!s.shadows;
    v.renderer.shadowMap.autoUpdate = false; // the model is static: redraw only when the shadow area moves (see update)
    this.sun.castShadow = !!s.shadows;
    v.renderer.shadowMap.needsUpdate = true;
    v.scene.traverse((o) => { if (o.material && o.material.needsUpdate !== undefined && o.isMesh) o.material.needsUpdate = true; });
    v.invalidate();
  }

  setGroundElevation(y) {
    this.groundElevation = y;
    this.ground.position.y = y;
  }

  /** Keep the sun's shadow frustum centered on what the camera looks at. */
  update(focus) {
    const d = this.sunDir || this.sunDirection();
    const v = this.viewer, u = v.unitScale || 1;
    // shadow area grows with camera height: sharp when driving, wide in overviews
    const camH = Math.max(0, v.camera.position.distanceTo(focus) * 0.5, v.camera.position.y - this.groundElevation);
    const half = (camH < 120 * u ? 260 : camH < 500 * u ? 700 : 1600) * u;
    const sf = this._shadowFocus || (this._shadowFocus = new THREE.Vector3(1e9, 0, 0));
    if (half !== this._shadowHalf || sf.distanceTo(focus) > half * 0.25) {
      sf.copy(focus);
      this._shadowHalf = half;
      const sc = this.sun.shadow.camera;
      sc.left = -half; sc.right = half; sc.top = half; sc.bottom = -half; sc.near = 10; sc.far = 6000 * u + 2 * half;
      sc.updateProjectionMatrix();
      this.sun.shadow.normalBias = half / 700;
      this.sun.target.position.copy(sf);
      this.sun.position.copy(sf).addScaledVector(d, 3000 * u);
      this.sun.target.updateMatrixWorld();
      v.renderer.shadowMap.needsUpdate = true;
    }
    this.groundU.uFt.value = u;
    this.ground.position.x = focus.x;
    this.ground.position.z = focus.z;
    // haze is a near-ground effect: thin it out as the camera climbs so overviews stay crisp
    const fog = this.viewer.scene.fog;
    if (fog) {
      const cam = this.viewer.camera.position;
      const above = Math.max(0, cam.y - this.groundElevation);
      const dist = Math.max(500, this.settings.fogDistance) * Math.max(1, above / 350);
      fog.density = Math.sqrt(Math.LN2) / dist;
    }
  }

  /** Something that casts shadows changed. */
  shadowsDirty() { this.viewer.renderer.shadowMap.needsUpdate = true; this.viewer.invalidate(); }

  toJSON() { return { ...this.settings }; }
  fromJSON(j) { Object.assign(this.settings, ENV_DEFAULTS, j || {}); this.apply(); }
}
