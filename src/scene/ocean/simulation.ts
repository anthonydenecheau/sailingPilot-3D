import * as THREE from 'three';
import { CASCADES, N, G } from './spectrum';

/**
 * Calcul GPU de l'océan FFT, pour chaque cascade et à chaque image :
 *  1. évolution temporelle du spectre h̃(k,t) et de ses dérivées (déplacement horizontal,
 *     pentes, dérivées du déplacement) — 8 champs réels rangés dans 2 textures complexes ;
 *  2. FFT inverse 2D (log2(N) passes horizontales + verticales, algorithme de Stockham) ;
 *  3. assemblage : texture de déplacement (vertex shader) et texture de pentes + écume
 *     (fragment shader). L'écume s'accumule d'une image à l'autre là où la surface se replie
 *     (jacobien < seuil) puis s'estompe : c'est le déferlement.
 */
const LOG2N = Math.log2(N);

const quadVertex = /* glsl */ `
  varying vec2 vUv;
  void main() { vUv = uv; gl_Position = vec4(position.xy, 0.0, 1.0); }
`;

const spectrumFragment = /* glsl */ `
  precision highp float;
  uniform sampler2D uH0;
  uniform float uSize;
  uniform float uTime;
  uniform float uChop;
  uniform int uPart;
  const float N = ${N}.0;
  const float G = ${G};

  vec2 cmul(vec2 a, vec2 b) { return vec2(a.x * b.x - a.y * b.y, a.x * b.y + a.y * b.x); }
  vec2 ci(vec2 a) { return vec2(-a.y, a.x); } // multiplication par i

  void main() {
    vec2 n = floor(gl_FragCoord.xy);
    vec2 m = vec2(n.x < N * 0.5 ? n.x : n.x - N, n.y < N * 0.5 ? n.y : n.y - N);
    vec2 k = 6.28318530718 * m / uSize;
    float kl = length(k);
    if (kl < 1e-6) { gl_FragColor = vec4(0.0); return; }
    vec4 h0 = texture2D(uH0, (n + 0.5) / N);
    float w = sqrt(G * kl);
    vec2 e = vec2(cos(w * uTime), -sin(w * uTime)); // e^{-iωt}
    vec2 h = cmul(h0.xy, e) + cmul(vec2(h0.z, -h0.w), vec2(e.x, -e.y));
    vec2 kn = k / kl;
    vec2 a; vec2 b;
    if (uPart == 0) {
      // A = h, B = Dx  |  A2 = Dz, B2 = dh/dx      (D = i·k/|k|·h : crêtes pointues)
      vec2 dx = ci(h) * kn.x;
      vec2 dz = ci(h) * kn.y;
      vec2 hx = ci(h) * k.x;
      gl_FragColor = vec4(h + ci(dx), dz + ci(hx));
    } else {
      // A = dh/dz, B = dDx/dx  |  A2 = dDz/dz, B2 = dDx/dz
      vec2 hz = ci(h) * k.y;
      vec2 dxx = -h * k.x * k.x / kl;
      vec2 dzz = -h * k.y * k.y / kl;
      vec2 dxz = -h * k.x * k.y / kl;
      gl_FragColor = vec4(hz + ci(dxx), dzz + ci(dxz));
    }
  }
`;

const fftFragment = /* glsl */ `
  precision highp float;
  uniform sampler2D uInput;
  uniform float uSub;
  uniform int uHorizontal;
  const float N = ${N}.0;
  vec2 cmul(vec2 a, vec2 b) { return vec2(a.x * b.x - a.y * b.y, a.x * b.y + a.y * b.x); }
  void main() {
    vec2 p = floor(gl_FragCoord.xy);
    float index = uHorizontal == 1 ? p.x : p.y;
    float evenIndex = floor(index / uSub) * (uSub * 0.5) + mod(index, uSub * 0.5);
    vec2 ce; vec2 co;
    if (uHorizontal == 1) { ce = vec2(evenIndex, p.y); co = vec2(evenIndex + N * 0.5, p.y); }
    else { ce = vec2(p.x, evenIndex); co = vec2(p.x, evenIndex + N * 0.5); }
    vec4 even = texture2D(uInput, (ce + 0.5) / N);
    vec4 odd = texture2D(uInput, (co + 0.5) / N);
    float ang = 6.28318530718 * index / uSub;
    vec2 tw = vec2(cos(ang), sin(ang));
    gl_FragColor = vec4(even.xy + cmul(tw, odd.xy), even.zw + cmul(tw, odd.zw));
  }
`;

const assembleFragment = /* glsl */ `
  precision highp float;
  uniform sampler2D uPart0;
  uniform sampler2D uPart1;
  uniform sampler2D uPrev;
  uniform float uChop;
  uniform float uFoamBias;
  uniform float uFoamDecay;
  uniform int uOutput;
  const float N = ${N}.0;
  void main() {
    vec2 uv = (floor(gl_FragCoord.xy) + 0.5) / N;
    vec4 p0 = texture2D(uPart0, uv); // h, Dx, Dz, dh/dx
    vec4 p1 = texture2D(uPart1, uv); // dh/dz, dDx/dx, dDz/dz, dDx/dz
    float jxx = 1.0 + uChop * p1.y;
    float jzz = 1.0 + uChop * p1.z;
    float jxz = uChop * p1.w;
    float J = jxx * jzz - jxz * jxz;
    if (uOutput == 0) {
      gl_FragColor = vec4(uChop * p0.y, p0.x, uChop * p0.z, J);
    } else {
      // Écume : injectée là où la surface se replie, puis s'estompe.
      float prev = texture2D(uPrev, uv).z;
      float inject = clamp((uFoamBias - J) * 3.0, 0.0, 1.0);
      float foam = max(prev * uFoamDecay, inject);
      gl_FragColor = vec4(p0.w / max(jxx, 0.2), p1.x / max(jzz, 0.2), foam, J);
    }
  }
`;

function rt(type: THREE.TextureDataType, opts: Partial<THREE.RenderTargetOptions> = {}) {
  return new THREE.WebGLRenderTarget(N, N, {
    type,
    format: THREE.RGBAFormat,
    depthBuffer: false,
    minFilter: THREE.NearestFilter,
    magFilter: THREE.NearestFilter,
    generateMipmaps: false,
    ...opts,
  });
}

interface CascadeGpu {
  h0: THREE.DataTexture;
  /** [partie][ping/pong] */
  work: THREE.WebGLRenderTarget[][];
  disp: THREE.WebGLRenderTarget;
  deriv: THREE.WebGLRenderTarget[];
  derivIndex: number;
}

export class OceanSimulation {
  /** Taux de « crêtes pointues » (déplacement horizontal). */
  chop = 1.0;
  /** Seuil de déferlement sur le jacobien (plus haut = plus d'écume). */
  foamBias = 0.5;
  /** Durée de vie de l'écume (s). */
  foamLife = 2.5;

  private cascades: CascadeGpu[];
  private scene = new THREE.Scene();
  private cam = new THREE.OrthographicCamera(-1, 1, 1, -1, 0, 1);
  private quad: THREE.Mesh;
  private specMat: THREE.ShaderMaterial;
  private fftMat: THREE.ShaderMaterial;
  private asmMat: THREE.ShaderMaterial;

  constructor(renderer: THREE.WebGLRenderer) {
    // Les FFT ont besoin de flottants 32 bits ; repli sur 16 bits si non supporté.
    const gl = renderer.getContext();
    const fullFloat = !!gl.getExtension('EXT_color_buffer_float');
    const workType = fullFloat ? THREE.FloatType : THREE.HalfFloatType;
    const sampled = (): Partial<THREE.RenderTargetOptions> => ({
      wrapS: THREE.RepeatWrapping,
      wrapT: THREE.RepeatWrapping,
      minFilter: THREE.LinearFilter,
      magFilter: THREE.LinearFilter,
    });
    this.cascades = CASCADES.map(() => {
      const h0 = new THREE.DataTexture(new Float32Array(N * N * 4), N, N, THREE.RGBAFormat, THREE.FloatType);
      h0.minFilter = h0.magFilter = THREE.NearestFilter;
      h0.needsUpdate = true;
      return {
        h0,
        work: [
          [rt(workType), rt(workType)],
          [rt(workType), rt(workType)],
        ],
        disp: rt(THREE.HalfFloatType, sampled()),
        deriv: [0, 1].map(() =>
          rt(THREE.HalfFloatType, { ...sampled(), minFilter: THREE.LinearMipmapLinearFilter, generateMipmaps: true, anisotropy: 4 }),
        ),
        derivIndex: 0,
      };
    });
    this.specMat = new THREE.ShaderMaterial({
      vertexShader: quadVertex,
      fragmentShader: spectrumFragment,
      uniforms: { uH0: { value: null }, uSize: { value: 1 }, uTime: { value: 0 }, uChop: { value: 1 }, uPart: { value: 0 } },
    });
    this.fftMat = new THREE.ShaderMaterial({
      vertexShader: quadVertex,
      fragmentShader: fftFragment,
      uniforms: { uInput: { value: null }, uSub: { value: 2 }, uHorizontal: { value: 1 } },
    });
    this.asmMat = new THREE.ShaderMaterial({
      vertexShader: quadVertex,
      fragmentShader: assembleFragment,
      uniforms: {
        uPart0: { value: null },
        uPart1: { value: null },
        uPrev: { value: null },
        uChop: { value: 1 },
        uFoamBias: { value: 0.5 },
        uFoamDecay: { value: 0.98 },
        uOutput: { value: 0 },
      },
    });
    for (const m of [this.specMat, this.fftMat, this.asmMat]) m.depthTest = m.depthWrite = false;
    this.quad = new THREE.Mesh(new THREE.PlaneGeometry(2, 2), this.specMat);
    this.quad.frustumCulled = false;
    this.scene.add(this.quad);
  }

  setH0(cascade: number, data: Float32Array) {
    const tex = this.cascades[cascade].h0;
    (tex.image.data as Float32Array).set(data);
    tex.needsUpdate = true;
  }

  /** Cible de rendu du déplacement (relue par les embruns pour trouver les crêtes qui déferlent). */
  displacementTarget(i: number): THREE.WebGLRenderTarget {
    return this.cascades[i].disp;
  }

  displacement(i: number): THREE.Texture {
    return this.cascades[i].disp.texture;
  }

  derivatives(i: number): THREE.Texture {
    const c = this.cascades[i];
    return c.deriv[c.derivIndex].texture;
  }

  private pass(renderer: THREE.WebGLRenderer, mat: THREE.ShaderMaterial, target: THREE.WebGLRenderTarget) {
    this.quad.material = mat;
    renderer.setRenderTarget(target);
    renderer.render(this.scene, this.cam);
  }

  update(renderer: THREE.WebGLRenderer, time: number, dt: number) {
    const prevTarget = renderer.getRenderTarget();
    const prevAutoClear = renderer.autoClear;
    renderer.autoClear = false;
    this.asmMat.uniforms.uChop.value = this.chop;
    this.asmMat.uniforms.uFoamBias.value = this.foamBias;
    this.asmMat.uniforms.uFoamDecay.value = Math.exp(-dt / this.foamLife);

    CASCADES.forEach((c, i) => {
      const g = this.cascades[i];
      for (let part = 0; part < 2; part++) {
        const [a, b] = g.work[part];
        const su = this.specMat.uniforms;
        su.uH0.value = g.h0;
        su.uSize.value = c.size;
        su.uTime.value = time;
        su.uPart.value = part;
        this.pass(renderer, this.specMat, a);
        // FFT : horizontal puis vertical, ping-pong a → b → a…
        let src = a;
        let dst = b;
        for (const horizontal of [1, 0]) {
          for (let s = 1; s <= LOG2N; s++) {
            this.fftMat.uniforms.uInput.value = src.texture;
            this.fftMat.uniforms.uSub.value = 2 ** s;
            this.fftMat.uniforms.uHorizontal.value = horizontal;
            this.pass(renderer, this.fftMat, dst);
            [src, dst] = [dst, src];
          }
        }
        // 2·log2(N) passes (nombre pair) : le résultat revient dans a.
      }
      const au = this.asmMat.uniforms;
      au.uPart0.value = g.work[0][0].texture;
      au.uPart1.value = g.work[1][0].texture;
      au.uOutput.value = 0;
      this.pass(renderer, this.asmMat, g.disp);
      const prev = g.deriv[g.derivIndex];
      const next = g.deriv[1 - g.derivIndex];
      au.uPrev.value = prev.texture;
      au.uOutput.value = 1;
      this.pass(renderer, this.asmMat, next);
      g.derivIndex = 1 - g.derivIndex;
    });

    renderer.setRenderTarget(prevTarget);
    renderer.autoClear = prevAutoClear;
  }
}
