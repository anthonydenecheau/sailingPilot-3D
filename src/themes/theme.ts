import type { BoatType } from '../data/types';

/**
 * Thème de bateau : un fichier JSON (et quelques images) qui décrit l'apparence d'un bateau,
 * quelle que soit sa classe. Rien n'est lié aux modèles 3D : la coque est peinte par projection
 * le long du bateau, les voiles reçoivent une texture dessinée à la volée.
 *
 * Fichiers : public/themes/<id>/theme.json (+ images dans le même dossier), et public/themes/catalogue.json
 * qui liste les thèmes et associe les joueurs à leur thème. Les images peuvent aussi être intégrées
 * directement dans le JSON (adresses data:, c'est ce que produit l'atelier).
 */

/** Décor posé sur le bordé (des deux côtés, toujours lisible). */
export interface HullDecal {
  image: string;
  /** Position du centre : [0 = étrave … 1 = poupe, 0 = flottaison … 1 = livet]. */
  position: [number, number];
  /** Largeur (m). */
  taille: number;
  /** Image dessinée pointant vers la droite : retournée à bâbord pour pointer vers l'étrave des deux côtés. */
  versEtrave?: boolean;
}

export type SailGroup = 'gv' | 'foc' | 'spi';

export interface SailLogo {
  /** Voile(s) qui portent le logo. */
  voile: SailGroup | 'toutes';
  image: string;
  /** Position du centre : [0 = guindant … 1 = chute, 0 = bordure … 1 = têtière]. */
  position: [number, number];
  /** Largeur, en part de la largeur de la voile à cette hauteur (0 … 1) : même rendu sur toutes les classes. */
  taille: number;
  opacite?: number;
}

/** Image posée dans l'abri : sur la cloison avant ou sur une paroi latérale. */
export interface CabinImage {
  image: string;
  mur: 'cloison' | 'babord' | 'tribord';
  /** [gauche … droite (-1 … 1) ou avant … arrière sur les côtés, bas … haut (0 … 1)]. */
  position: [number, number];
  /** Largeur (m). */
  taille: number;
}

export type Mascot = 'perroquet' | 'nounours' | 'coquillage' | 'lanterne';
export type WallPattern = 'uni' | 'bois' | 'carbone' | 'nacre';

export type HullPattern = 'aucun' | 'bordages' | 'ecailles' | 'grecque' | 'carbone';
export type Finish = 'mat' | 'satin' | 'brillant' | 'metal';

export interface BoatTheme {
  id: string;
  nom: string;
  coque: {
    /** Couleur du bordé (en bas, près de l'eau). */
    couleur: string;
    /** Couleur vers le livet : dégradé si différente. */
    haut?: string;
    /** Bande de flottaison. */
    bande: string;
    /** Carène (sous l'eau). */
    carene: string;
    /** Liseré le long du livet. */
    lisere?: string;
    /** Motifs superposés (bordages, écailles, frise grecque, carbone). */
    motifs?: { type: HullPattern; couleur: string }[];
    finition?: Finish;
    decors?: HullDecal[];
  };
  pont: { couleur: string; motif?: 'aucun' | 'lattes' };
  /** Mât, bôme, gréement. */
  mat?: { couleur: string };
  /** Quille, foils, safrans. */
  appendices?: { couleur: string; finition?: Finish };
  voiles: {
    toile: string;
    /** Couleur vers la bordure : dégradé si présente. */
    bas?: string;
    /** 0 = opaque … 1 = très translucide (contre-jour). */
    translucidite: number;
    /** Ralingues et lattes. */
    bordures?: string;
    /** Pièces de toile rapiécées. */
    pieces?: boolean;
    /** Chute et bordure effilochées (0 … 1). */
    effilochee?: number;
    logos?: SailLogo[];
  };
  /** Pavillon en tête de mât (il flotte dans le vent apparent). */
  pavillon?: { image: string };
  /** Fanal de poupe, allumé la nuit. */
  fanal?: { couleur: string };
  /** Sillage et embruns lumineux la nuit (bioluminescence). */
  sillage?: { lueur: string };
  /** Intérieur de l'abri (cockpit fermé). */
  interieur?: {
    parois: string;
    motif?: WallPattern;
    sol: string;
    siege: string;
    pouf?: string;
    /** Toile de la capote (bateaux sans abri dans leur modèle). */
    capote?: string;
    /** Éclairage de nuit. */
    lumiere: string;
    images?: CabinImage[];
    mascottes?: Mascot[];
  };
}

export interface Catalogue {
  /** Thèmes disponibles (identifiants = dossiers de public/themes). */
  themes: string[];
  /** Joueur → thème. */
  joueurs: Record<string, string>;
}

/** Thème par défaut d'une classe (celui affiché sans thème). */
export function defaultTheme(type: BoatType): BoatTheme {
  const bande = { imoca: '#c8342b', class40: '#1f5fa8', oceanFifty: '#e0a21b', ultim: '#1c3f8f' }[type];
  return {
    id: 'defaut',
    nom: 'Par défaut',
    coque: { couleur: '#f3f4f4', bande, carene: '#2a2e35', finition: 'satin' },
    pont: { couleur: '#7d838b' },
    mat: { couleur: '#16191e' },
    appendices: { couleur: '#16191e', finition: 'satin' },
    voiles: { toile: '#e9e9e4', translucidite: 0.55, bordures: '#4a4f57' },
    interieur: { parois: '#d9dcde', motif: 'uni', sol: '#5d636b', siege: '#2b2f36', capote: '#2e3a46', lumiere: '#ff3b2f' },
  };
}

/** Thème prêt à l'emploi : images chargées. */
export interface ResolvedTheme {
  theme: BoatTheme;
  images: Map<string, HTMLImageElement>;
}

export const FINISH: Record<Finish, { roughness: number; metalness: number }> = {
  mat: { roughness: 0.8, metalness: 0 },
  satin: { roughness: 0.45, metalness: 0.05 },
  brillant: { roughness: 0.18, metalness: 0.05 },
  metal: { roughness: 0.3, metalness: 0.85 },
};

/** Clé du stockage local où l'atelier dépose le thème en cours (thème « atelier » de la vue 3D). */
export const ATELIER_KEY = 'vr3d.atelier';

const base = () => `${import.meta.env.BASE_URL}themes/`;

function loadImage(src: string): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.onload = () => resolve(img);
    img.onerror = () => reject(new Error(`image introuvable : ${src}`));
    img.src = src;
  });
}

/** Toutes les images citées par un thème. */
export function themeImages(t: BoatTheme): string[] {
  const set = new Set<string>();
  t.coque.decors?.forEach((d) => set.add(d.image));
  t.voiles.logos?.forEach((l) => set.add(l.image));
  if (t.pavillon) set.add(t.pavillon.image);
  t.interieur?.images?.forEach((i) => set.add(i.image));
  return [...set];
}

/** Charge les images d'un thème (chemins relatifs au dossier du thème, ou adresses data:). */
export async function resolveTheme(theme: BoatTheme, folder = `${base()}${theme.id}/`): Promise<ResolvedTheme> {
  const images = new Map<string, HTMLImageElement>();
  await Promise.all(
    themeImages(theme).map(async (src) => {
      const url = /^(data:|blob:|https?:|\/)/.test(src) ? src : folder + src;
      try {
        images.set(src, await loadImage(url));
      } catch (e) {
        console.warn(e);
      }
    }),
  );
  return { theme, images };
}

/** Catalogue des thèmes et des joueurs ; charge les thèmes à la demande. */
export class ThemeRegistry {
  catalogue: Catalogue = { themes: [], joueurs: {} };
  private cache = new Map<string, Promise<ResolvedTheme | null>>();

  async init() {
    try {
      const r = await fetch(`${base()}catalogue.json`);
      if (r.ok) this.catalogue = await r.json();
    } catch (e) {
      console.warn('Catalogue de thèmes indisponible', e);
    }
  }

  /** Thème à afficher pour ce bateau : celui demandé par les données, sinon celui du joueur. */
  resolveId(skin: string | undefined, player: string | undefined): string | null {
    if (skin && skin !== 'auto') return skin === 'aucun' ? null : skin;
    if (player) return this.catalogue.joueurs[player] ?? this.catalogue.joueurs[player.toLowerCase()] ?? null;
    return null;
  }

  /** Le thème de l'atelier existe-t-il dans ce navigateur ? */
  static hasAtelier(): boolean {
    try {
      return !!localStorage.getItem(ATELIER_KEY);
    } catch {
      return false;
    }
  }

  load(id: string): Promise<ResolvedTheme | null> {
    // Thème en cours d'édition dans l'atelier : relu à chaque fois (il change).
    if (id === 'atelier') {
      try {
        const raw = localStorage.getItem(ATELIER_KEY);
        return raw ? resolveTheme({ ...(JSON.parse(raw) as BoatTheme), id }, '') : Promise.resolve(null);
      } catch (e) {
        console.warn('Thème de l’atelier illisible', e);
        return Promise.resolve(null);
      }
    }
    let p = this.cache.get(id);
    if (!p) {
      p = fetch(`${base()}${id}/theme.json`)
        .then((r) => (r.ok ? (r.json() as Promise<BoatTheme>) : Promise.reject(new Error(`thème ${id} introuvable`))))
        .then((t) => resolveTheme({ ...t, id }))
        .catch((e) => {
          console.warn(e);
          return null;
        });
      this.cache.set(id, p);
    }
    return p;
  }
}
