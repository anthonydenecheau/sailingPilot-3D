import * as THREE from 'three';
import { DropField } from './drops';

/**
 * Gouttes sur la vue embarquée (cockpit, étrave) : embruns qui passent sur le bateau, pluie.
 * Après le rendu de la scène, l'image affichée est copiée puis réfractée à travers la carte des gouttes
 * (drops.ts), dessinée en demi-résolution. Rien n'est fait tant qu'il n'y a pas d'eau sur la vue.
 */
export class LensDrops {
  readonly field = new DropField();
  private sceneTex: THREE.FramebufferTexture | null = null;
  private quad: THREE.Mesh;
  private quadScene = new THREE.Scene();
  private quadCam = new THREE.OrthographicCamera(-1, 1, 1, -1, 0, 1);
  private size = new THREE.Vector2();
  private mat: THREE.ShaderMaterial;
  private time = 0;

  constructor() {
    this.mat = new THREE.ShaderMaterial({
      uniforms: {
        tScene: { value: null },
        tDrops: { value: this.field.tex },
        uPx: { value: new THREE.Vector2() },
        uSheet: { value: 0 },
        uTime: { value: 0 },
        uReach: { value: new THREE.Vector2() },
      },
      vertexShader: /* glsl */ `
        varying vec2 vUv;
        void main() { vUv = uv; gl_Position = vec4(position.xy, 0.0, 1.0); }`,
      fragmentShader: /* glsl */ `
        uniform sampler2D tScene, tDrops;
        uniform vec2 uPx;     // taille d'un pixel de l'écran (uv)
        uniform vec2 uReach;  // décalage maximal de réfraction (uv) pour une goutte de rayon RMAX
        uniform float uSheet, uTime;
        varying vec2 vUv;

        float hash(vec2 p) { return fract(sin(dot(p, vec2(41.3, 289.1))) * 43758.5); }
        float noise(vec2 p) {
          vec2 i = floor(p), f = fract(p);
          f = f * f * (3.0 - 2.0 * f);
          return mix(mix(hash(i), hash(i + vec2(1, 0)), f.x), mix(hash(i + vec2(0, 1)), hash(i + vec2(1, 1)), f.x), f.y);
        }
        vec3 blurred(vec2 uv, float r) {
          vec3 c = texture2D(tScene, uv).rgb * 0.4;
          c += texture2D(tScene, uv + vec2(r, 0.0) * uPx).rgb * 0.15;
          c += texture2D(tScene, uv - vec2(r, 0.0) * uPx).rgb * 0.15;
          c += texture2D(tScene, uv + vec2(0.0, r) * uPx).rgb * 0.15;
          c += texture2D(tScene, uv - vec2(0.0, r) * uPx).rgb * 0.15;
          return c;
        }
        void main() {
          // La carte est dessinée y vers le bas (canvas) : on la lit retournée.
          vec4 d = texture2D(tDrops, vec2(vUv.x, 1.0 - vUv.y));
          // Prémultiplié : rg = (0,5 + 0,5 n) a  →  n a = 2 rg - a. Normale × (rayon / RMAX).
          float a = d.a;
          vec2 na = (d.rg * 2.0 - a) * vec2(1.0, -1.0);
          vec2 n = na / max(a, 0.3);

          // Voile d'eau : l'image ondule en descendant, un peu laiteuse.
          vec2 uv = vUv;
          if (uSheet > 0.001) {
            vec2 q = vUv * vec2(6.0, 3.0) + vec2(0.0, uTime * 0.7);
            vec2 w = vec2(noise(q) - 0.5, noise(q + 7.3) - 0.5);
            uv += w * 0.018 * uSheet;
          }
          vec3 base = uSheet > 0.001 ? blurred(uv, 2.0 * uSheet) : texture2D(tScene, uv).rgb;
          base = mix(base, vec3(0.85, 0.9, 0.93), 0.08 * uSheet);
          if (a < 0.003) { gl_FragColor = vec4(base, 1.0); return; }

          // Goutte = lentille : on va chercher l'image de l'autre côté du centre (image inversée, réduite).
          vec2 ruv = uv - na / max(a, 0.05) * uReach * smoothstep(0.0, 0.5, a);
          vec3 refr = blurred(clamp(ruv, 0.0, 1.0), 1.5);
          // Normale 3D pour le reflet et le bord sombre.
          float len = length(n);
          vec3 n3 = normalize(vec3(n * 2.2, 1.0 - min(len * 1.6, 0.95)));
          float rim = smoothstep(0.35, 0.95, 1.0 - n3.z);
          // Bord sombre surtout sur les gouttes assez grosses (len grand) ; les gouttelettes restent claires.
          rim *= smoothstep(0.02, 0.12, len);
          vec3 col = refr * (1.0 - 0.45 * rim) + vec3(0.04, 0.05, 0.06) * rim;
          float spec = pow(max(dot(n3, normalize(vec3(-0.45, 0.55, 0.7))), 0.0), 50.0);
          col += vec3(1.0, 0.98, 0.94) * spec * 0.9;
          // L'eau diffuse un peu la lumière : les gouttelettes se devinent comme un léger givre.
          col += (vec3(0.88, 0.92, 0.95) - col) * 0.07;
          gl_FragColor = vec4(mix(base, col, a), 1.0);
        }`,
      depthTest: false,
      depthWrite: false,
    });
    this.quad = new THREE.Mesh(new THREE.PlaneGeometry(2, 2), this.mat);
    this.quad.frustumCulled = false;
    this.quadScene.add(this.quad);
  }

  get wet(): boolean {
    return this.field.wet;
  }

  /**
   * @param active vue embarquée (cockpit, étrave)
   * @param spray gouttes d'embruns autour de la caméra
   * @param rain pluie (0 … 1)
   * @param fall direction de chute des gouttes à l'écran (x, y vers le bas), selon la gîte de la caméra
   */
  update(renderer: THREE.WebGLRenderer, dt: number, active: boolean, spray: number, rain: number, fall = { x: 0, y: 1 }) {
    if (!active) {
      if (this.field.wet) this.field.clear();
      return;
    }
    this.time += dt;
    renderer.getSize(this.size);
    const h = Math.max(2, Math.round(this.size.y / 2));
    this.field.resize(Math.max(2, Math.round(this.size.x / 2)), h, h / 540);
    this.field.feed(dt, spray, rain);
    this.field.step(dt, fall);
  }

  /** Après le rendu de la scène : réfraction de l'image à travers les gouttes. */
  render(renderer: THREE.WebGLRenderer) {
    if (!this.wet) return;
    renderer.getDrawingBufferSize(this.size);
    const W = this.size.x;
    const H = this.size.y;
    if (!this.sceneTex || this.sceneTex.image.width !== W || this.sceneTex.image.height !== H) {
      this.sceneTex?.dispose();
      this.sceneTex = new THREE.FramebufferTexture(W, H);
      this.sceneTex.minFilter = this.sceneTex.magFilter = THREE.LinearFilter;
    }
    renderer.copyFramebufferToTexture(this.sceneTex);
    const u = this.mat.uniforms;
    u.tScene.value = this.sceneTex;
    u.uPx.value.set(1 / W, 1 / H);
    // Décalage maximal : 2,2 rayons, exprimé en uv de la carte.
    const f = this.field;
    u.uReach.value.set((f.rmax * 2.2) / f.canvas.width, (f.rmax * 2.2) / f.canvas.height);
    u.uSheet.value = f.sheet;
    u.uTime.value = this.time;
    const auto = renderer.autoClear;
    const tm = renderer.toneMapping;
    renderer.autoClear = false;
    renderer.toneMapping = THREE.NoToneMapping;
    renderer.render(this.quadScene, this.quadCam);
    renderer.autoClear = auto;
    renderer.toneMapping = tm;
  }
}
