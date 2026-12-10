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
  shadows: false,
};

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
    this.pmrem = new THREE.PMREMGenerator(viewer.renderer);
    this.envRT = null;

    const gmat = new THREE.MeshStandardMaterial({ color: this.settings.groundColor, roughness: 1, metalness: 0, polygonOffset: true, polygonOffsetFactor: 4, polygonOffsetUnits: 4 });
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
    if (this.envRT) this.envRT.dispose();
    this.envRT = this.pmrem.fromScene(this.skyScene, 0, 0.1, 20000);
    v.scene.background = this.envRT.texture;
    v.scene.environment = this.envRT.texture;
    v.scene.environmentIntensity = 0.55;
    v.scene.backgroundIntensity = 1;
    v.renderer.toneMappingExposure = s.exposure;
    this.sunDir = dir;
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
    v.renderer.shadowMap.enabled = !!s.shadows;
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
    this.sun.target.position.copy(focus);
    this.sun.position.copy(focus).addScaledVector(d, 3000);
    this.sun.target.updateMatrixWorld();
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

  toJSON() { return { ...this.settings }; }
  fromJSON(j) { Object.assign(this.settings, ENV_DEFAULTS, j || {}); this.apply(); }
}
