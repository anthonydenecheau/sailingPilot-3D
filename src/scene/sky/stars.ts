import * as THREE from 'three';
import type { StarCatalogue } from '../../astro/stars';

/**
 * Étoiles du catalogue (points), tracé des constellations choisies (traits continus) et leur nom.
 * Tout est à l'infini : placé par direction autour de la caméra, derrière la mer et le bateau.
 * Les nuages masquent les étoiles (transmittance du ciel stabilisé, `tSky`), pas les tracés, qui sont une aide.
 */

/** Direction J2000 → écran. Profondeur au fond, pour que la mer et le bateau passent devant. */
const PROJECT = /* glsl */ `
  uniform mat3 uEq;    // équatorial J2000 → scène
  uniform vec2 uRes;   // taille de l'image (px)
  vec4 toClip(vec3 d) {
    vec4 p = projectionMatrix * vec4(mat3(viewMatrix) * d, 1.0);
    return p;
  }
  vec4 atBack(vec4 p) { return vec4(p.xy, p.w * 0.999999, p.w); }
`;

const starVertex = /* glsl */ `
  ${PROJECT}
  uniform sampler2D tSky;
  uniform float uLimit, uTime, uMoonRadius;
  uniform vec3 uMoonDir;
  attribute float aMag;
  attribute vec3 aColor;
  varying vec4 vColor;
  varying float vSize;
  void main() {
    vec3 d = uEq * position;
    vec4 p = toClip(d * 1000.0);
    gl_Position = atBack(p);
    // Près de l'horizon, la lumière traverse plus d'air : les étoiles pâlissent et scintillent davantage.
    float s = max(d.y, 0.0);
    float air = 1.0 / (s + 0.025 * exp(-11.0 * s));
    float m = aMag + 0.18 * (air - 1.0);
    float a = clamp(1.0 - (m - 1.8) * 0.19, 0.14, 1.0) * smoothstep(0.0, 1.0, uLimit - m);
    vec2 uv = p.xy / max(p.w, 1e-6) * 0.5 + 0.5;
    a *= p.w > 0.0 ? textureLod(tSky, clamp(uv, 0.0, 1.0), 0.0).a : 0.0;
    float phase = position.x * 917.0 + position.y * 613.0;
    a *= 1.0 - min(0.4, 0.03 * air) * (0.5 + 0.5 * sin(uTime * (7.0 + 4.0 * sin(phase)) + phase));
    if (d.y < 0.0 || distance(d, uMoonDir) < uMoonRadius) a = 0.0; // sous l'horizon, ou derrière la lune
    vSize = (1.5 + 0.62 * max(0.0, 3.2 - m)) * max(1.0, uRes.y / 900.0);
    gl_PointSize = a > 0.002 ? vSize * 2.0 + 1.0 : 0.0;
    if (a <= 0.002) gl_Position = vec4(2.0, 2.0, 2.0, 1.0);
    vColor = vec4(aColor, a);
  }
`;
const starFragment = /* glsl */ `
  varying vec4 vColor;
  varying float vSize;
  void main() {
    float r = length(gl_PointCoord - 0.5) * (vSize * 2.0 + 1.0) / vSize;
    float g = exp(-r * r * 3.0);
    gl_FragColor = vec4(mix(vColor.rgb, vec3(1.0), g * 0.5), vColor.a * g * 1.25);
  }
`;

const lineVertex = /* glsl */ `
  ${PROJECT}
  attribute vec3 aOther;  // autre bout du trait
  attribute vec2 aSide;   // x : côté (±1), y : sens du trait (±1)
  varying float vSide, vUp;
  uniform float uWidth;
  void main() {
    vec3 da = uEq * position;
    vec3 db = uEq * aOther;
    vec4 a = toClip(da);
    vec4 b = toClip(db);
    // Bout derrière la caméra : ramené juste devant elle.
    const float E = 0.02;
    if (a.w < E && b.w < E) { gl_Position = vec4(2.0, 2.0, 2.0, 1.0); return; }
    vUp = da.y;
    if (a.w < E) { float k = (E - a.w) / (b.w - a.w); a = mix(a, b, k); vUp = mix(da.y, db.y, k); }
    else if (b.w < E) b = mix(b, a, (E - b.w) / (a.w - b.w));
    vec2 t = normalize((b.xy / b.w - a.xy / a.w) * uRes + 1e-5) * aSide.y;
    float w = uWidth * 0.5 + 2.5;
    a.xy += vec2(-t.y, t.x) * aSide.x * w * 2.0 / uRes * a.w;
    vSide = aSide.x * w;
    gl_Position = atBack(a);
  }
`;
const lineFragment = /* glsl */ `
  uniform vec3 uInk, uHalo;
  uniform float uAlpha, uWidth;
  varying float vSide, vUp;
  void main() {
    // Trait, bordé d'un liseré sombre léger : lisible sur le bleu du ciel comme sur un nuage blanc.
    float core = clamp(uWidth * 0.5 + 0.5 - abs(vSide), 0.0, 1.0);
    float halo = 0.4 * clamp((uWidth * 0.5 + 2.5 - abs(vSide)) * 0.5, 0.0, 1.0);
    float a = uAlpha * max(core, halo) * smoothstep(0.0, 0.03, vUp);
    if (a < 0.004) discard;
    gl_FragColor = vec4(mix(uHalo, uInk, core), a);
  }
`;

const labelVertex = /* glsl */ `
  ${PROJECT}
  uniform vec3 uCenter;
  uniform vec2 uSize;
  varying vec2 vUv;
  varying float vUp;
  void main() {
    vec3 d = uEq * uCenter;
    vec4 p = toClip(d);
    vUv = uv;
    vUp = d.y;
    p.xy += position.xy * uSize * 2.0 / uRes * p.w;
    gl_Position = p.w > 0.0 ? atBack(p) : vec4(2.0, 2.0, 2.0, 1.0);
  }
`;
const labelFragment = /* glsl */ `
  uniform sampler2D tText;
  uniform vec3 uInk, uHalo;
  uniform float uAlpha;
  varying vec2 vUv;
  varying float vUp;
  void main() {
    vec4 t = texture2D(tText, vUv); // rouge : lettre (1) ou liseré (0)
    float a = t.a * min(1.0, uAlpha * 1.2) * smoothstep(0.0, 0.03, vUp);
    if (a < 0.004) discard;
    gl_FragColor = vec4(mix(uHalo, mix(uInk, vec3(1.0), 0.25), t.r), a);
  }
`;

const INK_NIGHT = new THREE.Color(0.5, 0.74, 1);
const INK_DAY = new THREE.Color(1, 1, 1);
const HALO = new THREE.Color(0.02, 0.05, 0.13);

/** Couleur d'une étoile d'après son indice B-V (valeurs affichées, pas linéaires). */
function starColor(bv: number): [number, number, number] {
  const K: [number, [number, number, number]][] = [
    [-0.3, [0.66, 0.78, 1]], [0, [0.82, 0.89, 1]], [0.4, [1, 0.98, 0.95]], [0.8, [1, 0.91, 0.75]], [1.4, [1, 0.77, 0.54]], [2, [1, 0.62, 0.38]],
  ];
  if (bv <= K[0][0]) return K[0][1];
  for (let i = 1; i < K.length; i++) {
    const [x1, c1] = K[i];
    const [x0, c0] = K[i - 1];
    if (bv <= x1) return c0.map((v, k) => v + ((c1[k] - v) * (bv - x0)) / (x1 - x0)) as [number, number, number];
  }
  return K[K.length - 1][1];
}

export class Stars {
  readonly root = new THREE.Group();
  private cat: StarCatalogue | null = null;
  private shared = {
    uEq: { value: new THREE.Matrix3() },
    uRes: { value: new THREE.Vector2(1, 1) },
    uInk: { value: new THREE.Color() },
    uHalo: { value: HALO },
    uAlpha: { value: 0.75 },
  };
  private starMat: THREE.ShaderMaterial;
  private lineMat: THREE.ShaderMaterial;
  private lines: THREE.Mesh;
  private labels = new Map<string, THREE.Mesh<THREE.PlaneGeometry, THREE.ShaderMaterial>>();
  private labelGeo = new THREE.PlaneGeometry(1, 1);
  private chosen: string[] = [];

  /** @param tSky ciel stabilisé (alpha = part de la lumière qui traverse les nuages) */
  constructor(tSky: THREE.IUniform, uMoonDir: THREE.IUniform, uMoonRadius: THREE.IUniform, uTime: THREE.IUniform) {
    const base = { transparent: true, depthWrite: false };
    this.starMat = new THREE.ShaderMaterial({
      ...base,
      vertexShader: starVertex,
      fragmentShader: starFragment,
      blending: THREE.AdditiveBlending,
      uniforms: { ...this.shared, tSky, uMoonDir, uMoonRadius, uTime, uLimit: { value: -10 } },
    });
    this.lineMat = new THREE.ShaderMaterial({
      ...base,
      vertexShader: lineVertex,
      fragmentShader: lineFragment,
      side: THREE.DoubleSide,
      uniforms: { ...this.shared, uWidth: { value: 1.5 } },
    });
    this.lines = new THREE.Mesh(new THREE.BufferGeometry(), this.lineMat);
    this.lines.frustumCulled = false;
    this.lines.renderOrder = -2;
    this.lines.visible = false;
    this.root.add(this.lines);
  }

  setCatalogue(cat: StarCatalogue) {
    this.cat = cat;
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.BufferAttribute(cat.dirs, 3));
    g.setAttribute('aMag', new THREE.BufferAttribute(cat.mag, 1));
    g.setAttribute('aColor', new THREE.BufferAttribute(new Float32Array([...cat.bv].flatMap(starColor)), 3));
    const pts = new THREE.Points(g, this.starMat);
    pts.frustumCulled = false;
    pts.renderOrder = -2;
    this.root.add(pts);
    this.select(this.chosen);
  }

  /** Constellations à tracer (codes : UMa, Cas…). */
  select(ids: string[]) {
    this.chosen = ids;
    const cat = this.cat;
    if (!cat) return;
    const list = cat.constellations.filter((c) => ids.includes(c.id));
    const pos: number[] = [];
    const other: number[] = [];
    const side: number[] = [];
    const index: number[] = [];
    const dir = (i: number) => [cat.dirs[i * 3], cat.dirs[i * 3 + 1], cat.dirs[i * 3 + 2]];
    for (const c of list) {
      for (let k = 0; k < c.traits.length; k += 2) {
        const a = dir(c.traits[k]);
        const b = dir(c.traits[k + 1]);
        const n = pos.length / 3;
        pos.push(...a, ...a, ...b, ...b);
        other.push(...b, ...b, ...a, ...a);
        side.push(-1, 1, 1, 1, -1, -1, 1, -1);
        index.push(n, n + 1, n + 2, n + 2, n + 1, n + 3);
      }
    }
    this.lines.geometry.dispose();
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
    g.setAttribute('aOther', new THREE.Float32BufferAttribute(other, 3));
    g.setAttribute('aSide', new THREE.Float32BufferAttribute(side, 2));
    g.setIndex(index);
    this.lines.geometry = g;
    this.lines.visible = list.length > 0;
    for (const [id, m] of this.labels) m.visible = ids.includes(id);
    for (const c of list) if (!this.labels.has(c.id)) this.labels.set(c.id, this.label(c.nom, c.center));
  }

  private label(text: string, center: [number, number, number]) {
    const cv = document.createElement('canvas');
    const font = '500 30px system-ui, sans-serif';
    const ctx = cv.getContext('2d')!;
    ctx.font = font;
    cv.width = Math.ceil(ctx.measureText(text).width) + 12;
    cv.height = 42;
    ctx.font = font;
    ctx.textBaseline = 'middle';
    ctx.lineJoin = 'round';
    ctx.lineWidth = 8;
    ctx.strokeStyle = '#000';
    ctx.strokeText(text, 6, 22);
    ctx.fillStyle = '#f00';
    ctx.fillText(text, 6, 22);
    const tex = new THREE.CanvasTexture(cv);
    const mat = new THREE.ShaderMaterial({
      transparent: true,
      depthWrite: false,
      vertexShader: labelVertex,
      fragmentShader: labelFragment,
      uniforms: { ...this.shared, tText: { value: tex }, uCenter: { value: new THREE.Vector3(...center) }, uSize: { value: new THREE.Vector2() } },
    });
    const m = new THREE.Mesh(this.labelGeo, mat);
    m.userData.px = [cv.width, cv.height];
    m.frustumCulled = false;
    m.renderOrder = -2;
    this.root.add(m);
    return m;
  }

  /**
   * @param eq orientation du ciel (equatorialToScene)
   * @param limit magnitude la plus faible visible
   * @param daylight 0 (nuit) à 1 (jour) : encre bleutée la nuit, blanche le jour
   */
  update(eq: number[], limit: number, daylight: number) {
    this.shared.uEq.value.set(...(eq as [number, number, number, number, number, number, number, number, number]));
    this.starMat.uniforms.uLimit.value = limit;
    const day = THREE.MathUtils.smoothstep(daylight, 0.55, 0.75);
    this.shared.uInk.value.copy(INK_NIGHT).lerp(INK_DAY, day);
  }

  /** @param ratio pixels de l'image par pixel logique de l'écran */
  setResolution(w: number, h: number, ratio: number) {
    this.shared.uRes.value.set(w, h);
    this.lineMat.uniforms.uWidth.value = Math.max(1.2, 1.6 * ratio);
    for (const m of this.labels.values()) m.material.uniforms.uSize.value.set(m.userData.px[0], m.userData.px[1]).multiplyScalar(0.5 * ratio);
  }
}
