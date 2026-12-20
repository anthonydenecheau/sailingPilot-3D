import * as THREE from 'three';

/**
 * Volume intérieur des coques, pour que la mer ne traverse pas le cockpit ni l'abri.
 *
 * La mer est une surface continue : rien ne l'arrête à la coque. Quand une vague dépasse le plancher,
 * elle apparaîtrait à l'intérieur. On relève donc la coque vue du dessus (repère bateau, case de 5 cm) :
 * pour chaque case, le bas et le haut de la coque. Le shader de la mer efface l'eau comprise entre les deux.
 * Une vague plus haute que le pont reste visible par-dessus. Dans un creux ouvert (cockpit entre ses
 * hiloires), l'eau est effacée quelle que soit sa hauteur : sinon elle flotterait au-dessus du plancher.
 */
export interface HullVolume {
  /** R : bas, G : haut (m, repère bateau) ; hors de la coque, bas > haut. */
  tex: THREE.DataTexture;
  /** Coin (x, z) et taille (x, z) de la carte, en repère bateau (m). */
  rect: THREE.Vector4;
}

const CELL = 0.05;
/** Pièces plus étroites (chandeliers, filières, câbles) ignorées : 2 × ce rayon, en cases. */
const THIN = 1;
/** Creux d'au moins 15 cm entre deux bords plus hauts = cockpit. */
const WELL_DEPTH = 0.15;
/** Le fond doit être bas : les bras des trimarans, plus hauts, ne sont pas des cockpits. */
const WELL_BOTTOM = 1.2;
/** Épaisseur au-dessus du bas de l'abri où la surface est encore le plancher (m). */
const FLOOR = 0.35;
const OPEN = 99;

/** @param dry abri et cockpit (repère bateau) : plancher toujours au sec, même sans hiloires (Ocean Fifty) */
export function hullVolume(geos: THREE.BufferGeometry[], dry?: THREE.Box3): HullVolume | null {
  const box = new THREE.Box3();
  for (const g of geos) box.union((g.computeBoundingBox(), g.boundingBox!));
  if (box.isEmpty()) return null;
  const x0 = box.min.x - CELL * 2;
  const z0 = box.min.z - CELL * 2;
  const nx = Math.ceil((box.max.x - x0) / CELL) + 2;
  const nz = Math.ceil((box.max.z - z0) / CELL) + 2;
  const bottom = new Float32Array(nx * nz).fill(OPEN);
  const top = new Float32Array(nx * nz).fill(-OPEN);

  // Relevé : chaque triangle, projeté vers le bas, sur le centre des cases.
  for (const g of geos) {
    const p = g.attributes.position;
    const count = g.index ? g.index.count : p.count;
    const at = (i: number) => (g.index ? g.index.getX(i) : i);
    for (let t = 0; t < count; t += 3) {
      const a = at(t);
      const b = at(t + 1);
      const c = at(t + 2);
      const ax = (p.getX(a) - x0) / CELL - 0.5, az = (p.getZ(a) - z0) / CELL - 0.5;
      const bx = (p.getX(b) - x0) / CELL - 0.5, bz = (p.getZ(b) - z0) / CELL - 0.5;
      const cx = (p.getX(c) - x0) / CELL - 0.5, cz = (p.getZ(c) - z0) / CELL - 0.5;
      const det = (bz - cz) * (ax - cx) + (cx - bx) * (az - cz);
      if (Math.abs(det) < 1e-9) continue;
      const i1 = Math.floor(Math.max(ax, bx, cx));
      const j1 = Math.floor(Math.max(az, bz, cz));
      for (let j = Math.ceil(Math.min(az, bz, cz)); j <= j1; j++) {
        for (let i = Math.ceil(Math.min(ax, bx, cx)); i <= i1; i++) {
          const u = ((bz - cz) * (i - cx) + (cx - bx) * (j - cz)) / det;
          const v = ((cz - az) * (i - cx) + (ax - cx) * (j - cz)) / det;
          if (u < -1e-4 || v < -1e-4 || u + v > 1.0001) continue;
          const y = u * p.getY(a) + v * p.getY(b) + (1 - u - v) * p.getY(c);
          const k = j * nx + i;
          if (y < bottom[k]) bottom[k] = y;
          if (y > top[k]) top[k] = y;
        }
      }
    }
  }

  // Dessus sans les pièces fines (ouverture morphologique), pour ne pas prendre une filière pour un pavois.
  const smooth = spread(spread(top, nx, nz, Math.min), nx, nz, Math.max);

  const data = new Float32Array(nx * nz * 2);
  const left = new Float32Array(nx);
  for (let j = 0; j < nz; j++) {
    const row = j * nx;
    let m = -OPEN;
    for (let i = 0; i < nx; i++) left[i] = m = top[row + i] === -OPEN ? -OPEN : Math.max(m, smooth[row + i]);
    m = -OPEN;
    for (let i = nx - 1; i >= 0; i--) {
      const k = row + i;
      m = top[k] === -OPEN ? -OPEN : Math.max(m, smooth[k]);
      const x = x0 + (i + 0.5) * CELL;
      const z = z0 + (j + 0.5) * CELL;
      const floor = !!dry && x > dry.min.x && x < dry.max.x && z > dry.min.z && z < dry.max.z && smooth[k] < dry.min.y + FLOOR;
      const well = bottom[k] < WELL_BOTTOM && (floor || Math.min(left[i], m) > smooth[k] + WELL_DEPTH);
      data[k * 2] = bottom[k];
      data[k * 2 + 1] = well ? OPEN : smooth[k];
    }
  }
  const half = Uint16Array.from(data, (v) => THREE.DataUtils.toHalfFloat(v));
  const tex = new THREE.DataTexture(half, nx, nz, THREE.RGFormat, THREE.HalfFloatType);
  tex.minFilter = tex.magFilter = THREE.LinearFilter;
  tex.needsUpdate = true;
  return { tex, rect: new THREE.Vector4(x0, z0, nx * CELL, nz * CELL) };
}

/** Minimum ou maximum sur un carré de côté 2 × THIN + 1 cases. */
function spread(src: Float32Array, nx: number, nz: number, op: (a: number, b: number) => number): Float32Array {
  let from = src;
  for (const [dx, dz] of [[1, 0], [0, 1]]) {
    const out = new Float32Array(from.length);
    for (let j = 0; j < nz; j++) {
      for (let i = 0; i < nx; i++) {
        let m = from[j * nx + i];
        for (let d = -THIN; d <= THIN; d++) {
          const x = i + d * dx;
          const z = j + d * dz;
          if (x >= 0 && x < nx && z >= 0 && z < nz) m = op(m, from[z * nx + x]);
        }
        out[j * nx + i] = m;
      }
    }
    from = out;
  }
  return from;
}
