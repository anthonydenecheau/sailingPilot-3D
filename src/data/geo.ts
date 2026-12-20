/** Petits utilitaires géographiques et angulaires. */

export const DEG = Math.PI / 180;
export const KNOT = 1852 / 3600; // m/s
const EARTH_R = 6371000;

/** Ramène un angle dans [0, 360). */
export const norm360 = (a: number) => ((a % 360) + 360) % 360;
/** Ramène un angle dans (-180, 180]. */
export const norm180 = (a: number) => {
  const x = norm360(a);
  return x > 180 ? x - 360 : x;
};

/** Interpolation d'angle par le plus court chemin. */
export const lerpAngle = (a: number, b: number, t: number) => norm360(a + norm180(b - a) * t);

/** Déplace un point de `distM` mètres au cap `bearing`. */
export function destination(lat: number, lon: number, bearing: number, distM: number): [number, number] {
  const d = distM / EARTH_R;
  const b = bearing * DEG;
  const p1 = lat * DEG;
  const l1 = lon * DEG;
  const p2 = Math.asin(Math.sin(p1) * Math.cos(d) + Math.cos(p1) * Math.sin(d) * Math.cos(b));
  const l2 = l1 + Math.atan2(Math.sin(b) * Math.sin(d) * Math.cos(p1), Math.cos(d) - Math.sin(p1) * Math.sin(p2));
  return [p2 / DEG, norm180(l2 / DEG)];
}

/** Déplacement local (est, nord) en mètres entre deux points proches. */
export function localOffset(lat0: number, lon0: number, lat1: number, lon1: number): [number, number] {
  const north = (lat1 - lat0) * DEG * EARTH_R;
  const east = norm180(lon1 - lon0) * DEG * EARTH_R * Math.cos(((lat0 + lat1) / 2) * DEG);
  return [east, north];
}

export function formatLatLon(lat: number, lon: number): string {
  const f = (v: number, pos: string, neg: string) => {
    const a = Math.abs(v);
    const d = Math.floor(a);
    const m = (a - d) * 60;
    return `${d}°${m.toFixed(2).padStart(5, '0')}'${v >= 0 ? pos : neg}`;
  };
  return `${f(lat, 'N', 'S')} ${f(lon, 'E', 'W')}`;
}
