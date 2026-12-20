import * as THREE from 'three';
import type { WorldState } from '../data/types';
import type { BoatRig } from './rig';
import type { WaveField } from './waves';

/**
 * Sillage du bateau.
 *
 * Principe : on garde l'historique des positions de l'étrave et de la poupe de chaque coque
 * dans l'eau, en coordonnées « mer » (le sillage reste donc posé sur l'eau quand le bateau avance).
 * À chaque image, cet historique est dessiné vu du dessus dans une texture (« carte de sillage »)
 * centrée sur le bateau :
 *  - canal R : écume / eau aérée (sillage turbulent de poupe, vague d'étrave déferlante) ;
 *  - canal G : hauteur des vagues de sillage (bras de Kelvin issus de l'étrave).
 * Le shader de la mer lit cette texture pour déformer la surface et y dessiner l'écume.
 *
 * Dépendances : vitesse (intensité, longueur), longueur du bateau (nombre de Froude → angle des
 * bras), état de la mer (le sillage se disperse plus vite et les bras s'effacent dans une mer formée),
 * vol sur foils (coques hors de l'eau → sillage réduit), coques immergées (flotteur au vent d'un
 * trimaran hors de l'eau).
 */
export const WAKE_MAP_SIZE = 640; // m couverts par la carte
const WAKE_MAP_RES = 1024;
const MAX_POINTS = 600;
const KELVIN = Math.asin(1 / 3); // 19,47°

interface TrailPoint {
  /** Coordonnées mer. */
  sx: number;
  sz: number;
  /** Instant d'émission (s). */
  born: number;
  /** Vitesse à l'émission (m/s). */
  speed: number;
  /** Distance parcourue cumulée à l'émission (m). */
  dist: number;
  foil: number;
}

class Trail {
  points: TrailPoint[] = [];
  dist = 0;
  last: { sx: number; sz: number; t: number } | null = null;

  push(sx: number, sz: number, t: number, speed: number, foil: number) {
    if (this.last) this.dist += Math.hypot(sx - this.last.sx, sz - this.last.sz);
    const prev = this.points[0];
    const spacing = Math.max(0.6, speed * 0.08);
    if (!prev || Math.hypot(sx - prev.sx, sz - prev.sz) >= spacing || t - prev.born > 0.5) {
      this.points.unshift({ sx, sz, born: t, speed, dist: this.dist, foil });
      if (this.points.length > MAX_POINTS) this.points.pop();
    }
    this.last = { sx, sz, t };
  }

  prune(t: number, maxAge: number) {
    while (this.points.length && t - this.points[this.points.length - 1].born > maxAge) this.points.pop();
  }
}

const wakeVertex = /* glsl */ `
  attribute vec4 aData; // across (-1..1), intensité vague, intensité écume, type
  attribute vec3 aExtra; // distance depuis l'émission (m), longueur d'onde divergente (m), demi-largeur (m)
  varying vec4 vData;
  varying vec3 vExtra;
  void main() {
    vData = aData;
    vExtra = aExtra;
    gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
  }
`;

const wakeFragment = /* glsl */ `
  varying vec4 vData;
  varying vec3 vExtra;
  void main() {
    float u = abs(vData.x);
    float foam;
    float height;
    if (vData.w < 0.5) {
      // Sillage turbulent : cœur dense, bords effilochés.
      foam = vData.z * smoothstep(1.0, 0.15, u);
      height = -0.15 * vData.y * (1.0 - u * u); // léger creux derrière la poupe
    } else {
      // Bras de Kelvin : enveloppe en crête, découpée en vagues divergentes obliques
      // (motif « en arêtes de poisson » des vrais sillages).
      float env = 1.0 - u * u;
      env *= env;
      float phase = 6.2831853 * (vExtra.x + vData.x * vExtra.z * 0.8) / max(vExtra.y, 0.5);
      float waves = cos(phase);
      height = vData.y * env * (0.35 + 0.9 * waves);
      // Écume : vague d'étrave près de la coque, puis fins liserés sur les crêtes.
      foam = vData.z * smoothstep(1.0, 0.3, u) * (0.5 + 0.5 * smoothstep(0.3, 0.9, waves));
    }
    gl_FragColor = vec4(foam, height, 0.0, 1.0);
  }
`;

export class Wake {
  readonly target: THREE.WebGLRenderTarget;
  private scene = new THREE.Scene();
  private cam: THREE.OrthographicCamera;
  private geo = new THREE.BufferGeometry();
  private pos = new Float32Array(MAX_POINTS * 3 * 2 * 12);
  private data = new Float32Array(MAX_POINTS * 4 * 2 * 12);
  private extra = new Float32Array(MAX_POINTS * 3 * 2 * 12);
  private index = new Uint32Array(MAX_POINTS * 6 * 12);
  private sterns: Trail[] = [];
  private bows: Trail[] = [];
  private vCount = 0;
  private iCount = 0;
  private tmp = new THREE.Vector3();

  constructor() {
    this.target = new THREE.WebGLRenderTarget(WAKE_MAP_RES, WAKE_MAP_RES, {
      type: THREE.HalfFloatType,
      format: THREE.RGBAFormat,
      depthBuffer: false,
      minFilter: THREE.LinearFilter,
      magFilter: THREE.LinearFilter,
    });
    const h = WAKE_MAP_SIZE / 2;
    this.cam = new THREE.OrthographicCamera(-h, h, h, -h, -10, 10);
    this.cam.position.set(0, 5, 0);
    this.cam.up.set(0, 0, -1);
    this.cam.lookAt(0, 0, 0);
    this.geo.setAttribute('position', new THREE.BufferAttribute(this.pos, 3).setUsage(THREE.DynamicDrawUsage));
    this.geo.setAttribute('aData', new THREE.BufferAttribute(this.data, 4).setUsage(THREE.DynamicDrawUsage));
    this.geo.setAttribute('aExtra', new THREE.BufferAttribute(this.extra, 3).setUsage(THREE.DynamicDrawUsage));
    this.geo.setIndex(new THREE.BufferAttribute(this.index, 1).setUsage(THREE.DynamicDrawUsage));
    const mat = new THREE.ShaderMaterial({
      vertexShader: wakeVertex,
      fragmentShader: wakeFragment,
      blending: THREE.AdditiveBlending,
      depthTest: false,
      depthWrite: false,
      transparent: true,
      side: THREE.DoubleSide,
    });
    const mesh = new THREE.Mesh(this.geo, mat);
    mesh.frustumCulled = false;
    this.scene.add(mesh);
  }

  /** Efface le sillage (changement de bateau, saut dans le temps…). */
  reset() {
    this.sterns = [];
    this.bows = [];
  }

  update(state: WorldState, rig: BoatRig, waves: WaveField, t: number) {
    const model = rig.model;
    const spec = model.spec;
    const L = spec.length;
    const U = state.boat.sog * 0.514;
    const hs = state.sea.waveHeight;
    const foiling = state.derived.foiling ? 1 : 0;
    const heel = state.derived.heel;
    const [ox, oz] = waves.offset;
    const frame = rig.boatFrame;
    frame.updateWorldMatrix(true, false);

    // Paramètres dépendant de la vitesse et de la mer.
    const disperse = 1 + 0.5 * hs;
    const tauFoam = 38 / disperse;
    const tauArm = 30 / disperse;
    const maxAge = 3 * Math.max(tauFoam, tauArm);
    const fr = U / Math.sqrt(9.81 * L);
    // Angle des bras : 19,47° (Kelvin), plus étroit à grande vitesse (Rabaud & Moisy 2013).
    const alpha = fr > 0.1 ? Math.min(KELVIN, 1 / (Math.sqrt(2 * Math.PI) * fr)) : KELVIN;
    const tanA = Math.tan(alpha);
    const seaDamp = 1 - 0.65 * THREE.MathUtils.smoothstep(hs, 0.4, 3.5);

    this.vCount = 0;
    this.iCount = 0;
    model.hulls.forEach((hull, k) => {
      // Flotteur au vent d'un trimaran : hors de l'eau dès qu'il gîte.
      const inWater = hull.side === 0 || Math.abs(heel) < 2 || Math.sign(heel) === hull.side;
      const stern = (this.sterns[k] ??= new Trail());
      const bow = (this.bows[k] ??= new Trail());
      if (inWater) {
        const s = this.toSea(frame, hull.stern, ox, oz);
        const b = this.toSea(frame, hull.bow, ox, oz);
        stern.push(s[0], s[1], t, U, foiling);
        bow.push(b[0], b[1], t, U, foiling);
      } else {
        stern.last = bow.last = null;
      }
      stern.prune(t, maxAge);
      bow.prune(t, maxAge);
      const hullScale = hull.side === 0 ? 1 : 0.6;

      // Sillage turbulent de poupe.
      this.strip(stern, ox, oz, t, (p, age, d) => {
        const speedF = THREE.MathUtils.smoothstep(p.speed, 1.2, 9);
        const w = hull.beam * 0.5 * (1 + 0.9 * Math.sqrt(d / L)) + 0.02 * d;
        const foam = speedF * Math.exp(-age / tauFoam) * (1 - 0.45 * p.foil) * hullScale;
        return { offset: 0, w, wave: speedF * 0.25 * Math.exp(-age / 6), foam, kind: 0 };
      });
      // Bras de Kelvin + vague d'étrave, de chaque côté.
      for (const side of [-1, 1]) {
        this.strip(bow, ox, oz, t, (p, age, d) => {
          const speedF = THREE.MathUtils.smoothstep(p.speed, 1.0, 7);
          const offset = side * (hull.beam * 0.5 * Math.min(1, d / (0.3 * L)) + d * tanA);
          const amp = 0.5 * speedF * Math.sqrt(L / 18) * seaDamp * (1 - 0.7 * p.foil) * hullScale;
          const foam = speedF * (0.9 * Math.exp(-d / (0.5 * L)) + 0.35 * Math.exp(-d / (2 * L))) * Math.exp(-age / tauArm) * (1 - 0.6 * p.foil) * hullScale;
          return { offset, w: 1.2 + 0.06 * d, wave: amp * Math.exp(-age / tauArm), foam, kind: 1 };
        });
      }
    });
    this.geo.setDrawRange(0, this.iCount);
    this.geo.attributes.position.needsUpdate = true;
    this.geo.attributes.aData.needsUpdate = true;
    this.geo.attributes.aExtra.needsUpdate = true;
    this.geo.index!.needsUpdate = true;
  }

  /** Qualité graphique : résolution de la carte (la zone couverte ne change pas). */
  setResolution(px: number) {
    if (this.target.width !== px) this.target.setSize(px, px);
  }

  render(renderer: THREE.WebGLRenderer) {
    const prev = renderer.getRenderTarget();
    const clearColor = renderer.getClearColor(new THREE.Color());
    const clearAlpha = renderer.getClearAlpha();
    renderer.setRenderTarget(this.target);
    renderer.setClearColor(0x000000, 0);
    renderer.clear(true, false, false);
    renderer.render(this.scene, this.cam);
    renderer.setRenderTarget(prev);
    renderer.setClearColor(clearColor, clearAlpha);
  }

  private toSea(frame: THREE.Object3D, local: THREE.Vector3, ox: number, oz: number): [number, number] {
    this.tmp.copy(local);
    frame.localToWorld(this.tmp);
    return [this.tmp.x + ox, this.tmp.z + oz];
  }

  /** Ajoute un ruban le long d'une trace ; `f` donne décalage latéral, largeur et intensités. */
  private strip(
    trail: Trail,
    ox: number,
    oz: number,
    t: number,
    f: (p: TrailPoint, age: number, d: number) => { offset: number; w: number; wave: number; foam: number; kind: number },
  ) {
    const pts = trail.points;
    if (pts.length < 2 || !trail.last) return;
    // Le premier point suit la position actuelle (pas de « trou » derrière le bateau).
    const head: TrailPoint = { ...pts[0], sx: trail.last.sx, sz: trail.last.sz, born: trail.last.t, dist: trail.dist };
    const all = [head, ...pts];
    const start = this.vCount;
    for (let i = 0; i < all.length; i++) {
      const p = all[i];
      const a = all[Math.max(0, i - 1)];
      const b = all[Math.min(all.length - 1, i + 1)];
      let dx = a.sx - b.sx;
      let dz = a.sz - b.sz;
      const len = Math.hypot(dx, dz) || 1;
      dx /= len;
      dz /= len;
      // Normale à la trace, côté tribord quand on regarde dans le sens de la marche.
      const nx = -dz;
      const nz = dx;
      const age = t - p.born;
      const d = trail.dist - p.dist;
      const r = f(p, age, d);
      const cx = p.sx - ox + nx * r.offset;
      const cz = p.sz - oz + nz * r.offset;
      for (const u of [-1, 1]) {
        const v = this.vCount++;
        this.pos[v * 3] = cx + nx * r.w * u;
        this.pos[v * 3 + 1] = 0;
        this.pos[v * 3 + 2] = cz + nz * r.w * u;
        this.data[v * 4] = u;
        this.data[v * 4 + 1] = r.wave;
        this.data[v * 4 + 2] = r.foam;
        this.data[v * 4 + 3] = r.kind;
        this.extra[v * 3] = d;
        // Longueur d'onde des vagues divergentes : λ = 2πU²/(3g).
        this.extra[v * 3 + 1] = (2 * Math.PI * p.speed * p.speed) / (3 * 9.81);
        this.extra[v * 3 + 2] = r.w;
      }
      if (i > 0) {
        const v0 = start + (i - 1) * 2;
        this.index.set([v0, v0 + 1, v0 + 2, v0 + 1, v0 + 3, v0 + 2], this.iCount);
        this.iCount += 6;
      }
    }
  }
}
