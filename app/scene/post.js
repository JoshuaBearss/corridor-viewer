// Optional post pass: contact shading (screen-space ambient occlusion) on a 4x multisampled HDR frame.
// Depth is three.js' logarithmic depth, so view distance = 2^(d * log2(far + 1)) - 1.

import * as THREE from 'three';

const VERT = /* glsl */ `varying vec2 vUv; void main() { vUv = uv; gl_Position = vec4(position.xy, 0.0, 1.0); }`;

const DEPTH = /* glsl */ `
uniform highp sampler2D tDepth;
uniform float uFar; uniform vec2 uTan; // tan(half fov) x, y
varying vec2 vUv;
float viewDist(vec2 uv) { float d = texture2D(tDepth, uv).x; return exp2(d * log2(uFar + 1.0)) - 1.0; }
vec3 viewPos(vec2 uv, float w) { return vec3((uv * 2.0 - 1.0) * uTan * w, -w); }
`;

const AO_FRAG = /* glsl */ `
precision highp float;
${DEPTH}
uniform vec2 uPx; uniform float uRadius; uniform float uMaxDist;
float ign(vec2 p) { return fract(52.9829189 * fract(dot(p, vec2(0.06711056, 0.00583715)))); }
void main() {
  float w = viewDist(vUv);
  if (w > uMaxDist) { gl_FragColor = vec4(1.0); return; }
  vec3 P = viewPos(vUv, w);
  // normal from the nearer neighbour on each axis (keeps edges clean)
  vec2 dx = vec2(uPx.x, 0.0), dy = vec2(0.0, uPx.y);
  vec3 r = viewPos(vUv + dx, viewDist(vUv + dx)) - P, l = P - viewPos(vUv - dx, viewDist(vUv - dx));
  vec3 t = viewPos(vUv + dy, viewDist(vUv + dy)) - P, b = P - viewPos(vUv - dy, viewDist(vUv - dy));
  vec3 N = normalize(cross(abs(r.z) < abs(l.z) ? r : l, abs(t.z) < abs(b.z) ? t : b));
  float rUv = min(uRadius / (w * uTan.y * 2.0), 0.12);
  if (rUv < uPx.y * 1.5) { gl_FragColor = vec4(1.0); return; }
  float a0 = ign(gl_FragCoord.xy) * 6.2831853, occ = 0.0;
  const int NS = 14;
  for (int i = 0; i < NS; i++) {
    float f = (float(i) + 0.5) / float(NS), a = a0 + float(i) * 2.3999632;
    vec2 uv = vUv + vec2(cos(a) * uTan.y / uTan.x, sin(a)) * rUv * sqrt(f);
    if (uv.x < 0.0 || uv.x > 1.0 || uv.y < 0.0 || uv.y > 1.0) continue;
    vec3 v = viewPos(uv, viewDist(uv)) - P;
    float d2 = dot(v, v);
    float c = max(0.0, dot(v, N) - 0.02 * uRadius - 0.0015 * w) / sqrt(d2 + 1e-4);
    occ += c * clamp(1.0 - d2 / (uRadius * uRadius), 0.0, 1.0);
  }
  float ao = clamp(1.0 - 2.6 * occ / float(NS), 0.0, 1.0);
  gl_FragColor = vec4(vec3(mix(ao, 1.0, smoothstep(0.5 * uMaxDist, uMaxDist, w))), 1.0);
}`;

const OUT_FRAG = /* glsl */ `
precision highp float;
${DEPTH}
uniform sampler2D tColor; uniform sampler2D tAO; uniform vec2 uAoPx; uniform float uStrength;
void main() {
  vec4 c = texture2D(tColor, vUv);
  float w = viewDist(vUv), sum = 0.0, wt = 0.0;
  for (int y = -2; y <= 2; y++) for (int x = -2; x <= 2; x++) {
    vec2 uv = vUv + vec2(float(x), float(y)) * uAoPx;
    float k = exp(-abs(viewDist(uv) - w) / (0.02 * w + 0.2));
    sum += texture2D(tAO, uv).r * k; wt += k;
  }
  c.rgb *= mix(1.0, sum / max(wt, 1e-4), uStrength);
  gl_FragColor = vec4(c.rgb, 1.0);
  #include <tonemapping_fragment>
  #include <colorspace_fragment>
}`;

export class PostPass {
  constructor(renderer) {
    this.renderer = renderer;
    this.size = new THREE.Vector2();
    this.rt = null;
    this.quad = new THREE.Mesh(new THREE.PlaneGeometry(2, 2));
    this.quad.frustumCulled = false;
    this.scene = new THREE.Scene();
    this.scene.add(this.quad);
    this.cam = new THREE.OrthographicCamera(-1, 1, 1, -1, 0, 1);
    const shared = { tDepth: { value: null }, uFar: { value: 1 }, uTan: { value: new THREE.Vector2() } };
    const opt = { vertexShader: VERT, depthTest: false, depthWrite: false };
    this.ao = new THREE.ShaderMaterial({ ...opt, fragmentShader: AO_FRAG, toneMapped: false, uniforms: { ...shared, uPx: { value: new THREE.Vector2() }, uRadius: { value: 7 }, uMaxDist: { value: 1800 } } });
    this.out = new THREE.ShaderMaterial({ ...opt, fragmentShader: OUT_FRAG, uniforms: { ...shared, tColor: { value: null }, tAO: { value: null }, uAoPx: { value: new THREE.Vector2() }, uStrength: { value: 0.85 } } });
  }

  _resize() {
    const s = this.renderer.getDrawingBufferSize(new THREE.Vector2());
    if (this.rt && s.equals(this.size)) return;
    this.dispose();
    this.size.copy(s);
    const depthTexture = new THREE.DepthTexture(s.x, s.y, THREE.FloatType);
    this.rt = new THREE.WebGLRenderTarget(s.x, s.y, { type: THREE.HalfFloatType, samples: 4, depthTexture });
    const ax = Math.max(1, s.x >> 1), ay = Math.max(1, s.y >> 1);
    this.aoRT = new THREE.WebGLRenderTarget(ax, ay, { depthBuffer: false });
    this.ao.uniforms.uPx.value.set(1 / s.x, 1 / s.y);
    this.out.uniforms.uAoPx.value.set(1 / ax, 1 / ay);
    this.ao.uniforms.tDepth.value = depthTexture;
    this.out.uniforms.tColor.value = this.rt.texture;
    this.out.uniforms.tAO.value = this.aoRT.texture;
  }

  /** @param {number} unit  project units per foot-equivalent (1 for feet, 0.3048 for meters) */
  render(scene, camera, unit = 1) {
    const r = this.renderer;
    this._resize();
    const u = this.ao.uniforms, ty = Math.tan(THREE.MathUtils.degToRad(camera.fov) / 2) / camera.zoom;
    u.uFar.value = camera.far;
    u.uTan.value.set(ty * camera.aspect, ty);
    u.uRadius.value = 7 * unit;
    u.uMaxDist.value = 1800 * unit;
    r.setRenderTarget(this.rt);
    r.render(scene, camera);
    this.info = { calls: r.info.render.calls, triangles: r.info.render.triangles };
    const shadows = r.shadowMap.enabled;
    r.shadowMap.enabled = false;
    this.quad.material = this.ao;
    r.setRenderTarget(this.aoRT);
    r.render(this.scene, this.cam);
    this.quad.material = this.out;
    r.setRenderTarget(null);
    r.render(this.scene, this.cam);
    r.shadowMap.enabled = shadows;
  }

  dispose() {
    this.rt?.depthTexture?.dispose();
    this.rt?.dispose();
    this.aoRT?.dispose();
    this.rt = this.aoRT = null;
  }
}
