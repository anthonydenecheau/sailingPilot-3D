import * as THREE from 'three';
import { RoundedBoxGeometry } from 'three/addons/geometries/RoundedBoxGeometry.js';
import type { BoatType } from '../data/types';
import type { BoatAsset } from './boat-asset';
import { MAX_CUTS } from './boat-asset';
import { DropField } from './drops';
import { defaultTheme, type Mascot, type ResolvedTheme, type WallPattern } from '../themes/theme';

/**
 * Abri : le cockpit fermé d'un bateau (vue « À l'abri »).
 *
 * Construit sur le modèle 3D du bateau, d'après un relevé de sa casquette (SHELTERS) :
 *  - vitres : la coque est découpée (peinture de coque, boîtes d'ouverture) et les triangles découpés
 *    tournés vers l'extérieur de l'abri deviennent des vitres (les autres, comme le haut de la cloison,
 *    deviennent des ouvertures). De l'extérieur : verre fumé qui reflète le ciel.
 *    De l'intérieur : l'image derrière la vitre est réfractée à travers les gouttes qui ruissellent,
 *    avec la sérigraphie noire du bord et un peu de sel ;
 *  - aménagement : sièges baquets, console et joystick du pilote, planche de bord et ses écrans,
 *    main courante, éclairage de nuit, pouf, objets et images du joueur (thème, section « interieur »).
 */

type Axis = 'x' | 'y' | 'z';
type Vec3 = [number, number, number];

/** Vitre découpée dans la coque du modèle (boîte d'ouverture, repère bateau). */
interface WindowSpec {
  name: string;
  min: Vec3;
  max: Vec3;
  /** Axes de la carte des gouttes : horizontal (vers la droite de la carte), vertical (vers le bas de la carte). */
  u: [Axis, 1 | -1];
  v: [Axis, 1 | -1];
  /**
   * Direction (repère bateau, le long de la vitre) qui correspond au bas de la carte des gouttes.
   * La gravité et le vent apparent y sont projetés : sur le pare-brise incliné, l'eau descend vers
   * l'étrave, mais le vent de la vitesse la fait remonter.
   */
  down: Vec3;
  /** Sensibilité aux embruns (face au vent ou non). */
  gain: number;
  /** Ouverture sans vitre (une descente). */
  open?: boolean;
}

/**
 * Capote de descente (toile tendue sur des arceaux), pour un bateau sans abri dans son modèle.
 * Elle part du roof (son bord avant suit la surface du roof) et s'ouvre vers l'arrière.
 */
interface CanopySpec {
  /** Casquette rigide (carbone) plutôt que toile sur arceaux. */
  rigid?: boolean;
  /** Fenêtres (zones s, t ; voir buildCanopy). Par défaut : trois devant, une de chaque côté. */
  windows?: CanopyWindow[];
  /** z du bord avant (posé sur le roof), puis des deux arceaux. */
  z: [number, number, number];
  /** Hauteur du sommet des deux arceaux. */
  top: [number, number];
  /** Demi-largeur, et hauteur du bas des côtés (sur les hiloires). */
  halfWidth: number;
  base: number;
  /** Pied de l'arceau arrière, s'il est plus haut (casquette en porte-à-faux). */
  baseAft?: number;
}

/** Fenêtre de capote : s ∈ [-1, 1] en travers, t ∈ [0, 1] face avant, [1, 2] dessus et côtés. */
interface CanopyWindow {
  name: string;
  s: [number, number];
  t: [number, number];
  /** Fenêtre de côté (carte des gouttes le long du bateau) ou de face. */
  side: boolean;
  gain: number;
}

const CANOPY_WINDOWS: CanopyWindow[] = [
  { name: 'capote-avant', s: [-0.36, 0.36], t: [0.12, 0.9], side: false, gain: 2.2 },
  { name: 'capote-avant-babord', s: [-0.82, -0.44], t: [0.18, 0.9], side: false, gain: 1.8 },
  { name: 'capote-avant-tribord', s: [0.44, 0.82], t: [0.18, 0.9], side: false, gain: 1.8 },
  { name: 'capote-babord', s: [-0.98, -0.74], t: [1.12, 1.88], side: true, gain: 1 },
  { name: 'capote-tribord', s: [0.74, 0.98], t: [1.12, 1.88], side: true, gain: 1 },
];

/** Écran (posé par Instruments) : position, cap (rad, vers bâbord), inclinaison (rad, vers le haut). */
interface ScreenSpec {
  kind: ShelterScreen['kind'];
  pos: Vec3;
  yaw: number;
  tilt: number;
  /** Bras de fixation sous l'écran. */
  arm?: boolean;
}

export interface ShelterSpec {
  /** Vitres découpées dans la coque. */
  windows: WindowSpec[];
  canopy?: CanopySpec;
  /** Boîte de l'intérieur (peinture), une seconde boîte éventuelle, et le centre de l'abri. */
  interior: { min: Vec3; max: Vec3; center: Vec3; extra?: { min: Vec3; max: Vec3 } };
  /** Œil du marin assis (x = 0 ; il s'assoit au vent, à ±seatX). */
  eye: Vec3;
  seatX: number;
  /** Sièges baquets (x = ±seatX) : hauteur de l'assise, position, plancher. */
  seats?: { y: number; z: number; floor: number };
  /** Console et joystick du pilote, devant les sièges. */
  joystick?: boolean;
  /** Planche de bord sous la vitre avant : z de la cloison, hauteur, demi-largeur. */
  dash?: { z: number; y: number; halfWidth: number; /** Habillage jusqu'au bas du pare-brise (défaut : oui). */ lining?: boolean };
  /** Coussin posé sur l'assise du modèle (pente en rad). */
  cushion?: { y: number; z: number; slope: number; width: number; depth: number; /** Plancher, pour poser un coffre dessous. */ floor?: number };
  screens: ScreenSpec[];
  /** Main courante avec ruban de LED. */
  rail?: { y: number; z: number; halfWidth: number };
  /** Où poser les objets du joueur (tablette, dessus du roof). */
  shelf: { y: number; z: number; halfWidth: number };
  /** Point d'accroche de la lanterne. */
  hook: Vec3;
  /** Éclairage de nuit et lumière du jour (entrée par les vitres). */
  lamp: Vec3;
  glow: Vec3;
  /** Zones où coller les images : cloison avant (lancer vers l'avant depuis z), parois latérales. */
  /** Zones des images : cloison (rayon vers l'avant), parois (vers les côtés ; sans paroi, sur la cloison). */
  walls: { front: { z: number; halfWidth: number; y0: number; y1: number }; side?: { z0: number; z1: number; y0: number; y1: number } };
  /** Déplacement de la VHF (libère la vitre avant). */
  vhfShift?: Vec3;
}

/**
 * Relevés faits sur les modèles 3D (lancers de rayons dans la coque, repère bateau).
 *  - IMOCA : casquette à 2,0 m de z 4,1 à 5,4, plancher à 0,45 m, bancs à 0,9 m, cloison avant à z ≈ 4,1
 *    (inclinée), roof en pente vers l'étrave jusqu'au pont (1,45 m) à z ≈ 1,5.
 *  - Class40 : roof plat à 1,66 m (|x| < 0,8), qui s'arrondit jusqu'à 1,22 m à |x| = 1,6 et s'arrête à
 *    z = 3,70 ; cloison sous le débord à z ≈ 3,1 (VHF) ; cockpit à 0,4 m ; bloc central (assise) de
 *    1,12 m à z 4,0 à 0,95 m à z 4,75 (c'est la barre, pas une assise) ; passavants à 0,95 m dès |x| = 1,2,
 *    avec les winchs (|x| ≤ 1,65, z 3,8 à 4,5). Pas d'abri dans le modèle : on monte une capote de descente
 *    posée sur les passavants, winchs dedans, et un coffre pour s'asseoir.
 *  - Ocean Fifty : dôme au bout de la nacelle centrale (dessus à 2,24 m de z 3,25 à 3,97, pente vers
 *    l'avant jusqu'à 1,9 m à z 2,5, plateforme intérieure à 1,58 m), paroi arrière verticale à z 3,97 ;
 *    cockpit à 1,05 m, hiloires à 1,71 m (|x| = 1,75), pouf de z 4,5 à 6,6 ; bôme basse (≈ 2,5 m).
 *    On s'assoit sur le pouf, sous une casquette rigide basse qui prolonge le dôme ; la descente est
 *    ouverte dans la paroi arrière et le haut de l'avant du dôme est vitré.
 *  - Ultim : grand toit sur le cockpit de la coque centrale (dessous à 3,5 m, plancher à 1,82 m, de
 *    z 8,06 à 10,29), rabattu devant en une pente (y 2,55 → 3,4 m entre z 6,8 et 8,2), côtés ouverts
 *    (bord du toit à |x| ≈ 1,1), bulle fermée derrière (cloison à z 10,29, VHF dessus) ; winchs sous
 *    l'avant du toit (z 7,15 à 8,5, jusqu'à 2,67 m). La pente avant est vitrée ; deux sièges baquets
 *    adossés à la bulle.
 */
export const SHELTERS: Partial<Record<BoatType, ShelterSpec>> = {
  imoca: {
    windows: [
      { name: 'avant', min: [-0.9, 1.5, 2.1], max: [0.9, 2.07, 4.32], u: ['x', 1], v: ['z', 1], down: [0, 0.29, 0.96], gain: 2.5 },
      { name: 'tribord', min: [0.98, 1.5, 4.42], max: [1.64, 1.97, 5.08], u: ['z', 1], v: ['y', -1], down: [0, -1, 0], gain: 1.2 },
      { name: 'babord', min: [-1.64, 1.5, 4.42], max: [-0.98, 1.97, 5.08], u: ['z', -1], v: ['y', -1], down: [0, -1, 0], gain: 1.2 },
      { name: 'toit', min: [-0.42, 1.9, 4.52], max: [0.42, 2.07, 5.02], u: ['x', 1], v: ['z', 1], down: [0, 0, 1], gain: 0.8 },
    ],
    interior: { min: [-1.75, 0.3, 2.0], max: [1.75, 2.1, 5.45], center: [0, 1.6, 4.8] },
    eye: [0, 1.68, 4.93],
    seatX: 0.55,
    seats: { y: 0.98, z: 4.98, floor: 0.45 },
    joystick: true,
    dash: { z: 4.2, y: 1.36, halfWidth: 0.86 },
    screens: [
      { kind: 'instruments', pos: [-0.533, 1.41, 4.34], yaw: 0.22, tilt: -0.3, arm: true },
      { kind: 'carte', pos: [0, 1.41, 4.3], yaw: 0, tilt: -0.3, arm: true },
      { kind: 'pilote', pos: [0.533, 1.41, 4.34], yaw: -0.22, tilt: -0.3, arm: true },
    ],
    rail: { y: 1.9, z: 4.44, halfWidth: 0.85 },
    shelf: { y: 1.34, z: 4.4, halfWidth: 0.86 },
    hook: [0.72, 1.96, 4.62],
    lamp: [0, 1.85, 4.71],
    glow: [0, 1.71, 4.45],
    walls: { front: { z: 4.98, halfWidth: 0.86, y0: 0.55, y1: 0.86 }, side: { z0: 4.55, z1: 5.35, y0: 1.0, y1: 1.42 } },
    vhfShift: [0, -0.42, 0],
  },
  class40: {
    windows: [],
    canopy: { z: [3.46, 3.98, 4.6], top: [2.06, 2.12], halfWidth: 1.7, base: 0.93 },
    interior: { min: [-1.3, 0.3, 2.9], max: [1.3, 1.64, 4.55], center: [0, 1.0, 4.0] },
    eye: [0, 1.86, 4.38],
    seatX: 0.3,
    cushion: { y: 1.075, z: 4.32, slope: -0.22, width: 0.7, depth: 0.55, floor: 0.42 },
    screens: [
      { kind: 'carte', pos: [0.32, 1.47, 3.66], yaw: 0, tilt: -0.15 },
      { kind: 'pilote', pos: [-0.78, 1.47, 3.66], yaw: 0.12, tilt: -0.15 },
    ],
    shelf: { y: 1.665, z: 3.63, halfWidth: 0.55 },
    hook: [0.62, 1.88, 3.9],
    lamp: [0, 1.95, 4.1],
    glow: [0, 1.8, 3.8],
    walls: { front: { z: 4.2, halfWidth: 0.9, y0: 0.6, y1: 1.3 }, side: { z0: 3.8, z1: 4.5, y0: 0.6, y1: 1.0 } },
    vhfShift: [0.52, 0, 0],
  },
  ultim: {
    windows: [
      { name: 'avant', min: [-0.95, 2.56, 6.7], max: [0.95, 3.44, 8.25], u: ['x', 1], v: ['z', 1], down: [0, 0.52, 0.85], gain: 2.5 },
    ],
    interior: {
      min: [-1.3, 1.75, 6.9],
      max: [1.3, 3.62, 10.35],
      center: [0, 2.7, 9.3],
      // Joues de part et d'autre de la vitre, sous le bras arrière.
      extra: { min: [-3.6, 2.0, 6.2], max: [3.6, 3.7, 9.0] },
    },
    eye: [0, 3.0, 9.55],
    seatX: 0.5,
    seats: { y: 2.3, z: 9.6, floor: 1.82 },
    joystick: true,
    dash: { z: 8.3, y: 2.6, halfWidth: 0.75, lining: false },
    screens: [
      { kind: 'instruments', pos: [-0.5, 2.65, 8.47], yaw: 0.22, tilt: -0.3, arm: true },
      { kind: 'carte', pos: [0, 2.65, 8.44], yaw: 0, tilt: -0.3, arm: true },
      { kind: 'pilote', pos: [0.5, 2.65, 8.47], yaw: -0.22, tilt: -0.3, arm: true },
    ],
    rail: { y: 3.36, z: 8.3, halfWidth: 0.85 },
    shelf: { y: 2.44, z: 8.6, halfWidth: 0.82 },
    hook: [0.62, 3.47, 9.0],
    lamp: [0, 3.4, 9.3],
    glow: [0, 3.15, 8.8],
    // Côtés ouverts : les images vont toutes sur la face avant de la planche de bord.
    walls: { front: { z: 9.0, halfWidth: 0.36, y0: 2.2, y1: 2.4 } },
  },
  oceanFifty: {
    windows: [
      // Descente : la paroi arrière du dôme est ouverte (elle seule, pas les flancs).
      { name: 'descente', min: [-0.55, 1.62, 3.93], max: [0.55, 2.15, 3.985], u: ['x', 1], v: ['y', -1], down: [0, -1, 0], gain: 0, open: true },
      { name: 'dome-avant', min: [-0.5, 1.8, 2.3], max: [0.5, 2.3, 3.4], u: ['x', 1], v: ['z', 1], down: [0, 0.35, 0.94], gain: 2.2 },
    ],
    canopy: {
      rigid: true,
      z: [3.9, 4.35, 5.35],
      top: [2.31, 2.33],
      halfWidth: 1.65,
      base: 1.71,
      baseAft: 1.9,
      windows: [
        { name: 'casquette-avant-babord', s: [-0.9, -0.42], t: [0.15, 0.85], side: false, gain: 1.8 },
        { name: 'casquette-avant-tribord', s: [0.42, 0.9], t: [0.15, 0.85], side: false, gain: 1.8 },
        { name: 'casquette-babord', s: [-0.96, -0.62], t: [1.12, 1.88], side: true, gain: 1 },
        { name: 'casquette-tribord', s: [0.62, 0.96], t: [1.12, 1.88], side: true, gain: 1 },
      ],
    },
    interior: {
      min: [-1.7, 0.9, 3.2],
      max: [1.7, 2.2, 5.35],
      center: [0, 1.7, 4.6],
      extra: { min: [-1.1, 1.0, 2.3], max: [1.1, 2.3, 3.98] },
    },
    eye: [0, 1.97, 4.85],
    seatX: 0.3,
    screens: [
      { kind: 'carte', pos: [-0.77, 1.67, 4.06], yaw: 0.15, tilt: -0.2 },
      { kind: 'pilote', pos: [0.77, 1.67, 4.06], yaw: -0.15, tilt: -0.2 },
    ],
    shelf: { y: 1.59, z: 3.62, halfWidth: 0.45 },
    hook: [0.75, 2.27, 4.5],
    lamp: [0, 2.2, 4.6],
    glow: [0, 2.0, 4.2],
    walls: { front: { z: 4.8, halfWidth: 1.0, y0: 1.1, y1: 1.3 }, side: { z0: 4.2, z1: 5.2, y0: 1.15, y1: 1.55 } },
    vhfShift: [-0.02, -0.37, 0.01],
  },
};

const PX_PER_M = 400;
const DROP_SCALE = 1;
const PATTERN: Record<WallPattern, number> = { uni: 0, bois: 1, carbone: 2, nacre: 3 };
/** Boîte sans effet (vitres de la capote : pas de découpe). */
const EVERYWHERE = new THREE.Box3(new THREE.Vector3(-1e4, -1e4, -1e4), new THREE.Vector3(1e4, 1e4, 1e4));

interface Pane {
  name: string;
  mesh: THREE.Mesh;
  field: DropField;
  outside: THREE.Material;
  inside: THREE.ShaderMaterial;
  center: THREE.Vector3;
  size: THREE.Vector2;
  /** Directions (repère bateau) de la droite et du bas de la carte des gouttes. */
  uAxis: THREE.Vector3;
  down: THREE.Vector3;
  gain: number;
}

/** Écran de la planche de bord (posé par Instruments). */
export interface ShelterScreen {
  kind: 'instruments' | 'carte' | 'pilote';
  position: THREE.Vector3;
  quaternion: THREE.Quaternion;
  width: number;
  height: number;
}

export class Shelter {
  readonly group = new THREE.Group();
  readonly screens: ShelterScreen[] = [];
  private panes: Pane[] = [];
  private inside = false;
  private light: THREE.PointLight;
  /** Jour : lumière qui entre par les vitres (le toit fait de l'ombre au reste). */
  private dayLight: THREE.PointLight;
  private led: THREE.MeshBasicMaterial;
  private lantern?: { pivot: THREE.Object3D; vel: THREE.Vector2; ang: THREE.Vector2; glow: THREE.MeshBasicMaterial; light: THREE.PointLight };
  private joystick?: THREE.Object3D;
  /** Face avant de la planche de bord (on peut y coller des images). */
  private dashFront?: THREE.Mesh;
  private disposables: { dispose(): void }[] = [];
  private sceneTex: THREE.FramebufferTexture | null = null;
  private size = new THREE.Vector2();
  private prevHeading = 0;
  private helm = 0;
  private time = 0;
  private night = 0;

  constructor(
    readonly spec: ShelterSpec,
    asset: BoatAsset,
    rt: ResolvedTheme,
  ) {
    const def = defaultTheme('imoca').interieur!;
    const it = { ...def, ...rt.theme.interieur };

    // --- Peinture de coque : ouvertures et intérieur.
    const u = asset.cabin.uniforms;
    spec.windows.slice(0, MAX_CUTS).forEach((w, i) => {
      u.uCutMin.value[i].set(...w.min);
      u.uCutMax.value[i].set(...w.max);
      u.uCutWall.value[i] = w.open ? 1 : 0;
    });
    u.uCutCount.value = Math.min(MAX_CUTS, spec.windows.length);
    u.uInMin.value.set(...spec.interior.min);
    u.uInMax.value.set(...spec.interior.max);
    u.uInCenter.value.set(...spec.interior.center);
    if (spec.interior.extra) {
      u.uIn2Min.value.set(...spec.interior.extra.min);
      u.uIn2Max.value.set(...spec.interior.extra.max);
    }
    u.uInterior.value = 1;
    u.uWall.value.set(it.parois);
    u.uFloor.value.set(it.sol);
    u.uWallPattern.value = PATTERN[it.motif ?? 'uni'];

    // --- VHF déplacée (si besoin) ; pouf aux couleurs du joueur.
    asset.hull.traverse((o) => {
      if (spec.vhfShift && /^VHF/.test(o.name)) o.position.add(new THREE.Vector3(...spec.vhfShift));
      const m = o as THREE.Mesh;
      if (m.isMesh && it.pouf && (m.material as THREE.Material).name === 'beanbag texture') {
        const mat = (m.material as THREE.MeshStandardMaterial).clone();
        mat.color.set(it.pouf);
        this.disposables.push(mat);
        m.material = mat;
      }
    });

    this.buildPanes(asset);
    if (spec.canopy) this.buildCanopy(spec.canopy, asset, it.capote ?? def.capote!);
    this.light = new THREE.PointLight(it.lumiere, 0, 4, 2);
    this.light.position.set(...spec.lamp);
    this.group.add(this.light);
    this.dayLight = new THREE.PointLight('#e4ecf4', 0, 4.5, 1.2);
    this.dayLight.position.set(...spec.glow);
    this.group.add(this.dayLight);
    this.led = new THREE.MeshBasicMaterial({ color: it.lumiere });
    this.buildFurniture(it.siege, it.parois);
    for (const m of it.mascottes ?? []) this.addMascot(m, it.lumiere);
    this.placeImages(asset, rt, it.images ?? []);
  }

  // ------------------------------------------------------------------ Vitres
  /** Vitre : géométrie (avec uv de la carte des gouttes), matériaux extérieur et intérieur. */
  private addPane(name: string, geo: THREE.BufferGeometry, size: THREE.Vector2, box: THREE.Box3, uAxis: THREE.Vector3, down: THREE.Vector3, gain: number, vinyl: boolean) {
    const field = new DropField();
    field.resize(Math.max(8, Math.round(size.x * PX_PER_M)), Math.max(8, Math.round(size.y * PX_PER_M)), DROP_SCALE);
    const outside = clipped(box, new THREE.MeshPhysicalMaterial({
      color: vinyl ? '#1c2328' : '#0c1319',
      roughness: vinyl ? 0.12 : 0.04,
      metalness: 0.1,
      transparent: true,
      opacity: vinyl ? 0.42 : 0.62,
      clearcoat: 1,
      side: THREE.DoubleSide,
      polygonOffset: true,
      polygonOffsetFactor: -1,
      polygonOffsetUnits: -4,
    }));
    const inside = glassMaterial(field, size, box, vinyl ? 0.012 : 0.03);
    const mesh = new THREE.Mesh(geo, outside);
    mesh.renderOrder = 3;
    this.group.add(mesh);
    this.disposables.push(geo, outside, inside, field.tex);
    geo.computeBoundingBox();
    const center = geo.boundingBox!.getCenter(new THREE.Vector3());
    this.panes.push({ name, mesh, field, outside, inside, center, size, uAxis: uAxis.normalize(), down: down.normalize(), gain });
  }

  /** Vitres découpées dans la coque : triangles tournés vers l'extérieur de l'abri. */
  private buildPanes(asset: BoatAsset) {
    const material = asset.cabin.material;
    for (const w of this.spec.windows) {
      if (w.open) continue;
      // Tous les triangles qui touchent l'ouverture ; le verre est ensuite découpé au pixel près par la
      // même boîte que la coque : il remplit exactement le trou.
      const box = new THREE.Box3(new THREE.Vector3(...w.min), new THREE.Vector3(...w.max));
      const center = new THREE.Vector3(...this.spec.interior.center);
      const pos: number[] = [];
      const nor: number[] = [];
      asset.hull.traverse((o) => {
        const m = o as THREE.Mesh;
        if (!m.isMesh || (material && m.material !== material)) return;
        const g = m.geometry;
        g.computeBoundingBox();
        if (!g.boundingBox!.intersectsBox(box)) return;
        collect(g, box, center, pos, nor);
      });
      if (!pos.length) continue;
      const geo = new THREE.BufferGeometry();
      geo.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
      geo.setAttribute('normal', new THREE.Float32BufferAttribute(nor, 3));
      // Coordonnées de la carte des gouttes : axes de la vitre, en mètres → [0, 1].
      const lo = new THREE.Vector3(...w.min);
      const hi = new THREE.Vector3(...w.max);
      const size = new THREE.Vector2(hi[w.u[0]] - lo[w.u[0]], hi[w.v[0]] - lo[w.v[0]]);
      const uv: number[] = [];
      for (let i = 0; i < pos.length; i += 3) {
        const p = new THREE.Vector3(pos[i], pos[i + 1], pos[i + 2]);
        const a = (p[w.u[0]] - lo[w.u[0]]) / size.x;
        const b = (p[w.v[0]] - lo[w.v[0]]) / size.y;
        const cu = w.u[1] > 0 ? a : 1 - a;
        const cv = w.v[1] > 0 ? b : 1 - b; // 0 = haut de la carte
        uv.push(cu, 1 - cv);
      }
      geo.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2));
      this.addPane(w.name, geo, size, box, axisVec(w.u), new THREE.Vector3(...w.down), w.gain, false);
    }
  }

  /**
   * Capote : surface réglée entre trois profils (bord avant collé au roof, deux arceaux), toile partout
   * sauf aux fenêtres (trois devant, une de chaque côté), qui deviennent des vitres souples.
   * Paramètres : s ∈ [-1, 1] en travers (bâbord → tribord), t ∈ [0, 2] de l'avant vers l'arrière.
   */
  private buildCanopy(c: CanopySpec, asset: BoatAsset, color: string) {
    // Bord avant : la surface du roof, relevée par lancer de rayon (repère bateau).
    asset.hull.updateMatrixWorld(true);
    const toBoat = asset.hull.matrixWorld.clone().invert();
    const ray = new THREE.Raycaster();
    const roofAt = (x: number) => {
      const o = new THREE.Vector3(x, 4, c.z[0]).applyMatrix4(asset.hull.matrixWorld);
      ray.set(o, new THREE.Vector3(0, -1, 0).transformDirection(asset.hull.matrixWorld));
      const hit = ray.intersectObject(asset.hull, true)[0];
      return hit ? hit.point.applyMatrix4(toBoat).y : c.base;
    };
    const NS = 48;
    const NT = 24;
    // Les côtés du bord avant rentrent un peu (le roof est moins large que les hiloires).
    const w0 = c.halfWidth * 0.97;
    const front = (s: number) => roofAt(s * w0) + 0.015;
    const arch = (s: number, top: number, base = c.base) => {
      // Arceau : flancs presque droits, dessus arrondi (super-ellipse).
      const k = Math.pow(Math.max(0, 1 - Math.pow(Math.abs(s), 3)), 1 / 3);
      return base + (top - base) * k;
    };
    const frontY = new Map<number, number>();
    const frontAt = (s: number) => {
      let y = frontY.get(s);
      if (y === undefined) frontY.set(s, (y = front(s)));
      return y;
    };
    const point = (s: number, t: number): THREE.Vector3 => {
      if (t <= 1) {
        // Bord avant → premier arceau : la face avant, inclinée.
        const y0 = frontAt(s);
        const y1 = arch(s, c.top[0]);
        return new THREE.Vector3(s * THREE.MathUtils.lerp(w0, c.halfWidth, t), THREE.MathUtils.lerp(y0, y1, t), THREE.MathUtils.lerp(c.z[0], c.z[1], t));
      }
      const k = t - 1;
      const top = THREE.MathUtils.lerp(c.top[0], c.top[1], k);
      // Toile tendue : un léger creux entre les arceaux.
      const sag = c.rigid ? 0 : Math.sin(k * Math.PI) * 0.015;
      return new THREE.Vector3(s * c.halfWidth, arch(s, top, THREE.MathUtils.lerp(c.base, c.baseAft ?? c.base, k)) - sag, THREE.MathUtils.lerp(c.z[1], c.z[2], k));
    };
    // Fenêtres (zones en s, t) : u, v de la carte des gouttes (v = 0 en haut de la vitre).
    type Win = CanopyWindow;
    const wins: Win[] = c.windows ?? CANOPY_WINDOWS;
    const winOf = (s: number, t: number) => wins.findIndex((w) => s >= w.s[0] - 1e-6 && s <= w.s[1] + 1e-6 && t >= w.t[0] - 1e-6 && t <= w.t[1] + 1e-6);
    const sOf = (i: number) => (i / NS) * 2 - 1;
    const tOf = (j: number) => (j / NT) * 2;
    // Grille : les bords des fenêtres tombent sur des lignes de la grille.
    const ss = new Set<number>(Array.from({ length: NS + 1 }, (_, i) => sOf(i)));
    const ts = new Set<number>(Array.from({ length: NT + 1 }, (_, j) => tOf(j)));
    for (const w of wins) {
      w.s.forEach((v) => ss.add(v));
      w.t.forEach((v) => ts.add(v));
    }
    const S = [...ss].sort((a, b) => a - b);
    const Tt = [...ts].sort((a, b) => a - b);
    const fabric: number[] = [];
    const glass: number[][] = wins.map(() => []);
    const glassUv: number[][] = wins.map(() => []);
    const quad = (out: number[], a: THREE.Vector3, b: THREE.Vector3, cc: THREE.Vector3, d: THREE.Vector3) => out.push(...a.toArray(), ...b.toArray(), ...cc.toArray(), ...a.toArray(), ...cc.toArray(), ...d.toArray());
    const winUv = (w: Win, s: number, t: number): [number, number] => {
      const a = (s - w.s[0]) / (w.s[1] - w.s[0]);
      const b = (t - w.t[0]) / (w.t[1] - w.t[0]);
      if (!w.side) return [a, b]; // face avant : le haut de la vitre est vers l'arrière (t grand)
      // Côtés : carte horizontale le long du bateau, verticale vers le bas du flanc (|s| grand).
      return s > 0 ? [b, 1 - a] : [1 - b, a];
    };
    for (let j = 0; j < Tt.length - 1; j++) {
      for (let i = 0; i < S.length - 1; i++) {
        const s0 = S[i], s1 = S[i + 1], t0 = Tt[j], t1 = Tt[j + 1];
        const a = point(s0, t0), b = point(s1, t0), cc = point(s1, t1), d = point(s0, t1);
        const wi = winOf((s0 + s1) / 2, (t0 + t1) / 2);
        if (wi < 0) {
          quad(fabric, a, b, cc, d);
          continue;
        }
        quad(glass[wi], a, b, cc, d);
        const w = wins[wi];
        for (const [sv, tv] of [[s0, t0], [s1, t0], [s1, t1], [s0, t0], [s1, t1], [s0, t1]]) glassUv[wi].push(...winUv(w, sv, tv));
      }
    }
    // Toile.
    const fgeo = new THREE.BufferGeometry();
    fgeo.setAttribute('position', new THREE.Float32BufferAttribute(fabric, 3));
    fgeo.computeVertexNormals();
    const cloth = new THREE.MeshStandardMaterial({ color, roughness: c.rigid ? 0.75 : 0.95, side: THREE.DoubleSide });
    const fmesh = new THREE.Mesh(fgeo, cloth);
    fmesh.castShadow = fmesh.receiveShadow = true;
    this.group.add(fmesh);
    this.disposables.push(fgeo, cloth);
    // Arceaux inox (sous la toile) et ralingue du bord arrière.
    const metal = new THREE.MeshStandardMaterial({ color: '#c3cad2', roughness: 0.25, metalness: 0.9 });
    this.disposables.push(metal);
    for (const t of c.rigid ? [2] : [1, 2]) {
      const pts = Array.from({ length: 33 }, (_, i) => point(-1 + (i / 32) * 2, t).add(new THREE.Vector3(0, -0.02, t === 2 ? -0.02 : 0)));
      const tube = new THREE.Mesh(new THREE.TubeGeometry(new THREE.CatmullRomCurve3(pts), 64, t === 2 ? (c.rigid ? 0.025 : 0.014) : 0.012, 8), t === 2 ? cloth : metal);
      tube.castShadow = true;
      this.disposables.push(tube.geometry);
      this.group.add(tube);
    }
    // Vitres souples.
    wins.forEach((w, wi) => {
      if (!glass[wi].length) return;
      const geo = new THREE.BufferGeometry();
      geo.setAttribute('position', new THREE.Float32BufferAttribute(glass[wi], 3));
      geo.setAttribute('uv', new THREE.Float32BufferAttribute(glassUv[wi], 2));
      geo.computeVertexNormals();
      // Taille, axes de la carte : depuis les coins de la vitre.
      const P = (uu: number, vv: number) => {
        // Inverse de winUv : (u, v) → (s, t).
        let a: number, b: number;
        if (!w.side) [a, b] = [uu, vv];
        else if (w.s[0] > 0) [b, a] = [uu, 1 - vv];
        else [b, a] = [1 - uu, vv];
        return point(THREE.MathUtils.lerp(w.s[0], w.s[1], a), THREE.MathUtils.lerp(w.t[0], w.t[1], b));
      };
      const size = new THREE.Vector2(P(0, 0.5).distanceTo(P(1, 0.5)), P(0.5, 0).distanceTo(P(0.5, 1)));
      const uAxis = P(1, 0.5).sub(P(0, 0.5));
      const down = P(0.5, 0).sub(P(0.5, 1)); // uv.y = 0 : bas de la carte
      this.addPane(w.name, geo, size, EVERYWHERE, uAxis, down, w.gain, true);
    });
  }

  /** Vue de l'intérieur : vitres rendues à part, en réfractant l'image (renderGlass). */
  setInside(inside: boolean) {
    if (inside === this.inside) return;
    this.inside = inside;
    for (const p of this.panes) {
      p.mesh.material = inside ? p.inside : p.outside;
      if (inside) p.mesh.layers.set(2);
      else p.mesh.layers.set(0);
      if (!inside) p.field.clear();
    }
  }

  // ------------------------------------------------------------------ Aménagement
  private buildFurniture(fabric: string, wall: string) {
    const s = this.spec;
    const seatMat = new THREE.MeshStandardMaterial({ color: fabric, roughness: 0.92 });
    const shellMat = new THREE.MeshStandardMaterial({ color: '#15181c', roughness: 0.45, metalness: 0.2 });
    const metal = new THREE.MeshStandardMaterial({ color: '#9aa3ad', roughness: 0.3, metalness: 0.9 });
    this.disposables.push(seatMat, shellMat, metal, this.led);
    const box = (w: number, h: number, d: number, r: number, mat: THREE.Material) => {
      const g = new RoundedBoxGeometry(w, h, d, 3, r);
      this.disposables.push(g);
      const m = new THREE.Mesh(g, mat);
      m.castShadow = m.receiveShadow = true;
      return m;
    };

    // Sièges baquets : coque carbone, assise et dossier rembourrés, appui-tête, joues.
    if (s.seats) {
      const { y: sy, z: sz, floor } = s.seats;
      for (const side of [-1, 1]) {
        const seat = new THREE.Group();
        seat.position.set(side * s.seatX, sy, sz);
        const pedestal = box(0.18, sy - floor, 0.3, 0.02, shellMat);
        pedestal.position.y = -(sy - floor) / 2 - 0.05;
        const shell = box(0.5, 0.08, 0.5, 0.03, shellMat);
        shell.position.y = -0.05;
        const cushion = box(0.44, 0.07, 0.44, 0.03, seatMat);
        cushion.position.y = 0.01;
        const back = box(0.46, 0.62, 0.08, 0.03, shellMat);
        back.position.set(0, 0.33, 0.25);
        back.rotation.x = -0.18;
        const pad = box(0.38, 0.5, 0.05, 0.025, seatMat);
        pad.position.set(0, 0.32, 0.2);
        pad.rotation.x = -0.18;
        const head = box(0.26, 0.16, 0.08, 0.03, seatMat);
        head.position.set(0, 0.74, 0.32);
        head.rotation.x = -0.18;
        seat.add(pedestal, shell, cushion, back, pad, head);
        for (const k of [-1, 1]) {
          const bolster = box(0.06, 0.2, 0.42, 0.025, seatMat);
          bolster.position.set(k * 0.23, 0.08, 0.02);
          seat.add(bolster);
        }
        this.group.add(seat);
      }
    }

    // Coussin posé sur l'assise du bateau.
    if (s.cushion) {
      const c = s.cushion;
      const cushion = box(c.width, 0.07, c.depth, 0.03, seatMat);
      cushion.position.set(0, c.y + 0.035, c.z);
      cushion.rotation.x = c.slope;
      this.group.add(cushion);
      if (c.floor !== undefined) {
        // Coffre sous le coussin, du plancher à l'assise.
        const h = c.y - 0.04 - c.floor;
        const chest = box(c.width - 0.06, h, c.depth - 0.06, 0.03, shellMat);
        chest.position.set(0, c.floor + h / 2, c.z);
        this.group.add(chest);
      }
    }

    // Console centrale et joystick du pilote automatique.
    if (s.joystick && s.seats) {
      const { y: sy, z: sz, floor } = s.seats;
      const ch = sy - 0.03 - floor;
      const console = box(0.24, ch, 0.55, 0.03, shellMat);
      console.position.set(0, floor + ch / 2, sz - 0.15);
      this.group.add(console);
      const stick = new THREE.Group();
      stick.position.set(0, sy - 0.02, sz - 0.28);
      const boot = new THREE.Mesh(new THREE.SphereGeometry(0.045, 16, 8, 0, Math.PI * 2, 0, Math.PI / 2), shellMat);
      const rod = new THREE.Mesh(new THREE.CylinderGeometry(0.012, 0.012, 0.14, 8), metal);
      rod.position.y = 0.07;
      const knob = new THREE.Mesh(new THREE.SphereGeometry(0.028, 16, 12), new THREE.MeshStandardMaterial({ color: '#c8342b', roughness: 0.4 }));
      knob.position.y = 0.15;
      this.disposables.push(boot.geometry, rod.geometry, knob.geometry, knob.material as THREE.Material);
      stick.add(boot, rod, knob);
      this.joystick = stick;
      this.group.add(stick);
    }

    // Planche de bord : tablette inclinée sous la vitre avant.
    const d = s.dash;
    if (d) {
      const dashMat = new THREE.MeshStandardMaterial({ color: '#2a2f35', roughness: 0.7 });
      this.disposables.push(dashMat);
      const dash = box(d.halfWidth * 2, 0.06, 0.34, 0.02, dashMat);
      dash.position.set(0, d.y - 0.12, d.z + 0.15);
      dash.rotation.x = 0.55;
      const front = box(d.halfWidth * 2, 0.3, 0.04, 0.015, shellMat);
      front.position.set(0, d.y - 0.3, d.z + 0.27);
      this.group.add(dash, front);
      this.dashFront = front;
      // Fond du pare-brise : habillage entre la cloison et l'avant de la vitre (cache le dessous du roof).
      const w0 = s.windows[0];
      if (w0 && d.lining !== false) {
        const lining = new THREE.MeshStandardMaterial({ color: wall, roughness: 0.75 });
        this.disposables.push(lining);
        const under = box(w0.max[0] - w0.min[0] + 0.1, 0.03, d.z - w0.min[2] + 0.05, 0.01, lining);
        under.position.set(0, w0.min[1] - 0.04, (d.z + w0.min[2]) / 2);
        this.group.add(under);
      }
    }

    // Écrans.
    for (const sc of s.screens) {
      const q = new THREE.Quaternion().setFromEuler(new THREE.Euler(sc.tilt, sc.yaw, 0, 'YXZ'));
      const pos = new THREE.Vector3(...sc.pos);
      if (sc.arm) {
        const arm = box(0.05, 0.16, 0.04, 0.01, shellMat);
        arm.position.copy(pos).add(new THREE.Vector3(0, -0.12, -0.02));
        this.group.add(arm);
      }
      this.screens.push({ kind: sc.kind, position: pos, quaternion: q, width: 0.3, height: 0.19 });
    }

    // Main courante avec un ruban de LED (éclairage de nuit).
    const r = s.rail;
    if (r) {
      const tube = new THREE.Mesh(new THREE.CylinderGeometry(0.016, 0.016, r.halfWidth * 2, 12), metal);
      tube.rotation.z = Math.PI / 2;
      tube.position.set(0, r.y, r.z);
      const strip = new THREE.Mesh(new THREE.BoxGeometry(r.halfWidth * 1.6, 0.008, 0.02), this.led);
      strip.position.set(0, r.y + 0.045, r.z + 0.06);
      this.disposables.push(tube.geometry, strip.geometry);
      this.group.add(tube, strip);
    } else if (s.canopy) {
      // Sous la capote : ruban de LED le long du premier arceau.
      const c = s.canopy;
      const strip = new THREE.Mesh(new THREE.BoxGeometry(0.7, 0.008, 0.02), this.led);
      strip.position.set(0, c.top[0] - 0.035, c.z[1] + 0.03);
      this.disposables.push(strip.geometry);
      this.group.add(strip);
    }
  }

  // ------------------------------------------------------------------ Objets du joueur
  private addMascot(kind: Mascot, lightColor: string) {
    const s = this.spec;
    const mat = (color: string, rough = 0.7) => {
      const m = new THREE.MeshStandardMaterial({ color, roughness: rough });
      this.disposables.push(m);
      return m;
    };
    const mesh = (g: THREE.BufferGeometry, m: THREE.Material) => {
      this.disposables.push(g);
      const x = new THREE.Mesh(g, m);
      x.castShadow = true;
      return x;
    };
    // Posé sur la tablette, côté bâbord (le perroquet), tribord (coquillage), au centre (nounours).
    const onDash = (x: number) => new THREE.Vector3(x, s.shelf.y, s.shelf.z);
    if (kind === 'perroquet') {
      const g = new THREE.Group();
      const green = mat('#1f9d55');
      const body = mesh(new THREE.SphereGeometry(0.045, 16, 12), green);
      body.scale.set(1, 1.5, 1);
      body.position.y = 0.07;
      const head = mesh(new THREE.SphereGeometry(0.035, 16, 12), mat('#d63a2f'));
      head.position.set(0, 0.15, 0.01);
      const beak = mesh(new THREE.ConeGeometry(0.014, 0.035, 10), mat('#f1c232', 0.4));
      beak.position.set(0, 0.145, 0.045);
      beak.rotation.x = Math.PI / 2 + 0.5;
      const tail = mesh(new THREE.ConeGeometry(0.025, 0.12, 10), mat('#2463c7'));
      tail.position.set(0, 0.02, -0.04);
      tail.rotation.x = -2.6;
      const wingL = mesh(new THREE.SphereGeometry(0.03, 12, 8), mat('#2463c7'));
      wingL.scale.set(0.4, 1.3, 1);
      wingL.position.set(0.04, 0.07, -0.005);
      const wingR = wingL.clone();
      wingR.position.x = -0.04;
      const eyeM = mat('#111111', 0.2);
      for (const k of [-1, 1]) {
        const e = mesh(new THREE.SphereGeometry(0.007, 8, 6), eyeM);
        e.position.set(k * 0.024, 0.16, 0.025);
        g.add(e);
      }
      g.add(body, head, beak, tail, wingL, wingR);
      g.position.copy(onDash(-s.shelf.halfWidth * 0.86));
      g.rotation.y = Math.PI + 0.5; // il regarde le barreur
      g.scale.setScalar(0.8);
      this.group.add(g);
    } else if (kind === 'nounours') {
      const g = new THREE.Group();
      const fur = mat('#8b5a2b', 0.95);
      const body = mesh(new THREE.SphereGeometry(0.05, 16, 12), fur);
      body.position.y = 0.05;
      const head = mesh(new THREE.SphereGeometry(0.04, 16, 12), fur);
      head.position.y = 0.12;
      for (const k of [-1, 1]) {
        const ear = mesh(new THREE.SphereGeometry(0.014, 10, 8), fur);
        ear.position.set(k * 0.03, 0.155, 0);
        const arm = mesh(new THREE.SphereGeometry(0.018, 10, 8), fur);
        arm.position.set(k * 0.05, 0.06, 0.015);
        g.add(ear, arm);
      }
      const snout = mesh(new THREE.SphereGeometry(0.016, 10, 8), mat('#d8b48a'));
      snout.position.set(0, 0.115, 0.035);
      g.add(body, head, snout);
      g.position.copy(onDash(0.05));
      g.rotation.y = Math.PI;
      this.group.add(g);
    } else if (kind === 'coquillage') {
      // Coquille Saint-Jacques : éventail de côtes, nacré.
      const shape = new THREE.Shape();
      shape.moveTo(0, 0);
      for (let i = 0; i <= 24; i++) {
        const a = Math.PI * (0.15 + 0.7 * (i / 24));
        const r = 0.07 * (1 + 0.06 * Math.cos(i * Math.PI));
        shape.lineTo(Math.cos(a) * r, Math.sin(a) * r);
      }
      shape.lineTo(0, 0);
      const geo = new THREE.ExtrudeGeometry(shape, { depth: 0.012, bevelEnabled: true, bevelSize: 0.006, bevelThickness: 0.008, bevelSegments: 2 });
      const shell = mesh(geo, new THREE.MeshPhysicalMaterial({ color: '#f3e4dc', roughness: 0.25, iridescence: 1, iridescenceIOR: 1.5 }));
      this.disposables.push(shell.material as THREE.Material);
      shell.rotation.x = -1.2;
      shell.position.copy(onDash(s.shelf.halfWidth * 0.8));
      this.group.add(shell);
    } else if (kind === 'lanterne') {
      // Lanterne suspendue sous la casquette : elle se balance avec le bateau, et s'allume la nuit.
      const pivot = new THREE.Group();
      pivot.position.set(...s.hook);
      const brass = mat('#b0883a', 0.35);
      (brass as THREE.MeshStandardMaterial).metalness = 0.8;
      const chain = mesh(new THREE.CylinderGeometry(0.004, 0.004, 0.16, 6), brass);
      chain.position.y = -0.08;
      const cap = mesh(new THREE.ConeGeometry(0.05, 0.05, 12), brass);
      cap.position.y = -0.185;
      const glow = new THREE.MeshBasicMaterial({ color: lightColor, transparent: true, opacity: 0.9 });
      this.disposables.push(glow);
      const glass = mesh(new THREE.CylinderGeometry(0.035, 0.035, 0.09, 12), glow);
      glass.position.y = -0.255;
      const base = mesh(new THREE.CylinderGeometry(0.045, 0.05, 0.02, 12), brass);
      base.position.y = -0.31;
      for (let i = 0; i < 4; i++) {
        const bar = mesh(new THREE.CylinderGeometry(0.004, 0.004, 0.1, 4), brass);
        const a = (i / 4) * Math.PI * 2;
        bar.position.set(Math.cos(a) * 0.04, -0.255, Math.sin(a) * 0.04);
        pivot.add(bar);
      }
      const light = new THREE.PointLight(lightColor, 0, 3, 2);
      light.position.y = -0.255;
      pivot.add(chain, cap, glass, base, light);
      this.group.add(pivot);
      this.lantern = { pivot, vel: new THREE.Vector2(), ang: new THREE.Vector2(), glow, light };
    }
  }

  /** Images du joueur : collées sur la cloison ou une paroi latérale (point trouvé par lancer de rayon). */
  private placeImages(asset: BoatAsset, rt: ResolvedTheme, images: NonNullable<NonNullable<ResolvedTheme['theme']['interieur']>['images']>) {
    if (!images.length) return;
    const ray = new THREE.Raycaster();
    asset.hull.updateMatrixWorld(true);
    this.group.updateMatrixWorld(true);
    const s = this.spec;
    /** Premier point touché sur `root` (dont le repère est celui du bateau), et sa normale. */
    const cast = (root: THREE.Object3D, from: THREE.Vector3, dir: THREE.Vector3) => {
      const frame = root === asset.hull ? asset.hull : this.group;
      ray.set(from.clone().applyMatrix4(frame.matrixWorld), dir.clone().transformDirection(frame.matrixWorld));
      const hit = ray.intersectObject(root, true).find((h) => h.face);
      if (!hit || !hit.face) return null;
      return { p: hit.point.applyMatrix4(frame.matrixWorld.clone().invert()), n: hit.face.normal.clone(), d: hit.distance, dash: root !== asset.hull };
    };
    for (const im of images) {
      const img = rt.images.get(im.image);
      if (!img) continue;
      const [a, b] = im.position;
      let from: THREE.Vector3;
      let dir: THREE.Vector3;
      const sw = s.walls.side;
      if (im.mur === 'cloison' || !sw) {
        const f = s.walls.front;
        // Sans paroi latérale : bâbord / tribord sur le côté correspondant de la cloison.
        const x = im.mur === 'cloison' ? a : (im.mur === 'tribord' ? 0.6 : -0.6) + 0.3 * a;
        from = new THREE.Vector3(x * f.halfWidth, THREE.MathUtils.lerp(f.y0, f.y1, b), f.z);
        dir = new THREE.Vector3(0, 0, -1);
      } else {
        const side = im.mur === 'tribord' ? 1 : -1;
        from = new THREE.Vector3(0, THREE.MathUtils.lerp(sw.y0, sw.y1, b), THREE.MathUtils.lerp(sw.z0, sw.z1, (a + 1) / 2));
        dir = new THREE.Vector3(side, 0, 0);
      }
      // La planche de bord si le rayon la touche (elle est faite pour), sinon la coque.
      const hit = (this.dashFront && cast(this.dashFront, from, dir)) || cast(asset.hull, from, dir);
      if (!hit) continue;
      const { p, n, dash } = hit;
      if (n.dot(dir) > 0) n.negate();
      const tex = new THREE.Texture(img);
      tex.colorSpace = THREE.SRGBColorSpace;
      tex.needsUpdate = true;
      let w = im.taille;
      let h = (w * img.height) / img.width;
      if (dash && this.dashFront) {
        // Sur la planche de bord : réduite à sa hauteur, centrée dessus.
        const k = Math.min(1, 0.24 / h);
        w *= k;
        h *= k;
        p.y = this.dashFront.position.y;
      }
      const geo = new THREE.PlaneGeometry(w, h);
      const mat = new THREE.MeshStandardMaterial({ map: tex, transparent: true, roughness: 0.8, alphaTest: 0.05 });
      const m = new THREE.Mesh(geo, mat);
      m.position.copy(p).addScaledVector(n, 0.006);
      m.lookAt(m.position.clone().add(n));
      this.disposables.push(geo, mat, tex);
      this.group.add(m);
    }
  }

  // ------------------------------------------------------------------ Animation
  /**
   * @param boat repère du bateau (pour la gravité et le vent ressentis)
   * @param sprayAt embruns autour d'un point (repère scène)
   */
  update(dt: number, night: number, heading: number, awa: number, aws: number, rain: number, boat: THREE.Object3D, sprayAt: (p: THREE.Vector3) => number) {
    this.time += dt;
    this.night = night;
    const on = THREE.MathUtils.smoothstep(night, 0.4, 0.8);
    this.light.intensity = on * 0.45;
    this.dayLight.intensity = (1 - THREE.MathUtils.smoothstep(night, 0.3, 0.7)) * (this.inside ? 2.2 : 1);
    this.led.color.copy(this.light.color).multiplyScalar(0.03 + 0.97 * on);

    // Gravité et vent dans le repère bateau.
    boat.updateWorldMatrix(true, false);
    const inv = new THREE.Matrix4().copy(boat.matrixWorld).invert();
    const g = new THREE.Vector3(0, -1, 0).transformDirection(inv);
    const push = THREE.MathUtils.clamp((aws - 10) / 12, 0, 1.4);
    const a = THREE.MathUtils.degToRad(awa);
    const wind = new THREE.Vector3(-Math.sin(a) * 0.4, 0, 1).multiplyScalar(push);

    // Joystick : il suit les coups de barre du pilote (variations de cap).
    let dh = heading - this.prevHeading;
    dh = ((dh + 540) % 360) - 180;
    this.prevHeading = heading;
    if (dt > 0) this.helm += (THREE.MathUtils.clamp(dh / dt / 6, -1, 1) - this.helm) * (1 - Math.exp(-dt / 0.3));
    if (this.joystick) this.joystick.rotation.z = -this.helm * 0.35;

    // Lanterne : pendule soumis à la gravité ressentie.
    if (this.lantern) {
      const L = this.lantern;
      const k = 9.81 / 0.3;
      L.vel.x += (g.x * k - L.ang.x * k - L.vel.x * 0.6) * dt;
      L.vel.y += (g.z * k - L.ang.y * k - L.vel.y * 0.6) * dt;
      L.ang.addScaledVector(L.vel, dt);
      L.pivot.rotation.set(L.ang.y, 0, -L.ang.x);
      const flick = 0.85 + 0.1 * Math.sin(this.time * 13) + 0.05 * Math.sin(this.time * 29);
      L.light.intensity = on * 0.5 * flick;
      L.glow.color.copy(L.light.color).multiplyScalar(0.4 + 0.6 * on * flick);
    }

    // Gouttes sur les vitres (seulement vues de l'intérieur).
    if (!this.inside) return;
    for (const p of this.panes) {
      const world = p.center.clone().applyMatrix4(boat.matrixWorld);
      p.field.feed(dt, sprayAt(world), rain, p.gain);
      const f = g.clone().add(wind);
      let fx = f.dot(p.uAxis);
      let fy = f.dot(p.down);
      const l = Math.hypot(fx, fy) || 1;
      fx /= l;
      fy /= l;
      p.field.step(dt, { x: fx, y: fy });
    }
  }

  /** Vue de l'intérieur : après le rendu de la scène, les vitres réfractent l'image (et leurs gouttes). */
  renderGlass(renderer: THREE.WebGLRenderer, scene: THREE.Scene, camera: THREE.PerspectiveCamera) {
    if (!this.inside || !this.panes.length) return;
    renderer.getDrawingBufferSize(this.size);
    const W = this.size.x;
    const H = this.size.y;
    if (!this.sceneTex || this.sceneTex.image.width !== W || this.sceneTex.image.height !== H) {
      this.sceneTex?.dispose();
      this.sceneTex = new THREE.FramebufferTexture(W, H);
      this.sceneTex.minFilter = this.sceneTex.magFilter = THREE.LinearFilter;
    }
    renderer.copyFramebufferToTexture(this.sceneTex);
    const focal = H / (2 * Math.tan(THREE.MathUtils.degToRad(camera.fov) / 2));
    for (const p of this.panes) {
      const u = p.inside.uniforms;
      u.tScene.value = this.sceneTex;
      u.uRes.value.set(W, H);
      u.uFocal.value = focal;
      u.uSheet.value = p.field.sheet;
      u.uTime.value = this.time;
      u.uRefl.value.copy(this.light.color).multiplyScalar(0.02 + 0.12 * THREE.MathUtils.smoothstep(this.night, 0.4, 0.8));
    }
    const auto = renderer.autoClear;
    const tm = renderer.toneMapping;
    const layers = camera.layers.mask;
    // Pas de fond : la passe ne dessine que les vitres par-dessus l'image.
    const bg = scene.background;
    scene.background = null;
    renderer.autoClear = false;
    renderer.toneMapping = THREE.NoToneMapping;
    camera.layers.set(2);
    renderer.render(scene, camera);
    camera.layers.mask = layers;
    scene.background = bg;
    renderer.autoClear = auto;
    renderer.toneMapping = tm;
  }

  dispose() {
    this.group.removeFromParent();
    this.disposables.forEach((d) => d.dispose());
    this.sceneTex?.dispose();
  }
}

/** Verre vu de l'extérieur : découpé par la boîte d'ouverture (repère bateau). */
function clipped<T extends THREE.Material>(box: THREE.Box3, m: T): T {
  m.onBeforeCompile = (sh) => {
    sh.uniforms.uBoxMin = { value: box.min };
    sh.uniforms.uBoxMax = { value: box.max };
    sh.vertexShader = sh.vertexShader
      .replace('#include <common>', '#include <common>\nvarying vec3 vBoat;')
      .replace('#include <begin_vertex>', '#include <begin_vertex>\nvBoat = position;');
    sh.fragmentShader = sh.fragmentShader
      .replace('#include <common>', '#include <common>\nvarying vec3 vBoat;\nuniform vec3 uBoxMin, uBoxMax;')
      .replace('void main() {', 'void main() {\n  if (any(lessThan(vBoat, uBoxMin)) || any(greaterThan(vBoat, uBoxMax))) discard;');
  };
  m.customProgramCacheKey = () => 'glass-clipped';
  return m;
}

function axisVec([a, s]: [Axis, 1 | -1]): THREE.Vector3 {
  const v = new THREE.Vector3();
  v[a] = s;
  return v;
}

/** Triangles d'une géométrie dont le centre est dans la boîte et la normale tournée vers l'extérieur de l'abri. */
function collect(g: THREE.BufferGeometry, box: THREE.Box3, center: THREE.Vector3, pos: number[], nor: number[]) {
  const tri = new THREE.Triangle();
  const P = g.attributes.position;
  const N = g.attributes.normal;
  const idx = g.index;
  const count = idx ? idx.count : P.count;
  const c = new THREE.Vector3();
  const n = new THREE.Vector3();
  const v = [0, 0, 0];
  for (let t = 0; t < count; t += 3) {
    for (let k = 0; k < 3; k++) v[k] = idx ? idx.getX(t + k) : t + k;
    c.set(
      (P.getX(v[0]) + P.getX(v[1]) + P.getX(v[2])) / 3,
      (P.getY(v[0]) + P.getY(v[1]) + P.getY(v[2])) / 3,
      (P.getZ(v[0]) + P.getZ(v[1]) + P.getZ(v[2])) / 3,
    );
    tri.a.fromBufferAttribute(P, v[0]);
    tri.b.fromBufferAttribute(P, v[1]);
    tri.c.fromBufferAttribute(P, v[2]);
    if (!box.intersectsTriangle(tri)) continue;
    if (N) n.set(N.getX(v[0]) + N.getX(v[1]) + N.getX(v[2]), N.getY(v[0]) + N.getY(v[1]) + N.getY(v[2]), N.getZ(v[0]) + N.getZ(v[1]) + N.getZ(v[2])).normalize();
    if (n.dot(c.clone().sub(center).normalize()) < 0.1) continue;
    for (let k = 0; k < 3; k++) {
      pos.push(P.getX(v[k]), P.getY(v[k]), P.getZ(v[k]));
      nor.push(n.x, n.y, n.z);
    }
  }
}

/** Vitre vue de l'intérieur : l'image derrière, réfractée par les gouttes, sérigraphie noire, sel, reflets. */
/** @param frit largeur (m) de la bordure noire ; la trame de points s'étend sur autant au-delà. */
function glassMaterial(field: DropField, size: THREE.Vector2, box: THREE.Box3, frit: number): THREE.ShaderMaterial {
  return new THREE.ShaderMaterial({
    uniforms: {
      uBoxMin: { value: box.min },
      uFrit: { value: frit },
      uBoxMax: { value: box.max },
      tScene: { value: null },
      tDrops: { value: field.tex },
      uRes: { value: new THREE.Vector2(1, 1) },
      uFocal: { value: 1000 },
      uSize: { value: size },
      uMap: { value: new THREE.Vector2(field.canvas.width, field.canvas.height) },
      uRmax: { value: field.rmax },
      uSheet: { value: 0 },
      uTime: { value: 0 },
      uRefl: { value: new THREE.Color(0, 0, 0) },
    },
    vertexShader: /* glsl */ `
      varying vec2 vUv;
      varying vec3 vView;
      varying vec3 vN;
      varying vec3 vBoat;
      void main() {
        vUv = uv;
        vBoat = position;
        vec4 mv = modelViewMatrix * vec4(position, 1.0);
        vView = mv.xyz;
        vN = normalize(normalMatrix * normal);
        gl_Position = projectionMatrix * mv;
      }`,
    fragmentShader: /* glsl */ `
      uniform sampler2D tScene, tDrops;
      uniform vec2 uRes, uSize, uMap;
      uniform float uFocal, uRmax, uSheet, uTime, uFrit;
      uniform vec3 uRefl, uBoxMin, uBoxMax;
      varying vec2 vUv;
      varying vec3 vView;
      varying vec3 vN;
      varying vec3 vBoat;
      float hash(vec2 p) { return fract(sin(dot(p, vec2(41.3, 289.1))) * 43758.5); }
      float noise(vec2 p) {
        vec2 i = floor(p), f = fract(p);
        f = f * f * (3.0 - 2.0 * f);
        return mix(mix(hash(i), hash(i + vec2(1, 0)), f.x), mix(hash(i + vec2(0, 1)), hash(i + vec2(1, 1)), f.x), f.y);
      }
      vec3 tap(vec2 uv, float r) {
        vec2 px = 1.0 / uRes;
        vec3 c = texture2D(tScene, uv).rgb * 0.4;
        c += texture2D(tScene, uv + vec2(r, 0.0) * px).rgb * 0.15;
        c += texture2D(tScene, uv - vec2(r, 0.0) * px).rgb * 0.15;
        c += texture2D(tScene, uv + vec2(0.0, r) * px).rgb * 0.15;
        c += texture2D(tScene, uv - vec2(0.0, r) * px).rgb * 0.15;
        return c;
      }
      void main() {
        if (any(lessThan(vBoat, uBoxMin)) || any(greaterThan(vBoat, uBoxMax))) discard;
        vec2 suv = gl_FragCoord.xy / uRes;
        // Voile d'eau : l'image ondule.
        if (uSheet > 0.001) {
          vec2 q = vUv * uSize * vec2(5.0, 3.0) + vec2(0.0, uTime * 0.8);
          suv += (vec2(noise(q), noise(q + 7.3)) - 0.5) * 0.02 * uSheet;
        }
        vec3 col = uSheet > 0.001 ? tap(suv, 2.0 * uSheet) : texture2D(tScene, suv).rgb;
        // Verre légèrement teinté, reflets (éclairage intérieur la nuit) plus forts en incidence rasante.
        col *= vec3(0.86, 0.9, 0.9);
        float fr = pow(1.0 - abs(dot(normalize(vN), normalize(-vView))), 4.0);
        col += uRefl * (0.15 + fr);
        // Sel séché : voile blanchâtre en traînées.
        vec2 m = vUv * uSize;
        float salt = smoothstep(0.55, 0.9, noise(m * vec2(4.0, 14.0))) * smoothstep(0.3, 0.8, noise(m * 1.3 + 3.1));
        col = mix(col, vec3(0.82, 0.85, 0.86), 0.07 * salt);

        // Gouttes : chaque goutte réfracte l'image (direction ramenée de la carte à l'écran).
        vec4 d = texture2D(tDrops, vUv);
        float a = d.a;
        if (a > 0.003) {
          vec2 na = d.rg * 2.0 - a;              // carte : x à droite, y vers le bas
          vec2 nC = na / max(a, 0.05);
          vec2 offMap = -nC * 2.2 * uRmax;       // px de la carte
          vec2 offUv = vec2(offMap.x / uMap.x, -offMap.y / uMap.y);
          mat2 J = mat2(dFdx(vUv), dFdy(vUv));   // uv par pixel d'écran
          vec2 offPx = abs(determinant(J)) > 1e-12 ? inverse(J) * offUv : vec2(0.0);
          offPx = clamp(offPx, -80.0, 80.0);
          vec3 refr = tap(clamp(suv + offPx / uRes * smoothstep(0.0, 0.5, a), 0.0, 1.0), 1.5);
          float len = length(na / max(a, 0.3));
          float rim = smoothstep(0.35, 0.95, len) * smoothstep(0.02, 0.12, len);
          vec3 dc = refr * (1.0 - 0.4 * rim) + vec3(0.03) * rim;
          float spec = pow(max(dot(normalize(vec3(nC * vec2(1.0, -1.0) * 2.0, 1.0)), normalize(vec3(-0.4, 0.6, 0.7))), 0.0), 40.0);
          dc += vec3(1.0, 0.98, 0.95) * spec * 0.8;
          col = mix(col, dc, a);
        }
        // Sérigraphie noire du bord (frit), puis trame de points qui s'estompe.
        float edge = min(min(m.x, uSize.x - m.x), min(m.y, uSize.y - m.y));
        float dots = step(length(fract(m * 220.0) - 0.5), 0.5 * (1.0 - smoothstep(uFrit * 1.15, uFrit * 2.0, edge)));
        float frit = max(1.0 - smoothstep(uFrit, uFrit * 1.15, edge), dots);
        col = mix(col, vec3(0.015), frit);
        gl_FragColor = vec4(col, 1.0);
      }`,
    side: THREE.DoubleSide,
    depthWrite: false,
    polygonOffset: true,
    polygonOffsetFactor: -1,
    polygonOffsetUnits: -4,
  });
}
