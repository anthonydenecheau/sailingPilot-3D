/**
 * Faune marine croisée en route : quelles espèces vivent là où passe le bateau, et tirage au hasard
 * des rencontres. Aucune dépendance au rendu : le moteur 3D lit `active` et `events`.
 *
 * Chaque espèce a un habitat simplifié (latitude, bassin, saison, distance à la côte) qui donne une
 * abondance relative de 0 (absente) à ~2 (très commune). Les rencontres suivent un processus de
 * Poisson : à chaque instant, la probabilité d'en voir arriver une est proportionnelle à l'abondance
 * totale du lieu ; l'espèce est tirée au prorata. Une rencontre à la fois en mer (cétacés, poissons
 * volants), deux dans le ciel. Les temps sont en temps réel (indépendants de l'accélération de la
 * simulation) : c'est un spectacle, pas un recensement.
 */

export type Behavior =
  /** Dauphins : nagent avec le bateau, sautent devant l'étrave et le long de la coque. */
  | 'etrave'
  /** Globicéphales, orques : groupe qui fait route, dos et dorsales qui sortent en cadence. */
  | 'banc'
  /** Grandes baleines : souffles, dos qui roule, sonde en montrant la caudale (parfois un saut). */
  | 'baleine'
  /** Poissons volants : s'envolent devant l'étrave et planent au ras de l'eau. */
  | 'vol-plane'
  /** Albatros : vol dynamique, grands arcs autour du bateau, une aile au ras des vagues. */
  | 'arcs'
  /** Goélands : suivent le bateau au-dessus du sillage, battent et planent. */
  | 'suivi'
  /** Cormorans, puffins : passent au ras de l'eau en ligne droite. */
  | 'passage'
  /** Fous de Bassan : tournent au-dessus d'un banc de poissons et plongent en piqué. */
  | 'piques'
  /** Frégates : planent très haut en cercles. */
  | 'cercles';

export type SpeciesId =
  | 'dauphinCommun'
  | 'grandDauphin'
  | 'dauphinBleuBlanc'
  | 'globicephale'
  | 'orque'
  | 'baleineABosse'
  | 'rorqualCommun'
  | 'cachalot'
  | 'poissonVolant'
  | 'albatros'
  | 'goeland'
  | 'cormoran'
  | 'fouDeBassan'
  | 'puffin'
  | 'fregate';

export interface FaunaContext {
  lat: number;
  lon: number;
  /** Mois (1 à 12, UTC). */
  month: number;
  /** Distance à la côte (milles). */
  coastNm: number;
  onLand: boolean;
  /** 0 = jour, 1 = nuit noire. */
  night: number;
  /** Vitesse du bateau (nds). */
  sog: number;
}

export interface Species {
  id: SpeciesId;
  /** Nom au singulier et au pluriel. */
  name: string;
  plural: string;
  air: boolean;
  behavior: Behavior;
  group: [number, number];
  /** Durée de la rencontre (s). */
  duration: [number, number];
  /** Abondance relative au lieu et au moment. */
  habitat(c: FaunaContext): number;
}

// ---------------------------------------------------------------- Zones
const abs = Math.abs;
const between = (v: number, a: number, b: number) => v >= a && v <= b;
/** Méditerranée (à l'est de Gibraltar). */
const med = (c: FaunaContext) => between(c.lat, 30, 46) && between(c.lon, -5.6, 36.5) && !(c.lon < 0 && c.lat > 43);
const northAtlantic = (c: FaunaContext) => c.lat > 0 && between(c.lon, -100, 20) && !med(c);
const northPacific = (c: FaunaContext) => between(c.lat, 18, 60) && (c.lon > 135 || c.lon < -115);
/** Hiver de l'hémisphère du bateau. */
const winter = (c: FaunaContext) => (c.lat >= 0 ? [12, 1, 2, 3, 4] : [6, 7, 8, 9, 10]).includes(c.month);
const summer = (c: FaunaContext) => (c.lat >= 0 ? [5, 6, 7, 8, 9, 10] : [11, 12, 1, 2, 3, 4]).includes(c.month);
/** Plus on s'éloigne de la côte, moins il y en a (demi-abondance à `half` milles). */
const nearCoast = (c: FaunaContext, half: number) => 1 / (1 + c.coastNm / half);

export const SPECIES: Species[] = [
  {
    id: 'dauphinCommun',
    name: 'dauphin commun',
    plural: 'dauphins communs',
    air: false,
    behavior: 'etrave',
    group: [5, 14],
    duration: [45, 110],
    habitat: (c) => {
      const a = abs(c.lat);
      // Jusqu'au nord de l'Écosse ; au sud, pas au-delà des quarantièmes.
      const base = between(a, 30, c.lat < 0 ? 45 : 58) ? 1 : between(a, 15, 30) ? 0.5 : 0;
      return base * (med(c) ? 0.7 : 1) * (c.coastNm < 250 ? 1 : 0.6);
    },
  },
  {
    id: 'grandDauphin',
    name: 'grand dauphin',
    plural: 'grands dauphins',
    air: false,
    behavior: 'etrave',
    group: [3, 9],
    duration: [40, 100],
    habitat: (c) => (abs(c.lat) < 52 ? 0.25 + 1.1 * nearCoast(c, 25) : 0),
  },
  {
    id: 'dauphinBleuBlanc',
    name: 'dauphin bleu et blanc',
    plural: 'dauphins bleu et blanc',
    air: false,
    behavior: 'etrave',
    group: [6, 16],
    duration: [40, 90],
    habitat: (c) => (med(c) ? 1.1 : abs(c.lat) < 45 && c.coastNm > 30 ? 0.35 : 0),
  },
  {
    id: 'globicephale',
    name: 'globicéphale',
    plural: 'globicéphales',
    air: false,
    behavior: 'banc',
    group: [6, 14],
    duration: [60, 120],
    habitat: (c) => {
      const a = abs(c.lat);
      if (between(c.lat, 35.7, 36.3) && between(c.lon, -6, -5)) return 1.2; // détroit de Gibraltar
      return between(a, 25, 65) && c.coastNm > 15 ? 0.45 : 0;
    },
  },
  {
    id: 'orque',
    name: 'orque',
    plural: 'orques',
    air: false,
    behavior: 'banc',
    group: [3, 7],
    duration: [60, 120],
    habitat: (c) => {
      if (between(c.lat, 35.6, 37.2) && between(c.lon, -8, -5) && between(c.month, 4, 9)) return 0.9; // Gibraltar, au printemps-été
      return abs(c.lat) > 45 ? 0.25 : 0.02;
    },
  },
  {
    id: 'baleineABosse',
    name: 'baleine à bosse',
    plural: 'baleines à bosse',
    air: false,
    behavior: 'baleine',
    group: [1, 3],
    duration: [90, 160],
    habitat: (c) => {
      const a = abs(c.lat);
      // Reproduction sous les tropiques en hiver (Antilles, Cap-Vert, Brésil…), alimentation aux hautes latitudes en été.
      if (between(a, 8, 26) && winter(c)) return c.coastNm < 300 ? 1.2 : 0.5;
      if (between(a, 45, 72) && summer(c)) return 0.6;
      return 0.08;
    },
  },
  {
    id: 'rorqualCommun',
    name: 'rorqual commun',
    plural: 'rorquals communs',
    air: false,
    behavior: 'baleine',
    group: [1, 2],
    duration: [80, 140],
    habitat: (c) => (med(c) && c.coastNm > 10 ? 0.7 : (northAtlantic(c) && between(c.lat, 38, 70)) || c.lat < -45 ? 0.45 : 0.06),
  },
  {
    id: 'cachalot',
    name: 'cachalot',
    plural: 'cachalots',
    air: false,
    behavior: 'baleine',
    group: [1, 4],
    duration: [80, 150],
    habitat: (c) => {
      if (between(c.lat, 36, 40.5) && between(c.lon, -32, -24)) return 1.2; // Açores
      return abs(c.lat) < 55 && c.coastNm > 15 ? (med(c) ? 0.3 : 0.25) : 0;
    },
  },
  {
    id: 'poissonVolant',
    name: 'poisson volant',
    plural: 'poissons volants',
    air: false,
    behavior: 'vol-plane',
    group: [10, 30],
    duration: [40, 80],
    habitat: (c) => (abs(c.lat) < 28 && c.coastNm > 3 ? 1.6 * (1 - c.night) : 0),
  },
  {
    id: 'albatros',
    name: 'albatros',
    plural: 'albatros',
    air: true,
    behavior: 'arcs',
    group: [1, 3],
    duration: [90, 200],
    habitat: (c) => (c.lat < -40 ? 1.6 : c.lat < -28 ? 0.9 : northPacific(c) ? 0.7 : 0),
  },
  {
    id: 'goeland',
    name: 'goéland',
    plural: 'goélands',
    air: true,
    behavior: 'suivi',
    group: [2, 7],
    duration: [70, 180],
    habitat: (c) => {
      const lat = abs(c.lat) > 25 ? 1 : 0.3;
      return lat * (c.coastNm < 6 ? 2.2 : c.coastNm < 25 ? 1.1 : c.coastNm < 70 ? 0.25 : 0);
    },
  },
  {
    id: 'cormoran',
    name: 'cormoran',
    plural: 'cormorans',
    air: true,
    behavior: 'passage',
    group: [1, 6],
    duration: [25, 40],
    habitat: (c) => (c.coastNm < 3 ? 1.3 : c.coastNm < 10 ? 0.6 : 0),
  },
  {
    id: 'fouDeBassan',
    name: 'fou de Bassan',
    plural: 'fous de Bassan',
    air: true,
    behavior: 'piques',
    group: [4, 12],
    duration: [60, 120],
    habitat: (c) => {
      // Atlantique nord ; l'hiver, jusqu'au large de l'Afrique de l'Ouest. (Fou austral : Australie, Nouvelle-Zélande.)
      if (northAtlantic(c) && between(c.lat, 35, 66) && c.coastNm < 150) return c.coastNm < 40 ? 1.2 : 0.7;
      if (winter(c) && between(c.lat, 10, 35) && between(c.lon, -25, -5) && c.coastNm < 120) return 0.7;
      if (between(c.lat, -46, -30) && between(c.lon, 110, 180) && c.coastNm < 100) return 0.6;
      return 0;
    },
  },
  {
    id: 'puffin',
    name: 'puffin',
    plural: 'puffins',
    air: true,
    behavior: 'passage',
    group: [3, 10],
    duration: [25, 45],
    habitat: (c) => (abs(c.lat) < 62 && c.coastNm > 8 ? (northAtlantic(c) && c.lat > 38 ? 0.9 : 0.5) : 0),
  },
  {
    id: 'fregate',
    name: 'frégate',
    plural: 'frégates',
    air: true,
    behavior: 'cercles',
    group: [1, 4],
    duration: [60, 140],
    habitat: (c) => (abs(c.lat) < 25 && c.coastNm < 400 ? (c.coastNm < 60 ? 1.2 : 0.7) : 0),
  },
];

export const SPECIES_BY_ID = new Map(SPECIES.map((s) => [s.id, s]));

// ---------------------------------------------------------------- Rencontres
export interface Encounter {
  /** Identifiant unique (le rendu y attache ses objets). */
  id: number;
  species: Species;
  count: number;
  /** Côté d'arrivée : 1 = tribord, -1 = bâbord. */
  side: number;
  /** Temps écoulé et durée (s). */
  age: number;
  duration: number;
  /** Graine pour les variations du rendu (positions, phases). */
  seed: number;
}

export interface FaunaEvent {
  encounter: Encounter;
  text: string;
}

/** Délai moyen (s) entre deux rencontres pour une abondance totale de 1, à la fréquence 1. */
const MEAN_GAP = { sea: 150, air: 110 };

export class WildlifeDirector {
  /** Fréquence des rencontres (0 = aucune, 1 = normale, 3 = très fréquentes). */
  frequency = 1;
  readonly active: Encounter[] = [];
  /** Arrivées depuis le dernier appel de `takeEvents`. */
  private events: FaunaEvent[] = [];
  private nextId = 1;
  private cooldown = { sea: 8, air: 4 };
  private ctx: FaunaContext | null = null;

  constructor(private random: () => number = Math.random) {}

  /** Abondances au lieu actuel (espèces présentes seulement), triées. */
  present(ctx = this.ctx): { species: Species; weight: number }[] {
    if (!ctx || ctx.onLand) return [];
    return SPECIES.map((species) => ({ species, weight: this.weight(species, ctx) }))
      .filter((p) => p.weight > 0.01)
      .sort((a, b) => b.weight - a.weight);
  }

  update(dt: number, ctx: FaunaContext) {
    this.ctx = ctx;
    for (const e of this.active) e.age += dt;
    for (let i = this.active.length - 1; i >= 0; i--) if (this.active[i].age > this.active[i].duration) this.active.splice(i, 1);
    if (this.frequency <= 0 || ctx.onLand) return;
    for (const air of [false, true]) {
      const key = air ? 'air' : 'sea';
      this.cooldown[key] -= dt;
      if (this.cooldown[key] > 0) continue;
      if (this.active.filter((e) => e.species.air === air).length >= (air ? 2 : 1)) continue;
      const pool = this.present(ctx).filter((p) => p.species.air === air && !this.active.some((e) => e.species === p.species));
      const total = pool.reduce((s, p) => s + p.weight, 0);
      const rate = (total * this.frequency) / MEAN_GAP[key];
      if (this.random() < 1 - Math.exp(-rate * dt)) this.spawn(this.pick(pool), ctx);
    }
  }

  /** Fait venir tout de suite une espèce du lieu (la plus probable au hasard), ou celle demandée. */
  call(id?: SpeciesId): Encounter | null {
    const ctx = this.ctx;
    if (!ctx) return null;
    let species = id ? SPECIES_BY_ID.get(id) : undefined;
    if (!species) {
      const pool = this.present(ctx).filter((p) => !this.active.some((e) => e.species === p.species));
      if (!pool.length) return null;
      species = this.pick(pool);
    }
    // Place libre : on renvoie la plus ancienne rencontre de la même catégorie.
    const same = this.active.filter((e) => e.species.air === species.air);
    if (same.length >= (species.air ? 2 : 1)) same[0].age = same[0].duration;
    this.active.splice(0, this.active.length, ...this.active.filter((e) => e.age < e.duration));
    return this.spawn(species, ctx);
  }

  takeEvents(): FaunaEvent[] {
    const e = this.events;
    this.events = [];
    return e;
  }

  private weight(s: Species, ctx: FaunaContext): number {
    let w = s.habitat(ctx);
    // De nuit, on voit beaucoup moins (les oiseaux se posent, les cétacés ne se devinent qu'au clair de lune).
    w *= 1 - ctx.night * (s.air ? 0.85 : 0.5);
    // Les dauphins ne tiennent pas l'allure d'un multicoque lancé : rencontres plus brèves et plus rares.
    if (s.behavior === 'etrave' && ctx.sog > 26) w *= 0.5;
    return w;
  }

  private pick(pool: { species: Species; weight: number }[]): Species {
    let r = this.random() * pool.reduce((s, p) => s + p.weight, 0);
    for (const p of pool) if ((r -= p.weight) <= 0) return p.species;
    return pool[pool.length - 1].species;
  }

  private spawn(species: Species, _ctx: FaunaContext): Encounter {
    const rnd = (a: number, b: number) => a + (b - a) * this.random();
    const count = Math.round(rnd(species.group[0], species.group[1]));
    const e: Encounter = {
      id: this.nextId++,
      species,
      count,
      side: this.random() < 0.5 ? -1 : 1,
      age: 0,
      duration: rnd(species.duration[0], species.duration[1]),
      seed: Math.floor(this.random() * 1e9),
    };
    this.active.push(e);
    const key = species.air ? 'air' : 'sea';
    // En mer, une rencontre à la fois (puis un répit) ; dans le ciel, une seconde peut suivre.
    this.cooldown[key] = species.air ? rnd(20, 45) : e.duration + rnd(10, 30);
    const who = count > 1 ? `${count} ${species.plural}` : `Un${feminine.has(species.id) ? 'e' : ''} ${species.name}`;
    const where = species.behavior === 'cercles' ? 'au-dessus du bateau' : e.side > 0 ? 'à tribord' : 'à bâbord';
    this.events.push({ encounter: e, text: `${capitalize(who)} ${where}` });
    return e;
  }
}

const feminine = new Set<SpeciesId>(['baleineABosse', 'orque', 'fregate']);
const capitalize = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);
