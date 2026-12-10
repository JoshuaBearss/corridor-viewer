// World (E, N, Z in project units) <-> scene (x = east, y = up, z = south) conversion around a local origin.

import * as THREE from 'three';

export class Coords {
  constructor() { this.origin = null; }
  has() { return !!this.origin; }
  set(E, N, Z = 0) { this.origin = [E, N, Z]; }
  get E0() { return this.origin ? this.origin[0] : 0; }
  get N0() { return this.origin ? this.origin[1] : 0; }
  get Z0() { return this.origin ? this.origin[2] : 0; }
  toScene(E, N, Z, out = new THREE.Vector3()) {
    return out.set(E - this.E0, (Number.isFinite(Z) ? Z : this.Z0) - this.Z0, -(N - this.N0));
  }
  fromScene(v) { return [v.x + this.E0, -v.z + this.N0, v.y + this.Z0]; }
  toJSON() { return this.origin ? [...this.origin] : null; }
}
