import * as THREE from 'three';
import { CASCADES, N } from './ocean/spectrum';
import type { WaveField } from './waves';
import type { Palette } from './environment';
import { DEG } from '../data/geo';
import { createParticleMaterial, updateParticleMaterial } from './particles';

/**
 * Embruns arrachés aux crêtes qui déferlent.
 *
 * 1. Repérage : toutes les ~150 ms, la texture de déplacement des deux grandes cascades est relue
 *    de façon asynchrone (sans bloquer le rendu). Les texels où la surface se replie (jacobien bas)
 *    sont des crêtes en train de déferler : ce sont les points d'émission.
 * 2. Émission : comme la mer est périodique, une crête de la tuile existe partout ; on la place
 *    autour du bateau, à la hauteur de la vague.
 * 3. Particules : gouttes (lourdes, retombent vite) et embruns fins (légers, emportés par le vent),
 *    accélérées par le vent puis freinées par l'air. Leur nombre suit la force du vent : quelques
 *    éclaboussures vers 15 nds, embruns arrachés en continu au-delà de 30 nds.
 */
const MAX = 14000;
const WINDOW = 140; // demi-côté (m) de la zone d'émission autour du bateau
const READ_EVERY = 0.15;

interface Candidate {
  cascade: number;
  /** Position dans la tuile (m) déjà déplacée horizontalement, hauteur propre à la cascade. */
  u: number;
  v: number;
  h: number;
  strength: number;
}

export class Breakers {
  readonly points: THREE.Points;
  /** Multiplicateur réglable (0 = pas d'embruns de crête). */
  intensity = 1;

  private pos = new Float32Array(MAX * 3);
  private vel = new Float32Array(MAX * 3);
  private life = new Float32Array(MAX);
  private maxLife = new Float32Array(MAX);
  private size = new Float32Array(MAX);
  private alpha = new Float32Array(MAX);
  private baseAlpha = new Float32Array(MAX);
  private drag = new Float32Array(MAX);
  private grav = new Float32Array(MAX);
  private next = 0;
  private carry = 0;
  private candidates: Candidate[] = [];
  private breakingFraction = 0;
  private readTimer = 0;
  private reading = false;
  private buffers = CASCADES.slice(0, 2).map(() => new Uint16Array(N * N * 4));
  /** Hauteurs de la houle (cascade 0) issues de la dernière relecture : évite tout calcul par particule. */
  private swellHeights = new Float32Array(N * N);
  private mat: THREE.ShaderMaterial;

  constructor() {
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.BufferAttribute(this.pos, 3).setUsage(THREE.DynamicDrawUsage));
    g.setAttribute('aSize', new THREE.BufferAttribute(this.size, 1).setUsage(THREE.DynamicDrawUsage));
    g.setAttribute('aAlpha', new THREE.BufferAttribute(this.alpha, 1).setUsage(THREE.DynamicDrawUsage));
    this.mat = createParticleMaterial();
    this.points = new THREE.Points(g, this.mat);
    this.points.frustumCulled = false;
    for (let i = 0; i < MAX; i++) this.pos[i * 3 + 1] = -1000;
  }

  /** Relecture asynchrone des zones qui déferlent. */
  private async readBreaking(renderer: THREE.WebGLRenderer, waves: WaveField) {
    this.reading = true;
    try {
      const bias = waves.sim.foamBias;
      const found: Candidate[] = [];
      let breakingTexels = 0;
      for (let c = 0; c < 2; c++) {
        const buf = this.buffers[c];
        await renderer.readRenderTargetPixelsAsync(waves.sim.displacementTarget(c), 0, 0, N, N, buf);
        const size = CASCADES[c].size;
        const texel = size / N;
        const half = THREE.DataUtils.fromHalfFloat;
        for (let i = 0; i < N * N; i++) {
          if (c === 0) this.swellHeights[i] = half(buf[i * 4 + 1]);
          const J = half(buf[i * 4 + 3]);
          const s = (bias - J) * 3;
          if (s <= 0.15) continue;
          breakingTexels++;
          // On garde un échantillon (la liste sert seulement à tirer des points d'émission).
          if (found.length > 4000 && Math.random() > 0.25) continue;
          const x = i % N;
          const y = Math.floor(i / N);
          found.push({
            cascade: c,
            u: x * texel + half(buf[i * 4]),
            v: y * texel + half(buf[i * 4 + 2]),
            h: half(buf[i * 4 + 1]),
            strength: Math.min(1, s),
          });
        }
      }
      this.candidates = found;
      this.breakingFraction = breakingTexels / (2 * N * N);
    } catch (e) {
      console.warn('Lecture des zones de déferlement impossible', e);
    } finally {
      this.reading = false;
    }
  }

  private swellHeight(x: number, z: number, waves: WaveField): number {
    const size = CASCADES[0].size;
    const [ox, oz] = waves.tileOffset(0);
    const tx = ((((x + ox) / size) % 1) + 1) % 1;
    const tz = ((((z + oz) / size) % 1) + 1) % 1;
    return this.swellHeights[Math.floor(tz * N) * N + Math.floor(tx * N)];
  }

  update(
    renderer: THREE.WebGLRenderer,
    waves: WaveField,
    palette: Palette,
    tws: number,
    twd: number,
    sceneMoved: [number, number],
    dt: number,
  ) {
    this.readTimer -= dt;
    if (this.readTimer <= 0 && !this.reading) {
      this.readTimer = READ_EVERY;
      void this.readBreaking(renderer, waves);
    }

    // Vent dans le repère scène (vers où il souffle).
    const to = (twd + 180) * DEG;
    const U = tws * 0.514;
    const wx = Math.sin(to) * U;
    const wz = -Math.cos(to) * U;

    // Émission.
    const amount = THREE.MathUtils.smoothstep(tws, 13, 42) * this.intensity;
    const rate = 9000 * amount * Math.min(1, this.breakingFraction * 25);
    this.carry += rate * dt;
    const cands = this.candidates;
    // Chaque événement = une bouffée d'embruns arrachée à une crête (gouttes + voile fin).
    while (this.carry >= 1 && cands.length) {
      const cand = cands[(Math.random() * cands.length) | 0];
      const size = CASCADES[cand.cascade].size;
      const [ox, oz] = waves.tileOffset(cand.cascade);
      // Copie de la tuile tirée au hasard dans la fenêtre autour du bateau.
      const place = (u: number, o: number) => {
        const base = u - o;
        const target = (Math.random() * 2 - 1) * WINDOW;
        return base + size * Math.round((target - base) / size);
      };
      const cx = place(cand.u, ox);
      const cz = place(cand.v, oz);
      const cy = this.swellHeight(cx, cz, waves) + (cand.cascade === 1 ? cand.h : 0) + 0.1;
      const count = Math.min(Math.floor(this.carry), 12 + ((Math.random() * 24) | 0));
      this.carry -= count;
      // La bouffée s'étale le long de la crête (perpendiculaire au vent).
      const along = (Math.random() - 0.5) * 2;
      for (let n = 0; n < count; n++) {
        const i = this.next;
        this.next = (this.next + 1) % MAX;
        const mist = Math.random() < 0.4;
        const sAlong = (Math.random() - 0.5) * 4 + along;
        const x = cx + (-wz / (U || 1)) * sAlong + (Math.random() - 0.5) * 0.8;
        const z = cz + (wx / (U || 1)) * sAlong + (Math.random() - 0.5) * 0.8;
        const lift = (0.8 + Math.random() * 2.5) * (0.5 + cand.strength) * (mist ? 0.7 : 1);
        const k = mist ? 0.45 + Math.random() * 0.3 : 0.12 + Math.random() * 0.2;
        this.pos.set([x, cy + Math.random() * 0.4, z], i * 3);
        this.vel.set([wx * k + (Math.random() - 0.5) * 1.5, lift, wz * k + (Math.random() - 0.5) * 1.5], i * 3);
        this.maxLife[i] = this.life[i] = mist ? 1.5 + Math.random() * 2 : 0.6 + Math.random() * 0.9;
        this.size[i] = mist ? 1.5 + Math.random() * 2.5 : 0.25 + Math.random() * 0.35;
        this.baseAlpha[i] = (mist ? 0.2 : 0.9) * (0.5 + 0.5 * cand.strength);
        this.drag[i] = mist ? 1.8 : 0.6;
        this.grav[i] = mist ? 1.2 : 9.81;
      }
    }

    // Mouvement : gravité, entraînement par le vent, défilement de la mer sous le bateau.
    for (let i = 0; i < MAX; i++) {
      if (this.life[i] <= 0) continue;
      this.life[i] -= dt;
      const o = i * 3;
      const d = Math.min(1, this.drag[i] * dt);
      this.vel[o] += (wx - this.vel[o]) * d;
      this.vel[o + 2] += (wz - this.vel[o + 2]) * d;
      this.vel[o + 1] -= this.grav[i] * dt;
      this.pos[o] += this.vel[o] * dt - sceneMoved[0];
      this.pos[o + 1] += this.vel[o + 1] * dt;
      this.pos[o + 2] += this.vel[o + 2] * dt - sceneMoved[1];
      const a = this.life[i] / this.maxLife[i];
      // Apparition rapide, disparition progressive ; les embruns fins grossissent en se dispersant.
      this.alpha[i] = this.baseAlpha[i] * Math.min(1, (1 - a) * 8) * a;
      if (this.grav[i] < 5) this.size[i] += dt * 1.2;
      if (this.life[i] <= 0 || this.pos[o + 1] < -8) {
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
  }
}
