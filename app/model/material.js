// The single physically-based material used for all model tiles. Each vertex carries a class id; the
// shader looks up that class's color, roughness and texture (triplanar, world-space) from uniform arrays,
// so changing a class or reassigning an element never rebuilds geometry.

import * as THREE from 'three';
import { MAX_CLASSES, cloneDefaultClasses, cloneDefaultRules } from './classes.js';
import { TextureLibrary } from './textures.js';

const FLAG_SOURCE = 1, FLAG_HIDDEN = 2, FLAG_METAL = 4, FLAG_BIAS = 8;

const VERT_DECL = /* glsl */ `
attribute float classId;
attribute vec3 srcColor;
uniform vec4 uClassB[${MAX_CLASSES}];
flat varying int vClass;
varying vec3 vSrcColor;
varying vec3 vWPos;
varying vec3 vWNrm;
`;

const VERT_MAIN = /* glsl */ `
{
  int cvCls = int(classId + 0.5);
  vClass = cvCls;
  vSrcColor = srcColor;
  vec4 cvW = modelMatrix * vec4(transformed, 1.0);
  vWPos = cvW.xyz;
  vWNrm = normalize(mat3(modelMatrix) * objectNormal);
  if (cvCls >= ${MAX_CLASSES}) {
    gl_Position = vec4(2.0, 2.0, 2.0, 1.0);
  } else {
    int cvFl = int(uClassB[cvCls].w + 0.5);
    if ((cvFl & ${FLAG_HIDDEN}) != 0) gl_Position = vec4(2.0, 2.0, 2.0, 1.0);
    #ifdef USE_LOGDEPTHBUF
    if ((cvFl & ${FLAG_BIAS}) != 0) vFragDepth *= 0.99996;
    #endif
  }
}
`;

const FRAG_DECL = /* glsl */ `
uniform vec4 uClassA[${MAX_CLASSES}];
uniform vec4 uClassB[${MAX_CLASSES}];
uniform vec3 uLayerAvg[32];
uniform highp sampler2DArray uTex;
uniform float uTexOn;
flat varying int vClass;
varying vec3 vSrcColor;
varying vec3 vWPos;
varying vec3 vWNrm;
uniform float uDetail; // 1 = relief, macro variation and less visible repeats
uniform float uFeet;   // project units per foot
float cvH = 0.0;       // surface height (0..1) for relief, set with the base color
float cvHash(vec2 p) { p = fract(p * vec2(123.34, 456.21)); p += dot(p, p + 45.32); return fract(p.x * p.y); }
float cvNoise(vec2 p) {
  vec2 i = floor(p), f = fract(p);
  f = f * f * (3.0 - 2.0 * f);
  return mix(mix(cvHash(i), cvHash(i + vec2(1.0, 0.0)), f.x), mix(cvHash(i + vec2(0.0, 1.0)), cvHash(i + vec2(1.0, 1.0)), f.x), f.y);
}
vec3 cvTriplanar(float layer, float scale) {
  vec3 n = abs(normalize(vWNrm));
  n = n * n * n * n;
  n /= max(n.x + n.y + n.z, 1e-5);
  vec3 p = vWPos / max(scale, 0.01);
  vec3 res;
  if (uDetail > 0.5) {
    // blend with a rotated, larger copy so the repeat pattern doesn't line up
    vec3 a = texture(uTex, vec3(p.xz, layer)).rgb;
    vec3 b = texture(uTex, vec3(mat2(0.8, 0.6, -0.6, 0.8) * p.xz * 0.37 + 0.31, layer)).rgb;
    vec3 top = mix(a, b, 0.25 + 0.5 * cvNoise(vWPos.xz / (22.0 * uFeet)));
    res = top * n.y + texture(uTex, vec3(p.zy, layer)).rgb * n.x + texture(uTex, vec3(p.xy, layer)).rgb * n.z;
  } else {
    res = texture(uTex, vec3(p.zy, layer)).rgb * n.x + texture(uTex, vec3(p.xz, layer)).rgb * n.y + texture(uTex, vec3(p.xy, layer)).rgb * n.z;
  }
  return res;
}
`;

const FRAG_MAP = /* glsl */ `
{
  vec4 cA = uClassA[vClass];
  vec4 cB = uClassB[vClass];
  int fl = int(cB.w + 0.5);
  vec3 base = cA.rgb;
  if ((fl & ${FLAG_SOURCE}) != 0) base *= pow(max(vSrcColor, vec3(0.0)), vec3(2.2));
  float layer = max(cB.x, 0.0);
  vec3 t = cvTriplanar(layer, cB.y);
  vec3 avg = max(uLayerAvg[int(layer + 0.5)], vec3(0.02));
  float strength = (cB.x >= 0.0 ? cB.z : 0.0) * uTexOn;
  vec3 rel = t / avg;
  cvH = dot(rel, vec3(0.3333)) * strength;
  base *= mix(vec3(1.0), rel, strength);
  if (uDetail > 0.5) {
    vec2 q = vWPos.xz / uFeet;
    float m1 = cvNoise(q / 34.0), m2 = cvNoise(q / 170.0 + 7.3), m3 = cvNoise(q / 7.0);
    if ((fl & 32) != 0) { // vegetation: dry and lush patches
      float dry = smoothstep(0.35, 0.9, 0.5 * m1 + 0.4 * m2 + 0.2 * m3);
      base *= mix(vec3(0.82, 0.92, 0.80), vec3(1.30, 1.12, 0.92), dry);
    } else if ((fl & ${FLAG_SOURCE}) == 0) { // pavement, concrete: mild weathering
      base *= 0.90 + 0.13 * m1 + 0.07 * m3;
    }
  }
  diffuseColor.rgb *= base;
}
`;

// Construction phasing (app/phasing): a plan texture tells each fragment whether its layer is shown in the current
// phase. R = highest proposed stage level built here (/4), G = existing model shown, B = existing ground shown.
// Proposed vertices carry their stage level in `cvLevel` (0 = shown from clearing on ... 4 = final only).
export const PHASE_ROLES = ['proposed', 'existing', 'ground'];
const PHASE_DECL = /* glsl */ `
uniform sampler2D uPhaseTex;
uniform vec4 uPhaseRect; // plan origin of the texture (scene x, north offset) and 1 / size
uniform float uPhaseOn;
varying float vCvLevel;
varying vec3 vCvPos;
`;
function phaseTest(role) {
  const cond = role === 'proposed' ? 'cvM.r * 4.0 < vCvLevel - 0.5' : role === 'existing' ? 'cvM.g < 0.5' : 'cvM.b < 0.5';
  return /* glsl */ `
  if (uPhaseOn > 0.5) {
    vec2 cvUV = vec2((vCvPos.x - uPhaseRect.x) * uPhaseRect.z, (-vCvPos.z - uPhaseRect.y) * uPhaseRect.w);
    if (cvUV.x >= 0.0 && cvUV.y >= 0.0 && cvUV.x <= 1.0 && cvUV.y <= 1.0) {
      vec4 cvM = texture(uPhaseTex, cvUV);
      if (${cond}) discard;
    }${role === 'proposed' ? '' : ' else discard; // outside the phasing area only the proposed model shows'}
  }`;
}
const PHASE_VERT = /* glsl */ `
#ifdef CV_LEVEL_ATTR
vCvLevel = cvLevel;
#else
vCvLevel = 0.0;
#endif
vCvPos = (modelMatrix * vec4(transformed, 1.0)).xyz;
`;
function phaseVertDecl(role) { return (role === 'proposed' ? '#define CV_LEVEL_ATTR\nattribute float cvLevel;\n' : '') + PHASE_DECL; }

export class MaterialManager {
  constructor(bus) {
    this.bus = bus;
    this.classes = cloneDefaultClasses();
    this.rules = cloneDefaultRules();
    this.library = new TextureLibrary();
    this.uniforms = {
      uClassA: { value: Array.from({ length: MAX_CLASSES }, () => new THREE.Vector4(1, 1, 1, 0.9)) },
      uClassB: { value: Array.from({ length: MAX_CLASSES }, () => new THREE.Vector4(-1, 4, 0, 0)) },
      uLayerAvg: { value: Array.from({ length: 32 }, () => new THREE.Vector3(0.5, 0.5, 0.5)) },
      uTex: { value: null },
      uTexOn: { value: 1 },
      uDetail: { value: 1 },
      uFeet: { value: 1 },
    };
    this.phaseUniforms = { uPhaseTex: { value: null }, uPhaseRect: { value: new THREE.Vector4(0, 0, 1, 1) }, uPhaseOn: { value: 0 } };
    this.material = this._makeMaterial();
    this.depthMaterial = this._makeDepthMaterial();
    this._phased = new Map();
    this.renderer = null;
  }

  /** Material pair for a construction-phasing role ('proposed' | 'existing' | 'ground'); see PHASE_DECL. */
  phasedMaterials(role) {
    if (!PHASE_ROLES.includes(role)) return { material: this.material, depth: this.depthMaterial };
    let p = this._phased.get(role);
    if (!p) this._phased.set(role, (p = { material: this._makeMaterial(role), depth: this._makeDepthMaterial(role) }));
    return p;
  }

  _makeMaterial(role = null) {
    const m = new THREE.MeshStandardMaterial({ color: 0xffffff, roughness: 0.9, metalness: 0, side: THREE.DoubleSide });
    m.onBeforeCompile = (shader) => {
      Object.assign(shader.uniforms, this.uniforms);
      shader.vertexShader = shader.vertexShader
        .replace('#include <common>', '#include <common>\n' + VERT_DECL)
        .replace('#include <fog_vertex>', '#include <fog_vertex>\n' + VERT_MAIN);
      if (role) {
        Object.assign(shader.uniforms, this.phaseUniforms);
        shader.vertexShader = shader.vertexShader
          .replace('#include <common>', '#include <common>\n' + phaseVertDecl(role))
          .replace('#include <fog_vertex>', '#include <fog_vertex>\n' + PHASE_VERT);
        shader.fragmentShader = shader.fragmentShader
          .replace('#include <common>', '#include <common>\n' + PHASE_DECL)
          .replace('#include <clipping_planes_fragment>', '#include <clipping_planes_fragment>\n' + phaseTest(role));
      }
      shader.fragmentShader = shader.fragmentShader
        .replace('#include <common>', '#include <common>\n' + FRAG_DECL)
        .replace('#include <map_fragment>', FRAG_MAP)
        .replace('#include <roughnessmap_fragment>', 'float roughnessFactor = clamp(uClassA[vClass].w + (uDetail > 0.5 ? 0.10 * (1.0 - cvH) * step(0.01, cvH) : 0.0), 0.04, 1.0);')
        .replace('#include <normal_fragment_maps>', `
        if (uDetail > 0.5 && cvH > 0.01) { // relief from the texture's brightness, fading with distance
          float vd = length(vViewPosition) / uFeet;
          float k = 0.05 * uFeet * smoothstep(160.0, 15.0, vd);
          if (k > 0.0) {
            vec3 sx = dFdx(-vViewPosition), sy = dFdy(-vViewPosition);
            vec2 dH = vec2(dFdx(cvH), dFdy(cvH)) * k;
            vec3 r1 = cross(sy, normal), r2 = cross(normal, sx);
            float det = dot(sx, r1) * faceDirection;
            normal = normalize(abs(det) * normal - sign(det) * (dH.x * r1 + dH.y * r2));
          }
        }`)
        .replace('#include <metalnessmap_fragment>', `float metalnessFactor = ((int(uClassB[vClass].w + 0.5) & ${FLAG_METAL}) != 0) ? 0.8 : 0.0;`);
    };
    m.customProgramCacheKey = () => 'cv-road-v2' + (role ? '-' + role : '');
    return m;
  }

  _makeDepthMaterial(role = null) {
    const m = new THREE.MeshDepthMaterial({ depthPacking: THREE.RGBADepthPacking, side: THREE.DoubleSide });
    m.onBeforeCompile = (shader) => {
      shader.uniforms.uClassB = this.uniforms.uClassB;
      shader.vertexShader = shader.vertexShader
        .replace('#include <common>', `#include <common>\nattribute float classId;\nuniform vec4 uClassB[${MAX_CLASSES}];`)
        .replace('#include <clipping_planes_vertex>', `#include <clipping_planes_vertex>
        { int c = int(classId + 0.5);
          if (c >= ${MAX_CLASSES}) gl_Position = vec4(2.0, 2.0, 2.0, 1.0);
          else if ((int(uClassB[c].w + 0.5) & ${FLAG_HIDDEN | 16}) != 0) gl_Position = vec4(2.0, 2.0, 2.0, 1.0); }`);
      if (role) {
        Object.assign(shader.uniforms, this.phaseUniforms);
        shader.vertexShader = shader.vertexShader
          .replace('#include <common>', '#include <common>\n' + phaseVertDecl(role))
          .replace('#include <clipping_planes_vertex>', '#include <clipping_planes_vertex>\n' + PHASE_VERT);
        shader.fragmentShader = shader.fragmentShader
          .replace('#include <common>', '#include <common>\n' + PHASE_DECL)
          .replace('#include <clipping_planes_fragment>', '#include <clipping_planes_fragment>\n' + phaseTest(role));
      }
    };
    m.customProgramCacheKey = () => 'cv-road-depth-v1' + (role ? '-' + role : '');
    return m;
  }

  attachRenderer(renderer) {
    this.renderer = renderer;
    this.rebuildTextures();
  }

  rebuildTextures() {
    const tex = this.library.build(this.renderer);
    this.uniforms.uTex.value = tex;
    this.library.avgs.forEach((a, i) => this.uniforms.uLayerAvg.value[i].set(a[0], a[1], a[2]));
    this.updateUniforms();
  }

  classIndex(key) { return this.classes.findIndex((c) => c.key === key); }

  /** Push class settings to the GPU uniforms. */
  updateUniforms() {
    if (this.library.builtVersion !== this.library.version && this.renderer) { this.rebuildTextures(); return; }
    const col = new THREE.Color();
    this.classes.forEach((c, i) => {
      if (i >= MAX_CLASSES) return;
      col.set(c.color); // sRGB hex -> linear working space
      this.uniforms.uClassA.value[i].set(col.r, col.g, col.b, c.rough ?? 0.9);
      const layer = c.tex && this.library.layerOf.has(c.tex) ? this.library.layerOf.get(c.tex) : -1;
      let flags = 0;
      if (c.useSource) flags |= FLAG_SOURCE;
      if (c.visible === false) flags |= FLAG_HIDDEN;
      if (c.metal) flags |= FLAG_METAL;
      if (/^stripe/.test(c.key) || c.depthBias) flags |= FLAG_BIAS;
      if (c.castShadow === false) flags |= 16;
      if (c.key === 'sod' || c.key === 'terrain') flags |= 32;
      this.uniforms.uClassB.value[i].set(layer, c.scale || 4, layer >= 0 ? c.texStrength ?? 0.8 : 0, flags);
    });
    this.bus?.emit('classes-changed');
  }

  /** Choose default textures for classes from imported model textures (e.g. FDOT patterns). */
  adoptSourceTextures() {
    let changed = false;
    for (const c of this.classes) {
      if (c.texLocked) continue;
      for (const name of c.preferTextures || []) {
        const key = this.library.findFile(name);
        if (key) { if (c.tex !== key) { c.tex = key; changed = true; } break; }
      }
    }
    if (changed) this.updateUniforms();
    return changed;
  }

  addClass(name) {
    if (this.classes.length >= MAX_CLASSES) throw new Error(`At most ${MAX_CLASSES} classes are supported.`);
    const key = 'custom' + Date.now().toString(36);
    this.classes.push({ key, name, color: '#9a9a9a', rough: 0.85, tex: '', scale: 6, texStrength: 0.6, visible: true, castShadow: true, metal: false, useSource: false, preferTextures: [] });
    this.updateUniforms();
    return this.classes.length - 1;
  }

  toJSON() {
    return { classes: this.classes, rules: this.rules };
  }

  fromJSON(j) {
    if (j?.classes?.length) this.classes = j.classes.map((c) => ({ visible: true, castShadow: true, preferTextures: [], ...c }));
    if (j?.rules?.length) this.rules = j.rules;
    this.updateUniforms();
  }
}
