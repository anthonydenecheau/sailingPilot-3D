import SunCalc from 'suncalc';
import { moonView } from './moon';

/**
 * Position du soleil et de la lune, phase et taille de la lune, à partir de la position et de l'heure UTC.
 * Soleil et nom de la phase : suncalc ; lune vue du bateau : moon.ts.
 * Les directions sont renvoyées dans le repère de la scène : X = Est, Y = haut, -Z = Nord.
 */
export interface CelestialBody {
  /** Hauteur au-dessus de l'horizon (°). */
  altitude: number;
  /** Azimut (°, 0 = Nord, sens horaire). */
  azimuth: number;
  /** Vecteur unitaire vers l'astre, repère scène. */
  dir: [number, number, number];
}

export interface MoonInfo extends CelestialBody {
  /** Fraction éclairée (0..1). */
  illumination: number;
  /** Phase (0 = nouvelle lune, 0.25 = premier quartier, 0.5 = pleine lune, 0.75 = dernier quartier). */
  phase: number;
  phaseName: string;
  /** Rayon apparent (radians) : de 0,24 à 0,28° selon la distance de la lune. */
  radius: number;
}

export interface AstroState {
  sun: CelestialBody;
  moon: MoonInfo;
  /** 0 = nuit noire, 1 = plein jour (transition sur le crépuscule). */
  daylight: number;
  /** Heure locale solaire approximative (h décimales), pratique pour l'affichage. */
  solarHour: number;
}

const DEG = Math.PI / 180;

function body(altRad: number, azSuncalc: number): CelestialBody {
  // suncalc : azimut mesuré depuis le Sud, positif vers l'Ouest → on le ramène au Nord, sens horaire.
  const az = azSuncalc + Math.PI;
  const c = Math.cos(altRad);
  return {
    altitude: altRad / DEG,
    azimuth: ((az / DEG) % 360 + 360) % 360,
    dir: [Math.sin(az) * c, Math.sin(altRad), -Math.cos(az) * c],
  };
}

function phaseName(p: number): string {
  if (p < 0.03 || p > 0.97) return 'Nouvelle lune';
  if (p < 0.22) return 'Premier croissant';
  if (p < 0.28) return 'Premier quartier';
  if (p < 0.47) return 'Gibbeuse croissante';
  if (p < 0.53) return 'Pleine lune';
  if (p < 0.72) return 'Gibbeuse décroissante';
  if (p < 0.78) return 'Dernier quartier';
  return 'Dernier croissant';
}

export function computeAstro(date: Date, lat: number, lon: number): AstroState {
  const s = SunCalc.getPosition(date, lat, lon);
  const m = moonView(date, lat, lon);
  const ill = SunCalc.getMoonIllumination(date);
  const sun = body(s.altitude, s.azimuth);
  // Part éclairée vue du bateau : angle entre le soleil et la lune.
  const illumination = (1 - m.trueDir.reduce((a, v, i) => a + v * sun.dir[i], 0)) / 2;
  // Jour complet au-dessus de +6°, nuit sous -12° (fin du crépuscule nautique).
  const daylight = Math.min(1, Math.max(0, (sun.altitude + 12) / 18));
  const utcH = date.getUTCHours() + date.getUTCMinutes() / 60 + date.getUTCSeconds() / 3600;
  const solarHour = (((utcH + lon / 15) % 24) + 24) % 24;
  return {
    sun,
    moon: {
      ...body(m.altitude * DEG, m.azimuth * DEG - Math.PI),
      illumination,
      phase: ill.phase,
      phaseName: phaseName(ill.phase),
      radius: m.radius,
    },
    daylight,
    solarHour,
  };
}
