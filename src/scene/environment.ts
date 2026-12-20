import * as THREE from 'three';
import type { AstroState } from '../astro/astro';
import { Sky } from './sky/sky';

/**
 * Ambiance : ciel (dégradé, soleil, lune avec sa vraie phase, étoiles), lumières
 * et palette de couleurs partagée par l'océan, les nuages et le bateau.
 * Tout est calculé à partir de la position du soleil/lune et de la couverture nuageuse.
 */
export interface Palette {
  sunDir: THREE.Vector3;
  moonDir: THREE.Vector3;
  /** Rayon apparent de la lune (radians). */
  moonRadius: number;
  /** Couleur × intensité de la lumière directe. */
  sunLight: THREE.Color;
  /** Lumière du soleil au-dessus des nuages (non atténuée par la couverture) : éclaire les nuages. */
  sunAbove: THREE.Color;
  moonLight: THREE.Color;
  zenith: THREE.Color;
  horizon: THREE.Color;
  ambient: THREE.Color;
  waterDeep: THREE.Color;
  waterShallow: THREE.Color;
  /** Distance de visibilité (m) pour le brouillard d'horizon. */
  visibility: number;
  daylight: number;
  cloudCover: number;
  /** Pluie au bateau, 0 à 1 (bruine → averse de grain). */
  rain: number;
  /** Activité orageuse : grains alentour, 0 à 1. */
  squalls: number;
}

const C = (hex: string) => new THREE.Color(hex);
const DAY_ZENITH = C('#2a64ad');
const DAY_HORIZON = C('#b4d2e8');
const SET_ZENITH = C('#3b4a7a');
const SET_HORIZON = C('#f29a5c');
const NIGHT_ZENITH = C('#010309');
const NIGHT_HORIZON = C('#081322');
const OVERCAST = C('#8a929b');
const WATER_DEEP = C('#073452');
const WATER_SHALLOW = C('#1b7d97');

const smooth = THREE.MathUtils.smoothstep;

/**
 * @param rain pluie au bateau, 0 à 1
 * @param squalls activité orageuse (grains), 0 à 1
 */
export function computePalette(astro: AstroState, cloudCover: number, rain = 0, squalls = 0): Palette {
  const d = astro.daylight;
  const alt = astro.sun.altitude;
  const sunset = Math.exp(-(((alt - 1) / 7) ** 2)) * (1 - cloudCover * 0.6);
  const cover = THREE.MathUtils.clamp(cloudCover, 0, 1);

  const zenith = NIGHT_ZENITH.clone().lerp(DAY_ZENITH, d).lerp(SET_ZENITH, sunset * 0.45);
  const horizon = NIGHT_HORIZON.clone().lerp(DAY_HORIZON, d).lerp(SET_HORIZON, sunset * 0.75);
  // Ciel couvert : plus gris et plus sombre.
  const grey = OVERCAST.clone().multiplyScalar(0.05 + 0.95 * d);
  zenith.lerp(grey, cover * 0.75).multiplyScalar(1 - 0.3 * cover);
  horizon.lerp(grey, cover * 0.6).multiplyScalar(1 - 0.25 * cover);

  // Clair de lune : la nuit est un peu moins noire quand la lune est haute et pleine.
  const moonUp = smooth(astro.moon.altitude, -2, 10);
  const moonGlow = astro.moon.illumination * moonUp * (1 - d) * (1 - 0.7 * cover);
  zenith.add(C('#0c1630').multiplyScalar(moonGlow * 0.6));
  horizon.add(C('#13213d').multiplyScalar(moonGlow * 0.6));

  const sunIntensity = smooth(alt, -3, 10) * (1 - 0.8 * cover ** 1.5) * 3.2;
  // Le soleil ne rougit que bas sur l'horizon (moins de 12°), là où sa lumière traverse beaucoup d'air.
  const sunColor = new THREE.Color(1, 0.98, 0.92).lerp(C('#ff9a4a'), smooth(-alt, -12, 0) * 0.9);
  const moonIntensity = astro.moon.illumination * moonUp * (1 - d) * (1 - 0.8 * cover) * 0.45;

  const ambient = zenith.clone().lerp(horizon, 0.5).multiplyScalar(0.9).add(new THREE.Color(0.012, 0.014, 0.022));
  const dim = 0.08 + 0.92 * d;
  const sunAbove = sunColor.clone().multiplyScalar(smooth(alt, -4, 8) * 3.2);
  return {
    sunAbove,
    sunDir: new THREE.Vector3(...astro.sun.dir),
    moonDir: new THREE.Vector3(...astro.moon.dir),
    moonRadius: astro.moon.radius,
    sunLight: sunColor.multiplyScalar(sunIntensity),
    moonLight: new THREE.Color(0.6, 0.68, 0.85).multiplyScalar(moonIntensity),
    zenith,
    horizon,
    ambient,
    waterDeep: WATER_DEEP.clone().multiplyScalar(dim * (1 - 0.35 * cover)),
    waterShallow: WATER_SHALLOW.clone().lerp(OVERCAST, cover * 0.3).multiplyScalar(dim * (1 - 0.3 * cover)),
    visibility: (9000 * (1 - 0.45 * cover)) / (1 + 7 * rain),
    daylight: d,
    cloudCover: cover,
    rain,
    squalls,
  };
}

export class Environment {
  readonly sky = new Sky();
  readonly sun = new THREE.DirectionalLight(0xffffff, 1);
  readonly moon = new THREE.DirectionalLight(0x9fb0d8, 0);
  readonly hemi = new THREE.HemisphereLight(0xffffff, 0x0a2a40, 0.6);

  constructor(scene: THREE.Scene) {
    scene.add(this.sky.mesh, this.sky.stars.root);

    this.sun.castShadow = true;
    this.sun.shadow.mapSize.set(2048, 2048);
    const cam = this.sun.shadow.camera;
    cam.left = cam.bottom = -30;
    cam.right = cam.top = 30;
    cam.near = 1;
    cam.far = 200;
    this.sun.shadow.bias = -0.0005;
    scene.add(this.sun, this.sun.target, this.moon, this.moon.target, this.hemi);
  }

  update(p: Palette, camera: THREE.Camera, t: number, twd: number, tws: number, moved: [number, number], dt: number) {
    this.sky.update(p, camera, t, twd, tws, moved, dt);
    const setLight = (light: THREE.DirectionalLight, dir: THREE.Vector3, c: THREE.Color) => {
      const intensity = Math.max(c.r, c.g, c.b);
      light.intensity = dir.y > -0.02 ? intensity : 0;
      if (intensity > 0) light.color.copy(c).multiplyScalar(1 / intensity);
      light.position.copy(dir).multiplyScalar(100);
    };
    setLight(this.sun, p.sunDir, p.sunLight);
    setLight(this.moon, p.moonDir, p.moonLight);
    this.hemi.color.copy(p.zenith).lerp(p.horizon, 0.4);
    this.hemi.groundColor.copy(p.waterDeep);
    // Soleil masqué par les nuages : sa lumière, diffusée par le nuage, revient en lumière douce du ciel.
    const above = Math.max(p.sunAbove.r, p.sunAbove.g, p.sunAbove.b);
    const direct = Math.max(p.sunLight.r, p.sunLight.g, p.sunLight.b);
    const blocked = Math.max(0, above - direct);
    this.hemi.intensity = 0.4 + 1.6 * Math.max(p.ambient.r, p.ambient.g, p.ambient.b) + blocked * 0.35;
  }
}
