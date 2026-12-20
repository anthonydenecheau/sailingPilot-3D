import type { Polar, PolarTable, SailPolar } from '../polar';
import type { BoatType, SailKind } from '../types';
import { BOAT_SPECS } from '../boats';
import type { PolarSource } from '../sources/source';

/**
 * Polaires d'EXEMPLE, générées par une formule pour avoir des données cohérentes
 * pendant le développement. Ce ne sont PAS des valeurs réelles : elles seront
 * remplacées par les polaires fournies par l'API (voir PolarSource).
 */

/** Facteur de vitesse par type de bateau (ordre de grandeur seulement). */
const SPEED_SCALE: Record<BoatType, number> = { class40: 0.68, imoca: 1, oceanFifty: 1.2, ultim: 1.6 };

const TWA = [0, 30, 35, 40, 45, 50, 60, 70, 80, 90, 100, 110, 120, 130, 140, 150, 160, 170, 180];
const TWS = [0, 4, 6, 8, 10, 12, 14, 16, 20, 25, 30, 35, 40, 50, 60];

/** Vitesse potentielle maximale selon la force du vent. */
const vmax = (tws: number) => (tws <= 0 ? 0 : 27 * (1 - Math.exp(-tws / 13)) * (tws > 40 ? Math.max(0.6, 1 - (tws - 40) / 50) : 1));

/** Forme générale de la polaire selon l'angle au vent. */
const SHAPE: [number, number][] = [
  [0, 0], [30, 0.2], [35, 0.38], [40, 0.5], [45, 0.58], [50, 0.64], [60, 0.74], [70, 0.82],
  [80, 0.89], [90, 0.94], [100, 0.98], [110, 1], [120, 1], [130, 0.97], [140, 0.92],
  [150, 0.85], [160, 0.77], [170, 0.7], [180, 0.65],
];
function shape(twa: number): number {
  for (let i = 0; i < SHAPE.length - 1; i++) {
    const [a0, v0] = SHAPE[i];
    const [a1, v1] = SHAPE[i + 1];
    if (twa <= a1) return v0 + ((twa - a0) / (a1 - a0)) * (v1 - v0);
  }
  return SHAPE[SHAPE.length - 1][1];
}

/** Fenêtre douce : 1 entre lo et hi, décroît sur `soft` de chaque côté vers `floor`. */
function win(v: number, lo: number, hi: number, soft: number, floor: number): number {
  let w = 1;
  if (v < lo) w = Math.max(0, 1 - (lo - v) / soft);
  else if (v > hi) w = Math.max(0, 1 - (v - hi) / soft);
  return floor + (1 - floor) * w;
}

interface SailDef {
  id: string;
  label: string;
  kind: SailKind;
  twa: [number, number, number];
  tws: [number, number, number];
}

const SAILS: SailDef[] = [
  { id: 'foc', label: 'Foc (J2)', kind: 'jib', twa: [35, 75, 45], tws: [8, 30, 25] },
  { id: 'foc_leger', label: 'Foc léger (J1)', kind: 'lightJib', twa: [35, 80, 40], tws: [0, 13, 8] },
  { id: 'trinquette', label: 'Trinquette (J3)', kind: 'staysail', twa: [40, 110, 40], tws: [22, 60, 10] },
  { id: 'code0', label: 'Code 0', kind: 'code0', twa: [60, 105, 25], tws: [0, 16, 8] },
  { id: 'spi_leger', label: 'Spi léger (A2)', kind: 'spinnaker', twa: [110, 170, 25], tws: [0, 17, 5] },
  { id: 'spi_lourd', label: 'Spi lourd (FR0)', kind: 'spinnaker', twa: [95, 150, 25], tws: [14, 32, 8] },
];

function table(def: SailDef, scale: number): PolarTable {
  const speeds = TWA.map((a) =>
    TWS.map((s) => {
      const v = scale * vmax(s) * shape(a) * win(a, def.twa[0], def.twa[1], def.twa[2], 0.55) * win(s, def.tws[0], def.tws[1], def.tws[2], 0.7);
      return Math.round(v * 100) / 100;
    }),
  );
  return { twa: TWA, tws: TWS, speeds };
}

export function samplePolar(type: BoatType): Polar {
  const spec = BOAT_SPECS[type];
  return {
    boat: `${spec.label} (polaire d’exemple)`,
    sails: SAILS.map<SailPolar>((d) => ({ id: d.id, label: d.label, kind: d.kind, table: table(d, SPEED_SCALE[type]) })),
    modifiers: [
      ...(spec.foils ? [{ equipment: 'foils' as const, label: 'Foils', factor: 1.06, twa: [70, 160] as [number, number], tws: [11, 40] as [number, number], fade: { twa: 10, tws: 3 } }] : []),
      { equipment: 'hull', label: 'Carène polie', factor: 1.003, twa: [0, 180], tws: [0, 70] },
    ],
  };
}

/** PolarSource hors ligne qui renvoie les polaires d'exemple. */
export const samplePolarSource: PolarSource = {
  load: async (type) => samplePolar(type),
};
