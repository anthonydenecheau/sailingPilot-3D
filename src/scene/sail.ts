import * as THREE from 'three';
import type { Palette } from './environment';

/**
 * Voile paramétrique : une surface entre un guindant (point d'amure → point de drisse)
 * et une chute, avec du creux, du vrillage et un faseyement quand elle n'est pas portée.
 * Les sommets sont recalculés à chaque image (quelques centaines de points).
 *
 * Lisibilité sous tous les angles :
 *  - tissu translucide : vu à contre-jour, la voile s'éclaire au lieu de devenir un aplat sombre ;
 *  - lattes, guindant, chute et bordure dessinés : la voile se lit même vue presque par la tranche.
 *
 * Repère bateau : X = tribord, Y = haut, -Z = avant.
 */
export interface SailShape {
  tack: THREE.Vector3;
  head: THREE.Vector3;
  footChord: number;
  headChord: number;
  /** Creux relatif (profondeur / corde). */
  camber: number;
  /** Rond de chute (grand-voile à corne carrée). */
  roach?: number;
  /** Les voiles de portant (spi) gonflent aussi vers l'avant. */
  bulgeForward?: number;
  /** Hauteurs relatives des lattes (grand-voile). */
  battens?: number[];
}

const ROWS = 24;
const COLS = 12;

/** Éclairage partagé par toutes les voiles (mis à jour à chaque image par la boucle principale). */
export const sailLighting = {
  /** Direction du soleil (ou de la lune la nuit) en repère caméra. */
  dirView: { value: new THREE.Vector3(0, 1, 0) },
  color: { value: new THREE.Color(1, 1, 1) },
  /**
   * Avance vers le soleil du point testé dans la carte d'ombre (fraction de la profondeur de la carte) :
   * une toile si fine, vue presque par la tranche, se ferait sinon de l'ombre à elle-même (rayures mouvantes).
   */
  shadowLift: { value: 0 },
};

const _dir = new THREE.Vector3();
/** À appeler à chaque image : la source dominante (soleil, sinon lune) passée en repère caméra. */
export function updateSailLighting(p: Palette, camera: THREE.Camera) {
  const sunUp = p.sunDir.y > -0.05;
  _dir.copy(sunUp ? p.sunDir : p.moonDir).transformDirection(camera.matrixWorldInverse);
  sailLighting.dirView.value.copy(_dir);
  sailLighting.color.value.copy(sunUp ? p.sunLight : p.moonLight);
}

/** Matériau de voile : diffus classique + lumière transmise à travers le tissu. */
/**
 * @param map texture de la voile (thème : dégradé, logos, pièces, effilochage)
 */
export function sailMaterial(color: THREE.ColorRepresentation, translucency: number, map: THREE.Texture | null = null): THREE.MeshStandardMaterial {
  const m = new THREE.MeshStandardMaterial({
    color: map ? '#ffffff' : color,
    map,
    // Toile effilochée : les encoches transparentes de la texture découpent la voile.
    alphaTest: map ? 0.5 : 0,
    roughness: 0.75,
    side: THREE.DoubleSide,
    polygonOffset: true,
    polygonOffsetFactor: 1,
    polygonOffsetUnits: 1,
  });
  m.onBeforeCompile = (shader) => {
    shader.uniforms.uSailLightDir = sailLighting.dirView;
    shader.uniforms.uSailLightColor = sailLighting.color;
    shader.uniforms.uTranslucency = { value: translucency };
    shader.uniforms.uShadowLift = sailLighting.shadowLift;
    shader.vertexShader = shader.vertexShader
      .replace('#include <common>', '#include <common>\nuniform float uShadowLift;')
      .replace(
        '#include <shadowmap_vertex>',
        `#include <shadowmap_vertex>
        #if defined( USE_SHADOWMAP ) && NUM_DIR_LIGHT_SHADOWS > 0
          if (uShadowLift > 0.0) vDirectionalShadowCoord[0] = directionalShadowMatrix[0] * worldPosition - vec4(0.0, 0.0, uShadowLift, 0.0);
        #endif`,
      );
    shader.fragmentShader = shader.fragmentShader
      .replace(
        '#include <common>',
        '#include <common>\nuniform vec3 uSailLightDir;\nuniform vec3 uSailLightColor;\nuniform float uTranslucency;',
      )
      .replace(
        '#include <lights_fragment_end>',
        `#include <lights_fragment_end>
        {
          // Lumière qui traverse la voile : forte quand la source est derrière la face vue.
          float back = max(dot(-normal, uSailLightDir), 0.0);
          reflectedLight.indirectDiffuse += uSailLightColor * diffuseColor.rgb * (0.15 + 0.85 * back) * uTranslucency;
        }`,
      );
  };
  m.customProgramCacheKey = () => 'sail';
  return m;
}

/** Profil de creux : maximum vers 40 % de la corde (entrée ronde, sortie plate), comme une vraie voile. */
const PROFILE_NORM = 1 / ((1 / 2.4) * Math.pow(1 - 1 / 2.4, 1.4));
const profile = (u: number) => u * Math.pow(1 - u, 1.4) * PROFILE_NORM;

export class SailMesh {
  readonly mesh: THREE.Mesh;
  /** Lattes et bords de la voile. */
  readonly edges: THREE.LineSegments;
  private geo: THREE.BufferGeometry;
  private edgeGeo: THREE.BufferGeometry;
  private pos: Float32Array;

  constructor(
    public shape: SailShape,
    material: THREE.Material,
    edgeMaterial: THREE.LineBasicMaterial,
  ) {
    this.geo = new THREE.BufferGeometry();
    this.pos = new Float32Array((ROWS + 1) * (COLS + 1) * 3);
    const attr = new THREE.BufferAttribute(this.pos, 3).setUsage(THREE.DynamicDrawUsage);
    this.geo.setAttribute('position', attr);
    // Coordonnées de texture : u = guindant → chute, v = bordure → têtière.
    const uv = new Float32Array((ROWS + 1) * (COLS + 1) * 2);
    for (let i = 0, k = 0; i <= ROWS; i++) for (let j = 0; j <= COLS; j++) {
      uv[k++] = j / COLS;
      uv[k++] = i / ROWS;
    }
    this.geo.setAttribute('uv', new THREE.BufferAttribute(uv, 2));
    const idx: number[] = [];
    for (let i = 0; i < ROWS; i++) {
      for (let j = 0; j < COLS; j++) {
        const a = i * (COLS + 1) + j;
        const b = a + 1;
        const c = a + COLS + 1;
        const d = c + 1;
        idx.push(a, c, b, b, c, d);
      }
    }
    this.geo.setIndex(idx);
    this.mesh = new THREE.Mesh(this.geo, material);
    this.mesh.castShadow = true;
    this.mesh.receiveShadow = true;
    this.mesh.frustumCulled = false;

    // Les traits partagent les sommets de la surface : ils suivent la voile sans calcul supplémentaire.
    const v = (i: number, j: number) => i * (COLS + 1) + j;
    const lines: number[] = [];
    for (let i = 0; i < ROWS; i++) lines.push(v(i, 0), v(i + 1, 0), v(i, COLS), v(i + 1, COLS)); // guindant, chute
    for (let j = 0; j < COLS; j++) lines.push(v(0, j), v(0, j + 1)); // bordure
    for (const h of shape.battens ?? []) {
      const i = Math.round(h * ROWS);
      for (let j = 0; j < COLS; j++) lines.push(v(i, j), v(i, j + 1));
    }
    this.edgeGeo = new THREE.BufferGeometry();
    this.edgeGeo.setAttribute('position', attr);
    this.edgeGeo.setIndex(lines);
    this.edges = new THREE.LineSegments(this.edgeGeo, edgeMaterial);
    this.edges.frustumCulled = false;
  }

  /**
   * @param angle angle de la voile par rapport à l'axe du bateau (°, positif = voile sur tribord)
   * @param twist vrillage supplémentaire en tête (°)
   * @param luff 0..1 : intensité du faseyement
   * @param pressure -1 (molle) … +1 (rafale) : la voile se creuse et se tend dans la rafale
   * @param leech vibration de la chute (vent fort, rafale)
   */
  update(angle: number, twist: number, luff: number, time: number, pressure = 0, leech = 0) {
    const s = this.shape;
    const side = angle >= 0 ? 1 : -1;
    const filled = Math.min(1, Math.abs(angle) / 4) * (1 - luff * 0.7) * (1 + 0.14 * THREE.MathUtils.clamp(pressure, -1, 1.3));
    const p = this.pos;
    const L = new THREE.Vector3();
    let k = 0;
    for (let i = 0; i <= ROWS; i++) {
      const h = i / ROWS;
      L.lerpVectors(s.tack, s.head, h);
      const roach = (s.roach ?? 0) * Math.sin(Math.PI * h) * s.footChord;
      const chord = s.footChord * (1 - h) + s.headChord * h + roach;
      const th = THREE.MathUtils.degToRad(Math.abs(angle) + twist * h);
      const cx = side * Math.sin(th);
      const cz = Math.cos(th);
      const px = side * Math.cos(th);
      const pz = -Math.sin(th);
      const camberH = s.camber * chord * (0.6 + 0.4 * Math.sin(Math.PI * Math.min(1, h * 1.2))) * filled;
      for (let j = 0; j <= COLS; j++) {
        const u = j / COLS;
        let depth = camberH * profile(u);
        if (luff > 0) depth += Math.sin(time * 9 + u * 7 + h * 5) * 0.06 * chord * u * luff;
        // Chute qui vibre : onde rapide sur l'arrière de la voile, plus forte en haut.
        if (leech > 0) {
          const u4 = u * u * u * u;
          depth += Math.sin(time * 23 + h * 17 - u * 4) * 0.014 * chord * u4 * u * leech * (0.5 + 0.5 * h);
        }
        const fwd = (s.bulgeForward ?? 0) * chord * Math.sin(Math.PI * u) * Math.sin(Math.PI * h) * filled;
        p[k++] = L.x + cx * chord * u + px * depth;
        p[k++] = L.y + fwd * 0.2;
        p[k++] = L.z + cz * chord * u + pz * depth - fwd;
      }
    }
    this.geo.attributes.position.needsUpdate = true;
    this.geo.computeVertexNormals();
  }

  set visible(v: boolean) {
    this.mesh.visible = v;
    this.edges.visible = v;
  }

  dispose() {
    this.geo.dispose();
    this.edgeGeo.dispose();
  }
}
