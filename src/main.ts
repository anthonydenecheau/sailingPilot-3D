import * as THREE from 'three';
import './style.css';
import { DataHub } from './data/hub';
import { PolarRegistry } from './data/polar-registry';
import { SimulatedSource } from './data/sources/simulated';
import { createApiSources, createPolarSource, sourceMode } from './config';
import { computeAstro } from './astro/astro';
import { equatorialToScene, limitingMagnitude, loadStars, visibleConstellations, type StarCatalogue } from './astro/stars';
import { Environment, computePalette } from './scene/environment';
import { WaveField } from './scene/waves';
import { Ocean } from './scene/ocean';
import { Wake } from './scene/wake';
import { Breakers } from './scene/breakers';
import { ProceduralBoat } from './scene/boat';
import { loadBoatAsset, thinLines } from './scene/boat-asset';
import { Instruments } from './scene/instruments';
import { LensDrops } from './scene/lens';
import { ATELIER_KEY, ThemeRegistry, type ResolvedTheme } from './themes/theme';
import { BoatRig } from './scene/rig';
import { GustField } from './scene/gusts';
import { Spray } from './scene/spray';
import { Rain } from './scene/rain';
import { CameraRig } from './scene/cameras';
import { sailLighting, updateSailLighting } from './scene/sail';
import { Hud } from './ui/hud';
import { boatSpec } from './data/boats';
import type { BoatType } from './data/types';
import { Coast } from './data/coast';
import { WildlifeDirector } from './data/wildlife';
import { Fauna } from './scene/fauna';
import { QUALITY, loadQuality, saveQuality, type QualityLevel } from './scene/quality';

// --- Rendu
const app = document.getElementById('app')!;
const renderer = new THREE.WebGLRenderer({ antialias: true });
renderer.setPixelRatio(Math.min(devicePixelRatio, 2));
renderer.toneMapping = THREE.ACESFilmicToneMapping;
renderer.toneMappingExposure = 0.9;
renderer.shadowMap.enabled = true;
renderer.shadowMap.type = THREE.PCFSoftShadowMap;
app.append(renderer.domElement);

const scene = new THREE.Scene();
const env = new Environment(scene);
const waves = new WaveField(renderer);
const wake = new Wake();
const gusts = new GustField(env.sky.cloudUniforms);
const ocean = new Ocean(waves, wake, env.sky.shadowTarget.texture, gusts.target.texture);
scene.add(ocean.mesh);
const spray = new Spray();
scene.add(spray.points);
const rain = new Rain();
scene.add(rain.lines);
const breakers = new Breakers();
scene.add(breakers.points);
// Faune : côtes (distance à terre), tirage des rencontres (données), animaux (rendu).
const coast = new Coast();
coast.load(`${import.meta.env.BASE_URL}data/coast.json`);
const wildlife = new WildlifeDirector();
const fauna = new Fauna();
// Étoiles et constellations (catalogue réel) ; sans le fichier, la nuit reste simplement sans étoiles.
let starCat: StarCatalogue | null = null;
loadStars(`${import.meta.env.BASE_URL}data/etoiles.json`)
  .then((c) => env.sky.stars.setCatalogue((starCat = c)))
  .catch((e) => console.warn('Étoiles indisponibles', e));
scene.add(fauna.root);

let boatType: BoatType = 'imoca';
const rig = new BoatRig(new ProceduralBoat(boatSpec(boatType)));
scene.add(rig.root);
const cams = new CameraRig(renderer.domElement);
cams.frame(rig);

const instruments = new Instruments();
const lens = new LensDrops();
let lensDrops = true;
let moonScale = 1;
const _down = new THREE.Vector3();

// --- Thèmes (apparence du bateau selon le joueur ou les données).
const themes = new ThemeRegistry();
let themeId: string | null = null;
let theme: ResolvedTheme | null = null;
let boatRequest = 0;

/**
 * Modèle détaillé (GLB) + thème, chargés en arrière-plan ; le modèle affiché reste en place en attendant
 * (modèle procédural au tout début, ou si le fichier manque).
 */
function loadDetailedBoat(type: BoatType, id: string | null) {
  const req = ++boatRequest;
  const themeP = id ? themes.load(id) : Promise.resolve(null);
  themeP
    .then(async (rt) => {
      const asset = await loadBoatAsset(type, rt).catch((e) => {
        console.warn(`Modèle 3D ${type} indisponible, modèle procédural conservé`, e);
        return undefined;
      });
      if (req !== boatRequest) return asset?.dispose();
      theme = rt;
      rig.setModel(new ProceduralBoat(boatSpec(type), asset, rt));
    })
    .catch((e) => console.warn(e));
}
loadDetailedBoat(boatType, themeId);

// --- Données
const mode = sourceMode();
const polars = new PolarRegistry(createPolarSource());
const hub = new DataHub(polars);
let sim: SimulatedSource | null = null;
let sourceName = 'Simulation';
if (mode === 'sim') {
  sim = new SimulatedSource(polars);
  hub.addSource(sim);
} else {
  const sources = createApiSources();
  sourceName = sources.map((s) => s.name).join(' + ') || 'aucune API configurée';
  sources.forEach((s) => hub.addSource(s));
}

// --- Interface
const hud = new Hud(app, mode, {
  onCamera: (m) => cams.setMode(m),
  onSpray: (v) => (spray.intensity = v),
  onLensDrops: (on) => (lensDrops = on),
  onMoonScale: (k) => (moonScale = k),
  onFauna: (v) => (wildlife.frequency = v),
  onQuality: (level) => applyQuality(level, true),
  onConstellations: (ids) => env.sky.stars.select(ids),
  onFaunaCall: () => {
    if (!wildlife.call()) hud.toast('Aucun animal dans les parages');
  },
});
if (sim) {
  const s = sim;
  hud.attachSimulation(app, s, () => polars.get(s.settings.boatType), () => {
    hub.timeScale = s.settings.timeScale;
  });
}
// Thèmes proposés ; « ?theme=<id> » dans l'adresse impose un thème (l'atelier ouvre la vue avec ?theme=atelier).
const themeParam = new URLSearchParams(location.search).get('theme');
if (sim && themeParam) sim.settings.skin = themeParam;
themes.init().then(() =>
  hud.setThemes([...themes.catalogue.themes, ...(ThemeRegistry.hasAtelier() ? ['atelier'] : [])], sim?.settings.skin),
);
// L'atelier (autre onglet) a modifié son thème : on repeint si c'est celui affiché.
addEventListener('storage', (e) => {
  if (e.key === ATELIER_KEY && themeId === 'atelier') loadDetailedBoat(boatType, themeId);
});

const waiting = document.createElement('div');
waiting.className = 'waiting';
waiting.textContent = mode === 'api' ? `En attente des données (${sourceName})…` : 'Démarrage…';
app.append(waiting);

function resize() {
  const w = app.clientWidth;
  const h = app.clientHeight;
  renderer.setSize(w, h);
  thinLines.viewH.value = renderer.domElement.height;
  cams.resize(w, h);
}
addEventListener('resize', resize);

/** Qualité graphique : résolution, maillage de la mer, nuages, ombres, sillage. */
function applyQuality(level: QualityLevel, save = false) {
  const q = QUALITY[level];
  renderer.setPixelRatio(Math.min(devicePixelRatio, q.maxPixelRatio) * q.renderScale);
  ocean.setSegments(q.oceanSegments);
  env.sky.setScale(q.skyScale);
  env.sun.castShadow = q.shadows;
  const sh = env.sun.shadow;
  if (sh.mapSize.x !== q.shadowMap) {
    sh.mapSize.set(q.shadowMap, q.shadowMap);
    sh.map?.dispose();
    sh.map = null;
  }
  // Gréement et voiles stabilisés : câbles d'au moins ~1,5 px, marge d'ombre à la mesure de la carte (texels).
  thinLines.minPx.value = q.steadyRig ? 1.6 : 0;
  const texel = (sh.camera.right - sh.camera.left) / q.shadowMap;
  sh.normalBias = q.steadyRig ? texel * 2 : 0;
  sailLighting.shadowLift.value = q.steadyRig ? (texel * 20) / (sh.camera.far - sh.camera.near) : 0;
  wake.setResolution(q.wakeMap);
  hud.setQuality(level);
  if (save) saveQuality(level);
  resize();
}
applyQuality(loadQuality());

// --- Boucle
const clock = new THREE.Clock();
let t = 0;
let hudTimer = 0;
renderer.setAnimationLoop(() => {
  const dt = Math.min(0.1, clock.getDelta());
  t += dt;
  const sample = hub.sample(performance.now());
  if (!sample) {
    renderer.render(scene, cams.camera);
    lens.render(renderer);
    return;
  }
  waiting.hidden = true;
  const { state, moved } = sample;

  // Changement de type de bateau reçu dans les données → nouveau modèle 3D.
  if (state.boat.type !== boatType) {
    boatType = state.boat.type;
    rig.setModel(new ProceduralBoat(boatSpec(boatType), undefined, theme));
    wake.reset();
    cams.frame(rig);
    loadDetailedBoat(boatType, themeId);
  }
  // Changement de thème (joueur ou thème imposé par les données).
  const wantedTheme = themes.resolveId(state.boat.skin, state.boat.player);
  if (wantedTheme !== themeId) {
    themeId = wantedTheme;
    loadDetailedBoat(boatType, themeId);
  }

  const astro = computeAstro(state.time, state.boat.lat, state.boat.lon);
  // Pluie au bateau : celle des données (mm/h → 0..1) ou celle du grain qui passe au-dessus.
  const rainData = 1 - Math.exp(-(state.sky.precipitation ?? 0) / 8);
  const rainNow = Math.max(rainData, env.sky.squallAtBoat * 0.95);
  const palette = computePalette(astro, state.sky.cloudCover, rainNow, state.sky.squalls ?? 0);
  palette.moonRadius *= moonScale;
  // Lumière directe du soleil sur le bateau : masquée quand l'ombre d'un nuage passe dessus.
  // (La mer, elle, calcule l'ombre des nuages pixel par pixel à partir de `sunAbove`.)
  palette.sunLight.copy(palette.sunAbove).multiplyScalar(env.sky.sunVisibility);

  // Repère scène : x = Est, z = -Nord.
  const sceneMoved: [number, number] = [moved[0], -moved[1]];
  waves.configure(state.sea.waveHeight, state.sea.wavePeriod, state.sea.waveDirection, state.wind.tws, state.wind.twd, t);
  waves.advance(sceneMoved[0], sceneMoved[1]);

  waves.update(renderer, t, dt);
  // Risées : vent local au bateau (rafale ou molle) d'après le champ de rafales.
  gusts.update(state.wind.tws, state.wind.twd, sceneMoved, env.sky.squallAtBoat, dt * hub.timeScale);
  const gustKn = state.wind.gust ?? state.wind.tws;
  const localTws = Math.max(0, state.wind.tws + (gustKn - state.wind.tws) * gusts.atBoat);
  /** Pression dans les voiles : -1 (molle) … +1 (pleine rafale). */
  const pressure = THREE.MathUtils.clamp((localTws - state.wind.tws) / Math.max(3, state.wind.tws * 0.25), -1, 1.3);
  rig.update(state, waves, t, dt, pressure);
  rig.model.setNight?.(1 - palette.daylight);
  instruments.attach(rig.model);
  instruments.update(state, 1 - palette.daylight, dt);
  rig.model.update(state, dt, t, pressure);
  wake.update(state, rig, waves, t);
  wake.render(renderer);
  cams.update(rig, dt, state);
  // Abri : vitres vues de dedans (gouttes qui ruissellent), éclairage de nuit, lanterne, joystick.
  const shelter = rig.model.shelter;
  hud.setShelter(!!shelter, () => cams.setMode('cockpit'));
  const inside = cams.mode === 'abri' && !!shelter;
  if (shelter) {
    shelter.setInside(inside);
    shelter.update(dt, 1 - palette.daylight, state.boat.heading, state.derived.awa, state.derived.aws, rainNow, rig.boatFrame, (p) =>
      inside ? spray.countNear(p, 2.5) : 0,
    );
  }
  // Gouttes sur la vue embarquée : embruns autour de la caméra et pluie.
  const onboard = lensDrops && (cams.mode === 'cockpit' || cams.mode === 'etrave');
  // Les grosses gouttes coulent vers le bas réel : la gîte de la caméra incline leur trajet à l'écran.
  _down.set(0, -1, 0).transformDirection(cams.camera.matrixWorldInverse);
  const fl = Math.hypot(_down.x, _down.y) || 1;
  lens.update(renderer, dt, onboard, onboard ? spray.countNear(cams.camera.position, 5) : 0, onboard ? rainNow : 0, { x: _down.x / fl, y: -_down.y / fl });
  env.update(palette, cams.camera, t, state.wind.twd, state.wind.tws, sceneMoved, dt * hub.timeScale);
  const skyTurn = equatorialToScene(state.time, state.boat.lat, state.boat.lon);
  env.sky.stars.update(skyTurn, limitingMagnitude(astro.sun.altitude, astro.moon.altitude, astro.moon.illumination), palette.daylight);
  updateSailLighting(palette, cams.camera);
  gusts.render(renderer);
  ocean.setHull(rig.model.volume, rig.boatFrame);
  ocean.update(t, palette, state.sea.waveHeight, state.wind.tws, state.wind.twd, env.sky.envMap, gustKn);
  // Bioluminescence du thème : sillage et embruns lumineux, seulement la nuit.
  const night = THREE.MathUtils.smoothstep(1 - palette.daylight, 0.5, 0.9);
  const glow = theme?.theme.sillage ? new THREE.Color(theme.theme.sillage.lueur).multiplyScalar(night) : new THREE.Color(0, 0, 0);
  (ocean.mat.uniforms.uWakeGlow.value as THREE.Color).copy(glow);
  spray.glow.copy(glow).multiplyScalar(0.6);
  breakers.update(renderer, waves, palette, state.wind.tws, state.wind.twd, sceneMoved, dt);
  spray.update(state, rig, waves, palette, renderer, sceneMoved, t, dt);
  rain.update(state, palette, dt, inside);
  // Faune croisée en route, selon le lieu, la saison, l'heure et le hasard.
  const shore = coast.query(state.boat.lat, state.boat.lon);
  wildlife.update(dt, {
    lat: state.boat.lat,
    lon: state.boat.lon,
    month: state.time.getUTCMonth() + 1,
    coastNm: shore.distanceNm,
    onLand: shore.onLand,
    night: 1 - palette.daylight,
    sog: state.boat.sog,
  });
  for (const ev of wildlife.takeEvents()) hud.toast(ev.text);
  const spec = rig.model.spec;
  fauna.update(wildlife.active, { t, dt, heading: state.boat.heading, sog: state.boat.sog, length: spec.length, beam: spec.beam, waves, twd: state.wind.twd, tws: state.wind.tws }, palette, renderer);
  renderer.toneMappingExposure = 0.75 + 0.5 * (1 - palette.daylight);

  env.sky.capture(renderer, cams.camera, dt);

  hudTimer -= dt;
  if (hudTimer <= 0) {
    hudTimer = 0.2;
    hud.setFauna(faunaSummary(shore));
    if (starCat) hud.setConstellations(visibleConstellations(starCat, skyTurn), astro.sun.altitude, state.sky.cloudCover);
    hud.update(state, astro, polars.get(state.boat.type), {
      sourceName,
      lastUpdateAgo: hub.lastUpdate ? (performance.now() - hub.lastUpdate.at) / 1000 : null,
      polarFromApi: polars.loaded.has(state.boat.type) && mode === 'api',
    });
  }
  renderer.render(scene, cams.camera);
  if (inside) shelter!.renderGlass(renderer, scene, cams.camera);
  lens.render(renderer);
});

/** Ligne « Faune » : distance à la côte, animaux en vue, sinon les espèces du coin. */
function faunaSummary(shore: { distanceNm: number; onLand: boolean }): string {
  if (shore.onLand) return 'à terre !';
  const d = shore.distanceNm;
  const coastTxt = !isFinite(d) ? '' : d < 1 ? 'côte < 1 mn' : d < 200 ? `côte à ${Math.round(d)} mn` : 'large';
  const seen = wildlife.active.map((e) => e.species.plural);
  if (seen.length) return `${coastTxt} · en vue : ${seen.join(', ')}`;
  const here = wildlife.present().slice(0, 3).map((p) => p.species.plural);
  return `${coastTxt}${here.length ? ` · ${here.join(', ')}` : ''}`;
}

// Accès console pour le débogage.
Object.assign(window, { vr3d: { THREE, hub, sim, polars, rig, cams, wake, renderer, ocean, waves, breakers, spray, env, rain, gusts, themes, instruments, lens, coast, wildlife, fauna } });
