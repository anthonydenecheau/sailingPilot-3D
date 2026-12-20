import * as THREE from 'three';
import type { WorldState } from '../data/types';
import type { BoatModel } from './boat';
import type { WaveField } from './waves';

/**
 * Pose le bateau sur la mer : cap, gîte (donnée ou estimée), tangage/roulis/pilonnement
 * lus sur les vagues à l'étrave, à la poupe et sur les côtés, avec de l'inertie.
 * Le bateau reste à l'origine de la scène ; c'est la mer qui défile.
 */
export class BoatRig {
  readonly root = new THREE.Group();
  private yaw = new THREE.Group();
  private motion = new THREE.Group();
  private pitch = 0;
  private roll = 0;
  private heave = 0;
  private lift = 0;
  private heel = 0;

  constructor(public model: BoatModel) {
    this.root.add(this.yaw);
    this.yaw.add(this.motion);
    this.motion.add(model.object);
    this.motion.rotation.order = 'XZY';
  }

  setModel(model: BoatModel) {
    this.motion.remove(this.model.object);
    this.model.dispose();
    this.model = model;
    this.motion.add(model.object);
  }

  /** Matrice monde du repère bateau, pour y accrocher caméras et effets. */
  get boatFrame(): THREE.Object3D {
    return this.model.object;
  }

  /** Repère bateau sans gîte ni tangage (cap seul), utile aux caméras stables. */
  get headingFrame(): THREE.Object3D {
    return this.yaw;
  }

  /** @param pressure vent local : -1 (molle) … +1 (rafale) ; le bateau gîte davantage dans la rafale. */
  update(state: WorldState, waves: WaveField, t: number, dt: number, pressure = 0) {
    const spec = this.model.spec;
    const h = THREE.MathUtils.degToRad(state.boat.heading);
    this.yaw.rotation.y = -h;

    // Points de mesure dans le repère scène.
    const half = spec.length * 0.4;
    const side = spec.hull === 'tri' ? spec.beam * 0.45 : spec.beam * 0.4;
    const fx = Math.sin(h);
    const fz = -Math.cos(h);
    const rx = Math.cos(h);
    const rz = Math.sin(h);
    const sBow = waves.sample(fx * half, fz * half, t).h;
    const sStern = waves.sample(-fx * half, -fz * half, t).h;
    const sStb = waves.sample(rx * side, rz * side, t).h;
    const sPort = waves.sample(-rx * side, -rz * side, t).h;

    const k = 1 - Math.exp(-dt / (0.35 + spec.length / 60));
    const targetPitch = Math.atan2(sBow - sStern, 2 * half);
    const targetRoll = Math.atan2(sStb - sPort, 2 * side);
    this.pitch += (targetPitch - this.pitch) * k;
    this.roll += (targetRoll - this.roll) * k;
    this.heave += ((sBow + sStern + sStb + sPort) / 4 - this.heave) * k;

    // Gîte (positif = tribord dans l'eau) + bateau qui sort de l'eau sur ses foils.
    const max = spec.maxHeel * 1.15;
    const heelTarget = THREE.MathUtils.clamp(state.derived.heel * (1 + 0.3 * pressure), -max, max);
    this.heel += (heelTarget - this.heel) * (1 - Math.exp(-dt / 1.2));
    const foilLift = state.derived.foiling ? (spec.hull === 'tri' ? spec.length * 0.04 : spec.length * 0.015) : 0;
    this.lift += (foilLift - this.lift) * (1 - Math.exp(-dt / 3));

    const heelRad = THREE.MathUtils.degToRad(this.heel) + this.roll;
    // Rotation autour du flotteur sous le vent pour les trimarans.
    const pivot = this.model.heelPivotX(this.heel);
    this.motion.rotation.x = this.pitch;
    this.motion.rotation.z = -heelRad;
    const c = Math.cos(-heelRad);
    const s = Math.sin(-heelRad);
    this.motion.position.set(pivot - (pivot * c), this.heave + this.lift - pivot * s, 0);
  }
}
