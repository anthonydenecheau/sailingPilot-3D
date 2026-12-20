import type { DataSource, PolarSource, SourceUpdate } from './source';
import { parsePolTable, type Polar, type SailPolar } from '../polar';
import type { BoatType } from '../types';

/**
 * Adaptateur générique pour une API HTTP/JSON interrogée à intervalle régulier.
 *
 * Pour brancher une vraie API, il suffit de fournir l'URL et une fonction `map`
 * qui convertit la réponse JSON en SourceUpdate (en respectant les conventions
 * d'unités de types.ts). Exemple :
 *
 *   new PollingHttpSource({
 *     name: 'API course',
 *     url: 'https://exemple/api/boat/42',
 *     intervalMs: 30_000,
 *     headers: { Authorization: `Bearer ${import.meta.env.VITE_RACE_TOKEN}` },
 *     map: (j) => ({
 *       boat: {
 *         time: new Date(j.timestamp),
 *         type: j.boatClass, // 'class40' | 'imoca' | 'oceanFifty' | 'ultim'
 *         lat: j.position.lat, lon: j.position.lon,
 *         heading: j.heading, sog: j.speed,
 *         sail: j.sail, equipment: { foils: j.options.includes('foil'), hull: j.options.includes('hull') },
 *       },
 *     }),
 *   });
 *
 * Une API météo se branche de la même façon et ne renseigne que wind / sea / sky.
 */
export interface HttpSourceConfig {
  name: string;
  /** URL fixe ou fonction (ex. pour passer la position courante du bateau à une API météo). */
  url: string | (() => string);
  intervalMs: number;
  headers?: Record<string, string>;
  map: (json: unknown) => SourceUpdate;
  onError?: (err: unknown) => void;
}

export class PollingHttpSource implements DataSource {
  readonly name: string;
  private timer: number | undefined;
  private abort: AbortController | undefined;

  constructor(private cfg: HttpSourceConfig) {
    this.name = cfg.name;
  }

  start(push: (u: SourceUpdate) => void) {
    const tick = async () => {
      this.abort = new AbortController();
      try {
        const url = typeof this.cfg.url === 'function' ? this.cfg.url() : this.cfg.url;
        const res = await fetch(url, { headers: this.cfg.headers, signal: this.abort.signal });
        if (!res.ok) throw new Error(`${this.cfg.name} : HTTP ${res.status}`);
        push(this.cfg.map(await res.json()));
      } catch (e) {
        if ((e as Error).name !== 'AbortError') (this.cfg.onError ?? console.error)(e);
      }
      this.timer = window.setTimeout(tick, this.cfg.intervalMs);
    };
    void tick();
  }

  stop() {
    window.clearTimeout(this.timer);
    this.abort?.abort();
  }
}

/**
 * Charge la polaire d'un type de bateau depuis une API : soit un JSON au format `Polar`,
 * soit une liste de fichiers .pol (un par voile).
 */
export class HttpPolarSource implements PolarSource {
  constructor(
    private cfg:
      | { kind: 'json'; urlFor: (type: BoatType) => string; headers?: Record<string, string> }
      | {
          kind: 'pol-files';
          sails: (type: BoatType) => Omit<SailPolar, 'table'>[];
          urlFor: (type: BoatType, sailId: string) => string;
          modifiers?: (type: BoatType) => Polar['modifiers'];
        },
  ) {}

  async load(type: BoatType): Promise<Polar> {
    if (this.cfg.kind === 'json') {
      const res = await fetch(this.cfg.urlFor(type), { headers: this.cfg.headers });
      if (!res.ok) throw new Error(`Polaire ${type} : HTTP ${res.status}`);
      return (await res.json()) as Polar;
    }
    const cfg = this.cfg;
    const sails = await Promise.all(
      cfg.sails(type).map(async (s) => {
        const res = await fetch(cfg.urlFor(type, s.id));
        if (!res.ok) throw new Error(`Polaire ${type}/${s.id} : HTTP ${res.status}`);
        return { ...s, table: parsePolTable(await res.text()) };
      }),
    );
    return { boat: type, sails, modifiers: cfg.modifiers?.(type) ?? [] };
  }
}
