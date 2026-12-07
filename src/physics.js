import * as THREE from 'three';
import RAPIER from '@dimforge/rapier3d-compat';

// Collision groups. A pair interacts when each one's membership is in the other's filter.
export const GROUP = { WORLD: 0x0001, PROP: 0x0002, PLAYER: 0x0004, DEBRIS: 0x0008, TARGET: 0x0010 };
const ALL = 0xffff;
const pack = (membership, filter) => (((membership & 0xffff) << 16) | (filter & 0xffff)) >>> 0;
export const collisionGroups = pack;

export const PHYSICS_STEP = 1 / 60;

const AXIS_Z = { x: Math.SQRT1_2, y: 0, z: 0, w: Math.SQRT1_2 }; // rotates a Y-axis shape onto Z
const AXIS_X = { x: 0, y: 0, z: Math.SQRT1_2, w: Math.SQRT1_2 }; // rotates a Y-axis shape onto X

// Builds the Rapier world from the level: exact triangle meshes for the building shell (so bullets land on
// the real surface), simple shapes for props, and dynamic bodies for everything the player can knock about.
export async function createPhysics(level) {
  await RAPIER.init();
  const world = new RAPIER.World({ x: 0, y: -9.81, z: 0 });
  world.timestep = PHYSICS_STEP;
  const events = new RAPIER.EventQueue(true);
  const meta = new Map(); // collider handle -> { kind, surface, name, entry }
  const dynamic = [];
  const fixed = world.createRigidBody(RAPIER.RigidBodyDesc.fixed());

  const register = (collider, info) => {
    meta.set(collider.handle, info);
    return collider;
  };
  const staticGroups = pack(GROUP.WORLD, ALL);

  function addStaticBox(box, surface = 'concrete', name = '') {
    const size = box.getSize(new THREE.Vector3());
    const centre = box.getCenter(new THREE.Vector3());
    const desc = RAPIER.ColliderDesc.cuboid(size.x / 2, size.y / 2, size.z / 2)
      .setTranslation(centre.x, centre.y, centre.z)
      .setCollisionGroups(staticGroups)
      .setFriction(0.9)
      .setRestitution(0.05);
    return register(world.createCollider(desc, fixed), { kind: 'world', surface, name });
  }

  function addStaticCylinder(centre, radius, halfHeight, surface = 'metal', name = '') {
    const desc = RAPIER.ColliderDesc.cylinder(halfHeight, radius)
      .setTranslation(centre.x, centre.y, centre.z)
      .setCollisionGroups(staticGroups)
      .setFriction(0.9)
      .setRestitution(0.05);
    return register(world.createCollider(desc, fixed), { kind: 'world', surface, name });
  }

  function addStaticTrimesh(geometry, surface = 'concrete', name = '') {
    const vertices = new Float32Array(geometry.attributes.position.array);
    const indices = new Uint32Array(geometry.index.array);
    let desc;
    try {
      desc = RAPIER.ColliderDesc.trimesh(vertices, indices, RAPIER.TriMeshFlags.FIX_INTERNAL_EDGES);
    } catch {
      desc = RAPIER.ColliderDesc.trimesh(vertices, indices);
    }
    desc.setCollisionGroups(staticGroups).setFriction(0.9).setRestitution(0.05);
    return register(world.createCollider(desc, fixed), { kind: 'world', surface, name });
  }

  // shape: { type: 'box', size } | { type: 'cylinder', radius, height, axis } | { type: 'ball', radius }
  //      | { type: 'capsule', radius, height }
  function shapeDesc(shape) {
    let desc;
    if (shape.type === 'box') desc = RAPIER.ColliderDesc.cuboid(shape.size.x / 2, shape.size.y / 2, shape.size.z / 2);
    else if (shape.type === 'cylinder') desc = RAPIER.ColliderDesc.cylinder(shape.height / 2, shape.radius);
    else if (shape.type === 'ball') desc = RAPIER.ColliderDesc.ball(shape.radius);
    else if (shape.type === 'capsule') desc = RAPIER.ColliderDesc.capsule(Math.max(shape.height / 2 - shape.radius, 0.001), shape.radius);
    else throw new Error(`unknown collider shape ${shape.type}`);
    if (shape.axis === 'z') desc.setRotation(AXIS_Z);
    if (shape.axis === 'x') desc.setRotation(AXIS_X);
    return desc;
  }

  // A body that code moves rather than forces (a range dummy). Bullets hit it; by default nothing collides with
  // it, so a target sliding along its rail never shoves the player or a prop.
  // shapes: [{ shape, offset, zone }] - one collider per entry, `zone` tags what part of the thing it is.
  function addKinematic({ shapes, position, quaternion = null, group = GROUP.TARGET, filter = GROUP.WORLD, surface = 'metal', kind = 'prop', name = '' }) {
    const bodyDesc = RAPIER.RigidBodyDesc.kinematicPositionBased().setTranslation(position.x, position.y, position.z);
    if (quaternion) bodyDesc.setRotation({ x: quaternion.x, y: quaternion.y, z: quaternion.z, w: quaternion.w });
    const body = world.createRigidBody(bodyDesc);
    const entry = { body, kind, surface, name };
    for (const { shape, offset = null, zone = null } of shapes) {
      const desc = shapeDesc(shape);
      if (offset) desc.setTranslation(offset.x, offset.y, offset.z);
      desc.setCollisionGroups(pack(group, filter));
      const collider = world.createCollider(desc, body);
      meta.set(collider.handle, { kind, surface, name, entry, zone });
    }
    return entry;
  }

  // offset places the shape relative to the body origin.
  function addDynamic({
    object = null,
    shape,
    offset = null,
    mass = 1,
    group = GROUP.PROP,
    filter = GROUP.WORLD | GROUP.PROP | GROUP.PLAYER | GROUP.TARGET,
    surface = 'metal',
    kind = 'prop',
    name = '',
    position,
    quaternion = null,
    linearDamping = 0.05,
    angularDamping = 0.4,
    canSleep = true,
    ccd = false,
    onImpact = null,
  }) {
    const bodyDesc = RAPIER.RigidBodyDesc.dynamic()
      .setTranslation(position.x, position.y, position.z)
      .setLinearDamping(linearDamping)
      .setAngularDamping(angularDamping)
      .setCanSleep(canSleep)
      .setCcdEnabled(ccd);
    if (quaternion) bodyDesc.setRotation({ x: quaternion.x, y: quaternion.y, z: quaternion.z, w: quaternion.w });
    const body = world.createRigidBody(bodyDesc);

    const desc = shapeDesc(shape);
    if (offset) desc.setTranslation(offset.x, offset.y, offset.z);
    desc.setMass(mass).setFriction(0.7).setRestitution(0.15).setCollisionGroups(pack(group, filter));
    if (onImpact) desc.setActiveEvents(RAPIER.ActiveEvents.COLLISION_EVENTS);
    const collider = world.createCollider(desc, body);

    const entry = { body, collider, object, kind, surface, mass, onImpact, prevSpeed: 0 };
    meta.set(collider.handle, { kind, surface, name, entry });
    dynamic.push(entry);
    return entry;
  }

  function remove(entry) {
    const index = dynamic.indexOf(entry);
    if (index < 0) return;
    dynamic.splice(index, 1);
    meta.delete(entry.collider.handle);
    world.removeRigidBody(entry.body);
  }

  // Returns { point, normal, distance, collider, info } for the first hit, or null.
  function castRay(origin, direction, maxDistance, { mask = ALL & ~GROUP.PLAYER & ~GROUP.DEBRIS, excludeBody = null } = {}) {
    const ray = new RAPIER.Ray(origin, direction, maxDistance);
    const hit = world.castRayAndGetNormal(ray, maxDistance, true, undefined, pack(ALL, mask), undefined, excludeBody ?? undefined);
    if (!hit) return null;
    const distance = hit.timeOfImpact ?? hit.toi;
    return {
      point: new THREE.Vector3(origin.x + direction.x * distance, origin.y + direction.y * distance, origin.z + direction.z * distance),
      normal: new THREE.Vector3(hit.normal.x, hit.normal.y, hit.normal.z),
      distance,
      collider: hit.collider,
      info: meta.get(hit.collider.handle) ?? { kind: 'world', surface: 'concrete' },
    };
  }

  function step() {
    for (const entry of dynamic) {
      if (entry.body.isSleeping()) continue;
      const v = entry.body.linvel();
      entry.prevSpeed = Math.hypot(v.x, v.y, v.z);
    }
    world.step(events);
    events.drainCollisionEvents((first, second, started) => {
      if (!started) return;
      const a = meta.get(first);
      const b = meta.get(second);
      if (a?.entry?.onImpact) a.entry.onImpact(b, a.entry.prevSpeed);
      if (b?.entry?.onImpact) b.entry.onImpact(a, b.entry.prevSpeed);
    });
  }

  // Copies body transforms onto the meshes they drive.
  function sync() {
    for (const entry of dynamic) {
      if (!entry.object || entry.body.isSleeping()) continue;
      const t = entry.body.translation();
      const r = entry.body.rotation();
      entry.object.position.set(t.x, t.y, t.z);
      entry.object.quaternion.set(r.x, r.y, r.z, r.w);
    }
  }

  const anyAwake = () => dynamic.some((entry) => !entry.body.isSleeping());

  /* ---- level ---- */
  addStaticBox(new THREE.Box3(new THREE.Vector3(-6, -1, -12), new THREE.Vector3(18, 0, 12)), 'concrete', 'ground');
  for (const { mesh, surface } of level.shell) addStaticTrimesh(mesh.geometry, surface, mesh.name);
  for (const collider of level.colliders) {
    if (collider.shape === 'cylinder') {
      const size = collider.box.getSize(new THREE.Vector3());
      const radius = collider.radius ?? Math.max(size.x, size.z) / 2;
      addStaticCylinder(collider.box.getCenter(new THREE.Vector3()), radius, size.y / 2, collider.surface, collider.name);
    } else {
      addStaticBox(collider.box, collider.surface, collider.name);
    }
  }

  const SURFACES = {
    Barrel_01: 'metal',
    wooden_crate_02: 'wood',
    old_military_crate: 'wood',
    old_tyre: 'rubber',
    rusted_wheel_rim_01: 'metal',
    propane_tank: 'metal',
    metal_jerrycan_green: 'metal',
    ammo_box: 'metal',
    spray_paint_bottles_02: 'metal',
    wine_bottles_01: 'glass',
  };
  for (const prop of level.dynamic) {
    const size = prop.object.userData.size;
    const surface = prop.glass ? 'glass' : SURFACES[prop.kit] ?? 'metal';
    const radius = Math.max(size.x, size.z) / 2;
    const shape = prop.shape === 'cylinder' ? { type: 'cylinder', radius, height: size.y, axis: prop.axis ?? 'y' } : { type: 'box', size };
    const position = prop.object.position;
    const entry = addDynamic({
      object: prop.object,
      shape,
      offset: new THREE.Vector3(0, size.y / 2, 0),
      mass: prop.mass,
      surface,
      kind: prop.glass ? 'bottle' : 'prop',
      name: prop.names[0],
      position,
      quaternion: prop.object.quaternion,
      angularDamping: prop.glass ? 0.2 : 0.5,
    });
    prop.entry = entry;
  }

  return { RAPIER, world, fixed, dynamic, addStaticBox, addStaticCylinder, addStaticTrimesh, addDynamic, addKinematic, remove, castRay, step, sync, anyAwake };
}
