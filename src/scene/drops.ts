import * as THREE from 'three';

/**
 * Champ de gouttes sur une surface (la vue, ou une vitre) : simulation et carte des gouttes.
 *
 * La carte (canvas 2D, valeurs prémultipliées) porte la normale de chaque goutte (R, G), multipliée par
 * sa taille relative, et sa présence (A). Un shader s'en sert pour réfracter l'image : chaque goutte est
 * une petite lentille qui montre l'image inversée de ce qu'il y a derrière.
 *
 * Comportement : une gerbe dépose beaucoup de gouttelettes et quelques grosses gouttes. Les petites
 * restent collées et s'évaporent. Les grosses coulent en serpentant, laissent derrière elles un
 * chapelet de gouttelettes et avalent celles qu'elles rencontrent. Un paquet de mer laisse un voile d'eau.
 */

interface Drop {
  x: number;
  y: number;
  r: number;
  vx: number;
  vy: number;
  seed: number;
  /** Distance parcourue depuis la dernière gouttelette laissée. */
  trail: number;
}

const MAX = 420;
/** Rayon maximal (px de la carte, pour 540 px de haut) ; il fixe l'échelle des normales. */
const RMAX = 40;
/** Rayon à partir duquel une goutte coule (px de la carte, pour 540 px de haut). */
const SLIDE = 5.5;
const BUCKETS = 8;

export class DropField {
  readonly canvas = document.createElement('canvas');
  readonly tex = new THREE.CanvasTexture(this.canvas);
  /** Voile d'eau (0 … 1). */
  sheet = 0;
  private g = this.canvas.getContext('2d')!;
  private sprites = Array.from({ length: BUCKETS }, (_, i) => dropSprite((i + 1) / BUCKETS));
  private drops: Drop[] = [];
  private carry = 0;
  private prevSpray = 0;
  private time = 0;
  /** Échelle : px de la carte pour 1 px de référence (540 px de haut). */
  scale = 1;

  constructor() {
    this.tex.generateMipmaps = false;
    // Valeurs prémultipliées (comme le canvas les stocke) : pas de bruit de normales sur les bords doux.
    this.tex.premultiplyAlpha = true;
    this.tex.minFilter = THREE.LinearFilter;
  }

  /** Rayon maximal d'une goutte (px de la carte). */
  get rmax(): number {
    return RMAX * this.scale;
  }

  get wet(): boolean {
    return this.drops.length > 0 || this.sheet > 0.01;
  }

  /** Taille de la carte (px) et échelle des gouttes. Vide le champ si la taille change. */
  resize(w: number, h: number, scale: number) {
    this.scale = scale;
    if (this.canvas.width === w && this.canvas.height === h) return;
    this.canvas.width = w;
    this.canvas.height = h;
    this.tex.dispose();
    this.drops.length = 0;
  }

  clear() {
    this.drops.length = 0;
    this.sheet = 0;
    this.prevSpray = 0;
    this.carry = 0;
    this.g.clearRect(0, 0, this.canvas.width, this.canvas.height);
    this.tex.needsUpdate = true;
  }

  /**
   * Arrivées d'eau.
   * @param spray gouttes d'embruns qui passent (le saut d'une image à l'autre fait un paquet de mer)
   * @param rain pluie (0 … 1)
   * @param gain sensibilité (une vitre face au vent en reçoit plus qu'un œil abrité)
   */
  feed(dt: number, spray: number, rain: number, gain = 1) {
    const w = this.canvas.width;
    const h = this.canvas.height;
    const burst = (spray - this.prevSpray) * gain;
    this.prevSpray = spray;
    if (burst > 15) {
      // Paquet de mer : voile d'eau, grosses gouttes et nuée de gouttelettes.
      this.sheet = Math.min(1, this.sheet + burst / 60);
      for (let i = 0; i < 14; i++) this.spawn(w, h, 4 + Math.random() * 12);
      for (let i = 0; i < 90; i++) this.spawn(w, h, 0.6 + Math.random() * 1.6);
    }
    const sprayRate = spray * 0.9 * gain;
    const rainRate = rain * 18 * gain;
    this.carry += dt * (sprayRate + rainRate);
    while (this.carry >= 1) {
      this.carry -= 1;
      // Beaucoup de petites, peu de grosses (loi de puissance).
      const fromRain = Math.random() < rainRate / Math.max(1e-6, sprayRate + rainRate);
      this.spawn(w, h, fromRain ? 1.2 + 4 * Math.random() ** 2 : 0.6 + 9 * Math.random() ** 3);
    }
  }

  /**
   * Fait vivre les gouttes et redessine la carte.
   * @param fall direction de glissement des grosses gouttes dans la carte (x, y vers le bas)
   */
  step(dt: number, fall: { x: number; y: number }) {
    this.time += dt;
    this.sheet *= Math.exp(-dt / 1.1);
    const w = this.canvas.width;
    const h = this.canvas.height;
    this.simulate(dt, w, h, fall);
    this.draw(w, h);
  }

  private spawn(w: number, h: number, r: number) {
    if (this.drops.length >= MAX) {
      // Plein : on remplace une petite goutte au hasard.
      const i = Math.floor(Math.random() * this.drops.length);
      if (this.drops[i].r > 2) return;
      this.drops.splice(i, 1);
    }
    this.drops.push({ x: Math.random() * w, y: Math.random() * h, r: r * this.scale, vx: 0, vy: 0, seed: Math.random() * 100, trail: 0 });
  }

  private simulate(dt: number, w: number, h: number, fall: { x: number; y: number }) {
    const slide = SLIDE * this.scale;
    const ds = this.drops;
    for (let i = ds.length - 1; i >= 0; i--) {
      const d = ds[i];
      // Évaporation : les petites disparaissent en quelques secondes, les grosses durent.
      d.r -= dt * (0.12 + 0.05 * d.r) * this.scale;
      if (d.r < 0.4 * this.scale || d.y - d.r > h || d.x + d.r < 0 || d.x - d.r > w) {
        ds.splice(i, 1);
        continue;
      }
      if (d.r > slide) {
        // Coule : vitesse limite qui croît avec la taille ; trajet un peu sinueux.
        const vmax = (d.r - slide) * 22 + 15 * this.scale;
        const v = Math.min(vmax, Math.hypot(d.vx, d.vy) + 140 * this.scale * dt);
        const wob = Math.sin(this.time * 2.3 + d.seed) * 0.35;
        d.vx = (fall.x + wob * fall.y) * v;
        d.vy = (fall.y - wob * fall.x) * v;
        const step = v * dt;
        d.x += d.vx * dt;
        d.y += d.vy * dt;
        // Chapelet de gouttelettes, et la goutte perd un peu d'eau.
        d.trail += step;
        if (d.trail > d.r * 0.9 && ds.length < MAX) {
          d.trail = 0;
          const r = d.r * (0.18 + Math.random() * 0.12);
          ds.push({ x: d.x - d.vx * dt * 2 + (Math.random() - 0.5) * d.r * 0.4, y: d.y - d.vy * dt * 2 - d.r * 0.8, r, vx: 0, vy: 0, seed: Math.random() * 100, trail: 0 });
          d.r = Math.cbrt(d.r ** 3 - r ** 3);
        }
      } else {
        d.vx = d.vy = 0;
      }
    }
    // Fusion : deux gouttes qui se touchent n'en font qu'une (volume conservé).
    for (let i = 0; i < ds.length; i++) {
      const a = ds[i];
      if (a.r < 1.2 * this.scale && a.vy === 0) continue;
      for (let j = i + 1; j < ds.length; j++) {
        const b = ds[j];
        const dx = a.x - b.x;
        const dy = a.y - b.y;
        const rr = (a.r + b.r) * 0.8;
        if (dx * dx + dy * dy > rr * rr) continue;
        const va = a.r ** 3;
        const vb = b.r ** 3;
        a.x = (a.x * va + b.x * vb) / (va + vb);
        a.y = (a.y * va + b.y * vb) / (va + vb);
        a.r = Math.min(RMAX * this.scale, Math.cbrt(va + vb));
        a.vx = Math.max(a.vx, b.vx);
        a.vy = Math.max(a.vy, b.vy);
        ds.splice(j, 1);
        j--;
      }
    }
  }

  private draw(w: number, h: number) {
    const g = this.g;
    g.clearRect(0, 0, w, h);
    const rmax = RMAX * this.scale;
    for (const d of this.drops) {
      const k = Math.min(BUCKETS - 1, Math.floor((d.r / rmax) * BUCKETS));
      // Les gouttes qui coulent s'allongent un peu dans le sens de la chute.
      const sy = d.vy > 1 ? 1.15 : 1;
      g.drawImage(this.sprites[k], d.x - d.r, d.y - d.r * sy, d.r * 2, d.r * 2 * sy);
    }
    this.tex.needsUpdate = true;
  }

}

/**
 * Goutte vue de face : calotte aplatie. R, G = normale × force (force = taille relative, pour que la
 * réfraction croisse avec la goutte), A = présence avec un bord doux.
 */
function dropSprite(strength: number): HTMLCanvasElement {
  const s = 64;
  const c = document.createElement('canvas');
  c.width = c.height = s;
  const g = c.getContext('2d')!;
  const img = g.createImageData(s, s);
  for (let y = 0; y < s; y++)
    for (let x = 0; x < s; x++) {
      const px = (x + 0.5) / (s / 2) - 1;
      const py = (y + 0.5) / (s / 2) - 1;
      const d = Math.hypot(px, py);
      const o = (y * s + x) * 4;
      if (d >= 1) continue;
      // Pente de la calotte : nulle au centre, forte au bord (goutte plus plate au centre).
      const slope = Math.pow(d, 1.6);
      const nx = d > 0 ? (px / d) * slope : 0;
      const ny = d > 0 ? (py / d) * slope : 0;
      img.data[o] = Math.round((0.5 + 0.5 * nx * strength) * 255);
      img.data[o + 1] = Math.round((0.5 + 0.5 * ny * strength) * 255);
      img.data[o + 2] = 0;
      img.data[o + 3] = Math.round(Math.min(1, (1 - d) * 10) * 255);
    }
  g.putImageData(img, 0, 0);
  return c;
}
