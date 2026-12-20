import * as THREE from 'three';

/**
 * Texture de bruit 3D périodique pour les nuages (technique « Perlin-Worley »).
 *
 *  R : Perlin-Worley basse fréquence → silhouette des nuages (bourgeonnements arrondis)
 *  G, B, A : Worley de fréquences 8, 16, 32 → érosion des bords, détail fin
 *
 * Toutes les fréquences sont des diviseurs de la taille de la tuile : la texture se répète
 * sans couture dans les trois directions.
 */

function rng(seed: number) {
  let s = seed >>> 0;
  return () => {
    s = (s + 0x6d2b79f5) >>> 0;
    let t = s;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** Points caractéristiques d'un bruit de Worley périodique à `f` cellules par côté. */
function worleyPoints(f: number, rand: () => number): Float32Array {
  const pts = new Float32Array(f * f * f * 3);
  for (let i = 0; i < pts.length; i++) pts[i] = rand();
  return pts;
}

/** Worley inversé (1 au centre des cellules), périodique. x, y, z dans [0, 1). */
function worley(pts: Float32Array, f: number, x: number, y: number, z: number): number {
  const px = x * f, py = y * f, pz = z * f;
  const cx = Math.floor(px), cy = Math.floor(py), cz = Math.floor(pz);
  let best = 9;
  for (let dz = -1; dz <= 1; dz++) {
    for (let dy = -1; dy <= 1; dy++) {
      for (let dx = -1; dx <= 1; dx++) {
        const ix = cx + dx, iy = cy + dy, iz = cz + dz;
        const wx = ((ix % f) + f) % f, wy = ((iy % f) + f) % f, wz = ((iz % f) + f) % f;
        const k = ((wz * f + wy) * f + wx) * 3;
        const ox = ix + pts[k] - px, oy = iy + pts[k + 1] - py, oz = iz + pts[k + 2] - pz;
        const d = ox * ox + oy * oy + oz * oz;
        if (d < best) best = d;
      }
    }
  }
  return 1 - Math.min(1, Math.sqrt(best));
}

/** Bruit de gradient (Perlin) périodique de période `p` cellules. */
function makePerlin(rand: () => number) {
  const grads = new Float32Array(256 * 3);
  for (let i = 0; i < 256; i++) {
    const t = rand() * Math.PI * 2;
    const u = rand() * 2 - 1;
    const s = Math.sqrt(1 - u * u);
    grads.set([s * Math.cos(t), s * Math.sin(t), u], i * 3);
  }
  const perm = new Uint8Array(512);
  for (let i = 0; i < 256; i++) perm[i] = i;
  for (let i = 255; i > 0; i--) {
    const j = Math.floor(rand() * (i + 1));
    [perm[i], perm[j]] = [perm[j], perm[i]];
  }
  for (let i = 0; i < 256; i++) perm[i + 256] = perm[i];
  const fade = (t: number) => t * t * t * (t * (t * 6 - 15) + 10);
  const grad = (ix: number, iy: number, iz: number, p: number, x: number, y: number, z: number) => {
    const h = perm[perm[perm[((ix % p) + p) % p] + (((iy % p) + p) % p)] + (((iz % p) + p) % p)] * 3;
    return grads[h] * x + grads[h + 1] * y + grads[h + 2] * z;
  };
  return (x: number, y: number, z: number, p: number) => {
    const px = x * p, py = y * p, pz = z * p;
    const ix = Math.floor(px), iy = Math.floor(py), iz = Math.floor(pz);
    const fx = px - ix, fy = py - iy, fz = pz - iz;
    const u = fade(fx), v = fade(fy), w = fade(fz);
    const l = (a: number, b: number, t: number) => a + (b - a) * t;
    return l(
      l(
        l(grad(ix, iy, iz, p, fx, fy, fz), grad(ix + 1, iy, iz, p, fx - 1, fy, fz), u),
        l(grad(ix, iy + 1, iz, p, fx, fy - 1, fz), grad(ix + 1, iy + 1, iz, p, fx - 1, fy - 1, fz), u),
        v,
      ),
      l(
        l(grad(ix, iy, iz + 1, p, fx, fy, fz - 1), grad(ix + 1, iy, iz + 1, p, fx - 1, fy, fz - 1), u),
        l(grad(ix, iy + 1, iz + 1, p, fx, fy - 1, fz - 1), grad(ix + 1, iy + 1, iz + 1, p, fx - 1, fy - 1, fz - 1), u),
        v,
      ),
      w,
    );
  };
}

export function createCloudNoise(size = 64, seed = 7): THREE.Data3DTexture {
  const rand = rng(seed);
  const perlin = makePerlin(rand);
  const w4 = worleyPoints(4, rand);
  const w8 = worleyPoints(8, rand);
  const w16 = worleyPoints(16, rand);
  const w32 = worleyPoints(32, rand);
  const raw = new Float32Array(size * size * size * 4);
  let minR = Infinity, maxR = -Infinity;
  let i = 0;
  for (let z = 0; z < size; z++) {
    const fz = z / size;
    for (let y = 0; y < size; y++) {
      const fy = y / size;
      for (let x = 0; x < size; x++) {
        const fx = x / size;
        const a = worley(w4, 4, fx, fy, fz);
        const b = worley(w8, 8, fx, fy, fz);
        const c = worley(w16, 16, fx, fy, fz);
        const d = worley(w32, 32, fx, fy, fz);
        const per = perlin(fx, fy, fz, 4) * 0.6 + perlin(fx, fy, fz, 8) * 0.3 + perlin(fx, fy, fz, 16) * 0.15;
        const per01 = per * 0.7 + 0.5;
        const wFbm = a * 0.625 + b * 0.25 + c * 0.125;
        // Perlin-Worley : le Perlin donne la continuité, le Worley les bourgeonnements.
        const pw = wFbm + per01 * (1 - wFbm) * 0.9 - 0.25;
        raw[i++] = pw;
        raw[i++] = b;
        raw[i++] = c;
        raw[i++] = d;
        if (pw < minR) minR = pw;
        if (pw > maxR) maxR = pw;
      }
    }
  }
  const data = new Uint8Array(raw.length);
  for (let k = 0; k < raw.length; k++) {
    const v = k % 4 === 0 ? (raw[k] - minR) / (maxR - minR) : raw[k];
    data[k] = Math.max(0, Math.min(255, Math.round(v * 255)));
  }
  const tex = new THREE.Data3DTexture(data, size, size, size);
  tex.format = THREE.RGBAFormat;
  tex.type = THREE.UnsignedByteType;
  tex.wrapS = tex.wrapT = tex.wrapR = THREE.RepeatWrapping;
  tex.minFilter = tex.magFilter = THREE.LinearFilter;
  tex.unpackAlignment = 1;
  tex.needsUpdate = true;
  return tex;
}
