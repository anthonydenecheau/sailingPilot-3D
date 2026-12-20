import * as THREE from 'three';
import type { Palette } from '../environment';
import { createCloudNoise } from './noise';
import { Stars } from './stars';

/**
 * Ciel physique et nuages volumétriques.
 *
 * - Atmosphère : diffusion simple Rayleigh (bleu du ciel, rougeoiement au couchant) et Mie
 *   (halo autour du soleil, brume claire à l'horizon), intégrée le long du rayon de vue.
 * - Cumulus / stratus : couche entre ~1 et ~3 km, rendue en lançant des rayons dans une texture de
 *   bruit 3D (Perlin-Worley). Lumière du soleil atténuée à travers le nuage (bords dorés, cœur
 *   sombre, liseré argenté à contre-jour), lumière du ciel par-dessous. Couverture, base et
 *   épaisseur suivent la couverture nuageuse : beau temps → cumulus épars ; couvert → plafond gris.
 * - Cirrus : voile d'altitude étiré dans le sens du vent.
 * - Soleil et lune (vraie phase, taille réelle), étoiles du catalogue (stars.ts), masqués par les nuages.
 * - Les nuages dérivent avec le vent et défilent quand le bateau avance.
 *
 * Le ciel est calculé dans une image réduite, moyennée d'une image à l'autre (variante ACCUM) : pas de grain
 * qui scintille, et moins de pixels à calculer.
 * Le même shader, en qualité réduite, est rendu chaque image dans une cubemap (`envMap`) :
 * la mer y lit son reflet et sa brume d'horizon, cohérents avec le ciel visible.
 */


/**
 * Densité des nuages, partagée par le ciel (rendu des nuages) et la mer (ombres portées).
 * Uniforms : voir `Sky.cloudUniforms`.
 */
export const CLOUD_GLSL = /* glsl */ `
  uniform sampler3D uNoise;
  uniform float uCover;
  uniform vec2 uCloudOff;
  uniform vec2 uCloudWind;
  uniform float uBase;
  uniform float uThick;
  uniform float uGloom;     // 0 → 1 : ciel couvert, plafond sombre
  uniform float uCloudTime;
  uniform float uSquall;    // activité orageuse : cellules de grain (cumulonimbus + rideaux de pluie)

  // Cellule de grain en (x, z) scène : 0 dehors, 1 au cœur. Cellules de ~2 km, dérivant avec les nuages.
  float squallCell(vec2 xz) {
    if (uSquall < 0.005) return 0.0;
    vec2 q = xz + uCloudOff;
    float w = texture(uNoise, vec3(q.x / 18000.0, 0.73, q.y / 18000.0)).g;
    float pick = texture(uNoise, vec3(q.x / 36000.0, 0.19, q.y / 36000.0)).r;
    float alive = smoothstep(1.0 - uSquall * 0.7, 1.08 - uSquall * 0.7, pick);
    return smoothstep(0.5, 0.82, w) * alive;
  }

  // --- Nuages
  float remap(float v, float a, float b, float c, float d) {
    return c + (v - a) / (b - a) * (d - c);
  }

  float cloudDensity(vec3 p, float h, bool detail) {
    float cell = squallCell(p.xz);
    vec3 q = vec3(p.x + uCloudOff.x, p.y, p.z + uCloudOff.y);
    // Ciel couvert : structures étirées dans le sens du vent (rouleaux de stratocumulus).
    if (uGloom > 0.0) {
      vec2 perp = vec2(-uCloudWind.y, uCloudWind.x);
      vec2 w = vec2(dot(q.xz, uCloudWind) / (1.0 + 0.9 * uGloom), dot(q.xz, perp));
      q.xz = w.x * uCloudWind + w.y * perp;
    }
    vec4 n = texture(uNoise, q / 6000.0);
    // Deuxième lecture tournée, à une autre échelle : casse la répétition de la tuile au loin.
    vec2 rq = mat2(0.8, -0.6, 0.6, 0.8) * q.xz;
    float n2 = texture(uNoise, vec3(rq.x, q.y * 1.3, rq.y) / 8700.0 + 0.31).r;
    n.r = n.r * 0.65 + n2 * 0.35;
    // Carte météo à grande échelle : zones plus ou moins nuageuses.
    float weather = texture(uNoise, vec3(q.xz / 36000.0, 0.37).xzy).r;
    // Couverture effective : de cumulus épars (beaucoup de ciel bleu) à un plafond continu.
    float cov = clamp(pow(uCover, 1.4) * (0.35 + 1.1 * weather) * 0.85 + smoothstep(0.75, 1.0, uCover) * 0.4, 0.0, 1.0);
    // Grain : nuage d'orage, dense et haut (cumulonimbus).
    cov = max(cov, cell * 0.97);
    float fbm = n.g * 0.625 + n.b * 0.25 + n.a * 0.125;
    float shape = remap(n.r, fbm - 1.0, 1.0, 0.0, 1.0);
    // Profil vertical : base plate, sommet arrondi (de plus en plus haut quand ça bourgeonne).
    // Ciel couvert : base bosselée (le dessous du plafond descend par endroits en masses arrondies).
    float hb = uGloom * 0.3 * (1.0 - n.g) * (0.6 + 0.4 * n2);
    float profile = smoothstep(hb, hb + 0.07, h) * smoothstep(1.0, mix(0.55, 0.9, cell), h);
    float d = remap(shape * profile, 1.0 - cov, 1.0, 0.0, 1.0);
    // Ciel couvert : épaisseur variable → zones plus claires et plus sombres sous le plafond.
    d *= 1.0 - uGloom * 0.55 * (1.0 - fbm);
    if (d <= 0.0) return 0.0;
    if (detail) {
      vec4 m = texture(uNoise, q / 900.0 + vec3(0.0, uCloudTime * 0.004, 0.0));
      float det = m.g * 0.55 + m.b * 0.3 + m.a * 0.15;
      d = remap(d, det * mix(0.45, 0.2, h), 1.0, 0.0, 1.0);
    }
    return clamp(d, 0.0, 1.0);
  }


  // Transmission de la lumière de l'astre (direction L) à travers la couche, vue du point P.
  float cloudShadow(vec3 P, vec3 L) {
    if (L.y < 0.03 || uCover < 0.01) return 1.0;
    float od = 0.0;
    for (int i = 0; i < 4; i++) {
      float h = (float(i) + 0.5) / 4.0;
      float t = (uBase + h * uThick - P.y) / L.y;
      od += cloudDensity(P + L * t, h, false);
    }
    od *= uThick / 4.0 / L.y;
    return exp(-0.0022 * od);
  }
`;

const vertex = /* glsl */ `
  varying vec3 vDir;
  void main() {
    vDir = (modelMatrix * vec4(position, 1.0)).xyz - cameraPosition;
    vec4 p = projectionMatrix * viewMatrix * modelMatrix * vec4(position, 1.0);
    // Dessiné en premier, sans test de profondeur. Profondeur 0 : jamais coupé par les plans proche et lointain
    // (au plan lointain, un arrondi pouvait faire disparaître un triangle, et le ciel y restait figé).
    gl_Position = vec4(p.xy, 0.0, p.w);
  }
`;

/**
 * Soleil et lune posés sur le fond `col` ; `T` = part de leur lumière qui traverse les nuages.
 * Dessinés à la résolution de l'image, donc nets même si le ciel est calculé en réduit. Tailles réelles :
 * environ un demi-degré de diamètre, variable pour la lune selon sa distance (`uMoonRadius`). Les étoiles sont à part (stars.ts).
 */
const CELESTIAL_GLSL = /* glsl */ `
  const float SUN_RADIUS = 0.00465;
  uniform float uMoonRadius;

  vec3 celestial(vec3 col, vec3 dir, float T) {
    float pix = max(length(fwidth(dir)), 1e-5); // taille d'un pixel (rad) ; hors des branches, sinon faux aux bords
    // Soleil : disque et éblouissement autour, qui évite l'effet de pastille découpée.
    if (dot(dir, uSunDir) > 0.9) {
      float d = length(cross(dir, uSunDir));
      float disc = 12.0 * (1.0 - smoothstep(SUN_RADIUS - pix, SUN_RADIUS + pix, d));
      float glare = 0.8 * exp(-max(d - SUN_RADIUS, 0.0) / 0.006) + 0.12 * exp(-d / 0.035);
      col += uSunColor * (disc + glare) * smoothstep(-0.015, 0.01, uSunDir.y) * T;
    }
    // Lune : sphère éclairée par le soleil (phase réelle). Sa part sombre laisse voir le ciel, à peine
    // éclaircie la nuit par la lumière cendrée.
    if (dot(dir, uMoonDir) > 0.99) {
      vec3 right = normalize(cross(uMoonDir, vec3(0.0, 1.0, 0.0)) + vec3(1e-4, 0.0, 0.0));
      vec3 up = cross(right, uMoonDir);
      vec2 q = vec2(dot(dir, right), dot(dir, up)) / uMoonRadius;
      float r = length(q);
      float px = min(pix / uMoonRadius, 0.9);
      float edge = 1.0 - smoothstep(1.0 - px, 1.0 + px, r);
      float up0 = smoothstep(-0.015, 0.01, uMoonDir.y) * T;
      vec3 n = q.x * right + q.y * up - sqrt(max(0.0, 1.0 - r * r)) * uMoonDir;
      float lit = smoothstep(-0.05 - px, 0.1 + px, dot(n, uSunDir));
      vec3 light = vec3(0.95, 0.95, 1.0);
      col += light * (1.7 * lit * mix(0.4, 1.0, uNight) + 0.03 * uNight) * edge * up0;
      // Halo léger, proportionnel à la part éclairée.
      float phase = 0.5 - 0.5 * dot(uMoonDir, uSunDir);
      col += light * 0.1 * phase * phase * uNight * exp(-max(r - 1.0, 0.0) / 1.6) * up0;
    }
    return col;
  }
`;

const fragment = /* glsl */ `
  ${CLOUD_GLSL}
  uniform vec3 uSunDir;
  uniform vec3 uSunColor;    // lumière du soleil au-dessus des nuages (non atténuée par la couverture)
  uniform vec3 uMoonDir;
  uniform vec3 uMoonColor;
  uniform vec3 uZenith;      // palette (sert de fond la nuit et de lumière ambiante des nuages)
  uniform vec3 uHorizon;
  uniform float uNight;
  uniform float uHaze;
  uniform float uTime;
  uniform float uCirrus;
  uniform float uRainLocal; // pluie au bateau (0 à 1) : voile gris proche
  varying vec3 vDir;
  #ifdef ACCUM
    uniform sampler2D tPrev;   // ciel de l'image précédente
    uniform mat4 uPrevVP;      // rotation + projection de la caméra à l'image précédente
    uniform vec3 uPrevShift;   // déplacement apparent des nuages depuis l'image précédente (m)
    uniform float uBlend;      // part de la nouvelle image
    uniform float uFrame;

    // Relecture nette de l'image précédente (Catmull-Rom, 5 lectures) : une relecture linéaire, répétée à
    // chaque image, étalerait les nuages dans le sens de leur déplacement.
    vec4 history(vec2 uv) {
      vec2 size = vec2(textureSize(tPrev, 0));
      vec2 p = uv * size;
      vec2 c = floor(p - 0.5) + 0.5;
      vec2 f = p - c;
      vec2 w0 = f * (-0.5 + f * (1.0 - 0.5 * f));
      vec2 w1 = 1.0 + f * f * (-2.5 + 1.5 * f);
      vec2 w2 = f * (0.5 + f * (2.0 - 1.5 * f));
      vec2 w3 = f * f * (-0.5 + 0.5 * f);
      vec2 w12 = w1 + w2;
      vec2 t0 = (c - 1.0) / size, t12 = (c + w2 / w12) / size, t3 = (c + 2.0) / size;
      vec4 mid = texture2D(tPrev, t12);
      vec4 sum = mid * w12.x * w12.y
        + texture2D(tPrev, vec2(t12.x, t0.y)) * w12.x * w0.y
        + texture2D(tPrev, vec2(t0.x, t12.y)) * w0.x * w12.y
        + texture2D(tPrev, vec2(t3.x, t12.y)) * w3.x * w12.y
        + texture2D(tPrev, vec2(t12.x, t3.y)) * w12.x * w3.y;
      sum /= w12.x * w12.y + w12.x * (w0.y + w3.y) + w12.y * (w0.x + w3.x);
      return clamp(sum, mid * 0.8, mid * 1.25); // pas de liseré autour des bords contrastés
    }
  #endif

  #if defined(ACCUM)
    // Ciel stabilisé : moins de pixels, donc davantage de pas dans les nuages à coût moindre.
    #define VIEW_STEPS 8
    #define LIGHT_STEPS 3
    #define CLOUD_STEPS 16
    #define CLOUD_LIGHT 2
  #else
    #define VIEW_STEPS 8
    #define LIGHT_STEPS 3
    #define CLOUD_STEPS 12
    #define CLOUD_LIGHT 2
  #endif

  const float PI = 3.14159265;
  const float RE = 6360e3;
  const float RA = 6420e3;
  const vec3 BETA_R = vec3(5.8e-6, 13.5e-6, 33.1e-6);
  const float BETA_M = 11e-6; // air maritime assez pur
  // Absorption par l'ozone (bande de Chappuis) : évite l'horizon verdâtre, bleuit le crépuscule.
  const vec3 BETA_O = vec3(0.65e-6, 1.881e-6, 0.085e-6);
  const float HR = 7994.0;
  const float HM = 1200.0;

  float hash12(vec2 p) {
    vec3 p3 = fract(vec3(p.xyx) * 0.1031);
    p3 += dot(p3, p3.yzx + 33.33);
    return fract((p3.x + p3.y) * p3.z);
  }
  // Intersection rayon / sphère centrée à l'origine : distances (entrée, sortie).
  vec2 sphere(vec3 ro, vec3 rd, float r) {
    float b = dot(ro, rd);
    float c = dot(ro, ro) - r * r;
    float d = b * b - c;
    if (d < 0.0) return vec2(1e9, -1e9);
    d = sqrt(d);
    return vec2(-b - d, -b + d);
  }

  float hg(float c, float g) {
    float g2 = g * g;
    return (1.0 - g2) / pow(1.0 + g2 - 2.0 * g * c, 1.5);
  }

  // Diffusion atmosphérique simple (Rayleigh + Mie) pour une direction de vue.
  vec3 atmosphere(vec3 rd, vec3 sd) {
    vec3 ro = vec3(0.0, RE + 20.0, 0.0);
    float tMax = sphere(ro, rd, RA).y;
    vec3 sumR = vec3(0.0), sumM = vec3(0.0);
    float odR = 0.0, odM = 0.0;
    float betaM = BETA_M * uHaze;
    // Pas croissants (quadratiques) : l'air proche, le plus dense, est bien échantillonné,
    // sinon l'horizon vire au brun.
    for (int i = 0; i < VIEW_STEPS; i++) {
      float a = float(i) / float(VIEW_STEPS);
      float b = float(i + 1) / float(VIEW_STEPS);
      float dt = tMax * (b * b - a * a);
      vec3 p = ro + rd * tMax * (a * a + b * b) * 0.5;
      float h = length(p) - RE;
      float hr = exp(-h / HR) * dt;
      float hm = exp(-h / HM) * dt;
      odR += hr;
      odM += hm;
      float tl = sphere(p, sd, RA).y;
      float dl = tl / float(LIGHT_STEPS);
      float lR = 0.0, lM = 0.0;
      for (int j = 0; j < LIGHT_STEPS; j++) {
        vec3 q = p + sd * (float(j) + 0.5) * dl;
        float hq = max(length(q) - RE, 0.0);
        lR += exp(-hq / HR) * dl;
        lM += exp(-hq / HM) * dl;
      }
      // Soleil sous l'horizon pour ce point : la Terre fait de l'ombre.
      float shadow = smoothstep(-0.02, 0.01, dot(normalize(p), sd) + sqrt(1.0 - pow(RE / length(p), 2.0)));
      vec3 tau = (BETA_R + BETA_O) * (odR + lR) + betaM * 1.1 * (odM + lM);
      vec3 att = exp(-tau) * shadow;
      sumR += att * hr;
      sumM += att * hm;
    }
    float mu = dot(rd, sd);
    float pR = 3.0 / (16.0 * PI) * (1.0 + mu * mu);
    // Mie, g = 0.8 : halo serré autour du soleil plutôt qu'un voile blanc sur tout le ciel.
    float pM = 3.0 / (8.0 * PI) * ((1.0 - 0.64) * (1.0 + mu * mu)) / ((2.0 + 0.64) * pow(1.64 - 1.6 * mu, 1.5));
    return 14.0 * (sumR * BETA_R * pR + sumM * betaM * pM);
  }

  // Couche de nuages : renvoie (lumière diffusée, transmittance).
  vec4 clouds(vec3 rd, vec3 atm, float jitter) {
    if (rd.y < 0.003 || uCover < 0.01) return vec4(0.0, 0.0, 0.0, 1.0);
    vec3 ro = vec3(0.0, RE + cameraPosition.y, 0.0);
    float t0 = sphere(ro, rd, RE + uBase).y;
    float t1 = sphere(ro, rd, RE + uBase + uThick).y;
    if (t0 > 70000.0) return vec4(0.0, 0.0, 0.0, 1.0);
    float len = min(t1 - t0, uThick * 2.5);
    float ds = len / float(CLOUD_STEPS);
    vec3 sd = uSunDir.y > -0.1 ? uSunDir : uMoonDir;
    vec3 lightCol = uSunDir.y > -0.1 ? uSunColor : uMoonColor * 2.0;
    float mu = dot(rd, sd);
    float phase = mix(hg(mu, 0.75), hg(mu, -0.25), 0.35);
    float phase2 = mix(hg(mu, 0.2), 1.0, 0.7);
    const float SIGMA = 0.015;
    const float SIGMA_L = 0.0055; // extinction vers le soleil (diffusion multiple : la lumière pénètre plus)
    vec3 scat = vec3(0.0);
    float T = 1.0;
    float lum = dot(uZenith, vec3(0.3, 0.5, 0.2));
    vec3 ambTop = mix(vec3(lum), uZenith, 0.5) * 1.1 + lightCol * 0.05;
    vec3 ambBot = mix(vec3(lum), uHorizon, 0.5) * 0.5;
    for (int i = 0; i < CLOUD_STEPS; i++) {
      float t = t0 + (float(i) + jitter) * ds;
      vec3 pp = ro + rd * t;
      float h = (length(pp) - RE - uBase) / uThick;
      vec3 p = cameraPosition + rd * t;
      p.y = uBase + h * uThick;
      float d = cloudDensity(p, h, t < 25000.0);
      if (d < 0.002) continue;
      // Ombre propre : densité cumulée vers la lumière.
      float od = 0.0;
      float step = 60.0;
      vec3 lp = p;
      for (int j = 0; j < CLOUD_LIGHT; j++) {
        lp += sd * step;
        float lh = (lp.y - uBase) / uThick;
        od += cloudDensity(lp, lh, false) * step;
        step *= 3.2 + uGloom;
      }
      // Diffusion multiple approchée : deux « octaves » (directe et adoucie).
      float powder = 1.0 - exp(-SIGMA * d * 120.0);
      vec3 sunL = lightCol * (exp(-SIGMA_L * od) * phase * 0.7 + 0.32 * exp(-SIGMA_L * 0.35 * od) * phase2) * mix(1.0, powder, 0.5);
      // Lumière du ciel : plus faible sous les parties épaisses (relief du dessous des nuages).
      vec3 amb = mix(ambBot, ambTop, h) * mix(0.3, 1.0, exp(-SIGMA_L * 0.25 * od));
      // Base des grains : très sombre (nuage épais chargé d'eau).
      amb *= 1.0 - 0.6 * squallCell(p.xz) * (1.0 - h);
      vec3 S = SIGMA * d * (sunL + amb);
      float ext = exp(-SIGMA * d * ds);
      scat += T * (S - S * ext) / (SIGMA * d);
      T *= ext;
      if (T < 0.02) break;
    }
    // Perspective aérienne : les nuages lointains se fondent dans le ciel.
    float fog = 1.0 - exp(-t0 / (24000.0 / uHaze));
    scat *= 1.0 - 0.65 * uGloom;
    scat = scat * (1.0 - fog) + atm * (1.0 - T) * fog;
    return vec4(scat, T);
  }

  vec4 cirrus(vec3 rd) {
    if (rd.y < 0.01 || uCirrus < 0.01) return vec4(0.0);
    float t = (8500.0 - cameraPosition.y) / rd.y;
    vec2 p = rd.xz * t + uCloudOff * 1.6;
    vec2 w = vec2(dot(p, uCloudWind), dot(p, vec2(-uCloudWind.y, uCloudWind.x)));
    float n = texture(uNoise, vec3(w.x / 30000.0, 0.61, w.y / 7000.0)).r;
    float f = texture(uNoise, vec3(w.x / 9000.0, 0.21, w.y / 1500.0)).g;
    float c = smoothstep(0.5, 0.9, n * 0.75 + f * 0.35) * uCirrus;
    c *= 1.0 - smoothstep(30000.0, 120000.0, t);
    return vec4(vec3(c), c);
  }

  // Rideaux de pluie : on avance sous la base des nuages et on cumule la pluie des cellules traversées.
  vec4 rain(vec3 rd, float jitter) {
    if (uSquall < 0.005 && uRainLocal < 0.005) return vec4(0.0);
    float tEnd = rd.y > 0.002 ? min((uBase - cameraPosition.y) / rd.y, 40000.0) : 40000.0;
    float od = 0.0;
    float prev = 0.0;
    for (int i = 0; i < 18; i++) {
      float a = (float(i) + jitter) / 18.0;
      float t = tEnd * a * a;
      float dt = t - prev;
      prev = t;
      vec3 p = cameraPosition + rd * t;
      float cell = squallCell(p.xz);
      if (cell > 0.01) {
        // Rideaux striés, plus denses en bas, qui « tombent ».
        vec2 q = p.xz + uCloudOff;
        float streak = texture(uNoise, vec3(q.x / 900.0, p.y / 4000.0 + uCloudTime * 0.01, q.y / 900.0)).b;
        float fall = 0.55 + 0.45 * smoothstep(uBase, 0.0, p.y);
        od += smoothstep(0.05, 0.5, cell) * (0.35 + 1.0 * streak) * fall * 0.0009 * dt;
      }
    }
    // Pluie au bateau : voile gris qui s'épaissit avec la distance.
    od += uRainLocal * 0.00045 * min(tEnd, 6000.0);
    float lum = dot(uZenith + uHorizon, vec3(0.15, 0.25, 0.1));
    vec3 c = mix(vec3(lum), uHorizon, 0.4) * mix(0.85, 0.55, uSquall);
    return vec4(c, 1.0 - exp(-od));
  }

  void main() {
    vec3 dir = normalize(vDir);
    vec3 rd = normalize(vec3(dir.x, max(dir.y, 0.0) + 0.001, dir.z));
    float h = max(dir.y, 0.0);

    vec3 atm = atmosphere(rd, uSunDir);
    // Fond nocturne (palette) : ciel de nuit, lueur de la lune.
    vec3 col = atm + mix(uHorizon, uZenith, pow(h, 0.5)) * uNight;
    // Ciel couvert : grisaille diffuse.
    float lumA = dot(atm, vec3(0.3, 0.5, 0.2));
    col = mix(col, vec3(lumA) * 0.9 + uHorizon * 0.3, uCover * uCover * 0.35 + uGloom * 0.5);
    col *= 1.0 - 0.6 * uGloom;
    vec3 sky = col;

    // Cirrus (derrière les cumulus).
    vec4 ci = cirrus(rd);
    if (ci.a > 0.0) {
      vec3 sd = uSunDir.y > -0.1 ? uSunDir : uMoonDir;
      vec3 lc = uSunDir.y > -0.1 ? uSunColor : uMoonColor * 2.0;
      vec3 cc = lc * (0.25 + 0.5 * hg(dot(rd, sd), 0.5) * 0.25) + uZenith * 0.8 + vec3(0.02);
      col = mix(col, cc, ci.a * 0.55);
    }
    float through = 1.0 - ci.a * 0.55; // lumière des astres qui traverse

    #ifdef ACCUM
      // Décalage régulier (bruit à gradient entrelacé + nombre d'or) : la moyenne converge en quelques images.
      float jitter = fract(52.9829189 * fract(dot(gl_FragCoord.xy, vec2(0.06711056, 0.00583715))) + uFrame * 0.61803399);
    #else
      float jitter = hash12(gl_FragCoord.xy + fract(uTime * 7.13) * 100.0);
    #endif
    vec4 cl = clouds(rd, sky, jitter);
    col = col * cl.a + cl.rgb;

    // Rideaux de pluie sous les grains, et voile de pluie proche.
    vec4 rn = rain(rd, jitter);
    col = mix(col, rn.rgb, rn.a);
    through *= cl.a * (1.0 - rn.a);

    // Sous l'horizon (vu seulement par les reflets) : brume claire.
    #ifdef ACCUM
      // Où était ce morceau de ciel à l'image précédente ? Point au cœur de la couche de nuages, qui a
      // glissé avec le vent et l'avance du bateau ; la rotation de la caméra est compensée aussi.
      vec4 now = vec4(min(max(col, 0.0), 60.0), through);
      vec3 ro = vec3(0.0, RE + cameraPosition.y, 0.0);
      // dir et non rd (légèrement relevé) : sinon l'image glisserait un peu vers le haut à chaque fois.
      vec3 was = dir * sphere(ro, rd, RE + uBase + 0.3 * uThick).y + uPrevShift;
      vec4 pc = uPrevVP * vec4(dir.y > 0.0 ? was : dir, 0.0);
      vec2 puv = pc.xy / max(pc.w, 1e-6) * 0.5 + 0.5;
      // Marge de ~2 px : le ciel qui entre lentement dans l'image reprend la valeur du bord plutôt que du grain brut.
      bool seen = pc.w > 0.0 && all(greaterThan(puv, vec2(-0.004))) && all(lessThan(puv, vec2(1.004)));
      gl_FragColor = seen ? mix(history(clamp(puv, 0.0, 1.0)), now, uBlend) : now;
    #else
      gl_FragColor = vec4(max(col, 0.0), 1.0);
      #include <tonemapping_fragment>
      #include <colorspace_fragment>
    #endif
  }
`;

/** Ciel stabilisé : affiche l'image moyennée et y ajoute les astres. */
const steadyFragment = /* glsl */ `
  uniform sampler2D tSky;
  uniform mat4 uSkyVP;
  uniform vec3 uSunDir, uSunColor, uMoonDir;
  uniform float uNight, uTime;
  varying vec3 vDir;
  ${CELESTIAL_GLSL}
  void main() {
    vec3 dir = normalize(vDir);
    vec4 pc = uSkyVP * vec4(dir, 0.0);
    vec4 sky = texture2D(tSky, pc.xy / pc.w * 0.5 + 0.5);
    gl_FragColor = vec4(celestial(sky.rgb, dir, sky.a), 1.0);
    #include <tonemapping_fragment>
    #include <colorspace_fragment>
  }
`;

/** Uniforms des nuages, partagés (mêmes objets) par le ciel, la cubemap, la mer et la sonde d'ombre. */
export function createCloudUniforms(noise: THREE.Data3DTexture) {
  return {
    uNoise: { value: noise },
    uCover: { value: 0.4 },
    uCloudOff: { value: new THREE.Vector2() },
    uCloudWind: { value: new THREE.Vector2(1, 0) },
    uBase: { value: 1400 },
    uThick: { value: 1200 },
    uGloom: { value: 0 },
    uCloudTime: { value: 0 },
    uSquall: { value: 0 },
  };
}
export type CloudUniforms = ReturnType<typeof createCloudUniforms>;

function material(clouds: CloudUniforms, define: 'CAPTURE' | 'ACCUM'): THREE.ShaderMaterial {
  return new THREE.ShaderMaterial({
    vertexShader: vertex,
    fragmentShader: fragment,
    side: THREE.BackSide,
    depthWrite: false,
    depthTest: false,
    defines: { [define]: 1 },
    uniforms: {
      ...clouds,
      uSunDir: { value: new THREE.Vector3(0, 1, 0) },
      uSunColor: { value: new THREE.Color() },
      uMoonDir: { value: new THREE.Vector3(0, -1, 0) },
      uMoonRadius: { value: 0.00452 },
      uMoonColor: { value: new THREE.Color() },
      uZenith: { value: new THREE.Color() },
      uHorizon: { value: new THREE.Color() },
      uNight: { value: 0 },
      uHaze: { value: 1 },
      uTime: { value: 0 },
      uCirrus: { value: 0.3 },
      uRainLocal: { value: 0 },
      ...(define === 'ACCUM' && {
        tPrev: { value: null },
        uPrevVP: { value: new THREE.Matrix4() },
        uPrevShift: { value: new THREE.Vector3() },
        uBlend: { value: 1 },
        uFrame: { value: 0 },
      }),
    },
  });
}

/** Carte d'ombre des nuages vue du dessus (SHADOW_SIZE m de côté, centrée sur le bateau). */
export const SHADOW_SIZE = 12000;
const shadowVertex = /* glsl */ `
  varying vec2 vUv;
  void main() { vUv = uv; gl_Position = vec4(position.xy, 0.0, 1.0); }
`;
const shadowFragment = /* glsl */ `
  ${CLOUD_GLSL}
  uniform vec3 uLightDir;
  const float SHADOW_SIZE = ${SHADOW_SIZE.toFixed(1)};
  varying vec2 vUv;
  void main() {
    // Repère scène : x = Est, z = -Nord ; v croissant vers +z.
    vec2 xz = (vUv - 0.5) * SHADOW_SIZE;
    // R : transmission du soleil ; G : intensité du grain (pluie sous la cellule).
    gl_FragColor = vec4(cloudShadow(vec3(xz.x, 0.0, xz.y), uLightDir), squallCell(xz), 0.0, 1.0);
  }
`;

/** Sonde 1×1 : transmission du soleil à travers les nuages au-dessus du bateau. */
const probeFragment = /* glsl */ `
  ${CLOUD_GLSL}
  uniform vec3 uLightDir;
  void main() {
    gl_FragColor = vec4(cloudShadow(vec3(0.0, 2.0, 0.0), uLightDir), squallCell(vec2(0.0)), 0.0, 1.0);
  }
`;

const _one = new THREE.Vector2(1, 1);
const PERIOD = 36000; // période commune des motifs de bruit (m)

export class Sky {
  readonly mesh: THREE.Mesh;
  /** Ciel en cubemap (HDR, linéaire), mis à jour à chaque image : reflets et brume de la mer. */
  readonly envMap: THREE.CubeTexture;
  /** Étoiles et constellations ; à ajouter à la scène. */
  readonly stars: Stars;
  private capMat: THREE.ShaderMaterial;
  // Ciel stabilisé : deux images réduites, l'une lue et l'autre écrite à tour de rôle.
  private accMat: THREE.ShaderMaterial;
  private steadyMat: THREE.ShaderMaterial;
  private accScene = new THREE.Scene();
  private accMesh: THREE.Mesh;
  private acc: THREE.WebGLRenderTarget[] = [];
  private accScale = 0.6;
  private accFrame = 0;
  private prevOff = [0, 0];
  private prevEye = new THREE.Vector3();
  private bufferSize = new THREE.Vector2();
  private capScene = new THREE.Scene();
  private capMesh: THREE.Mesh;
  private cubeTarget: THREE.WebGLCubeRenderTarget;
  private cubeCamera: THREE.CubeCamera;
  /** Décalage cumulé des nuages (vent + avance du bateau), en double précision côté CPU. */
  private off = [0, 0];
  /** Uniforms des nuages, à partager avec la mer (ombres portées). */
  readonly cloudUniforms: CloudUniforms;
  /** Part du soleil qui traverse les nuages au-dessus du bateau (0 = à l'ombre), lissée. */
  sunVisibility = 1;
  private probeTarget = new THREE.WebGLRenderTarget(1, 1);
  private probeScene = new THREE.Scene();
  private probeCamera = new THREE.OrthographicCamera(-1, 1, 1, -1, 0, 1);
  private probeMat: THREE.ShaderMaterial;
  private probeBuf = new Uint8Array(4);
  private probeTimer = 0;
  private probing = false;
  private probeValue = 1;
  /** Intensité du grain au-dessus du bateau (0 à 1), d'après la dernière relecture. */
  squallAtBoat = 0;
  private squallTarget = 0;
  /** Ombre des nuages sur la mer (R = transmission du soleil), mise à jour à chaque image. */
  readonly shadowTarget = new THREE.WebGLRenderTarget(256, 256, {
    generateMipmaps: true,
    minFilter: THREE.LinearMipmapLinearFilter,
    magFilter: THREE.LinearFilter,
  });
  private shadowScene = new THREE.Scene();
  private shadowMat: THREE.ShaderMaterial;

  constructor() {
    const noise = createCloudNoise();
    this.cloudUniforms = createCloudUniforms(noise);
    this.capMat = material(this.cloudUniforms, 'CAPTURE');
    this.accMat = material(this.cloudUniforms, 'ACCUM');
    const au = this.accMat.uniforms;
    this.steadyMat = new THREE.ShaderMaterial({
      vertexShader: vertex,
      fragmentShader: steadyFragment,
      side: THREE.BackSide,
      depthWrite: false,
      depthTest: false,
      uniforms: { tSky: { value: null }, uSkyVP: { value: new THREE.Matrix4() }, uSunDir: au.uSunDir, uSunColor: au.uSunColor, uMoonDir: au.uMoonDir, uMoonRadius: au.uMoonRadius, uNight: au.uNight, uTime: au.uTime },
    });
    this.stars = new Stars(this.steadyMat.uniforms.tSky, au.uMoonDir, au.uMoonRadius, au.uTime);
    this.probeMat = new THREE.ShaderMaterial({
      vertexShader: 'void main() { gl_Position = vec4(position.xy, 0.0, 1.0); }',
      fragmentShader: probeFragment,
      uniforms: { ...this.cloudUniforms, uLightDir: { value: new THREE.Vector3(0, 1, 0) } },
    });
    this.shadowMat = new THREE.ShaderMaterial({
      vertexShader: shadowVertex,
      fragmentShader: shadowFragment,
      uniforms: { ...this.cloudUniforms, uLightDir: this.probeMat.uniforms.uLightDir },
    });
    const sq = new THREE.Mesh(new THREE.PlaneGeometry(2, 2), this.shadowMat);
    sq.frustumCulled = false;
    this.shadowScene.add(sq);
    const quad = new THREE.Mesh(new THREE.PlaneGeometry(2, 2), this.probeMat);
    quad.frustumCulled = false;
    this.probeScene.add(quad);
    const geo = new THREE.SphereGeometry(10, 32, 16);
    this.mesh = new THREE.Mesh(geo, this.steadyMat);
    this.mesh.frustumCulled = false;
    this.mesh.renderOrder = -1;
    this.capMesh = new THREE.Mesh(geo, this.capMat);
    this.capMesh.frustumCulled = false;
    this.capScene.add(this.capMesh);
    this.accMesh = new THREE.Mesh(geo, this.accMat);
    this.accMesh.frustumCulled = false;
    this.accScene.add(this.accMesh);
    this.cubeTarget = new THREE.WebGLCubeRenderTarget(128, {
      type: THREE.HalfFloatType,
      generateMipmaps: true,
      minFilter: THREE.LinearMipmapLinearFilter,
    });
    this.cubeCamera = new THREE.CubeCamera(1, 100, this.cubeTarget);
    this.envMap = this.cubeTarget.texture;
  }

  /** Qualité graphique : ciel calculé à `scale` fois la résolution de rendu. */
  setScale(scale: number) {
    if (scale === this.accScale) return;
    this.accScale = scale;
    this.dropAccum();
  }

  private dropAccum() {
    this.acc.forEach((t) => t.dispose());
    this.acc = [];
  }

  /** Ajoute une image au ciel moyenné, recalé sur la rotation de la caméra et la dérive des nuages. */
  private accumulate(renderer: THREE.WebGLRenderer, camera: THREE.PerspectiveCamera, dt: number) {
    const size = renderer.getDrawingBufferSize(this.bufferSize).multiplyScalar(this.accScale).ceil().max(_one);
    if (this.acc.length && (this.acc[0].width !== size.x || this.acc[0].height !== size.y)) this.dropAccum();
    const fresh = !this.acc.length;
    if (fresh) this.acc = [0, 1].map(() => new THREE.WebGLRenderTarget(size.x, size.y, { type: THREE.HalfFloatType, depthBuffer: false }));
    camera.updateMatrixWorld();
    const u = this.accMat.uniforms;
    const vp = this.steadyMat.uniforms.uSkyVP.value as THREE.Matrix4;
    u.uPrevVP.value.copy(vp);
    // Directions seulement (w = 0) : la position de la caméra n'intervient pas.
    vp.multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse);
    const wrap = (d: number) => d - PERIOD * Math.round(d / PERIOD);
    const sx = wrap(this.off[0] - this.prevOff[0]);
    const sz = wrap(this.off[1] - this.prevOff[1]);
    u.uPrevShift.value.copy(camera.position).sub(this.prevEye);
    u.uPrevShift.value.x += sx;
    u.uPrevShift.value.z += sz;
    this.prevOff = [...this.off];
    this.prevEye.copy(camera.position);
    // Moyenne sur ~0,5 s ; plus courte quand le temps est accéléré (les nuages changent trop vite).
    const jump = Math.hypot(sx, sz);
    u.uBlend.value = fresh ? 1 : Math.min(1, Math.max(0.06, 1 - Math.exp(-dt / 0.5)) + Math.max(0, jump - 15) / 300);
    u.uFrame.value = this.accFrame = (this.accFrame + 1) % 1024;
    const [prev, next] = this.acc;
    u.tPrev.value = prev.texture;
    const target = renderer.getRenderTarget();
    renderer.setRenderTarget(next);
    renderer.render(this.accScene, camera);
    renderer.setRenderTarget(target);
    this.steadyMat.uniforms.tSky.value = next.texture;
    this.acc = [next, prev];
  }

  /**
   * @param moved déplacement de la mer dans la scène depuis l'image précédente (m)
   */
  update(p: Palette, camera: THREE.Camera, t: number, twd: number, tws: number, moved: [number, number], dt: number) {
    const to = THREE.MathUtils.degToRad(twd + 180);
    const wx = Math.sin(to);
    const wz = -Math.cos(to);
    // Les nuages vont plus vite que le vent de surface (gradient de vent).
    const drift = tws * 0.514 * 1.6 * dt;
    // Le nuage en (x, z) scène est lu en x + off : un nuage qui avance dans le sens du vent → off diminue.
    this.off[0] = (((this.off[0] - wx * drift + moved[0]) % PERIOD) + PERIOD) % PERIOD;
    this.off[1] = (((this.off[1] - wz * drift + moved[1]) % PERIOD) + PERIOD) % PERIOD;

    const cover = p.cloudCover;
    const squalls = p.squalls;
    const overcast = THREE.MathUtils.smoothstep(cover, 0.6, 1);
    const c = this.cloudUniforms;
    c.uCover.value = cover;
    c.uGloom.value = overcast;
    c.uCloudOff.value.set(this.off[0], this.off[1]);
    c.uCloudWind.value.set(wx, wz);
    c.uCloudTime.value = t;
    // Beau temps : cumulus vers 1,5 km ; couvert : plafond bas et épais.
    c.uBase.value = THREE.MathUtils.lerp(1500, 800, overcast);
    c.uThick.value = THREE.MathUtils.lerp(700, 2600, Math.min(1, cover * 1.1));
    // Grains : cumulonimbus qui montent bien plus haut que les cumulus.
    c.uThick.value = THREE.MathUtils.lerp(c.uThick.value, Math.max(c.uThick.value, 4500), squalls);
    c.uSquall.value = squalls;
    for (const m of [this.capMat, this.accMat]) {
      const u = m.uniforms;
      u.uSunDir.value.copy(p.sunDir);
      u.uSunColor.value.copy(p.sunAbove);
      u.uMoonDir.value.copy(p.moonDir);
      u.uMoonRadius.value = p.moonRadius;
      u.uMoonColor.value.copy(p.moonLight);
      u.uZenith.value.copy(p.zenith);
      u.uHorizon.value.copy(p.horizon);
      u.uNight.value = 1 - p.daylight;
      u.uHaze.value = 1 + 1.0 * overcast + (9000 / Math.max(p.visibility, 1000) - 1) * 0.6;
      u.uTime.value = t;
      u.uRainLocal.value = p.rain;
      // À 0 % de nuages, ciel vraiment pur : pas de voile de cirrus non plus.
      u.uCirrus.value = 0.25 * THREE.MathUtils.smoothstep(cover, 0, 0.15) + 0.5 * THREE.MathUtils.smoothstep(cover, 0.1, 0.6) * (1 - overcast);
    }
    this.mesh.position.copy(camera.position);
    this.capMesh.position.copy(camera.position);
    this.accMesh.position.copy(camera.position);
    this.cubeCamera.position.copy(camera.position);
    this.probeMat.uniforms.uLightDir.value.copy(p.sunDir);
    // Passage d'ombre progressif (bord flou des ombres de nuages).
    this.sunVisibility += (this.probeValue - this.sunVisibility) * (1 - Math.exp(-dt * 1.5));
    this.squallAtBoat += (this.squallTarget - this.squallAtBoat) * (1 - Math.exp(-dt * 0.8));
  }

  /** Relit de temps en temps la transmission du soleil au-dessus du bateau (sans bloquer). */
  private probe(renderer: THREE.WebGLRenderer) {
    this.probing = true;
    const prev = renderer.getRenderTarget();
    renderer.setRenderTarget(this.probeTarget);
    renderer.render(this.probeScene, this.probeCamera);
    renderer.setRenderTarget(prev);
    renderer
      .readRenderTargetPixelsAsync(this.probeTarget, 0, 0, 1, 1, this.probeBuf)
      .then(() => {
        this.probeValue = this.probeBuf[0] / 255;
        this.squallTarget = this.probeBuf[1] / 255;
      })
      .catch(() => {})
      .finally(() => (this.probing = false));
  }

  /** Rend le ciel dans la cubemap, et le ciel stabilisé s'il est actif (à appeler avant le rendu de la scène). */
  capture(renderer: THREE.WebGLRenderer, camera: THREE.PerspectiveCamera, dt: number) {
    this.accumulate(renderer, camera, dt);
    renderer.getDrawingBufferSize(this.bufferSize);
    this.stars.setResolution(this.bufferSize.x, this.bufferSize.y, renderer.getPixelRatio());
    this.cubeCamera.update(renderer, this.capScene);
    const prev = renderer.getRenderTarget();
    renderer.setRenderTarget(this.shadowTarget);
    renderer.render(this.shadowScene, this.probeCamera);
    renderer.setRenderTarget(prev);
    this.probeTimer -= dt;
    if (this.probeTimer <= 0 && !this.probing) {
      this.probeTimer = 0.2;
      this.probe(renderer);
    }
  }
}
