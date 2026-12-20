import * as THREE from 'three';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import type { BoatRig } from './rig';
import type { WorldState } from '../data/types';
import { KNOT } from '../data/geo';

export type CameraMode = 'tactique' | 'poursuite' | 'etrave' | 'cockpit' | 'abri';

/**
 * Trois points de vue :
 *  - Tactique : caméra libre autour du bateau (souris / doigt) ;
 *  - Poursuite : derrière le bateau, suit le cap ; en glissant, on tourne tout autour (360°, molette = zoom),
 *    et la caméra garde l'angle choisi par rapport au bateau ;
 *  - Étrave : sur le pont à l'avant, regarde vers l'arrière, subit la gîte et les vagues ; on fait le
 *    tour complet en glissant (molette = zoom), le regard reste où on le laisse ;
 *  - Cockpit : assis au vent derrière les winchs. Regard libre à 360° (glisser, molette = zoom), qui
 *    reste où on le laisse ; la tête encaisse les accélérations (vagues, rafales, enfournements) et garde
 *    en partie l'horizon, comme un vrai marin ;
 *  - À l'abri : assis dans le siège baquet au vent, sous la casquette (bateaux qui en ont une).
 *    Même regard, mais tête tenue par l'appui-tête : moins de débattement, et retour vers l'avant.
 * Cliquer de nouveau sur le bouton d'une vue la remet dans son axe.
 */
export class CameraRig {
  readonly camera: THREE.PerspectiveCamera;
  readonly controls: OrbitControls;
  mode: CameraMode = 'tactique';
  private tmp = new THREE.Vector3();
  private look = new THREE.Vector3();
  private dir = new THREE.Vector3();

  // --- Cockpit
  private side = 1;
  private lookYaw = 0;
  private lookPitch = 0;
  private idle = 10;
  private fovs: Record<'cockpit' | 'abri' | 'etrave', number> = { cockpit: 62, abri: 72, etrave: 50 };
  /** Poursuite : distance au bateau, rapportée à la distance normale. */
  private chaseZoom = 1;
  private prevEye = new THREE.Vector3();
  private vel = new THREE.Vector3();
  private acc = new THREE.Vector3();
  private head = new THREE.Vector3();
  private headVel = new THREE.Vector3();
  private shake = 0;
  private prevSog = 0;
  private fresh = true;
  private time = 0;

  constructor(dom: HTMLElement) {
    this.camera = new THREE.PerspectiveCamera(50, 1, 0.1, 30000);
    this.controls = new OrbitControls(this.camera, dom);
    this.controls.enableDamping = true;
    this.controls.maxPolarAngle = Math.PI * 0.495;
    this.controls.minDistance = 8;
    this.controls.maxDistance = 900;

    // Regard libre (étrave, cockpit : tour complet ; abri : la tête tourne) et orbite autour du bateau (poursuite).
    let drag: { x: number; y: number } | null = null;
    dom.addEventListener('pointerdown', (e) => {
      if (!this.freeLook) return;
      drag = { x: e.clientX, y: e.clientY };
      dom.setPointerCapture(e.pointerId);
    });
    dom.addEventListener('pointermove', (e) => {
      if (drag && e.buttons === 0) drag = null; // bouton relâché hors de la fenêtre
      if (!drag || !this.freeLook) return;
      const k = this.mode === 'poursuite' ? 0.006 : (this.camera.fov / 60) * 0.005;
      const yaw = this.lookYaw - (e.clientX - drag.x) * k;
      this.lookYaw = this.mode === 'abri' ? THREE.MathUtils.clamp(yaw, -2.9, 2.9) : THREE.MathUtils.euclideanModulo(yaw + Math.PI, Math.PI * 2) - Math.PI;
      this.lookPitch = THREE.MathUtils.clamp(this.lookPitch - (e.clientY - drag.y) * k, -1.1, 1.3);
      drag = { x: e.clientX, y: e.clientY };
      this.idle = 0;
    });
    const end = () => (drag = null);
    dom.addEventListener('pointerup', end);
    dom.addEventListener('pointercancel', end);
    dom.addEventListener(
      'wheel',
      (e) => {
        if (!this.freeLook) return;
        e.preventDefault();
        if (this.mode === 'poursuite') {
          this.chaseZoom = THREE.MathUtils.clamp(this.chaseZoom * Math.exp(e.deltaY * 0.001), 0.3, 4);
          this.idle = 0;
          return;
        }
        const m = this.mode as 'cockpit' | 'abri' | 'etrave';
        this.fovs[m] = THREE.MathUtils.clamp(this.fovs[m] * Math.exp(e.deltaY * 0.001), 25, 90);
      },
      { passive: false },
    );
  }

  /** Vue embarquée à regard libre (cockpit, abri). */
  get onboard(): boolean {
    return this.mode === 'cockpit' || this.mode === 'abri';
  }

  /** Vues où l'on fait tourner le regard à la souris. */
  get freeLook(): boolean {
    return this.onboard || this.mode === 'etrave' || this.mode === 'poursuite';
  }

  /** Place la caméra tactique à une distance adaptée à la taille du bateau. */
  frame(rig: BoatRig) {
    const L = rig.model.spec.length;
    const H = rig.model.spec.mastHeight;
    this.controls.target.set(0, H * 0.3, 0);
    this.camera.position.set(L * 2.2, H * 0.9, L * 2.2);
    this.controls.update();
  }

  setMode(mode: CameraMode) {
    this.mode = mode;
    this.controls.enabled = mode === 'tactique';
    this.fresh = true;
    this.lookYaw = this.lookPitch = 0;
    this.camera.fov = mode === 'cockpit' || mode === 'abri' || mode === 'etrave' ? this.fovs[mode] : 50;
    this.camera.near = mode === 'cockpit' || mode === 'abri' ? 0.03 : 0.1;
    this.camera.up.set(0, 1, 0);
    this.camera.updateProjectionMatrix();
  }

  update(rig: BoatRig, dt: number, state?: WorldState) {
    if (this.mode === 'cockpit') return this.cockpit(rig, dt, state);
    if (this.mode === 'abri') {
      const sh = rig.model.shelter;
      if (sh) {
        const s = sh.spec;
        return this.cockpit(rig, dt, state, { eye: new THREE.Vector3(...s.eye), halfWidth: s.seatX, headMax: 0.07, yaw: 0.05, pitch: -0.14 });
      }
      return this.cockpit(rig, dt, state);
    }
    const spec = rig.model.spec;
    const L = spec.length;
    const H = spec.mastHeight;
    if (this.mode === 'tactique') {
      this.controls.update();
      return;
    }
    if (this.mode === 'poursuite') {
      const f = rig.headingFrame;
      f.updateWorldMatrix(true, false);
      // Orbite autour d'un point visé devant le mât (ramené au centre du bateau quand on passe devant).
      const yaw = Math.atan2(0.25, 2.6) + this.lookYaw;
      const dist = Math.hypot(L * 0.25, H * 0.1, L * 2.6) * this.chaseZoom;
      const elev0 = Math.asin((H * 0.1) / (dist / this.chaseZoom));
      const elevMin = Math.asin(THREE.MathUtils.clamp((2.5 - H * 0.35) / dist, -1, 0)); // reste au-dessus de l'eau
      this.lookPitch = THREE.MathUtils.clamp(this.lookPitch, elev0 - 1.4, elev0 - elevMin);
      const elev = elev0 - this.lookPitch;
      this.look.set(0, H * 0.35, -L * 0.3 * (0.5 + 0.5 * Math.cos(this.lookYaw)));
      this.tmp.set(Math.sin(yaw) * Math.cos(elev), Math.sin(elev), Math.cos(yaw) * Math.cos(elev)).multiplyScalar(dist).add(this.look);
      f.localToWorld(this.tmp);
      f.localToWorld(this.look);
      // Suivi souple du cap ; immédiat pendant qu'on fait tourner la vue.
      this.idle += dt;
      const k = dt > 0 ? 1 - Math.exp(-dt / (this.idle < 0.3 ? 0.06 : 0.6)) : 1;
      this.camera.position.lerp(this.tmp, k);
      this.camera.lookAt(this.look);
      return;
    }
    // Étrave : accrochée au bateau, regard vers l'arrière ; on peut faire le tour complet à la souris
    // (le regard reste où on le laisse).
    const b = rig.boatFrame;
    b.updateWorldMatrix(true, false);
    const eye = rig.model.anchors.deckEye;
    const dir = this.dir.set(0, H * 0.3, L * 0.4).sub(eye).normalize();
    const pitch0 = Math.asin(dir.y);
    const pitch = THREE.MathUtils.clamp(pitch0 + this.lookPitch, -1.35, 1.35);
    const yaw = Math.atan2(dir.x, dir.z) + this.lookYaw;
    dir.set(Math.sin(yaw) * Math.cos(pitch), Math.sin(pitch), Math.cos(yaw) * Math.cos(pitch));
    this.tmp.copy(eye);
    b.localToWorld(this.tmp);
    this.camera.position.copy(this.tmp);
    this.look.copy(eye).add(dir);
    b.localToWorld(this.look);
    this.camera.up.set(0, 1, 0);
    this.camera.lookAt(this.look);
  }

  private cockpit(
    rig: BoatRig,
    dt: number,
    state?: WorldState,
    seat?: { eye: THREE.Vector3; halfWidth: number; headMax: number; yaw: number; pitch: number },
  ) {
    const c = seat ?? { ...rig.model.cockpitView(), headMax: 0.22, yaw: 0.14, pitch: -0.06 };
    const fov = this.fovs[this.mode === 'abri' ? 'abri' : 'cockpit'];
    const b = rig.boatFrame;
    b.updateWorldMatrix(true, false);
    this.time += dt;

    // Assis au vent ; il change de bord pendant le virement.
    const awa = state?.derived.awa ?? 0;
    const target = awa >= 0 ? 1 : -1;
    if (c.halfWidth > 1.2) {
      // Postes de barre écartés (Ultim) : il passe directement à l'autre roue.
      if (this.side !== target) this.fresh = true;
      this.side = target;
    } else this.side += (target - this.side) * (1 - Math.exp(-dt / 1.5));
    this.tmp.copy(c.eye).setX(this.side * c.halfWidth);
    b.localToWorld(this.tmp);

    // Accélérations vues par la tête : mouvements du bateau sur les vagues + variations de vitesse.
    if (this.fresh || dt <= 0) {
      this.prevEye.copy(this.tmp);
      this.vel.set(0, 0, 0);
      this.acc.set(0, 0, 0);
      this.head.set(0, 0, 0);
      this.headVel.set(0, 0, 0);
      this.prevSog = state?.boat.sog ?? 0;
      this.fresh = false;
    } else {
      const v = this.look.copy(this.tmp).sub(this.prevEye).divideScalar(dt);
      const a = v.clone().sub(this.vel).divideScalar(dt);
      this.vel.copy(v);
      this.prevEye.copy(this.tmp);
      const sog = state?.boat.sog ?? 0;
      const fwd = new THREE.Vector3(0, 0, -1).transformDirection(rig.headingFrame.matrixWorld);
      a.addScaledVector(fwd, (((sog - this.prevSog) * KNOT) / dt) * 3);
      this.prevSog = sog;
      a.clampLength(0, 40);
      // Choc : la décélération verticale brutale d'un enfournement secoue la tête.
      const jolt = Math.max(0, a.y - this.acc.y - 6);
      this.shake = Math.min(1, this.shake + jolt * 0.02);
      this.acc.lerp(a, 1 - Math.exp(-dt / 0.08));
      // Tête = ressort amorti (ω ≈ 6 rad/s) entraîné par l'accélération : elle prend du retard.
      const w = 6;
      const f = this.acc.clone().multiplyScalar(-1).addScaledVector(this.head, -w * w).addScaledVector(this.headVel, -2 * 0.7 * w);
      this.headVel.addScaledVector(f, dt);
      this.head.addScaledVector(this.headVel, dt).clampLength(0, c.headMax);
    }
    this.shake *= Math.exp(-dt / 0.3);
    const sh = this.shake * 0.05;
    const n = (k: number) => Math.sin(this.time * 37 * k) + Math.sin(this.time * 53 * k + 1.7) * 0.6;
    this.camera.position.copy(this.tmp).add(this.head);
    this.camera.position.y += sh * n(1);

    // Regard : vers l'avant, un peu vers le centre du bateau. À l'abri, il revient doucement après 3 s sans toucher.
    this.idle += dt;
    if (this.mode === 'abri' && this.idle > 3) {
      const k = 1 - Math.exp(-dt / 1.5);
      this.lookYaw -= this.lookYaw * k;
      this.lookPitch -= this.lookPitch * k;
    }
    const yaw = this.lookYaw + this.side * c.yaw + sh * n(1.3);
    const pitch = this.lookPitch + c.pitch + sh * n(0.8);
    this.look.set(-Math.sin(yaw) * Math.cos(pitch), Math.sin(pitch), -Math.cos(yaw) * Math.cos(pitch));
    this.look.add(c.eye).setX(this.look.x + this.side * c.halfWidth);
    b.localToWorld(this.look);
    this.look.sub(this.tmp).add(this.camera.position);

    // Le marin garde en partie la tête droite : un tiers de la gîte est compensé.
    const boatUp = new THREE.Vector3(0, 1, 0).transformDirection(b.matrixWorld);
    this.camera.up.copy(boatUp).lerp(new THREE.Vector3(0, 1, 0), 0.35).normalize();
    this.camera.lookAt(this.look);
    if (Math.abs(this.camera.fov - fov) > 0.01) {
      this.camera.fov = fov;
      this.camera.updateProjectionMatrix();
    }
  }

  resize(w: number, h: number) {
    this.camera.aspect = w / h;
    this.camera.updateProjectionMatrix();
  }
}
