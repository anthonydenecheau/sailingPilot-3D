import type * as THREE from 'three';
import { CASCADES, SwellSampler, buildH0, type SeaParams } from './ocean/spectrum';
import { OceanSimulation } from './ocean/simulation';
import { norm180 } from '../data/geo';

/**
 * État de la mer : spectre FFT (GPU) + échantillonneur CPU de la houle pour poser le bateau.
 *
 * Le bateau reste à l'origine ; la mer défile d'un décalage cumulé (offX, offZ) calculé en
 * double précision. Chaque cascade étant périodique (taille de tuile), on ne transmet au GPU
 * que ce décalage modulo la taille de la tuile : aucune perte de précision, même après des
 * milliers de milles.
 */
export class WaveField {
  readonly sim: OceanSimulation;
  private swell = new SwellSampler();
  private offX = 0;
  private offZ = 0;
  private params: SeaParams | null = null;
  private lastBuild = -Infinity;

  constructor(renderer: THREE.WebGLRenderer) {
    this.sim = new OceanSimulation(renderer);
  }

  /**
   * Conditions de mer. Le spectre n'est recalculé que si elles ont sensiblement changé
   * (et au plus une fois par seconde) : c'est un calcul de quelques dizaines de ms.
   */
  configure(hs: number, period: number, waveFrom: number, tws: number, windFrom: number, nowS: number) {
    const p: SeaParams = { hs, tp: period, waveFrom, tws, windFrom };
    const q = this.params;
    const changed =
      !q ||
      Math.abs(q.hs - p.hs) > Math.max(0.05, q.hs * 0.04) ||
      Math.abs(q.tp - p.tp) > 0.15 ||
      Math.abs(q.tws - p.tws) > 0.6 ||
      Math.abs(norm180(q.waveFrom - p.waveFrom)) > 3 ||
      Math.abs(norm180(q.windFrom - p.windFrom)) > 3;
    if (!changed || nowS - this.lastBuild < 1) return;
    this.params = p;
    this.lastBuild = nowS;
    CASCADES.forEach((_, i) => {
      const h0 = buildH0(i, p);
      this.sim.setH0(i, h0);
      if (i === 0) this.swell.set(h0);
    });
    // Moutons : la surface déferle plus facilement quand le vent forcit.
    const wind = Math.sqrt(Math.min(1, Math.max(0, (tws - 6) / 26)));
    // Seuil sur le jacobien : pas de moutons sous ~6 nds, quelques-uns vers 15 nds, nombreux au-delà de 30 nds.
    this.sim.foamBias = 0.58 + 0.27 * wind;
    this.sim.foamLife = 2 + 4 * wind;
  }

  /** Fait défiler la mer quand le bateau avance de (x, z) mètres (repère scène). */
  advance(x: number, z: number) {
    this.offX += x;
    this.offZ += z;
  }

  /** Déplacement cumulé : coordonnées « mer » = coordonnées scène + offset. */
  get offset(): [number, number] {
    return [this.offX, this.offZ];
  }

  /** Décalage modulo la taille de la tuile de la cascade i. */
  tileOffset(i: number): [number, number] {
    const s = CASCADES[i].size;
    const w = (v: number) => ((v % s) + s) % s;
    return [w(this.offX), w(this.offZ)];
  }

  /** Hauteur de la houle (cascade 0) au point (x, z) de la scène. */
  sample(x: number, z: number, t: number): { h: number } {
    const [ox, oz] = this.tileOffset(0);
    return { h: this.swell.height(x + ox, z + oz, t) };
  }

  update(renderer: THREE.WebGLRenderer, t: number, dt: number) {
    this.sim.update(renderer, t, dt);
  }
}
