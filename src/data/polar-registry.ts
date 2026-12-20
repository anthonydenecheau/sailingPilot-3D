import type { Polar } from './polar';
import type { PolarSource } from './sources/source';
import type { BoatType } from './types';
import { samplePolar } from './polars/sample';

/**
 * Cache des polaires par type de bateau. `get` est synchrone : tant que la polaire
 * de l'API n'est pas arrivée (ou si elle échoue), on utilise la polaire d'exemple.
 */
export class PolarRegistry {
  private cache = new Map<BoatType, Polar>();
  private loading = new Set<BoatType>();
  /** Types dont la polaire vient réellement de la source (pas de l'exemple). */
  readonly loaded = new Set<BoatType>();

  constructor(private source: PolarSource) {}

  get(type: BoatType): Polar {
    const p = this.cache.get(type);
    if (p) return p;
    const fallback = samplePolar(type);
    this.cache.set(type, fallback);
    this.fetch(type);
    return fallback;
  }

  private fetch(type: BoatType) {
    if (this.loading.has(type)) return;
    this.loading.add(type);
    this.source
      .load(type)
      .then((p) => {
        this.cache.set(type, p);
        this.loaded.add(type);
      })
      .catch((e) => console.warn(`Polaire ${type} indisponible, polaire d'exemple utilisée`, e))
      .finally(() => this.loading.delete(type));
  }
}
