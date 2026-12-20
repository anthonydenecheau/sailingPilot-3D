import * as THREE from 'three';

/**
 * Pavillon en tête de mât : une toile qui flotte dans le vent apparent (elle indique d'où il vient)
 * et ondule d'autant plus vite que le vent est fort.
 */
export class Flag {
  readonly object = new THREE.Group();
  private geo: THREE.PlaneGeometry;
  private base: Float32Array;
  private mat: THREE.MeshStandardMaterial;
  private dir = 0;

  constructor(
    map: THREE.Texture,
    private width: number,
  ) {
    const h = width * 0.62;
    this.geo = new THREE.PlaneGeometry(width, h, 16, 4);
    // Guindant du pavillon sur l'axe local Y, le battant vers +X.
    this.geo.translate(width / 2, -h / 2, 0);
    this.base = Float32Array.from(this.geo.attributes.position.array as Float32Array);
    this.mat = new THREE.MeshStandardMaterial({ map, side: THREE.DoubleSide, roughness: 0.85 });
    const m = new THREE.Mesh(this.geo, this.mat);
    m.castShadow = true;
    this.object.add(m);
  }

  /**
   * @param awa angle du vent apparent (°, positif = vient de tribord)
   * @param aws vent apparent (nds)
   */
  update(awa: number, aws: number, time: number, dt: number) {
    // Le pavillon part sous le vent : direction opposée à celle d'où vient le vent, dans le repère bateau.
    const a = THREE.MathUtils.degToRad(awa);
    const target = Math.atan2(-Math.cos(a), -Math.sin(a));
    let d = target - this.dir;
    d = Math.atan2(Math.sin(d), Math.cos(d));
    this.dir += d * (1 - Math.exp(-dt / 0.4));
    this.object.rotation.y = this.dir;

    const p = this.geo.attributes.position.array as Float32Array;
    const speed = 4 + aws * 0.45;
    const amp = this.width * (0.05 + 0.25 / (1 + aws * 0.15));
    for (let i = 0; i < p.length; i += 3) {
      const x = this.base[i];
      const y = this.base[i + 1];
      const k = x / this.width;
      p[i + 2] = Math.sin(x * 4.5 - time * speed + y * 0.8) * amp * k;
      // Par petit temps, le battant retombe.
      p[i + 1] = y - k * k * this.width * 0.5 / (1 + aws * 0.25);
    }
    this.geo.attributes.position.needsUpdate = true;
    this.geo.computeVertexNormals();
  }

  dispose() {
    this.geo.dispose();
    this.mat.dispose();
    this.mat.map?.dispose();
  }
}
