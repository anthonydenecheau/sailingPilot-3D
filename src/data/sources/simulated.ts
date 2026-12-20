import type { DataSource, SourceUpdate } from './source';
import type { BoatType, Equipment } from '../types';
import { bestSail, boatSpeed } from '../polar';
import type { PolarRegistry } from '../polar-registry';
import { boatSpec } from '../boats';
import { destination, norm180, norm360 } from '../geo';

/**
 * Source SIMULÉE : imite des API (course + météo) pour développer sans réseau.
 * Elle publie des mises à jour espacées (comme une vraie API) ; le DataHub s'occupe
 * de lisser et d'extrapoler entre deux mises à jour.
 * Tous les réglages sont modifiables à chaud depuis le panneau « Simulation ».
 */
export interface SimSettings {
  boatType: BoatType;
  /** Accélération du temps (1 = temps réel). */
  timeScale: number;
  /** Intervalle entre deux publications (ms réelles). */
  publishMs: number;
  tws: number;
  twd: number;
  /** Variation aléatoire du vent (0 = vent stable). */
  windVariability: number;
  /** Rafales : écart des risées au vent moyen (0,25 = +25 %). */
  gustiness: number;
  waveHeight: number;
  wavePeriod: number;
  /** Direction des vagues ; null = alignée sur le vent. */
  waveDirection: number | null;
  cloudCover: number;
  /** Pluie au bateau (mm/h). */
  precipitation: number;
  /** Activité orageuse : grains alentour (0 à 1). */
  squalls: number;
  /** Pilote : 'twa' = garde un angle au vent, 'heading' = garde un cap. */
  pilot: 'twa' | 'heading';
  targetTwa: number;
  targetHeading: number;
  /** Voile : 'auto' = meilleure voile de la polaire, sinon id de voile. */
  sail: string;
  equipment: Equipment;
  /** Joueur et thème (« auto » = thème du joueur). */
  player: string;
  skin: string;
}

export class SimulatedSource implements DataSource {
  readonly name = 'Simulation';
  readonly settings: SimSettings = {
    boatType: 'imoca',
    timeScale: 1,
    publishMs: 2000,
    tws: 18,
    twd: 45,
    windVariability: 0.3,
    gustiness: 0.25,
    waveHeight: 1.8,
    wavePeriod: 7,
    waveDirection: null,
    cloudCover: 0.45,
    precipitation: 0,
    squalls: 0,
    pilot: 'twa',
    targetTwa: -120,
    targetHeading: 180,
    sail: 'auto',
    equipment: { foils: true, hull: true },
    player: '',
    skin: 'auto',
  };

  private simTime: number;
  private lat = 46.47;
  private lon = -1.83;
  private heading = 0;
  private windNoise = { speed: 0, dir: 0 };
  private timer: number | undefined;
  private lastReal = 0;

  constructor(private polars: PolarRegistry, startTime: Date = new Date()) {
    this.simTime = startTime.getTime();
    this.heading = norm360(this.settings.twd - this.settings.targetTwa);
  }

  /** Recale l'horloge simulée (ex. depuis le panneau). */
  setTime(date: Date) {
    this.simTime = date.getTime();
  }

  get time(): Date {
    return new Date(this.simTime);
  }

  start(push: (u: SourceUpdate) => void) {
    this.lastReal = performance.now();
    const tick = () => {
      push(this.step());
      this.timer = window.setTimeout(tick, this.settings.publishMs);
    };
    tick();
  }

  stop() {
    window.clearTimeout(this.timer);
  }

  private step(): SourceUpdate {
    const s = this.settings;
    const now = performance.now();
    const dtSim = ((now - this.lastReal) / 1000) * s.timeScale;
    this.lastReal = now;

    // Vent : marche aléatoire amortie autour des consignes.
    const k = Math.min(1, dtSim / 600);
    this.windNoise.speed += (Math.random() - 0.5) * 2 * s.windVariability * Math.sqrt(Math.max(dtSim, 1)) * 0.3 - this.windNoise.speed * k;
    this.windNoise.dir += (Math.random() - 0.5) * 2 * s.windVariability * Math.sqrt(Math.max(dtSim, 1)) * 1.2 - this.windNoise.dir * k;
    const tws = Math.max(0, s.tws + this.windNoise.speed);
    const twd = norm360(s.twd + this.windNoise.dir);

    // Pilote.
    const wanted = s.pilot === 'twa' ? norm360(twd - s.targetTwa) : s.targetHeading;
    const maxTurn = 6 * Math.max(dtSim, 0.001); // °/s
    const delta = norm180(wanted - this.heading);
    this.heading = norm360(this.heading + Math.max(-maxTurn, Math.min(maxTurn, delta)));

    // Vitesse issue de la polaire.
    const twa = norm180(twd - this.heading);
    const polar = this.polars.get(s.boatType);
    // Un bateau sans foils (Class40) ne peut pas les activer.
    const equipment = { ...s.equipment, foils: s.equipment.foils && boatSpec(s.boatType).foils };
    const sail = s.sail === 'auto' || !polar.sails.some((x) => x.id === s.sail) ? bestSail(polar, equipment, twa, tws).sail.id : s.sail;
    const sog = boatSpeed(polar, sail, equipment, twa, tws);

    // Avance.
    [this.lat, this.lon] = destination(this.lat, this.lon, this.heading, sog * (1852 / 3600) * dtSim);
    this.simTime += dtSim * 1000;
    const time = new Date(this.simTime);

    return {
      boat: { time, type: s.boatType, lat: this.lat, lon: this.lon, heading: this.heading, sog, sail, equipment, player: s.player || undefined, skin: s.skin },
      // Les grains apportent des rafales nettement plus fortes.
      wind: { time, tws, twd, gust: tws * (1 + s.gustiness) + s.squalls * 12 },
      sea: { time, waveHeight: s.waveHeight, wavePeriod: s.wavePeriod, waveDirection: s.waveDirection ?? twd },
      sky: { time, cloudCover: s.cloudCover, precipitation: s.precipitation, squalls: s.squalls },
    };
  }
}
