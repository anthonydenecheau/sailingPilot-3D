import type { DataSource, SourceUpdate } from './sources/source';
import type { BoatState, SeaState, SkyState, WindState, WorldState } from './types';
import { bestSail, boatSpeed, foilEngagement, sailById } from './polar';
import type { PolarRegistry } from './polar-registry';
import { boatSpec, type BoatSpec } from './boats';
import { DEG, KNOT, destination, lerpAngle, localOffset, norm180, norm360 } from './geo';

/**
 * Le DataHub fusionne les sources (course, météo…) et produit à chaque image
 * un WorldState continu :
 *  - extrapolation de la position entre deux mises à jour (navigation à l'estime) ;
 *  - correction douce quand une nouvelle position arrive (pas de saut visible) ;
 *  - lissage du vent, de la mer et du ciel ;
 *  - calcul des valeurs dérivées (TWA, vent apparent, polaire, gîte estimée).
 */
export class DataHub {
  /** Accélération du temps (pilotée par la simulation ; 1 avec une vraie API). */
  timeScale = 1;
  /** Dernière mise à jour reçue, pour l'affichage de l'état des sources. */
  lastUpdate: { source: string; at: number } | null = null;

  private latest: { boat?: BoatState; wind?: WindState; sea?: SeaState; sky?: SkyState } = {};
  private receivedAt = 0;
  private display: { lat: number; lon: number; heading: number; sog: number; time: number } | null = null;
  private smooth: { tws: number; twd: number; gust: number; waveHeight: number; wavePeriod: number; waveDirection: number; cloudCover: number; precipitation: number; squalls: number } | null = null;
  private lastFrame = 0;
  private sources: DataSource[] = [];
  private listeners: ((u: SourceUpdate) => void)[] = [];

  constructor(public polars: PolarRegistry) {}

  addSource(src: DataSource) {
    this.sources.push(src);
    src.start((u) => this.ingest(src.name, u));
  }

  stopAll() {
    this.sources.forEach((s) => s.stop());
    this.sources = [];
  }

  onUpdate(fn: (u: SourceUpdate) => void) {
    this.listeners.push(fn);
  }

  get ready(): boolean {
    return !!(this.latest.boat && this.latest.wind);
  }

  private ingest(source: string, u: SourceUpdate) {
    const now = performance.now();
    if (u.boat) {
      this.latest.boat = u.boat;
      this.receivedAt = now;
    }
    if (u.wind) this.latest.wind = u.wind;
    if (u.sea) this.latest.sea = u.sea;
    if (u.sky) this.latest.sky = u.sky;
    this.lastUpdate = { source, at: now };
    this.listeners.forEach((fn) => fn(u));
  }

  /** Réinitialise le lissage (ex. après un saut de temps ou de position). */
  resync() {
    this.display = null;
    this.smooth = null;
  }

  /**
   * État du monde à l'instant réel `nowMs` (performance.now()).
   * Retourne aussi le déplacement local du bateau (m, est/nord) depuis l'image précédente,
   * utilisé pour faire défiler la mer sous le bateau.
   */
  sample(nowMs: number): { state: WorldState; moved: [number, number] } | null {
    const boat = this.latest.boat;
    const wind = this.latest.wind;
    if (!boat || !wind) return null;
    const sea = this.latest.sea ?? { time: boat.time, waveHeight: 1, wavePeriod: 6, waveDirection: wind.twd };
    const sky = this.latest.sky ?? { time: boat.time, cloudCover: 0.3 };

    const dtReal = this.lastFrame ? Math.min(0.25, (nowMs - this.lastFrame) / 1000) : 0;
    this.lastFrame = nowMs;
    const dtSim = dtReal * this.timeScale;

    // Cible : dernière position connue extrapolée à l'estime.
    const since = ((nowMs - this.receivedAt) / 1000) * this.timeScale;
    const [tLat, tLon] = destination(boat.lat, boat.lon, boat.heading, boat.sog * KNOT * since);
    const tTime = boat.time.getTime() + since * 1000;

    let moved: [number, number] = [0, 0];
    if (!this.display) {
      this.display = { lat: tLat, lon: tLon, heading: boat.heading, sog: boat.sog, time: tTime };
    } else {
      const d = this.display;
      const a = 1 - Math.exp(-dtReal / 0.8); // constante de temps du lissage (s réelles)
      d.heading = lerpAngle(d.heading, boat.heading, a);
      d.sog += (boat.sog - d.sog) * a;
      // Estime de l'affichage + rattrapage progressif de l'écart avec la cible.
      let [lat, lon] = destination(d.lat, d.lon, d.heading, d.sog * KNOT * dtSim);
      const [ex, ny] = localOffset(lat, lon, tLat, tLon);
      const err = Math.hypot(ex, ny);
      if (err > 5000) {
        // Saut trop grand (nouvelle course, recalage) : on téléporte.
        lat = tLat;
        lon = tLon;
      } else if (err > 0) {
        [lat, lon] = destination(lat, lon, Math.atan2(ex, ny) / DEG, err * a);
      }
      moved = localOffset(d.lat, d.lon, lat, lon);
      if (Math.hypot(moved[0], moved[1]) > 2000) moved = [0, 0];
      d.lat = lat;
      d.lon = lon;
      d.time = Math.abs(tTime - d.time) > 60_000 ? tTime : d.time + dtSim * 1000 + (tTime - d.time - dtSim * 1000) * a;
    }

    if (!this.smooth) {
      this.smooth = { tws: wind.tws, twd: wind.twd, waveHeight: sea.waveHeight, wavePeriod: sea.wavePeriod, waveDirection: sea.waveDirection, gust: wind.gust ?? wind.tws * 1.2, cloudCover: sky.cloudCover, precipitation: sky.precipitation ?? 0, squalls: sky.squalls ?? 0 };
    } else {
      const s = this.smooth;
      const a = 1 - Math.exp(-dtReal / 2);
      s.tws += (wind.tws - s.tws) * a;
      s.gust += ((wind.gust ?? wind.tws * 1.2) - s.gust) * a;
      s.twd = lerpAngle(s.twd, wind.twd, a);
      s.waveHeight += (sea.waveHeight - s.waveHeight) * a;
      s.wavePeriod += (sea.wavePeriod - s.wavePeriod) * a;
      s.waveDirection = lerpAngle(s.waveDirection, sea.waveDirection, a);
      s.cloudCover += (sky.cloudCover - s.cloudCover) * a;
      s.precipitation += ((sky.precipitation ?? 0) - s.precipitation) * a;
      s.squalls += ((sky.squalls ?? 0) - s.squalls) * a;
    }

    const d = this.display;
    const s = this.smooth;
    const time = new Date(d.time);
    const twa = norm180(s.twd - d.heading);

    // Vent apparent : vent réel (vers où il souffle) moins vitesse du bateau.
    const wx = -Math.sin(s.twd * DEG) * s.tws;
    const wy = -Math.cos(s.twd * DEG) * s.tws;
    const ax = wx - Math.sin(d.heading * DEG) * d.sog;
    const ay = wy - Math.cos(d.heading * DEG) * d.sog;
    const aws = Math.hypot(ax, ay);
    const awa = aws > 0.01 ? norm180(Math.atan2(-ax, -ay) / DEG - d.heading) : twa;

    const polar = this.polars.get(boat.type);
    const spec = boatSpec(boat.type);
    const polarSpeed = boatSpeed(polar, boat.sail, boat.equipment, twa, s.tws);
    const best = bestSail(polar, boat.equipment, twa, s.tws);
    const sail = sailById(polar, boat.sail);
    const foil = foilEngagement(polar, boat.equipment, twa, s.tws);
    const heel = boat.heel ?? estimateHeel(spec, awa, aws, foil);

    const state: WorldState = {
      time,
      boat: { ...boat, time, lat: d.lat, lon: d.lon, heading: d.heading, sog: d.sog },
      wind: { time, tws: s.tws, twd: s.twd, gust: Math.max(s.gust, s.tws) },
      sea: { time, waveHeight: s.waveHeight, wavePeriod: s.wavePeriod, waveDirection: norm360(s.waveDirection) },
      sky: { time, cloudCover: s.cloudCover, precipitation: s.precipitation, squalls: s.squalls },
      derived: {
        twa,
        aws,
        awa,
        polarSpeed,
        bestSail: best.sail.id,
        bestSpeed: best.speed,
        sailKind: sail?.kind ?? 'jib',
        heel,
        foiling: foil > 0.5 && d.sog > 14,
      },
    };
    return { state, moved };
  }
}

/** Gîte estimée (°, positif = tribord dans l'eau) à partir du vent apparent et du type de bateau. */
function estimateHeel(spec: BoatSpec, awa: number, aws: number, foil: number): number {
  const a = Math.abs(awa);
  if (a < 20) return 0; // voiles qui faseyent
  const lateral = Math.sin(a * DEG) * (a > 120 ? 0.5 : 1);
  const mag = Math.min(spec.maxHeel, aws * lateral * (spec.maxHeel / 30)) * (1 - 0.35 * foil);
  return -Math.sign(awa) * mag;
}
