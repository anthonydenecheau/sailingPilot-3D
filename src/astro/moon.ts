import { gmst } from './stars';

/**
 * Lune vue depuis le bateau : direction, distance, taille apparente.
 *
 * Théorie tronquée de Meeus (Astronomical Algorithms, ch. 47), puis passage du centre de la Terre à
 * l'observateur : la lune est si proche que ce décalage (parallaxe) atteint 1° près de l'horizon.
 */

const DEG = Math.PI / 180;
/** Rayons (km). */
const MOON_KM = 1737.4;
const EARTH_KM = 6378.14;
/** Écart entre le temps des éphémérides et UTC (s), à peu près constant dans les années 2020. */
const DELTA_T = 69;

/** Termes périodiques : multiples de D, M, M', F ; longitude (1e-6 °) et distance (1e-3 km). */
const LR = [
  [0, 0, 1, 0, 6288774, -20905355], [2, 0, -1, 0, 1274027, -3699111], [2, 0, 0, 0, 658314, -2955968],
  [0, 0, 2, 0, 213618, -569925], [0, 1, 0, 0, -185116, 48888], [0, 0, 0, 2, -114332, -3149],
  [2, 0, -2, 0, 58793, 246158], [2, -1, -1, 0, 57066, -152138], [2, 0, 1, 0, 53322, -170733],
  [2, -1, 0, 0, 45758, -204586], [0, 1, -1, 0, -40923, -129620], [1, 0, 0, 0, -34720, 108743],
  [0, 1, 1, 0, -30383, 104755], [2, 0, 0, -2, 15327, 10321], [0, 0, 1, 2, -12528, 0],
  [0, 0, 1, -2, 10980, 79661], [4, 0, -1, 0, 10675, -34782], [0, 0, 3, 0, 10034, -23210],
  [4, 0, -2, 0, 8548, -21636], [2, 1, -1, 0, -7888, 24208], [2, 1, 0, 0, -6766, 30824],
  [1, 0, -1, 0, -5163, -8379], [1, 1, 0, 0, 4987, -16675], [2, -1, 1, 0, 4036, -12831],
  [2, 0, 2, 0, 3994, -10445], [4, 0, 0, 0, 3861, -11650], [2, 0, -3, 0, 3665, 14403],
];
/** Termes périodiques de la latitude (1e-6 °). */
const B = [
  [0, 0, 0, 1, 5128122], [0, 0, 1, 1, 280602], [0, 0, 1, -1, 277693], [2, 0, 0, -1, 173237],
  [2, 0, -1, 1, 55413], [2, 0, -1, -1, 46271], [2, 0, 0, 1, 32573], [0, 0, 2, 1, 17198],
  [2, 0, 1, -1, 9266], [0, 0, 2, -1, 8822], [2, -1, 0, -1, 8216], [2, 0, -2, -1, 4324], [2, 0, 1, 1, 4200],
];

export interface MoonView {
  /** Direction vraie, sans réfraction, repère scène (X = Est, Y = haut, -Z = Nord). */
  trueDir: [number, number, number];
  /** Hauteur apparente (°), relevée par la réfraction de l'air. */
  altitude: number;
  /** Azimut (°, 0 = Nord, sens horaire). */
  azimuth: number;
  /** Distance au bateau (km). */
  distance: number;
  /** Rayon apparent (radians). */
  radius: number;
}

/** Réfraction (°) pour une hauteur vraie (°) : 0,5° à l'horizon (Sæmundsson). */
function refraction(h: number): number {
  return h < -1 ? 0 : 1.02 / Math.tan((h + 10.3 / (h + 5.11)) * DEG) / 60;
}

export function moonView(date: Date, lat: number, lon: number): MoonView {
  const jd = date.getTime() / 86400000 + 2440587.5;
  const T = (jd + DELTA_T / 86400 - 2451545) / 36525;
  const D = (297.8501921 + 445267.1114034 * T) * DEG;
  const M = (357.5291092 + 35999.0502909 * T) * DEG;
  const Mp = (134.9633964 + 477198.8675055 * T) * DEG;
  const F = (93.272095 + 483202.0175233 * T) * DEG;
  const E = 1 - 0.002516 * T; // excentricité décroissante de l'orbite terrestre
  let l = 0;
  let r = 0;
  let b = 0;
  for (const [d, m, p, f, cl, cr] of LR) {
    const a = d * D + m * M + p * Mp + f * F;
    const e = E ** Math.abs(m);
    l += cl * e * Math.sin(a);
    r += cr * e * Math.cos(a);
  }
  for (const [d, m, p, f, cb] of B) b += cb * E ** Math.abs(m) * Math.sin(d * D + m * M + p * Mp + f * F);
  const lambda = (218.3164477 + 481267.88123421 * T + l / 1e6) * DEG;
  const beta = (b / 1e6) * DEG;
  const dist = 385000.56 + r / 1e3;

  // Écliptique → équatorial de la date, en km depuis le centre de la Terre.
  const eps = (23.4392911 - 0.0130042 * T) * DEG;
  const x = dist * Math.cos(beta) * Math.cos(lambda);
  const yE = dist * Math.cos(beta) * Math.sin(lambda);
  const zE = dist * Math.sin(beta);
  const y = yE * Math.cos(eps) - zE * Math.sin(eps);
  const z = yE * Math.sin(eps) + zE * Math.cos(eps);

  // Repère tourné vers le méridien du bateau, dont on retranche la position (Terre aplatie de 1/298).
  const th = gmst(jd) + lon * DEG;
  const phi = lat * DEG;
  const n = 1 / Math.sqrt(1 - 0.00669438 * Math.sin(phi) ** 2);
  const mx = Math.cos(th) * x + Math.sin(th) * y - EARTH_KM * n * Math.cos(phi);
  const east = -Math.sin(th) * x + Math.cos(th) * y;
  const mz = z - EARTH_KM * n * (1 - 0.00669438) * Math.sin(phi);
  const up = Math.cos(phi) * mx + Math.sin(phi) * mz;
  const north = -Math.sin(phi) * mx + Math.cos(phi) * mz;
  const distance = Math.hypot(east, up, north);
  const h = Math.asin(up / distance) / DEG;
  return {
    trueDir: [east / distance, up / distance, -north / distance],
    altitude: h + refraction(h),
    azimuth: (Math.atan2(east, north) / DEG + 360) % 360,
    distance,
    radius: Math.asin(MOON_KM / distance),
  };
}
