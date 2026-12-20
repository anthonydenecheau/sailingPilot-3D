import * as THREE from 'three';
import type { ResolvedTheme, SailGroup } from './theme';
import type { SailShape } from '../scene/sail';

/**
 * Textures dessinées à partir d'un thème (canvas 2D) :
 *  - bordé : une bande par côté, projetée le long du bateau (indépendante du modèle 3D) ;
 *  - voiles : une texture par voile, en coordonnées (guindant → chute, bordure → têtière) ;
 *  - pavillon.
 */

export interface HullDims {
  /** Étrave et poupe (z, repère bateau). */
  bowZ: number;
  sternZ: number;
  /** Hauteurs couvertes par la texture (m). */
  yMin: number;
  yMax: number;
  /** Livet (pont). */
  deckY: number;
}

const HW = 2048;
const HH = 256;

/** Texture du bordé : rangée du haut = tribord (étrave à droite), rangée du bas = bâbord (étrave à gauche). */
export function hullTexture(rt: ResolvedTheme, d: HullDims): THREE.CanvasTexture {
  const c = document.createElement('canvas');
  c.width = HW;
  c.height = HH * 2;
  const g = c.getContext('2d')!;
  const t = rt.theme.coque;
  const len = d.sternZ - d.bowZ;
  const pxY = HH / (d.yMax - d.yMin);
  const pxX = HW / len;
  const yPx = (y: number) => (d.yMax - y) * pxY;

  for (const row of [0, 1]) {
    g.save();
    g.translate(0, row * HH);
    g.beginPath();
    g.rect(0, 0, HW, HH);
    g.clip();
    // Fond : dégradé de la flottaison au livet.
    const grad = g.createLinearGradient(0, yPx(0), 0, yPx(d.deckY));
    grad.addColorStop(0, t.couleur);
    grad.addColorStop(1, t.haut ?? t.couleur);
    g.fillStyle = grad;
    g.fillRect(0, 0, HW, HH);
    for (const m of t.motifs ?? []) drawPattern(g, m.type, m.couleur, d, pxX, pxY, yPx);
    // Liseré, bande de flottaison, carène.
    if (t.lisere) {
      g.fillStyle = t.lisere;
      g.fillRect(0, yPx(d.deckY + 0.02), HW, 0.06 * pxY);
    }
    g.fillStyle = t.bande;
    g.fillRect(0, yPx(0.22), HW, 0.17 * pxY);
    g.fillStyle = t.carene;
    g.fillRect(0, yPx(0.05), HW, HH);
    // Décors : même position (depuis l'étrave) des deux côtés, jamais en miroir.
    for (const dec of t.decors ?? []) {
      const img = rt.images.get(dec.image);
      if (!img) continue;
      const along = dec.position[0];
      const cx = row === 0 ? (1 - along) * HW : along * HW;
      const cy = yPx(dec.position[1] * d.deckY);
      const w = dec.taille * pxX;
      const h = dec.taille * (img.height / img.width) * pxY;
      if (dec.versEtrave && row === 1) {
        g.save();
        g.translate(cx, cy);
        g.scale(-1, 1);
        g.drawImage(img, -w / 2, -h / 2, w, h);
        g.restore();
      } else g.drawImage(img, cx - w / 2, cy - h / 2, w, h);
    }
    g.restore();
  }
  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.anisotropy = 8;
  return tex;
}

function drawPattern(
  g: CanvasRenderingContext2D,
  motif: string,
  color: string,
  d: HullDims,
  pxX: number,
  pxY: number,
  yPx: (y: number) => number,
) {
  g.save();
  g.strokeStyle = color;
  g.fillStyle = color;
  if (motif === 'bordages') {
    // Planches de bordé : joints horizontaux et aboutages décalés, nuances de bois.
    const plank = 0.2;
    let k = 0;
    for (let y = 0; y < d.deckY + 0.3; y += plank, k++) {
      g.globalAlpha = 0.08 + 0.06 * ((k * 7) % 3);
      g.fillRect(0, yPx(y + plank), HW, plank * pxY);
      g.globalAlpha = 0.55;
      g.lineWidth = 1.5;
      g.beginPath();
      g.moveTo(0, yPx(y));
      g.lineTo(HW, yPx(y));
      g.stroke();
      for (let x = ((k * 1.7) % 3) * pxX; x < HW; x += 4.2 * pxX) {
        g.beginPath();
        g.moveTo(x, yPx(y));
        g.lineTo(x, yPx(y + plank));
        g.stroke();
      }
    }
  } else if (motif === 'ecailles') {
    // Écailles en quinconce, plus nacrées vers le livet.
    const s = 0.32;
    for (let y = 0.25, k = 0; y < d.deckY + 0.3; y += s * 0.55, k++) {
      for (let x = (k % 2) * s * 0.5 * pxX; x < HW + s * pxX; x += s * pxX) {
        g.globalAlpha = 0.25 + 0.35 * Math.min(1, y / d.deckY);
        g.lineWidth = 2;
        g.beginPath();
        g.arc(x, yPx(y), (s / 2) * pxX, 0, Math.PI);
        g.stroke();
      }
    }
  } else if (motif === 'grecque') {
    // Frise grecque (méandre) sous le livet.
    const h = 0.28;
    const top = yPx(d.deckY - 0.08);
    const u = (h * pxY) / 4;
    g.globalAlpha = 0.95;
    g.lineWidth = Math.max(2, u * 0.7);
    g.beginPath();
    for (let x = 0; x < HW; x += u * 4) {
      g.moveTo(x, top + u * 4);
      g.lineTo(x, top);
      g.lineTo(x + u * 3, top);
      g.lineTo(x + u * 3, top + u * 3);
      g.lineTo(x + u, top + u * 3);
      g.lineTo(x + u, top + u);
      g.lineTo(x + u * 2, top + u);
      g.lineTo(x + u * 2, top + u * 2);
      g.moveTo(x, top + u * 4);
      g.lineTo(x + u * 4, top + u * 4);
    }
    g.stroke();
  } else if (motif === 'carbone') {
    g.globalAlpha = 0.12;
    const s = 0.05 * pxX;
    for (let x = 0; x < HW; x += s * 2) for (let y = 0; y < HH; y += s * 2) g.fillRect(x + ((y / s) % 2 ? s : 0), y, s, s);
  }
  g.restore();
}

/** Corde d'une voile à la hauteur relative v (comme SailMesh). */
function chordAt(s: SailShape, v: number) {
  return s.footChord * (1 - v) + s.headChord * v + (s.roach ?? 0) * Math.sin(Math.PI * v) * s.footChord;
}

const SW = 512;
const SH = 1024;

/** Texture d'une voile ; null si le thème n'a ni dégradé, ni logo, ni pièces, ni effilochage (couleur unie suffit). */
export function sailTexture(rt: ResolvedTheme, group: SailGroup, shape: SailShape, seed = 1): THREE.CanvasTexture | null {
  const v = rt.theme.voiles;
  const logos = (v.logos ?? []).filter((l) => l.voile === group || l.voile === 'toutes');
  const tattered = v.effilochee ?? 0;
  if (!v.bas && !logos.length && !v.pieces && tattered <= 0) return null;
  const c = document.createElement('canvas');
  c.width = SW;
  c.height = SH;
  const g = c.getContext('2d')!;
  let rnd = seed * 9301 + 49297;
  const random = () => ((rnd = (rnd * 9301 + 49297) % 233280) / 233280);

  const grad = g.createLinearGradient(0, SH, 0, 0);
  grad.addColorStop(0, v.bas ?? v.toile);
  grad.addColorStop(0.45, v.toile);
  g.fillStyle = grad;
  g.fillRect(0, 0, SW, SH);

  if (v.pieces) {
    // Pièces rapiécées : rectangles de toile un peu plus claire ou plus sombre, coutures en pointillés.
    for (let i = 0; i < 9; i++) {
      const w = 40 + random() * 90;
      const h = 50 + random() * 120;
      const x = random() * (SW - w);
      const y = 80 + random() * (SH - 160 - h);
      g.fillStyle = random() < 0.5 ? 'rgba(255,255,255,0.07)' : 'rgba(0,0,0,0.18)';
      g.fillRect(x, y, w, h);
      g.setLineDash([6, 5]);
      g.strokeStyle = 'rgba(200,180,140,0.35)';
      g.lineWidth = 2;
      g.strokeRect(x, y, w, h);
      g.setLineDash([]);
    }
  }

  const luff = shape.head.distanceTo(shape.tack);
  for (const l of logos) {
    const img = rt.images.get(l.image);
    if (!img) continue;
    const [u0, v0] = l.position;
    const chord = Math.max(0.5, chordAt(shape, v0));
    // Largeur relative à la voile ; hauteur corrigée pour garder les proportions de l'image.
    const w = l.taille * SW;
    const h = ((l.taille * chord * img.height) / img.width / luff) * SH;
    g.globalAlpha = l.opacite ?? 1;
    g.drawImage(img, u0 * SW - w / 2, (1 - v0) * SH - h / 2, w, h);
    g.globalAlpha = 1;
  }

  if (tattered > 0) {
    // Chute et bordure effilochées : encoches transparentes (le matériau coupe sous alpha 0,5).
    g.globalCompositeOperation = 'destination-out';
    const n = Math.round(18 + 40 * tattered);
    for (let i = 0; i < n; i++) {
      const y = random() * SH;
      const depth = (0.02 + random() * 0.07 * tattered) * SW;
      const half = 4 + random() * 14;
      g.beginPath();
      g.moveTo(SW, y - half);
      g.lineTo(SW - depth, y + (random() - 0.5) * half);
      g.lineTo(SW, y + half);
      g.fill();
    }
    for (let i = 0; i < n / 3; i++) {
      const x = random() * SW;
      const depth = (0.01 + random() * 0.03 * tattered) * SH;
      const half = 4 + random() * 10;
      g.beginPath();
      g.moveTo(x - half, SH);
      g.lineTo(x, SH - depth);
      g.lineTo(x + half, SH);
      g.fill();
    }
    g.globalCompositeOperation = 'source-over';
  }
  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.anisotropy = 8;
  return tex;
}

/** Texture du pavillon (image du thème sur un canvas, ou null). */
export function flagTexture(rt: ResolvedTheme): THREE.CanvasTexture | null {
  const src = rt.theme.pavillon?.image;
  const img = src ? rt.images.get(src) : undefined;
  if (!img) return null;
  const c = document.createElement('canvas');
  c.width = 512;
  c.height = 320;
  c.getContext('2d')!.drawImage(img, 0, 0, c.width, c.height);
  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.SRGBColorSpace;
  return tex;
}
