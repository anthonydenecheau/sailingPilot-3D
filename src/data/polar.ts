import type { Equipment, SailKind } from './types';

/**
 * Polaire de vitesse : pour chaque voile, une grille TWA × TWS → vitesse bateau (nds).
 * speeds[i][j] = vitesse pour twa[i] et tws[j]. Les angles sont 0..180 (polaire symétrique).
 */
export interface PolarTable {
  twa: number[];
  tws: number[];
  speeds: number[][];
}

export interface SailPolar {
  /** Identifiant utilisé par les API (ex. "foc", "spi_lourd"). */
  id: string;
  label: string;
  /** Famille de voile pour le rendu. */
  kind: SailKind;
  table: PolarTable;
}

/** Bonus d'un équipement, appliqué sur une plage TWA/TWS avec un fondu sur les bords. */
export interface EquipmentModifier {
  equipment: keyof Equipment;
  label: string;
  /** Multiplicateur de vitesse au cœur de la plage (ex. 1.04 = +4 %). */
  factor: number;
  twa: [number, number];
  tws: [number, number];
  /** Largeur du fondu sur les bords (° pour le TWA, nds pour le TWS). */
  fade?: { twa: number; tws: number };
}

export interface Polar {
  boat: string;
  sails: SailPolar[];
  modifiers: EquipmentModifier[];
}

// ---------------------------------------------------------------------------
// Lecture d'un fichier .pol / .csv classique :
//   TWA\TWS;0;4;6;8...
//   0;0;0;0;0...
//   45;0;3.1;4.6;...
// Séparateurs acceptés : ; , tabulation ou espaces.
// ---------------------------------------------------------------------------
export function parsePolTable(text: string): PolarTable {
  const rows = text
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter((l) => l.length > 0 && !l.startsWith('#'))
    .map((l) => l.split(/[;,\t ]+/));
  if (rows.length < 2) throw new Error('Polaire vide ou illisible');
  const tws = rows[0].slice(1).map(Number);
  const twa: number[] = [];
  const speeds: number[][] = [];
  for (const r of rows.slice(1)) {
    twa.push(Number(r[0]));
    speeds.push(r.slice(1, tws.length + 1).map(Number));
  }
  if (tws.some(Number.isNaN) || twa.some(Number.isNaN)) throw new Error('Polaire : valeurs non numériques');
  return { twa, tws, speeds };
}

// ---------------------------------------------------------------------------
// Interpolation
// ---------------------------------------------------------------------------
function bracket(axis: number[], v: number): [number, number, number] {
  if (v <= axis[0]) return [0, 0, 0];
  const last = axis.length - 1;
  if (v >= axis[last]) return [last, last, 0];
  let i = 0;
  while (axis[i + 1] < v) i++;
  const t = (v - axis[i]) / (axis[i + 1] - axis[i]);
  return [i, i + 1, t];
}

/** Vitesse interpolée (bilinéaire) dans une table, TWA signé accepté. */
export function tableSpeed(table: PolarTable, twa: number, tws: number): number {
  const a = Math.min(180, Math.abs(twa));
  const [i0, i1, ta] = bracket(table.twa, a);
  const [j0, j1, ts] = bracket(table.tws, tws);
  const s = table.speeds;
  const top = s[i0][j0] * (1 - ts) + s[i0][j1] * ts;
  const bottom = s[i1][j0] * (1 - ts) + s[i1][j1] * ts;
  return top * (1 - ta) + bottom * ta;
}

function rampIn(v: number, lo: number, hi: number, fade: number): number {
  if (fade <= 0) return v >= lo && v <= hi ? 1 : 0;
  const a = Math.min(1, Math.max(0, (v - (lo - fade)) / fade));
  const b = Math.min(1, Math.max(0, (hi + fade - v) / fade));
  return Math.min(a, b);
}

/** Multiplicateur total des équipements actifs. */
export function equipmentFactor(polar: Polar, equipment: Equipment, twa: number, tws: number): number {
  const a = Math.abs(twa);
  let f = 1;
  for (const m of polar.modifiers) {
    if (!equipment[m.equipment]) continue;
    const fade = m.fade ?? { twa: 0, tws: 0 };
    const w = rampIn(a, m.twa[0], m.twa[1], fade.twa) * rampIn(tws, m.tws[0], m.tws[1], fade.tws);
    f *= 1 + (m.factor - 1) * w;
  }
  return f;
}

/** Part du bonus foils effectivement obtenue (0..1) : sert au rendu (bateau qui « vole »). */
export function foilEngagement(polar: Polar, equipment: Equipment, twa: number, tws: number): number {
  if (!equipment.foils) return 0;
  const m = polar.modifiers.find((x) => x.equipment === 'foils');
  if (!m) return 0;
  const fade = m.fade ?? { twa: 0, tws: 0 };
  return rampIn(Math.abs(twa), m.twa[0], m.twa[1], fade.twa) * rampIn(tws, m.tws[0], m.tws[1], fade.tws);
}

export function sailById(polar: Polar, id: string): SailPolar | undefined {
  return polar.sails.find((s) => s.id === id);
}

export function boatSpeed(polar: Polar, sailId: string, equipment: Equipment, twa: number, tws: number): number {
  const sail = sailById(polar, sailId) ?? polar.sails[0];
  return tableSpeed(sail.table, twa, tws) * equipmentFactor(polar, equipment, twa, tws);
}

export function bestSail(
  polar: Polar,
  equipment: Equipment,
  twa: number,
  tws: number,
): { sail: SailPolar; speed: number } {
  let best = polar.sails[0];
  let bestSpeed = -1;
  for (const s of polar.sails) {
    const v = tableSpeed(s.table, twa, tws);
    if (v > bestSpeed) {
      bestSpeed = v;
      best = s;
    }
  }
  return { sail: best, speed: bestSpeed * equipmentFactor(polar, equipment, twa, tws) };
}
