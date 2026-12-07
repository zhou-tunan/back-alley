import * as THREE from 'three';
import { LADDER, PLAYER } from './config.js';
import { createHands } from './hands.js';

const damp = (value, target, rate, dt) => value + (target - value) * (1 - Math.exp(-rate * dt));
const smooth = (t) => {
  const c = THREE.MathUtils.clamp(t, 0, 1);
  return c * c * (3 - 2 * c);
};
const UP = new THREE.Vector3(0, 1, 0);

// A hand closed over a rung: the same curl on every finger, and the thumb laid across them.
const GRIP = {
  curl: { index: [62, 82, 48], middle: [64, 84, 48], ring: [64, 84, 46], pinky: [66, 84, 44] },
  spread: { index: 6, middle: 0, ring: -5, pinky: -10 },
  thumb: { dir: [0.42, 0.5, 0.76], twist: 0, curl: [24, 34] },
};
// The point of the hand (bone units, decimetres: across the palm, wrist -> knuckles, out of the palm) that
// sits on the middle of the rung: at the base of the fingers, just off the palm, so the fingers hook over it.
const GRIP_ANCHOR = [0, 1.0, 0.16];

// The fire-escape ladder: an F prompt when you are near it, a hand-over-hand climb while you are on it, and
// hands that stay on the rungs. The player's feet are driven directly while climbing, so the capsule never
// fights the ladder's own collision.
export function createLadder({ ladder, player, input, hud, audio, scene, camera, assets }) {
  if (!ladder || ladder.rungs.length < 2) return { update() {}, get active() { return false; } };

  const rungs = ladder.rungs;
  const gaps = rungs.slice(1).map((y, index) => y - rungs[index]).sort((a, b) => a - b);
  const spacing = gaps[Math.floor(gaps.length / 2)];

  const out = ladder.out.clone().setY(0).normalize(); // from the ladder into the alley
  const along = ladder.alongX ? new THREE.Vector3(1, 0, 0) : new THREE.Vector3(0, 0, 1);
  const faceYaw = Math.atan2(out.x, out.z); // the player's forward is (-sin yaw, 0, -cos yaw)
  const right = new THREE.Vector3(Math.cos(faceYaw), 0, -Math.sin(faceYaw));
  // Where the climber's centre goes: clear of the rungs on the alley side, and on the deck at the top.
  const stand = ladder.centre.clone().addScaledVector(out, ladder.thickness / 2 + PLAYER.radius + 0.03);
  const deckSpot = ladder.centre.clone().addScaledVector(out, -(ladder.thickness / 2 + PLAYER.radius + 0.2));
  const bottomY = 0;
  const topY = ladder.deckY;
  const gripSpread = Math.min(0.15, (ladder.rails[1] - ladder.rails[0]) / 2 - 0.07);

  const hands = createHands({ assets, layer: 0 });
  hands.group.name = 'ladder-hands';
  hands.group.visible = false;
  scene.add(hands.group);

  let state = 'idle'; // idle | mount | climb | step
  let speed = 0;
  let tween = null;
  // Each hand holds a rung and, when the body has climbed past it, reaches for the rung it should be on.
  const reach = {
    right: { rung: 0, to: 0, fromY: 0, y: 0, t: 1, time: 0.13 },
    left: { rung: 0, to: 0, fromY: 0, y: 0, t: 1, time: 0.13 },
  };

  const feet = player.feet;
  const forward = new THREE.Vector3();
  const shoulder = new THREE.Vector3();
  const grip = new THREE.Vector3();
  const wrist = new THREE.Vector3();
  const elbow = new THREE.Vector3();
  const fingers = new THREE.Vector3();
  const palm = new THREE.Vector3();
  const across = new THREE.Vector3();
  const forearm = new THREE.Vector3();
  const upper = new THREE.Vector3();
  const pose = { right: null, left: null };

  function near() {
    const dx = feet.x - ladder.centre.x;
    const dz = feet.z - ladder.centre.z;
    const off = Math.abs(dx * out.x + dz * out.z);
    const side = Math.abs(dx * along.x + dz * along.z);
    return off < LADDER.reach && side < 0.85 && feet.y > bottomY - 0.3 && feet.y < topY + 0.4;
  }

  function startTween(to, time, then) {
    tween = { from: feet.clone(), to, t: 0, time, yawFrom: player.yaw, yawTo: faceYaw, then };
  }

  function leave(velocity = null) {
    state = 'idle';
    tween = null;
    speed = 0;
    hands.group.visible = false;
    player.setClimb(null);
    if (velocity) {
      player.velocity.copy(velocity);
      player.release();
    } else player.velocity.set(0, 0, 0);
    hud.setPrompt('');
  }

  function mount() {
    const y = THREE.MathUtils.clamp(feet.y, bottomY, topY);
    state = 'mount';
    speed = 0;
    for (const side of ['right', 'left']) {
      const hand = reach[side];
      hand.rung = hand.to = wantRung(side, y);
      hand.fromY = hand.y = rungs[hand.rung];
      hand.t = 1;
    }
    player.setClimb(drive);
    player.setLookCentre(faceYaw, 0.6);
    startTween(new THREE.Vector3(stand.x, y, stand.z), LADDER.mountTime, () => {
      state = 'climb';
    });
    audio.creak(ladder.centre.clone().setY(y + 1.2));
  }

  // Runs on the fixed physics step, from the player's own update.
  function drive(dt) {
    if (tween) {
      tween.t = Math.min(1, tween.t + dt / tween.time);
      const k = smooth(tween.t);
      feet.lerpVectors(tween.from, tween.to, k);
      const turn = Math.atan2(Math.sin(tween.yawTo - tween.yawFrom), Math.cos(tween.yawTo - tween.yawFrom));
      player.setYaw(tween.yawFrom + turn * k);
      if (tween.t >= 1) {
        const done = tween.then;
        tween = null;
        done?.();
      }
      return;
    }
    if (state !== 'climb') return;

    const direction = (input.down('KeyW') ? 1 : 0) - (input.down('KeyS') ? 1 : 0);
    const target = direction > 0 ? LADDER.climbUpSpeed : direction < 0 ? -LADDER.climbDownSpeed : 0;
    speed = damp(speed, target, LADDER.response, dt);
    feet.y += speed * dt;

    if (feet.y >= topY) {
      feet.y = topY;
      if (direction > 0) {
        // Step over the top rail onto the deck.
        state = 'step';
        startTween(new THREE.Vector3(deckSpot.x, topY, deckSpot.z), LADDER.mountTime, () => leave());
        return;
      }
    } else if (feet.y <= bottomY) {
      feet.y = bottomY;
      if (direction < 0) {
        leave();
        return;
      }
    }
    if (input.hit('KeyF')) leave();
    else if (input.hit('Space')) {
      leave(new THREE.Vector3(out.x * LADDER.jumpOffSpeed, LADDER.jumpOffUp, out.z * LADDER.jumpOffSpeed));
    }
  }

  // The rung a hand should be holding for a body at `y`: the nearest one to a set height above the feet, the
  // left hand one rung above the right.
  function wantRung(side, y = feet.y) {
    const ideal = y + LADDER.handHeight + (side === 'left' ? spacing : 0);
    let best = 0;
    for (let i = 1; i < rungs.length; i++) {
      if (Math.abs(rungs[i] - ideal) < Math.abs(rungs[best] - ideal)) best = i;
    }
    return best;
  }

  // Hands take turns letting go, so there is always one on the ladder - unless the body has got two rungs
  // ahead of a hand, in which case both reach at once to catch up.
  function stepHand(side, dt) {
    const hand = reach[side];
    const other = reach[side === 'right' ? 'left' : 'right'];
    const want = wantRung(side);
    if (hand.t >= 1) {
      if (want === hand.rung) return;
      if (other.t < 0.5 && Math.abs(want - hand.rung) < 2) return;
      hand.fromY = rungs[hand.rung];
      hand.time = 0.13 + 0.05 * Math.max(0, Math.abs(want - hand.rung) - 1);
      hand.to = want;
      hand.t = 0;
    } else if (want !== hand.to) {
      // The body moved on while this hand was reaching: head for the rung it needs now.
      const gap = Math.abs(want - hand.to);
      hand.fromY = hand.y;
      hand.time = 0.13 + 0.05 * Math.max(0, gap - 1);
      hand.to = want;
      hand.t = 0;
    }
    hand.t = Math.min(1, hand.t + dt / hand.time);
    hand.y = THREE.MathUtils.lerp(hand.fromY, rungs[hand.to], smooth(hand.t));
    if (hand.t >= 1 && hand.rung !== hand.to) {
      hand.rung = hand.to;
      audio.rung(grip.copy(ladder.centre).setY(rungs[hand.rung]));
    }
  }

  // One hand: which rung it is on, and where the arm comes from.
  function poseSide(side, dt) {
    const sign = side === 'right' ? 1 : -1;
    stepHand(side, dt);
    const hand = reach[side];
    // A reaching hand comes off the rung and back towards the climber.
    grip
      .copy(ladder.centre)
      .setY(hand.y)
      .addScaledVector(right, sign * gripSpread)
      .addScaledVector(out, Math.sin(hand.t * Math.PI) * 0.09);

    // Fingers point up and a little towards the ladder; the palm faces it, so the fingers hook over the rung.
    fingers.copy(UP).multiplyScalar(0.94).addScaledVector(out, -0.34).normalize();
    palm.copy(out).multiplyScalar(-1);
    palm.addScaledVector(fingers, -palm.dot(fingers)).normalize();
    across.crossVectors(fingers, palm);

    // Where the rig will put the wrist, so the arm can be aimed from the shoulder to it.
    wrist
      .copy(grip)
      .addScaledVector(across, -GRIP_ANCHOR[0] / 10)
      .addScaledVector(fingers, -GRIP_ANCHOR[1] / 10)
      .addScaledVector(palm, -GRIP_ANCHOR[2] / 10);
    shoulder
      .copy(camera.position)
      .addScaledVector(right, sign * 0.2)
      .addScaledVector(UP, -0.32)
      .addScaledVector(forward, -0.04);
    const lengths = hands.lengths[side];
    // Elbow drops below the line from the shoulder to the hand and a little outwards.
    forearm.copy(wrist).sub(shoulder).addScaledVector(UP, -0.16).addScaledVector(right, sign * 0.05).normalize();
    elbow.copy(wrist).addScaledVector(forearm, -lengths.forearm);
    upper.copy(elbow).sub(shoulder).normalize();

    return {
      fingers: fingers.toArray(),
      palm: palm.toArray(),
      anchor: GRIP_ANCHOR,
      target: grip.toArray(),
      forearm: forearm.toArray(),
      upper: upper.toArray(),
      curl: GRIP.curl,
      spread: GRIP.spread,
      thumb: GRIP.thumb,
    };
  }

  function update(dt) {
    if (state === 'idle') {
      const close = near();
      hud.setPrompt(close ? 'F   Climb the ladder' : '');
      // Always take the key, so a press made out of reach does not mount the ladder later on.
      const pressed = input.hit('KeyF');
      if (close && pressed) mount();
      return;
    }
    hud.setPrompt(state === 'climb' ? 'W / S   Climb   ·   F   Let go   ·   Space   Jump off' : '');
    camera.updateMatrixWorld();
    camera.getWorldDirection(forward);
    hands.group.visible = true;
    pose.right = poseSide('right', dt);
    pose.left = poseSide('left', dt);
    hands.apply(pose);
  }

  return {
    update,
    hands,
    get active() {
      return state !== 'idle';
    },
    get state() {
      return state;
    },
    // For checking the climb from the console.
    mount,
    leave,
    tuning: { grip: GRIP, anchor: GRIP_ANCHOR, config: LADDER },
    reach,
  };
}
