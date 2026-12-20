import type { BoatType } from './types';

/**
 * Caractéristiques de chaque type de bateau, utilisées par le rendu (dimensions,
 * monocoque/trimaran) et par l'estimation de la gîte. Dimensions approximatives.
 */
export interface BoatSpec {
  type: BoatType;
  label: string;
  hull: 'mono' | 'tri';
  /** Longueur, largeur hors tout (m), hauteur du mât au-dessus du pont (m). */
  length: number;
  beam: number;
  mastHeight: number;
  /** Quille pendulaire (monocoques de course). */
  cantingKeel: boolean;
  /** Le bateau peut porter des foils. */
  foils: boolean;
  /** Gîte maximale estimée (°). Un trimaran gîte peu, puis soulage un flotteur. */
  maxHeel: number;
}

export const BOAT_SPECS: Record<BoatType, BoatSpec> = {
  class40: { type: 'class40', label: 'Class40', hull: 'mono', length: 12.19, beam: 4.5, mastHeight: 18, cantingKeel: false, foils: false, maxHeel: 25 },
  imoca: { type: 'imoca', label: 'IMOCA 60', hull: 'mono', length: 18.28, beam: 5.85, mastHeight: 28, cantingKeel: true, foils: true, maxHeel: 22 },
  oceanFifty: { type: 'oceanFifty', label: 'Ocean Fifty', hull: 'tri', length: 15.24, beam: 15.24, mastHeight: 23, cantingKeel: false, foils: true, maxHeel: 9 },
  ultim: { type: 'ultim', label: 'Ultim', hull: 'tri', length: 32, beam: 23, mastHeight: 36, cantingKeel: false, foils: true, maxHeel: 7 },
};

export function boatSpec(type: BoatType | undefined): BoatSpec {
  return BOAT_SPECS[type ?? 'imoca'] ?? BOAT_SPECS.imoca;
}
