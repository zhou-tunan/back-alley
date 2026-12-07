import * as THREE from 'three';
import {
  BlendFunction,
  BloomEffect,
  ChromaticAberrationEffect,
  Effect,
  EffectComposer,
  EffectPass,
  NoiseEffect,
  RenderPass,
  SMAAEffect,
  SMAAPreset,
  ToneMappingEffect,
  ToneMappingMode,
  VignetteEffect,
} from 'postprocessing';
import { N8AOPostPass } from 'n8ao';
import { DYNAMIC_RES, DEFAULT_QUALITY, QUALITY } from './config.js';
import { createReflection } from './wet.js';

class ExposureEffect extends Effect {
  constructor(exposure) {
    super(
      'ExposureEffect',
      /* glsl */ `
        uniform float uExposure;
        void mainImage(const in vec4 inputColor, const in vec2 uv, out vec4 outputColor) {
          outputColor = vec4(inputColor.rgb * uExposure, inputColor.a);
        }`,
      { uniforms: new Map([['uExposure', new THREE.Uniform(exposure)]]) },
    );
  }
}

// Display-referred grade after tone mapping: contrast around mid grey, saturation, cool shadows / warm highlights.
class GradeEffect extends Effect {
  constructor() {
    super(
      'GradeEffect',
      /* glsl */ `
        uniform float uContrast;
        uniform float uSaturation;
        uniform vec3 uShadowTint;
        uniform vec3 uHighlightTint;
        void mainImage(const in vec4 inputColor, const in vec2 uv, out vec4 outputColor) {
          vec3 c = max(inputColor.rgb, 0.0);
          float luma = dot(c, vec3(0.2126, 0.7152, 0.0722));
          c = mix(vec3(luma), c, uSaturation);
          c = max((c - 0.18) * uContrast + 0.18, 0.0);
          c *= mix(uShadowTint, uHighlightTint, smoothstep(0.0, 0.55, luma));
          outputColor = vec4(c, inputColor.a);
        }`,
      {
        uniforms: new Map([
          ['uContrast', new THREE.Uniform(1.12)],
          ['uSaturation', new THREE.Uniform(1.18)],
          ['uShadowTint', new THREE.Uniform(new THREE.Vector3(0.93, 0.99, 1.08))],
          ['uHighlightTint', new THREE.Uniform(new THREE.Vector3(1.04, 1.0, 0.95))],
        ]),
      },
    );
  }
}

// sRGB transfer function. Applied at the end of the grade so that anti-aliasing and grain work on the
// values the screen will actually show.
class EncodeEffect extends Effect {
  constructor() {
    super(
      'EncodeEffect',
      /* glsl */ `
        void mainImage(const in vec4 inputColor, const in vec2 uv, out vec4 outputColor) {
          vec3 c = clamp(inputColor.rgb, 0.0, 1.0);
          outputColor = vec4(mix(c * 12.92, 1.055 * pow(c, vec3(1.0 / 2.4)) - 0.055, step(vec3(0.0031308), c)), inputColor.a);
        }`,
    );
  }
}

// Frame: planar reflection (optional) -> HDR scene -> ambient occlusion -> weapon on a cleared depth buffer
// -> exposure, bloom, tone mapping, grade, vignette -> anti-aliasing, grain.
export function createPipeline(canvas, scene, camera, wetness) {
  const renderer = new THREE.WebGLRenderer({ canvas, antialias: false, depth: false, stencil: false, powerPreference: 'high-performance' });
  renderer.setPixelRatio(1);
  renderer.outputColorSpace = THREE.SRGBColorSpace;
  renderer.toneMapping = THREE.NoToneMapping; // tone mapping happens in the post chain
  renderer.toneMappingExposure = 1;
  renderer.shadowMap.enabled = true;
  renderer.shadowMap.type = THREE.PCFShadowMap; // r186+ : PCFShadowMap is the soft filter, PCFSoftShadowMap was removed
  renderer.shadowMap.autoUpdate = false; // each light decides when its own shadow map refreshes
  renderer.info.autoReset = false;

  const weaponCamera = new THREE.PerspectiveCamera(50, 1, 0.01, 8);
  weaponCamera.layers.set(1);
  scene.add(weaponCamera);
  camera.layers.enable(2); // layer 2: rain, sparks, light cones - drawn by the main camera only

  const reflection = createReflection();
  wetness.uniforms.uReflMap.value = reflection.target.texture;
  wetness.uniforms.uReflMatrix.value = reflection.matrix;

  const composer = new EffectComposer(renderer, { frameBufferType: THREE.HalfFloatType, multisampling: 0 });
  composer.addPass(new RenderPass(scene, camera));

  const aoPass = new N8AOPostPass(scene, camera, 1, 1);
  Object.assign(aoPass.configuration, {
    aoRadius: 0.9,
    distanceFalloff: 1.0,
    intensity: 2.8,
    color: new THREE.Color(0, 0, 0),
    denoiseSamples: 4,
    denoiseRadius: 10,
    depthAwareUpsampling: true,
    gammaCorrection: false, // not the last pass: the chain encodes afterwards
  });
  composer.addPass(aoPass);

  const weaponPass = new RenderPass(scene, weaponCamera);
  weaponPass.clearPass.setClearFlags(false, true, false);
  weaponPass.ignoreBackground = true;
  composer.addPass(weaponPass);

  const exposure = new ExposureEffect(1);
  const bloom = new BloomEffect({ mipmapBlur: true, luminanceThreshold: 1.0, luminanceSmoothing: 0.35, intensity: 0.85, radius: 0.74, levels: 7 });
  const toneMapping = new ToneMappingEffect({ mode: ToneMappingMode.AGX ?? ToneMappingMode.ACES_FILMIC });
  const grade = new GradeEffect();
  const encode = new EncodeEffect();
  const vignette = new VignetteEffect({ offset: 0.26, darkness: 0.58 });
  const chroma = new ChromaticAberrationEffect({ offset: new THREE.Vector2(0.0007, 0.0007), radialModulation: true, modulationOffset: 0.35 });
  const noise = new NoiseEffect({ blendFunction: BlendFunction.OVERLAY });
  noise.blendMode.opacity.value = 0.2;

  let qualityName = DEFAULT_QUALITY;
  let quality = QUALITY[qualityName];
  let postPasses = [];
  let scale = 1;
  let pixelHeight = 1;
  let sizeDirty = true;
  let appliedWidth = 0;
  let appliedHeight = 0;
  let appliedAspect = 0;

  function buildPostPasses() {
    for (const pass of postPasses) composer.removePass(pass);
    // A pass can hold one convolution effect, and a convolution effect reads the pass input rather than what
    // came before it. So the aberration goes first, on the raw HDR scene, and the grade follows it.
    // A disabled bloom is left out of the chain entirely: its mip blur still costs passes when it is only
    // faded to zero.
    const effects = quality.bloom
      ? [chroma, exposure, bloom, toneMapping, grade, vignette]
      : [chroma, exposure, toneMapping, grade, vignette];
    if (quality.smaa) {
      postPasses = [new EffectPass(camera, ...effects, encode), new EffectPass(camera, new SMAAEffect({ preset: SMAAPreset.MEDIUM }), noise)];
      postPasses[1].fullscreenMaterial.encodeOutput = false; // already display-encoded by the pass before
    } else {
      postPasses = [new EffectPass(camera, ...effects, noise)];
    }
    for (const pass of postPasses) composer.addPass(pass);
  }

  // Changing the size of the canvas clears its drawing buffer. A resize that lands after a frame has been
  // drawn therefore presents that frame as a black screen, so a resize is only recorded here and applied at
  // the start of the next frame, right before the scene is drawn over the cleared buffer.
  function requestResize() {
    sizeDirty = true;
  }

  function applySize() {
    if (!sizeDirty) return;
    sizeDirty = false;
    const width = window.innerWidth;
    const height = window.innerHeight;
    const cap = Math.sqrt(quality.maxPixels / (width * height));
    const factor = Math.min(1, cap) * scale;
    const renderWidth = Math.max(2, Math.round(width * factor));
    const renderHeight = Math.max(2, Math.round(height * factor));
    if (width / height !== appliedAspect) {
      appliedAspect = width / height;
      camera.aspect = appliedAspect;
      camera.updateProjectionMatrix();
      weaponCamera.aspect = appliedAspect;
      weaponCamera.updateProjectionMatrix();
    }
    // Nothing to reallocate: leave the canvas (and the frame in it) alone.
    if (renderWidth === appliedWidth && renderHeight === appliedHeight) return;
    appliedWidth = renderWidth;
    appliedHeight = renderHeight;
    pixelHeight = renderHeight;
    renderer.setSize(renderWidth, renderHeight, false);
    composer.setSize(renderWidth, renderHeight, false);
    if (quality.reflection > 0) reflection.setSize(renderWidth * quality.reflection, renderHeight * quality.reflection);
  }

  function setQuality(name) {
    if (!QUALITY[name]) return;
    qualityName = name;
    quality = QUALITY[name];
    aoPass.enabled = quality.ao;
    aoPass.configuration.aoSamples = quality.aoSamples;
    aoPass.configuration.halfRes = quality.aoHalfRes;
    bloom.blendMode.opacity.value = quality.bloom ? 0.85 : 0;
    // A preset may allow a lower internal resolution than the one in use; never the other way round.
    scale = Math.max(scale, quality.minScale ?? DYNAMIC_RES.minScale);
    buildPostPasses();
    requestResize();
    // The new chain compiles and the shadow maps are rebuilt over the next frames; those frames say nothing
    // about the steady frame rate.
    sincePreset = 0;
    sampleTime = 0;
    sampleFrames = 0;
    slowSamples = 0;
    fastSamples = 0;
  }

  // Dynamic resolution: nudge the internal render size to hold the target frame rate. Every change
  // reallocates the whole chain, so it is rate limited: a step down needs two slow samples in a row, a step
  // up several fast ones, and a step up that has to be taken back soon after makes the next one wait longer.
  const ADAPT = { downAfter: 2, upAfter: 4, upAfterMax: 16, settle: 1.5, downCooldown: 1, upCooldown: 2 };
  let sampleTime = 0;
  let sampleFrames = 0;
  let slowSamples = 0;
  let fastSamples = 0;
  let sinceChange = 0;
  let sincePreset = 0;
  let sinceUp = Infinity;
  let upNeeded = ADAPT.upAfter;

  function adapt(dt) {
    sinceChange += dt;
    sincePreset += dt;
    sinceUp += dt;
    if (sincePreset < ADAPT.settle) return;
    sampleTime += dt;
    sampleFrames += 1;
    if (sampleTime < DYNAMIC_RES.interval) return;
    const fps = sampleFrames / sampleTime;
    sampleTime = 0;
    sampleFrames = 0;
    const target = quality.targetFps ?? DYNAMIC_RES.targetFps;
    const minScale = quality.minScale ?? DYNAMIC_RES.minScale;
    if (fps < target * 0.93) {
      slowSamples += 1;
      fastSamples = 0;
    } else if (fps > target * 1.25) {
      fastSamples += 1;
      slowSamples = 0;
    } else {
      slowSamples = 0;
      fastSamples = 0;
    }

    let next = scale;
    if (slowSamples >= ADAPT.downAfter && sinceChange >= ADAPT.downCooldown && scale > minScale) {
      // Far below the target the small step would take ages to arrive; take three at once.
      next = scale - (fps < target * 0.6 ? DYNAMIC_RES.step * 3 : DYNAMIC_RES.step);
      slowSamples = 0;
      // The last step up did not hold: make the next one wait twice as long (up to a limit).
      if (sinceUp < 10) upNeeded = Math.min(upNeeded * 2, ADAPT.upAfterMax);
      sinceUp = Infinity;
    } else if (fastSamples >= upNeeded && sinceChange >= ADAPT.upCooldown && scale < DYNAMIC_RES.maxScale) {
      next = scale + DYNAMIC_RES.step;
      fastSamples = 0;
      sinceUp = 0;
    }
    const clamped = THREE.MathUtils.clamp(next, minScale, DYNAMIC_RES.maxScale);
    if (clamped === scale) return;
    scale = clamped;
    sinceChange = 0;
    requestResize();
  }

  // A lost context (a driver reset on a weak or overheating GPU) leaves a black canvas. three.js rebuilds
  // its own state when the context comes back; the game is told so it can recover.
  let contextLost = false;
  const contextListeners = [];
  canvas.addEventListener('webglcontextlost', (event) => {
    event.preventDefault();
    contextLost = true;
    for (const listener of contextListeners) listener(true);
  });
  canvas.addEventListener('webglcontextrestored', () => {
    contextLost = false;
    for (const listener of contextListeners) listener(false);
  });

  function render(dt, hiddenInReflection = []) {
    if (contextLost) return;
    applySize(); // before anything is drawn, so the cleared canvas is covered by this very frame
    renderer.info.reset();
    renderer.shadowMap.needsUpdate = true; // opens the gate; lights with shadow.autoUpdate = false still skip
    camera.updateMatrixWorld();
    weaponCamera.position.copy(camera.position);
    weaponCamera.quaternion.copy(camera.quaternion);
    weaponCamera.updateMatrixWorld();

    const mirror = quality.reflection > 0 && reflection.update(camera);
    wetness.uniforms.uReflOn.value = mirror ? 1 : 0;
    if (mirror) reflection.render(renderer, scene, hiddenInReflection);

    composer.render(dt);
    adapt(dt);
  }

  buildPostPasses();
  requestResize();
  window.addEventListener('resize', requestResize);

  return {
    renderer,
    composer,
    weaponCamera,
    aoPass,
    exposure,
    render,
    resize: requestResize,
    setQuality,
    onContextChange(listener) {
      contextListeners.push(listener);
    },
    get contextLost() {
      return contextLost;
    },
    get quality() {
      return quality;
    },
    get qualityName() {
      return qualityName;
    },
    get pixelHeight() {
      return pixelHeight;
    },
    get scale() {
      return scale;
    },
    info() {
      const { render: stats, memory, programs } = renderer.info;
      return {
        calls: stats.calls,
        triangles: stats.triangles,
        textures: memory.textures,
        geometries: memory.geometries,
        programs: programs?.length ?? 0,
        width: renderer.domElement.width,
        height: renderer.domElement.height,
        scale,
      };
    },
  };
}
