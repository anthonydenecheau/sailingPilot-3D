import * as THREE from 'three';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import { RoomEnvironment } from 'three/addons/environments/RoomEnvironment.js';
import { BOAT_TYPES, type BoatType, type SailKind, type WorldState } from '../data/types';
import { BOAT_SPECS, boatSpec } from '../data/boats';
import { ProceduralBoat } from '../scene/boat';
import { loadBoatAsset } from '../scene/boat-asset';
import { sailLighting } from '../scene/sail';
import {
  ATELIER_KEY,
  defaultTheme,
  resolveTheme,
  themeImages,
  type BoatTheme,
  type Catalogue,
  type Finish,
  type CabinImage,
  type HullPattern,
  type Mascot,
  type SailLogo,
  type WallPattern,
} from '../themes/theme';
import { SHELTERS } from '../scene/shelter';
import { Instruments } from '../scene/instruments';
import './atelier.css';

/**
 * Atelier de thèmes : un bateau qui tourne, des réglages, l'import de logos et l'export du JSON.
 * « Vue intérieure » : la caméra se place dans l'abri (IMOCA) pour décorer l'intérieur.
 * Le thème édité est enregistré dans le navigateur (thème « atelier » de la vue 3D) ;
 * le JSON exporté embarque ses images (adresses data:) et se dépose tel quel sous public/themes/<id>/theme.json.
 */

const BASE = import.meta.env.BASE_URL;
const app = document.getElementById('app')!;
const panel = el('div', 'panel');
const stage = el('div', 'stage');
app.append(panel, stage);

// ---------------------------------------------------------------- Scène
const renderer = new THREE.WebGLRenderer({ antialias: true });
renderer.setPixelRatio(Math.min(devicePixelRatio, 2));
renderer.toneMapping = THREE.ACESFilmicToneMapping;
renderer.shadowMap.enabled = true;
renderer.shadowMap.type = THREE.PCFSoftShadowMap;
stage.append(renderer.domElement);

const scene = new THREE.Scene();
const pmrem = new THREE.PMREMGenerator(renderer);
scene.environment = pmrem.fromScene(new RoomEnvironment(), 0.04).texture;

const camera = new THREE.PerspectiveCamera(40, 1, 0.1, 2000);
const controls = new OrbitControls(camera, renderer.domElement);
controls.enableDamping = true;
controls.maxPolarAngle = Math.PI * 0.62;

const sun = new THREE.DirectionalLight('#fff4e0', 3);
sun.castShadow = true;
sun.shadow.mapSize.set(2048, 2048);
sun.shadow.bias = -0.0004;
const hemi = new THREE.HemisphereLight('#bcd7ff', '#1b3346', 0.8);
scene.add(sun, sun.target, hemi);

// Eau : translucide pour voir la carène et les appendices.
const water = new THREE.Mesh(
  new THREE.CircleGeometry(400, 96).rotateX(-Math.PI / 2),
  new THREE.MeshPhysicalMaterial({ color: '#16506d', roughness: 0.08, metalness: 0, transparent: true, opacity: 0.62, depthWrite: false }),
);
water.receiveShadow = true;
water.renderOrder = 2;
scene.add(water);

const instruments = new Instruments();
const turn = new THREE.Group();
const tilt = new THREE.Group();
turn.add(tilt);
scene.add(turn);

function skyTexture(night: boolean): THREE.Texture {
  const c = document.createElement('canvas');
  c.width = 4;
  c.height = 256;
  const g = c.getContext('2d')!;
  const grad = g.createLinearGradient(0, 0, 0, 256);
  if (night) {
    grad.addColorStop(0, '#02050c');
    grad.addColorStop(0.55, '#0b1730');
    grad.addColorStop(1, '#050a14');
  } else {
    grad.addColorStop(0, '#3f78b0');
    grad.addColorStop(0.55, '#a9cbe6');
    grad.addColorStop(1, '#1d4f6a');
  }
  g.fillStyle = grad;
  g.fillRect(0, 0, 4, 256);
  const t = new THREE.CanvasTexture(c);
  t.colorSpace = THREE.SRGBColorSpace;
  return t;
}

// ---------------------------------------------------------------- Réglages de vue
type Allure = 'pres' | 'travers' | 'portant';
const ALLURES: Record<Allure, { label: string; awa: number; aws: number; kind: SailKind }> = {
  pres: { label: 'Près (foc)', awa: 32, aws: 17, kind: 'jib' },
  travers: { label: 'Travers (code 0)', awa: 75, aws: 16, kind: 'code0' },
  portant: { label: 'Portant (spi)', awa: 135, aws: 12, kind: 'spinnaker' },
};
const view = { type: 'imoca' as BoatType, allure: 'portant' as Allure, night: false, spin: true, inside: false };

// ---------------------------------------------------------------- Thème édité
let theme: BoatTheme = restore() ?? { ...defaultTheme(view.type), id: 'mon-theme', nom: 'Mon thème' };
let catalogue: Catalogue = { themes: [], joueurs: {} };

function restore(): BoatTheme | null {
  try {
    const raw = localStorage.getItem(ATELIER_KEY);
    return raw ? normalize(JSON.parse(raw)) : null;
  } catch {
    return null;
  }
}

/** Complète un thème importé avec les valeurs par défaut (champs obligatoires). */
function normalize(t: Partial<BoatTheme>): BoatTheme {
  const d = defaultTheme(view.type);
  return {
    ...d,
    ...t,
    id: t.id || 'mon-theme',
    nom: t.nom || 'Mon thème',
    coque: { ...d.coque, ...t.coque },
    pont: { ...d.pont, ...t.pont },
    voiles: { ...d.voiles, ...t.voiles },
  };
}

let saveWarning = '';
function save() {
  try {
    localStorage.setItem(ATELIER_KEY, JSON.stringify(theme));
    saveWarning = '';
  } catch {
    saveWarning = 'Thème trop lourd pour être gardé dans le navigateur : exportez le JSON (images trop grandes ?).';
  }
}

// ---------------------------------------------------------------- Bateau
let model: ProceduralBoat | null = null;
let request = 0;
let timer = 0;
const status = el('div', 'status', 'Chargement du bateau…');
stage.append(status);

function changed() {
  clearTimeout(timer);
  timer = window.setTimeout(() => {
    save();
    rebuild();
  }, 140);
}

async function rebuild() {
  const req = ++request;
  status.textContent = 'Peinture…';
  status.style.display = '';
  const rt = await resolveTheme(theme, '');
  const asset = await loadBoatAsset(view.type, rt).catch((e) => {
    console.warn('Modèle 3D indisponible, modèle simplifié', e);
    return undefined;
  });
  if (req !== request) return asset?.dispose();
  const m = new ProceduralBoat(boatSpec(view.type), asset, rt);
  if (model) {
    tilt.remove(model.object);
    model.dispose();
  }
  model = m;
  tilt.add(m.object);
  if (view.inside) placeInside();
  // Quelques pas pour que les voiles prennent leur forme d'équilibre avant l'affichage.
  for (let i = 0; i < 40; i++) m.update(fakeState(), 0.1, i * 0.1);
  status.textContent = saveWarning;
  status.style.display = saveWarning ? '' : 'none';
}

function fakeState(): WorldState {
  const a = ALLURES[view.allure];
  const time = new Date();
  return {
    time,
    boat: { time, type: view.type, lat: 0, lon: 0, heading: 0, sog: 12, sail: a.kind, equipment: { foils: true, hull: true } },
    wind: { time, tws: a.aws, twd: 0 },
    sea: { time, waveHeight: 0, wavePeriod: 8, waveDirection: 0 },
    sky: { time, cloudCover: 0 },
    derived: { twa: a.awa, aws: a.aws, awa: a.awa, polarSpeed: 12, bestSail: a.kind, bestSpeed: 12, sailKind: a.kind, heel: 0, foiling: false },
  };
}

function frameCamera() {
  const s = BOAT_SPECS[view.type];
  const d = s.length * 1.25 + s.mastHeight * 0.45;
  camera.position.set(d * 0.8, s.mastHeight * 0.3, d * 0.6);
  controls.target.set(0, s.mastHeight * 0.3, 0);
  controls.update();
  sun.position.set(s.length * 2, s.mastHeight * 2.2, s.length * 1.4);
  const sh = sun.shadow.camera;
  sh.left = sh.bottom = -s.mastHeight;
  sh.right = sh.top = s.mastHeight;
  sh.far = s.mastHeight * 6;
  sh.updateProjectionMatrix();
}

/** Vue intérieure : œil du marin assis, regard libre autour de ce point (la caméra tourne sur elle-même). */
function placeInside() {
  const sh = model?.shelter;
  if (!sh) return;
  turn.rotation.y = 0;
  tilt.rotation.z = 0;
  tilt.updateMatrixWorld(true);
  const eye = new THREE.Vector3(...sh.spec.eye).setX(-sh.spec.seatX * 0.5);
  model!.object.localToWorld(eye);
  const back = new THREE.Vector3(0, 0, 1).transformDirection(model!.object.matrixWorld).multiplyScalar(0.05);
  controls.target.copy(eye);
  camera.position.copy(eye).add(back).add(new THREE.Vector3(0, 0.004, 0));
  controls.minDistance = 0.01;
  controls.maxDistance = 0.06;
  controls.maxPolarAngle = Math.PI * 0.95;
  camera.fov = 70;
  camera.near = 0.02;
  camera.updateProjectionMatrix();
  controls.update();
}

function setInside(on: boolean) {
  view.inside = on && !!SHELTERS[view.type];
  insideBtn.setAttribute('aria-pressed', String(view.inside));
  model?.shelter?.setInside(view.inside);
  if (view.inside) return placeInside();
  controls.minDistance = 0;
  controls.maxDistance = Infinity;
  controls.maxPolarAngle = Math.PI * 0.62;
  camera.fov = 40;
  camera.near = 0.1;
  camera.updateProjectionMatrix();
  frameCamera();
}

function applyLight() {
  scene.background = skyTexture(view.night);
  sun.intensity = view.night ? 0.15 : 3;
  sun.color.set(view.night ? '#9fb4ff' : '#fff4e0');
  hemi.intensity = view.night ? 0.12 : 0.8;
  scene.environmentIntensity = view.night ? 0.08 : 1;
  (water.material as THREE.MeshPhysicalMaterial).color.set(view.night ? '#061826' : '#16506d');
}

// ---------------------------------------------------------------- Barre d'outils
const toolbar = el('div', 'toolbar');
stage.append(toolbar);
const typeSel = selectEl(
  BOAT_TYPES.map((t) => [t, BOAT_SPECS[t].label]),
  view.type,
  (v) => {
    view.type = v as BoatType;
    insideBtn.hidden = !SHELTERS[view.type];
    setInside(false);
    rebuild();
  },
);
const allureSel = selectEl(
  (Object.keys(ALLURES) as Allure[]).map((k) => [k, ALLURES[k].label]),
  view.allure,
  (v) => {
    view.allure = v as Allure;
    rebuild();
  },
);
const nightBtn = toggleBtn('Nuit', view.night, (on) => {
  view.night = on;
  applyLight();
});
const spinBtn = toggleBtn('Rotation', view.spin, (on) => (view.spin = on));
const insideBtn = toggleBtn('Vue intérieure', view.inside, (on) => setInside(on));
insideBtn.title = 'Se placer dans l’abri (cockpit fermé) pour le décorer';
insideBtn.hidden = !SHELTERS[view.type];
const openView = el('a', 'button', 'Voir en mer ↗') as HTMLAnchorElement;
openView.href = `${BASE}?theme=atelier`;
openView.target = 'vr3d-vue';
openView.title = 'Ouvre la vue 3D avec ce thème (mis à jour en direct)';
toolbar.append(typeSel, allureSel, nightBtn, spinBtn, insideBtn, el('div', 'spacer'), openView);

// ---------------------------------------------------------------- Panneau
function renderPanel() {
  panel.replaceChildren();
  panel.append(el('h1', '', 'Atelier de thèmes'));
  panel.append(el('p', 'lead', 'Couleurs, motifs, logos : le bateau se repeint en direct. Exportez le JSON pour le publier.'));

  // Départ
  const start = section('Thème', true);
  start.append(
    row('Partir de', selectEl(
      [['', '—'], ['defaut', 'Thème par défaut'], ...catalogue.themes.map((id) => [id, id] as [string, string])],
      '',
      (v) => v && startFrom(v),
    )),
    row('Nom', textEl(theme.nom, (v) => (theme.nom = v))),
    row('Identifiant', textEl(theme.id, (v) => (theme.id = slug(v) || 'mon-theme'))),
  );

  // Coque
  const c = theme.coque;
  const hull = section('Coque', true);
  hull.append(
    row('Bordé', colorEl(c.couleur, (v) => (c.couleur = v))),
    row('Vers le livet', optColor(c.haut, '#0a2348', (v) => (c.haut = v))),
    row('Bande', colorEl(c.bande, (v) => (c.bande = v))),
    row('Carène', colorEl(c.carene, (v) => (c.carene = v))),
    row('Liseré', optColor(c.lisere, '#d4af37', (v) => (c.lisere = v))),
    row('Finition', selectEl(finishes(), c.finition ?? 'satin', (v) => (c.finition = v as Finish))),
  );
  const patterns: [HullPattern, string, string][] = [
    ['bordages', 'Bordages', '#6b4a2b'],
    ['ecailles', 'Écailles', '#bff0ee'],
    ['grecque', 'Frise grecque', '#d4af37'],
    ['carbone', 'Carbone', '#000000'],
  ];
  for (const [type, label, def] of patterns) {
    const cur = c.motifs?.find((m) => m.type === type);
    hull.append(
      row(label, optColor(cur?.couleur, def, (v) => {
        const rest = (c.motifs ?? []).filter((m) => m.type !== type);
        c.motifs = v ? [...rest, { type, couleur: v }] : rest;
      })),
    );
  }

  // Décors de coque
  const decals = section('Décors de coque', false);
  (c.decors ?? []).forEach((d, i) => {
    decals.append(
      item(d.image, [
        row('Le long', rangeEl(d.position[0], 0, 1, 0.01, (v) => (d.position[0] = v), pct)),
        row('Hauteur', rangeEl(d.position[1], 0, 1.2, 0.01, (v) => (d.position[1] = v), pct)),
        row('Largeur', rangeEl(d.taille, 0.2, 12, 0.1, (v) => (d.taille = v), (v) => `${v.toFixed(1)} m`)),
        row('Vers l’étrave', checkEl(!!d.versEtrave, (v) => (d.versEtrave = v || undefined))),
      ], (img) => (d.image = img), () => {
        c.decors!.splice(i, 1);
        renderPanel();
        changed();
      }),
    );
  });
  decals.append(
    actions(fileBtn('+ Ajouter un décor', (img) => {
      (c.decors ??= []).push({ image: img, position: [0.3, 0.55], taille: 2 });
      renderPanel();
      changed();
    })),
    el('p', 'hint', 'Même place des deux côtés, toujours lisible. « Vers l’étrave » retourne l’image à bâbord (flèche, trident…).'),
  );

  // Pont, mât, appendices
  const deck = section('Pont, mât, appendices', false);
  deck.append(
    row('Pont', colorEl(theme.pont.couleur, (v) => (theme.pont.couleur = v))),
    row('Lattes', checkEl(theme.pont.motif === 'lattes', (v) => (theme.pont.motif = v ? 'lattes' : 'aucun'))),
    row('Mât, bôme', colorEl(theme.mat?.couleur ?? '#16191e', (v) => (theme.mat = { couleur: v }))),
    row('Appendices', colorEl(theme.appendices?.couleur ?? '#16191e', (v) => (theme.appendices = { ...theme.appendices, couleur: v }))),
    row('Finition', selectEl(finishes(), theme.appendices?.finition ?? 'satin', (v) =>
      (theme.appendices = { couleur: theme.appendices?.couleur ?? '#16191e', finition: v as Finish }))),
  );

  // Voiles
  const v = theme.voiles;
  const sails = section('Voiles', true);
  sails.append(
    row('Toile', colorEl(v.toile, (x) => (v.toile = x))),
    row('Vers la bordure', optColor(v.bas, '#7fcfc4', (x) => (v.bas = x))),
    row('Translucidité', rangeEl(v.translucidite, 0, 1, 0.01, (x) => (v.translucidite = x), pct)),
    row('Ralingues', optColor(v.bordures, '#4a4f57', (x) => (v.bordures = x))),
    row('Pièces', checkEl(!!v.pieces, (x) => (v.pieces = x || undefined))),
    row('Effilochée', rangeEl(v.effilochee ?? 0, 0, 1, 0.01, (x) => (v.effilochee = x || undefined), pct)),
  );

  // Logos de voiles
  const logos = section('Logos de voiles', false);
  (v.logos ?? []).forEach((l, i) => {
    logos.append(
      item(l.image, [
        row('Voile', selectEl([['gv', 'Grand-voile'], ['foc', 'Focs'], ['spi', 'Spi'], ['toutes', 'Toutes']], l.voile, (x) => (l.voile = x as SailLogo['voile']))),
        row('Guindant → chute', rangeEl(l.position[0], 0, 1, 0.01, (x) => (l.position[0] = x), pct)),
        row('Hauteur', rangeEl(l.position[1], 0, 1, 0.01, (x) => (l.position[1] = x), pct)),
        row('Largeur', rangeEl(l.taille, 0.05, 1, 0.01, (x) => (l.taille = x), pct)),
        row('Opacité', rangeEl(l.opacite ?? 1, 0.1, 1, 0.01, (x) => (l.opacite = x), pct)),
      ], (img) => (l.image = img), () => {
        v.logos!.splice(i, 1);
        renderPanel();
        changed();
      }),
    );
  });
  logos.append(
    actions(fileBtn('+ Ajouter un logo', (img) => {
      (v.logos ??= []).push({ voile: 'gv', image: img, position: [0.45, 0.55], taille: 0.4 });
      renderPanel();
      changed();
    })),
    el('p', 'hint', 'Largeur en part de la voile : le logo garde la même allure sur toutes les classes. SVG ou PNG transparent conseillés.'),
  );

  // Extras
  const extras = section('Pavillon, fanal, sillage', false);
  const flag = el('div', 'item');
  if (theme.pavillon) {
    flag.append(img(theme.pavillon.image), el('div', 'actions'));
    flag.lastElementChild!.append(
      fileBtn('Changer', (x) => {
        theme.pavillon = { image: x };
        renderPanel();
        changed();
      }),
      button('Retirer', 'danger', () => {
        theme.pavillon = undefined;
        renderPanel();
        changed();
      }),
    );
    extras.append(flag);
  } else
    extras.append(
      actions(fileBtn('+ Pavillon en tête de mât', (x) => {
        theme.pavillon = { image: x };
        renderPanel();
        changed();
      })),
    );
  extras.append(
    row('Fanal (nuit)', optColor(theme.fanal?.couleur, '#ffb347', (x) => (theme.fanal = x ? { couleur: x } : undefined))),
    row('Sillage lumineux', optColor(theme.sillage?.lueur, '#2fd6ff', (x) => (theme.sillage = x ? { lueur: x } : undefined))),
    el('p', 'hint', 'Fanal et sillage lumineux s’allument la nuit (bouton « Nuit » ; le sillage se voit en mer, « Voir en mer »).'),
  );

  // Intérieur
  const inner = section('Intérieur (abri)', false);
  const it = (theme.interieur ??= { ...defaultTheme(view.type).interieur! });
  const MASCOTS: [Mascot, string][] = [
    ['perroquet', 'Perroquet'],
    ['nounours', 'Nounours'],
    ['coquillage', 'Coquillage'],
    ['lanterne', 'Lanterne'],
  ];
  inner.append(
    row('Parois', colorEl(it.parois, (x) => (it.parois = x))),
    row('Matière', selectEl([['uni', 'Uni'], ['bois', 'Bois'], ['carbone', 'Carbone'], ['nacre', 'Nacre']], it.motif ?? 'uni', (x) => {
      it.motif = x as WallPattern;
    })),
    row('Sol', colorEl(it.sol, (x) => (it.sol = x))),
    row('Sièges', colorEl(it.siege, (x) => (it.siege = x))),
    row('Pouf', optColor(it.pouf, '#c0392b', (x) => (it.pouf = x))),
    row('Capote / casquette', colorEl(it.capote ?? '#2e3a46', (x) => (it.capote = x))),
    row('Lumière (nuit)', colorEl(it.lumiere, (x) => (it.lumiere = x))),
  );
  const mascots = el('div', 'checks');
  for (const [m, label] of MASCOTS) {
    const lab = el('label', 'check');
    lab.append(
      checkEl(!!it.mascottes?.includes(m), (on) => {
        const set = new Set(it.mascottes ?? []);
        if (on) set.add(m);
        else set.delete(m);
        it.mascottes = [...set];
      }),
      document.createTextNode(label),
    );
    mascots.append(lab);
  }
  inner.append(row('Objets', mascots));
  (it.images ?? []).forEach((im, i) => {
    inner.append(
      item(im.image, [
        row('Paroi', selectEl([['cloison', 'Cloison avant'], ['babord', 'Bâbord'], ['tribord', 'Tribord']], im.mur, (x) => {
          im.mur = x as CabinImage['mur'];
        })),
        row('Gauche → droite', rangeEl(im.position[0], -1, 1, 0.01, (x) => (im.position[0] = x), pct)),
        row('Hauteur', rangeEl(im.position[1], 0, 1, 0.01, (x) => (im.position[1] = x), pct)),
        row('Largeur', rangeEl(im.taille, 0.1, 0.8, 0.01, (x) => (im.taille = x), (x) => `${Math.round(x * 100)} cm`)),
      ], (src) => (im.image = src), () => {
        it.images!.splice(i, 1);
        renderPanel();
        changed();
      }),
    );
  });
  inner.append(
    actions(fileBtn('+ Ajouter une image', (src) => {
      (it.images ??= []).push({ image: src, mur: 'cloison', position: [0, 0.5], taille: 0.35 });
      renderPanel();
      changed();
    })),
    el('p', 'hint', SHELTERS[view.type]
      ? 'Bouton « Vue intérieure » pour s’asseoir dans l’abri. Images collées sur la cloison avant (en bas, devant les jambes) ou sur les parois latérales.'
      : 'Ce bateau n’a pas encore d’abri : l’intérieur se voit sur les autres bateaux.'),
  );

  // Fichier
  const file = section('Fichier', true);
  const importInput = el('input') as HTMLInputElement;
  importInput.type = 'file';
  importInput.accept = 'application/json,.json';
  importInput.hidden = true;
  importInput.onchange = async () => {
    const f = importInput.files?.[0];
    importInput.value = '';
    if (!f) return;
    try {
      theme = await embedImages(normalize(JSON.parse(await f.text())), `${BASE}themes/${slug(f.name.replace(/\.json$/, ''))}/`);
      renderPanel();
      changed();
    } catch (e) {
      alert(`Fichier illisible : ${(e as Error).message}`);
    }
  };
  file.append(
    actions(
      button('Exporter le JSON', 'primary', exportJson),
      button('Importer…', '', () => importInput.click()),
      button('Recommencer', 'danger', () => {
        if (!confirm('Repartir du thème par défaut ? Le thème en cours sera perdu s’il n’est pas exporté.')) return;
        theme = defaultTheme(view.type);
        theme.id = 'mon-theme';
        theme.nom = 'Mon thème';
        renderPanel();
        changed();
      }),
    ),
    importInput,
    el('p', 'hint', `Pour le publier : déposer le fichier sous public/themes/${theme.id}/theme.json, puis ajouter « ${theme.id} » à public/themes/catalogue.json (et le joueur qui le porte).`),
  );
}

async function startFrom(id: string) {
  if (id === 'defaut') {
    theme = { ...defaultTheme(view.type), id: 'mon-theme', nom: 'Mon thème' };
  } else {
    const r = await fetch(`${BASE}themes/${id}/theme.json`);
    if (!r.ok) return alert(`Thème ${id} introuvable`);
    theme = await embedImages(normalize({ ...(await r.json()), id: `${id}-perso` }), `${BASE}themes/${id}/`);
  }
  renderPanel();
  changed();
}

/** Remplace les chemins d'images (relatifs au dossier du thème) par des adresses data:, pour un JSON autonome. */
async function embedImages(t: BoatTheme, folder: string): Promise<BoatTheme> {
  const map = new Map<string, string>();
  await Promise.all(
    themeImages(t).map(async (src) => {
      if (src.startsWith('data:')) return;
      try {
        const r = await fetch(/^(https?:|\/)/.test(src) ? src : folder + src);
        if (!r.ok) throw new Error(String(r.status));
        map.set(src, await blobToDataUrl(await r.blob()));
      } catch {
        console.warn(`Image introuvable : ${src}`);
      }
    }),
  );
  const swap = (s: string) => map.get(s) ?? s;
  t.coque.decors?.forEach((d) => (d.image = swap(d.image)));
  t.voiles.logos?.forEach((l) => (l.image = swap(l.image)));
  if (t.pavillon) t.pavillon.image = swap(t.pavillon.image);
  t.interieur?.images?.forEach((i) => (i.image = swap(i.image)));
  return t;
}

function exportJson() {
  const blob = new Blob([JSON.stringify(theme, null, 2)], { type: 'application/json' });
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = `${theme.id || 'theme'}.json`;
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 1000);
}

// ---------------------------------------------------------------- Images importées
function blobToDataUrl(b: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const r = new FileReader();
    r.onload = () => resolve(r.result as string);
    r.onerror = () => reject(r.error);
    r.readAsDataURL(b);
  });
}

/** Lit une image ; les images matricielles sont ramenées à 1024 px au plus (JSON léger). */
async function readImage(f: File): Promise<string> {
  const url = await blobToDataUrl(f);
  if (f.type === 'image/svg+xml') return url;
  const im = await new Promise<HTMLImageElement>((resolve, reject) => {
    const i = new Image();
    i.onload = () => resolve(i);
    i.onerror = () => reject(new Error('image illisible'));
    i.src = url;
  });
  const k = Math.min(1, 1024 / Math.max(im.width, im.height));
  if (k === 1 && f.size < 400_000) return url;
  const c = document.createElement('canvas');
  c.width = Math.round(im.width * k);
  c.height = Math.round(im.height * k);
  c.getContext('2d')!.drawImage(im, 0, 0, c.width, c.height);
  return c.toDataURL(f.type === 'image/jpeg' ? 'image/jpeg' : 'image/png', 0.9);
}

// ---------------------------------------------------------------- Petits composants
function el<K extends keyof HTMLElementTagNameMap>(tag: K, cls = '', text = ''): HTMLElementTagNameMap[K] {
  const e = document.createElement(tag);
  if (cls) e.className = cls;
  if (text) e.textContent = text;
  return e;
}
function section(title: string, open: boolean): HTMLElement {
  const d = el('details');
  d.open = open;
  d.append(el('summary', '', title));
  const body = el('div', 'body');
  d.append(body);
  panel.append(d);
  return body;
}
function row(label: string, ...controls: HTMLElement[]): HTMLElement {
  const r = el('label', 'row');
  r.append(el('span', '', label));
  const box = el('div', 'inline');
  box.append(...controls);
  r.append(box);
  return r;
}
function actions(...children: HTMLElement[]): HTMLElement {
  const a = el('div', 'actions');
  a.append(...children);
  return a;
}
function button(text: string, cls: string, on: () => void): HTMLButtonElement {
  const b = el('button', cls, text);
  b.type = 'button';
  b.onclick = on;
  return b;
}
function toggleBtn(text: string, on: boolean, set: (v: boolean) => void): HTMLButtonElement {
  // L'état est porté par aria-pressed : il peut être changé de l'extérieur.
  const b = button(text, '', () => {
    on = b.getAttribute('aria-pressed') !== 'true';
    b.setAttribute('aria-pressed', String(on));
    set(on);
  });
  b.setAttribute('aria-pressed', String(on));
  return b;
}
function colorEl(value: string, set: (v: string) => void): HTMLInputElement {
  const i = el('input');
  i.type = 'color';
  i.value = toHex(value);
  i.oninput = () => {
    set(i.value);
    changed();
  };
  return i;
}
/** Couleur facultative : case à cocher + couleur. */
function optColor(value: string | undefined, def: string, set: (v: string | undefined) => void): HTMLElement {
  const box = el('span', 'inline');
  const check = el('input');
  check.type = 'checkbox';
  check.checked = value !== undefined;
  const color = el('input');
  color.type = 'color';
  color.value = toHex(value ?? def);
  color.disabled = !check.checked;
  check.onchange = () => {
    color.disabled = !check.checked;
    set(check.checked ? color.value : undefined);
    changed();
  };
  color.oninput = () => {
    set(color.value);
    changed();
  };
  box.append(check, color);
  return box;
}
function checkEl(value: boolean, set: (v: boolean) => void): HTMLInputElement {
  const i = el('input');
  i.type = 'checkbox';
  i.checked = value;
  i.onchange = () => {
    set(i.checked);
    changed();
  };
  return i;
}
function rangeEl(value: number, min: number, max: number, step: number, set: (v: number) => void, fmt: (v: number) => string): HTMLElement {
  const box = el('span', 'inline');
  const i = el('input');
  i.type = 'range';
  Object.assign(i, { min, max, step });
  i.value = String(value);
  const out = el('output', '', fmt(value));
  i.oninput = () => {
    const v = Number(i.value);
    out.textContent = fmt(v);
    set(v);
    changed();
  };
  box.append(i, out);
  return box;
}
function selectEl(options: [string, string][], value: string, on: (v: string) => void): HTMLSelectElement {
  const s = el('select');
  for (const [v, l] of options) s.append(new Option(l, v, false, v === value));
  s.onchange = () => {
    on(s.value);
    changed();
  };
  return s;
}
function textEl(value: string, set: (v: string) => void): HTMLInputElement {
  const i = el('input');
  i.type = 'text';
  i.value = value;
  i.onchange = () => {
    set(i.value.trim());
    changed();
  };
  return i;
}
function fileBtn(text: string, on: (dataUrl: string) => void): HTMLElement {
  const input = el('input');
  input.type = 'file';
  input.accept = 'image/svg+xml,image/png,image/jpeg,image/webp';
  input.hidden = true;
  input.onchange = async () => {
    const f = input.files?.[0];
    input.value = '';
    if (!f) return;
    try {
      on(await readImage(f));
    } catch (e) {
      alert((e as Error).message);
    }
  };
  const b = button(text, '', () => input.click());
  const wrap = el('span');
  wrap.append(b, input);
  return wrap;
}
function img(src: string): HTMLImageElement {
  const i = el('img', 'thumb');
  i.src = src;
  return i;
}
/** Élément de liste (décor, logo) : vignette, réglages, changer l'image, supprimer. */
function item(src: string, rows: HTMLElement[], setImage: (s: string) => void, remove: () => void): HTMLElement {
  const box = el('div', 'item');
  const thumb = img(src);
  box.append(thumb, ...rows);
  const a = actions(
    fileBtn('Changer l’image', (x) => {
      setImage(x);
      thumb.src = x;
      changed();
    }),
    button('Supprimer', 'danger', remove),
  );
  box.append(a);
  return box;
}
const pct = (v: number) => `${Math.round(v * 100)} %`;
const finishes = (): [string, string][] => [
  ['mat', 'Mat'],
  ['satin', 'Satiné'],
  ['brillant', 'Brillant'],
  ['metal', 'Métal'],
];
const slug = (s: string) =>
  s
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-|-$/g, '');
function toHex(c: string): string {
  return '#' + new THREE.Color(c).getHexString();
}

// ---------------------------------------------------------------- Démarrage et boucle
function resize() {
  const w = stage.clientWidth;
  const h = stage.clientHeight;
  renderer.setSize(w, h, false);
  camera.aspect = w / Math.max(1, h);
  camera.updateProjectionMatrix();
}
new ResizeObserver(resize).observe(stage);

fetch(`${BASE}themes/catalogue.json`)
  .then((r) => (r.ok ? r.json() : null))
  .then((c: Catalogue | null) => {
    if (c) catalogue = c;
    renderPanel();
  })
  .catch(() => renderPanel());
renderPanel();
applyLight();
frameCamera();
resize();
rebuild();

const clock = new THREE.Clock();
const _dir = new THREE.Vector3();
renderer.setAnimationLoop(() => {
  const dt = Math.min(clock.getDelta(), 0.1);
  const t = clock.elapsedTime;
  if (view.spin && !view.inside) turn.rotation.y += dt * 0.22;
  const s = BOAT_SPECS[view.type];
  // Légère gîte sous le vent, sans houle : on regarde la peinture, pas la navigation.
  if (!view.inside) tilt.rotation.z = THREE.MathUtils.degToRad(s.hull === 'tri' ? 2 : 7) * (Math.sin(t * 0.7) * 0.15 + 1);
  if (model) {
    model.setNight(view.night ? 1 : 0);
    const st = fakeState();
    model.update(st, dt, t);
    instruments.attach(model);
    instruments.update(st, view.night ? 1 : 0, dt);
    if (model.shelter) {
      model.shelter.setInside(view.inside);
      model.shelter.update(dt, view.night ? 1 : 0, 0, st.derived.awa, st.derived.aws, 0, model.object, () => 0);
    }
  }
  controls.update();
  // Lumière qui traverse les voiles : direction du soleil en repère caméra.
  camera.updateMatrixWorld();
  _dir.copy(sun.position).normalize().transformDirection(camera.matrixWorldInverse);
  sailLighting.dirView.value.copy(_dir);
  sailLighting.color.value.copy(sun.color).multiplyScalar(sun.intensity);
  renderer.render(scene, camera);
  if (view.inside) model?.shelter?.renderGlass(renderer, scene, camera);
});

// Accès console pour le débogage.
Object.assign(window, { atelier: { get model() { return model; }, camera, controls, scene, view } });
