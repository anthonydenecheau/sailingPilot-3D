/**
 * Étoiles et constellations réelles.
 *
 * Catalogue (public/data/etoiles.json, construit par assets-sources/etoiles/construire.py) : étoiles visibles
 * à l'œil nu du Yale Bright Star Catalogue, en coordonnées équatoriales J2000, et tracé des 88 constellations.
 * `equatorialToScene` donne leur orientation dans la scène d'après la date, l'heure et la position du bateau.
 * Précision de l'ordre de 0,1° (nutation, aberration et mouvements propres négligés ; pas de réfraction).
 */
export interface Constellation {
  id: string;
  nom: string;
  /** Tracé : paires d'indices d'étoiles (début, fin de chaque trait). */
  traits: number[];
  /** Étoiles du tracé, sans doublon. */
  stars: number[];
  /** Direction du milieu de la figure (J2000). */
  center: [number, number, number];
}

export interface StarCatalogue {
  count: number;
  /** Directions unitaires J2000 (x vers le point vernal, z vers le pôle nord). */
  dirs: Float32Array;
  mag: Float32Array;
  /** Indice de couleur B-V : bleu < 0, blanc ~0,3, jaune ~0,7, orange > 1. */
  bv: Float32Array;
  constellations: Constellation[];
}

export interface VisibleConstellation {
  id: string;
  nom: string;
  /** Hauteur et azimut du milieu de la figure (°). */
  altitude: number;
  azimuth: number;
  /** Une partie de la figure est sous l'horizon. */
  partial: boolean;
}

const DEG = Math.PI / 180;

export async function loadStars(url: string): Promise<StarCatalogue> {
  const r = await fetch(url);
  if (!r.ok) throw new Error(`${url} : ${r.status}`);
  const j = (await r.json()) as { etoiles: number[]; constellations: { id: string; nom: string; traits: number[] }[] };
  const count = j.etoiles.length / 4;
  const dirs = new Float32Array(count * 3);
  const mag = new Float32Array(count);
  const bv = new Float32Array(count);
  for (let i = 0; i < count; i++) {
    const ra = j.etoiles[i * 4] * DEG;
    const de = j.etoiles[i * 4 + 1] * DEG;
    dirs.set([Math.cos(de) * Math.cos(ra), Math.cos(de) * Math.sin(ra), Math.sin(de)], i * 3);
    mag[i] = j.etoiles[i * 4 + 2];
    bv[i] = j.etoiles[i * 4 + 3];
  }
  const constellations = j.constellations.map((c) => {
    const stars = [...new Set(c.traits)];
    const m = [0, 1, 2].map((k) => stars.reduce((s, i) => s + dirs[i * 3 + k], 0));
    const n = Math.hypot(...m);
    return { ...c, stars, center: m.map((x) => x / n) as [number, number, number] };
  });
  return { count, dirs, mag, bv, constellations };
}

/** Temps sidéral moyen de Greenwich (radians). */
export function gmst(jd: number): number {
  const d = jd - 2451545;
  const t = d / 36525;
  return (((280.46061837 + 360.98564736629 * d + 0.000387933 * t * t) % 360) + 360) % 360 * DEG;
}

/**
 * Matrice 3×3 (lignes, 9 valeurs) : direction équatoriale J2000 → repère de la scène (X = Est, Y = haut, -Z = Nord),
 * pour un observateur en (lat, lon). Précession des équinoxes comprise (0,36° depuis l'an 2000).
 */
export function equatorialToScene(date: Date, lat: number, lon: number): number[] {
  const jd = date.getTime() / 86400000 + 2440587.5;
  const T = (jd - 2451545) / 36525;
  const sec = DEG / 3600;
  const zeta = (2306.2181 * T + 0.30188 * T * T) * sec;
  const z = (2306.2181 * T + 1.09468 * T * T) * sec;
  const th = (2004.3109 * T - 0.42665 * T * T) * sec;
  const L = gmst(jd) + lon * DEG - z; // angle horaire local, corrigé de la précession
  const phi = lat * DEG;
  const col = (x: number, y: number, w: number) => {
    const x1 = x * Math.cos(zeta) - y * Math.sin(zeta);
    const a = x * Math.sin(zeta) + y * Math.cos(zeta);
    const b = Math.cos(th) * x1 - Math.sin(th) * w;
    const c = Math.sin(th) * x1 + Math.cos(th) * w;
    const south = Math.cos(L) * b + Math.sin(L) * a; // vers le méridien
    const east = -Math.sin(L) * b + Math.cos(L) * a;
    const up = Math.cos(phi) * south + Math.sin(phi) * c;
    const north = -Math.sin(phi) * south + Math.cos(phi) * c;
    return [east, up, -north];
  };
  const X = col(1, 0, 0);
  const Y = col(0, 1, 0);
  const Z = col(0, 0, 1);
  return [X[0], Y[0], Z[0], X[1], Y[1], Z[1], X[2], Y[2], Z[2]];
}

/** Constellations dont au moins la moitié des étoiles du tracé sont au-dessus de l'horizon, par ordre alphabétique. */
export function visibleConstellations(cat: StarCatalogue, m: number[]): VisibleConstellation[] {
  const up = (x: number, y: number, z: number) => m[3] * x + m[4] * y + m[5] * z;
  const out: VisibleConstellation[] = [];
  for (const c of cat.constellations) {
    const above = c.stars.filter((i) => up(cat.dirs[i * 3], cat.dirs[i * 3 + 1], cat.dirs[i * 3 + 2]) > 0).length;
    if (above * 2 < c.stars.length) continue;
    const [x, y, z] = c.center;
    const east = m[0] * x + m[1] * y + m[2] * z;
    const north = -(m[6] * x + m[7] * y + m[8] * z);
    out.push({
      id: c.id,
      nom: c.nom,
      altitude: Math.asin(up(x, y, z)) / DEG,
      azimuth: (Math.atan2(east, north) / DEG + 360) % 360,
      partial: above < c.stars.length,
    });
  }
  return out.sort((a, b) => a.nom.localeCompare(b.nom, 'fr'));
}

/**
 * Magnitude de l'étoile la plus faible visible à l'œil nu : aucune de jour, ~1 au crépuscule civil,
 * ~6 en pleine nuit ; la lune haute et pleine en efface une partie.
 */
export function limitingMagnitude(sunAltitude: number, moonAltitude: number, moonIllumination: number): number {
  const K = [[-18, 6.3], [-15, 5.6], [-12, 4.4], [-9, 2.8], [-6, 0.8], [-3, -2.5]];
  let lim = sunAltitude <= K[0][0] ? K[0][1] : -10;
  for (let i = 1; i < K.length; i++) {
    const [a0, v0] = K[i - 1];
    const [a1, v1] = K[i];
    if (sunAltitude > a0 && sunAltitude <= a1) lim = v0 + ((v1 - v0) * (sunAltitude - a0)) / (a1 - a0);
  }
  return lim - 1.6 * moonIllumination * Math.min(1, Math.max(0, (moonAltitude + 2) / 20));
}
