import * as THREE from 'three';
import type { WorldState } from '../data/types';
import type { BoatModel } from './boat';
import { DEG, KNOT } from '../data/geo';

/**
 * Instruments de bord, lisibles depuis le cockpit :
 *  - l'écran du cockpit (sous le bord du roof ou sur la cloison) : 8 valeurs ;
 *  - dans l'abri (si le bateau en a un), la planche de bord : centrale, cartographie (route suivie,
 *    vent, cap), pilote automatique (mode, consigne, angle de barre).
 * Affichage blanc sur noir le jour, rouge la nuit (pour garder la vision nocturne).
 * Les valeurs sont amorties et redessinées 4 fois par seconde, comme sur les vraies centrales.
 */

const W = 512;
const H = 300;
const CW = 420;
const CH = 266;

export class Instruments {
  private screen = canvas(W, H);
  private chart = canvas(CW, CH);
  private pilot = canvas(CW, CH);
  private chartMat: THREE.MeshBasicMaterial;
  private pilotMat: THREE.MeshBasicMaterial;
  /** Route suivie (m, Est / Nord, origine = premier point). */
  private track: [number, number][] = [];
  private origin: [number, number] | null = null;
  private trackTimer = 0;
  private rudder = 0;
  private prevHdg: number | null = null;
  private screenMat: THREE.MeshBasicMaterial;
  private attached: BoatModel | null = null;
  private meshes: THREE.Mesh[] = [];
  private timer = 0;
  private v = { bsp: 0, hdg: 0, awa: 0, aws: 0, tws: 0, twa: 0, vmg: 0, pol: 0, heel: 0 };
  private fresh = true;

  constructor() {
    this.screenMat = new THREE.MeshBasicMaterial({ map: this.screen.tex, toneMapped: false });
    this.chartMat = new THREE.MeshBasicMaterial({ map: this.chart.tex, toneMapped: false });
    this.pilotMat = new THREE.MeshBasicMaterial({ map: this.pilot.tex, toneMapped: false });
  }

  /** Pose les écrans sur le bateau affiché (une fois par modèle). */
  attach(model: BoatModel) {
    if (model === this.attached) return;
    this.meshes.forEach((m) => {
      m.removeFromParent();
      m.traverse((o) => {
        const x = o as THREE.Mesh;
        x.geometry?.dispose();
        if (x !== m) (x.material as THREE.Material).dispose();
      });
    });
    this.meshes = [];
    this.attached = model;
    const c = model.cockpitView();
    if (c.display) {
      for (const k of c.display.mirror ? [1, -1] : [1]) {
        const pos = c.display.pos.clone();
        const n = c.display.normal.clone();
        pos.x *= k;
        n.x *= k;
        const m = panel(0.38, 0.22, this.screenMat);
        m.position.copy(pos);
        m.lookAt(pos.clone().add(n));
        this.meshes.push(m);
      }
    }
    for (const sc of model.shelter?.screens ?? []) {
      const mat = sc.kind === 'instruments' ? this.screenMat : sc.kind === 'carte' ? this.chartMat : this.pilotMat;
      const m = panel(sc.width, sc.height, mat);
      m.position.copy(sc.position);
      m.quaternion.copy(sc.quaternion);
      this.meshes.push(m);
    }
    this.meshes.forEach((m) => model.object.add(m));
    this.fresh = true;
  }

  /** @param night 0 = jour, 1 = nuit */
  update(state: WorldState, night: number, dt: number) {
    const d = state.derived;
    const k = this.fresh ? 1 : 1 - Math.exp(-dt / 1.2);
    const v = this.v;
    const twaRad = THREE.MathUtils.degToRad(d.twa);
    const target = {
      bsp: state.boat.sog,
      aws: d.aws,
      tws: state.wind.tws,
      vmg: state.boat.sog * Math.cos(twaRad),
      pol: d.polarSpeed > 0.1 ? (100 * state.boat.sog) / d.polarSpeed : 0,
      heel: d.heel,
    };
    for (const key of Object.keys(target) as (keyof typeof target)[]) v[key] += (target[key] - v[key]) * k;
    // Angles : amortis sur le cercle.
    v.hdg = lerpAngle(v.hdg, state.boat.heading, k);
    v.awa = lerpAngle(v.awa, d.awa, k);
    v.twa = lerpAngle(v.twa, d.twa, k);
    this.fresh = false;

    // Route suivie : un point toutes les 2 s (un peu plus de 15 min gardées).
    const lat = state.boat.lat;
    const lon = state.boat.lon;
    if (!this.origin) this.origin = [lat, lon];
    const R = 6371000;
    const e = (lon - this.origin[1]) * DEG * R * Math.cos(this.origin[0] * DEG);
    const n = (lat - this.origin[0]) * DEG * R;
    this.trackTimer -= dt;
    if (this.trackTimer <= 0 || !this.track.length) {
      this.trackTimer = 2;
      this.track.push([e, n]);
      if (this.track.length > 480) this.track.shift();
    }
    // Angle de barre du pilote : suit les variations de cap (amorti).
    if (this.prevHdg !== null && dt > 0) {
      const dh = ((state.boat.heading - this.prevHdg + 540) % 360) - 180;
      this.rudder += (THREE.MathUtils.clamp((dh / dt) * 4, -30, 30) - this.rudder) * (1 - Math.exp(-dt / 0.4));
    }
    this.prevHdg = state.boat.heading;
    this.here = [e, n];

    this.timer -= dt;
    if (this.timer > 0) return;
    this.timer = 0.25;
    const red = night > 0.5;
    const fg = red ? '#ff3b2f' : '#f4f7fa';
    const label = red ? '#9a2018' : '#8b97a6';
    const dim = red ? 0.55 : 0.92;
    this.screenMat.color.setScalar(dim);
    this.drawScreen(fg, label, state.boat.sail);
    if (this.attached?.shelter) {
      this.chartMat.color.setScalar(dim);
      this.pilotMat.color.setScalar(dim);
      this.drawChart(red, fg, label, state);
      this.drawPilot(fg, label, state);
    }
  }

  private here: [number, number] = [0, 0];

  /** Cartographie, cap en haut : route suivie, cercles de distance, vent réel, vecteur vitesse. */
  private drawChart(red: boolean, fg: string, label: string, state: WorldState) {
    const g = this.chart.ctx;
    const hdg = this.v.hdg * DEG;
    g.fillStyle = red ? '#0a0302' : '#0a2034';
    g.fillRect(0, 0, CW, CH);
    const cx = CW / 2;
    const cy = CH * 0.66;
    // Échelle : la route des dernières minutes tient dans l'écran (au moins 0,5 mille).
    let far = 926;
    for (const [x, y] of this.track) far = Math.max(far, Math.hypot(x - this.here[0], y - this.here[1]));
    const nm = far / 1852;
    const ring = nm <= 0.5 ? 0.25 : nm <= 1 ? 0.5 : nm <= 2 ? 1 : nm <= 5 ? 2 : 5;
    const k = (CH * 0.6) / (ring * 2 * 1852);
    const toScreen = (x: number, y: number): [number, number] => {
      const dx = x - this.here[0];
      const dy = y - this.here[1];
      // Cap en haut : rotation de -cap.
      const rx = dx * Math.cos(hdg) - dy * Math.sin(hdg);
      const ry = dx * Math.sin(hdg) + dy * Math.cos(hdg);
      return [cx + rx * k, cy - ry * k];
    };
    g.strokeStyle = red ? 'rgba(255,60,40,0.25)' : 'rgba(140,200,255,0.22)';
    g.lineWidth = 1.5;
    g.font = '500 14px system-ui, sans-serif';
    g.fillStyle = label;
    g.textAlign = 'left';
    for (let i = 1; i <= 2; i++) {
      g.beginPath();
      g.arc(cx, cy, ring * 1852 * k * i, 0, Math.PI * 2);
      g.stroke();
      g.fillText(`${ring * i} M`, cx + ring * 1852 * k * i * 0.71 + 4, cy - ring * 1852 * k * i * 0.71);
    }
    // Route suivie.
    g.strokeStyle = red ? '#ff6a50' : '#ffd25a';
    g.lineWidth = 2.5;
    g.beginPath();
    this.track.forEach(([x, y], i) => {
      const [sx, sy] = toScreen(x, y);
      if (i) g.lineTo(sx, sy);
      else g.moveTo(sx, sy);
    });
    g.lineTo(cx, cy);
    g.stroke();
    // Vecteur vitesse (6 min).
    const lead = state.boat.sog * KNOT * 360 * k;
    g.strokeStyle = fg;
    g.setLineDash([6, 5]);
    g.beginPath();
    g.moveTo(cx, cy);
    g.lineTo(cx, cy - Math.max(20, lead));
    g.stroke();
    g.setLineDash([]);
    // Bateau.
    g.fillStyle = fg;
    g.beginPath();
    g.moveTo(cx, cy - 13);
    g.lineTo(cx + 6, cy + 8);
    g.lineTo(cx - 6, cy + 8);
    g.closePath();
    g.fill();
    // Vent réel : flèche dans le coin, d'où vient le vent.
    const twd = (state.wind.twd - this.v.hdg) * DEG;
    const wx = CW - 46;
    const wy = 52;
    g.strokeStyle = red ? '#ff3b2f' : '#7fd3ff';
    g.fillStyle = g.strokeStyle;
    g.lineWidth = 3;
    const ux = Math.sin(twd);
    const uy = -Math.cos(twd);
    g.beginPath();
    g.moveTo(wx + ux * 26, wy + uy * 26);
    g.lineTo(wx - ux * 18, wy - uy * 18);
    g.stroke();
    g.beginPath();
    g.moveTo(wx - ux * 26, wy - uy * 26);
    g.lineTo(wx - ux * 14 + uy * 8, wy - uy * 14 - ux * 8);
    g.lineTo(wx - ux * 14 - uy * 8, wy - uy * 14 + ux * 8);
    g.closePath();
    g.fill();
    g.font = '700 16px ui-monospace, Menlo, monospace';
    g.textAlign = 'center';
    g.fillText(`${this.v.tws.toFixed(0)} nds`, wx, wy + 46);
    // Bandeau.
    g.fillStyle = 'rgba(0,0,0,0.55)';
    g.fillRect(0, 0, CW, 30);
    g.fillStyle = fg;
    g.textAlign = 'left';
    g.font = '700 17px ui-monospace, Menlo, monospace';
    g.fillText(`${fmtPos(state.boat.lat, 'N', 'S')}  ${fmtPos(state.boat.lon, 'E', 'W')}`, 10, 21);
    g.textAlign = 'right';
    g.fillStyle = label;
    g.font = '600 14px system-ui, sans-serif';
    g.fillText('CAP EN HAUT', CW - 10, 20);
    this.chart.tex.needsUpdate = true;
  }

  /** Pilote automatique : mode vent, consigne d'angle, cap, angle de barre. */
  private drawPilot(fg: string, label: string, state: WorldState) {
    const g = this.pilot.ctx;
    g.fillStyle = '#05070a';
    g.fillRect(0, 0, CW, CH);
    g.fillStyle = label;
    g.font = '600 18px system-ui, sans-serif';
    g.textAlign = 'left';
    g.fillText('PILOTE', 14, 28);
    g.fillStyle = fg;
    g.textAlign = 'right';
    g.fillText('AUTO · VENT RÉEL', CW - 14, 28);
    // Consigne : l'angle au vent réel arrondi au degré, et le cap.
    g.textAlign = 'center';
    g.font = '700 72px ui-monospace, Menlo, monospace';
    g.fillText(side(Math.round(state.derived.twa)), CW / 2, 112);
    g.fillStyle = label;
    g.font = '500 16px system-ui, sans-serif';
    g.fillText('consigne TWA', CW / 2, 136);
    g.textAlign = 'left';
    g.fillText('CAP', 14, 176);
    g.fillStyle = fg;
    g.font = '700 30px ui-monospace, Menlo, monospace';
    g.fillText(`${Math.round((this.v.hdg + 360) % 360)}`.padStart(3, '0') + '°', 60, 178);
    // Angle de barre : barre graduée ±30°.
    const y = 222;
    const x0 = 30;
    const x1 = CW - 30;
    const mid = (x0 + x1) / 2;
    g.strokeStyle = label;
    g.lineWidth = 2;
    g.strokeRect(x0, y - 12, x1 - x0, 24);
    for (let a = -30; a <= 30; a += 10) {
      const x = mid + (a / 30) * (mid - x0);
      g.beginPath();
      g.moveTo(x, y + 12);
      g.lineTo(x, y + 20);
      g.stroke();
    }
    g.fillStyle = fg;
    const rx = mid + (THREE.MathUtils.clamp(this.rudder, -30, 30) / 30) * (mid - x0);
    g.fillRect(Math.min(mid, rx), y - 8, Math.abs(rx - mid), 16);
    g.fillStyle = label;
    g.font = '500 14px system-ui, sans-serif';
    g.textAlign = 'right';
    g.fillText(`barre ${Math.abs(this.rudder).toFixed(0)}° ${this.rudder >= 0 ? 'T' : 'B'}`, CW - 14, 176);
    this.pilot.tex.needsUpdate = true;
  }

  private drawScreen(fg: string, label: string, sail: string) {
    const g = this.screen.ctx;
    const v = this.v;
    g.fillStyle = '#05070a';
    g.fillRect(0, 0, W, H);
    const cells: [string, string, string][] = [
      ['BSP', v.bsp.toFixed(1), 'nds'],
      ['HDG', `${Math.round((v.hdg + 360) % 360)}`.padStart(3, '0'), '°'],
      ['AWA', side(v.awa), '°'],
      ['AWS', v.aws.toFixed(1), 'nds'],
      ['TWA', side(v.twa), '°'],
      ['TWS', v.tws.toFixed(1), 'nds'],
      ['VMG', v.vmg.toFixed(1), 'nds'],
      ['POL', `${Math.round(v.pol)}`, '%'],
    ];
    const cw = W / 2;
    const ch = (H - 36) / 4;
    g.strokeStyle = 'rgba(255,255,255,0.08)';
    g.lineWidth = 2;
    cells.forEach(([name, value, unit], i) => {
      const x = (i % 2) * cw;
      const y = 36 + Math.floor(i / 2) * ch;
      g.strokeRect(x + 3, y + 3, cw - 6, ch - 6);
      g.fillStyle = label;
      g.font = '600 20px system-ui, sans-serif';
      g.textAlign = 'left';
      g.fillText(name, x + 14, y + ch / 2 + 7);
      g.fillStyle = fg;
      g.font = '700 46px ui-monospace, Menlo, monospace';
      g.textAlign = 'right';
      g.fillText(value, x + cw - 52, y + ch / 2 + 16);
      g.fillStyle = label;
      g.font = '500 17px system-ui, sans-serif';
      g.textAlign = 'left';
      g.fillText(unit, x + cw - 46, y + ch / 2 + 14);
    });
    g.fillStyle = label;
    g.font = '600 19px system-ui, sans-serif';
    g.textAlign = 'left';
    g.fillText(`Voile ${sail.replace(/_/g, ' ')}`.toUpperCase(), 14, 25);
    g.textAlign = 'right';
    g.fillText(`GÎTE ${Math.abs(v.heel).toFixed(0)}°`, W - 14, 25);
    this.screen.tex.needsUpdate = true;
  }
}

function canvas(w: number, h: number) {
  const c = document.createElement('canvas');
  c.width = w;
  c.height = h;
  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.anisotropy = 8;
  return { ctx: c.getContext('2d')!, tex };
}

/** Écran : face avant vers +Z (vers l'arrière du bateau, donc vers le barreur), dos noir. */
function panel(w: number, h: number, mat: THREE.Material): THREE.Mesh {
  const g = new THREE.PlaneGeometry(w, h);
  const m = new THREE.Mesh(g, mat);
  const back = new THREE.Mesh(new THREE.BoxGeometry(w + 0.03, h + 0.03, 0.03), new THREE.MeshStandardMaterial({ color: '#111418', roughness: 0.6 }));
  back.position.z = -0.016;
  m.add(back);
  m.position.z = 0.001;
  return m;
}

/** Angle avec le bord du vent : « 42 T » (tribord) / « 42 B » (bâbord). */
function side(a: number): string {
  const n = ((a + 540) % 360) - 180;
  return `${Math.round(Math.abs(n))}${n >= 0 ? 'T' : 'B'}`;
}

function fmtPos(v: number, pos: string, neg: string): string {
  const a = Math.abs(v);
  const d = Math.floor(a);
  return `${d}°${((a - d) * 60).toFixed(2).padStart(5, '0')}'${v >= 0 ? pos : neg}`;
}

function lerpAngle(a: number, b: number, k: number): number {
  let d = (b - a) % 360;
  if (d > 180) d -= 360;
  if (d < -180) d += 360;
  return a + d * k;
}
