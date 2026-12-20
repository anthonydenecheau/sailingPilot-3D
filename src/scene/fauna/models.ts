import * as THREE from 'three';
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js';
import type { SpeciesId } from '../../data/wildlife';

/**
 * Animaux construits en code (aucun fichier) : silhouettes simples mais justes de proportions,
 * couleurs par sommet. Repère de chaque modèle : tête vers -z, dos vers +y, longueur en mètres.
 *
 * Cétacés : un corps de révolution à section elliptique, nageoires extrudées, fusionnés en une seule
 * géométrie. La queue ondule dans le shader (uniform uFlex), dorsale et caudale comprises.
 * Oiseaux : corps, tête, bec, queue, et deux ailes articulées (épaule, poignet) pour battre et planer.
 */

// ------------------------------------------------------------------ Cétacés
interface CetaceanShape {
  length: number;
  /** Rayon (fraction de la longueur) le long du corps, de la tête (0) à la queue (1). */
  profile: [number, number][];
  /** Largeur / hauteur de la section. */
  flat: number;
  dorsal: { at: number; height: number; base: number; sweep: number } | null;
  pectoral: { at: number; length: number; chord: number };
  fluke: { span: number; chord: number };
  back: string;
  belly: string;
  /** Motif propre à l'espèce : couleur au point (u le long du corps, a autour : 0 = dos, ±π = ventre). */
  pattern?: (u: number, a: number, side: number) => string | null;
}

const C: Record<string, CetaceanShape> = {
  dauphinCommun: {
    length: 2.2,
    profile: [[0, 0.004], [0.03, 0.022], [0.09, 0.03], [0.13, 0.055], [0.3, 0.085], [0.5, 0.075], [0.75, 0.04], [0.92, 0.018], [1, 0.012]],
    flat: 0.85,
    dorsal: { at: 0.42, height: 0.17, base: 0.16, sweep: 0.12 },
    pectoral: { at: 0.27, length: 0.13, chord: 0.06 },
    fluke: { span: 0.25, chord: 0.08 },
    back: '#2a3038',
    belly: '#e9ecee',
    // Sablier : flanc avant crème, flanc arrière gris clair.
    pattern: (u, a) => {
      const flank = Math.abs(a) > 0.9 && Math.abs(a) < 2.0;
      if (!flank) return null;
      if (u > 0.15 && u < 0.45) return '#d9c48a';
      if (u > 0.5 && u < 0.8) return '#8d959c';
      return null;
    },
  },
  grandDauphin: {
    length: 3,
    profile: [[0, 0.005], [0.04, 0.025], [0.08, 0.032], [0.13, 0.07], [0.32, 0.1], [0.52, 0.09], [0.76, 0.045], [0.92, 0.02], [1, 0.013]],
    flat: 0.85,
    dorsal: { at: 0.43, height: 0.13, base: 0.15, sweep: 0.1 },
    pectoral: { at: 0.27, length: 0.12, chord: 0.06 },
    fluke: { span: 0.25, chord: 0.08 },
    back: '#5a636c',
    belly: '#c9ced2',
  },
  dauphinBleuBlanc: {
    length: 2.3,
    profile: [[0, 0.004], [0.03, 0.022], [0.09, 0.03], [0.13, 0.055], [0.3, 0.083], [0.5, 0.073], [0.75, 0.04], [0.92, 0.018], [1, 0.012]],
    flat: 0.85,
    dorsal: { at: 0.42, height: 0.15, base: 0.15, sweep: 0.12 },
    pectoral: { at: 0.27, length: 0.12, chord: 0.055 },
    fluke: { span: 0.24, chord: 0.08 },
    back: '#3d4a5e',
    belly: '#f1f3f5',
    // Bande sombre de l'œil à l'anus, flamme claire vers la dorsale.
    pattern: (u, a) => {
      const aa = Math.abs(a);
      if (u > 0.08 && u < 0.7 && Math.abs(aa - 1.75 + u * 0.4) < 0.13) return '#25303f';
      if (u > 0.3 && u < 0.5 && aa > 0.75 && aa < 1.2) return '#c3cbd6';
      return null;
    },
  },
  globicephale: {
    length: 5,
    profile: [[0, 0.03], [0.04, 0.075], [0.12, 0.095], [0.32, 0.1], [0.55, 0.085], [0.78, 0.04], [0.93, 0.018], [1, 0.012]],
    flat: 0.9,
    dorsal: { at: 0.33, height: 0.09, base: 0.17, sweep: 0.13 },
    pectoral: { at: 0.22, length: 0.18, chord: 0.04 },
    fluke: { span: 0.22, chord: 0.06 },
    back: '#16191d',
    belly: '#2a2f35',
  },
  orque: {
    length: 7,
    profile: [[0, 0.02], [0.04, 0.06], [0.12, 0.09], [0.32, 0.105], [0.55, 0.09], [0.78, 0.045], [0.93, 0.02], [1, 0.013]],
    flat: 0.9,
    dorsal: { at: 0.4, height: 0.24, base: 0.12, sweep: 0.0 },
    pectoral: { at: 0.22, length: 0.12, chord: 0.08 },
    fluke: { span: 0.24, chord: 0.07 },
    back: '#0e1013',
    belly: '#f2f2ee',
    // Tache blanche derrière l'œil, selle grise derrière la dorsale, ventre blanc qui remonte sur le flanc.
    pattern: (u, a) => {
      const aa = Math.abs(a);
      if (u > 0.1 && u < 0.17 && aa > 0.55 && aa < 1.05) return '#f2f2ee';
      if (u > 0.43 && u < 0.53 && aa < 0.45) return '#8b9096';
      if (u > 0.55 && u < 0.72 && aa > 1.55) return '#f2f2ee';
      return null;
    },
  },
  baleineABosse: {
    length: 14,
    profile: [[0, 0.02], [0.05, 0.05], [0.15, 0.085], [0.35, 0.1], [0.58, 0.075], [0.8, 0.035], [0.94, 0.016], [1, 0.012]],
    flat: 1.05,
    dorsal: { at: 0.64, height: 0.025, base: 0.06, sweep: 0.03 },
    pectoral: { at: 0.3, length: 0.32, chord: 0.05 },
    fluke: { span: 0.3, chord: 0.08 },
    back: '#22272e',
    belly: '#cfd3d6',
  },
  rorqualCommun: {
    length: 20,
    profile: [[0, 0.015], [0.06, 0.04], [0.18, 0.06], [0.38, 0.065], [0.6, 0.05], [0.82, 0.022], [0.95, 0.01], [1, 0.008]],
    flat: 1.1,
    dorsal: { at: 0.72, height: 0.025, base: 0.04, sweep: 0.03 },
    pectoral: { at: 0.27, length: 0.1, chord: 0.03 },
    fluke: { span: 0.22, chord: 0.05 },
    back: '#4c545d',
    belly: '#dde0e2',
  },
  cachalot: {
    length: 15,
    profile: [[0, 0.06], [0.02, 0.085], [0.25, 0.1], [0.4, 0.095], [0.6, 0.075], [0.8, 0.035], [0.94, 0.015], [1, 0.012]],
    flat: 0.95,
    dorsal: { at: 0.64, height: 0.018, base: 0.06, sweep: 0.0 },
    pectoral: { at: 0.2, length: 0.08, chord: 0.04 },
    fluke: { span: 0.27, chord: 0.08 },
    back: '#3a3c40',
    belly: '#4a4d52',
  },
};

export const CETACEANS = C;

function flatShape(points: [number, number][]): THREE.Shape {
  const s = new THREE.Shape();
  s.moveTo(points[0][0], points[0][1]);
  for (let i = 1; i < points.length; i++) s.lineTo(points[i][0], points[i][1]);
  s.closePath();
  return s;
}

/** Extrusion fine ramenée dans le repère du corps par une matrice (x, y, épaisseur) → corps. */
function fin(shape: THREE.Shape, thick: number, m: THREE.Matrix4, color: THREE.Color): THREE.BufferGeometry {
  const g = new THREE.ExtrudeGeometry(shape, { depth: thick, bevelEnabled: false, curveSegments: 6 });
  g.applyMatrix4(m);
  g.deleteAttribute('uv');
  // Matrice miroir : on retourne l'ordre des sommets pour garder les faces avant à l'extérieur.
  if (m.determinant() < 0) {
    for (const name of ['position', 'normal'] as const) {
      const a = g.attributes[name].array as Float32Array;
      for (let i = 0; i < a.length; i += 9)
        for (let k = 0; k < 3; k++) {
          const t = a[i + 3 + k];
          a[i + 3 + k] = a[i + 6 + k];
          a[i + 6 + k] = t;
        }
    }
  }
  const n = g.attributes.position.count;
  const col = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) color.toArray(col, i * 3);
  g.setAttribute('color', new THREE.BufferAttribute(col, 3));
  return g.index ? g.toNonIndexed() : g;
}

function cetaceanGeometry(s: CetaceanShape): THREE.BufferGeometry {
  const L = s.length;
  const NU = 34;
  const NA = 18;
  const radius = (u: number) => {
    const p = s.profile;
    for (let i = 1; i < p.length; i++) {
      if (u <= p[i][0]) {
        const k = (u - p[i - 1][0]) / (p[i][0] - p[i - 1][0]);
        const e = k * k * (3 - 2 * k);
        return (p[i - 1][1] + (p[i][1] - p[i - 1][1]) * e) * L;
      }
    }
    return p[p.length - 1][1] * L;
  };
  const back = new THREE.Color(s.back);
  const belly = new THREE.Color(s.belly);
  const pos: number[] = [];
  const col: number[] = [];
  const tmp = new THREE.Color();
  for (let i = 0; i <= NU; i++) {
    // Plus de sections vers la tête (bec, melon).
    const u = Math.pow(i / NU, 1.25);
    const r = radius(u);
    const z = -L / 2 + u * L;
    // Ligne du dos : la tête et la queue un peu plus basses que le milieu.
    const cy = Math.sin(u * Math.PI) * r * 0.15;
    for (let j = 0; j <= NA; j++) {
      const a = (j / NA) * Math.PI * 2 - Math.PI; // -π..π, 0 = dos
      const x = Math.sin(a) * r * s.flat;
      const y = Math.cos(a) * r + cy;
      pos.push(x, y, z);
      const t = THREE.MathUtils.smoothstep(Math.cos(a), -0.35, 0.25);
      tmp.copy(belly).lerp(back, t);
      const p = s.pattern?.(u, a, Math.sign(x));
      if (p) tmp.set(p);
      col.push(tmp.r, tmp.g, tmp.b);
    }
  }
  const idx: number[] = [];
  for (let i = 0; i < NU; i++)
    for (let j = 0; j < NA; j++) {
      const a = i * (NA + 1) + j;
      const b = a + NA + 1;
      idx.push(a, b, a + 1, b, b + 1, a + 1);
    }
  let body = new THREE.BufferGeometry();
  body.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  body.setAttribute('color', new THREE.Float32BufferAttribute(col, 3));
  body.setIndex(idx);
  body.computeVertexNormals();
  body = body.toNonIndexed();

  const parts: THREE.BufferGeometry[] = [body];
  const t = Math.max(0.012, L * 0.006);
  // Dorsale : forme dans le plan (z, y), épaisseur selon x.
  if (s.dorsal) {
    const d = s.dorsal;
    const z0 = -L / 2 + d.at * L;
    const y0 = radius(d.at) * 0.8;
    const h = d.height * L;
    const b = d.base * L;
    const sh = flatShape([[0, 0], [b * 0.35 + d.sweep * L, h * 0.9], [b * 0.55 + d.sweep * L * 1.2, h], [b * 0.6 + d.sweep * L * 0.9, h * 0.75], [b, 0]]);
    const m = new THREE.Matrix4().set(0, 0, 1, -t / 2, 0, 1, 0, y0, 1, 0, 0, z0, 0, 0, 0, 1);
    parts.push(fin(sh, t, m, back));
  }
  // Caudale : forme dans le plan (x, z), épaisseur selon y.
  {
    const f = s.fluke;
    const sp = (f.span * L) / 2;
    const ch = f.chord * L;
    const sh = flatShape([[0, -ch * 0.2], [sp * 0.6, ch * 0.2], [sp, ch * 0.75], [sp * 0.75, ch * 0.9], [sp * 0.25, ch * 0.55], [0, ch * 0.7], [-sp * 0.25, ch * 0.55], [-sp * 0.75, ch * 0.9], [-sp, ch * 0.75], [-sp * 0.6, ch * 0.2]]);
    const m = new THREE.Matrix4().set(1, 0, 0, 0, 0, 0, 1, -t / 2, 0, 1, 0, L / 2 - ch * 0.15, 0, 0, 0, 1);
    parts.push(fin(sh, t, m, back));
  }
  // Pectorales : inclinées vers le bas et l'arrière.
  for (const side of [-1, 1]) {
    const p = s.pectoral;
    const len = p.length * L;
    const ch = p.chord * L;
    const sh = flatShape([[0, 0], [len * 0.9, ch * 0.6], [len, ch * 0.9], [len * 0.7, ch * 1.1], [0, ch]]);
    const z0 = -L / 2 + p.at * L;
    const r = radius(p.at);
    const m = new THREE.Matrix4()
      .makeTranslation(side * r * s.flat * 0.85, -r * 0.45, z0)
      .multiply(new THREE.Matrix4().makeRotationZ(side * -0.55))
      .multiply(new THREE.Matrix4().set(side, 0, 0, 0, 0, 0, 1, -t / 2, 0, 1, 0, 0, 0, 0, 0, 1));
    parts.push(fin(sh, t, m, belly.clone().lerp(back, 0.6)));
  }
  const g = mergeGeometries(parts)!;
  parts.forEach((p) => p.dispose());
  g.computeBoundingSphere();
  return g;
}

/** Matériau de cétacé : peau mouillée, queue qui ondule (uFlex, -1..1). */
function cetaceanMaterial(length: number): THREE.MeshStandardMaterial {
  const m = new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.38, metalness: 0.05, side: THREE.DoubleSide });
  const flex = { value: 0 };
  m.userData.flex = flex;
  m.onBeforeCompile = (sh) => {
    sh.uniforms.uFlex = flex;
    sh.uniforms.uLen = { value: length };
    sh.vertexShader = sh.vertexShader
      .replace('#include <common>', '#include <common>\nuniform float uFlex;\nuniform float uLen;')
      .replace(
        '#include <begin_vertex>',
        `#include <begin_vertex>
        float uB = clamp(position.z / uLen + 0.5, 0.0, 1.0);
        float bend = max(uB - 0.4, 0.0) / 0.6;
        transformed.y += uFlex * bend * bend * uLen * 0.07;`,
      );
  };
  return m;
}

const geoCache = new Map<string, THREE.BufferGeometry>();

export interface CetaceanModel {
  object: THREE.Mesh;
  length: number;
  /** Ondulation de la queue (-1..1). */
  setFlex(v: number): void;
  dispose(): void;
}

export function cetacean(id: SpeciesId, scale = 1): CetaceanModel {
  const s = C[id];
  let g = geoCache.get(id);
  if (!g) {
    g = cetaceanGeometry(s);
    geoCache.set(id, g);
  }
  const mat = cetaceanMaterial(s.length);
  const mesh = new THREE.Mesh(g, mat);
  mesh.scale.setScalar(scale);
  mesh.castShadow = false;
  const flex = mat.userData.flex as { value: number };
  return { object: mesh, length: s.length * scale, setFlex: (v) => (flex.value = v), dispose: () => mat.dispose() };
}

// ------------------------------------------------------------------ Oiseaux
interface BirdShape {
  span: number;
  /** Longueur du corps (bec compris), fraction de l'envergure. */
  body: number;
  /** Corde de l'aile (fraction de l'envergure). */
  chord: number;
  neck: number;
  beak: number;
  tail: 'court' | 'pointu' | 'fourchu';
  colors: { body: string; head: string; wing: string; under: string; tip: string; beak: string };
}

const B: Record<string, BirdShape> = {
  albatros: { span: 3.1, body: 0.4, chord: 0.055, neck: 0.04, beak: 0.06, tail: 'court', colors: { body: '#f3f3ef', head: '#f6f6f2', wing: '#2b2e33', under: '#f0f0ec', tip: '#1d1f22', beak: '#f0c8a0' } },
  goeland: { span: 1.45, body: 0.42, chord: 0.12, neck: 0.05, beak: 0.04, tail: 'court', colors: { body: '#f5f6f7', head: '#f8f8f8', wing: '#a9b3bd', under: '#f2f3f4', tip: '#16181a', beak: '#e7c23b' } },
  cormoran: { span: 1.35, body: 0.6, chord: 0.13, neck: 0.12, beak: 0.05, tail: 'pointu', colors: { body: '#151719', head: '#17191b', wing: '#22262a', under: '#1a1c1f', tip: '#131416', beak: '#c9a24a' } },
  fouDeBassan: { span: 1.75, body: 0.55, chord: 0.1, neck: 0.06, beak: 0.06, tail: 'pointu', colors: { body: '#f7f7f4', head: '#f1d9a0', wing: '#f7f7f4', under: '#f7f7f4', tip: '#121314', beak: '#b9c2c9' } },
  puffin: { span: 0.85, body: 0.4, chord: 0.1, neck: 0.04, beak: 0.04, tail: 'court', colors: { body: '#f0f0ee', head: '#1e2024', wing: '#1e2024', under: '#ececea', tip: '#17191c', beak: '#2a2c30' } },
  fregate: { span: 2.2, body: 0.45, chord: 0.085, neck: 0.04, beak: 0.08, tail: 'fourchu', colors: { body: '#121315', head: '#141518', wing: '#1b1d20', under: '#16181a', tip: '#101113', beak: '#6c6f74' } },
};

export const BIRDS = B;

export interface BirdModel {
  object: THREE.Group;
  span: number;
  /** Battement : angle de l'épaule (rad, + = ailes en haut) et du poignet. */
  setWings(shoulder: number, wrist: number, sweep?: number): void;
  dispose(): void;
}

export function bird(id: SpeciesId): BirdModel {
  const s = B[id];
  const S = s.span;
  const disposables: { dispose(): void }[] = [];
  const mat = (c: string) => {
    const m = new THREE.MeshStandardMaterial({ color: c, roughness: 0.9, side: THREE.DoubleSide });
    disposables.push(m);
    return m;
  };
  const mesh = (g: THREE.BufferGeometry, m: THREE.Material) => {
    disposables.push(g);
    return new THREE.Mesh(g, m);
  };
  const root = new THREE.Group();
  const bodyLen = s.body * S;
  const bodyR = bodyLen * 0.13;
  const body = mesh(new THREE.SphereGeometry(1, 12, 8), mat(s.colors.body));
  body.scale.set(bodyR, bodyR * 0.95, bodyLen * 0.42);
  root.add(body);
  const headR = bodyR * 0.72;
  // La tête chevauche le bout du corps (ou du cou) pour ne pas flotter devant.
  const headZ = -bodyLen * 0.38 - s.neck * S * 0.85;
  if (s.neck > 0.06) {
    const neck = mesh(new THREE.CylinderGeometry(headR * 0.6, bodyR * 0.7, s.neck * S, 8), mat(s.colors.body));
    neck.rotation.x = Math.PI / 2;
    neck.position.z = -bodyLen * 0.42 - (s.neck * S) / 2 + bodyR * 0.3;
    root.add(neck);
  }
  const head = mesh(new THREE.SphereGeometry(headR, 10, 8), mat(s.colors.head));
  head.position.set(0, bodyR * 0.15, headZ);
  root.add(head);
  const beak = mesh(new THREE.ConeGeometry(headR * 0.35, s.beak * S, 6), mat(s.colors.beak));
  beak.rotation.x = -Math.PI / 2;
  beak.position.set(0, bodyR * 0.05, headZ - headR * 0.8 - (s.beak * S) / 2);
  root.add(beak);
  // Queue.
  const tl = bodyLen * (s.tail === 'fourchu' ? 0.55 : s.tail === 'pointu' ? 0.35 : 0.22);
  const tw = bodyR * 1.6;
  const tailPts: [number, number][] =
    s.tail === 'fourchu'
      ? [[-tw * 0.4, 0], [-tw * 0.9, tl], [-tw * 0.15, tl * 0.45], [tw * 0.15, tl * 0.45], [tw * 0.9, tl], [tw * 0.4, 0]]
      : s.tail === 'pointu'
        ? [[-tw * 0.5, 0], [0, tl], [tw * 0.5, 0]]
        : [[-tw * 0.55, 0], [-tw * 0.45, tl], [tw * 0.45, tl], [tw * 0.55, 0]];
  const tail = mesh(new THREE.ShapeGeometry(flatShape(tailPts)), mat(s.colors.wing));
  tail.rotation.x = Math.PI / 2;
  tail.position.set(0, bodyR * 0.2, bodyLen * 0.3);
  root.add(tail);

  // Ailes : épaule → bras (40 %), poignet → main (60 %, extrémité colorée).
  const half = S / 2 - bodyR;
  const arm = half * 0.42;
  const hand = half - arm;
  const ch = s.chord * S;
  const wingMat = mat(s.colors.wing);
  const tipMat = mat(s.colors.tip);
  const wings: { shoulder: THREE.Group; wrist: THREE.Group; side: number }[] = [];
  for (const side of [-1, 1]) {
    const shoulder = new THREE.Group();
    shoulder.position.set(side * bodyR * 0.8, bodyR * 0.3, -bodyLen * 0.08);
    const armGeo = new THREE.ShapeGeometry(flatShape([[0, -ch * 0.5], [arm, -ch * 0.55], [arm, ch * 0.6], [0, ch * 0.7]]));
    const a = mesh(armGeo, wingMat);
    a.rotation.x = Math.PI / 2;
    a.scale.x = side;
    shoulder.add(a);
    const wrist = new THREE.Group();
    wrist.position.x = side * arm;
    const handGeo = new THREE.ShapeGeometry(flatShape([[0, -ch * 0.55], [hand * 0.7, -ch * 0.45], [hand, -ch * 0.1], [hand * 0.9, ch * 0.25], [0, ch * 0.6]]));
    const h = mesh(handGeo, wingMat);
    h.rotation.x = Math.PI / 2;
    h.scale.x = side;
    wrist.add(h);
    const tipGeo = new THREE.ShapeGeometry(flatShape([[hand * 0.62, -ch * 0.5], [hand * 0.7, -ch * 0.45], [hand, -ch * 0.1], [hand * 0.9, ch * 0.25], [hand * 0.62, ch * 0.35]]));
    const tp = mesh(tipGeo, tipMat);
    tp.rotation.x = Math.PI / 2;
    tp.scale.x = side;
    tp.position.y = 0.002;
    wrist.add(tp);
    shoulder.add(wrist);
    root.add(shoulder);
    wings.push({ shoulder, wrist, side });
  }
  return {
    object: root,
    span: S,
    setWings(sh, wr, sweep = 0) {
      for (const w of wings) {
        w.shoulder.rotation.z = w.side * sh;
        w.shoulder.rotation.y = -w.side * sweep;
        w.wrist.rotation.z = w.side * wr;
        w.wrist.rotation.y = -w.side * sweep * 1.3;
      }
    },
    dispose: () => disposables.forEach((d) => d.dispose()),
  };
}

// ------------------------------------------------------------------ Poisson volant
export function flyingFish(): { object: THREE.Group; setWings(open: number): void; dispose(): void } {
  const disposables: { dispose(): void }[] = [];
  const root = new THREE.Group();
  const bodyMat = new THREE.MeshStandardMaterial({ color: '#2f5f8c', roughness: 0.35, metalness: 0.4 });
  const finMat = new THREE.MeshStandardMaterial({ color: '#9cc7e6', roughness: 0.4, transparent: true, opacity: 0.75, side: THREE.DoubleSide });
  disposables.push(bodyMat, finMat);
  const body = new THREE.Mesh(new THREE.ConeGeometry(0.022, 0.28, 8), bodyMat);
  body.rotation.x = Math.PI / 2;
  root.add(body);
  disposables.push(body.geometry);
  const fins: THREE.Mesh[] = [];
  for (const side of [-1, 1]) {
    const g = new THREE.ShapeGeometry(flatShape([[0, 0], [0.16, 0.02], [0.18, 0.08], [0.02, 0.06]]));
    disposables.push(g);
    const f = new THREE.Mesh(g, finMat);
    f.rotation.x = Math.PI / 2;
    f.scale.x = side;
    f.position.set(side * 0.015, 0.005, -0.05);
    root.add(f);
    fins.push(f);
  }
  const tg = new THREE.ShapeGeometry(flatShape([[0, 0], [-0.05, 0.07], [0, 0.04], [0.05, 0.07]]));
  disposables.push(tg);
  const tail = new THREE.Mesh(tg, finMat);
  tail.rotation.y = Math.PI / 2;
  tail.rotation.z = Math.PI / 2;
  tail.position.z = 0.13;
  root.add(tail);
  return {
    object: root,
    setWings: (o) => fins.forEach((f) => (f.scale.z = Math.max(0.05, o))),
    dispose: () => disposables.forEach((d) => d.dispose()),
  };
}
