/**
 * Distance à la côte, d'après le contour des terres de Natural Earth au 1:110 000 000 (domaine public),
 * ramené à 5 000 points environ (public/data/coast.json : anneaux [lon, lat, lon, lat, …]).
 *
 * Précision de l'ordre de 10 à 20 km : assez pour savoir si l'on est « près de terre » (oiseaux côtiers),
 * pas pour naviguer. Les petites îles des routes de course absentes du 1:110 M (Açores, Antilles, Cap-Vert…)
 * sont ajoutées à la main (centre et rayon approximatifs, ISLANDS).
 */

/** Îles absentes du 1:110 M : [lat, lon, rayon (milles)]. */
const ISLANDS: [number, number, number][] = [
  // Manche, Atlantique nord-est
  [48.46, -5.09, 4], [49.93, -6.3, 6], [49.21, -2.13, 7], [49.45, -2.58, 5], [46.3, -2.3, 4], [47.33, -3.18, 5],
  // Açores, Madère, Canaries
  [39.45, -31.2, 6], [38.5, -28.4, 12], [38.72, -27.2, 8], [37.78, -25.5, 15], [36.97, -25.1, 5],
  [32.75, -17.0, 12], [33.07, -16.35, 4],
  [28.27, -16.6, 18], [27.95, -15.6, 14], [29.05, -13.65, 12], [28.4, -14.0, 18], [28.7, -17.85, 10], [28.1, -17.2, 6], [27.75, -18.0, 7],
  // Cap-Vert
  [17.07, -25.17, 10], [16.85, -24.97, 6], [16.75, -22.93, 7], [16.1, -22.8, 10], [15.08, -23.62, 14], [14.93, -24.38, 7],
  // Antilles, Bermudes
  [16.2, -61.55, 22], [14.65, -61.0, 16], [15.42, -61.35, 12], [13.9, -60.97, 10], [13.17, -59.55, 8], [17.07, -61.8, 7],
  [18.0, -63.0, 8], [12.12, -61.67, 8], [13.25, -61.2, 8], [11.23, -60.7, 10], [32.32, -64.75, 6],
  // Méditerranée
  [39.6, 2.95, 30], [39.95, 4.1, 12], [38.98, 1.43, 12],
  // Atlantique sud
  [-3.85, -32.42, 4], [-15.95, -5.7, 6], [-7.95, -14.37, 5], [-37.1, -12.3, 5], [-40.3, -9.9, 4],
  // Océan Indien et Pacifique sud
  [-46.4, 51.8, 15], [-53.1, 73.5, 10], [-46.9, 37.7, 8], [-37.8, 77.55, 5], [-21.1, 55.5, 20], [-20.25, 57.55, 18],
  [-44.0, -176.5, 20], [-0.6, -90.5, 60], [-9.4, -140, 40], [-17.65, -149.4, 20],
];

interface Ring {
  pts: Float32Array;
  minLon: number;
  maxLon: number;
  minLat: number;
  maxLat: number;
}

export interface CoastInfo {
  /** Distance à la côte la plus proche (milles nautiques). */
  distanceNm: number;
  /** Le point est-il à terre ? */
  onLand: boolean;
}

const NM_PER_DEG = 60;

export class Coast {
  private rings: Ring[] = [];
  private last: { lat: number; lon: number; info: CoastInfo } | null = null;
  loaded = false;

  async load(url: string) {
    try {
      const r = await fetch(url);
      if (!r.ok) throw new Error(`${r.status}`);
      const j = (await r.json()) as { rings: number[][] };
      this.rings = j.rings.map((a) => {
        const pts = Float32Array.from(a);
        let minLon = Infinity, maxLon = -Infinity, minLat = Infinity, maxLat = -Infinity;
        for (let i = 0; i < pts.length; i += 2) {
          minLon = Math.min(minLon, pts[i]);
          maxLon = Math.max(maxLon, pts[i]);
          minLat = Math.min(minLat, pts[i + 1]);
          maxLat = Math.max(maxLat, pts[i + 1]);
        }
        return { pts, minLon, maxLon, minLat, maxLat };
      });
      this.loaded = true;
      this.last = null;
    } catch (e) {
      console.warn('Tracé des côtes indisponible : la faune côtière est ignorée', e);
    }
  }

  /** Distance à la côte et terre / mer. Recalculée seulement si le point a bougé de plus de 200 m. */
  query(lat: number, lon: number): CoastInfo {
    if (!this.loaded) return { distanceNm: Infinity, onLand: false };
    const l = this.last;
    if (l && Math.abs(l.lat - lat) < 0.002 && Math.abs(lonDelta(l.lon, lon)) < 0.002 / Math.max(0.2, Math.cos(lat * (Math.PI / 180)))) return l.info;
    let distanceNm = this.distance(lat, lon);
    for (const [la, lo, rad] of ISLANDS) {
      const dx = lonDelta(lon, lo) * Math.cos(lat * (Math.PI / 180)) * NM_PER_DEG;
      const dy = (la - lat) * NM_PER_DEG;
      distanceNm = Math.min(distanceNm, Math.max(0, Math.hypot(dx, dy) - rad));
    }
    const info = { distanceNm, onLand: this.inside(lat, lon) };
    this.last = { lat, lon, info };
    return info;
  }

  private distance(lat: number, lon: number): number {
    const k = Math.cos(lat * (Math.PI / 180));
    let best = Infinity;
    for (const r of this.rings) {
      // Borne inférieure par la boîte englobante (en latitude seulement, la longitude boucle).
      const dLat = lat < r.minLat ? r.minLat - lat : lat > r.maxLat ? lat - r.maxLat : 0;
      if (dLat * NM_PER_DEG > best) continue;
      const p = r.pts;
      // Plan tangent local (milles) autour du point.
      let ax = lonDelta(lon, p[0]) * k * NM_PER_DEG;
      let ay = (p[1] - lat) * NM_PER_DEG;
      for (let i = 2; i < p.length; i += 2) {
        const bx = lonDelta(lon, p[i]) * k * NM_PER_DEG;
        const by = (p[i + 1] - lat) * NM_PER_DEG;
        // Segment à cheval sur le méridien opposé : il traverserait tout le plan, et il est loin de toute façon.
        if (Math.abs(bx - ax) < 180 * k * NM_PER_DEG) best = Math.min(best, segDist(ax, ay, bx, by));
        ax = bx;
        ay = by;
      }
    }
    return best;
  }

  /** Pair-impair sur tous les anneaux (les terres du 1:110 M n'ont pas de trous gênants). */
  private inside(lat: number, lon: number): boolean {
    let c = false;
    for (const r of this.rings) {
      if (lat < r.minLat || lat > r.maxLat) continue;
      const p = r.pts;
      for (let i = 0, j = p.length - 2; i < p.length; j = i, i += 2) {
        const yi = p[i + 1], yj = p[j + 1];
        // Test plan en longitudes brutes : Natural Earth coupe ses polygones à l'antiméridien, aucun
        // bord ne le traverse. Rayon vers l'est jusqu'à +180° : on compte les bords franchis.
        if (yi > lat !== yj > lat) {
          const x = p[i] + ((lat - yi) / (yj - yi)) * (p[j] - p[i]);
          if (x > lon) c = !c;
        }
      }
    }
    return c;
  }
}

/** b - a en longitude, ramené à [-180, 180]. */
function lonDelta(a: number, b: number): number {
  let d = b - a;
  if (d > 180) d -= 360;
  else if (d < -180) d += 360;
  return d;
}

/** Distance de l'origine au segment [a, b]. */
function segDist(ax: number, ay: number, bx: number, by: number): number {
  const dx = bx - ax;
  const dy = by - ay;
  const l2 = dx * dx + dy * dy;
  const t = l2 > 0 ? Math.max(0, Math.min(1, -(ax * dx + ay * dy) / l2)) : 0;
  return Math.hypot(ax + t * dx, ay + t * dy);
}
