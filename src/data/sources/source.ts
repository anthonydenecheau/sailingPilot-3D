import type { BoatState, BoatType, SeaState, SkyState, WindState } from '../types';
import type { Polar } from '../polar';

/**
 * Une source de données = un adaptateur vers une API.
 * Les données peuvent venir de plusieurs API différentes (course, météo, polaires) :
 * chaque source ne renseigne que ce qu'elle connaît, le DataHub fusionne.
 */
export interface SourceUpdate {
  boat?: BoatState;
  wind?: WindState;
  sea?: SeaState;
  sky?: SkyState;
}

export interface DataSource {
  readonly name: string;
  /** Démarre l'écoute ; `push` doit être appelé à chaque nouvelle donnée. */
  start(push: (update: SourceUpdate) => void): void;
  stop(): void;
}

/** Source qui fournit la polaire d'un type de bateau (chargée à la première apparition de ce type). */
export interface PolarSource {
  load(type: BoatType): Promise<Polar>;
}
