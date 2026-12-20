/**
 * Niveaux de qualité graphique. Chaque niveau règle les postes qui pèsent le plus sur le GPU :
 * résolution de rendu, finesse du maillage de la mer, pas de calcul des nuages, cartes d'ombre et
 * de sillage. Le choix est mémorisé dans le navigateur.
 */
export type QualityLevel = 'nestor' | 'eco' | 'standard' | 'eleve';

export interface QualitySettings {
  label: string;
  /** Plafond du rapport pixels / pixels logiques de l'écran. */
  maxPixelRatio: number;
  /** Facteur appliqué ensuite (< 1 : image calculée plus petite puis agrandie par le navigateur). */
  renderScale: number;
  /** Côtés de la grille de la mer (le nombre de triangles varie comme son carré). */
  oceanSegments: number;
  /**
   * Ciel : calculé dans une image réduite (fraction de la résolution de rendu) et moyenné d'une image à
   * l'autre, donc sans grain qui scintille.
   */
  skyScale: number;
  /** Gréement et voiles stabilisés : câbles jamais plus fins qu'un pixel, pas d'auto-ombrage rayé. */
  steadyRig: boolean;
  /** Ombres portées du soleil (bateau sur le pont et sur l'eau). */
  shadows: boolean;
  /** Taille de la carte d'ombre du soleil (px). */
  shadowMap: number;
  /** Taille de la carte du sillage (px). */
  wakeMap: number;
}

export const QUALITY: Record<QualityLevel, QualitySettings> = {
  // Nestor : réglé pour un GPU intégré ancien (Intel UHD 630, serveur Nestor).
  nestor: { label: 'Nestor', maxPixelRatio: 1, renderScale: 0.75, oceanSegments: 192, skyScale: 0.6, steadyRig: true, shadows: false, shadowMap: 1024, wakeMap: 256 },
  eco: { label: 'Éco', maxPixelRatio: 1, renderScale: 1, oceanSegments: 320, skyScale: 0.6, steadyRig: true, shadows: true, shadowMap: 1024, wakeMap: 512 },
  standard: { label: 'Standard', maxPixelRatio: 1.5, renderScale: 1, oceanSegments: 480, skyScale: 0.7, steadyRig: false, shadows: true, shadowMap: 2048, wakeMap: 1024 },
  eleve: { label: 'Élevé', maxPixelRatio: 2, renderScale: 1, oceanSegments: 640, skyScale: 0.8, steadyRig: false, shadows: true, shadowMap: 2048, wakeMap: 1024 },
};

export const QUALITY_LEVELS = Object.keys(QUALITY) as QualityLevel[];

const KEY = 'vr3d-qualite';

export function loadQuality(): QualityLevel {
  const v = localStorage.getItem(KEY);
  return v && v in QUALITY ? (v as QualityLevel) : 'standard';
}

export function saveQuality(level: QualityLevel) {
  localStorage.setItem(KEY, level);
}
