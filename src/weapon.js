import * as THREE from 'three';
import { WEAPON } from './config.js';
import { canvasTexture } from './fx.js';
import { createHands } from './hands.js';

// Model space: muzzle +X, up +Y, right side +Z, metres, origin at the frame's node origin.
const MAGAZINE_AXIS = new THREE.Vector3(-0.199, -0.98, 0).normalize();
const SLIDE_TRAVEL = 0.042;
const HAMMER_DOWN = -0.45;
const TRIGGER_PULL = -0.28;
const MUZZLE = new THREE.Vector3(0.176, 0.055, 0);
const EJECTION = new THREE.Vector3(0.055, 0.074, 0.006);

// Rig space is the weapon camera's space: +X right, +Y up, -Z forward.
const HIP = new THREE.Vector3(0.118, -0.128, -0.37);
const HIP_ROT = new THREE.Vector3(0.02, 0.07, -0.035);
const AIM = new THREE.Vector3(0, -0.0782, -0.3);
const RELOAD_TIME = 1.6;
const MAG_OUT_AT = 0.28;
const MAG_IN_AT = 1.05;
const SLIDE_AT = 1.32;

const damp = (value, target, rate, dt) => value + (target - value) * (1 - Math.exp(-rate * dt));
const smooth = (t) => {
  const c = THREE.MathUtils.clamp(t, 0, 1);
  return c * c * (3 - 2 * c);
};

function flashTexture() {
  return canvasTexture(256, (g, c) => {
    g.fillStyle = '#000';
    g.fillRect(0, 0, c * 2, c * 2);
    g.globalCompositeOperation = 'lighter';
    const core = g.createRadialGradient(c, c, 0, c, c, c);
    core.addColorStop(0, 'rgba(255,255,255,1)');
    core.addColorStop(0.12, 'rgba(255,236,190,0.95)');
    core.addColorStop(0.32, 'rgba(255,170,70,0.5)');
    core.addColorStop(0.7, 'rgba(255,90,20,0.12)');
    core.addColorStop(1, 'rgba(0,0,0,0)');
    g.fillStyle = core;
    g.fillRect(0, 0, c * 2, c * 2);
    // Uneven tongues of flame around the core.
    for (let i = 0; i < 9; i++) {
      const angle = (i / 9) * Math.PI * 2 + (i % 2) * 0.3;
      const length = c * (0.55 + ((i * 37) % 10) * 0.04);
      const width = c * (0.1 + ((i * 53) % 7) * 0.012);
      g.save();
      g.translate(c, c);
      g.rotate(angle);
      const tongue = g.createLinearGradient(0, 0, length, 0);
      tongue.addColorStop(0, 'rgba(255,220,150,0.8)');
      tongue.addColorStop(1, 'rgba(255,110,30,0)');
      g.fillStyle = tongue;
      g.beginPath();
      g.moveTo(0, -width);
      g.quadraticCurveTo(length * 0.6, -width * 0.5, length, 0);
      g.quadraticCurveTo(length * 0.6, width * 0.5, 0, width);
      g.fill();
      g.restore();
    }
  });
}

// The first-person pistol: a real part-by-part model (slide, hammer, trigger, magazine) with a procedural
// firing cycle, recoil, reload, muzzle flash and ejected brass.
export function createWeapon({ assets, camera, weaponCamera, physics, player, input, fx, audio, hud, targets, dummies = null }) {
  const source = assets.models.service_pistol;
  const part = (name) => source.getObjectByName(name);
  const frame = part('service_pistol_pistol_a');
  const slide = part('service_pistol_slide_a');
  const magazine = part('service_pistol_magazine_loaded');
  const hammer = part('service_pistol_hammer_a');
  const trigger = part('service_pistol_trigger_a');
  for (const [name, node] of Object.entries({ frame, slide, magazine, hammer, trigger })) {
    if (!node) throw new Error(`service_pistol: part "${name}" is missing`);
  }

  const rig = new THREE.Group();
  rig.name = 'weapon-rig';
  weaponCamera.add(rig);
  const gun = new THREE.Group();
  gun.name = 'pistol';
  const model = new THREE.Group();
  model.rotation.y = Math.PI / 2; // model +X (muzzle) -> rig -Z (forward), model +Z (right side) -> rig +X
  model.add(frame, slide, magazine, hammer, trigger);
  gun.add(model);
  rig.add(gun);
  magazine.position.set(0, 0, 0);
  const slideRest = slide.position.x;
  const hammerRest = hammer.rotation.z;
  const triggerRest = trigger.rotation.z;
  const gunMaterials = new Set();
  gun.traverse((object) => {
    if (!object.isMesh) return;
    object.layers.set(1);
    object.castShadow = false;
    object.receiveShadow = true;
    object.frustumCulled = false;
    gunMaterials.add(object.material);
  });
  for (const material of gunMaterials) {
    material.fog = false;
    material.envMapIntensity = 1.6;
  }

  // Arms are added after the gun's own material pass so they keep their skin material settings.
  const hands = createHands({ assets });
  model.add(hands.group);

  /* ---- muzzle flash ---- */
  const flashMaterial = new THREE.MeshBasicMaterial({
    map: flashTexture(),
    color: new THREE.Color(9, 5.2, 2.2),
    transparent: true,
    blending: THREE.AdditiveBlending,
    depthWrite: false,
    side: THREE.DoubleSide,
    fog: false,
    toneMapped: false,
  });
  const flash = new THREE.Group();
  flash.position.copy(MUZZLE);
  flash.visible = false;
  const plane = new THREE.PlaneGeometry(1, 1);
  const sideA = new THREE.Mesh(plane, flashMaterial);
  sideA.position.x = 0.07;
  sideA.scale.set(0.2, 0.11);
  const sideB = sideA.clone();
  sideB.rotation.x = Math.PI / 2;
  const front = new THREE.Mesh(plane, flashMaterial);
  front.rotation.y = -Math.PI / 2;
  front.scale.setScalar(0.2);
  flash.add(sideA, sideB, front);
  for (const mesh of flash.children) {
    mesh.layers.set(1);
    mesh.frustumCulled = false;
  }
  model.add(flash);
  const flashLight = new THREE.PointLight(0xffc27a, 0, 16, 2);
  flashLight.layers.enable(1);
  flashLight.position.copy(MUZZLE).add(new THREE.Vector3(0.12, 0.02, 0));
  model.add(flashLight);

  /* ---- state ---- */
  let ammo = WEAPON.magazineSize;
  let cooldown = 0;
  let shotTime = 10; // seconds since the last shot
  let slideLocked = false;
  let cocked = false;
  let triggerPull = 0;
  let kick = 0;
  let flashTime = 0;
  let reloadTime = -1;
  let reloadRacked = false;
  let pending = false;
  let sprintAmount = 0;
  let reloadPose = 0;
  let magDrop = 0;
  let magVisible = true;
  const sway = new THREE.Vector2();

  const forward = new THREE.Vector3();
  const right = new THREE.Vector3();
  const up = new THREE.Vector3();
  const direction = new THREE.Vector3();
  const position = new THREE.Vector3();
  const velocity = new THREE.Vector3();
  const quaternion = new THREE.Quaternion();
  const muzzleWorld = new THREE.Vector3();
  const rigPoint = new THREE.Vector3();
  const euler = new THREE.Euler();
  const MODEL_YAW = new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 1, 0), Math.PI / 2);

  // A point on the model, moved to where the main camera sees it at the same pixel (the gun is drawn with
  // its own, narrower field of view).
  function modelToWorld(local, out) {
    const k = Math.tan(THREE.MathUtils.degToRad(camera.fov) / 2) / Math.tan(THREE.MathUtils.degToRad(weaponCamera.fov) / 2);
    rigPoint.copy(local).applyQuaternion(MODEL_YAW).applyQuaternion(gun.quaternion).add(gun.position);
    out.copy(rigPoint);
    out.x *= k;
    out.y *= k;
    return out.applyMatrix4(camera.matrixWorld);
  }

  function syncCamera() {
    camera.updateMatrixWorld();
    weaponCamera.position.copy(camera.position);
    weaponCamera.quaternion.copy(camera.quaternion);
    weaponCamera.updateMatrixWorld(true);
  }

  function setAmmo() {
    hud.setAmmo(ammo, WEAPON.magazineSize);
  }

  function fire() {
    ammo -= 1;
    cooldown = WEAPON.fireInterval;
    shotTime = 0;
    slideLocked = ammo === 0;
    triggerPull = 1;
    kick = 1;
    flashTime = 0.05;
    flash.rotation.x = Math.random() * Math.PI * 2;
    flash.scale.setScalar(0.85 + Math.random() * 0.5);
    flash.visible = true;
    flashLight.intensity = 70 + Math.random() * 30;
    player.blockSprint(0.35);
    audio.shot();
    setAmmo();

    const spread =
      THREE.MathUtils.lerp(0.012, 0.0012, player.aimAmount) * (1 + Math.min(player.speed / 5, 1) * 0.8) +
      (player.grounded ? 0 : 0.03);
    const angle = Math.random() * Math.PI * 2;
    const radius = Math.sqrt(Math.random()) * spread;
    camera.getWorldDirection(forward);
    right.setFromMatrixColumn(camera.matrixWorld, 0);
    up.setFromMatrixColumn(camera.matrixWorld, 1);
    direction
      .copy(forward)
      .addScaledVector(right, Math.cos(angle) * radius)
      .addScaledVector(up, Math.sin(angle) * radius)
      .normalize();

    const hit = physics.castRay(camera.position, direction, WEAPON.range);
    if (hit) {
      const entry = hit.info.entry;
      // The range dummies get first refusal; anything they do not own goes to the old targets.
      const result = entry ? (dummies?.handleHit(hit, direction) || targets.handleHit(hit, direction)) : false;
      if (!result) {
        fx.addDecal(hit.point, hit.normal, hit.info.surface);
        fx.impact(hit.point, hit.normal, hit.info.surface);
        audio.impact(hit.info.surface, hit.point);
        if (entry) entry.body.applyImpulseAtPoint(direction.multiplyScalar(WEAPON.impulse), hit.point, true);
      } else if (result === 'scored') {
        hud.hitmarker();
      }
    }

    // Brass: leaves the port to the right and slightly up, with the shooter's own motion added.
    rigPoint.copy(EJECTION).applyQuaternion(MODEL_YAW).applyQuaternion(gun.quaternion).add(gun.position);
    const k = Math.tan(THREE.MathUtils.degToRad(camera.fov) / 2) / Math.tan(THREE.MathUtils.degToRad(weaponCamera.fov) / 2);
    position.copy(rigPoint);
    position.x *= k;
    position.y *= k;
    position.applyMatrix4(camera.matrixWorld);
    velocity
      .copy(right)
      .multiplyScalar(1.6 + Math.random() * 0.9)
      .addScaledVector(up, 1.1 + Math.random() * 0.6)
      .addScaledVector(forward, -0.3 + Math.random() * 0.5)
      .add(player.velocity);
    quaternion.set(Math.random(), Math.random(), Math.random(), Math.random()).normalize();
    fx.spawnCasing(position, velocity, quaternion, (other, speed) => {
      if (speed > 0.8) audio.casing(position, speed);
    });

    modelToWorld(MUZZLE, muzzleWorld);
    fx.emitPuffs(muzzleWorld, forward, 1, { albedo: 0.7, size: 0.035, speed: 0.5, life: 0.9, opacity: 0.1, growth: 1.6 });

    const aim = player.aimAmount;
    player.kick(0.016 + Math.random() * 0.008, (Math.random() - 0.5) * 0.014);
    kick *= 0.55 + 0.45 * (1 - aim); // less muzzle climb when sighted
  }

  function startReload() {
    if (reloadTime >= 0 || ammo === WEAPON.magazineSize) return;
    reloadTime = 0;
    reloadRacked = false;
    magVisible = true;
    pending = false;
  }

  function updateReload(dt) {
    const before = reloadTime;
    reloadTime += dt;
    const crossed = (mark) => before < mark && reloadTime >= mark;
    if (crossed(MAG_OUT_AT)) audio.magOut();
    if (crossed(MAG_IN_AT)) {
      audio.magIn();
      ammo = WEAPON.magazineSize;
      setAmmo();
    }
    if (crossed(SLIDE_AT) && slideLocked) {
      audio.slideRack();
      slideLocked = false;
      reloadRacked = true;
      shotTime = 0; // reuses the slide cycle to run it forward
      kick = 0.35;
    }
    // The magazine leaves along the grip, drops out of view, comes back up and is seated.
    if (reloadTime < MAG_OUT_AT) magDrop = 0;
    else if (reloadTime < MAG_OUT_AT + 0.22) magDrop = smooth((reloadTime - MAG_OUT_AT) / 0.22) * 0.34;
    else if (reloadTime < MAG_IN_AT - 0.2) magDrop = 0.34;
    else magDrop = (1 - smooth((reloadTime - (MAG_IN_AT - 0.2)) / 0.2)) * 0.34;
    magVisible = reloadTime < MAG_OUT_AT + 0.22 || reloadTime > MAG_IN_AT - 0.2;
    if (reloadTime >= RELOAD_TIME) {
      reloadTime = -1;
      magDrop = 0;
      magVisible = true;
    }
  }

  function update(dt, elapsed) {
    syncCamera();
    if (player.climbing) {
      // Both hands are on the ladder: the pistol is out of sight and nothing it does can be triggered.
      rig.visible = false;
      pending = false;
      input.click(0);
      input.hit('KeyR');
      player.aiming = false;
      hud.setAim(0);
      return;
    }
    rig.visible = true;
    cooldown = Math.max(0, cooldown - dt);
    shotTime += dt;

    const reloading = reloadTime >= 0;
    if (reloading) updateReload(dt);
    else if (input.hit('KeyR')) startReload();

    player.aiming = input.button(2) && !reloading && !player.sprinting;
    sprintAmount = damp(sprintAmount, player.sprinting ? 1 : 0, 11, dt);
    reloadPose = damp(reloadPose, reloading ? 1 : 0, reloading ? 12 : 7, dt);
    triggerPull = damp(triggerPull, input.button(0) && !reloading ? 1 : 0, 22, dt);

    // A shot asked for mid-sprint waits for the gun to come back up.
    if (input.click(0)) pending = true;
    if (pending && !reloading && cooldown <= 0 && sprintAmount < 0.4) {
      pending = false;
      if (ammo > 0) fire();
      else {
        audio.dryFire();
        startReload();
      }
    }
    if (reloading) pending = false;

    /* ---- part animation ---- */
    let slideOffset;
    if (slideLocked) slideOffset = 1;
    else if (shotTime < 0.03) slideOffset = shotTime / 0.03;
    else if (shotTime < 0.09) slideOffset = 1 - (shotTime - 0.03) / 0.06;
    else slideOffset = 0;
    slide.position.x = slideRest - SLIDE_TRAVEL * slideOffset;

    // The hammer rests down until the slide cocks it; after that it stays cocked.
    if (!cocked) {
      hammer.rotation.z = hammerRest + HAMMER_DOWN * (shotTime < 0.07 ? 1 - smooth((shotTime - 0.02) / 0.05) : 1);
      if (shotTime < 0.07) cocked = true;
    } else hammer.rotation.z = hammerRest;
    trigger.rotation.z = triggerRest + TRIGGER_PULL * triggerPull;
    magazine.position.copy(MAGAZINE_AXIS).multiplyScalar(magDrop);
    magazine.visible = magVisible;

    flashTime -= dt;
    if (flashTime <= 0) {
      flash.visible = false;
      flashLight.intensity = 0;
    } else flashLight.intensity *= Math.exp(-38 * dt);

    /* ---- pose ---- */
    kick = damp(kick, 0, 13, dt);
    const aim = smooth(player.aimAmount);
    const look = player.lookRate;
    sway.x = damp(sway.x, THREE.MathUtils.clamp(look.x * 0.00005, -0.035, 0.035), 9, dt);
    sway.y = damp(sway.y, THREE.MathUtils.clamp(look.y * 0.00005, -0.035, 0.035), 9, dt);
    const bob = player.bob;
    const bobScale = bob.amount * (1 - 0.85 * aim);
    const idle = Math.sin(elapsed * 1.3) * 0.0012 * (1 - 0.6 * aim);

    gun.position.lerpVectors(HIP, AIM, aim);
    gun.position.x += Math.cos(bob.phase) * 0.0045 * bobScale - sway.x * 0.45 - sprintAmount * 0.05;
    gun.position.y +=
      Math.sin(bob.phase * 2) * 0.0035 * bobScale + idle + sway.y * 0.45 + player.landing * 0.5 - sprintAmount * 0.05 - reloadPose * 0.035 + kick * 0.006;
    gun.position.z += kick * 0.034 + sprintAmount * 0.03 + reloadPose * 0.02;

    euler.set(
      THREE.MathUtils.lerp(HIP_ROT.x, 0, aim) + sway.y + kick * 0.1 + sprintAmount * -0.32 + reloadPose * 0.38,
      THREE.MathUtils.lerp(HIP_ROT.y, 0, aim) + sway.x + sprintAmount * 0.6 + reloadPose * -0.18,
      THREE.MathUtils.lerp(HIP_ROT.z, 0, aim) - sway.x * 0.6 + Math.cos(bob.phase) * 0.012 * bobScale + sprintAmount * 0.12 + reloadPose * 0.42,
    );
    gun.quaternion.setFromEuler(euler);

    hud.setAim(aim);
  }

  setAmmo();

  return {
    update,
    rig,
    gun,
    hands,
    get ammo() {
      return ammo;
    },
    get reloading() {
      return reloadTime >= 0;
    },
    fire() {
      if (reloadTime < 0 && cooldown <= 0 && ammo > 0) fire();
    },
    reload: startReload,
    // Top the magazine up on the spot, as an ammo box on the range does. Returns false if nothing changed.
    refill() {
      if (reloadTime >= 0 || ammo === WEAPON.magazineSize) return false;
      ammo = WEAPON.magazineSize;
      slideLocked = false;
      setAmmo();
      return true;
    },
    setVisible(value) {
      rig.visible = value;
    },
  };
}
