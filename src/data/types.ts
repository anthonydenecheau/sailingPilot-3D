/**
 * Modèle de données de vr3D.
 *
 * Conventions (toutes les sources doivent s'y ramener dans leur adaptateur) :
 * - angles en degrés, 0 = Nord, sens horaire (cap, direction du vent, des vagues) ;
 * - direction du vent et des vagues = d'où ils VIENNENT (convention météo) ;
 * - vitesses en nœuds, hauteurs en mètres, périodes en secondes ;
 * - heure en UTC (objet Date).
 */

/** Types de bateaux gérés (valeur attendue dans les données du bateau). */
export const BOAT_TYPES = ['class40', 'imoca', 'oceanFifty', 'ultim'] as const;
export type BoatType = (typeof BOAT_TYPES)[number];

/** Familles de voiles : le rendu ne connaît que ces familles, les polaires peuvent en définir autant qu'elles veulent. */
export type SailKind = 'jib' | 'lightJib' | 'staysail' | 'code0' | 'spinnaker';

/** Équipements qui modifient la polaire et/ou le rendu. */
export interface Equipment {
  foils: boolean;
  /** Carène polie, voiles neuves… : tout bonus générique en % appliqué à la polaire. */
  hull: boolean;
}

export interface BoatState {
  /** Heure de la mesure (UTC). */
  time: Date;
  /** Type de bateau : détermine le modèle 3D, la polaire et le comportement (monocoque / trimaran). */
  type: BoatType;
  lat: number;
  lon: number;
  /** Cap vrai (°). */
  heading: number;
  /** Vitesse fond (nds). */
  sog: number;
  /** Identifiant de la voile envoyée (clé de la polaire, ex. "spi_lourd"). */
  sail: string;
  equipment: Equipment;
  /** Identifiant du joueur (sert à choisir son thème, cf. public/themes/catalogue.json). */
  player?: string;
  /** Thème imposé par les données (identifiant de public/themes) ; « aucun » = apparence par défaut. */
  skin?: string;
  /** Gîte (°, positif = gîte sur tribord) si l'API la donne ; sinon elle est estimée. */
  heel?: number;
}

export interface WindState {
  time: Date;
  /** Vent réel (nds). */
  tws: number;
  /** Direction d'où vient le vent réel (°). */
  twd: number;
  /** Rafales (nds) : vent maximal dans les risées. Absent : rafales naturelles (~ +20 %). */
  gust?: number;
}

export interface SeaState {
  time: Date;
  /** Hauteur significative (m). */
  waveHeight: number;
  /** Période (s). */
  wavePeriod: number;
  /** Direction d'où viennent les vagues (°). */
  waveDirection: number;
}

export interface SkyState {
  time: Date;
  /** Couverture nuageuse, 0 à 1. */
  cloudCover: number;
  /** Pluie (mm/h) au bateau, optionnel. */
  precipitation?: number;
  /** Activité orageuse / grains (0 à 1), optionnel : nombre et force des cellules de grain alentour. */
  squalls?: number;
}

/** Ce que le rendu consomme à chaque image : un état complet, lissé et extrapolé. */
export interface WorldState {
  time: Date;
  boat: BoatState;
  wind: WindState;
  sea: SeaState;
  sky: SkyState;
  /** Valeurs dérivées. */
  derived: {
    /** Angle du vent réel par rapport au bateau (°, -180..180, positif = vent venant de tribord). */
    twa: number;
    /** Vent apparent. */
    aws: number;
    awa: number;
    /** Vitesse polaire de la voile envoyée et meilleure voile possible. */
    polarSpeed: number;
    bestSail: string;
    bestSpeed: number;
    sailKind: SailKind;
    /** Gîte utilisée par le rendu (donnée ou estimée). */
    heel: number;
    /** Les foils portent-ils dans ces conditions ? */
    foiling: boolean;
  };
}
