import * as THREE from 'three';
import { WEAPON } from './config.js';
import { GROUP } from './physics.js';
import { spawnGroup } from './level.js';
import { canvasTexture } from './fx.js';

const PLATE_RADIUS = 0.17;
const PLATE_DROP = 0.45;
const BOTTLE_RESPAWN = 7;

function plateTexture() {
  return canvasTexture(256, (g, c) => {
    g.fillStyle = '#aeb2b6';
    g.fillRect(0, 0, c * 2, c * 2);
    let seed = 7;
    const random = () => {
      seed = (seed * 1664525 + 1013904223) >>> 0;
      return seed / 4294967296;
    };
    for (let i = 0; i < 900; i++) {
      g.fillStyle = `rgba(${random() > 0.5 ? '255,255,255' : '20,20,22'},${0.04 + random() * 0.1})`;
      g.fillRect(random() * c * 2, random() * c * 2, 1 + random() * 3, 1 + random() * 2);
    }
    g.strokeStyle = '#c8401c';
    g.lineWidth = c * 0.2;
    g.beginPath();
    g.arc(c, c, c * 0.62, 0, Math.PI * 2);
    g.stroke();
    g.fillStyle = '#e6e1d6';
    g.beginPath();
    g.arc(c, c, c * 0.34, 0, Math.PI * 2);
    g.fill();
    g.fillStyle = '#c8401c';
    g.beginPath();
    g.arc(c, c, c * 0.12, 0, Math.PI * 2);
    g.fill();
  });
}

// Things to shoot at: steel gongs on a bar across the alley, three more under the fire escape, glass bottles
// on the barrier, and the work lamp hanging over the middle of the alley (shoot it and the light swings).
export function createTargets({ scene, physics, level, fx, audio, hud, lamps }) {
  const { RAPIER, world } = physics;
  const steel = new THREE.MeshStandardMaterial({ name: 'target_steel', color: 0x1b1d1f, metalness: 0.85, roughness: 0.5 });
  const face = new THREE.MeshStandardMaterial({ name: 'target_face', map: plateTexture(), metalness: 0.55, roughness: 0.42 });
  const edge = new THREE.MeshStandardMaterial({ name: 'target_edge', color: 0x8d9196, metalness: 0.9, roughness: 0.38 });
  const cable = new THREE.MeshStandardMaterial({ name: 'target_cable', color: 0x0c0c0c, metalness: 0.2, roughness: 0.8 });
  const group = new THREE.Group();
  group.name = 'targets';
  scene.add(group);

  const addShadow = (mesh) => {
    mesh.castShadow = true;
    mesh.receiveShadow = true;
    return mesh;
  };

  function addBar(centre, length, alongZ) {
    const bar = addShadow(new THREE.Mesh(new THREE.CylinderGeometry(0.025, 0.025, length, 12), steel));
    bar.position.copy(centre);
    if (alongZ) bar.rotation.x = Math.PI / 2;
    else bar.rotation.z = Math.PI / 2;
    group.add(bar);
    const size = alongZ ? new THREE.Vector3(0.05, 0.05, length) : new THREE.Vector3(length, 0.05, 0.05);
    physics.addStaticBox(new THREE.Box3().setFromCenterAndSize(centre, size), 'metal', 'target-bar');
  }

  const plateGeometry = new THREE.CylinderGeometry(PLATE_RADIUS, PLATE_RADIUS, 0.014, 40);
  const linkGeometry = new THREE.CylinderGeometry(0.006, 0.006, 0.3, 6);
  const hookGeometry = new THREE.TorusGeometry(0.034, 0.007, 6, 16);
  const gongs = [];

  function addGong(position, yaw) {
    const pivot = new THREE.Group();
    pivot.position.copy(position);
    pivot.rotation.y = yaw;
    const plate = addShadow(new THREE.Mesh(plateGeometry, [edge, face, face]));
    plate.rotation.x = Math.PI / 2; // cylinder axis onto Z: the plate faces the alley
    plate.position.y = -PLATE_DROP;
    pivot.add(plate);
    for (const side of [-0.075, 0.075]) {
      const link = addShadow(new THREE.Mesh(linkGeometry, steel));
      link.position.set(side, -0.15, 0);
      pivot.add(link);
    }
    const hook = addShadow(new THREE.Mesh(hookGeometry, steel));
    hook.rotation.y = Math.PI / 2;
    pivot.add(hook);
    group.add(pivot);

    const entry = physics.addDynamic({
      object: pivot,
      shape: { type: 'cylinder', radius: PLATE_RADIUS, height: 0.014, axis: 'z' },
      offset: new THREE.Vector3(0, -PLATE_DROP, 0),
      mass: 2.5,
      group: GROUP.TARGET,
      filter: GROUP.WORLD | GROUP.PROP,
      surface: 'steel',
      kind: 'target',
      name: 'gong',
      position: pivot.position,
      quaternion: pivot.quaternion,
      linearDamping: 0.1,
      angularDamping: 0.9,
    });
    // Hangs from its hook: free to swing in any direction, gravity brings it back.
    world.createImpulseJoint(RAPIER.JointData.spherical({ x: 0, y: 0, z: 0 }, { x: 0, y: 0, z: 0 }), physics.fixed, entry.body, true);
    gongs.push(entry);
  }

  // Set A: a pipe across the alley, plates facing the far end.
  const barA = new THREE.Vector3(0, 2.66, -4.3);
  addBar(barA, 5.2, false);
  for (const x of [-1.1, 0, 1.1]) addGong(new THREE.Vector3(x, barA.y, barA.z), 0);

  // Set B: a rail under the fire escape; each plate is turned to face where the player starts.
  const barB = new THREE.Vector3(1.86, 3.02, 4.6);
  addBar(barB, 3.0, true);
  for (const z of [3.2, 6.0]) {
    const hanger = addShadow(new THREE.Mesh(new THREE.CylinderGeometry(0.012, 0.012, 0.14, 8), steel));
    hanger.position.set(barB.x, barB.y + 0.07, z);
    group.add(hanger);
  }
  for (const z of [3.4, 4.6, 5.8]) {
    const yaw = Math.atan2(level.spawn.position.x - barB.x, level.spawn.position.z - z);
    addGong(new THREE.Vector3(barB.x, barB.y, z), yaw);
  }

  /* ---- hanging work lamp ---- */
  const lampPivot = new THREE.Group();
  lampPivot.position.set(0.15, 5.6, 2.3);
  const LAMP_TOP = -1.2; // the cord is 1.2 m long; spawnGroup puts the model's origin at its base
  const LAMP_BASE = LAMP_TOP - 1.36;
  const wire = addShadow(new THREE.Mesh(new THREE.CylinderGeometry(0.006, 0.006, 5.2, 6), cable));
  wire.rotation.z = Math.PI / 2;
  wire.position.copy(lampPivot.position);
  group.add(wire);
  const cord = addShadow(new THREE.Mesh(new THREE.CylinderGeometry(0.008, 0.008, 1.2, 6), cable));
  cord.position.y = -0.6;
  lampPivot.add(cord);
  const lampModel = spawnGroup(level.kits.hanging_industrial_lamp, ['hanging_industrial_lamp'], { pos: [0, LAMP_BASE, 0] });
  const remap = level.materials.remap({ lamp: 'warm' });
  lampModel.traverse((object) => {
    if (!object.isMesh) return;
    object.material = remap(object.material);
    object.castShadow = true;
    object.receiveShadow = true;
  });
  lampPivot.add(lampModel);
  const lampLight = new THREE.SpotLight(0xffe0b0, 70, 12, 1.0, 0.6, 2);
  lampLight.position.set(0, LAMP_BASE + 0.12, 0);
  lampLight.target.position.set(0, LAMP_BASE - 0.88, 0);
  lampLight.layers.enable(1);
  lampLight.castShadow = true;
  lampLight.shadow.mapSize.set(1024, 1024);
  lampLight.shadow.camera.near = 0.3;
  lampLight.shadow.camera.far = 12;
  lampLight.shadow.bias = -0.0006;
  lampLight.shadow.normalBias = 0.03;
  lampLight.shadow.autoUpdate = false;
  lampLight.shadow.needsUpdate = true;
  lampPivot.add(lampLight, lampLight.target);
  group.add(lampPivot);
  const lampEntry = physics.addDynamic({
    object: lampPivot,
    shape: { type: 'cylinder', radius: 0.26, height: 0.5 },
    offset: new THREE.Vector3(0, LAMP_BASE + 0.25, 0),
    mass: 6,
    group: GROUP.TARGET,
    filter: GROUP.WORLD | GROUP.PROP,
    surface: 'metal',
    kind: 'lamp',
    name: 'hanging_lamp',
    position: lampPivot.position,
    linearDamping: 0.05,
    angularDamping: 0.35,
  });
  world.createImpulseJoint(RAPIER.JointData.spherical({ x: 0, y: 0, z: 0 }, { x: 0, y: 0, z: 0 }), physics.fixed, lampEntry.body, true);
  const lampInfo = { position: new THREE.Vector3(), direction: new THREE.Vector3(0, -1, 0), color: lampLight.color, intensity: lampLight.intensity, cosOuter: Math.cos(1.0), cosInner: Math.cos(1.0 * 0.4) };
  lamps.push(lampInfo);

  /* ---- bottles ---- */
  const bottles = level.dynamic
    .filter((prop) => prop.glass)
    .map((prop) => ({
      prop,
      home: prop.object.position.clone(),
      homeQuaternion: prop.object.quaternion.clone(),
      timer: -1,
    }));

  function respawnBottle(bottle) {
    const { prop } = bottle;
    prop.object.position.copy(bottle.home);
    prop.object.quaternion.copy(bottle.homeQuaternion);
    prop.object.visible = true;
    const size = prop.object.userData.size;
    prop.entry = physics.addDynamic({
      object: prop.object,
      shape: { type: 'cylinder', radius: Math.max(size.x, size.z) / 2, height: size.y },
      offset: new THREE.Vector3(0, size.y / 2, 0),
      mass: prop.mass,
      surface: 'glass',
      kind: 'bottle',
      name: prop.names[0],
      position: prop.object.position,
      quaternion: prop.object.quaternion,
      angularDamping: 0.2,
    });
  }

  let hits = 0;
  const impulse = new THREE.Vector3();
  const centre = new THREE.Vector3();
  const target = new THREE.Vector3();
  const up = new THREE.Vector3(0, 1, 0);

  // Called by the weapon for a bullet that struck a dynamic body. Returns 'scored' (counts as a hit),
  // 'handled' (reacted, no score) or false (an ordinary prop: the weapon deals with it).
  function handleHit(hit, direction) {
    const entry = hit.info.entry;
    if (!entry) return false;

    if (entry.kind === 'bottle') {
      const bottle = bottles.find((candidate) => candidate.prop.entry === entry);
      if (!bottle) return false;
      const t = entry.body.translation();
      const size = bottle.prop.object.userData.size;
      centre.set(t.x, t.y + size.y * 0.5, t.z);
      fx.spawnShards(centre, direction, 16);
      fx.emitPuffs(centre, up, 2, { albedo: 0.5, size: 0.05, speed: 0.6, life: 0.6, opacity: 0.2 });
      audio.glassBreak(centre);
      physics.remove(entry);
      bottle.prop.object.visible = false;
      bottle.prop.entry = null;
      bottle.timer = BOTTLE_RESPAWN;
    } else if (entry.kind === 'target') {
      entry.body.applyImpulseAtPoint(impulse.copy(direction).multiplyScalar(WEAPON.impulse), hit.point, true);
      fx.impact(hit.point, hit.normal, 'steel');
      audio.gong(hit.point, 1);
    } else if (entry.kind === 'lamp') {
      entry.body.applyImpulseAtPoint(impulse.copy(direction).multiplyScalar(WEAPON.impulse * 0.7), hit.point, true);
      fx.impact(hit.point, hit.normal, 'metal');
      audio.creak(hit.point);
      return 'handled';
    } else {
      return false;
    }

    hits += 1;
    hud.setHits(hits);
    return 'scored';
  }

  function update(dt) {
    for (const bottle of bottles) {
      if (bottle.timer < 0) continue;
      bottle.timer -= dt;
      if (bottle.timer < 0) respawnBottle(bottle);
    }

    const awake = !lampEntry.body.isSleeping();
    if (awake) lampLight.shadow.needsUpdate = true;
    lampPivot.updateWorldMatrix(false, true);
    lampLight.getWorldPosition(lampInfo.position);
    lampLight.target.getWorldPosition(target);
    lampInfo.direction.subVectors(target, lampInfo.position).normalize();
  }

  return {
    handleHit,
    update,
    gongs,
    lamp: lampEntry,
    get hits() {
      return hits;
    },
  };
}
