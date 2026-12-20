import * as THREE from 'three';
import type { WorldState } from '../data/types';
import type { BoatRig } from './rig';
import type { Palette } from './environment';
import type { WaveField } from './waves';
import { DEG, KNOT } from '../data/geo';
import { createParticleMaterial, updateParticleMaterial } from './particles';

/**
 * Embruns d'étrave, pour chaque coque en contact avec l'eau :
 *
 * 1. Moustache : la vague d'étrave monte le long de la coque et se déchire en gouttes, projetées
 *    vers l'extérieur et vers l'avant (repère mer). Continue, proportionnelle à la vitesse^1,5.
 * 2. Gerbes d'enfournement : quand l'étrave plonge dans une vague (vitesse verticale relative à la
 *    surface), une gerbe de paquets d'eau et d'embruns est projetée haut et sur les côtés.
 * 3. Voile fin : une partie de l'eau part en brume, freinée par l'air et emportée par le vent ;
 *    comme le bateau avance, elle balaie le pont dans le sens du vent apparent.
 *
 * Les particules vivent dans le repère mer (elles gardent leur vitesse propre) ; la mer défilant
 * sous le bateau, on retranche son déplacement à chaque image.
 */
const MAX = 7000;

interface HullEmitter {
  prevRel: number;
  cooldown: number;
}

const _p = new THREE.Vector3();
const _q = new THREE.Vector3();
const _side = new THREE.Vector3();

export class Spray {
  readonly points: THREE.Points;
  /** Multiplicateur réglable (0 = pas d'embruns). */
  intensity = 1;
  /** Lueur des embruns (bioluminescence), déjà pondérée par la nuit. */
  readonly glow = new THREE.Color(0, 0, 0);

  private pos = new Float32Array(MAX * 3);
  private vel = new Float32Array(MAX * 3);
  private life = new Float32Array(MAX);
  private maxLife = new Float32Array(MAX);
  private size = new Float32Array(MAX);
  private grow = new Float32Array(MAX);
  private alpha = new Float32Array(MAX);
  private baseAlpha = new Float32Array(MAX);
  private drag = new Float32Array(MAX);
  private grav = new Float32Array(MAX);
  private floor = new Float32Array(MAX);
  private next = 0;
  private carry: number[] = [];
  private emitters: HullEmitter[] = [];
  private mat: THREE.ShaderMaterial;

  /** Nombre de gouttes vivantes à moins de r mètres d'un point (repère scène) : l'eau qui arrive sur la caméra. */
  countNear(p: THREE.Vector3, r: number): number {
    const r2 = r * r;
    let n = 0;
    for (let i = 0; i < MAX; i++) {
      if (this.life[i] <= 0) continue;
      const o = i * 3;
      const dx = this.pos[o] - p.x;
      const dy = this.pos[o + 1] - p.y;
      const dz = this.pos[o + 2] - p.z;
      if (dx * dx + dy * dy + dz * dz < r2) n++;
    }
    return n;
  }

  constructor() {
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.BufferAttribute(this.pos, 3).setUsage(THREE.DynamicDrawUsage));
    g.setAttribute('aSize', new THREE.BufferAttribute(this.size, 1).setUsage(THREE.DynamicDrawUsage));
    g.setAttribute('aAlpha', new THREE.BufferAttribute(this.alpha, 1).setUsage(THREE.DynamicDrawUsage));
    this.mat = createParticleMaterial();
    this.points = new THREE.Points(g, this.mat);
    this.points.frustumCulled = false;
    this.points.renderOrder = 2;
    for (let i = 0; i < MAX; i++) this.pos[i * 3 + 1] = -1000;
  }

  /** Une particule : position et vitesse dans le repère scène / mer. */
  private spawn(
    x: number, y: number, z: number,
    vx: number, vy: number, vz: number,
    kind: 'drop' | 'chunk' | 'mist',
    floor: number,
  ) {
    const i = this.next;
    this.next = (this.next + 1) % MAX;
    this.pos[i * 3] = x;
    this.pos[i * 3 + 1] = y;
    this.pos[i * 3 + 2] = z;
    this.vel[i * 3] = vx;
    this.vel[i * 3 + 1] = vy;
    this.vel[i * 3 + 2] = vz;
    this.floor[i] = floor;
    const r = Math.random();
    if (kind === 'mist') {
      this.maxLife[i] = this.life[i] = 1.2 + r * 1.8;
      this.size[i] = 0.6 + Math.random() * 1.2;
      this.grow[i] = 1.2 + Math.random();
      this.baseAlpha[i] = 0.18;
      this.drag[i] = 1.6;
      this.grav[i] = 1.0;
    } else if (kind === 'chunk') {
      this.maxLife[i] = this.life[i] = 1.5 + r * 1.2;
      this.size[i] = 0.15 + Math.random() * 0.3;
      this.grow[i] = 0.15;
      this.baseAlpha[i] = 0.85;
      this.drag[i] = 0.12;
      this.grav[i] = 9.81;
    } else {
      this.maxLife[i] = this.life[i] = 1 + r * 1.2;
      this.size[i] = 0.05 + Math.random() * 0.12;
      this.grow[i] = 0;
      this.baseAlpha[i] = 0.9;
      this.drag[i] = 0.35;
      this.grav[i] = 9.81;
    }
  }

  update(
    state: WorldState,
    rig: BoatRig,
    waves: WaveField,
    palette: Palette,
    renderer: THREE.WebGLRenderer,
    sceneMoved: [number, number],
    t: number,
    dt: number,
  ) {
    const model = rig.model;
    const spec = model.spec;
    const V = state.boat.sog * KNOT; // m/s
    const hs = state.sea.waveHeight;
    const h = state.boat.heading * DEG;
    const fx = Math.sin(h);
    const fz = -Math.cos(h);
    // Vent réel dans le repère scène (vers où il souffle).
    const to = (state.wind.twd + 180) * DEG;
    const U = state.wind.tws * KNOT;
    const wx = Math.sin(to) * U;
    const wz = -Math.cos(to) * U;
    // Côté sous le vent (en X bateau) : celui où partent les voiles, et où la coque s'enfonce.
    const lee = state.derived.awa >= 0 ? -1 : 1;
    const foil = state.derived.foiling ? 1 : 0;

    const frame = rig.boatFrame;
    frame.updateWorldMatrix(true, false);
    const hulls = model.hulls;
    while (this.emitters.length < hulls.length) this.emitters.push({ prevRel: 0, cooldown: 0 });
    while (this.carry.length < hulls.length) this.carry.push(0);

    if (dt > 0 && this.intensity > 0) {
      for (let hi = 0; hi < hulls.length; hi++) {
        const hull = hulls[hi];
        const em = this.emitters[hi];
        // Flotteur au vent d'un trimaran : en l'air dès qu'il y a de la gîte.
        let weight = hull.side === 0 ? 1 : hull.side === lee ? 1 : 0.15;
        if (spec.hull === 'tri' && hull.side === 0) weight = 0.6;
        const len = Math.abs(hull.stern.z - hull.bow.z);

        // Contact de l'étrave avec l'eau : point de la carène à 8 % de la longueur.
        _p.copy(hull.bow).setZ(hull.bow.z + len * 0.08);
        frame.localToWorld(_p);
        const water = waves.sample(_p.x, _p.z, t).h;
        const rel = _p.y - water; // > 0 : étrave hors de l'eau
        const contact = 0.2 + 0.8 * THREE.MathUtils.smoothstep(-rel, -1.2, 0.1);
        const vRel = (rel - em.prevRel) / dt;
        em.prevRel = rel;
        em.cooldown -= dt;

        // 1. Moustache continue.
        const sheet = this.intensity * weight * contact * Math.pow(Math.max(0, V - 2), 1.5) * (60 + 25 * Math.min(hs, 4)) * (1 - 0.5 * foil);
        this.carry[hi] += sheet * dt;
        let n = Math.min(900, Math.floor(this.carry[hi]));
        this.carry[hi] -= n;
        while (n-- > 0) this.emitFromBow(hull, len, frame, water, V, fx, fz, lee, 'sheet');

        // 2. Gerbe quand l'étrave plonge dans la vague (et pas déjà retombée récemment).
        const impact = Math.max(0, -vRel) * contact;
        if (impact > 0.7 && em.cooldown <= 0 && V > 3) {
          em.cooldown = 0.6;
          const count = Math.min(900, Math.floor(this.intensity * weight * impact * V * 14 * (0.5 + 0.25 * Math.min(hs, 6))));
          for (let k = 0; k < count; k++) this.emitFromBow(hull, len, frame, water, V, fx, fz, lee, 'slam', impact);
        }
      }
    }

    // Mouvement : gravité, traînée de l'air (vers la vitesse du vent réel), défilement de la mer.
    for (let i = 0; i < MAX; i++) {
      if (this.life[i] <= 0) continue;
      this.life[i] -= dt;
      const o = i * 3;
      const d = Math.min(1, this.drag[i] * dt);
      this.vel[o] += (wx - this.vel[o]) * d;
      this.vel[o + 1] += (0 - this.vel[o + 1]) * d * 0.3 - this.grav[i] * dt;
      this.vel[o + 2] += (wz - this.vel[o + 2]) * d;
      this.pos[o] += this.vel[o] * dt - sceneMoved[0];
      this.pos[o + 1] += this.vel[o + 1] * dt;
      this.pos[o + 2] += this.vel[o + 2] * dt - sceneMoved[1];
      this.size[i] += this.grow[i] * dt;
      const a = this.life[i] / this.maxLife[i];
      this.alpha[i] = this.baseAlpha[i] * Math.min(1, (1 - a) * 12) * Math.min(1, a * 3);
      if (this.life[i] <= 0 || this.pos[o + 1] < this.floor[i]) {
        this.life[i] = 0;
        this.alpha[i] = 0;
        this.pos[o + 1] = -1000;
      }
    }
    const g = this.points.geometry;
    g.attributes.position.needsUpdate = true;
    g.attributes.aSize.needsUpdate = true;
    g.attributes.aAlpha.needsUpdate = true;
    updateParticleMaterial(this.mat, palette, renderer);
    (this.mat.uniforms.uGlow.value as THREE.Color).copy(this.glow);
  }

  private emitFromBow(
    hull: BoatRig['model']['hulls'][number],
    len: number,
    frame: THREE.Object3D,
    water: number,
    V: number,
    fx: number,
    fz: number,
    lee: number,
    mode: 'sheet' | 'slam',
    impact = 0,
  ) {
    // Côté de la coque : la vague d'étrave est plus forte sous le vent (coque gîtée).
    const s = Math.random() < (hull.side === 0 ? 0.68 : 0.5) ? lee : -lee;
    const along = Math.random() * (mode === 'slam' ? 0.25 : 0.1);
    // Demi-largeur de la coque à cet endroit (étrave fine qui s'évase).
    const halfBeam = hull.beam * 0.5 * Math.min(1, 0.25 + along * 2.5);
    _q.set(hull.bow.x + s * halfBeam, 0.05 + Math.random() * 0.25, hull.bow.z + len * along);
    frame.localToWorld(_q);
    // Normale extérieure de la coque, en repère scène.
    _side.set(s, 0.15, 0).transformDirection(frame.matrixWorld);
    const r = Math.random();
    let kind: 'drop' | 'chunk' | 'mist';
    let out: number, up: number, fwd: number;
    if (mode === 'sheet') {
      kind = r < 0.25 ? 'mist' : r < 0.5 ? 'chunk' : 'drop';
      out = V * (0.15 + Math.random() * 0.22);
      up = V * (0.08 + Math.random() * 0.16) + Math.random();
      fwd = V * (0.5 + Math.random() * 0.35);
    } else {
      kind = r < 0.45 ? 'mist' : r < 0.7 ? 'chunk' : 'drop';
      const k = Math.min(2, 0.6 + impact * 0.35);
      out = V * (0.2 + Math.random() * 0.35) * k;
      up = (2 + Math.random() * 5) * k + V * 0.15;
      fwd = V * (0.1 + Math.random() * 0.45);
    }
    this.spawn(
      _q.x, Math.max(_q.y, water), _q.z,
      _side.x * out + fx * fwd, up, _side.z * out + fz * fwd,
      kind,
      water - 0.6,
    );
  }
}
