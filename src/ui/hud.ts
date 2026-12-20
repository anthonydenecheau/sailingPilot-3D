import type { WorldState } from '../data/types';
import { BOAT_TYPES } from '../data/types';
import type { AstroState } from '../astro/astro';
import type { VisibleConstellation } from '../astro/stars';
import type { CameraMode } from '../scene/cameras';
import type { SimulatedSource } from '../data/sources/simulated';
import type { Polar } from '../data/polar';
import { BOAT_SPECS, boatSpec } from '../data/boats';
import { formatLatLon, norm360 } from '../data/geo';
import { QUALITY, QUALITY_LEVELS, type QualityLevel } from '../scene/quality';

const el = <K extends keyof HTMLElementTagNameMap>(tag: K, cls?: string, html?: string) => {
  const e = document.createElement(tag);
  if (cls) e.className = cls;
  if (html !== undefined) e.innerHTML = html;
  return e;
};
const fmt = (v: number, d = 1) => v.toFixed(d);
const deg = (v: number) => `${Math.round(norm360(v)).toString().padStart(3, '0')}°`;
const pad = (n: number) => n.toString().padStart(2, '0');
const COMPASS = ['N', 'NE', 'E', 'SE', 'S', 'SO', 'O', 'NO'];
const compass = (az: number) => COMPASS[Math.round(az / 45) % 8];
const CONSTELLATIONS_KEY = 'vr3d-constellations';
const LENS_KEY = 'vr3d-gouttes-camera';
const MOON_KEY = 'vr3d-taille-lune';
/** Sur petit écran, les panneaux démarrent repliés. */
const narrow = () => matchMedia('(max-width: 800px)').matches;

function collapsible(title: string): { panelHead: HTMLElement; body: HTMLElement } {
  const panelHead = el('div', 'panel-head', `<span>${title}</span>`);
  const toggle = el('button', 'panel-toggle');
  const body = el('div', 'panel-body');
  const set = (hidden: boolean) => {
    body.hidden = hidden;
    toggle.textContent = hidden ? 'Déplier' : 'Replier';
  };
  toggle.onclick = () => set(!body.hidden);
  set(narrow());
  panelHead.append(toggle);
  return { panelHead, body };
}

export interface HudCallbacks {
  onCamera(mode: CameraMode): void;
  onSpray(v: number): void;
  /** Gouttes d'eau sur la caméra (cockpit, étrave). */
  onLensDrops(on: boolean): void;
  /** Agrandissement de la lune (1 = taille réelle). */
  onMoonScale(k: number): void;
  /** Fréquence des rencontres avec la faune (0 = aucune). */
  onFauna(v: number): void;
  /** Faire venir tout de suite un animal du coin. */
  onFaunaCall(): void;
  /** Constellations à tracer dans le ciel (codes). */
  onConstellations(ids: string[]): void;
  /** Niveau de qualité graphique choisi. */
  onQuality(level: QualityLevel): void;
}

/** Bandeau d'informations, choix de caméra, panneaux « Données » et « Simulation ». */
export class Hud {
  private shelterBtn: HTMLButtonElement | null = null;
  private camBar: HTMLElement | null = null;
  private shelterShown = false;
  private bar = el('div', 'hud-bar');
  private details = el('div', 'panel panel-data');
  private fields = new Map<string, HTMLElement>();
  private themeSelect?: HTMLSelectElement;
  private toastBox = el('div', 'toast');
  private qualitySelect = el('select') as HTMLSelectElement;
  private toastTimer = 0;
  private chosen = new Set<string>();
  private cstRows = new Map<string, { row: HTMLElement; box: HTMLInputElement; where: HTMLElement }>();
  private cstList = el('div', 'cst-list');
  private cstTitle = el('span', '', 'Constellations');
  private cstNote = el('div', 'cst-note');
  private cstShown: string[] = [];
  private onConstellations: (ids: string[]) => void;

  /** Thèmes proposés dans le panneau Simulation. */
  setThemes(ids: string[], current?: string) {
    const sel = this.themeSelect;
    if (!sel) return;
    for (const id of ids) if (![...sel.options].some((o) => o.value === id)) sel.append(new Option(id, id));
    if (current) sel.value = current;
  }

  constructor(
    root: HTMLElement,
    private mode: 'sim' | 'api',
    cb: HudCallbacks,
  ) {
    this.onConstellations = cb.onConstellations;
    // Bandeau supérieur.
    const add = (key: string, label: string, cls = '') => {
      const item = el('div', 'hud-item');
      if (label) item.append(el('span', 'hud-label', label));
      const v = el('span', `hud-value ${cls}`);
      item.append(v);
      this.fields.set(key, v);
      this.bar.append(item);
    };
    const title = el('div', 'hud-item hud-title');
    const dot = el('span', `live-dot ${mode}`);
    const name = el('span', 'hud-value');
    this.fields.set('title', name);
    title.append(dot, name);
    this.bar.append(title);
    add('time', 'Heure', 'c-time');
    add('wind', 'Vent');
    add('speed', 'Vitesse', 'c-speed');
    add('heading', 'Cap');
    add('heel', 'Gîte', 'c-heel');
    add('sail', 'Voile');
    root.append(this.bar);

    // Caméras.
    const cams = el('div', 'cam-switch');
    const modes: [CameraMode, string][] = [
      ['tactique', 'Tactique'],
      ['poursuite', 'Poursuite'],
      ['etrave', 'Étrave'],
      ['cockpit', 'Cockpit'],
      ['abri', "À l'abri"],
    ];
    for (const [m, label] of modes) {
      const b = el('button', m === 'tactique' ? 'active' : '', label);
      if (m === 'abri') {
        b.hidden = true;
        this.shelterBtn = b;
      }
      b.onclick = () => {
        cams.querySelectorAll('button').forEach((x) => x.classList.remove('active'));
        b.classList.add('active');
        cb.onCamera(m);
      };
      cams.append(b);
    }
    this.camBar = cams;
    root.append(cams);

    // Panneau de données détaillées.
    const { panelHead: dHead, body: dBody } = collapsible('Données');
    for (const [key, label] of [
      ['source', 'Source'],
      ['pos', 'Position'],
      ['utc', 'UTC'],
      ['true', 'Vent réel'],
      ['app', 'Vent apparent'],
      ['polar', 'Polaire'],
      ['best', 'Meilleure voile'],
      ['foils', 'Foils'],
      ['sea', 'Mer'],
      ['sky', 'Nuages'],
      ['sun', 'Soleil'],
      ['moon', 'Lune'],
      ['fauna', 'Faune'],
    ] as const) {
      const row = el('div', 'row');
      row.append(el('span', 'row-label', label));
      const v = el('span', 'row-value');
      this.fields.set(key, v);
      row.append(v);
      dBody.append(row);
    }
    const qRow = el('div', 'row');
    qRow.title = 'Nestor : pour un GPU intégré ancien (Intel UHD 630), image réduite et sans ombres portées. Éco : pour les GPU intégrés récents. Élevé : mer plus fine et image plus nette, pour une carte graphique dédiée.';
    for (const l of QUALITY_LEVELS) this.qualitySelect.append(new Option(QUALITY[l].label, l));
    this.qualitySelect.onchange = () => cb.onQuality(this.qualitySelect.value as QualityLevel);
    qRow.append(el('span', 'row-label', 'Qualité graphique'), this.qualitySelect);
    dBody.append(qRow);
    dBody.append(this.slider('Embruns', 0, 2, 0.1, 1, (v) => `${Math.round(v * 100)} %`, cb.onSpray));
    const dropsLabel = el('label', 'check', '<input type="checkbox"> Gouttes sur la caméra');
    dropsLabel.title = 'Embruns et pluie sur la vue, au cockpit et à l’étrave.';
    const drops = dropsLabel.querySelector('input') as HTMLInputElement;
    drops.checked = localStorage.getItem(LENS_KEY) !== 'non';
    drops.onchange = () => {
      localStorage.setItem(LENS_KEY, drops.checked ? 'oui' : 'non');
      cb.onLensDrops(drops.checked);
    };
    cb.onLensDrops(drops.checked);
    dBody.append(dropsLabel);
    const moonRow = el('div', 'row');
    moonRow.title = 'La lune réelle est petite : un demi-degré. Agrandie, elle garde sa place et sa phase.';
    const moonSize = el('select') as HTMLSelectElement;
    for (const [v, l] of [['1', 'Réelle'], ['2', '× 2'], ['3', '× 3']]) moonSize.append(new Option(l, v));
    moonSize.value = localStorage.getItem(MOON_KEY) ?? '1';
    if (!moonSize.value) moonSize.value = '1'; // valeur mémorisée inconnue
    moonSize.onchange = () => {
      localStorage.setItem(MOON_KEY, moonSize.value);
      cb.onMoonScale(Number(moonSize.value));
    };
    cb.onMoonScale(Number(moonSize.value));
    moonRow.append(el('span', 'row-label', 'Taille de la lune'), moonSize);
    dBody.append(moonRow);
    const faunaLevels = ['aucune', 'rare', 'normale', 'fréquente', 'très fréquente'];
    const faunaValues = [0, 0.4, 1, 2.5, 6];
    dBody.append(this.slider('Rencontres avec la faune', 0, 4, 1, 2, (v) => faunaLevels[v], (v) => cb.onFauna(faunaValues[v])));
    const call = el('button', 'panel-button', 'Faire venir un animal du coin') as HTMLButtonElement;
    call.onclick = () => cb.onFaunaCall();
    dBody.append(call);
    dBody.append(this.constellationPanel());
    this.details.append(dHead, dBody);
    root.append(this.details);
    root.append(this.toastBox);
  }

  private slider(label: string, min: number, max: number, step: number, value: number, show: (v: number) => string, on: (v: number) => void): HTMLElement {
    const wrap = el('div', 'slider');
    const head = el('div', 'slider-head');
    const val = el('span', 'slider-value', show(value));
    head.append(el('span', '', label), val);
    const input = el('input') as HTMLInputElement;
    Object.assign(input, { type: 'range', min: String(min), max: String(max), step: String(step), value: String(value) });
    input.oninput = () => {
      const v = Number(input.value);
      val.textContent = show(v);
      on(v);
    };
    wrap.append(head, input);
    return wrap;
  }

  /** Liste des constellations au-dessus de l'horizon ; celles cochées sont tracées dans le ciel. */
  private constellationPanel(): HTMLElement {
    try {
      const saved = JSON.parse(localStorage.getItem(CONSTELLATIONS_KEY) ?? '[]');
      if (Array.isArray(saved)) this.chosen = new Set(saved.filter((x) => typeof x === 'string'));
    } catch {
      /* sélection illisible : on repart de zéro */
    }
    const wrap = el('div', 'cst');
    const head = el('div', 'cst-head');
    const all = el('button', 'panel-toggle', 'Toutes');
    const none = el('button', 'panel-toggle', 'Aucune');
    all.onclick = () => {
      this.cstShown.forEach((id) => this.chosen.add(id));
      this.applyConstellations();
    };
    none.onclick = () => {
      this.chosen.clear();
      this.applyConstellations();
    };
    head.append(this.cstTitle, all, none);
    wrap.append(head, this.cstNote, this.cstList);
    this.applyConstellations();
    return wrap;
  }

  private applyConstellations() {
    for (const [id, r] of this.cstRows) r.box.checked = this.chosen.has(id);
    localStorage.setItem(CONSTELLATIONS_KEY, JSON.stringify([...this.chosen]));
    this.onConstellations([...this.chosen]);
  }

  /** Constellations au-dessus de l'horizon du bateau (par ordre alphabétique), direction et hauteur. */
  setConstellations(list: VisibleConstellation[], sunAltitude: number, cloudCover: number) {
    const text = (e: HTMLElement, t: string) => {
      if (e.textContent !== t) e.textContent = t;
    };
    text(this.cstTitle, `Constellations (${list.length})`);
    text(
      this.cstNote,
      sunAltitude > -4
        ? 'Au-dessus de l’horizon. Il fait jour : étoiles invisibles, mais le tracé s’affiche.'
        : cloudCover > 0.7
          ? 'Au-dessus de l’horizon, en partie cachées par les nuages.'
          : sunAltitude > -12
            ? 'Au-dessus de l’horizon. Crépuscule : seules les étoiles brillantes se voient.'
            : 'Visibles en ce moment depuis le bateau.',
    );
    for (const c of list) {
      let r = this.cstRows.get(c.id);
      if (!r) {
        const row = el('label', 'cst-row');
        const box = el('input') as HTMLInputElement;
        box.type = 'checkbox';
        box.checked = this.chosen.has(c.id);
        box.onchange = () => {
          if (box.checked) this.chosen.add(c.id);
          else this.chosen.delete(c.id);
          this.applyConstellations();
        };
        const where = el('span', 'row-value');
        row.append(box, el('span', 'cst-name', c.nom), where);
        this.cstRows.set(c.id, (r = { row, box, where }));
      }
      text(r.where, `${c.partial ? 'en partie · ' : ''}${compass(c.azimuth)} · ${Math.max(0, Math.round(c.altitude))}°`);
    }
    const ids = list.map((c) => c.id);
    if (ids.join() !== this.cstShown.join()) {
      this.cstShown = ids;
      this.cstList.replaceChildren(...ids.map((id) => this.cstRows.get(id)!.row));
    }
  }

  /** Panneau de pilotage de la simulation (uniquement en mode simulation). */
  attachSimulation(root: HTMLElement, sim: SimulatedSource, polarFor: () => Polar, onChange: () => void) {
    const s = sim.settings;
    const panel = el('div', 'panel panel-sim');
    const { panelHead: head, body } = collapsible('Simulation');

    const select = (label: string, options: [string, string][], value: string, on: (v: string) => void) => {
      const row = el('div', 'row');
      row.append(el('span', 'row-label', label));
      const sel = el('select') as HTMLSelectElement;
      for (const [v, l] of options) sel.append(new Option(l, v, false, v === value));
      sel.onchange = () => {
        on(sel.value);
        onChange();
      };
      row.append(sel);
      body.append(row);
      return sel;
    };
    const slide = (label: string, min: number, max: number, step: number, value: number, show: (v: number) => string, on: (v: number) => void) =>
      body.append(
        this.slider(label, min, max, step, value, show, (v) => {
          on(v);
          onChange();
        }),
      );

    select('Bateau', BOAT_TYPES.map((t) => [t, BOAT_SPECS[t].label]), s.boatType, (v) => {
      s.boatType = v as (typeof BOAT_TYPES)[number];
      refreshSails();
    });
    const sailSel = select('Voile', [], s.sail, (v) => (s.sail = v));
    const refreshSails = () => {
      sailSel.innerHTML = '';
      sailSel.append(new Option('Auto (meilleure)', 'auto', false, s.sail === 'auto'));
      for (const x of polarFor().sails) sailSel.append(new Option(x.label, x.id, false, x.id === s.sail));
      foils.disabled = !boatSpec(s.boatType).foils;
    };

    const eq = el('div', 'row');
    const foilsLabel = el('label', 'check', '<input type="checkbox"> Foils');
    const foils = foilsLabel.querySelector('input') as HTMLInputElement;
    foils.checked = s.equipment.foils;
    foils.onchange = () => {
      s.equipment.foils = foils.checked;
      onChange();
    };
    eq.append(foilsLabel);
    body.append(eq);
    refreshSails();

    // Joueur et thème.
    const playerRow = el('div', 'row');
    playerRow.append(el('span', 'row-label', 'Joueur'));
    const player = el('input') as HTMLInputElement;
    player.placeholder = 'ex. pirate-d-aghmat';
    player.value = s.player;
    player.onchange = () => {
      s.player = player.value.trim();
      onChange();
    };
    playerRow.append(player);
    body.append(playerRow);
    this.themeSelect = select('Thème', [['auto', 'Selon le joueur'], ['aucun', 'Aucun']], s.skin, (v) => (s.skin = v));
    const atelier = el('a', 'row-link', 'Créer un thème dans l’atelier ↗') as HTMLAnchorElement;
    atelier.href = `${import.meta.env.BASE_URL}atelier.html`;
    atelier.target = 'vr3d-atelier';
    body.append(atelier);

    // Heure : date/heure de départ et accélération.
    const timeRow = el('div', 'row');
    timeRow.append(el('span', 'row-label', 'Date (UTC)'));
    const dt = el('input') as HTMLInputElement;
    dt.type = 'datetime-local';
    const t = sim.time;
    dt.value = `${t.getUTCFullYear()}-${pad(t.getUTCMonth() + 1)}-${pad(t.getUTCDate())}T${pad(t.getUTCHours())}:${pad(t.getUTCMinutes())}`;
    dt.onchange = () => {
      if (!dt.value) return;
      sim.setTime(new Date(dt.value + ':00Z'));
      onChange();
    };
    timeRow.append(dt);
    body.append(timeRow);
    select('Temps', [['1', '×1 (réel)'], ['60', '×60'], ['600', '×600'], ['3600', '×3600']], String(s.timeScale), (v) => (s.timeScale = Number(v)));

    slide('Vent réel', 0, 45, 1, s.tws, (v) => `${v} nds`, (v) => (s.tws = v));
    slide('Rafales', 0, 0.8, 0.05, s.gustiness, (v) => `+${Math.round(v * 100)} %`, (v) => (s.gustiness = v));
    slide('Direction du vent', 0, 359, 1, s.twd, (v) => deg(v), (v) => (s.twd = v));
    slide('Angle au vent (pilote)', -180, 180, 1, s.targetTwa, (v) => `${v > 0 ? 'Tribord' : 'Bâbord'} ${Math.abs(v)}°`, (v) => (s.targetTwa = v));
    slide('Vagues (Hs)', 0, 8, 0.1, s.waveHeight, (v) => `${fmt(v)} m`, (v) => (s.waveHeight = v));
    slide('Période', 3, 16, 0.5, s.wavePeriod, (v) => `${fmt(v)} s`, (v) => (s.wavePeriod = v));
    slide('Nuages', 0, 1, 0.01, s.cloudCover, (v) => `${Math.round(v * 100)} %`, (v) => (s.cloudCover = v));
    slide('Pluie', 0, 30, 0.5, s.precipitation, (v) => `${fmt(v)} mm/h`, (v) => (s.precipitation = v));
    slide('Grains', 0, 1, 0.01, s.squalls, (v) => `${Math.round(v * 100)} %`, (v) => (s.squalls = v));

    panel.append(head, body);
    root.append(panel);
  }

  /**
   * Bouton « À l'abri » : seulement pour un bateau qui a un abri. S'il disparaît alors qu'il est actif,
   * on repasse en vue cockpit.
   */
  setShelter(has: boolean, onFallback: () => void) {
    if (has === this.shelterShown || !this.shelterBtn) return;
    this.shelterShown = has;
    this.shelterBtn.hidden = !has;
    if (!has && this.shelterBtn.classList.contains('active')) {
      this.camBar?.querySelectorAll('button').forEach((x) => x.classList.toggle('active', x.textContent === 'Cockpit'));
      onFallback();
    }
  }

  /** Message bref en haut de l'écran (une rencontre). */
  toast(text: string) {
    this.toastBox.textContent = text;
    this.toastBox.classList.add('show');
    clearTimeout(this.toastTimer);
    this.toastTimer = window.setTimeout(() => this.toastBox.classList.remove('show'), 6000);
  }

  setQuality(level: QualityLevel) {
    this.qualitySelect.value = level;
  }

  /** Ligne « Faune » du panneau Données. */
  setFauna(text: string) {
    const e = this.fields.get('fauna');
    if (e && e.textContent !== text) e.textContent = text;
  }

  update(state: WorldState, astro: AstroState, polar: Polar, info: { sourceName: string; lastUpdateAgo: number | null; polarFromApi: boolean }) {
    const f = (k: string, v: string) => {
      const e = this.fields.get(k);
      if (e && e.textContent !== v) e.textContent = v;
    };
    const { boat, wind, sea, sky, derived } = state;
    const spec = boatSpec(boat.type);
    const sail = polar.sails.find((s) => s.id === boat.sail);
    const best = polar.sails.find((s) => s.id === derived.bestSail);
    const t = state.time;
    const sh = astro.solarHour;

    f('title', `${spec.label} — ${this.mode === 'sim' ? 'Simulation' : 'Live'}`);
    f('time', `${pad(Math.floor(sh))}:${pad(Math.floor((sh % 1) * 60))}`);
    f('wind', `${fmt(wind.tws, 0)} nds · ${deg(wind.twd)}${wind.gust ? ` · raf. ${fmt(wind.gust, 0)}` : ''}`);
    f('speed', `${fmt(boat.sog)} nds`);
    f('heading', deg(boat.heading));
    f('heel', `${fmt(Math.abs(derived.heel), 0)}°`);
    f('sail', sail?.label ?? boat.sail);

    f('source', `${info.sourceName}${info.lastUpdateAgo !== null ? ` · maj il y a ${Math.round(info.lastUpdateAgo)} s` : ''}`);
    f('pos', formatLatLon(boat.lat, boat.lon));
    f('utc', `${t.getUTCFullYear()}-${pad(t.getUTCMonth() + 1)}-${pad(t.getUTCDate())} ${pad(t.getUTCHours())}:${pad(t.getUTCMinutes())}:${pad(t.getUTCSeconds())} (heure solaire ${pad(Math.floor(sh))}h${pad(Math.floor((sh % 1) * 60))})`);
    f('true', `${fmt(wind.tws)} nds du ${deg(wind.twd)} · TWA ${derived.twa >= 0 ? 'Tri' : 'Bâb'} ${fmt(Math.abs(derived.twa), 0)}°`);
    f('app', `${fmt(derived.aws)} nds · AWA ${fmt(Math.abs(derived.awa), 0)}°`);
    f('polar', `${fmt(derived.polarSpeed)} nds (${derived.polarSpeed > 0 ? Math.round((boat.sog / derived.polarSpeed) * 100) : 0} %)${info.polarFromApi ? '' : ' · exemple'}`);
    f('best', `${best?.label ?? derived.bestSail} · ${fmt(derived.bestSpeed)} nds`);
    f('foils', !spec.foils ? 'non équipé' : boat.equipment.foils ? (derived.foiling ? 'portent' : 'sortis') : 'non utilisés');
    f('sea', `Hs ${fmt(sea.waveHeight)} m · ${fmt(sea.wavePeriod)} s · du ${deg(sea.waveDirection)}`);
    f('sky', `${Math.round(sky.cloudCover * 100)} %${sky.precipitation ? ` · pluie ${fmt(sky.precipitation)} mm/h` : ''}${sky.squalls ? ` · grains ${Math.round(sky.squalls * 100)} %` : ''}`);
    f('sun', `haut. ${fmt(astro.sun.altitude)}° · az. ${deg(astro.sun.azimuth)}`);
    f('moon', `${astro.moon.phaseName} (${Math.round(astro.moon.illumination * 100)} %) · haut. ${fmt(astro.moon.altitude)}°`);
  }
}
