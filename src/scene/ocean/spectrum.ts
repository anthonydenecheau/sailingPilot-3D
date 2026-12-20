import { DEG } from '../../data/geo';

/**
 * Spectre de houle pour l'océan FFT (méthode de Tessendorf).
 *
 * La mer est la somme de milliers de vagues dont les amplitudes suivent un spectre JONSWAP,
 * calé pour retrouver exactement la hauteur significative reçue (Hs = 4·√m0) :
 *  - « mer » : Hs, période et direction des données, étalement directionnel modéré ;
 *  - « clapot » : mer de vent courte et jeune dans l'axe du vent réel.
 * Les phases aléatoires sont tirées une fois pour toutes (graine fixe) : quand les conditions
 * changent, seules les amplitudes évoluent, la mer se transforme sans saut.
 *
 * Trois cascades (tailles de tuile différentes) couvrent des bandes de longueur d'onde disjointes :
 * houle longue, vagues moyennes, rides. Chaque cascade est une grille N×N calculée par FFT sur le GPU.
 */
export const N = 256;
export const G = 9.81;

export interface Cascade {
  /** Taille de la tuile (m). */
  size: number;
  /** Bande de nombres d'onde couverte (rad/m). */
  kMin: number;
  kMax: number;
}

export const CASCADES: Cascade[] = (() => {
  const sizes = [700, 130, 27];
  const b1 = (2 * Math.PI * 6) / sizes[1];
  const b2 = (2 * Math.PI * 6) / sizes[2];
  return [
    { size: sizes[0], kMin: 0, kMax: b1 },
    { size: sizes[1], kMin: b1, kMax: b2 },
    { size: sizes[2], kMin: b2, kMax: 22 },
  ];
})();

export interface SeaParams {
  /** Hauteur significative (m), période pic (s), direction d'où vient la mer (°). */
  hs: number;
  tp: number;
  waveFrom: number;
  /** Vent réel (nds) et direction d'où il vient (°). */
  tws: number;
  windFrom: number;
}

interface Component {
  alpha: number;
  wp: number;
  /** Direction de propagation (angle repère scène, rad). */
  dir: number;
  /** Exposant d'étalement (cos^2s(θ/2)) et sa normalisation. */
  s: number;
  norm: number;
}

// --- JONSWAP ---------------------------------------------------------------
const GAMMA = 3.3;
function jonswapShape(w: number, wp: number): number {
  if (w <= 0) return 0;
  const sigma = w <= wp ? 0.07 : 0.09;
  const r = Math.exp(-((w - wp) ** 2) / (2 * sigma * sigma * wp * wp));
  return G * G * w ** -5 * Math.exp(-1.25 * (wp / w) ** 4) * GAMMA ** r;
}

/** α tel que Hs = 4√m0. */
function jonswapAlpha(hs: number, wp: number): number {
  let m0 = 0;
  const dw = wp / 200;
  for (let w = dw; w < wp * 12; w += dw) m0 += jonswapShape(w, wp) * dw;
  return m0 > 0 ? (hs / 4) ** 2 / m0 : 0;
}

function spreadNorm(s: number): number {
  let sum = 0;
  const steps = 720;
  for (let i = 0; i < steps; i++) {
    const th = -Math.PI + ((i + 0.5) / steps) * 2 * Math.PI;
    sum += Math.abs(Math.cos(th / 2)) ** (2 * s);
  }
  return 1 / ((sum * 2 * Math.PI) / steps);
}

/** Direction de propagation dans le repère scène (x = Est, z = -Nord), en angle atan2(z, x). */
function sceneAngle(fromDeg: number): number {
  const to = (fromDeg + 180) * DEG;
  return Math.atan2(-Math.cos(to), Math.sin(to));
}

function components(p: SeaParams): Component[] {
  const out: Component[] = [];
  const hs = Math.max(0, p.hs);
  // Clapot : mer de vent jeune (Pierson-Moskowitz réduit), toujours dans l'axe du vent.
  // Son énergie est prise sur le total : la hauteur significative reste celle des données.
  const U = p.tws * 0.514;
  const hsChop = U > 1 ? Math.min(0.28 * ((0.21 * U * U) / G), 0.5 + hs * 0.25) : 0;
  const hsSea = Math.sqrt(Math.max(0, hs * hs - hsChop * hsChop));
  if (hsSea > 0.01) {
    const wp = (2 * Math.PI) / Math.max(2, p.tp);
    out.push({ alpha: jonswapAlpha(hsSea, wp), wp, dir: sceneAngle(p.waveFrom), s: 6, norm: spreadNorm(6) });
  }
  if (hsChop > 0.01) {
    const wp = ((0.877 * G) / U) * 2.2;
    out.push({ alpha: jonswapAlpha(hsChop, wp), wp, dir: sceneAngle(p.windFrom), s: 3, norm: spreadNorm(3) });
  }
  return out;
}

/** Densité spectrale S(kx, kz) (m⁴), somme des composantes. */
function spectrumK(kx: number, kz: number, comps: Component[]): number {
  const k = Math.hypot(kx, kz);
  if (k < 1e-6) return 0;
  const w = Math.sqrt(G * k);
  const dwdk = G / (2 * w);
  const theta = Math.atan2(kz, kx);
  let S = 0;
  for (const c of comps) {
    const d = theta - c.dir;
    const spread = c.norm * Math.abs(Math.cos(d / 2)) ** (2 * c.s);
    S += c.alpha * jonswapShape(w, c.wp) * spread;
  }
  // Conversion S(ω,θ) → S(kx,kz) : dω/dk / k. Atténuation des toutes petites rides.
  return (S * dwdk) / k * Math.exp(-(k * k) * 0.0004);
}

// --- Bruit gaussien fixe -----------------------------------------------------
function mulberry32(seed: number) {
  return () => {
    seed |= 0;
    seed = (seed + 0x6d2b79f5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function gaussianNoise(seed: number): Float32Array {
  const rnd = mulberry32(seed);
  const out = new Float32Array(N * N * 2);
  for (let i = 0; i < out.length; i += 2) {
    const u1 = Math.max(1e-9, rnd());
    const u2 = rnd();
    const r = Math.sqrt(-2 * Math.log(u1));
    out[i] = r * Math.cos(2 * Math.PI * u2);
    out[i + 1] = r * Math.sin(2 * Math.PI * u2);
  }
  return out;
}

const NOISE = CASCADES.map((_, i) => gaussianNoise(1234 + i * 977));

/** Nombre d'onde associé à l'indice de texel (ordre FFT : 0..N/2-1 puis négatifs). */
export const waveIndex = (n: number) => (n < N / 2 ? n : n - N);

/**
 * Spectre initial h0 d'une cascade, au format de la texture : RGBA = h0(k).re, h0(k).im, h0(-k).re, h0(-k).im.
 */
export function buildH0(cascadeIndex: number, p: SeaParams): Float32Array {
  const c = CASCADES[cascadeIndex];
  const comps = components(p);
  const dk = (2 * Math.PI) / c.size;
  const noise = NOISE[cascadeIndex];
  const h0 = new Float32Array(N * N * 2);
  for (let y = 0; y < N; y++) {
    for (let x = 0; x < N; x++) {
      const kx = waveIndex(x) * dk;
      const kz = waveIndex(y) * dk;
      const k = Math.hypot(kx, kz);
      const i = (y * N + x) * 2;
      if (k < c.kMin || k >= c.kMax || k === 0) continue;
      const amp = Math.sqrt((spectrumK(kx, kz, comps) * dk * dk) / 2) / Math.SQRT2;
      h0[i] = noise[i] * amp;
      h0[i + 1] = noise[i + 1] * amp;
    }
  }
  const tex = new Float32Array(N * N * 4);
  for (let y = 0; y < N; y++) {
    for (let x = 0; x < N; x++) {
      const i = (y * N + x) * 2;
      const j = (((N - y) % N) * N + ((N - x) % N)) * 2; // indice de -k
      const o = (y * N + x) * 4;
      tex[o] = h0[i];
      tex[o + 1] = h0[i + 1];
      tex[o + 2] = h0[j];
      tex[o + 3] = h0[j + 1];
    }
  }
  return tex;
}

/**
 * Échantillonneur CPU de la cascade 0 (houle longue), identique au GPU : sert à poser
 * le bateau sur les vagues sans relire la carte graphique.
 */
export class SwellSampler {
  private kx = new Float32Array(0);
  private kz = new Float32Array(0);
  private w = new Float32Array(0);
  /** h0(k) et h0(-k). */
  private a = new Float32Array(0);

  set(h0: Float32Array) {
    const c = CASCADES[0];
    const dk = (2 * Math.PI) / c.size;
    const idx: number[] = [];
    for (let i = 0; i < N * N; i++) if (h0[i * 4] !== 0 || h0[i * 4 + 1] !== 0 || h0[i * 4 + 2] !== 0 || h0[i * 4 + 3] !== 0) idx.push(i);
    this.kx = new Float32Array(idx.length);
    this.kz = new Float32Array(idx.length);
    this.w = new Float32Array(idx.length);
    this.a = new Float32Array(idx.length * 4);
    idx.forEach((i, m) => {
      const kx = waveIndex(i % N) * dk;
      const kz = waveIndex(Math.floor(i / N)) * dk;
      this.kx[m] = kx;
      this.kz[m] = kz;
      this.w[m] = Math.sqrt(G * Math.hypot(kx, kz));
      this.a.set(h0.subarray(i * 4, i * 4 + 4), m * 4);
    });
  }

  /** Hauteur à la position (x, z) en coordonnées de tuile (m) au temps t. */
  height(x: number, z: number, t: number): number {
    let h = 0;
    const a = this.a;
    for (let m = 0; m < this.w.length; m++) {
      const wt = this.w[m] * t;
      const c = Math.cos(wt);
      const s = Math.sin(wt);
      // h̃ = h0(k)·e^{-iωt} + conj(h0(-k))·e^{iωt}
      const re = a[m * 4] * c + a[m * 4 + 1] * s + a[m * 4 + 2] * c + a[m * 4 + 3] * s;
      const im = a[m * 4 + 1] * c - a[m * 4] * s - a[m * 4 + 3] * c + a[m * 4 + 2] * s;
      const ph = this.kx[m] * x + this.kz[m] * z;
      h += re * Math.cos(ph) - im * Math.sin(ph);
    }
    return h;
  }
}
