import * as THREE from 'three';
import type { WorldState } from '../data/types';
import type { Palette } from './environment';
import { DEG, KNOT } from '../data/geo';

/**
 * Pluie autour de la caméra : traits de pluie (gouttes étirées par le flou de mouvement) dans une
 * boîte qui suit la caméra. Tout est calculé dans le shader à partir du temps : aucune mise à jour
 * par goutte côté CPU.
 *
 * Les gouttes tombent à ~8 m/s et sont emportées par le vent réel ; comme le bateau reste à l'origine
 * de la scène, elles se déplacent par rapport à lui à la vitesse du vent apparent : la pluie arrive
 * « de face » au près, tombe presque verticalement au portant.
 */
const COUNT = 16000;
const BOX = new THREE.Vector3(70, 30, 70);

const vertex = /* glsl */ `
  attribute vec4 aSeed;   // xyz : position dans la boîte (0..1), w : rang (pour l'intensité)
  attribute float aEnd;   // 0 : tête de la goutte, 1 : queue
  uniform vec3 uBox;
  uniform vec3 uVel;      // vitesse des gouttes par rapport à la scène (m/s)
  uniform float uTime;
  uniform float uAmount;  // 0..1
  uniform float uStreak;  // longueur du trait (s de flou)
  uniform float uNear;    // pas de goutte plus près (m) : sous un abri, il ne pleut pas dedans
  varying float vAlpha;
  void main() {
    // Position monde : périodique dans une boîte centrée sur la caméra, cohérente quand la caméra bouge.
    vec3 p = aSeed.xyz * uBox + uVel * uTime * (0.85 + 0.3 * fract(aSeed.w * 17.0));
    p = mod(p - cameraPosition + uBox * 0.5, uBox) - uBox * 0.5 + cameraPosition;
    p -= uVel * uStreak * aEnd;
    vec4 mv = viewMatrix * vec4(p, 1.0);
    float d = length(mv.xyz);
    // Seules les premières gouttes (selon le rang) existent par faible pluie ; fondu près et loin.
    vAlpha = step(aSeed.w, uAmount) * smoothstep(uNear, uNear + 2.2, d) * (1.0 - smoothstep(18.0, 34.0, d)) * (1.0 - aEnd * 0.7);
    gl_Position = projectionMatrix * mv;
  }
`;

const fragment = /* glsl */ `
  uniform vec3 uColor;
  uniform float uOpacity;
  varying float vAlpha;
  void main() {
    gl_FragColor = vec4(uColor, vAlpha * uOpacity);
    #include <tonemapping_fragment>
    #include <colorspace_fragment>
  }
`;

export class Rain {
  readonly lines: THREE.LineSegments;
  private mat: THREE.ShaderMaterial;
  private t = 0;

  constructor() {
    const seeds = new Float32Array(COUNT * 2 * 4);
    const ends = new Float32Array(COUNT * 2);
    const pos = new Float32Array(COUNT * 2 * 3);
    for (let i = 0; i < COUNT; i++) {
      const s = [Math.random(), Math.random(), Math.random(), Math.random()];
      seeds.set(s, i * 8);
      seeds.set(s, i * 8 + 4);
      ends[i * 2 + 1] = 1;
    }
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.BufferAttribute(pos, 3));
    g.setAttribute('aSeed', new THREE.BufferAttribute(seeds, 4));
    g.setAttribute('aEnd', new THREE.BufferAttribute(ends, 1));
    this.mat = new THREE.ShaderMaterial({
      vertexShader: vertex,
      fragmentShader: fragment,
      transparent: true,
      depthWrite: false,
      uniforms: {
        uBox: { value: BOX },
        uVel: { value: new THREE.Vector3(0, -8, 0) },
        uTime: { value: 0 },
        uAmount: { value: 0 },
        uStreak: { value: 0.035 },
        uNear: { value: 0.8 },
        uColor: { value: new THREE.Color() },
        uOpacity: { value: 0.35 },
      },
    });
    this.lines = new THREE.LineSegments(g, this.mat);
    this.lines.frustumCulled = false;
    this.lines.renderOrder = 3;
  }

  /** @param sheltered caméra sous un abri : pas de pluie à moins de 2 m */
  update(state: WorldState, palette: Palette, dt: number, sheltered = false) {
    const u = this.mat.uniforms;
    u.uNear.value = sheltered ? 2.0 : 0.8;
    const amount = palette.rain;
    this.lines.visible = amount > 0.01;
    // Temps borné : garde la précision du shader (le motif est périodique de toute façon).
    this.t = (this.t + dt) % 3600;
    u.uTime.value = this.t;
    u.uAmount.value = amount;
    // Vent réel dans la scène (vers où il souffle) ; le bateau avance : on retranche sa vitesse.
    const to = (state.wind.twd + 180) * DEG;
    const U = state.wind.tws * KNOT;
    const h = state.boat.heading * DEG;
    const V = state.boat.sog * KNOT;
    const fall = 6 + 3 * amount; // grosses gouttes d'averse : plus rapides
    u.uVel.value.set(Math.sin(to) * U - Math.sin(h) * V, -fall, -Math.cos(to) * U + Math.cos(h) * V);
    u.uColor.value
      .copy(palette.ambient)
      .multiplyScalar(1.8)
      .add(palette.sunLight.clone().multiplyScalar(0.25))
      .add(palette.moonLight.clone().multiplyScalar(0.4));
    u.uOpacity.value = 0.22 + 0.2 * amount;
  }
}
