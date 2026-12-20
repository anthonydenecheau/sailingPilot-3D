import * as THREE from 'three';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { MeshoptDecoder } from 'three/addons/libs/meshopt_decoder.module.js';
import { hullVolume, type HullVolume } from './hull-volume';
import type { BoatType, SailKind } from '../data/types';
import type { SailShape } from './sail';
import { defaultTheme, FINISH, type ResolvedTheme } from '../themes/theme';
import { hullTexture, type HullDims } from '../themes/paint';

/**
 * Modèles 3D détaillés des bateaux (GLB dans public/models/boats/<type>.glb).
 *
 * Les fichiers sont compressés par assets-sources/compression/compresser.mjs (qui retire aussi les pièces de SKIP).
 * Ils sont à l'échelle réelle, étrave vers -X, haut = Y. On les ramène au repère bateau
 * (X = tribord, Y = haut, -Z = avant, coque centrée sur l'origine) et on trie les pièces :
 *  - coque, pont, mât, flotteurs, accastillage : fixes ;
 *  - bôme : tourne autour du mât ; quille : bascule (IMOCA) ; foils : séparés bâbord / tribord ;
 *  - voiles du fichier : figées (exportées sans leur animation), elles ne sont pas affichées mais
 *    servent à caler les voiles animées (points d'amure, de drisse, longueur de bordure, rond de chute).
 */

export interface BoatAsset {
  /** Pièces fixes (coque, mât, accastillage…). */
  hull: THREE.Group;
  /** Bôme, à faire tourner autour de l'axe du mât (pivot à l'origine du groupe). */
  boom: THREE.Group;
  /** Quille, pivot à l'emplanture (axe longitudinal). */
  keel: THREE.Group | null;
  /** Foils séparés : pivot à la sortie de coque. */
  foils: { obj: THREE.Group; side: -1 | 1 }[];
  rig: RigGeometry;
  /** Intérieur des coques, où la mer est effacée. */
  volume: HullVolume | null;
  /** Réglages de la peinture de coque pour un abri (ouvertures des vitres, peinture intérieure). */
  cabin: HullCabin;
  dispose(): void;
}

/**
 * Abri (cockpit fermé) dans la peinture de coque :
 *  - ouvertures : la coque n'est pas dessinée dans ces boîtes (repère bateau), on y pose des vitres ;
 *  - intérieur : dans la boîte de l'abri, les faces tournées vers son centre prennent la peinture intérieure.
 */
export interface HullCabin {
  /** Matériau de la coque (les vitres sont prises dans ses triangles). */
  material: THREE.Material | null;
  uniforms: {
    uCutMin: { value: THREE.Vector3[] };
    uCutMax: { value: THREE.Vector3[] };
    uCutCount: { value: number };
    /** 1 : descente ; près des montants, seule la paroi face à l'arrière est découpée, pas les flancs. */
    uCutWall: { value: number[] };
    uInMin: { value: THREE.Vector3 };
    uInMax: { value: THREE.Vector3 };
    /** Seconde boîte d'intérieur (vide si min > max). */
    uIn2Min: { value: THREE.Vector3 };
    uIn2Max: { value: THREE.Vector3 };
    uInCenter: { value: THREE.Vector3 };
    uInterior: { value: number };
    uWall: { value: THREE.Color };
    uFloor: { value: THREE.Color };
    /** 0 uni, 1 bois, 2 carbone, 3 nacre. */
    uWallPattern: { value: number };
  };
}

export const MAX_CUTS = 4;

function newCabin(): HullCabin {
  return {
    material: null,
    uniforms: {
      uCutMin: { value: Array.from({ length: MAX_CUTS }, () => new THREE.Vector3()) },
      uCutMax: { value: Array.from({ length: MAX_CUTS }, () => new THREE.Vector3()) },
      uCutCount: { value: 0 },
      uCutWall: { value: new Array<number>(MAX_CUTS).fill(0) },
      uInMin: { value: new THREE.Vector3() },
      uInMax: { value: new THREE.Vector3() },
      uIn2Min: { value: new THREE.Vector3(1, 1, 1) },
      uIn2Max: { value: new THREE.Vector3(0, 0, 0) },
      uInCenter: { value: new THREE.Vector3() },
      uInterior: { value: 0 },
      uWall: { value: new THREE.Color('#d9dcde') },
      uFloor: { value: new THREE.Color('#5d636b') },
      uWallPattern: { value: 0 },
    },
  };
}

export interface RigGeometry {
  deckY: number;
  /** Étrave et tableau arrière (z). */
  bowZ: number;
  sternZ: number;
  /** Bout-dehors (pointe). */
  sprit: THREE.Vector3;
  mastZ: number;
  mastTop: number;
  boomY: number;
  boomLen: number;
  main: SailShape;
  headsails: Partial<Record<SailKind, SailShape>>;
  /** Cockpit, repéré par ses winchs (et la VHF sur la cloison). */
  cockpit: CockpitGeometry | null;
}

export interface CockpitGeometry {
  /** Zone des winchs (repère bateau). */
  winches: THREE.Box3;
  /** Cloison avant du cockpit (z) : c'est là qu'on pose l'écran des instruments. */
  bulkheadZ: number;
}

/**
 * Peinture : les fichiers n'ont pas de livrée (coque d'un seul blanc, mât compris). Elle vient du thème :
 *  - bordé : texture dessinée (themes/paint.ts) projetée le long du bateau, une bande par côté ;
 *  - pont (faces horizontales près du livet) : couleur du thème, lattes en option ;
 *  - au-dessus du pont (mât, gréement, roof haut) : couleur du mât.
 */
function hullMaterial(rt: ResolvedTheme, d: HullDims, cabin: HullCabin): { mat: THREE.MeshStandardMaterial; tex: THREE.Texture } {
  const t = rt.theme;
  const f = FINISH[t.coque.finition ?? 'satin'];
  const tex = hullTexture(rt, d);
  const m = new THREE.MeshStandardMaterial({ roughness: f.roughness, metalness: f.metalness, side: THREE.DoubleSide });
  m.onBeforeCompile = (sh) => {
    sh.uniforms.uHullTex = { value: tex };
    sh.uniforms.uDeck = { value: new THREE.Color(t.pont.couleur) };
    sh.uniforms.uMast = { value: new THREE.Color(t.mat?.couleur ?? '#16191e') };
    sh.uniforms.uDims = { value: new THREE.Vector4(d.bowZ, d.sternZ, d.yMin, d.yMax) };
    sh.uniforms.uDeckY = { value: d.deckY };
    sh.uniforms.uPlanks = { value: t.pont.motif === 'lattes' ? 1 : 0 };
    Object.assign(sh.uniforms, cabin.uniforms);
    sh.uniforms.uMinPx = thinLines.minPx;
    sh.uniforms.uViewH = thinLines.viewH;
    sh.vertexShader = sh.vertexShader
      .replace('#include <common>', '#include <common>\nvarying vec3 vBoatPos;\nvarying vec3 vBoatNormal;\nattribute vec3 aCable;\nvarying float vCableFade;\nuniform float uMinPx, uViewH;')
      .replace(
        '#include <begin_vertex>',
        `#include <begin_vertex>
        vBoatPos = position;
        vBoatNormal = normal;
        vCableFade = 1.0;
        float cableR = length(aCable);
        if (uMinPx > 0.0 && cableR > 1e-4) {
          // Taille d'un pixel à cette distance (m) → rayon minimal du câble.
          float px = -2.0 * (modelViewMatrix * vec4(position, 1.0)).z / (projectionMatrix[1][1] * uViewH);
          float widen = max(1.0, 0.5 * uMinPx * px / cableR);
          transformed += aCable * (widen - 1.0);
          vCableFade = max(1.0 / widen, 0.3); // plus large que nature → translucide d'autant
        }`,
      );
    sh.fragmentShader = sh.fragmentShader
      .replace(
        '#include <common>',
        `#include <common>
        varying vec3 vBoatPos;
        varying vec3 vBoatNormal;
        varying float vCableFade;
        uniform sampler2D uHullTex;
        uniform vec3 uDeck, uMast;
        uniform vec4 uDims;
        uniform float uDeckY, uPlanks;
        uniform vec3 uCutMin[${MAX_CUTS}];
        uniform vec3 uCutMax[${MAX_CUTS}];
        uniform int uCutCount;
        uniform float uCutWall[${MAX_CUTS}];
        uniform vec3 uInMin, uInMax, uIn2Min, uIn2Max, uInCenter, uWall, uFloor;
        uniform float uInterior, uWallPattern;
        float cabinHash(vec2 p) { return fract(sin(dot(p, vec2(41.3, 289.1))) * 43758.5); }
        float cabinNoise(vec2 p) {
          vec2 i = floor(p), f = fract(p);
          f = f * f * (3.0 - 2.0 * f);
          return mix(mix(cabinHash(i), cabinHash(i + vec2(1, 0)), f.x), mix(cabinHash(i + vec2(0, 1)), cabinHash(i + vec2(1, 1)), f.x), f.y);
        }
        /** Paroi intérieure : uni, bois (lattes et veinage), carbone (sergé), nacre (irisée selon l'angle). */
        vec3 cabinWall(vec3 p, vec3 n, float ct) {
          vec3 c = uWall;
          if (uWallPattern > 0.5 && uWallPattern < 1.5) {
            float plank = floor(p.y / 0.09 + step(0.5, abs(n.y)) * p.x / 0.09);
            float grain = cabinNoise(vec2(p.z * 3.0 + plank * 7.1, (p.y + p.x) * 40.0));
            c *= 0.78 + 0.3 * grain + 0.08 * cabinHash(vec2(plank, 3.0));
            c *= 1.0 - 0.45 * (1.0 - smoothstep(0.0, 0.06, fract(p.y / 0.09 + step(0.5, abs(n.y)) * p.x / 0.09)));
          } else if (uWallPattern > 1.5 && uWallPattern < 2.5) {
            vec2 q = floor((p.xz + p.yy) / 0.006);
            c *= 0.82 + 0.18 * mod(q.x + q.y, 2.0);
          } else if (uWallPattern > 2.5) {
            vec3 iri = 0.5 + 0.5 * cos(6.2832 * (ct * 1.4 + cabinNoise(p.xz * 3.0) * 0.4 + vec3(0.0, 0.33, 0.67)));
            c = mix(c, c * (0.75 + 0.5 * iri), 0.5);
          }
          return c;
        }
        float deckMask() {
          float flatN = smoothstep(0.75, 0.9, abs(normalize(vBoatNormal).y));
          return flatN * step(uDeckY - 0.6, vBoatPos.y) * step(vBoatPos.y, uDeckY + 1.3);
        }`,
      )
      .replace(
        '#include <color_fragment>',
        `#include <color_fragment>
        {
          vec3 p = vBoatPos;
          // Ouvertures des vitres : la coque n'est pas dessinée.
          for (int i = 0; i < ${MAX_CUTS}; i++) {
            if (i >= uCutCount) break;
            // Descente : près des montants, les flancs (pas face à l'arrière) restent en place.
            float off = abs(p.x - 0.5 * (uCutMin[i].x + uCutMax[i].x)) / (uCutMax[i].x - uCutMin[i].x);
            if (uCutWall[i] > 0.5 && off > 0.35 && abs(normalize(vBoatNormal).z) < 0.8) continue;
            if (all(greaterThan(p, uCutMin[i])) && all(lessThan(p, uCutMax[i]))) discard;
          }
          // Bordé : tribord = rangée du haut (étrave à droite), bâbord = rangée du bas (étrave à gauche).
          float t = clamp((p.z - uDims.x) / (uDims.y - uDims.x), 0.0, 1.0);
          float v = clamp((uDims.w - p.y) / (uDims.w - uDims.z), 0.0, 1.0);
          vec2 uv = p.x >= 0.0 ? vec2(1.0 - t, 1.0 - v * 0.5) : vec2(t, 0.5 - v * 0.5);
          vec3 c = texture2D(uHullTex, uv).rgb;
          vec3 deck = uDeck * (1.0 - uPlanks * 0.35 * step(0.9, fract(p.x / 0.11)));
          c = mix(c, deck, deckMask());
          c = mix(c, uMast, step(uDeckY + 1.3, p.y));
          // Intérieur de l'abri : faces (côté vu) tournées vers son centre.
          bool inBox = (all(greaterThan(p, uInMin)) && all(lessThan(p, uInMax))) || (all(greaterThan(p, uIn2Min)) && all(lessThan(p, uIn2Max)));
          if (uInterior > 0.5 && inBox) {
            vec3 nf = normalize(vBoatNormal) * (gl_FrontFacing ? 1.0 : -1.0);
            // Faces vers le haut : seulement le fond de l'abri (pas les passavants, de part et d'autre).
            bool outerDeck = nf.y > 0.7 && abs(p.x) > uInMax.x - 0.2;
            if (dot(nf, uInCenter - p) > 0.0 && !outerDeck) {
              c = nf.y > 0.7 && p.y < uInMin.y + 0.5 ? uFloor : cabinWall(p, nf, abs(dot(normalize(vNormal), normalize(vViewPosition))));
            }
          }
          diffuseColor.rgb = c;
          diffuseColor.a *= vCableFade;
        }`,
      )
      .replace(
        '#include <roughnessmap_fragment>',
        '#include <roughnessmap_fragment>\nroughnessFactor = mix(roughnessFactor, 0.9, deckMask());',
      )
      .replace(
        '#include <metalnessmap_fragment>',
        '#include <metalnessmap_fragment>\nmetalnessFactor *= 1.0 - deckMask();',
      );
  };
  m.customProgramCacheKey = () => 'hull-theme';
  return { mat: m, tex };
}

/**
 * Câbles (haubans, étais) : ~2 cm de rayon, soit moins d'un pixel à distance, ils apparaissent en
 * pointillés qui courent. `minPx` > 0 : ils sont épaissis à l'affichage pour couvrir au moins cette
 * largeur (px), et rendus translucides d'autant pour garder leur finesse à l'œil. `viewH` : hauteur de l'image rendue (px).
 */
export const thinLines = { minPx: { value: 0 }, viewH: { value: 1080 } };

/** Un câble : pièce isolée du maillage, longue et mince (m) ; ses ferrures peuvent être un peu plus grosses. */
const CABLE_LENGTH = 1.4;
const CABLE_RADIUS = 0.03;
const FITTING_RADIUS = 0.08;

/**
 * Sort les câbles d'une pièce : leurs triangles quittent `g` pour une géométrie à part (null s'il n'y en a pas).
 * Attribut `aCable` : vecteur de l'axe du câble vers le sommet.
 */
function splitCables(g: THREE.BufferGeometry): THREE.BufferGeometry | null {
  const p = g.attributes.position;
  const n = p.count;
  // Sommets soudés par position, puis pièces connexes (union-find).
  const ids = new Map<string, number>();
  const id = new Int32Array(n);
  for (let i = 0; i < n; i++) {
    const k = `${Math.round(p.getX(i) * 2000)},${Math.round(p.getY(i) * 2000)},${Math.round(p.getZ(i) * 2000)}`;
    let v = ids.get(k);
    if (v === undefined) ids.set(k, (v = ids.size));
    id[i] = v;
  }
  const parent = Int32Array.from({ length: ids.size }, (_, i) => i);
  const root = (a: number) => {
    while (parent[a] !== a) a = parent[a] = parent[parent[a]];
    return a;
  };
  const at = (t: number) => id[g.index ? g.index.getX(t) : t];
  const count = g.index ? g.index.count : n;
  for (let t = 0; t < count; t += 3) {
    parent[root(at(t))] = root(at(t + 1));
    parent[root(at(t + 1))] = root(at(t + 2));
  }
  const parts = new Map<number, number[]>();
  for (let i = 0; i < n; i++) {
    const r = root(id[i]);
    const l = parts.get(r);
    if (l) l.push(i);
    else parts.set(r, [i]);
  }
  const out = new Float32Array(n * 3);
  const v = new THREE.Vector3();
  const at3 = (i: number) => new THREE.Vector3().fromBufferAttribute(p, i);
  const farthest = (part: number[], from: THREE.Vector3) => {
    let best = part[0];
    let d = -1;
    for (const i of part) {
      const q = v.fromBufferAttribute(p, i).distanceToSquared(from);
      if (q > d) {
        d = q;
        best = i;
      }
    }
    return at3(best);
  };
  for (const part of parts.values()) {
    // Axe : d'un bout à l'autre de la pièce.
    const a = farthest(part, at3(part[0]));
    const axis = farthest(part, a).sub(a);
    const len = axis.length();
    if (len < CABLE_LENGTH) continue;
    axis.divideScalar(len);
    const pts = part.map((i) => {
      const q = at3(i).sub(a);
      const t = q.dot(axis);
      return { i, t, q: q.addScaledVector(axis, -t) };
    });
    if (pts.some((x) => x.q.length() > FITTING_RADIUS)) continue;
    // Anneaux de sommets le long du câble, chacun recentré ; les ferrures, plus grosses, sont laissées.
    pts.sort((x, y) => x.t - y.t);
    for (let k = 0; k < pts.length; ) {
      let e = k + 1;
      while (e < pts.length && pts[e].t - pts[e - 1].t < 0.05) e++;
      const ring = pts.slice(k, e);
      k = e;
      const unique = [...new Map(ring.map((x) => [id[x.i], x.q])).values()];
      const c = unique.reduce((m, q) => m.add(q), new THREE.Vector3()).divideScalar(unique.length);
      for (const x of ring) {
        x.q.sub(c);
        if (x.q.length() < CABLE_RADIUS) x.q.toArray(out, x.i * 3);
      }
    }
  }
  const isCable = (i: number) => out[i * 3] !== 0 || out[i * 3 + 1] !== 0 || out[i * 3 + 2] !== 0;
  const cableIdx: number[] = [];
  const restIdx: number[] = [];
  for (let t = 0; t < count; t += 3) {
    const tri = [0, 1, 2].map((k) => (g.index ? g.index.getX(t + k) : t + k));
    (tri.every(isCable) ? cableIdx : restIdx).push(...tri);
  }
  if (!cableIdx.length) return null;
  const cables = new THREE.BufferGeometry();
  for (const [name, attr] of Object.entries(g.attributes)) cables.setAttribute(name, attr);
  cables.setAttribute('aCable', new THREE.BufferAttribute(out, 3));
  cables.setIndex(cableIdx);
  g.setIndex(restIdx);
  return cables;
}

/** Hauteur de la flottaison dans le fichier, par type (m). */
const WATERLINE: Record<BoatType, number> = { imoca: 0.05, class40: 0.05, oceanFifty: 0.1, ultim: 0.1 };

/** Surface à garder au sec quand le creux du cockpit ne suffit pas : plancher sans hiloires, passavants sous la capote. */
const DRY: Partial<Record<BoatType, THREE.Box3>> = {
  class40: new THREE.Box3(new THREE.Vector3(-1.7, 0.9, 3.46), new THREE.Vector3(1.7, 2.1, 4.6)),
  oceanFifty: new THREE.Box3(new THREE.Vector3(-1.75, 0.9, 3.2), new THREE.Vector3(1.75, 2.2, 7.3)),
};

const SKIP = /occluder|furler|bordure|etiquette/i;
const cache = new Map<BoatType, Promise<THREE.Object3D>>();
const loader = new GLTFLoader().setMeshoptDecoder(MeshoptDecoder);

function fetchScene(type: BoatType): Promise<THREE.Object3D> {
  let p = cache.get(type);
  if (!p) {
    p = loader.loadAsync(`${import.meta.env.BASE_URL}models/boats/${type}.glb`).then((g) => g.scene);
    cache.set(type, p);
  }
  return p;
}

/**
 * Copie d'une géométrie en nombres flottants : les fichiers compressés rangent les coordonnées en entiers,
 * trop étroits pour les transformations qui suivent.
 */
function floatCopy(src: THREE.BufferGeometry): THREE.BufferGeometry {
  const g = new THREE.BufferGeometry();
  if (src.index) g.setIndex(src.index.clone());
  for (const [name, a] of Object.entries(src.attributes)) {
    const out = new Float32Array(a.count * a.itemSize);
    for (let i = 0, k = 0; i < a.count; i++) for (let c = 0; c < a.itemSize; c++) out[k++] = a.getComponent(i, c);
    g.setAttribute(name, new THREE.BufferAttribute(out, a.itemSize));
  }
  return g;
}

/** Points d'une géométrie (repère bateau). */
function points(g: THREE.BufferGeometry): THREE.Vector3[] {
  const a = g.attributes.position;
  const out: THREE.Vector3[] = [];
  for (let i = 0; i < a.count; i++) out.push(new THREE.Vector3(a.getX(i), a.getY(i), a.getZ(i)));
  return out;
}

/** Cale une voile animée sur une voile figée du modèle : amure, drisse, point d'écoute, corde en tête et à mi-hauteur. */
function measureSail(pts: THREE.Vector3[], camber: number, bulgeForward?: number): SailShape & { midChord: number } {
  let minY = Infinity;
  let maxY = -Infinity;
  for (const p of pts) {
    minY = Math.min(minY, p.y);
    maxY = Math.max(maxY, p.y);
  }
  const span = maxY - minY;
  const low = pts.filter((p) => p.y < minY + span * 0.06);
  const tack = low.reduce((a, b) => (b.z < a.z ? b : a)).clone();
  const head = pts.reduce((a, b) => (b.y > a.y ? b : a)).clone();
  const chordAt = (y: number, band: number) => {
    const row = pts.filter((p) => Math.abs(p.y - y) < band);
    if (row.length < 2) return 0;
    const luff = row.reduce((a, b) => (b.z < a.z ? b : a));
    return Math.max(...row.map((p) => p.distanceTo(luff)));
  };
  const footChord = Math.max(...low.map((p) => p.distanceTo(tack)));
  const headChord = Math.max(0.3, chordAt(maxY - span * 0.03, span * 0.03));
  const midChord = chordAt(minY + span * 0.5, span * 0.04);
  tack.x = 0;
  head.x = 0;
  return { tack, head, footChord, headChord, camber, bulgeForward, midChord };
}

/** @param theme peinture (thème par défaut de la classe si absent) */
export async function loadBoatAsset(type: BoatType, theme?: ResolvedTheme | null): Promise<BoatAsset> {
  const rt = theme ?? { theme: defaultTheme(type), images: new Map() };
  const scene = await fetchScene(type);
  scene.updateMatrixWorld(true);
  // Fichier → repère bateau : -X (étrave) devient -Z, -Z (tribord, « Safran_Droite ») devient +X.
  const toBoat = new THREE.Matrix4().makeRotationY(-Math.PI / 2);
  const geos = new Map<string, { geo: THREE.BufferGeometry; mat: THREE.Material }[]>();
  scene.traverse((o) => {
    const m = o as THREE.Mesh;
    if (!m.isMesh || SKIP.test(m.name)) return;
    const geo = floatCopy(m.geometry).applyMatrix4(new THREE.Matrix4().multiplyMatrices(toBoat, m.matrixWorld));
    // Les nœuds GLTF à plusieurs primitives deviennent des groupes : on regroupe sous le nom du parent.
    const name = m.parent && m.parent !== scene && !m.parent.name.startsWith('Scene') ? m.parent.name || m.name : m.name;
    const list = geos.get(name) ?? [];
    list.push({ geo, mat: m.material as THREE.Material });
    geos.set(name, list);
  });
  const find = (re: RegExp) => [...geos.entries()].filter(([n]) => re.test(n));
  const merged = (re: RegExp) => find(re).flatMap(([, l]) => l.map((x) => x.geo));

  // Centrage : la coque (hors bout-dehors) centrée sur z = 0, flottaison à y = 0.
  const bodyBox = new THREE.Box3();
  for (const g of merged(/^Hull_Ref/i)) bodyBox.union((g.computeBoundingBox(), g.boundingBox!));
  const shift = new THREE.Matrix4().makeTranslation(0, -WATERLINE[type], -(bodyBox.min.z + bodyBox.max.z) / 2);
  for (const l of geos.values()) for (const x of l) x.geo.applyMatrix4(shift);
  bodyBox.applyMatrix4(shift);

  const volume = hullVolume(merged(/^(Hull|Flotteur)/), DRY[type]);
  const disposables: { dispose(): void }[] = [];
  if (volume) disposables.push(volume.tex);
  const cabin = newCabin();
  const { mat: livery, tex: hullTex } = hullMaterial(rt, {
    bowZ: bodyBox.min.z,
    sternZ: bodyBox.max.z,
    yMin: -0.6,
    yMax: bodyBox.max.y + 0.3,
    deckY: bodyBox.max.y,
  }, cabin);
  cabin.material = livery;
  // Câbles : même peinture, mais translucides quand ils sont plus fins qu'un pixel.
  const cableMat = livery.clone();
  cableMat.onBeforeCompile = livery.onBeforeCompile;
  cableMat.customProgramCacheKey = livery.customProgramCacheKey;
  cableMat.transparent = true;
  cableMat.side = THREE.FrontSide; // une seule face : sinon l'opacité compterait double
  const app = rt.theme.appendices ?? { couleur: '#16191e', finition: 'satin' as const };
  const carbon = new THREE.MeshStandardMaterial({ color: app.couleur, ...FINISH[app.finition ?? 'satin'] });
  disposables.push(livery, cableMat, hullTex, carbon);
  /** Les pièces « BoatHull » prennent la peinture du thème ; bôme et appendices la couleur des appendices. */
  const net = new THREE.MeshStandardMaterial({ color: '#1d2430', roughness: 1, transparent: true, opacity: 0.8, side: THREE.DoubleSide });
  const mast = new THREE.MeshStandardMaterial({ color: rt.theme.mat?.couleur ?? '#16191e', roughness: 0.35, metalness: 0.2 });
  disposables.push(net, mast);
  const pick = (name: string, mat: THREE.Material) =>
    mat.name === 'BoatTrampoline' ? net : mat.name !== 'BoatHull' ? mat : /^(Quille|Foils|Safran)/.test(name) ? carbon : /^Boom/.test(name) ? mast : livery;
  const meshOf = (x: { geo: THREE.BufferGeometry; mat: THREE.Material }, name = '') => {
    const mat = pick(name, x.mat);
    const cables = mat === livery ? splitCables(x.geo) : null;
    const mesh = new THREE.Mesh(x.geo, mat);
    if (cables) {
      const c = new THREE.Mesh(cables, cableMat);
      c.castShadow = c.receiveShadow = true;
      mesh.add(c);
      disposables.push(cables);
    }
    mesh.name = name;
    mesh.castShadow = true;
    mesh.receiveShadow = true;
    disposables.push(x.geo);
    return mesh;
  };

  // --- Voiles du fichier : mesures seulement.
  const sailPts = (re: RegExp) => {
    const g = merged(re);
    return g.length ? g.flatMap(points) : null;
  };
  const gv = sailPts(/Voile_-_Gv$/)!;
  const mainM = measureSail(gv, 0.1);
  const roach = Math.max(0, Math.min(0.4, (mainM.midChord - (mainM.footChord + mainM.headChord) / 2) / mainM.footChord));
  const main: SailShape = { ...mainM, roach, battens: [0.17, 0.33, 0.5, 0.67, 0.83] };
  const headsails: Partial<Record<SailKind, SailShape>> = {};
  const hs: [SailKind, RegExp, number, number?][] = [
    ['lightJib', /Foc_Petit_Temps/, 0.13],
    ['jib', /Foc_Moyen/, 0.1],
    ['staysail', /Foc_Gros_Temps/, 0.09],
    ['code0', /Voile_-_Reach/, 0.15],
    ['spinnaker', /Spi_G$/, 0.26, 0.35],
  ];
  for (const [k, re, camber, bulge] of hs) {
    const p = sailPts(re);
    if (p) headsails[k] = measureSail(p, camber, bulge);
  }

  // --- Cockpit : les winchs le délimitent, la VHF est sur la cloison avant.
  const boxOf = (re: RegExp) => {
    const b = new THREE.Box3();
    for (const g of merged(re)) b.union((g.computeBoundingBox(), g.boundingBox!));
    return b.isEmpty() ? null : b;
  };
  const winchBox = boxOf(/^winch/i);
  const vhfBox = boxOf(/^VHF/);
  const cockpit: CockpitGeometry | null = winchBox
    ? { winches: winchBox, bulkheadZ: vhfBox && vhfBox.min.z < winchBox.min.z + 0.5 ? vhfBox.min.z : winchBox.min.z - 0.4 }
    : null;

  // --- Pièces.
  const hull = new THREE.Group();
  const boom = new THREE.Group();
  let keel: THREE.Group | null = null;
  const foils: BoatAsset['foils'] = [];
  let hullTop = 0;
  let sprit = new THREE.Vector3(0, bodyBox.max.y, bodyBox.min.z);

  for (const [name, list] of geos) {
    if (/^Voile/.test(name)) {
      list.forEach((x) => x.geo.dispose());
      continue;
    }
    if (/^Boom/.test(name)) {
      const box = new THREE.Box3();
      list.forEach((x) => box.union((x.geo.computeBoundingBox(), x.geo.boundingBox!)));
      boom.position.set(0, (box.min.y + box.max.y) / 2, box.min.z);
      for (const x of list) {
        x.geo.translate(-boom.position.x, -boom.position.y, -boom.position.z);
        boom.add(meshOf(x, name));
      }
      continue;
    }
    if (/^Quille/.test(name)) {
      const box = new THREE.Box3();
      list.forEach((x) => box.union((x.geo.computeBoundingBox(), x.geo.boundingBox!)));
      keel = new THREE.Group();
      keel.position.set(0, box.max.y, (box.min.z + box.max.z) / 2);
      for (const x of list) {
        x.geo.translate(0, -keel.position.y, -keel.position.z);
        keel.add(meshOf(x, name));
      }
      continue;
    }
    if (/^Foils/.test(name)) {
      // Les deux foils sont dans un seul maillage : on sépare les triangles selon le côté.
      for (const side of [-1, 1] as const) {
        const g = new THREE.Group();
        for (const x of list) {
          const part = splitBySide(x.geo, side);
          if (!part) continue;
          part.computeBoundingBox();
          const b = part.boundingBox!;
          // Pivot : sortie de coque (côté intérieur, en haut).
          if (g.children.length === 0) g.position.set(side > 0 ? b.min.x : b.max.x, b.max.y, (b.min.z + b.max.z) / 2);
          part.translate(-g.position.x, -g.position.y, -g.position.z);
          g.add(meshOf({ geo: part, mat: x.mat }, name));
        }
        foils.push({ obj: g, side });
      }
      list.forEach((x) => x.geo.dispose());
      continue;
    }
    for (const x of list) {
      x.geo.computeBoundingBox();
      if (/^Hull$/.test(name)) {
        hullTop = Math.max(hullTop, x.geo.boundingBox!.max.y);
        const tip = points(x.geo).reduce((a, b) => (b.z < a.z ? b : a));
        if (tip.z < sprit.z) sprit = tip.clone().setX(0);
      }
      hull.add(meshOf(x, name));
    }
  }

  const boomBox = new THREE.Box3().setFromObject(boom);
  const rig: RigGeometry = {
    deckY: bodyBox.max.y,
    bowZ: bodyBox.min.z,
    sternZ: bodyBox.max.z,
    sprit,
    mastZ: boom.position.z,
    mastTop: hullTop,
    boomY: boom.position.y,
    boomLen: boomBox.max.z - boomBox.min.z,
    main,
    headsails,
    cockpit,
  };
  return {
    hull,
    boom,
    keel,
    foils,
    rig,
    volume,
    cabin,
    dispose: () => disposables.forEach((d) => d.dispose()),
  };
}

/** Triangles d'un côté du bateau (x > 0 tribord, x < 0 bâbord). */
function splitBySide(src: THREE.BufferGeometry, side: -1 | 1): THREE.BufferGeometry | null {
  const g = src.index ? src.toNonIndexed() : src;
  const pos = g.attributes.position;
  const keep: number[] = [];
  for (let t = 0; t < pos.count; t += 3) {
    const cx = pos.getX(t) + pos.getX(t + 1) + pos.getX(t + 2);
    if (cx * side > 0) keep.push(t);
  }
  if (!keep.length) return null;
  const out = new THREE.BufferGeometry();
  for (const [name, attr] of Object.entries(g.attributes)) {
    const a = attr as THREE.BufferAttribute;
    const arr = new Float32Array(keep.length * 3 * a.itemSize);
    let k = 0;
    for (const t of keep) for (let v = 0; v < 3; v++) for (let c = 0; c < a.itemSize; c++) arr[k++] = a.getComponent(t + v, c);
    out.setAttribute(name, new THREE.BufferAttribute(arr, a.itemSize));
  }
  if (g !== src) g.dispose();
  return out;
}
