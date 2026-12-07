import * as THREE from 'three';
import { DEFAULT_QUALITY, DYNAMIC_RES, PLAYER, QUALITY } from './config.js';
import { loadAssets } from './assets.js';
import { buildLevel } from './level.js';
import { createWetness } from './wet.js';
import { createPipeline } from './renderer.js';
import { createPhysics, PHYSICS_STEP } from './physics.js';
import { setupEnvironment } from './environment.js';
import { createFx } from './fx.js';
import { createTargets } from './targets.js';
import { createWeapon } from './weapon.js';
import { createPlayer } from './player.js';
import { createInput } from './input.js';
import { createAudio } from './audio.js';
import { createHud } from './hud.js';
import { createLadder } from './ladder.js';
import { createDummies } from './dummies.js';

const element = (id) => document.getElementById(id);
const canvas = element('view');
const overlay = element('overlay');
const status = element('overlay-status');
const fill = element('overlay-fill');
const startButton = element('overlay-start');
const help = element('overlay-help');
const hudRoot = element('hud');

const nextFrame = () => new Promise((resolve) => requestAnimationFrame(() => resolve()));

// Runtime errors after start-up would otherwise only reach the console, behind a black screen.
const shownErrors = new Set();
// The banner is a heads-up, not a permanent overlay: it fades out on its own this long after the last message.
const BANNER_SECONDS = 8;
let bannerTimer = 0;
function hideError() {
  element('error-banner')?.classList.add('hidden');
}
function showError(message) {
  const text = String(message);
  if (shownErrors.has(text)) return;
  shownErrors.add(text);
  let banner = element('error-banner');
  if (!banner) {
    banner = document.createElement('pre');
    banner.id = 'error-banner';
    document.body.appendChild(banner);
  }
  banner.textContent = [...shownErrors].slice(-4).join('\n\n');
  banner.classList.remove('hidden');
  clearTimeout(bannerTimer);
  bannerTimer = setTimeout(() => {
    shownErrors.clear();
    hideError();
  }, BANNER_SECONDS * 1000);
}
window.addEventListener('error', (event) => {
  showError(`${event.message}\n${event.filename?.split('/').pop() ?? ''}:${event.lineno}:${event.colno}`);
});
window.addEventListener('unhandledrejection', (event) => {
  showError(`Unhandled rejection: ${event.reason?.stack ?? event.reason?.message ?? event.reason}`);
});
// three.js reports shader compile failures through the console; put those on screen too.
for (const level of ['error', 'warn']) {
  const original = console[level].bind(console);
  console[level] = (...args) => {
    original(...args);
    const text = args.map((value) => (typeof value === 'string' ? value : (value?.stack ?? value?.message ?? String(value)))).join(' ');
    showError(`${level}: ${text.slice(0, 1500)}`);
  };
}

function fail(error) {
  console.error(error);
  status.textContent = `Could not start: ${error?.message ?? error}`;
  status.style.color = '#e0705a';
  // A failed start is almost always a dropped or timed-out request, so offer a plain reload instead of
  // leaving a dead screen.
  startButton.hidden = false;
  startButton.textContent = 'Retry';
  startButton.onclick = () => location.reload();
}

async function boot() {
  const loadStarted = performance.now();
  let progress = { done: 0, total: 0 };
  const showProgress = () => {
    const seconds = Math.round((performance.now() - loadStarted) / 1000);
    const slow = seconds >= 20 ? ' Slow connection - still loading.' : '';
    status.textContent = `Loading ${progress.done}/${progress.total} assets - ${seconds}s.${slow}`;
  };
  // The counter ticks even while no request finishes, so a slow link never looks like a frozen page.
  const ticker = setInterval(showProgress, 1000);
  let assets;
  try {
    assets = await loadAssets((fraction, info) => {
      progress = info;
      fill.style.width = `${Math.round(fraction * 100)}%`;
      showProgress();
    });
  } finally {
    clearInterval(ticker);
  }
  status.textContent = 'Building the alley…';
  await nextFrame();

  const scene = new THREE.Scene();
  const camera = new THREE.PerspectiveCamera(72, window.innerWidth / window.innerHeight, 0.05, 300);
  camera.rotation.order = 'YXZ';
  scene.add(camera);

  const wetness = createWetness(assets.textures);
  const level = buildLevel(assets);
  scene.add(level.root);
  const patched = new Set();
  level.root.traverse((object) => {
    if (!object.isMesh) return;
    const material = object.material;
    if (patched.has(material) || material.transparent || material.emissiveIntensity > 1) return;
    patched.add(material);
    wetness.apply(material, material === level.ground.material);
  });

  const pipeline = createPipeline(canvas, scene, camera, wetness);
  // A lost graphics context (a driver reset on a weak or overheating GPU) leaves a black canvas. The pipeline
  // stops drawing until the context is back; a reload then puts everything else back in place.
  pipeline.onContextChange((lost) => {
    if (lost) {
      showError('The graphics context was lost (the GPU driver reset). Waiting for it to come back.');
      return;
    }
    let reloaded = false;
    try {
      reloaded = sessionStorage.getItem('back-alley-recovered') === '1';
      sessionStorage.setItem('back-alley-recovered', '1');
    } catch {
      // storage unavailable: fall through and reload once
    }
    if (reloaded) {
      showError('The graphics context was lost again. Reload the page to continue.');
      return;
    }
    location.reload();
  });
  const physics = await createPhysics(level);
  const environment = setupEnvironment({ scene, renderer: pipeline.renderer, assets, level, physics });
  const fx = createFx(scene, physics, environment.lamps, level.materials);
  const audio = createAudio();
  const input = createInput(canvas);
  const player = createPlayer(physics, camera, input, level.spawn);

  let sensitivity = 1;
  let autoQuality = true;
  // Texture filtering is compiled into every lit material, so it is applied by walking the scene when the
  // preset changes. (The shadow filter is deliberately left alone: switching three.js between PCF and basic
  // shadow maps at run time leaves the scene unlit, so every preset keeps the soft filter.)
  function eachMaterial(visit) {
    scene.traverse((object) => {
      const materials = Array.isArray(object.material) ? object.material : object.material ? [object.material] : [];
      for (const material of materials) visit(material);
    });
  }
  function applyTextureQuality(anisotropy) {
    eachMaterial((material) => {
      for (const value of Object.values(material)) {
        if (!value || !value.isTexture || value.anisotropy === anisotropy) continue;
        value.anisotropy = anisotropy;
        value.needsUpdate = true;
      }
    });
  }
  function applyQuality(name) {
    pipeline.setQuality(name);
    environment.setQuality(pipeline.quality);
    fx.setRainCount(pipeline.quality.rain);
    applyTextureQuality(pipeline.quality.anisotropy ?? 8);
    hud.setQuality(name);
  }
  const hud = createHud(hudRoot, {
    qualities: Object.entries(QUALITY).map(([value, preset]) => ({ value, label: preset.label })),
    quality: DEFAULT_QUALITY,
    sensitivity,
    onQuality(name) {
      autoQuality = false;
      applyQuality(name);
    },
    onSensitivity(value) {
      sensitivity = value;
      PLAYER.sensitivity = 0.0022 * value;
    },
  });
  hudRoot.classList.add('paused');
  // Bring the environment, textures and shadow filter in line with the preset the pipeline starts on.
  applyQuality(DEFAULT_QUALITY);

  const targets = createTargets({ scene, physics, level, fx, audio, hud, lamps: environment.lamps });
  // The two things that answer F (the range's screens and ammo boxes, and the ladder) each write their own
  // prompt; the range has priority, and the weapon and the ladder take the key in that order.
  const prompts = { ladder: '', range: '' };
  // The dummies refill the pistol, so they are made first and reach the weapon through this stand-in.
  const weaponProxy = {
    get ammo() {
      return weapon.ammo;
    },
    refill: () => weapon.refill(),
  };
  const dummies = createDummies({ scene, physics, assets, level, camera, input, fx, audio, hud, weapon: weaponProxy });
  const weapon = createWeapon({ assets, camera, weaponCamera: pipeline.weaponCamera, physics, player, input, fx, audio, hud, targets, dummies });
  const ladder = createLadder({
    ladder: level.ladder,
    player,
    input,
    hud: {
      setPrompt(text) {
        prompts.ladder = text;
      },
    },
    audio,
    scene,
    camera,
    assets,
  });

  player.on('step', (speed) => audio.step(speed, player.crouching));
  player.on('land', (speed) => audio.land(speed));
  player.on('jump', () => audio.jump());

  environment.setQuality(pipeline.quality);
  fx.setRainCount(pipeline.quality.rain);
  fx.setFire(environment.firePosition);
  {
    const { min, max, holes } = level.range.shelter;
    fx.setShelter(min, max.clone().sub(min), holes);
  }

  // First frame from the spawn point: lights and shadow maps come up, then the probe sees the lit alley.
  player.update(0, 1 / 60);
  pipeline.render(1 / 60);
  environment.captureProbe();
  pipeline.render(1 / 60);

  status.textContent = 'Ready';
  fill.style.width = '100%';
  startButton.hidden = false;
  help.hidden = false;

  /* ---- main loop ---- */
  let last = performance.now();
  let accumulator = 0;
  let elapsed = 0;
  let fpsTime = 0;
  let fpsFrames = 0;
  let slowTime = 0;
  let debugCamera = null;
  const right = new THREE.Vector3();

  function frame(now) {
    requestAnimationFrame(frame);
    const dt = Math.min((now - last) / 1000, 0.1);
    last = now;
    elapsed += dt;

    if (input.locked) {
      accumulator += dt;
      let steps = 0;
      while (accumulator >= PHYSICS_STEP && steps < 4) {
        player.fixedUpdate(PHYSICS_STEP);
        physics.step();
        accumulator -= PHYSICS_STEP;
        steps += 1;
      }
      if (steps === 4) accumulator = 0; // fell behind: drop the backlog rather than spiral
      physics.sync();
      player.update(accumulator / PHYSICS_STEP, dt);
      weapon.update(dt, elapsed);
      dummies.update(dt);
      ladder.update(dt);
      hud.setPrompt(dummies.prompt || prompts.ladder);
    }
    targets.update(dt);
    if (debugCamera) {
      camera.position.copy(debugCamera.position);
      camera.rotation.set(debugCamera.pitch, debugCamera.yaw, 0);
    }
    environment.update(dt, elapsed, dummies.moving);
    fx.update(dt, elapsed, camera, pipeline.pixelHeight);
    wetness.update(elapsed);
    camera.updateMatrixWorld();
    audio.setListener(camera.position, right.setFromMatrixColumn(camera.matrixWorld, 0).x, right.z);
    pipeline.render(dt);

    fpsTime += dt;
    fpsFrames += 1;
    if (fpsTime >= 0.5) {
      const fps = fpsFrames / fpsTime;
      const info = pipeline.info();
      hud.setFps(`${Math.round(fps)} fps · ${info.width}×${info.height} · ${info.calls} calls · ${Math.round(info.triangles / 1000)}k tris`);
      fpsTime = 0;
      fpsFrames = 0;

      // Integrated graphics: if the frame rate stays far below the target for a few seconds, step the preset
      // down. The resolution has to be at its floor first, unless the frame rate is less than half the target,
      // in which case waiting for the floor only wastes time. Choosing a preset by hand switches this off.
      const order = Object.keys(QUALITY);
      const index = order.indexOf(pipeline.qualityName);
      const minScale = pipeline.quality.minScale ?? DYNAMIC_RES.minScale;
      const targetFps = pipeline.quality.targetFps ?? DYNAMIC_RES.targetFps;
      const floored = pipeline.scale <= minScale + 0.001;
      if (autoQuality && index > 0 && fps < targetFps * 0.8 && (floored || fps < targetFps * 0.5)) {
        slowTime += 0.5;
        if (slowTime >= 4) {
          slowTime = 0;
          // Far below target: go straight to the cheapest preset instead of walking down one step at a time.
          applyQuality(fps < targetFps * 0.5 ? order[0] : order[index - 1]);
        }
      } else slowTime = 0;
    }
  }
  requestAnimationFrame(frame);

  /* ---- start / pause ---- */
  startButton.addEventListener('click', () => {
    audio.unlock();
    audio.startRain();
    audio.startMusic();
    input.requestLock();
  });
  input.onLockChange((locked) => {
    overlay.classList.toggle('hidden', locked);
    hudRoot.classList.toggle('paused', !locked);
    last = performance.now();
    accumulator = 0;
  });

  // Debug hooks for checking the scene from the console (and for screenshots without pointer lock).
  window.__game = {
    scene,
    camera,
    pipeline,
    physics,
    player,
    weapon,
    ladder,
    targets,
    dummies,
    fx,
    audio,
    environment,
    level,
    get sensitivity() {
      return sensitivity;
    },
    get autoQuality() {
      return autoQuality;
    },
    set autoQuality(value) {
      autoQuality = value;
    },
    setQuality(name) {
      autoQuality = false;
      applyQuality(name);
    },
    setCam(x, y, z, yaw = 0, pitch = 0) {
      debugCamera = { position: new THREE.Vector3(x, y, z), yaw, pitch };
    },
    clearCam() {
      debugCamera = null;
    },
    info: () => ({ ...pipeline.info(), fps: fpsFrames / Math.max(fpsTime, 1e-3), ammo: weapon.ammo, hits: targets.hits, dummies: { ...dummies.stats } }),
  };
}

boot().catch(fail);
