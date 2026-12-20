import * as THREE from 'three';
import type { Encounter } from '../../data/wildlife';
import type { WaveField } from '../waves';
import type { Palette } from '../environment';
import { createParticleMaterial, updateParticleMaterial } from '../particles';
import { bird, cetacean, flyingFish, type BirdModel, type CetaceanModel } from './models';

/**
 * Rendu de la faune : un groupe d'animaux par rencontre (voir data/wildlife.ts), avec son comportement.
 *
 * Repère « mer » : coordonnées de la scène + décalage cumulé de la mer (WaveField.offset). Un animal qui
 * nage sur place y garde ses coordonnées pendant que le bateau passe ; un animal qui suit le bateau y
 * est placé par rapport au bateau (qui est à `offset` dans ce repère). La vitesse vraie (par rapport
 * à l'eau et à l'air) est la dérivée de la position dans ce repère : elle oriente les animaux.
 *
 * Arrivée et départ : chaque groupe a une « présence » (0 → 1 en arrivant, 1 → 0 en partant) ; les
 * dauphins viennent de l'arrière et repartent au large, les oiseaux arrivent de loin et s'éloignent,
 * les baleines cessent de faire surface.
 */

const G = 9.81;
const KNOT = 1852 / 3600;
const LEAVE = 12;

export interface FaunaFrame {
  t: number;
  dt: number;
  /** Cap (°) et vitesse (nds) du bateau. */
  heading: number;
  sog: number;
  /** Longueur et largeur hors-tout du bateau (m). */
  length: number;
  beam: number;
  waves: WaveField;
  /** Vent réel : d'où il vient (°) et force (nds). */
  twd: number;
  tws: number;
}

interface Ctx extends FaunaFrame {
  fwd: THREE.Vector3;
  right: THREE.Vector3;
  ox: number;
  oz: number;
  /** Vitesse du bateau (m/s). */
  V: number;
  /** Hauteur de l'eau en un point du repère mer. */
  water(x: number, z: number): number;
  fx: Effects;
}

function rng(seed: number) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const smooth = THREE.MathUtils.smoothstep;
const lerp = THREE.MathUtils.lerp;
const clamp = THREE.MathUtils.clamp;
const _v = new THREE.Vector3();

/** Oriente un modèle (tête vers -z) selon sa vitesse vraie ; roulis d'après l'accélération latérale. */
function orient(obj: THREE.Object3D, vel: THREE.Vector3, acc: THREE.Vector3, rollScale = 1, extraPitch = 0) {
  const h = Math.hypot(vel.x, vel.z);
  if (h < 1e-3 && Math.abs(vel.y) < 1e-3) return;
  const yaw = Math.atan2(-vel.x, -vel.z);
  const pitch = Math.atan2(vel.y, Math.max(h, 1e-3)) + extraPitch;
  let roll = 0;
  if (h > 0.5) {
    const rx = -vel.z / h;
    const rz = vel.x / h;
    const aRight = acc.x * rx + acc.z * rz;
    roll = clamp(-Math.atan2(aRight, G) * rollScale, -1.25, 1.25);
  }
  obj.rotation.set(pitch, yaw, roll, 'YXZ');
}

// ------------------------------------------------------------------ Gerbes et souffles
class Effects {
  readonly points: THREE.Points;
  readonly mat = createParticleMaterial();
  private max = 900;
  private sea = new Float32Array(this.max * 3);
  private vel = new Float32Array(this.max * 3);
  private life = new Float32Array(this.max);
  private age = new Float32Array(this.max);
  private size0 = new Float32Array(this.max);
  private grow = new Float32Array(this.max);
  private alpha0 = new Float32Array(this.max);
  private drag = new Float32Array(this.max);
  private grav = new Float32Array(this.max);
  private pos: THREE.BufferAttribute;
  private size: THREE.BufferAttribute;
  private alpha: THREE.BufferAttribute;
  private next = 0;

  constructor() {
    const g = new THREE.BufferGeometry();
    this.pos = new THREE.BufferAttribute(new Float32Array(this.max * 3), 3);
    this.size = new THREE.BufferAttribute(new Float32Array(this.max), 1);
    this.alpha = new THREE.BufferAttribute(new Float32Array(this.max), 1);
    g.setAttribute('position', this.pos);
    g.setAttribute('aSize', this.size);
    g.setAttribute('aAlpha', this.alpha);
    this.points = new THREE.Points(g, this.mat);
    this.points.frustumCulled = false;
    this.points.renderOrder = 2;
    this.life.fill(0);
  }

  private emit(x: number, y: number, z: number, vx: number, vy: number, vz: number, life: number, size: number, grow: number, alpha: number, drag: number, grav: number) {
    const i = this.next;
    this.next = (this.next + 1) % this.max;
    this.sea.set([x, y, z], i * 3);
    this.vel.set([vx, vy, vz], i * 3);
    this.life[i] = life;
    this.age[i] = 0;
    this.size0[i] = size;
    this.grow[i] = grow;
    this.alpha0[i] = alpha;
    this.drag[i] = drag;
    this.grav[i] = grav;
  }

  /** Gerbe d'eau (sortie ou entrée d'un animal, plongeon). */
  splash(p: THREE.Vector3, n: number, speed: number, size: number, r: () => number) {
    for (let k = 0; k < n; k++) {
      const a = r() * Math.PI * 2;
      const s = speed * (0.3 + 0.7 * r());
      this.emit(p.x + Math.cos(a) * size, p.y, p.z + Math.sin(a) * size, Math.cos(a) * s * 0.45, s * (0.7 + 0.6 * r()), Math.sin(a) * s * 0.45, 0.7 + 0.6 * r() + size, size * (0.5 + r()), size * 0.8, 0.85, 0.6, 1);
    }
  }

  /** Souffle d'une baleine : colonne de buée qui monte, s'étale et dérive avec le vent. */
  blow(p: THREE.Vector3, height: number, spread: number, tilt: THREE.Vector3 | null, wind: THREE.Vector3, r: () => number) {
    const n = Math.round(70 + height * 14);
    const v0 = Math.sqrt(2 * G * 0.35 * height) * 1.7;
    for (let k = 0; k < n; k++) {
      const a = r() * Math.PI * 2;
      const s = spread * r();
      let vx = Math.cos(a) * s + wind.x * 0.25;
      let vy = v0 * (0.6 + 0.5 * r());
      let vz = Math.sin(a) * s + wind.z * 0.25;
      if (tilt) {
        vx += tilt.x * vy;
        vz += tilt.z * vy;
        vy *= 0.75;
      }
      this.emit(p.x, p.y, p.z, vx, vy, vz, 2.5 + 2 * r(), 0.35 + 0.4 * r(), 0.8 + height * 0.12, 0.7, 1.2, 0.3);
    }
  }

  update(dt: number, ox: number, oz: number, wind: THREE.Vector3, palette: Palette, renderer: THREE.WebGLRenderer) {
    updateParticleMaterial(this.mat, palette, renderer);
    const p = this.pos.array as Float32Array;
    const sz = this.size.array as Float32Array;
    const al = this.alpha.array as Float32Array;
    for (let i = 0; i < this.max; i++) {
      if (this.age[i] >= this.life[i]) {
        al[i] = 0;
        continue;
      }
      this.age[i] += dt;
      const k = i * 3;
      const d = Math.exp(-this.drag[i] * dt);
      this.vel[k] = (this.vel[k] - wind.x * 0.3) * d + wind.x * 0.3;
      this.vel[k + 1] = this.vel[k + 1] * d - G * this.grav[i] * dt;
      this.vel[k + 2] = (this.vel[k + 2] - wind.z * 0.3) * d + wind.z * 0.3;
      this.sea[k] += this.vel[k] * dt;
      this.sea[k + 1] += this.vel[k + 1] * dt;
      this.sea[k + 2] += this.vel[k + 2] * dt;
      const f = this.age[i] / this.life[i];
      p[k] = this.sea[k] - ox;
      p[k + 1] = this.sea[k + 1];
      p[k + 2] = this.sea[k + 2] - oz;
      sz[i] = this.size0[i] * (1 + this.grow[i] * f * 3);
      al[i] = this.alpha0[i] * (1 - f) * (1 - f) * smooth(f, 0, 0.05);
    }
    this.pos.needsUpdate = true;
    this.size.needsUpdate = true;
    this.alpha.needsUpdate = true;
  }

  dispose() {
    this.points.geometry.dispose();
    this.mat.dispose();
  }
}

// ------------------------------------------------------------------ Groupes
abstract class Group {
  readonly root = new THREE.Group();
  leaving = -1;
  protected r: () => number;
  constructor(readonly enc: Encounter) {
    this.r = rng(enc.seed);
  }
  /** 0 → 1 à l'arrivée, 1 → 0 au départ. */
  presence(): number {
    const arrive = smooth(this.enc.age, 0, 10);
    return this.leaving < 0 ? arrive : arrive * (1 - smooth(this.leaving, 0, LEAVE));
  }
  get done(): boolean {
    return this.leaving >= LEAVE;
  }
  abstract update(c: Ctx): void;
  abstract dispose(): void;
  protected rnd(a: number, b: number) {
    return a + (b - a) * this.r();
  }
  /** Position mer d'un point défini par rapport au bateau (s à droite, a vers l'avant). */
  protected rel(c: Ctx, s: number, a: number, y: number, out = new THREE.Vector3()) {
    return out.set(c.ox + c.right.x * s + c.fwd.x * a, y, c.oz + c.right.z * s + c.fwd.z * a);
  }
  protected place(obj: THREE.Object3D, sea: THREE.Vector3, c: Ctx) {
    obj.position.set(sea.x - c.ox, sea.y, sea.z - c.oz);
  }
}

/** Mouvement suivi : position mer, vitesse et accélération vraies (lissées). */
class Track {
  sea = new THREE.Vector3();
  vel = new THREE.Vector3();
  acc = new THREE.Vector3();
  private prev = new THREE.Vector3();
  private prevVel = new THREE.Vector3();
  private fresh = true;
  private tmp = new THREE.Vector3();
  set(p: THREE.Vector3, dt: number) {
    this.sea.copy(p);
    if (this.fresh || dt <= 0) {
      this.prev.copy(p);
      this.fresh = false;
      return;
    }
    this.tmp.copy(p).sub(this.prev).divideScalar(dt);
    this.vel.lerp(this.tmp, 1 - Math.exp(-dt / 0.15));
    this.tmp.copy(this.vel).sub(this.prevVel).divideScalar(dt);
    this.acc.lerp(this.tmp, 1 - Math.exp(-dt / 0.4));
    this.prevVel.copy(this.vel);
    this.prev.copy(p);
  }
}

// --- Dauphins à l'étrave
class BowRiders extends Group {
  private m: { model: CetaceanModel; track: Track; s: number; a: number; slotS: number; slotA: number; period: number; phase: number; height: number; glide: boolean; wasUp: boolean }[] = [];
  constructor(enc: Encounter, c: Ctx) {
    super(enc);
    const half = c.beam / 2;
    for (let i = 0; i < enc.count; i++) {
      const model = cetacean(enc.species.id, this.rnd(0.85, 1.1));
      this.root.add(model.object);
      const atBow = i < Math.ceil(enc.count * 0.45);
      const slotS = atBow ? this.rnd(-2.5, 2.5) : enc.side * (half + this.rnd(2, 9));
      const slotA = atBow ? c.length / 2 + this.rnd(1, 6) : this.rnd(-c.length * 0.3, c.length / 2 + 4);
      this.m.push({
        model,
        track: new Track(),
        s: enc.side * (half + this.rnd(15, 35)),
        a: c.V > 11 ? c.length / 2 + this.rnd(60, 110) : -c.length / 2 - this.rnd(30, 70),
        slotS,
        slotA,
        period: this.rnd(1.9, 3.2),
        phase: this.r(),
        height: this.rnd(0.4, 1.2),
        glide: this.r() < 0.3,
        wasUp: false,
      });
    }
  }
  update(c: Ctx) {
    const pres = this.presence();
    const vmax = 11.5; // ~22 nds
    for (const d of this.m) {
      // Cible : place à l'étrave ou le long de la coque ; au départ, s'écarte vers le large et l'arrière.
      const ts = lerp(this.enc.side * (c.beam / 2 + 40), d.slotS, pres);
      const ta = lerp(d.slotA - 50, d.slotA, pres);
      // En retard : sprint (~15 m/s, 29 nds) ; en avance : ils ralentissent et se laissent rattraper.
      const catchUp = Math.max(0.5, 15 - c.V);
      const wait = Math.max(2, c.V);
      if (c.V > vmax) d.a -= (c.V - vmax) * c.dt; // ils ne tiennent pas l'allure : ils reculent
      else d.a += clamp(ta - d.a, -wait * c.dt, catchUp * c.dt);
      d.s += clamp(ts - d.s, -4 * c.dt, 4 * c.dt);
      // Marsouinage : sous l'eau, puis un bond en arc.
      const speed = Math.max(3, Math.min(c.V, vmax));
      const leapFrac = d.glide ? 0 : clamp(0.22 + speed * 0.012, 0.22, 0.36);
      const tau = (c.t / d.period + d.phase) % 1;
      let y: number;
      let vy: number;
      if (tau < leapFrac) {
        const k = tau / leapFrac;
        const H = d.height * (0.6 + speed / 25);
        y = H * Math.sin(Math.PI * k) - 0.15;
        vy = ((H * Math.PI) / (leapFrac * d.period)) * Math.cos(Math.PI * k);
      } else {
        const k = (tau - leapFrac) / (1 - leapFrac);
        y = d.glide ? -0.2 + 0.06 * Math.sin(c.t * 2 + d.phase * 6) : -0.15 - 0.4 * Math.sin(Math.PI * k);
        vy = d.glide ? 0 : ((-0.4 * Math.PI) / ((1 - leapFrac) * d.period)) * Math.cos(Math.PI * k);
      }
      const p = this.rel(c, d.s, d.a, 0, _v);
      const w = c.water(p.x, p.z);
      p.y = w + y - (1 - pres) * 2;
      d.track.set(p, c.dt);
      this.place(d.model.object, p, c);
      // Orientation : cap du bateau, tangage d'après la trajectoire.
      const yaw = -c.heading * THREE.MathUtils.DEG2RAD;
      const pitch = Math.atan2(vy, speed);
      d.model.object.rotation.set(pitch, yaw, Math.sin(c.t * 0.7 + d.phase * 9) * 0.12, 'YXZ');
      d.model.setFlex(Math.sin(c.t * (d.glide ? 9 : 13) + d.phase * 6) * (y > 0 ? 0.25 : 1));
      const up = y > 0;
      if (up !== d.wasUp && pres > 0.2) c.fx.splash(_v.set(p.x, w, p.z), up ? 10 : 16, up ? 2.5 : 3, 0.25, this.r);
      d.wasUp = up;
    }
  }
  dispose() {
    this.m.forEach((d) => d.model.dispose());
  }
}

// --- Globicéphales, orques : groupe qui fait route, dos qui sortent en cadence
class Pod extends Group {
  private center = new THREE.Vector3();
  private dir = new THREE.Vector3();
  private speed: number;
  private m: { model: CetaceanModel; off: THREE.Vector3; period: number; phase: number; blown: boolean }[] = [];
  constructor(enc: Encounter, c: Ctx) {
    super(enc);
    this.rel(c, enc.side * this.rnd(50, 130), c.length / 2 + this.rnd(120, 260) + c.V * 12, 0, this.center);
    // Route : croise celle du bateau, un peu vers l'arrière.
    const ang = this.rnd(100, 160) * THREE.MathUtils.DEG2RAD * -enc.side;
    const h = c.heading * THREE.MathUtils.DEG2RAD + ang;
    this.dir.set(Math.sin(h), 0, -Math.cos(h));
    this.speed = this.rnd(1.5, 3);
    for (let i = 0; i < enc.count; i++) {
      const model = cetacean(enc.species.id, this.rnd(0.8, 1.1));
      this.root.add(model.object);
      this.m.push({ model, off: new THREE.Vector3(this.rnd(-14, 14), 0, this.rnd(-14, 14)), period: this.rnd(9, 15), phase: this.r(), blown: false });
    }
  }
  update(c: Ctx) {
    const pres = this.presence();
    this.center.addScaledVector(this.dir, this.speed * c.dt);
    const yaw = Math.atan2(-this.dir.x, -this.dir.z);
    for (const d of this.m) {
      const L = d.model.length;
      const win = 3.2 / d.period;
      const tau = (c.t / d.period + d.phase) % 1;
      const p = _v.copy(this.center).add(d.off);
      const w = c.water(p.x, p.z);
      let y = -L;
      let pitch = 0;
      if (tau < win && pres > 0.3) {
        const k = tau / win;
        const r = L * 0.1;
        y = w - r * 1.6 + (r * 0.6 + 0.3) * Math.sin(Math.PI * k);
        pitch = 0.3 * Math.cos(Math.PI * k);
        if (!d.blown && k > 0.15) {
          const head = _v.clone().addScaledVector(this.dir, L * 0.35);
          c.fx.blow(head.setY(w + 0.3), this.enc.species.id === 'orque' ? 2.2 : 1.2, 0.5, null, windVec(c), this.r);
          d.blown = true;
        }
      } else d.blown = false;
      p.y = y;
      this.place(d.model.object, p, c);
      d.model.object.rotation.set(pitch, yaw, 0, 'YXZ');
      d.model.setFlex(Math.sin(c.t * 3 + d.phase * 6) * 0.4);
    }
  }
  dispose() {
    this.m.forEach((d) => d.model.dispose());
  }
}

function windVec(c: Ctx): THREE.Vector3 {
  // Vent vers où il souffle, en m/s (repère scène : x = Est, z = -Nord).
  const to = (c.twd + 180) * THREE.MathUtils.DEG2RAD;
  return new THREE.Vector3(Math.sin(to), 0, -Math.cos(to)).multiplyScalar(c.tws * KNOT);
}

// --- Grandes baleines : souffles, dos, sonde caudale levée, parfois un saut
class Whale extends Group {
  private m: {
    model: CetaceanModel;
    pos: THREE.Vector3;
    dir: THREE.Vector3;
    seq: { kind: 'souffle' | 'sonde' | 'saut' | 'fond'; start: number; dur: number }[];
    i: number;
    blown: boolean;
    splashed: boolean;
  }[] = [];
  constructor(enc: Encounter, c: Ctx) {
    super(enc);
    const id = enc.species.id;
    const base = this.rel(c, enc.side * this.rnd(110, 260), c.length / 2 + this.rnd(220, 420) + c.V * 18, 0);
    const h = c.heading * THREE.MathUtils.DEG2RAD + this.rnd(-0.8, 0.8) + Math.PI * (this.r() < 0.5 ? 1 : 0);
    for (let i = 0; i < enc.count; i++) {
      const model = cetacean(id, this.rnd(0.85, 1.05));
      this.root.add(model.object);
      const pos = base.clone().add(new THREE.Vector3(this.rnd(-40, 40), 0, this.rnd(-40, 40)));
      this.m.push({ model, pos, dir: new THREE.Vector3(Math.sin(h), 0, -Math.cos(h)), seq: this.plan(id, this.rnd(0, 6)), i: 0, blown: false, splashed: false });
    }
  }
  /** Une séquence : 3 à 5 respirations, puis sonde (caudale levée sauf rorqual) ; un saut de temps en temps. */
  private plan(id: string, t0: number) {
    const seq: { kind: 'souffle' | 'sonde' | 'saut' | 'fond'; start: number; dur: number }[] = [];
    let t = t0;
    for (let round = 0; round < 3; round++) {
      const n = Math.round(this.rnd(3, 5));
      for (let k = 0; k < n; k++) {
        if (id === 'baleineABosse' && this.r() < 0.18) {
          seq.push({ kind: 'saut', start: t, dur: 5 });
          t += this.rnd(9, 14);
        }
        seq.push({ kind: 'souffle', start: t, dur: 5.5 });
        t += this.rnd(11, 17);
      }
      seq.push({ kind: id === 'rorqualCommun' ? 'souffle' : 'sonde', start: t, dur: 7 });
      t += 7;
      seq.push({ kind: 'fond', start: t, dur: this.rnd(25, 45) });
      t += seq[seq.length - 1].dur;
    }
    return seq;
  }
  update(c: Ctx) {
    const pres = this.presence();
    const id = this.enc.species.id;
    const age = this.enc.age + Math.max(0, this.leaving);
    for (const w of this.m) {
      const L = w.model.length;
      const r = L * 0.1;
      w.pos.addScaledVector(w.dir, 1.6 * c.dt);
      while (w.i < w.seq.length - 1 && age > w.seq[w.i].start + w.seq[w.i].dur) {
        w.i++;
        w.blown = w.splashed = false;
      }
      const s = w.seq[w.i];
      const k = clamp((age - s.start) / s.dur, 0, 1);
      const active = age >= s.start && age <= s.start + s.dur && (pres > 0.25 || s.kind === 'sonde');
      const water = c.water(w.pos.x, w.pos.z);
      const yaw = Math.atan2(-w.dir.x, -w.dir.z);
      let y = water - L;
      let pitch = 0;
      let roll = 0;
      if (active && s.kind === 'souffle') {
        // Le dos roule : tête, évent, dos, dorsale, puis plonge doucement.
        y = water - r * 1.6 + (r * 0.6 + 0.4) * Math.sin(Math.PI * k);
        pitch = 0.12 * Math.cos(Math.PI * k);
        if (!w.blown && k > 0.12) {
          const head = w.pos.clone().addScaledVector(w.dir, L * 0.3).setY(water + 0.2);
          const kind = id === 'rorqualCommun' ? [6, 0.35] : id === 'cachalot' ? [3, 0.6] : [4, 0.9];
          // Cachalot : souffle oblique vers l'avant gauche.
          const tilt = id === 'cachalot' ? new THREE.Vector3(w.dir.x - w.dir.z * 0.6, 0, w.dir.z + w.dir.x * 0.6).multiplyScalar(0.7) : null;
          c.fx.blow(head, kind[0], kind[1], tilt, windVec(c), this.r);
          w.blown = true;
        }
      } else if (active && s.kind === 'sonde') {
        // Dos très rond, puis la caudale se lève et disparaît à la verticale.
        pitch = -1.3 * smooth(k, 0.15, 0.7);
        const tailUp = Math.sin(Math.PI * smooth(k, 0.2, 1)) * L * 0.16;
        y = water + tailUp + (L / 2) * Math.sin(pitch) - r * 0.3;
      } else if (active && s.kind === 'saut') {
        // Jaillit presque à la verticale, retombe sur le flanc.
        const up = Math.sin(Math.PI * clamp(k / 0.75, 0, 1));
        pitch = lerp(1.3, 0.2, smooth(k, 0.3, 0.75));
        roll = 1.4 * smooth(k, 0.35, 0.75);
        y = water - L * 0.55 + up * L * 0.62;
        if (!w.splashed && k > 0.7) {
          c.fx.splash(w.pos.clone().setY(water), 160, 9, 1.2, this.r);
          w.splashed = true;
        }
      }
      const p = _v.copy(w.pos).setY(y);
      this.place(w.model.object, p, c);
      w.model.object.rotation.set(pitch, yaw, roll, 'YXZ');
      w.model.setFlex(Math.sin(c.t * 0.9) * 0.5 * (s.kind === 'sonde' ? 0.3 : 1));
    }
  }
  dispose() {
    this.m.forEach((w) => w.model.dispose());
  }
}

// --- Poissons volants
class FlyingFish extends Group {
  private pool: { obj: THREE.Group; wings: (o: number) => void; dispose(): void; t: number; dur: number; p: THREE.Vector3; v: THREE.Vector3; h: number; on: boolean }[] = [];
  private timer = 0;
  constructor(enc: Encounter) {
    super(enc);
    for (let i = 0; i < enc.count; i++) {
      const f = flyingFish();
      f.object.visible = false;
      this.root.add(f.object);
      this.pool.push({ obj: f.object, wings: f.setWings, dispose: f.dispose, t: 0, dur: 0, p: new THREE.Vector3(), v: new THREE.Vector3(), h: 1, on: false });
    }
  }
  update(c: Ctx) {
    const pres = this.presence();
    this.timer -= c.dt;
    if (this.timer <= 0 && pres > 0.5 && this.leaving < 0) {
      this.timer = this.rnd(0.4, 1.6);
      // Une volée de 1 à 4 s'envole devant l'étrave, sur le côté.
      const n = Math.round(this.rnd(1, 4));
      const side = this.r() < 0.5 ? -1 : 1;
      const a = c.length / 2 + this.rnd(4, 30);
      for (let k = 0; k < n; k++) {
        const f = this.pool.find((x) => !x.on);
        if (!f) break;
        const sp = this.rnd(11, 17);
        const ang = this.rnd(0.35, 1.2) * side;
        const dir = _v.copy(c.fwd).multiplyScalar(Math.cos(ang)).addScaledVector(c.right, Math.sin(ang));
        this.rel(c, side * this.rnd(2, 12) + this.rnd(-1, 1), a + this.rnd(-2, 2), 0, f.p);
        f.v.copy(dir).multiplyScalar(sp);
        f.t = 0;
        f.dur = this.rnd(1.6, 4);
        f.h = this.rnd(0.4, 1.3);
        f.on = true;
        f.obj.visible = true;
        c.fx.splash(_v.set(f.p.x, c.water(f.p.x, f.p.z), f.p.z), 4, 1.2, 0.08, this.r);
      }
    }
    for (const f of this.pool) {
      if (!f.on) continue;
      f.t += c.dt;
      f.p.addScaledVector(f.v, c.dt);
      f.v.multiplyScalar(Math.exp(-c.dt * 0.12));
      const k = f.t / f.dur;
      const w = c.water(f.p.x, f.p.z);
      f.p.y = w + f.h * Math.sin(Math.PI * Math.min(1, k * 1.15)) * (k < 0.12 ? smooth(k, 0, 0.12) : 1);
      this.place(f.obj, f.p, c);
      f.obj.rotation.set(0.05 * Math.cos(Math.PI * k), Math.atan2(-f.v.x, -f.v.z), Math.sin(f.t * 3) * 0.1, 'YXZ');
      f.wings(k < 0.06 ? 0.3 : 1);
      if (k >= 1) {
        f.on = false;
        f.obj.visible = false;
        c.fx.splash(_v.set(f.p.x, w, f.p.z), 5, 1.5, 0.08, this.r);
      }
    }
  }
  get done(): boolean {
    return this.leaving >= LEAVE && !this.pool.some((f) => f.on);
  }
  dispose() {
    this.pool.forEach((f) => f.dispose());
  }
}

// --- Oiseaux
interface Flyer {
  model: BirdModel;
  track: Track;
  phase: number;
  [k: string]: unknown;
}

abstract class Birds extends Group {
  protected b: Flyer[] = [];
  constructor(enc: Encounter) {
    super(enc);
    for (let i = 0; i < enc.count; i++) {
      const model = bird(enc.species.id);
      model.object.scale.setScalar(this.rnd(0.9, 1.08));
      this.root.add(model.object);
      this.b.push({ model, track: new Track(), phase: this.r() });
    }
  }
  /** Ailes selon l'espèce : battements, plané (dièdre), ou ailes repliées pour un piqué. */
  protected wings(f: Flyer, t: number, flapping: number, dive = 0) {
    const id = this.enc.species.id;
    const freq = id === 'cormoran' ? 5 : id === 'puffin' ? 6 : id === 'fouDeBassan' ? 3.2 : id === 'goeland' ? 3 : 2.2;
    const amp = id === 'albatros' ? 0.35 : 0.65;
    const glide = id === 'fregate' ? -0.05 : id === 'albatros' ? 0.02 : 0.08;
    const beat = Math.sin(t * freq * Math.PI * 2 + f.phase * 7);
    const sh = lerp(glide, beat * amp + 0.15, flapping);
    const wr = lerp(id === 'fregate' ? -0.25 : -0.05, beat * amp * 0.5, flapping);
    f.model.setWings(lerp(sh, 0.9, dive), lerp(wr, -1.2, dive), lerp(id === 'fregate' ? 0.2 : 0, 1.1, dive));
  }
  protected fly(f: Flyer, p: THREE.Vector3, c: Ctx, roll = 1) {
    f.track.set(p, c.dt);
    this.place(f.model.object, p, c);
    orient(f.model.object, f.track.vel, f.track.acc, roll);
  }
  dispose() {
    this.b.forEach((f) => f.model.dispose());
  }
}

/** Goélands : au-dessus du sillage, à l'allure du bateau, flânent, battent pour remonter. */
class Followers extends Birds {
  update(c: Ctx) {
    const pres = this.presence();
    for (const f of this.b) {
      const ph = f.phase * 50;
      const t = c.t;
      const s = this.enc.side * 4 + 9 * Math.sin(t * 0.21 + ph) + 4 * Math.sin(t * 0.53 + ph * 2);
      // Toujours derrière le tableau arrière (les voiles débordent au-dessus du cockpit).
      const a = -c.length / 2 - 15 + 9 * Math.sin(t * 0.17 + ph * 3) + 4 * Math.sin(t * 0.41 + ph);
      const y = 9 + 4 * Math.sin(t * 0.33 + ph * 5) + 1.5 * Math.sin(t * 0.9 + ph);
      // Arrivée et départ : de loin derrière et en hauteur.
      const far = 1 - pres;
      const p = this.rel(c, s + this.enc.side * far * 90, a - far * 140, y + far * 25, _v);
      this.fly(f, p, c, 0.8);
      const climbing = f.track.vel.y > 0.25 || Math.sin(t * 0.6 + ph) > 0.55;
      this.wings(f, t, climbing ? 1 : 0);
    }
  }
}

/** Albatros : vol dynamique, grands arcs en huit autour du bateau, au ras des vagues. */
class Soarers extends Birds {
  update(c: Ctx) {
    const pres = this.presence();
    for (const f of this.b) {
      const T = 13 + f.phase * 6;
      const th = (c.t / T + f.phase) * Math.PI * 2;
      const s = this.enc.side * (20 + 45 * Math.sin(th));
      const a = 10 + 55 * Math.sin(2 * th) * 0.5 + 30 * Math.cos(th * 0.5);
      const far = 1 - pres;
      const p = this.rel(c, s + this.enc.side * far * 200, a - far * 150, 0, _v);
      const water = c.water(p.x, p.z);
      // Bas de l'arc : une aile frôle les vagues ; haut : 10 à 14 m.
      p.y = water + 1.6 + 11 * (0.5 - 0.5 * Math.cos(2 * th)) + far * 30;
      this.fly(f, p, c, 1.4);
      this.wings(f, c.t, f.track.vel.length() < 10 ? 0.4 : 0);
    }
  }
}

/** Frégates : très haut, cercles lents, sans un battement. */
class Circlers extends Birds {
  private cs = this.rnd(-30, 30);
  private ca = this.rnd(10, 60);
  update(c: Ctx) {
    const pres = this.presence();
    for (const f of this.b) {
      const R = 25 + f.phase * 25;
      const th = c.t * (8 / R) + f.phase * 20;
      const p = this.rel(c, this.cs + R * Math.cos(th), this.ca + R * Math.sin(th) - (1 - pres) * 150, 0, _v);
      p.y = 40 + f.phase * 30 + 4 * Math.sin(c.t * 0.2 + f.phase * 9) + (1 - pres) * 40;
      this.fly(f, p, c, 1);
      this.wings(f, c.t, 0);
    }
  }
}

/** Cormorans, puffins : passent en ligne au ras de l'eau, en travers de la route. */
class Passers extends Birds {
  private start = new THREE.Vector3();
  private dir = new THREE.Vector3();
  private speed: number;
  constructor(enc: Encounter, c: Ctx) {
    super(enc);
    const puffin = enc.species.id === 'puffin';
    this.speed = puffin ? this.rnd(11, 14) : this.rnd(14, 18);
    // Croise la route devant l'étrave, dans environ 12 s.
    const cross = this.rel(c, 0, c.length / 2 + c.V * 12 + this.rnd(15, 70), 0);
    const ang = c.heading * THREE.MathUtils.DEG2RAD + (Math.PI / 2) * -enc.side + this.rnd(-0.5, 0.5);
    this.dir.set(Math.sin(ang), 0, -Math.cos(ang));
    this.start.copy(cross).addScaledVector(this.dir, -this.speed * 12);
  }
  update(c: Ctx) {
    const t = this.enc.age + Math.max(0, this.leaving);
    const puffin = this.enc.species.id === 'puffin';
    this.b.forEach((f, i) => {
      const p = _v.copy(this.start).addScaledVector(this.dir, this.speed * t - i * (3 + 1.5 * Math.abs(Math.sin(i * 12.9898))));
      // File un peu désordonnée.
      p.x += Math.sin(i * 7.3) * 3;
      p.z += Math.cos(i * 5.1) * 3;
      const water = c.water(p.x, p.z);
      const sh = puffin ? Math.sin(c.t * 1.4 + f.phase * 6) : 0;
      p.y = water + (puffin ? 1.6 + 1.4 * sh : 1.4 + 0.3 * Math.sin(c.t + i));
      this.fly(f, p, c, puffin ? 3 : 1);
      const flap = puffin ? (Math.sin(c.t * 0.9 + f.phase * 8) > 0.4 ? 1 : 0) : 1;
      this.wings(f, c.t, flap);
    });
  }
}

/** Fous de Bassan : tournent haut au-dessus d'un banc de poissons, plongent en piqué. */
class Divers extends Birds {
  private spot = new THREE.Vector3();
  constructor(enc: Encounter, c: Ctx) {
    super(enc);
    this.rel(c, enc.side * this.rnd(30, 80), c.length / 2 + c.V * 15 + this.rnd(60, 160), 0, this.spot);
    for (const f of this.b) {
      f.state = 'tourne';
      f.timer = this.rnd(2, 12);
      f.p = new THREE.Vector3();
      f.vy = 0;
      f.R = this.rnd(12, 28);
      f.h = this.rnd(14, 28);
    }
  }
  update(c: Ctx) {
    const pres = this.presence();
    for (const f of this.b) {
      const p = f.p as THREE.Vector3;
      const R = f.R as number;
      const th = c.t * (11 / R) + f.phase * 20;
      const state = f.state as string;
      // Les plongeons s'étalent : le compte à rebours ne court qu'une fois le groupe arrivé.
      if (state !== 'tourne' || pres > 0.6) f.timer = (f.timer as number) - c.dt;
      if (state === 'tourne') {
        const tgt = _v.set(this.spot.x + R * Math.cos(th), (f.h as number) + (1 - pres) * 40, this.spot.z + R * Math.sin(th));
        // Après un plongeon, il remonte vers son cercle au lieu d'y sauter.
        if (f.init) p.lerp(tgt, 1 - Math.exp(-c.dt / 1.5));
        else p.copy(tgt);
        f.init = true;
        if ((f.timer as number) <= 0 && pres > 0.6 && this.leaving < 0) {
          f.state = 'pique';
          f.vy = -4;
        }
        this.fly(f, p, c, 1);
        this.wings(f, c.t, Math.sin(c.t * 0.8 + f.phase * 5) > 0.3 ? 1 : 0);
      } else if (state === 'pique') {
        f.vy = (f.vy as number) - G * 1.6 * c.dt;
        p.y += (f.vy as number) * c.dt;
        p.x += f.track.vel.x * 0.15 * c.dt;
        p.z += f.track.vel.z * 0.15 * c.dt;
        const water = c.water(p.x, p.z);
        f.track.set(p, c.dt);
        this.place(f.model.object, p, c);
        f.model.object.rotation.set(-1.45, f.model.object.rotation.y, 0, 'YXZ');
        this.wings(f, c.t, 0, 1);
        if (p.y <= water) {
          c.fx.splash(_v.set(p.x, water, p.z), 26, 4.5, 0.18, this.r);
          f.state = 'dessous';
          f.timer = this.rnd(2.5, 4);
          f.model.object.visible = false;
        }
      } else if (state === 'dessous') {
        if ((f.timer as number) <= 0) {
          f.state = 'pose';
          f.timer = this.rnd(1.5, 3.5);
          f.model.object.visible = true;
        }
      } else if (state === 'pose') {
        p.y = c.water(p.x, p.z) + 0.05;
        this.place(f.model.object, p, c);
        f.model.object.rotation.x = 0;
        this.wings(f, c.t, 0, 0.6);
        if ((f.timer as number) <= 0) {
          f.state = 'tourne';
          f.timer = this.rnd(5, 14);
          // Remonte doucement vers son cercle.
          f.h = this.rnd(14, 28);
        }
      }
    }
  }
}

// ------------------------------------------------------------------ Gestionnaire
export class Fauna {
  readonly root = new THREE.Group();
  readonly fx = new Effects();
  private groups = new Map<number, Group>();

  constructor() {
    this.root.add(this.fx.points);
  }

  /** Animaux visibles (pour le débogage). */
  get count(): number {
    let n = 0;
    for (const g of this.groups.values()) n += g.enc.count;
    return n;
  }

  update(active: Encounter[], f: FaunaFrame, palette: Palette, renderer: THREE.WebGLRenderer) {
    const h = f.heading * THREE.MathUtils.DEG2RAD;
    const [ox, oz] = f.waves.offset;
    const c: Ctx = {
      ...f,
      fwd: new THREE.Vector3(Math.sin(h), 0, -Math.cos(h)),
      right: new THREE.Vector3(Math.cos(h), 0, Math.sin(h)),
      ox,
      oz,
      V: f.sog * KNOT,
      water: (x, z) => f.waves.sample(x - ox, z - oz, f.t).h,
      fx: this.fx,
    };
    // Nouvelles rencontres.
    for (const e of active) {
      if (this.groups.has(e.id)) continue;
      const g = this.create(e, c);
      this.groups.set(e.id, g);
      this.root.add(g.root);
    }
    // Rencontres terminées : elles s'en vont, puis on libère.
    for (const [id, g] of this.groups) {
      if (g.leaving < 0 && !active.some((e) => e.id === id)) g.leaving = 0;
      if (g.leaving >= 0) g.leaving += f.dt;
      g.update(c);
      if (g.done) {
        g.root.removeFromParent();
        g.dispose();
        this.groups.delete(id);
      }
    }
    this.fx.update(f.dt, ox, oz, windVec(c), palette, renderer);
  }

  private create(e: Encounter, c: Ctx): Group {
    switch (e.species.behavior) {
      case 'etrave':
        return new BowRiders(e, c);
      case 'banc':
        return new Pod(e, c);
      case 'baleine':
        return new Whale(e, c);
      case 'vol-plane':
        return new FlyingFish(e);
      case 'suivi':
        return new Followers(e);
      case 'arcs':
        return new Soarers(e);
      case 'cercles':
        return new Circlers(e);
      case 'passage':
        return new Passers(e, c);
      case 'piques':
        return new Divers(e, c);
    }
  }

  dispose() {
    for (const g of this.groups.values()) g.dispose();
    this.groups.clear();
    this.fx.dispose();
  }
}
