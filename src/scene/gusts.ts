import * as THREE from 'three';
import { CLOUD_GLSL, type CloudUniforms } from './sky/sky';

/**
 * Risées : zones de vent plus fort (rafales) et plus faible (molles) qui balaient le plan d'eau.
 *
 * Une quarantaine de cellules elliptiques, allongées dans le lit du vent, avancent avec lui ; chacune naît,
 * forcit puis s'éteint en 1,5 à 4 min. Le même champ sert :
 *  - à la mer : il est rendu dans une petite texture (6 km autour du bateau) que l'océan lit ; dans une risée
 *    l'eau est hérissée de vaguelettes, plus sombre et moins réfléchissante, avec plus de moutons ;
 *    dans une molle elle redevient lisse et brillante ;
 *  - au bateau : la valeur au point (0, 0) donne le vent local (gîte, voiles).
 *
 * L'amplitude vient des données (vent moyen et rafales) ; les grains ajoutent leur propre rafale.
 */
const N = 40;
/** Demi-côté de la zone couverte (m). */
export const GUST_HALF = 3000;
const MAP = 256;

/** Valeur signée du champ (-1 molle … +1 rafale) en (a, b) relatifs à une cellule (repère du vent). */
function cellShape(a: number, b: number, r: number): number {
  // Front de rafale net sous le vent, traîne étirée au vent.
  const aa = a / (r * (a > 0 ? 1.1 : 2.2));
  const bb = b / r;
  return Math.exp(-2 * (aa * aa + bb * bb));
}

interface Cell {
  x: number;
  z: number;
  r: number;
  s: number;
  age: number;
  life: number;
}

const vertex = /* glsl */ `
  varying vec2 vXZ;
  void main() {
    vXZ = position.xy * ${GUST_HALF.toFixed(1)};
    gl_Position = vec4(position.xy, 0.0, 1.0);
  }
`;

const fragment = /* glsl */ `
  ${CLOUD_GLSL}
  uniform vec4 uCells[${N}];
  uniform vec2 uDir;
  varying vec2 vXZ;
  void main() {
    // Repère scène : vXZ.x = Est, vXZ.y = z scène.
    vec2 perp = vec2(-uDir.y, uDir.x);
    float f = 0.0;
    for (int i = 0; i < ${N}; i++) {
      vec4 c = uCells[i];
      vec2 d = vXZ - c.xy;
      float a = dot(d, uDir);
      float b = dot(d, perp);
      a /= c.z * (a > 0.0 ? 1.1 : 2.2);
      b /= c.z;
      f += c.w * exp(-2.0 * (a * a + b * b));
    }
    // Sous un grain : rafale descendante, qui déborde du rideau de pluie.
    float sq = squallCell(vXZ);
    if (sq > 0.001) f = max(f, sq * 1.3);
    gl_FragColor = vec4(clamp(f, -1.0, 1.3), sq, 0.0, 1.0);
  }
`;

export class GustField {
  /** Carte du champ : R = rafale (-1..1.3), G = grain ; couvre ±GUST_HALF autour du bateau. */
  readonly target: THREE.WebGLRenderTarget;
  /** Champ au bateau : -1 (molle) … 1 (rafale), lissé. */
  atBoat = 0;
  private cells: Cell[] = [];
  private uCells: THREE.Vector4[] = [];
  private dir = new THREE.Vector2(1, 0);
  private scene = new THREE.Scene();
  private cam = new THREE.Camera();
  private mat: THREE.ShaderMaterial;

  constructor(clouds: CloudUniforms) {
    for (let i = 0; i < N; i++) {
      const c: Cell = { x: 0, z: 0, r: 0, s: 0, age: 0, life: 1 };
      this.spawn(c, true);
      this.cells.push(c);
      this.uCells.push(new THREE.Vector4());
    }
    this.target = new THREE.WebGLRenderTarget(MAP, MAP, {
      type: THREE.HalfFloatType,
      generateMipmaps: true,
      minFilter: THREE.LinearMipmapLinearFilter,
      magFilter: THREE.LinearFilter,
      depthBuffer: false,
    });
    this.mat = new THREE.ShaderMaterial({
      vertexShader: vertex,
      fragmentShader: fragment,
      uniforms: { ...clouds, uCells: { value: this.uCells }, uDir: { value: this.dir } },
      depthTest: false,
      depthWrite: false,
    });
    this.scene.add(new THREE.Mesh(new THREE.PlaneGeometry(2, 2), this.mat));
  }

  private spawn(c: Cell, anywhere: boolean) {
    const H = GUST_HALF * 0.9;
    if (anywhere) {
      c.x = (Math.random() * 2 - 1) * H;
      c.z = (Math.random() * 2 - 1) * H;
    } else {
      // Nouvelle risée : plutôt au vent de la zone, pour qu'elle la traverse.
      const along = -H * (0.2 + 0.8 * Math.random());
      const across = (Math.random() * 2 - 1) * H;
      c.x = this.dir.x * along - this.dir.y * across;
      c.z = this.dir.y * along + this.dir.x * across;
    }
    c.r = 90 + Math.random() * 260;
    c.s = Math.random() < 0.68 ? 0.55 + Math.random() * 0.45 : -(0.35 + Math.random() * 0.4);
    c.life = 90 + Math.random() * 150;
    c.age = anywhere ? Math.random() * c.life : 0;
  }

  /** Champ brut au point (x, z) de la scène (sans les grains). */
  sample(x: number, z: number): number {
    const perpX = -this.dir.y;
    const perpZ = this.dir.x;
    let f = 0;
    for (let i = 0; i < N; i++) {
      const c = this.uCells[i];
      if (c.w === 0) continue;
      const dx = x - c.x;
      const dz = z - c.y;
      f += c.w * cellShape(dx * this.dir.x + dz * this.dir.y, dx * perpX + dz * perpZ, c.z);
    }
    return Math.max(-1, Math.min(1, f));
  }

  /**
   * @param tws vent moyen (nds)
   * @param twd direction d'où vient le vent (°)
   * @param moved déplacement de la mer dans la scène depuis l'image précédente (m)
   * @param squallAtBoat grain au-dessus du bateau (0..1)
   * @param dt pas de temps simulé (s)
   */
  update(tws: number, twd: number, moved: [number, number], squallAtBoat: number, dt: number) {
    const to = THREE.MathUtils.degToRad(twd + 180);
    this.dir.set(Math.sin(to), -Math.cos(to));
    // Les risées avancent à peu près à la vitesse du vent moyen.
    const v = tws * 0.514 * 0.85 * dt;
    const H = GUST_HALF;
    for (let i = 0; i < N; i++) {
      const c = this.cells[i];
      c.x += this.dir.x * v - moved[0];
      c.z += this.dir.y * v - moved[1];
      c.age += dt;
      if (c.age > c.life || Math.abs(c.x) > H + c.r || Math.abs(c.z) > H + c.r) this.spawn(c, false);
      const env = Math.sin(Math.PI * Math.min(1, c.age / c.life));
      this.uCells[i].set(c.x, c.z, c.r, c.s * Math.min(1, env * 1.6));
    }
    const target = Math.max(this.sample(0, 0), squallAtBoat * 1.3);
    this.atBoat += (target - this.atBoat) * (1 - Math.exp(-dt / 1.2));
  }

  render(renderer: THREE.WebGLRenderer) {
    const prev = renderer.getRenderTarget();
    renderer.setRenderTarget(this.target);
    renderer.render(this.scene, this.cam);
    renderer.setRenderTarget(prev);
  }
}
