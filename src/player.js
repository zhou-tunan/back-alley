import * as THREE from 'three';
import { PLAYER } from './config.js';
import { GROUP, collisionGroups } from './physics.js';

const CROUCH_HEIGHT = 1.15;
const UP = { x: 0, y: 1, z: 0 };
const damp = (value, target, rate, dt) => value + (target - value) * (1 - Math.exp(-rate * dt));

// Kinematic capsule driven by Rapier's character controller. Movement runs on the fixed physics step;
// the camera interpolates between steps so it stays smooth at any frame rate.
export function createPlayer(physics, camera, input, spawn) {
  const { RAPIER, world } = physics;
  const radius = PLAYER.radius;

  const body = world.createRigidBody(
    RAPIER.RigidBodyDesc.kinematicPositionBased().setTranslation(spawn.position.x, PLAYER.height / 2, spawn.position.z),
  );
  const collider = world.createCollider(
    RAPIER.ColliderDesc.capsule(PLAYER.height / 2 - radius, radius)
      .setCollisionGroups(collisionGroups(GROUP.PLAYER, GROUP.WORLD | GROUP.PROP | GROUP.TARGET))
      .setFriction(0),
    body,
  );
  const controller = world.createCharacterController(0.02);
  controller.setUp(UP);
  controller.setMaxSlopeClimbAngle((50 * Math.PI) / 180);
  controller.setMinSlopeSlideAngle((35 * Math.PI) / 180);
  controller.enableAutostep(0.32, 0.2, true);
  controller.enableSnapToGround(0.3);
  controller.setApplyImpulsesToDynamicBodies(true);
  controller.setCharacterMass(75);

  const feet = new THREE.Vector3(spawn.position.x, 0, spawn.position.z);
  const previous = feet.clone();
  const rendered = feet.clone();
  const velocity = new THREE.Vector3();
  const origin = { x: 0, y: 0, z: 0 };
  const listeners = { land: [], step: [], jump: [] };
  const emit = (name, value) => {
    for (const listener of listeners[name]) listener(value);
  };

  let height = PLAYER.height;
  let yaw = spawn.yaw;
  let pitch = 0;
  let grounded = true;
  let crouching = false;
  let crouchAmount = 0;
  let sprinting = false;
  let sprintBlock = 0;
  let aiming = false;
  let aimAmount = 0;
  let horizontalSpeed = 0;
  let stride = 0;
  let bobPhase = 0;
  let bobAmount = 0;
  let landDip = 0;
  let landVelocity = 0;
  let punchPitch = 0;
  let punchYaw = 0;
  let roll = 0;
  // While a climb driver is set it owns the feet: the ladder moves the body along its rungs and the character
  // controller is left out of it.
  let climbDriver = null;
  let lookCentre = 0;
  let lookRange = 0;
  const lookRate = new THREE.Vector2();

  function setHeight(value) {
    height = value;
    collider.setShape(new RAPIER.Capsule(value / 2 - radius, radius));
  }

  function canStand() {
    origin.x = feet.x;
    origin.y = feet.y + CROUCH_HEIGHT - 0.15;
    origin.z = feet.z;
    const hit = physics.castRay(origin, UP, 0.15 + PLAYER.height - CROUCH_HEIGHT, { mask: GROUP.WORLD | GROUP.PROP });
    return !hit;
  }

  function fixedUpdate(dt) {
    previous.copy(feet);

    if (climbDriver) {
      climbDriver(dt);
      grounded = false;
      horizontalSpeed = 0;
      body.setNextKinematicTranslation({ x: feet.x, y: feet.y + height / 2, z: feet.z });
      return;
    }

    const wantCrouch = input.down('KeyC') || input.down('ControlLeft');
    if (wantCrouch && !crouching) {
      crouching = true;
      setHeight(CROUCH_HEIGHT);
    } else if (!wantCrouch && crouching && canStand()) {
      crouching = false;
      setHeight(PLAYER.height);
    }

    const forward = (input.down('KeyW') ? 1 : 0) - (input.down('KeyS') ? 1 : 0);
    const strafe = (input.down('KeyD') ? 1 : 0) - (input.down('KeyA') ? 1 : 0);
    sprintBlock = Math.max(0, sprintBlock - dt);
    sprinting = input.down('ShiftLeft') && forward > 0 && !crouching && aimAmount < 0.3 && grounded && sprintBlock <= 0;
    const speed = crouching ? PLAYER.crouchSpeed : sprinting ? PLAYER.sprintSpeed : PLAYER.walkSpeed;
    const sin = Math.sin(yaw);
    const cos = Math.cos(yaw);
    let targetX = -sin * forward + cos * strafe;
    let targetZ = -cos * forward - sin * strafe;
    const length = Math.hypot(targetX, targetZ);
    if (length > 1) {
      targetX /= length;
      targetZ /= length;
    }
    targetX *= speed;
    targetZ *= speed;
    const blend = 1 - Math.exp(-(grounded ? 11 : 2.2) * dt);
    velocity.x += (targetX - velocity.x) * blend;
    velocity.z += (targetZ - velocity.z) * blend;

    if (grounded) {
      velocity.y = -1.5; // keeps the capsule pressed onto steps and slopes
      if (input.hit('Space') && !crouching) {
        velocity.y = PLAYER.jumpSpeed;
        grounded = false;
        controller.disableSnapToGround();
        emit('jump');
      }
    } else {
      velocity.y -= PLAYER.gravity * dt;
    }

    const desired = { x: velocity.x * dt, y: velocity.y * dt, z: velocity.z * dt };
    controller.computeColliderMovement(collider, desired);
    const move = controller.computedMovement();
    feet.x += move.x;
    feet.y += move.y;
    feet.z += move.z;

    const wasGrounded = grounded;
    grounded = controller.computedGrounded();
    if (grounded && !wasGrounded) {
      controller.enableSnapToGround(0.3);
      landVelocity -= Math.min(-velocity.y * 0.02, 0.22);
      emit('land', -velocity.y);
    }
    if (velocity.y > 0 && move.y < desired.y - 1e-4) velocity.y = 0; // bumped a ceiling

    horizontalSpeed = Math.hypot(move.x, move.z) / dt;
    if (grounded && horizontalSpeed > 0.6) {
      stride += horizontalSpeed * dt;
      bobPhase += horizontalSpeed * dt * 4.2;
      if (stride > (sprinting ? 1.15 : 0.8)) {
        stride = 0;
        emit('step', horizontalSpeed);
      }
    }

    body.setNextKinematicTranslation({ x: feet.x, y: feet.y + height / 2, z: feet.z });
  }

  // alpha: how far the frame sits between the last two physics steps.
  function update(alpha, dt) {
    const look = input.look();
    const sensitivity = PLAYER.sensitivity * (1 - 0.45 * aimAmount);
    yaw -= look.x * sensitivity;
    pitch = THREE.MathUtils.clamp(pitch - look.y * sensitivity, -1.5, 1.5);
    if (climbDriver) {
      // On the ladder the view stays on the rungs: it can swing a little either way but not turn away.
      const offset = Math.atan2(Math.sin(yaw - lookCentre), Math.cos(yaw - lookCentre));
      yaw = lookCentre + THREE.MathUtils.clamp(offset, -lookRange, lookRange);
      pitch = THREE.MathUtils.clamp(pitch, -1.1, 1.1);
    }
    lookRate.set(damp(lookRate.x, look.x / Math.max(dt, 1e-3), 18, dt), damp(lookRate.y, look.y / Math.max(dt, 1e-3), 18, dt));

    aimAmount = damp(aimAmount, aiming ? 1 : 0, 14, dt);
    crouchAmount = damp(crouchAmount, crouching ? 1 : 0, 12, dt);
    landVelocity += (-landDip * 140 - landVelocity * 16) * dt;
    landDip += landVelocity * dt;
    punchPitch = damp(punchPitch, 0, 10, dt);
    punchYaw = damp(punchYaw, 0, 10, dt);
    bobAmount = damp(bobAmount, grounded ? Math.min(horizontalSpeed / PLAYER.walkSpeed, 1.5) : 0, 8, dt);
    roll = damp(roll, -lookRate.x * 0.00004, 6, dt);

    rendered.lerpVectors(previous, feet, alpha);
    const eye = THREE.MathUtils.lerp(PLAYER.eyeHeight, PLAYER.crouchEyeHeight, crouchAmount);
    const bobY = Math.sin(bobPhase * 2) * 0.02 * bobAmount;
    const bobX = Math.cos(bobPhase) * 0.013 * bobAmount;
    camera.position.set(
      rendered.x + Math.cos(yaw) * bobX,
      rendered.y + eye + bobY + landDip,
      rendered.z - Math.sin(yaw) * bobX,
    );
    camera.rotation.set(pitch + punchPitch + landDip * 0.25, yaw + punchYaw, roll);

    const fov = 72 + (sprinting ? 4 : 0) - 20 * aimAmount;
    if (Math.abs(camera.fov - fov) > 0.01) {
      camera.fov = damp(camera.fov, fov, 12, dt);
      camera.updateProjectionMatrix();
    }
  }

  return {
    body,
    collider,
    feet,
    velocity,
    lookRate,
    fixedUpdate,
    update,
    on: (name, listener) => listeners[name].push(listener),
    // Hand the feet over to a climb driver (or take them back with null). Leaving a climb keeps whatever
    // velocity the driver left in `velocity`, so a jump off the ladder simply falls under gravity.
    setClimb(driver) {
      climbDriver = driver;
      if (!driver) return;
      if (crouching) {
        crouching = false;
        setHeight(PLAYER.height);
      }
      velocity.set(0, 0, 0);
      grounded = false;
      sprinting = false;
      aiming = false;
    },
    get climbing() {
      return climbDriver !== null;
    },
    // Hold the view around `centre` (yaw, radians) while climbing.
    setLookCentre(centre, range) {
      lookCentre = centre;
      lookRange = range;
    },
    setYaw(value) {
      yaw = value;
    },
    // Leave the ground without the controller snapping the capsule back down to it.
    release() {
      controller.disableSnapToGround();
    },
    kick(pitchKick, yawKick) {
      punchPitch += pitchKick;
      punchYaw += yawKick;
    },
    blockSprint(seconds) {
      sprintBlock = Math.max(sprintBlock, seconds);
    },
    get yaw() {
      return yaw;
    },
    get pitch() {
      return pitch;
    },
    get grounded() {
      return grounded;
    },
    get speed() {
      return horizontalSpeed;
    },
    get sprinting() {
      return sprinting;
    },
    get crouching() {
      return crouching;
    },
    get aiming() {
      return aiming;
    },
    set aiming(value) {
      aiming = value;
    },
    get aimAmount() {
      return aimAmount;
    },
    get bob() {
      return { phase: bobPhase, amount: bobAmount };
    },
    get landing() {
      return landDip;
    },
  };
}
