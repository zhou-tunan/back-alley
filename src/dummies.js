import * as THREE from 'three';
import { DUMMY, WEAPON } from './config.js';
import { LANES, MOVES, RANGE, ammoSpot, firingFace, screenSpot, windowById } from './range.js';

// The shooting range's targets: a mannequin behind every window, four more in the training rooms and three
// hidden around the yard. A hit takes health off; a dummy that runs out of it is knocked flat on a hinge at
// its feet, lies there for a moment and is then slowly wound back up. Each window has a settings screen (F
// cycles the distance or the motion) and an ammo box on its cabinet.

const UP = new THREE.Vector3(0, 1, 0);
const WEST = -Math.PI / 2; // the model faces +Z; this turns it to face the firing line
const BASE_LIFT = 0.074; // the base plate the mannequin stands on
const FALL_LIMIT = THREE.MathUtils.degToRad(86);
const SLIDE_SPEED = 3.2; // m/s, a fixed target being moved to another distance

// Where the mannequin can be hit, measured on the model: metres above its feet, +Z out of its chest.
const HEAD = { y: 1.705, z: 0.01, radius: 0.125 };
const BODY_SHAPES = [
  { shape: { type: 'ball', radius: HEAD.radius }, offset: new THREE.Vector3(0, HEAD.y, HEAD.z), zone: 'head' },
  { shape: { type: 'box', size: new THREE.Vector3(0.44, 1.58, 0.3) }, offset: new THREE.Vector3(0, 0.79, 0.01), zone: 'body' },
  { shape: { type: 'box', size: new THREE.Vector3(0.2, 0.8, 0.24) }, offset: new THREE.Vector3(-0.3, 1.1, 0), zone: 'body' },
  { shape: { type: 'box', size: new THREE.Vector3(0.2, 0.8, 0.24) }, offset: new THREE.Vector3(0.3, 1.1, 0), zone: 'body' },
];
const BASE_SHAPE = [
  { shape: { type: 'cylinder', radius: 0.32, height: BASE_LIFT }, offset: new THREE.Vector3(0, -BASE_LIFT / 2, 0), zone: 'base' },
];

// Dummies that are not behind a window. `fall` pins the direction one is knocked over in, where the natural
// one (away from the bullet) would put it through a wall.
const EXTRA_DUMMIES = [
  { name: 'room-a-1', position: [12.4, 0, -7.9] },
  { name: 'room-a-2', position: [14.7, 0, -7.2], fall: [-1, 0, 0] },
  { name: 'room-b-1', position: [12.2, 0, -4.3] },
  { name: 'room-b-2', position: [13.2, 0, -3.5] },
  { name: 'roof', position: [13.9, 2.84, -6.2], fall: [0, 0, 1] },
  { name: 'fire-escape', position: [14.75, 0, 3.2], fall: [0, 0, -1] },
  { name: 'car', position: [12.3, 0, 8.0] },
];

const smooth = (t) => {
  const c = THREE.MathUtils.clamp(t, 0, 1);
  return c * c * (3 - 2 * c);
};

function meshOf(root, name) {
  let found = null;
  root.getObjectByName(name)?.traverse((object) => {
    if (!found && object.isMesh) found = object;
  });
  return found;
}

// A lit settings screen: its own canvas, redrawn when what it shows changes.
function makeScreen() {
  const canvas = document.createElement('canvas');
  canvas.width = 256;
  canvas.height = 208;
  const texture = new THREE.CanvasTexture(canvas);
  texture.colorSpace = THREE.SRGBColorSpace;
  texture.anisotropy = 4;
  const material = new THREE.MeshBasicMaterial({ map: texture, color: new THREE.Color(1.7, 1.7, 1.7) });
  return { canvas, g: canvas.getContext('2d'), texture, material, key: '' };
}

function drawScreen(screen, lane) {
  const options = lane.distances ? lane.distances.map((distance) => `${distance.toFixed(1)} m`) : MOVES.map((move) => move.label);
  const dummy = lane.dummy;
  const hp = Math.round(dummy.hp);
  const key = `${lane.preset}|${hp}|${dummy.state}|${lane.downs}`;
  if (key === screen.key) return;
  screen.key = key;

  const g = screen.g;
  g.fillStyle = '#03110b';
  g.fillRect(0, 0, 256, 208);
  g.textBaseline = 'middle';
  g.fillStyle = '#7dffc0';
  g.font = '700 22px "Segoe UI", system-ui, sans-serif';
  g.fillText(`WINDOW ${lane.window}`, 14, 22);
  g.font = '600 13px "Segoe UI", system-ui, sans-serif';
  g.fillStyle = '#3fae82';
  g.fillText(lane.distances ? 'FIXED TARGET' : 'MOVING TARGET', 14, 44);
  g.fillRect(14, 56, 228, 1);

  const rowHeight = Math.min(26, 96 / options.length);
  options.forEach((label, index) => {
    const y = 58 + index * rowHeight + rowHeight / 2;
    const active = index === lane.preset;
    if (active) {
      g.fillStyle = '#1d6b4f';
      g.fillRect(10, y - rowHeight / 2 + 1, 236, rowHeight - 2);
      g.fillStyle = '#b8ffe0';
      g.fillRect(10, y - rowHeight / 2 + 1, 4, rowHeight - 2);
    }
    g.fillStyle = active ? '#eafff6' : '#3f9c79';
    g.font = `${active ? 700 : 500} ${Math.min(15, rowHeight - 8)}px "Segoe UI", system-ui, sans-serif`;
    g.fillText(label, 22, y + 1);
  });

  // Health, and what the target is doing right now.
  const barY = 166;
  g.fillStyle = '#0d2c20';
  g.fillRect(14, barY, 228, 12);
  g.fillStyle = dummy.state === 'up' ? '#48e39a' : '#e0a040';
  g.fillRect(14, barY, 228 * (hp / DUMMY.health), 12);
  g.font = '600 13px "Segoe UI", system-ui, sans-serif';
  g.fillStyle = '#7dffc0';
  g.fillText(`HP ${String(hp).padStart(3, ' ')}`, 14, 194);
  g.textAlign = 'right';
  g.fillStyle = '#3fae82';
  g.fillText(`${dummy.state.toUpperCase()}  ·  DOWN ${lane.downs}`, 242, 194);
  g.textAlign = 'left';
  screen.texture.needsUpdate = true;
}

export function createDummies({ scene, physics, assets, level, camera, input, fx, audio, hud, weapon }) {
  const group = new THREE.Group();
  group.name = 'dummies';
  scene.add(group);

  const bodySource = assets.dummy ? meshOf(assets.dummy, 'dummy_body') : null;
  const baseSource = assets.dummy ? meshOf(assets.dummy, 'dummy_base') : null;
  const dummies = [];
  const byEntry = new Map();
  const stats = { hits: 0, headshots: 0, downs: 0 };
  let prompt = '';
  let moving = false;

  const forward = new THREE.Vector3();
  const toTarget = new THREE.Vector3();
  const fallQuaternion = new THREE.Quaternion();
  const flinchQuaternion = new THREE.Quaternion();
  const worldQuaternion = new THREE.Quaternion();
  const inverse = new THREE.Quaternion();
  const local = new THREE.Vector3();
  const bodyPosition = new THREE.Vector3();

  function addDummy({ name, position, fall = null, lane = null }) {
    const root = new THREE.Group();
    root.name = `dummy:${name}`;
    root.position.set(position[0], position[1] + BASE_LIFT, position[2]);
    root.rotation.y = WEST;
    const pivot = new THREE.Group();
    const material = bodySource.material.clone();
    material.name = `dummy:${name}`;
    const body = new THREE.Mesh(bodySource.geometry, material);
    body.castShadow = true;
    body.receiveShadow = true;
    pivot.add(body);
    const base = new THREE.Mesh(baseSource.geometry, baseSource.material);
    base.castShadow = true;
    base.receiveShadow = true;
    root.add(base, pivot);
    group.add(root);

    const entry = physics.addKinematic({
      shapes: BODY_SHAPES,
      position: root.position,
      quaternion: root.quaternion,
      kind: 'dummy',
      surface: 'dummy',
      name: `dummy:${name}`,
    });
    const baseEntry = physics.addKinematic({
      shapes: BASE_SHAPE,
      position: root.position,
      kind: 'dummy-base',
      surface: 'metal',
      name: `dummy-base:${name}`,
    });

    const dummy = {
      name,
      root,
      pivot,
      material,
      entry,
      baseEntry,
      lane,
      fall: fall ? new THREE.Vector3(...fall).normalize() : null,
      hp: DUMMY.health,
      state: 'up', // up | falling | down | rising
      timer: 0,
      angle: 0,
      spin: 0,
      axis: new THREE.Vector3(1, 0, 0),
      flinchAngle: 0,
      flinchSpin: 0,
      flinchAxis: new THREE.Vector3(1, 0, 0),
      flash: 0,
      rail: { phase: 0, offset: 0, target: 0, pause: 0 },
      servoClock: 0,
    };
    dummies.push(dummy);
    byEntry.set(entry, dummy);
    byEntry.set(baseEntry, dummy);
    return dummy;
  }

  // The axis (in the dummy's own frame) that tips its head towards a world direction.
  function tipAxis(dummy, direction, out) {
    local.copy(direction);
    if (dummy.fall) local.copy(dummy.fall);
    else {
      inverse.copy(dummy.root.quaternion).invert();
      local.applyQuaternion(inverse);
      local.y = 0;
      if (local.lengthSq() < 1e-6) local.set(0, 0, -1);
      local.normalize();
    }
    return out.crossVectors(UP, local).normalize();
  }

  function knockDown(dummy, direction, head = false) {
    tipAxis(dummy, direction, dummy.axis);
    dummy.state = 'falling';
    dummy.angle = 0;
    dummy.spin = DUMMY.fallKick;
    dummy.flinchAngle = 0;
    dummy.flinchSpin = 0;
    stats.downs += 1;
    if (dummy.lane) dummy.lane.downs += 1;
    hud.setRange(stats);
    hud.kill(head);
  }

  // Called by the weapon for every bullet that struck a body the code moves. Returns 'scored', 'handled' or
  // false (not ours: the weapon deals with it).
  function handleHit(hit, direction) {
    const entry = hit.info.entry;
    const dummy = entry ? byEntry.get(entry) : null;
    if (!dummy) return false;

    if (entry === dummy.baseEntry) {
      fx.impact(hit.point, hit.normal, 'metal');
      audio.impact('metal', hit.point);
      return 'handled';
    }

    const head = hit.info.zone === 'head';
    const damage = Math.round(WEAPON.damage * (head ? DUMMY.headshot : 1));
    dummy.flash = 1;
    fx.impact(hit.point, hit.normal, 'dummy');
    audio.thud(hit.point, head);
    hud.damage(camera, hit.point, damage, head);

    stats.hits += 1;
    if (head) stats.headshots += 1;
    if (dummy.state === 'up') {
      dummy.hp = Math.max(0, dummy.hp - damage);
      if (dummy.hp <= 0) knockDown(dummy, direction, head);
      else {
        tipAxis(dummy, direction, dummy.flinchAxis);
        // A hit high up tips it further than one at the knees.
        dummy.flinchSpin += DUMMY.flinch * THREE.MathUtils.clamp(hit.point.y - dummy.root.position.y, 0.3, 1.8) * 0.8;
      }
    }
    hud.setRange(stats);
    return 'scored';
  }

  function updateDummy(dummy, dt) {
    const lane = dummy.lane;
    const position = dummy.root.position;

    /* ---- where it stands ---- */
    if (lane?.distances) {
      const target = firingFace() + lane.distances[lane.preset];
      const step = THREE.MathUtils.clamp(target - position.x, -SLIDE_SPEED * dt, SLIDE_SPEED * dt);
      position.x += step;
      if (step !== 0) {
        moving = true;
        dummy.servoClock -= dt;
        if (dummy.servoClock <= 0) {
          dummy.servoClock = 1.1;
          audio.servo(position, 1.0);
        }
      }
    } else if (lane) {
      const move = MOVES[lane.preset];
      const rail = dummy.rail;
      const before = rail.offset;
      if (move.mode === 'still') {
        rail.offset += (0 - rail.offset) * (1 - Math.exp(-4 * dt));
        rail.phase = Math.asin(THREE.MathUtils.clamp(rail.offset / lane.travel, -1, 1));
      } else if (move.mode === 'regular') {
        rail.phase += (move.speed / lane.travel) * dt;
        rail.offset = lane.travel * Math.sin(rail.phase);
      } else {
        // Random: run to a new spot, hold it for a moment, pick another.
        if (rail.pause > 0) rail.pause -= dt;
        else {
          const delta = rail.target - rail.offset;
          const reach = move.speed * dt;
          if (Math.abs(delta) <= reach) {
            rail.offset = rail.target;
            rail.pause = 0.25 + Math.random() * 0.9;
            rail.target = (Math.random() * 2 - 1) * lane.travel;
            if (Math.abs(rail.target - rail.offset) < 0.5) rail.target = rail.offset > 0 ? -lane.travel * 0.8 : lane.travel * 0.8;
          } else rail.offset += Math.sign(delta) * reach;
        }
      }
      position.z = lane.z + rail.offset;
      if (Math.abs(rail.offset - before) > 1e-5) moving = true;
    }

    /* ---- what it is doing ---- */
    if (dummy.state === 'up') {
      // A hit rocks it on its feet; the spring pulls it back.
      dummy.flinchSpin += (-DUMMY.flinchStiffness * dummy.flinchAngle - DUMMY.flinchDamping * dummy.flinchSpin) * dt;
      dummy.flinchAngle += dummy.flinchSpin * dt;
      if (Math.abs(dummy.flinchAngle) > 1e-4 || Math.abs(dummy.flinchSpin) > 1e-3) moving = true;
    } else if (dummy.state === 'falling') {
      dummy.spin += DUMMY.fallAccel * Math.sin(Math.max(dummy.angle, 0.14)) * dt;
      dummy.angle += dummy.spin * dt;
      moving = true;
      if (dummy.angle >= FALL_LIMIT) {
        dummy.angle = FALL_LIMIT;
        dummy.spin = 0;
        dummy.state = 'down';
        dummy.timer = DUMMY.downTime;
        audio.knockdown(position);
      }
    } else if (dummy.state === 'down') {
      dummy.timer -= dt;
      if (dummy.timer <= 0) {
        dummy.state = 'rising';
        dummy.timer = DUMMY.riseTime;
        dummy.hp = DUMMY.health;
        audio.servo(position, DUMMY.riseTime);
      }
    } else if (dummy.state === 'rising') {
      dummy.timer -= dt;
      moving = true;
      dummy.angle = FALL_LIMIT * (1 - smooth(1 - dummy.timer / DUMMY.riseTime));
      if (dummy.timer <= 0) {
        dummy.angle = 0;
        dummy.state = 'up';
        // It stops with a little rock, as a real hinged target does.
        dummy.flinchSpin = -0.5;
        audio.thud(position, false);
      }
    }

    /* ---- pose ---- */
    fallQuaternion.setFromAxisAngle(dummy.axis, dummy.angle);
    flinchQuaternion.setFromAxisAngle(dummy.flinchAxis, dummy.flinchAngle);
    dummy.pivot.quaternion.multiplyQuaternions(fallQuaternion, flinchQuaternion);

    if (dummy.flash > 0) {
      dummy.flash = Math.max(0, dummy.flash - dt / DUMMY.flash);
      dummy.material.emissive.setRGB(1, 0.62, 0.3).multiplyScalar(dummy.flash * 1.6);
    }

    worldQuaternion.multiplyQuaternions(dummy.root.quaternion, dummy.pivot.quaternion);
    bodyPosition.copy(position);
    dummy.entry.body.setNextKinematicTranslation(bodyPosition);
    dummy.entry.body.setNextKinematicRotation(worldQuaternion);
    dummy.baseEntry.body.setNextKinematicTranslation(bodyPosition);
  }

  /* ---- the lanes, their screens and their ammo boxes ---- */
  const lanes = [];
  const steel = level.materials.steel;
  const frameGeometry = new THREE.PlaneGeometry(0.52, 0.42);
  const screenGeometry = new THREE.PlaneGeometry(0.46, 0.37);
  const frameMaterial = new THREE.MeshStandardMaterial({ name: 'range_screen_frame', color: 0x0b0d0e, roughness: 0.45, metalness: 0.6 });

  for (const spec of LANES) {
    const window = windowById(spec.window);
    const lane = {
      ...spec,
      z: window.z,
      preset: spec.distances ? Math.max(0, spec.distances.indexOf(spec.distance)) : 0,
      downs: 0,
      screen: makeScreen(),
      screenSpot: (({ x, y, z }) => new THREE.Vector3(x, y, z))(screenSpot(window)),
      ammoSpot: (({ x, y, z }) => new THREE.Vector3(x, y + 0.1, z))(ammoSpot(window)),
    };
    const x = firingFace() + (spec.distances ? spec.distances[lane.preset] : spec.distance);
    lane.dummy = addDummy({ name: `lane-${spec.window}`, position: [x, 0, window.z], lane });

    const spot = lane.screenSpot;
    const frame = new THREE.Mesh(frameGeometry, frameMaterial);
    frame.position.set(spot.x + 0.02, spot.y, spot.z);
    frame.rotation.y = -Math.PI / 2;
    const screen = new THREE.Mesh(screenGeometry, lane.screen.material);
    screen.position.copy(spot);
    screen.rotation.y = -Math.PI / 2;
    group.add(frame, screen);

    if (spec.distances) {
      // A painted mark on the ground at each distance the screen offers.
      for (const distance of spec.distances) {
        const mark = new THREE.Mesh(new THREE.BoxGeometry(0.07, 0.012, 0.9), steel);
        mark.position.set(firingFace() + distance, 0.006, window.z);
        mark.receiveShadow = true;
        group.add(mark);
      }
    } else {
      // The rail a moving target rides on.
      const length = spec.travel * 2 + 0.9;
      const rail = new THREE.Mesh(new THREE.BoxGeometry(0.14, 0.03, length), steel);
      rail.position.set(firingFace() + spec.distance, 0.015, window.z);
      rail.receiveShadow = true;
      group.add(rail);
      for (const end of [-1, 1]) {
        const stop = new THREE.Mesh(new THREE.BoxGeometry(0.2, 0.09, 0.06), steel);
        stop.position.set(firingFace() + spec.distance, 0.045, window.z + end * (length / 2 - 0.03));
        stop.castShadow = true;
        stop.receiveShadow = true;
        group.add(stop);
      }
    }
    drawScreen(lane.screen, lane);
    lanes.push(lane);
  }
  for (const spec of EXTRA_DUMMIES) addDummy(spec);

  function cycle(lane) {
    const count = lane.distances ? lane.distances.length : MOVES.length;
    lane.preset = (lane.preset + 1) % count;
    drawScreen(lane.screen, lane);
    audio.beep(lane.screenSpot);
  }

  function updateInteraction() {
    prompt = '';
    camera.getWorldDirection(forward);
    let best = null;
    let bestDot = DUMMY.facing;
    for (const lane of lanes) {
      for (const [spot, isScreen] of [[lane.screenSpot, true], [lane.ammoSpot, false]]) {
        toTarget.subVectors(spot, camera.position);
        if (toTarget.length() > DUMMY.reach) continue;
        const dot = toTarget.normalize().dot(forward);
        if (dot > bestDot) {
          bestDot = dot;
          best = { lane, isScreen };
        }
      }
    }
    if (!best) return;
    const { lane, isScreen } = best;
    if (isScreen) {
      // Take the key first, so the prompt shows what the key has just switched to.
      if (input.hit('KeyF')) cycle(lane);
      const label = lane.distances ? `Distance: ${lane.distances[lane.preset].toFixed(1)} m` : `Motion: ${MOVES[lane.preset].label}`;
      prompt = `F   ${label}`;
    } else {
      prompt = weapon.ammo >= WEAPON.magazineSize ? 'Ammo full' : 'F   Resupply ammo';
      if (input.hit('KeyF') && weapon.refill()) audio.magIn();
    }
  }

  hud.setRange(stats);

  return {
    group,
    dummies,
    lanes,
    stats,
    handleHit,
    update(dt) {
      moving = false;
      updateInteraction();
      for (const dummy of dummies) updateDummy(dummy, dt);
      for (const lane of lanes) drawScreen(lane.screen, lane);
    },
    get prompt() {
      return prompt;
    },
    // True while something in the range is moving, so the lights that cast shadows know to refresh.
    get moving() {
      return moving;
    },
  };
}
