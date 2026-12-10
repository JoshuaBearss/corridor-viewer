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
vec3 cvTriplanar(float layer, float scale) {
  vec3 n = abs(normalize(vWNrm));
  n = n * n * n * n;
  n /= max(n.x + n.y + n.z, 1e-5);
  vec3 p = vWPos / max(scale, 0.01);
  vec3 cx = texture(uTex, vec3(p.zy, layer)).rgb;
  vec3 cy = texture(uTex, vec3(p.xz, layer)).rgb;
  vec3 cz = texture(uTex, vec3(p.xy, layer)).rgb;
  return cx * n.x + cy * n.y + cz * n.z;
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
  base *= mix(vec3(1.0), t / avg, strength);
  diffuseColor.rgb *= base;
}
`;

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
    };
    this.material = this._makeMaterial();
    this.depthMaterial = this._makeDepthMaterial();
    this.renderer = null;
  }

  _makeMaterial() {
    const m = new THREE.MeshStandardMaterial({ color: 0xffffff, roughness: 0.9, metalness: 0, side: THREE.DoubleSide });
    m.onBeforeCompile = (shader) => {
      Object.assign(shader.uniforms, this.uniforms);
      shader.vertexShader = shader.vertexShader
        .replace('#include <common>', '#include <common>\n' + VERT_DECL)
        .replace('#include <fog_vertex>', '#include <fog_vertex>\n' + VERT_MAIN);
      shader.fragmentShader = shader.fragmentShader
        .replace('#include <common>', '#include <common>\n' + FRAG_DECL)
        .replace('#include <map_fragment>', FRAG_MAP)
        .replace('#include <roughnessmap_fragment>', 'float roughnessFactor = uClassA[vClass].w;')
        .replace('#include <metalnessmap_fragment>', `float metalnessFactor = ((int(uClassB[vClass].w + 0.5) & ${FLAG_METAL}) != 0) ? 0.8 : 0.0;`);
    };
    m.customProgramCacheKey = () => 'cv-road-v1';
    return m;
  }

  _makeDepthMaterial() {
    const m = new THREE.MeshDepthMaterial({ depthPacking: THREE.RGBADepthPacking, side: THREE.DoubleSide });
    m.onBeforeCompile = (shader) => {
      shader.uniforms.uClassB = this.uniforms.uClassB;
      shader.vertexShader = shader.vertexShader
        .replace('#include <common>', `#include <common>\nattribute float classId;\nuniform vec4 uClassB[${MAX_CLASSES}];`)
        .replace('#include <clipping_planes_vertex>', `#include <clipping_planes_vertex>
        { int c = int(classId + 0.5);
          if (c >= ${MAX_CLASSES}) gl_Position = vec4(2.0, 2.0, 2.0, 1.0);
          else if ((int(uClassB[c].w + 0.5) & ${FLAG_HIDDEN | 16}) != 0) gl_Position = vec4(2.0, 2.0, 2.0, 1.0); }`);
    };
    m.customProgramCacheKey = () => 'cv-road-depth-v1';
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
