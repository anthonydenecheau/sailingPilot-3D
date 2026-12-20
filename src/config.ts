import type { DataSource, PolarSource } from './data/sources/source';
import { samplePolarSource } from './data/polars/sample';

/**
 * Point de branchement des vraies API.
 *
 * Choix de la source par l'URL : ?source=sim (défaut) ou ?source=api.
 * En mode « api », les sources ci-dessous sont utilisées. Elles sont vides tant que
 * les API ne sont pas connues : voir PollingHttpSource (data/sources/http.ts) pour
 * un exemple d'adaptateur. Les clés d'API se mettent dans .env.local (VITE_…).
 */
export function createApiSources(): DataSource[] {
  return [
    // new PollingHttpSource({ name: 'Course', url: '...', intervalMs: 30_000, map: (j) => ({ boat: { ... } }) }),
    // new PollingHttpSource({ name: 'Météo', url: () => `...?lat=${lat}&lon=${lon}`, intervalMs: 600_000, map: (j) => ({ wind, sea, sky }) }),
  ];
}

/** Source des polaires (par type de bateau). Par défaut : polaires d'exemple. */
export function createPolarSource(): PolarSource {
  // return new HttpPolarSource({ kind: 'json', urlFor: (type) => `.../polars/${type}.json` });
  return samplePolarSource;
}

export type SourceMode = 'sim' | 'api';

export function sourceMode(): SourceMode {
  return new URLSearchParams(location.search).get('source') === 'api' ? 'api' : 'sim';
}
