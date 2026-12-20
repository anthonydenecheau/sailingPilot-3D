import * as THREE from 'three';
import type { Palette } from './environment';

/**
 * Matériau commun aux particules d'eau (embruns d'étrave, embruns de crête).
 *
 * - taille en mètres, convertie en pixels selon la distance ;
 * - les points trop petits deviennent plus transparents plutôt que plus petits (pas de scintillement) ;
 * - diffusion vers l'avant : vues à contre-jour, les gouttes s'illuminent de la couleur du soleil
 *   (ou de la lune), comme les vrais embruns.
 *
 * Attributs attendus : position, aSize (m), aAlpha.
 */
const vertex = /* glsl */ `
  attribute float aSize;
  attribute float aAlpha;
  varying float vAlpha;
  varying float vScatter;
  uniform float uScale;
  uniform vec3 uLightDir;
  void main() {
    vec4 wp = modelMatrix * vec4(position, 1.0);
    vec4 mv = viewMatrix * wp;
    vec3 viewDir = normalize(wp.xyz - cameraPosition);
    float c = max(dot(viewDir, -uLightDir), 0.0);
    vScatter = pow(c, 6.0) * 1.5 + pow(c, 40.0) * 3.0;
    float px = aSize * uScale / -mv.z;
    gl_PointSize = clamp(px, 1.0, 96.0);
    vAlpha = aAlpha * clamp(px, 0.0, 1.0);
    gl_Position = projectionMatrix * mv;
  }
`;

const fragment = /* glsl */ `
  uniform vec3 uColor;
  uniform vec3 uLightColor;
  uniform vec3 uGlow;
  varying float vAlpha;
  varying float vScatter;
  void main() {
    vec2 c = gl_PointCoord - 0.5;
    float r = dot(c, c) * 4.0;
    if (r > 1.0) discard;
    float a = vAlpha * (1.0 - r) * (1.0 - r);
    gl_FragColor = vec4(uColor + uLightColor * vScatter + uGlow, a);
    #include <tonemapping_fragment>
    #include <colorspace_fragment>
  }
`;

export function createParticleMaterial(): THREE.ShaderMaterial {
  return new THREE.ShaderMaterial({
    vertexShader: vertex,
    fragmentShader: fragment,
    transparent: true,
    depthWrite: false,
    uniforms: {
      uColor: { value: new THREE.Color(1, 1, 1) },
      uLightColor: { value: new THREE.Color(0, 0, 0) },
      // Direction de l'astre vers lequel on regarde (vers le soleil).
      uLightDir: { value: new THREE.Vector3(0, -1, 0) },
      uScale: { value: 800 },
      // Lueur propre des gouttes (bioluminescence d'un thème, la nuit).
      uGlow: { value: new THREE.Color(0, 0, 0) },
    },
  });
}

const _size = new THREE.Vector2();

/** Couleur diffuse (ciel + astre) et diffusion vers l'avant ; à appeler à chaque image. */
export function updateParticleMaterial(mat: THREE.ShaderMaterial, palette: Palette, renderer: THREE.WebGLRenderer) {
  const u = mat.uniforms;
  u.uColor.value
    .copy(palette.ambient)
    .multiplyScalar(1.3)
    .add(palette.sunLight.clone().multiplyScalar(0.45))
    .add(palette.moonLight.clone().multiplyScalar(0.5));
  const sunUp = palette.sunDir.y > -0.05;
  // Le shader compare la direction de visée avec -uLightDir : on y met l'opposé de la direction de l'astre.
  u.uLightDir.value.copy(sunUp ? palette.sunDir : palette.moonDir).negate();
  u.uLightColor.value.copy(sunUp ? palette.sunLight : palette.moonLight).multiplyScalar(0.18);
  u.uScale.value = renderer.getDrawingBufferSize(_size).y * 0.9;
}
