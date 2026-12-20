import * as THREE from 'three';
import type { WaveField } from './waves';
import type { Palette } from './environment';
import { WAKE_MAP_SIZE, type Wake } from './wake';
import { CASCADES } from './ocean/spectrum';
import { SHADOW_SIZE } from './sky/sky';
import { GUST_HALF } from './gusts';
import type { HullVolume } from './hull-volume';

/**
 * Surface de la mer, déformée par l'océan FFT (3 cascades) et par le sillage.
 *
 * Shading : réflexion du ciel (Fresnel), reflets spéculaires du soleil et de la lune dont
 * la rugosité augmente avec la distance, transparence des crêtes à contre-jour
 * (« subsurface scattering »), écume de déferlement (jacobien de la FFT) texturée par un bruit
 * attaché à la mer, écume et eau aérée du sillage, brume d'horizon.
 */
const RADIUS = 6000;
const SEGMENTS = 640;
/** Marge (m) autour de la coque : les vagues déplacent l'eau à l'horizontale. */
const DRIFT = 5;

/**
 * Grille dense près du bateau (~0,5 m), de plus en plus lâche vers l'horizon.
 * Moins de segments : la zone fine autour du bateau rétrécit (≈ segments / 4 m de rayon).
 */
function buildGeometry(segments = SEGMENTS): THREE.BufferGeometry {
  const g = new THREE.PlaneGeometry(2, 2, segments, segments);
  g.rotateX(-Math.PI / 2);
  const pos = g.attributes.position as THREE.BufferAttribute;
  const c1 = 0.5 / (2 / segments);
  const f = (u: number) => Math.sign(u) * (c1 * Math.abs(u) + (RADIUS - c1) * u ** 4);
  for (let i = 0; i < pos.count; i++) pos.setXYZ(i, f(pos.getX(i)), 0, f(pos.getZ(i)));
  g.computeBoundingSphere();
  split(g, 0);
  return g;
}

/**
 * Deux groupes : l'eau à moins de `radius` mètres du bateau (matériau 1, qui s'efface dans la coque) et le reste
 * (matériau 0). Le `discard` ralentit tout ce qu'il touche : on le réserve aux quelques mailles où il sert.
 */
function split(g: THREE.BufferGeometry, radius: number) {
  const pos = g.attributes.position;
  const attr = g.index!;
  const index = attr.array;
  const near: number[] = [];
  const far = new Uint32Array(index.length);
  let n = 0;
  for (let t = 0; t < index.length; t += 3) {
    const v = index[t];
    if (Math.hypot(pos.getX(v), pos.getZ(v)) < radius) near.push(index[t], index[t + 1], index[t + 2]);
    else {
      far[n++] = index[t];
      far[n++] = index[t + 1];
      far[n++] = index[t + 2];
    }
  }
  far.set(near, n);
  index.set(far);
  attr.needsUpdate = true;
  g.clearGroups();
  g.addGroup(0, n, 0);
  if (near.length) g.addGroup(n, near.length, 1);
}

const common = /* glsl */ `
  uniform sampler2D uDisp0; uniform sampler2D uDisp1; uniform sampler2D uDisp2;
  uniform sampler2D uDeriv0; uniform sampler2D uDeriv1; uniform sampler2D uDeriv2;
  uniform vec3 uSize;
  uniform vec2 uOff0; uniform vec2 uOff1; uniform vec2 uOff2;
  uniform sampler2D uWake;
  uniform float uWakeSize;
  uniform vec2 uWindDir;   // direction vers laquelle souffle le vent (x, z scène)
  uniform float uLean;     // inclinaison des crêtes sous le vent (m par m de hauteur)
  vec2 wakeUV(vec2 xz) { return vec2(xz.x / uWakeSize + 0.5, -xz.y / uWakeSize + 0.5); }
  bool inWake(vec2 uv) { return all(greaterThan(uv, vec2(0.001))) && all(lessThan(uv, vec2(0.999))); }
`;

const vertex = /* glsl */ `
  ${common}
  varying vec3 vWorld;
  varying vec2 vFlat;
  varying float vHeight;
  varying float vDist;

  void main() {
    vec3 p = (modelMatrix * vec4(position, 1.0)).xyz;
    vec2 xz = p.xz;
    float dist = length(xz - cameraPosition.xz);
    float f1 = 1.0 - smoothstep(400.0, 1200.0, dist);
    float f2 = 1.0 - smoothstep(60.0, 200.0, dist);
    float f0 = 1.0 - 0.8 * smoothstep(2500.0, 5500.0, dist);
    vec3 d = textureLod(uDisp0, (xz + uOff0) / uSize.x, 0.0).xyz * f0;
    d += textureLod(uDisp1, (xz + uOff1) / uSize.y, 0.0).xyz * f1;
    d += textureLod(uDisp2, (xz + uOff2) / uSize.z, 0.0).xyz * f2;
    // Crêtes qui se penchent sous le vent : seule la partie haute de la vague est poussée,
    // la face avant se creuse et la vague « roule ».
    float crestH = max(d.y, 0.0);
    d.xz += uWindDir * uLean * crestH * crestH / (crestH + 0.5);
    vec2 wuv = wakeUV(xz);
    if (inWake(wuv)) d.y += textureLod(uWake, wuv, 0.0).g;
    p += d;
    vWorld = p;
    vFlat = xz;
    vHeight = d.y;
    vDist = dist;
    gl_Position = projectionMatrix * viewMatrix * vec4(p, 1.0);
  }
`;

const fragment = /* glsl */ `
  uniform sampler2D uHullMap; // intérieur des coques (bas, haut), voir hull-volume.ts
  uniform mat4 uHullInv;      // scène → repère bateau
  uniform vec4 uHullRect;     // coin et taille de la carte (taille nulle : pas de carte)
  uniform sampler2D uCloudShadow; // ombre des nuages vue du dessus, centrée sur le bateau
  ${common}
  uniform float uTime;
  uniform vec3 uSunDir;
  uniform vec3 uSunColor;
  uniform vec3 uMoonDir;
  uniform vec3 uMoonColor;
  uniform vec3 uZenith;
  uniform vec3 uHorizon;
  uniform samplerCube uSkyEnv; // ciel rendu en cubemap (atmosphère + nuages)
  uniform vec3 uDeep;
  uniform vec3 uShallow;
  uniform vec3 uAmbient;
  uniform float uFogDist;
  uniform float uHs;
  uniform float uDebugWake;
  uniform vec2 uSeaOffset; // décalage de la mer modulo 256 m (bruit périodique)
  uniform float uStreak;   // traînées d'écume (gros temps)
  uniform float uRain;     // pluie au bateau, 0..1 : impacts et ronds dans l'eau
  uniform sampler2D uGust; // risées (R : -1 molle … +1 rafale), 6 km autour du bateau
  uniform float uGustAmp;  // contraste visuel des risées (0..1)
  uniform vec3 uWakeGlow;  // lueur du sillage la nuit (bioluminescence), déjà pondérée par la nuit
  uniform vec2 uStreakOff; // décalage de la mer dans le repère du vent (modulo la période du motif)
  varying vec3 vWorld;
  varying vec2 vFlat;
  varying float vHeight;
  varying float vDist;

  float hash2(vec2 p) { return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453); }
  float tnoise(vec2 p, float period) {
    vec2 i = floor(p);
    vec2 f = fract(p);
    vec2 u = f * f * (3.0 - 2.0 * f);
    float a = hash2(mod(i, period));
    float b = hash2(mod(i + vec2(1.0, 0.0), period));
    float c = hash2(mod(i + vec2(0.0, 1.0), period));
    float d = hash2(mod(i + vec2(1.0, 1.0), period));
    return mix(mix(a, b, u.x), mix(c, d, u.x), u.y);
  }
  // Texture d'écume : fbm déformé, périodique sur 256 m (reste collée à la mer).
  float foamPattern(vec2 sea, float t) {
    vec2 q = sea + vec2(tnoise(sea * 0.25, 64.0), tnoise(sea * 0.25 + 17.0, 64.0)) * 3.0;
    float n = 0.0;
    n += tnoise(q * 0.5 + t * 0.05, 128.0) * 0.5;
    n += tnoise(q * 1.0 - t * 0.08, 256.0) * 0.25;
    n += tnoise(q * 2.0 + t * 0.11, 512.0) * 0.15;
    n += tnoise(q * 4.0, 1024.0) * 0.1;
    return n;
  }

  void main() {
    // Pas d'eau à l'intérieur de la coque : le bateau est creux.
    #ifdef HULL
    if (uHullRect.z > 0.0) {
      vec3 hp = (uHullInv * vec4(vWorld, 1.0)).xyz;
      vec2 huv = (hp.xz - uHullRect.xy) / uHullRect.zw;
      if (all(greaterThan(huv, vec2(0.0))) && all(lessThan(huv, vec2(1.0)))) {
        vec2 span = textureLod(uHullMap, huv, 0.0).rg;
        if (hp.y > span.x && hp.y < span.y) discard;
      }
    }
    #endif
    vec3 V = normalize(cameraPosition - vWorld);
    vec2 sea = vFlat + uSeaOffset;

    // Pentes et écume des 3 cascades (mipmaps : filtrage automatique au loin).
    vec4 d0 = texture2D(uDeriv0, (vFlat + uOff0) / uSize.x);
    vec4 d1 = texture2D(uDeriv1, (vFlat + uOff1) / uSize.y);
    vec4 d2 = texture2D(uDeriv2, (vFlat + uOff2) / uSize.z);
    float far2 = 1.0 - smoothstep(150.0, 600.0, vDist);
    vec2 slope = d0.xy + d1.xy + d2.xy * far2;
    float breaking = max(max(d0.z, d1.z * 0.9), d2.z * 0.6 * far2);

    // Sillage.
    vec2 wuv = wakeUV(vFlat);
    float wakeFoam = 0.0;
    float wakeH = 0.0;
    if (inWake(wuv)) {
      float edge = smoothstep(0.0, 0.08, min(min(wuv.x, wuv.y), min(1.0 - wuv.x, 1.0 - wuv.y)));
      vec4 w = texture2D(uWake, wuv);
      float px = 1.0 / 1024.0;
      float gx = texture2D(uWake, wuv + vec2(px, 0.0)).g - texture2D(uWake, wuv - vec2(px, 0.0)).g;
      float gz = texture2D(uWake, wuv - vec2(0.0, px)).g - texture2D(uWake, wuv + vec2(0.0, px)).g;
      slope += vec2(gx, gz) / (2.0 * px * uWakeSize) * edge * 2.5;
      wakeFoam = w.r * edge;
      wakeH = w.g * edge;
    }
    if (uDebugWake > 1.5) {
      vec2 gUv0 = vFlat / ${(2 * GUST_HALF).toFixed(1)} + 0.5;
      float g0 = texture2D(uGust, gUv0).r;
      gl_FragColor = vec4(max(g0, 0.0), 0.2, max(-g0, 0.0), 1.0);
      return;
    }
    if (uDebugWake > 0.5) {
      gl_FragColor = vec4(max(wakeH, 0.0) * 3.0, wakeFoam, -min(wakeH, 0.0) * 3.0, 1.0);
      return;
    }

    // Pluie : chaque goutte fait un rond qui s'élargit, et une petite gerbe blanche à l'impact.
    float splash = 0.0;
    if (uRain > 0.01 && vDist < 70.0) {
      float near = 1.0 - smoothstep(25.0, 70.0, vDist);
      for (int k = 0; k < 2; k++) {
        float sc = k == 0 ? 2.2 : 3.7;
        vec2 gp = sea * sc + float(k) * 17.3;
        vec2 c = floor(gp);
        vec2 f = fract(gp) - 0.5;
        float h = hash2(c);
        if (h > uRain) continue;
        vec2 o = vec2(hash2(c + 3.1), hash2(c + 7.7)) - 0.5;
        vec2 dv = f - o * 0.5;
        float r = length(dv);
        float ph = fract(uTime * (0.9 + 0.6 * h) + h * 13.0);
        float ring = exp(-pow((r - ph * 0.45) / 0.035, 2.0)) * (1.0 - ph);
        slope += dv / max(r, 1e-3) * ring * 0.35 * near;
        splash = max(splash, smoothstep(0.05, 0.0, r) * smoothstep(0.15, 0.0, ph) * near);
      }
    }
    // Risées : dans une rafale, la mer se couvre de vaguelettes (surface hérissée, plus sombre, reflets
    // flous) ; dans une molle elle redevient lisse. Texture interne irrégulière (« pattes de chat »).
    vec2 gUv = vFlat / ${(2 * GUST_HALF).toFixed(1)} + 0.5;
    float gEdge = 1.0 - smoothstep(0.4, 0.5, max(abs(gUv.x - 0.5), abs(gUv.y - 0.5)));
    float g = texture2D(uGust, gUv).r * gEdge;
    float cat = 0.6 + 0.8 * tnoise(sea * 0.07, 17.92);
    float gp = clamp(g, 0.0, 1.3) * uGustAmp * cat;
    float gl = clamp(-g, 0.0, 1.0) * uGustAmp;
    float nearG = 1.0 - smoothstep(40.0, 160.0, vDist);
    if (gp > 0.01 && nearG > 0.0) {
      vec2 rp = sea * 1.5;
      float n0 = tnoise(rp, 384.0);
      vec2 gr = vec2(tnoise(rp + vec2(0.25, 0.0), 384.0) - n0, tnoise(rp + vec2(0.0, 0.25), 384.0) - n0) * 4.0;
      slope += gr * 0.06 * gp * nearG;
    }
    slope += d2.xy * far2 * (0.8 * gp - 0.5 * gl) - d1.xy * 0.3 * gl;
    vec3 N = normalize(vec3(-slope.x, 1.0, -slope.y));
    float NdV = max(dot(N, V), 0.0);
    float fres = 0.02 + 0.98 * pow(1.0 - NdV, 5.0);
    fres *= 1.0 - 0.7 * min(gp, 1.0) + 0.3 * gl;
    vec3 R = reflect(-V, N);
    R.y = abs(R.y);
    // Reflet du vrai ciel ; plus flou au loin (micro-vagues non résolues).
    float skyLod = mix(0.5, 3.5, smoothstep(40.0, 3000.0, vDist)) + 2.5 * gp - 0.5 * gl;
    vec3 sky = textureLod(uSkyEnv, normalize(vec3(R.x, max(R.y, 0.03), R.z)), skyLod).rgb;

    // Ombre des nuages : le soleil direct est masqué là où un nuage passe entre lui et la mer.
    vec2 shUv = vFlat / ${SHADOW_SIZE.toFixed(1)} + 0.5;
    float edge = smoothstep(0.38, 0.5, max(abs(shUv.x - 0.5), abs(shUv.y - 0.5)));
    // Au-delà de la carte : ombre moyenne (dernier niveau de mipmap).
    float shadow = mix(texture2D(uCloudShadow, shUv).r, textureLod(uCloudShadow, vec2(0.5), 8.0).r, edge);
    vec3 sunC = uSunColor * shadow;

    // Corps de l'eau + lumière qui traverse les crêtes à contre-jour.
    float sunUp = smoothstep(-0.02, 0.05, uSunDir.y);
    vec3 light = uAmbient + sunC * max(uSunDir.y, 0.0) * 0.5;
    vec3 body = uDeep * light;
    // Lumière du soleil diffusée sous la surface : l'eau au soleil s'éclaircit, celle à l'ombre des nuages reste sombre.
    body += uShallow * sunC * max(uSunDir.y, 0.0) * 0.22;
    float crest = clamp(vHeight / max(uHs * 0.6, 0.3), 0.0, 1.2);
    vec3 Lh = normalize(vec3(uSunDir.x, 0.0, uSunDir.z) + vec3(0.0, 0.25, 0.0));
    float back = pow(max(dot(V, -Lh), 0.0), 3.0) * (0.4 + 0.6 * (1.0 - NdV));
    body += uShallow * sunC * (crest * back * 1.4 + crest * 0.12) * sunUp;
    // Eau aérée du sillage et sous l'écume.
    float aeration = clamp(wakeFoam * 0.8 + breaking * 0.5, 0.0, 0.8);
    body = mix(body, uShallow * 1.6 * light, aeration);
    body *= 1.0 + clamp(wakeH, -0.4, 0.6) * 0.9;

    // Eau hérissée : moins de lumière renvoyée, la risée paraît plus sombre et plus bleue.
    body *= 1.0 - 0.3 * min(gp, 1.0);
    vec3 col = mix(body, sky, fres);

    // Reflets : plus mats au loin (micro-vagues non résolues).
    float rough = mix(0.04, 0.22, smoothstep(30.0, 2500.0, vDist)) * (1.0 + 1.5 * gp - 0.4 * gl);
    float specPow = 2.0 / (rough * rough);
    float sunSpec = pow(max(dot(R, uSunDir), 0.0), specPow) * (specPow * 0.012) + pow(max(dot(R, uSunDir), 0.0), 40.0) * 0.08;
    float moonSpec = pow(max(dot(R, uMoonDir), 0.0), specPow * 0.8) * (specPow * 0.008);
    col += sunC * sunSpec * sunUp + uMoonColor * moonSpec * step(0.0, uMoonDir.y);

    // Écume : déferlement (FFT) + sillage, découpée par un motif attaché à la mer.
    float pattern = foamPattern(sea, uTime);
    // Plus de moutons dans les rafales.
    float caps = smoothstep(0.55, 0.85, breaking * (1.0 + 0.6 * gp) + pattern * 0.55 + 0.1 * gp) * smoothstep(0.02, 0.3, breaking * (1.0 + gp));
    // Écume qui dévale la face avant des crêtes (pente descendante dans le sens du vent).
    float front = smoothstep(0.05, 0.4, -dot(slope, uWindDir));
    caps = max(caps, breaking * front * smoothstep(0.35, 0.7, pattern) * 0.9);
    // Traînées d'écume alignées sur le vent (Beaufort 8 et plus), plus denses là où ça déferle.
    if (uStreak > 0.001) {
      vec2 perp = vec2(-uWindDir.y, uWindDir.x);
      vec2 sc = vec2(dot(vFlat, uWindDir), dot(vFlat, perp)) + uStreakOff;
      float st = tnoise(vec2(sc.x * 0.04, sc.y * 1.2), 100.0) * 0.65 + tnoise(vec2(sc.x * 0.08, sc.y * 2.4), 200.0) * 0.35;
      float density = clamp(textureLod(uDeriv0, (vFlat + uOff0) / uSize.x, 4.0).z * 2.0 + textureLod(uDeriv1, (vFlat + uOff1) / uSize.y, 5.0).z * 3.0, 0.0, 1.0);
      float streak = smoothstep(0.68, 0.85, st) * uStreak * (0.15 + 0.85 * density) * (1.0 - smoothstep(300.0, 1500.0, vDist));
      caps = max(caps, streak * 0.6);
    }
    float wf = clamp(wakeFoam, 0.0, 1.0);
    float trail = smoothstep(0.85 - wf * 0.75, 1.0 - wf * 0.75, pattern) * (0.45 + 0.55 * wf);
    float foam = clamp(max(caps, trail), 0.0, 1.0);
    vec3 foamCol = uAmbient * 1.5 + sunC * (max(dot(N, uSunDir), 0.0) * 0.7 + 0.15) * sunUp + uMoonColor * 0.4;
    col = mix(col, foamCol, foam);
    col = mix(col, foamCol, splash * 0.8);
    // Bioluminescence : l'eau brassée par le bateau s'allume (sillage, déferlement autour de la coque).
    col += uWakeGlow * (wf * (0.6 + 0.8 * pattern) + max(wakeH, 0.0) * 0.8);

    float fog = smoothstep(uFogDist * 0.15, uFogDist, vDist);
    vec3 fogCol = textureLod(uSkyEnv, normalize(vec3(-V.x, 0.02, -V.z)), 3.0).rgb;
    col = mix(col, fogCol, fog);

    gl_FragColor = vec4(col, 1.0);
    #include <tonemapping_fragment>
    #include <colorspace_fragment>
  }
`;

export class Ocean {
  readonly mesh: THREE.Mesh;
  readonly mat: THREE.ShaderMaterial;
  /** Coque pour laquelle le maillage est découpé. */
  private hull: HullVolume | null = null;

  constructor(
    private waves: WaveField,
    wake: Wake,
    cloudShadow: THREE.Texture,
    gust: THREE.Texture,
  ) {
    this.mat = new THREE.ShaderMaterial({
      vertexShader: vertex,
      fragmentShader: fragment,
      uniforms: {
        uCloudShadow: { value: cloudShadow },
        uHullMap: { value: null },
        uHullInv: { value: new THREE.Matrix4() },
        uHullRect: { value: new THREE.Vector4() },
        uDisp0: { value: null },
        uDisp1: { value: null },
        uDisp2: { value: null },
        uDeriv0: { value: null },
        uDeriv1: { value: null },
        uDeriv2: { value: null },
        uSize: { value: new THREE.Vector3(...CASCADES.map((c) => c.size)) },
        uOff0: { value: new THREE.Vector2() },
        uOff1: { value: new THREE.Vector2() },
        uOff2: { value: new THREE.Vector2() },
        uTime: { value: 0 },
        uSunDir: { value: new THREE.Vector3(0, 1, 0) },
        uSunColor: { value: new THREE.Color(1, 1, 1) },
        uMoonDir: { value: new THREE.Vector3(0, -1, 0) },
        uMoonColor: { value: new THREE.Color(0, 0, 0) },
        uZenith: { value: new THREE.Color() },
        uHorizon: { value: new THREE.Color() },
        uSkyEnv: { value: null },
        uDeep: { value: new THREE.Color('#06324f') },
        uShallow: { value: new THREE.Color('#1a7a96') },
        uAmbient: { value: new THREE.Color(0.5, 0.5, 0.5) },
        uFogDist: { value: 5000 },
        uHs: { value: 1 },
        uWake: { value: wake.target.texture },
        uWakeSize: { value: WAKE_MAP_SIZE },
        uSeaOffset: { value: new THREE.Vector2() },
        uWindDir: { value: new THREE.Vector2(1, 0) },
        uLean: { value: 0 },
        uStreak: { value: 0 },
        uRain: { value: 0 },
        uGust: { value: gust },
        uGustAmp: { value: 0 },
        uWakeGlow: { value: new THREE.Color(0, 0, 0) },
        uStreakOff: { value: new THREE.Vector2() },
        /** Débogage : affiche la carte de sillage (rouge = crêtes, vert = écume, bleu = creux). */
        uDebugWake: { value: 0 },
      },
    });
    const nearMat = new THREE.ShaderMaterial({ vertexShader: vertex, fragmentShader: fragment, uniforms: this.mat.uniforms, defines: { HULL: 1 } });
    this.mesh = new THREE.Mesh(buildGeometry(), [this.mat, nearMat]);
    this.mesh.frustumCulled = false;
  }

  /** Change la finesse du maillage (qualité graphique). */
  setSegments(segments: number) {
    const old = this.mesh.geometry;
    this.mesh.geometry = buildGeometry(segments);
    this.hull = null;
    old.dispose();
  }


  /** Coque où la mer ne doit pas entrer, à sa place du moment. */
  setHull(volume: HullVolume | null, frame: THREE.Object3D) {
    if (volume !== this.hull) {
      this.hull = volume;
      const r = volume?.rect;
      // Coin de la carte le plus loin du bateau.
      const x = r ? Math.max(-r.x, r.x + r.z) : 0;
      const z = r ? Math.max(-r.y, r.y + r.w) : 0;
      split(this.mesh.geometry, r ? Math.hypot(x, z) + DRIFT : 0);
    }
    const u = this.mat.uniforms;
    u.uHullMap.value = volume?.tex ?? null;
    if (!volume) {
      u.uHullRect.value.set(0, 0, 0, 0);
      return;
    }
    u.uHullRect.value.copy(volume.rect);
    frame.updateWorldMatrix(true, false);
    u.uHullInv.value.copy(frame.matrixWorld).invert();
  }

  /** @param gust rafales (nds) */
  update(t: number, palette: Palette, hs: number, tws: number, twd: number, skyEnv: THREE.Texture, gust = tws) {
    const u = this.mat.uniforms;
    u.uSkyEnv.value = skyEnv;
    // Vent : direction (vers où il souffle) et effets de gros temps.
    const to = THREE.MathUtils.degToRad(twd + 180);
    const wx = Math.sin(to);
    const wz = -Math.cos(to);
    u.uWindDir.value.set(wx, wz);
    u.uLean.value = 0.55 * THREE.MathUtils.smoothstep(tws, 12, 40);
    u.uStreak.value = THREE.MathUtils.smoothstep(tws, 26, 42);
    u.uRain.value = palette.rain;
    // Risées : contraste selon l'écart rafale / vent moyen ; très visibles par petit temps sur mer lisse,
    // moins par gros temps (mer déjà blanche partout). Effacées par la pluie qui hérisse toute la surface.
    const rel = Math.max(0, gust - tws) / Math.max(tws, 4);
    u.uGustAmp.value =
      Math.min(1, 0.35 + rel * 2.5) * THREE.MathUtils.smoothstep(tws, 2, 7) * (1 - 0.5 * THREE.MathUtils.smoothstep(tws, 28, 45)) * (1 - 0.5 * palette.rain);
    // Décalage de la mer projeté dans le repère du vent, modulo les périodes du motif (2500 m, 83,3 m).
    {
      const [sx, sz] = this.waves.offset;
      const along = sx * wx + sz * wz;
      const across = -sx * wz + sz * wx;
      const m = (v: number, p: number) => ((v % p) + p) % p;
      u.uStreakOff.value.set(m(along, 2500), m(across, 250 / 3));
    }
    const sim = this.waves.sim;
    for (let i = 0; i < 3; i++) {
      u[`uDisp${i}`].value = sim.displacement(i);
      u[`uDeriv${i}`].value = sim.derivatives(i);
      const [ox, oz] = this.waves.tileOffset(i);
      (u[`uOff${i}`].value as THREE.Vector2).set(ox, oz);
    }
    u.uTime.value = t;
    u.uHs.value = hs;
    u.uSunDir.value.copy(palette.sunDir);
    // Soleil au-dessus des nuages : l'ombre portée est calculée par pixel dans le shader.
    u.uSunColor.value.copy(palette.sunAbove);
    u.uMoonDir.value.copy(palette.moonDir);
    u.uMoonColor.value.copy(palette.moonLight);
    u.uZenith.value.copy(palette.zenith);
    u.uHorizon.value.copy(palette.horizon);
    u.uAmbient.value.copy(palette.ambient);
    u.uDeep.value.copy(palette.waterDeep);
    u.uShallow.value.copy(palette.waterShallow);
    u.uFogDist.value = palette.visibility;
    const [ox, oz] = this.waves.offset;
    const wrap = (v: number) => ((v % 256) + 256) % 256;
    u.uSeaOffset.value.set(wrap(ox), wrap(oz));
  }
}
