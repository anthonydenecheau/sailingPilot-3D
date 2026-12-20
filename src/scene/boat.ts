import { Shelter, SHELTERS } from './shelter';
import * as THREE from 'three';
import type { BoatSpec } from '../data/boats';
import type { BoatType, SailKind, WorldState } from '../data/types';
import { SailMesh, sailMaterial, type SailShape } from './sail';
import type { BoatAsset, CockpitGeometry } from './boat-asset';
import type { HullVolume } from './hull-volume';
import { Flag } from './flag';
import { defaultTheme, type ResolvedTheme, type SailGroup } from '../themes/theme';
import { flagTexture, sailTexture } from '../themes/paint';

/**
 * Modèle 3D d'un bateau. Le « rig » (BoatRig, dans rig.ts) s'occupe du placement sur
 * l'eau (cap, gîte, tangage, pilonnement) ; le modèle ne gère que ses pièces mobiles.
 *
 * Pour remplacer le modèle procédural par un modèle 3D réalisé ailleurs (GLTF…),
 * il suffit d'implémenter cette interface.
 * Repère bateau : X = tribord, Y = haut, -Z = avant, origine au centre à la flottaison.
 */
export interface BoatModel {
  readonly object: THREE.Object3D;
  readonly spec: BoatSpec;
  /** Points utiles en repère bateau (caméras, embruns). */
  readonly anchors: {
    bow: THREE.Vector3;
    stern: THREE.Vector3;
    masthead: THREE.Vector3;
    deckEye: THREE.Vector3;
    leewardBow: (side: number) => THREE.Vector3;
    /** Cockpit, première estimation (winchs) ; cockpitView() l'affine. */
    cockpit: CockpitAnchor;
  };
  /** Place de l'œil dans le cockpit (calculée à la première demande). */
  cockpitView(): CockpitAnchor;
  /** Abri (cockpit fermé) si le modèle en a un : vue « À l'abri ». */
  readonly shelter: Shelter | null;
  /** Intérieur des coques, où la mer est effacée (modèles détaillés seulement). */
  readonly volume: HullVolume | null;
  /**
   * Coques qui touchent l'eau (repère bateau, à la flottaison) : sources du sillage.
   * side = 0 pour la coque centrale, -1/+1 pour les flotteurs bâbord/tribord.
   */
  readonly hulls: { bow: THREE.Vector3; stern: THREE.Vector3; beam: number; side: -1 | 0 | 1 }[];
  /** Abscisse (m) autour de laquelle le bateau gîte (0 pour un monocoque, flotteur sous le vent pour un trimaran). */
  heelPivotX(heel: number): number;
  /** Nuit (0 = jour, 1 = nuit) : feux du bateau. */
  setNight?(night: number): void;
  /** @param pressure vent local dans les voiles : -1 (molle) … +1 (rafale) */
  update(state: WorldState, dt: number, time: number, pressure?: number): void;
  dispose(): void;
}

// ---------------------------------------------------------------------------
// Géométrie de coque
// ---------------------------------------------------------------------------
interface HullParams {
  length: number;
  beam: number;
  freeboard: number;
  depth: number;
  /** Largeur de l'étrave rapportée au bau (0 = pointue, 0.5 = scow). */
  bow: number;
  /** Largeur du tableau arrière rapportée au bau. */
  stern: number;
}

function hullGeometry(p: HullParams): { hull: THREE.BufferGeometry; deck: THREE.BufferGeometry } {
  const N = 40;
  const M = 18;
  const sm = THREE.MathUtils.smoothstep;
  const halfBeam = (t: number) => {
    const fwd = p.bow + (1 - p.bow) * Math.pow(Math.sin((Math.PI / 2) * Math.min(1, t / 0.55)), 0.8);
    const aft = t > 0.7 ? 1 - (1 - p.stern) * ((t - 0.7) / 0.3) : 1;
    return (p.beam / 2) * fwd * aft;
  };
  const deckY = (t: number) => p.freeboard * (1.1 - 0.15 * t);
  const bottomY = (t: number) => THREE.MathUtils.lerp(p.freeboard * 0.25, -p.depth, sm(t, 0, 0.35)) + p.depth * 0.35 * sm(t, 0.75, 1);

  const hullPos: number[] = [];
  const deckPos: number[] = [];
  for (let i = 0; i <= N; i++) {
    const t = i / N;
    const z = -p.length / 2 + t * p.length;
    const b = halfBeam(t);
    const yd = deckY(t);
    const yb = bottomY(t);
    for (let j = 0; j <= M; j++) {
      const phi = (Math.PI * j) / M;
      const c = Math.cos(phi);
      const s = Math.sin(phi);
      hullPos.push(b * Math.sign(c) * Math.sqrt(Math.abs(c)), yd - (yd - yb) * Math.sqrt(Math.abs(s)), z);
    }
    deckPos.push(b, yd, z, -b, yd, z);
  }
  const hullIdx: number[] = [];
  for (let i = 0; i < N; i++) {
    for (let j = 0; j < M; j++) {
      const a = i * (M + 1) + j;
      const c = a + M + 1;
      hullIdx.push(a, a + 1, c, a + 1, c + 1, c);
    }
  }
  // Tableau arrière et étrave : éventails fermant la coque.
  for (const [i, flip] of [
    [N, false],
    [0, true],
  ] as const) {
    const center = hullPos.length / 3;
    const t = i / N;
    hullPos.push(0, (deckY(t) + bottomY(t)) / 2, -p.length / 2 + t * p.length);
    for (let j = 0; j < M; j++) {
      const a = i * (M + 1) + j;
      if (flip) hullIdx.push(center, a + 1, a);
      else hullIdx.push(center, a, a + 1);
    }
  }
  const deckIdx: number[] = [];
  for (let i = 0; i < N; i++) {
    const a = i * 2;
    deckIdx.push(a, a + 1, a + 2, a + 1, a + 3, a + 2);
  }
  const hull = new THREE.BufferGeometry();
  hull.setAttribute('position', new THREE.Float32BufferAttribute(hullPos, 3));
  hull.setIndex(hullIdx);
  hull.computeVertexNormals();
  const deck = new THREE.BufferGeometry();
  deck.setAttribute('position', new THREE.Float32BufferAttribute(deckPos, 3));
  deck.setIndex(deckIdx);
  deck.computeVertexNormals();
  return { hull, deck };
}

function tube(points: THREE.Vector3[], radius: number, mat: THREE.Material): THREE.Mesh {
  const m = new THREE.Mesh(new THREE.TubeGeometry(new THREE.CatmullRomCurve3(points), 24, radius, 8), mat);
  m.castShadow = true;
  return m;
}

// ---------------------------------------------------------------------------
// Modèle procédural
// ---------------------------------------------------------------------------
const SAIL_KINDS: SailKind[] = ['jib', 'lightJib', 'staysail', 'code0', 'spinnaker'];

export interface CockpitAnchor {
  /** Œil du barreur sur l'axe (x = 0). */
  eye: THREE.Vector3;
  /** Demi-largeur : il se tient au vent, à cette distance de l'axe. */
  halfWidth: number;
  /** Cloison avant du cockpit (z). */
  bulkheadZ: number;
  deckY: number;
  mastZ: number;
  /** Où poser l'écran des instruments : point et normale (vers le barreur) ; mirror : un de chaque bord. */
  display?: { pos: THREE.Vector3; normal: THREE.Vector3; mirror?: boolean };
}

/**
 * Postes de barre relevés à la main, quand la sonde automatique se trompe.
 *  - Ultim : la coque centrale est couverte d'un grand toit (l'abri) suivi d'une bulle fermée ; la sonde
 *    plaçait le barreur derrière la bulle, perché à 2 m, la vue bouchée. Il se tient en fait debout sur
 *    le pont latéral au vent (1,95 m), derrière la barre à roue (axe vers x 1,9, z 7,8, sous l'aile du
 *    toit), et voit par-dessus le toit ; l'écran est posé sur le bord du toit, côté intérieur. Au virement,
 *    il passe directement à l'autre roue (le toit est entre les deux).
 */
const COCKPITS: Partial<Record<BoatType, { eye: [number, number, number]; halfWidth: number; display: { pos: [number, number, number]; normal: [number, number, number] } }>> = {
  ultim: { eye: [0, 3.68, 9.35], halfWidth: 1.6, display: { pos: [1.15, 3.69, 8.4], normal: [0.43, 0.05, 0.9] } },
};

export class ProceduralBoat implements BoatModel {
  readonly object = new THREE.Group();
  readonly anchors: BoatModel['anchors'];
  readonly hulls: BoatModel['hulls'] = [];
  private main: SailMesh;
  private headsails = new Map<SailKind, SailMesh>();
  private boom: THREE.Object3D;
  private keel?: THREE.Object3D;
  private foils: { obj: THREE.Object3D; side: number }[] = [];
  private sailAngle = { main: 10, head: 10 };
  /** Ris pris dans la grand-voile (0 à 3, lissé pour l'animation). */
  private reef = 0;
  /** Pression dans les voiles (rafale / molle), lissée. */
  private pressure = 0;
  private mainHead: THREE.Vector3;
  private mainHeadChord: number;
  private keelCant = 0;
  private currentKind: SailKind = 'jib';
  private disposables: { dispose(): void }[] = [];
  private floatX = 0;
  shelter: Shelter | null = null;
  readonly volume: HullVolume | null;

  /**
   * @param asset modèle 3D détaillé (GLB) : remplace coque, mât, bôme et appendices procéduraux ;
   *              les voiles restent animées, calées sur le gréement du modèle.
   */
  constructor(
    readonly spec: BoatSpec,
    asset?: BoatAsset,
    theme?: ResolvedTheme | null,
  ) {
    const rt = theme ?? { theme: defaultTheme(spec.type), images: new Map() };
    const th = rt.theme;
    const L = spec.length;
    const tri = spec.hull === 'tri';
    const mat = (o: THREE.MeshStandardMaterialParameters) => {
      const m = new THREE.MeshStandardMaterial(o);
      this.disposables.push(m);
      return m;
    };
    const hullMat = mat({ color: th.coque.couleur, roughness: 0.35, metalness: 0.05, side: THREE.DoubleSide });
    const deckMat = mat({ color: th.pont.couleur, roughness: 0.8, side: THREE.DoubleSide });
    const darkMat = mat({ color: '#2c3a52', roughness: 0.6 });
    const carbonMat = mat({ color: th.mat?.couleur ?? '#15181d', roughness: 0.45, metalness: 0.2 });
    // Voiles : couleur du thème ; une texture par voile si le thème a des logos, un dégradé, des pièces…
    const tr = th.voiles.translucidite;
    const sailMat = sailMaterial(th.voiles.toile, tr);
    const spiMat = sailMaterial(th.voiles.toile, Math.min(1, tr + 0.2));
    const edgeMat = new THREE.LineBasicMaterial({ color: th.voiles.bordures ?? '#4a4f57', transparent: true, opacity: 0.6 });
    this.disposables.push(sailMat, spiMat, edgeMat);
    let seed = 1;
    const themed = (group: SailGroup, shape: SailShape, fallback: THREE.Material) => {
      const tex = sailTexture(rt, group, shape, seed++);
      if (!tex) return fallback;
      const m = sailMaterial(th.voiles.toile, group === 'spi' ? Math.min(1, tr + 0.2) : tr, tex);
      this.disposables.push(m, tex);
      return m;
    };

    const addHull = (hp: HullParams, x: number) => {
      if (asset) return;
      const { hull, deck } = hullGeometry(hp);
      this.disposables.push(hull, deck);
      const h = new THREE.Mesh(hull, hullMat);
      const d = new THREE.Mesh(deck, deckMat);
      h.castShadow = d.castShadow = true;
      h.receiveShadow = d.receiveShadow = true;
      h.position.x = d.position.x = x;
      this.object.add(h, d);
    };

    // --- Coques
    const mainBeam = tri ? L * 0.12 : spec.beam;
    const R = asset?.rig;
    this.volume = asset?.volume ?? null;
    const freeboard = R ? R.deckY : L * (tri ? 0.07 : 0.065);
    addHull({ length: L, beam: mainBeam, freeboard, depth: L * 0.035, bow: tri ? 0.12 : spec.type === 'class40' ? 0.45 : 0.32, stern: tri ? 0.5 : 0.92 }, 0);
    const deckY = freeboard;
    this.hulls.push({ bow: new THREE.Vector3(0, 0, -L / 2 + L * 0.04), stern: new THREE.Vector3(0, 0, L / 2), beam: mainBeam * (tri ? 0.8 : 0.75), side: 0 });

    if (tri) {
      const fl = L * 0.88;
      const fb = L * 0.07;
      this.floatX = spec.beam / 2 - fb / 2;
      for (const side of [-1, 1] as const) {
        this.hulls.push({ bow: new THREE.Vector3(side * this.floatX, 0, -fl / 2 + fl * 0.03), stern: new THREE.Vector3(side * this.floatX, 0, fl / 2), beam: fb * 0.9, side });
      }
      for (const side of [-1, 1]) {
        addHull({ length: fl, beam: fb, freeboard: freeboard * 0.85, depth: L * 0.03, bow: 0.06, stern: 0.4 }, side * this.floatX);
      }
      // Bras de liaison + trampolines.
      if (!asset) {
      const beamGeo = new THREE.BoxGeometry(this.floatX * 2, freeboard * 0.25, L * 0.045);
      this.disposables.push(beamGeo);
      for (const z of [-L * 0.1, L * 0.2]) {
        const b = new THREE.Mesh(beamGeo, hullMat);
        b.position.set(0, deckY * 0.95, z);
        b.castShadow = true;
        this.object.add(b);
      }
      const netMat = mat({ color: '#1d2633', roughness: 1, transparent: true, opacity: 0.75, side: THREE.DoubleSide });
      const netGeo = new THREE.PlaneGeometry(this.floatX - mainBeam / 2, L * 0.3);
      this.disposables.push(netGeo);
      for (const side of [-1, 1]) {
        const n = new THREE.Mesh(netGeo, netMat);
        n.rotation.x = -Math.PI / 2;
        n.position.set((side * (this.floatX + mainBeam / 2)) / 2, deckY * 0.95, L * 0.05);
        this.object.add(n);
      }
      }
    }

    // --- Roof / cockpit
    const cabin = new THREE.Mesh(new THREE.BoxGeometry(mainBeam * (tri ? 0.7 : 0.45), freeboard * 0.45, L * 0.17), darkMat);
    this.disposables.push(cabin.geometry);
    cabin.position.set(0, deckY + freeboard * 0.2, L * 0.08);
    cabin.castShadow = true;
    if (!asset) this.object.add(cabin);

    // --- Mât, bôme, gréement
    const mastZ = R ? R.mastZ : -L / 2 + L * (tri ? 0.42 : 0.45);
    const mastH = R ? R.mastTop - deckY : spec.mastHeight;
    const mastR = 0.0065 * mastH;
    const mast = new THREE.Mesh(new THREE.CylinderGeometry(mastR * 0.7, mastR, mastH, 10), carbonMat);
    this.disposables.push(mast.geometry);
    mast.position.set(0, deckY + mastH / 2, mastZ);
    mast.castShadow = true;
    if (!asset) this.object.add(mast);
    for (const f of [0.3, 0.55, 0.75]) {
      const sp = new THREE.Mesh(new THREE.BoxGeometry(mainBeam * 0.6 * (1 - f * 0.5), 0.08, 0.12), carbonMat);
      this.disposables.push(sp.geometry);
      sp.position.set(0, deckY + mastH * f, mastZ + 0.1);
      if (!asset) this.object.add(sp);
    }
    const masthead = new THREE.Vector3(0, deckY + mastH, mastZ);
    const bow = new THREE.Vector3(0, deckY, R ? R.bowZ : -L / 2);
    const sprit = R ? R.sprit.clone() : new THREE.Vector3(0, deckY * 1.05, -L / 2 - L * 0.1);
    const spritMesh = tube([bow.clone().setY(deckY * 0.9), sprit], 0.07 * (L / 18), carbonMat);
    if (!asset) this.object.add(spritMesh);
    this.disposables.push(spritMesh.geometry);

    const lineMat = new THREE.LineBasicMaterial({ color: '#30343a', transparent: true, opacity: 0.8 });
    this.disposables.push(lineMat);
    const chainX = tri ? this.floatX * 0.55 : spec.beam * 0.45;
    const rig = [masthead, new THREE.Vector3(chainX, deckY, mastZ + 0.6), masthead, new THREE.Vector3(-chainX, deckY, mastZ + 0.6), masthead.clone().multiplyScalar(1).setY(deckY + mastH * 0.97), bow];
    const rigGeo = new THREE.BufferGeometry().setFromPoints(rig);
    this.disposables.push(rigGeo);
    // Le modèle détaillé a déjà son gréement dormant.
    if (!asset) this.object.add(new THREE.LineSegments(rigGeo, lineMat));

    const boomLen = R ? R.boomLen : (L / 2 - mastZ) * (tri ? 0.75 : 0.85);
    const boomY = R ? R.boomY : deckY + mastH * 0.08;
    this.boom = new THREE.Group();
    this.boom.position.set(0, boomY, mastZ);
    const boomMesh = new THREE.Mesh(new THREE.CylinderGeometry(mastR * 0.6, mastR * 0.6, boomLen, 8), carbonMat);
    this.disposables.push(boomMesh.geometry);
    boomMesh.rotation.x = Math.PI / 2;
    boomMesh.position.z = boomLen / 2;
    boomMesh.castShadow = true;
    this.boom.add(boomMesh);
    if (asset) this.boom = asset.boom;
    this.object.add(this.boom);

    // --- Voiles
    const mainShape: SailShape = R?.main ?? { tack: new THREE.Vector3(0, boomY + 0.1, mastZ + mastR), head: masthead.clone().setY(deckY + mastH * 0.98), footChord: boomLen * 0.97, headChord: boomLen * 0.35, camber: 0.1, roach: 0.25, battens: [0.17, 0.33, 0.5, 0.67, 0.83] };
    this.main = new SailMesh(mainShape, themed('gv', mainShape, sailMat), edgeMat);
    this.mainHead = this.main.shape.head.clone();
    this.mainHeadChord = this.main.shape.headChord;
    this.object.add(this.main.mesh, this.main.edges);
    const dist = (a: THREE.Vector3) => Math.abs(mastZ - a.z);
    const tackBow = bow.clone().add(new THREE.Vector3(0, 0.3, 0.3));
    const tackStay = new THREE.Vector3(0, deckY + 0.3, -L / 2 + L * 0.2);
    const head = (f: number) => new THREE.Vector3(0, deckY + mastH * f, mastZ - mastR);
    const shapes: Record<SailKind, SailShape> = {
      jib: { tack: tackBow, head: head(0.86), footChord: dist(tackBow) * 0.95, headChord: 0.4, camber: 0.1 },
      lightJib: { tack: tackBow, head: head(0.93), footChord: dist(tackBow) * 1.05, headChord: 0.4, camber: 0.13 },
      staysail: { tack: tackStay, head: head(0.68), footChord: dist(tackStay) * 0.95, headChord: 0.3, camber: 0.09 },
      code0: { tack: sprit, head: head(0.98), footChord: dist(sprit) * 1.05, headChord: 0.5, camber: 0.15 },
      spinnaker: { tack: sprit, head: head(0.98), footChord: dist(sprit) * 1.2, headChord: 0.6, camber: 0.26, bulgeForward: 0.35 },
    };
    for (const k of SAIL_KINDS) {
      const shape = R?.headsails[k] ?? shapes[k];
      const spi = k === 'spinnaker';
      const s = new SailMesh(shape, themed(spi ? 'spi' : 'foc', shape, spi ? spiMat : sailMat), edgeMat);
      s.visible = false;
      this.headsails.set(k, s);
      this.object.add(s.mesh, s.edges);
    }

    // --- Appendices
    if (asset) {
      this.object.add(asset.hull);
      if (asset.keel) {
        this.keel = asset.keel;
        this.object.add(asset.keel);
      }
      for (const f of asset.foils) {
        this.object.add(f.obj);
        this.foils.push(f);
      }
      this.disposables.push(asset);
      const ss = SHELTERS[spec.type];
      if (ss) {
        this.shelter = new Shelter(ss, asset, rt);
        this.object.add(this.shelter.group);
        this.disposables.push(this.shelter);
      }
      this.hullParts = asset.hull;
      this.sternZ = asset.rig.sternZ;
    } else if (!tri) {
      const keelDepth = L * 0.24;
      this.keel = new THREE.Group();
      this.keel.position.set(0, -L * 0.03, mastZ + L * 0.06);
      const fin = new THREE.Mesh(new THREE.BoxGeometry(0.12, keelDepth, L * 0.05), carbonMat);
      fin.position.y = -keelDepth / 2;
      const bulb = new THREE.Mesh(new THREE.CapsuleGeometry(L * 0.022, L * 0.12, 6, 12), carbonMat);
      bulb.rotation.x = Math.PI / 2;
      bulb.position.y = -keelDepth;
      this.disposables.push(fin.geometry, bulb.geometry);
      this.keel.add(fin, bulb);
      this.object.add(this.keel);
      for (const side of [-1, 1]) {
        const r = new THREE.Mesh(new THREE.BoxGeometry(0.06, L * 0.12, L * 0.03), carbonMat);
        this.disposables.push(r.geometry);
        r.position.set(side * spec.beam * 0.32, -L * 0.05, L / 2 - 0.4);
        this.object.add(r);
      }
    } else {
      for (const x of [0, -this.floatX, this.floatX]) {
        const r = new THREE.Mesh(new THREE.BoxGeometry(0.07, L * 0.1, L * 0.025), carbonMat);
        this.disposables.push(r.geometry);
        r.position.set(x, -L * 0.04, (x === 0 ? L / 2 : L * 0.44) - 0.4);
        this.object.add(r);
      }
    }
    if (spec.foils && !asset) {
      for (const side of [-1, 1]) {
        const g = new THREE.Group();
        const x0 = tri ? side * (this.floatX - L * 0.035) : side * spec.beam * 0.47;
        g.position.set(x0, tri ? 0 : deckY * 0.6, tri ? -L * 0.05 : mastZ + L * 0.02);
        const s = L / 18;
        const pts = tri
          ? [new THREE.Vector3(0, 0.6 * s, 0), new THREE.Vector3(0, -1.2 * s, 0), new THREE.Vector3(-side * 0.3 * s, -2.2 * s, 0), new THREE.Vector3(-side * 1.6 * s, -2.6 * s, 0)]
          : [new THREE.Vector3(0, 0, 0), new THREE.Vector3(side * 1.4 * s, -0.4 * s, 0), new THREE.Vector3(side * 2.4 * s, -1.4 * s, 0), new THREE.Vector3(side * 2.6 * s, -2.6 * s, 0)];
        const f = tube(pts, 0.09 * s, carbonMat);
        this.disposables.push(f.geometry);
        g.add(f);
        this.object.add(g);
        this.foils.push({ obj: g, side });
      }
    }

    this.anchors = {
      bow,
      stern: new THREE.Vector3(0, deckY, L / 2),
      masthead,
      deckEye: new THREE.Vector3(0, deckY + 1.6, -L / 2 + 0.6),
      leewardBow: (side: number) => new THREE.Vector3(tri ? side * this.floatX : side * mainBeam * 0.25, 0.2, -L / 2 + (tri ? L * 0.08 : L * 0.12)),
      cockpit: cockpitAnchor(R?.cockpit ?? null, deckY, mastZ, L),
    };

    // --- Pavillon en tête de mât.
    const ftex = flagTexture(rt);
    if (ftex) {
      this.flag = new Flag(ftex, 1.5 * Math.sqrt(L / 18));
      this.flag.object.position.copy(masthead).add(new THREE.Vector3(0, 0.9, 0));
      const pole = new THREE.Mesh(new THREE.CylinderGeometry(0.02, 0.02, 1.2, 6), carbonMat);
      this.disposables.push(pole.geometry, this.flag);
      pole.position.copy(masthead).add(new THREE.Vector3(0, 0.4, 0));
      this.object.add(this.flag.object, pole);
    }
    // --- Fanal de poupe : lumière chaude qui vacille, allumée la nuit.
    if (th.fanal) {
      const color = new THREE.Color(th.fanal.couleur);
      const lampMat = new THREE.MeshBasicMaterial({ color });
      const lamp = new THREE.Mesh(new THREE.SphereGeometry(0.09, 12, 8), lampMat);
      this.disposables.push(lampMat, lamp.geometry);
      const at = new THREE.Vector3(0, deckY + 1.1, (R ? R.sternZ : L / 2) - 0.4);
      lamp.position.copy(at);
      // Halo : petit sprite additif, visible de loin la nuit.
      const haloMat = new THREE.SpriteMaterial({ color, blending: THREE.AdditiveBlending, depthWrite: false, transparent: true, map: haloTexture() });
      const halo = new THREE.Sprite(haloMat);
      halo.scale.setScalar(1.6);
      halo.position.copy(at);
      this.disposables.push(haloMat, haloMat.map!);
      this.lanternHalo = haloMat;
      this.object.add(halo);
      this.lantern = new THREE.PointLight(color, 0, 25, 2);
      this.lantern.position.copy(at);
      this.lanternMat = lampMat;
      this.object.add(lamp, this.lantern);
    }
  }

  private hullParts?: THREE.Object3D;
  /** Répétiteurs de mât : au-dessus de la bôme, face arrière du mât. */
  private sternZ = 0;
  private cockpitCache?: CockpitAnchor;

  /**
   * Œil dans le cockpit. Modèle détaillé : on sonde la coque de haut en bas le long de l'axe, de la cloison
   * vers l'arrière, pour trouver le roof (casquette) et le plancher du cockpit ouvert derrière lui ; l'œil est
   * celui d'un barreur debout à l'avant de cette partie ouverte, qui voit par-dessus le roof.
   */
  cockpitView(): CockpitAnchor {
    if (this.cockpitCache) return this.cockpitCache;
    const base = this.anchors.cockpit;
    const fixed = this.hullParts && COCKPITS[this.spec.type];
    if (fixed) {
      const d = fixed.display;
      return (this.cockpitCache = {
        ...base,
        eye: new THREE.Vector3(...fixed.eye),
        halfWidth: fixed.halfWidth,
        display: { pos: new THREE.Vector3(...d.pos), normal: new THREE.Vector3(...d.normal).normalize(), mirror: true },
      });
    }
    /** Le barreur se tient à cette distance en arrière du roof (ou des winchs). */
    const BACK = 1.3;
    const hull = this.hullParts;
    if (!hull) return (this.cockpitCache = base);
    hull.updateMatrixWorld(true);
    const toWorld = hull.matrixWorld;
    const toLocal = toWorld.clone().invert();
    const ray = new THREE.Raycaster();
    const down = new THREE.Vector3(0, -1, 0).transformDirection(toWorld);
    const top = base.deckY + 4;
    const probe = (z: number) => {
      ray.set(new THREE.Vector3(0, top, z).applyMatrix4(toWorld), down);
      return ray
        .intersectObject(hull, true)
        .map((h) => h.point.applyMatrix4(toLocal).y)
        .filter((y) => y > 0.1);
    };
    let roofY = -Infinity;
    let openZ: number | null = null;
    let floorY = Infinity;
    let lastCovered: { z: number; under: number } | null = null;
    for (let z = base.bulkheadZ + 0.3; z < this.sternZ - 0.6; z += 0.3) {
      const hits = probe(z);
      if (!hits.length) continue;
      const first = hits[0];
      const floor = hits[hits.length - 1];
      const covered = first - floor > 1;
      if (covered && openZ === null) {
        roofY = Math.max(roofY, first);
        lastCovered = { z, under: hits[1] !== undefined && first - hits[1] < 0.25 ? hits[1] : first - 0.05 };
      }
      else if (!covered && roofY > -Infinity) {
        openZ ??= z;
        floorY = Math.min(floorY, floor);
        if (z > openZ + 1.2) break;
      }
    }
    if (roofY === -Infinity) {
      // Cockpit sans roof : debout juste derrière les winchs.
      const hits = probe(base.eye.z);
      if (!hits.length) return (this.cockpitCache = base);
      openZ = base.eye.z - BACK;
      floorY = hits[hits.length - 1];
    }
    if (openZ === null || !isFinite(floorY)) return (this.cockpitCache = base);
    // Écran des instruments : sous le bord arrière du roof (comme sur un IMOCA), sinon sur la cloison.
    let display: CockpitAnchor['display'];
    if (lastCovered && openZ !== null) {
      let a = lastCovered.z;
      let b = openZ;
      for (let i = 0; i < 5; i++) {
        const m = (a + b) / 2;
        const h = probe(m);
        if (h.length && h[0] - h[h.length - 1] > 1) a = m;
        else b = m;
      }
      // Un peu à bâbord : la VHF est sur l'axe, côté tribord.
      display = { pos: new THREE.Vector3(-0.3, lastCovered.under - 0.2, a - 0.03), normal: new THREE.Vector3(0, 0, 1) };
    } else {
      const fwd = new THREE.Vector3(0, 0, -1).transformDirection(toWorld);
      ray.set(new THREE.Vector3(0, base.deckY + 0.05, openZ! + BACK).applyMatrix4(toWorld), fwd);
      const hit = ray.intersectObject(hull, true)[0];
      if (hit?.face) {
        const p = hit.point.applyMatrix4(toLocal);
        const n = hit.face.normal.clone();
        if (n.z > 0.3) display = { pos: p.addScaledVector(n, 0.03), normal: n.setY(0).normalize() };
      }
    }
    // Assez haut pour voir par-dessus le roof.
    const eyeY = Math.max(floorY + 1.65, roofY + 0.12);
    return (this.cockpitCache = { ...base, eye: new THREE.Vector3(0, eyeY, Math.min(openZ + BACK, this.sternZ - 0.8)), display });
  }

  private flag?: Flag;
  private lantern?: THREE.PointLight;
  private lanternMat?: THREE.MeshBasicMaterial;
  private lanternHalo?: THREE.SpriteMaterial;
  private night = 0;

  setNight(night: number) {
    this.night = night;
  }

  heelPivotX(heel: number): number {
    // Trimaran : il gîte autour du flotteur sous le vent (heel > 0 = tribord dans l'eau).
    return this.spec.hull === 'tri' ? Math.sign(heel) * this.floatX : 0;
  }

  update(state: WorldState, dt: number, time: number, pressure = 0) {
    const { awa, aws, sailKind } = state.derived;
    const a = Math.abs(awa);
    // Côté sous le vent : vent de tribord (awa > 0) → voiles à bâbord (-X).
    const lee = awa >= 0 ? -1 : 1;
    const luff = a < 25 ? 1 - a / 25 : 0;
    const k = 1 - Math.exp(-dt / 1.2);

    // Rafale : la pression monte dans les voiles. Au près et au travers, on choque un peu (bôme qui s'ouvre),
    // la chute vrille et vibre ; dans une molle, les voiles se creusent moins et le spi se replie au guindant.
    const gust = Math.max(0, pressure);
    const lull = Math.max(0, -pressure);
    this.pressure += (pressure - this.pressure) * (1 - Math.exp(-dt / 0.6));
    const ease = a < 110 ? 5 * gust : 0;
    const leech = THREE.MathUtils.clamp(aws / 25, 0, 1.2) * (0.2 + gust);
    const mainTarget = lee * (THREE.MathUtils.clamp(a * 0.42 - 4, 3, 75) + ease);
    const headTarget = lee * THREE.MathUtils.clamp(sailKind === 'spinnaker' ? a * 0.55 - 10 : a * 0.3, 6, 60);
    this.sailAngle.main += (mainTarget - this.sailAngle.main) * k;
    this.sailAngle.head += (headTarget - this.sailAngle.head) * k;

    // Ris : seuils de vent apparent ramenés à la taille du bateau (un Ultim réduit plus tard qu'un Class40).
    const reefBase = 26 * Math.sqrt(this.spec.length / 18);
    const reefTarget = THREE.MathUtils.clamp(Math.floor((aws - reefBase) / 7) + 1, 0, 3);
    this.reef += (reefTarget - this.reef) * (1 - Math.exp(-dt / 3));
    const hoist = 1 - 0.14 * this.reef;
    const ms = this.main.shape;
    ms.head.lerpVectors(ms.tack, this.mainHead, hoist);
    ms.headChord = this.mainHeadChord * (1 - 0.12 * this.reef);
    this.main.update(this.sailAngle.main, 8 - 1.5 * this.reef + 6 * gust, luff, time, this.pressure, leech);
    this.boom.rotation.y = THREE.MathUtils.degToRad(this.sailAngle.main);
    if (sailKind !== this.currentKind) {
      this.headsails.get(this.currentKind)!.visible = false;
      this.currentKind = sailKind;
    }
    const hs = this.headsails.get(sailKind)!;
    hs.visible = true;
    const spi = sailKind === 'spinnaker';
    hs.update(
      this.sailAngle.head,
      (spi ? 6 : 10) + 4 * gust,
      spi ? Math.max(luff, lull * 0.45) : luff,
      time,
      this.pressure,
      leech * (spi ? 0.5 : 1),
    );

    this.flag?.update(awa, aws, time, dt);
    if (this.lantern && this.lanternMat) {
      const on = THREE.MathUtils.smoothstep(this.night, 0.4, 0.8);
      const flicker = 0.85 + 0.1 * Math.sin(time * 13) + 0.05 * Math.sin(time * 31 + 1.3);
      this.lantern.intensity = on * 40 * flicker;
      if (this.lanternHalo) this.lanternHalo.opacity = on * 0.9 * flicker;
      this.lanternMat.color.setScalar(0).lerp(this.lantern.color, 0.25 + 0.75 * on * flicker);
    }

    // Quille pendulaire : basculée au vent selon la force du vent apparent.
    if (this.keel) {
      const target = this.spec.cantingKeel && a > 25 ? -lee * 35 * Math.min(1, aws / 12) : 0;
      this.keelCant += (target - this.keelCant) * (1 - Math.exp(-dt / 4));
      this.keel.rotation.z = THREE.MathUtils.degToRad(this.keelCant);
    }
    // Foils : celui sous le vent est sorti, celui au vent est relevé.
    const useFoils = state.boat.equipment.foils;
    for (const f of this.foils) {
      const down = useFoils && f.side === lee;
      const target = down ? 0 : f.side * 0.9;
      f.obj.rotation.z += (target - f.obj.rotation.z) * (1 - Math.exp(-dt / 2));
    }
  }

  dispose() {
    this.main.dispose();
    this.headsails.forEach((s) => s.dispose());
    this.disposables.forEach((d) => d.dispose());
  }
}

/** Dégradé radial pour le halo du fanal. */
function haloTexture(): THREE.Texture {
  const c = document.createElement('canvas');
  c.width = c.height = 64;
  const g = c.getContext('2d')!;
  const grad = g.createRadialGradient(32, 32, 0, 32, 32, 32);
  grad.addColorStop(0, 'rgba(255,255,255,1)');
  grad.addColorStop(0.2, 'rgba(255,255,255,0.45)');
  grad.addColorStop(1, 'rgba(255,255,255,0)');
  g.fillStyle = grad;
  g.fillRect(0, 0, 64, 64);
  return new THREE.CanvasTexture(c);
}

/** Place de l'œil dans le cockpit : assis juste en arrière des winchs, à hauteur d'homme assis. */
function cockpitAnchor(c: CockpitGeometry | null, deckY: number, mastZ: number, L: number): BoatModel['anchors']['cockpit'] {
  if (!c) {
    const z = L / 2 - L * 0.18;
    return { eye: new THREE.Vector3(0, deckY + 0.9, z), halfWidth: 0.9, bulkheadZ: z - 1.6, deckY, mastZ };
  }
  const w = c.winches;
  return {
    eye: new THREE.Vector3(0, w.max.y + 0.75, w.max.z + 0.7),
    halfWidth: Math.min(Math.max(-w.min.x, w.max.x) * 0.7, 1.2),
    bulkheadZ: c.bulkheadZ,
    deckY,
    mastZ,
  };
}

