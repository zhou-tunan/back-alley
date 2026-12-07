import * as THREE from 'three';
import { clone as cloneSkinned } from 'three/addons/utils/SkeletonUtils.js';

// First-person arms: a CC0 MakeHuman-derived rig (OpenGameArt "fps arms (rigged only)" by para) posed in code
// around the pistol grip. The rig is IK-driven in Blender and carries no animation, so the pose below is written
// straight onto the arm bones. Everything is expressed in the space of whatever `group` is parented to (the
// pistol's model space for the gun hands, world space for the ladder hands).
//
// The rig's bones are authored in decimetres under a root scaled by 0.1, so `group` keeps that scale and bone
// positions are multiplied by UNITS when written.

const UNITS = 10;
const FINGERS = ['index', 'middle', 'ring', 'pinky'];
const DEG = Math.PI / 180;
const X_AXIS = new THREE.Vector3(1, 0, 0);
const Y_AXIS = new THREE.Vector3(0, 1, 0);
const Z_AXIS = new THREE.Vector3(0, 0, 1);

// Hand frame: +Y runs from the wrist to the knuckles, +Z out of the palm, and the third axis runs across the
// palm (towards the thumb on the right hand, towards the little finger on the left).
//   fingers / palm     directions of the hand's +Y and +Z in pistol space (the palm is orthogonalised)
//   anchor / target    a point of the hand (bone units) that is placed on a point of the pistol (metres)
//   forearm / upper    elbow -> wrist and shoulder -> elbow directions
//   curl               total flexion of each finger joint in degrees (knuckle, middle, tip)
//   spread             degrees each finger swings in the palm plane, positive towards the thumb
//   thumb              direction of the thumb's first bone in hand space, a twist about it, and the flexion of
//                      its last two joints
// The grip was fitted numerically against the pistol's own geometry (frame outline, trigger guard opening, trigger
// blade): each finger is closed joint by joint until it meets the grip, the trigger finger and both thumbs are
// fitted to explicit points on the gun, and `spread` cancels the rig's per-finger flexion-axis tilt so a finger
// stays on its knuckle's height while it wraps.
export const HAND_POSE = {
  right: {
    fingers: [1, 0, 0],
    palm: [0.25, 0, -0.97],
    anchor: [-0.12, 0.6, 0.11],
    target: [-0.035, -0.02, 0.0145],
    forearm: [0.9, 0.42, -0.1],
    upper: [0.5, 0.75, -0.43],
    curl: { index: [25.5, 43, 27.5], middle: [75, 37, 85], ring: [71, 34, 58], pinky: [95, 25, 12] },
    spread: { index: 10.5, middle: 15, ring: 25, pinky: -25 },
    thumb: { dir: [0.31, 0.6, 0.9], twist: -3.4, curl: [19.4, 18.9] },
  },
  left: {
    fingers: [0.99, 0, 0.1],
    palm: [0, 0.05, 1],
    anchor: [0.1, 0.6, 0.11],
    target: [-0.02, -0.0555, -0.036],
    forearm: [0.85, 0.45, 0.25],
    upper: [0.45, 0.75, 0.48],
    curl: { index: [67, 37, 14], middle: [72, 28, 14], ring: [57, 45, 14], pinky: [95, 29, 14] },
    spread: { index: 25, middle: 0, ring: -25, pinky: -10 },
    thumb: { dir: [-0.29, 0.75, 0.3], twist: -5.2, curl: [9, 0] },
  },
};

const vec = (a) => new THREE.Vector3(a[0], a[1], a[2]);

// A quaternion's rotation angle about its own X axis (the finger bones rest slightly curled).
function curlAngle(q) {
  return 2 * Math.atan2(q.x, q.w);
}

// `layer` picks the camera that draws the arms: 1 is the weapon pass (its own field of view), 0 the world camera.
export function createHands({ assets, layer = 1 }) {
  const source = assets.arms;
  if (!source) throw new Error('fps_arms: model is missing');
  // Each caller gets its own skeleton, so the gun hands and the ladder hands can be posed independently.
  const root = cloneSkinned(source.scene);
  let mesh = null;
  root.traverse((object) => {
    if (object.isSkinnedMesh) mesh = object;
  });
  if (!mesh) throw new Error('fps_arms: skinned mesh is missing');
  const bone = (name) => {
    // The skeleton's bone list only holds the deforming bones; the rig's "_end" markers live in the scene graph.
    const found = root.getObjectByName(name);
    if (!found) throw new Error(`fps_arms: bone "${name}" is missing`);
    return found;
  };
  root.updateMatrixWorld(true);

  const group = new THREE.Group();
  group.name = 'hands';
  group.scale.setScalar(1 / UNITS);
  group.add(mesh);
  mesh.material = new THREE.MeshStandardMaterial({ map: source.map, roughness: 0.66, metalness: 0, envMapIntensity: 0.7 });
  mesh.material.fog = false;
  mesh.layers.set(layer);
  mesh.castShadow = false;
  mesh.receiveShadow = true;
  mesh.frustumCulled = false;

  const sides = {};
  for (const [side, suffix] of [
    ['right', 'R'],
    ['left', 'L'],
  ]) {
    const hand = bone(`hand${suffix}`);
    const forearm = bone(`forearm${suffix}`);
    const upper = bone(`upper_arm${suffix}`);
    const deltoid = bone(`deltoid${suffix}`);
    const clavicle = bone(`clavicle${suffix}`);
    const handRest = hand.getWorldQuaternion(new THREE.Quaternion());
    const forearmRest = forearm.getWorldQuaternion(new THREE.Quaternion());
    const upperRest = upper.getWorldQuaternion(new THREE.Quaternion());
    const fingers = {};
    for (const finger of FINGERS) {
      fingers[finger] = [1, 2, 3].map((index) => {
        const joint = bone(`f_${finger}0${index}${suffix}`);
        return { bone: joint, rest: joint.quaternion.clone(), restCurl: curlAngle(joint.quaternion) };
      });
    }
    const thumb = [1, 2, 3].map((index) => {
      const joint = bone(`thumb0${index}${suffix}`);
      return { bone: joint, rest: joint.quaternion.clone(), restCurl: curlAngle(joint.quaternion) };
    });
    sides[side] = {
      suffix,
      hand,
      forearm,
      upper,
      deltoid,
      clavicle,
      // How the forearm and upper arm sit relative to the hand and forearm in the rig's own rest pose.
      forearmInHand: handRest.clone().invert().multiply(forearmRest),
      upperInForearm: forearmRest.clone().invert().multiply(upperRest),
      forearmLength: bone(`forearm${suffix}_end`).position.y,
      upperLength: forearm.position.y,
      // The shoulder end of the chain, so the stump stays attached to the upper arm.
      upperOffset: upper.position.clone(),
      upperRest: upper.quaternion.clone(),
      deltoidOffset: deltoid.position.clone(),
      deltoidRest: deltoid.quaternion.clone(),
      fingers,
      thumb,
      thumbRestDir: Y_AXIS.clone().applyQuaternion(thumb[0].rest),
    };
    // The arm chain is detached from the rig's IK controls; every bone is driven directly from `group`.
    group.add(clavicle, deltoid, upper, forearm, hand);
  }

  const x = new THREE.Vector3();
  const y = new THREE.Vector3();
  const z = new THREE.Vector3();
  const wrist = new THREE.Vector3();
  const elbow = new THREE.Vector3();
  const direction = new THREE.Vector3();
  const local = new THREE.Vector3();
  const basis = new THREE.Matrix4();
  const handQ = new THREE.Quaternion();
  const armQ = new THREE.Quaternion();
  const bend = new THREE.Quaternion();
  const turn = new THREE.Quaternion();

  function applySide(side, pose) {
    const rig = sides[side];
    const thumbSide = side === 'right' ? -1 : 1; // rotation about the palm normal that swings a finger towards the thumb

    y.copy(vec(pose.fingers)).normalize();
    z.copy(vec(pose.palm));
    z.addScaledVector(y, -z.dot(y)).normalize();
    x.crossVectors(y, z);
    handQ.setFromRotationMatrix(basis.makeBasis(x, y, z));
    wrist
      .copy(vec(pose.target))
      .multiplyScalar(UNITS)
      .addScaledVector(x, -pose.anchor[0])
      .addScaledVector(y, -pose.anchor[1])
      .addScaledVector(z, -pose.anchor[2]);
    rig.hand.position.copy(wrist);
    rig.hand.quaternion.copy(handQ);

    // Forearm: start from the hand's orientation and bend the wrist by the shortest rotation onto the forearm.
    direction.copy(vec(pose.forearm)).normalize();
    local.set(direction.dot(x), direction.dot(y), direction.dot(z));
    bend.setFromUnitVectors(Y_AXIS, local);
    armQ.copy(handQ).multiply(bend).multiply(rig.forearmInHand);
    elbow.copy(wrist).addScaledVector(direction, -rig.forearmLength);
    rig.forearm.position.copy(elbow);
    rig.forearm.quaternion.copy(armQ);

    direction.copy(vec(pose.upper)).normalize();
    local.copy(direction).applyQuaternion(turn.copy(armQ).invert());
    bend.setFromUnitVectors(Y_AXIS, local);
    rig.upper.position.copy(elbow).addScaledVector(direction, -rig.upperLength);
    rig.upper.quaternion.copy(armQ).multiply(bend).multiply(rig.upperInForearm);

    // The shoulder bones follow the upper arm so the cut end of the mesh moves with it.
    rig.deltoid.quaternion.copy(rig.upper.quaternion).multiply(turn.copy(rig.upperRest).invert());
    rig.deltoid.position.copy(rig.upper.position).sub(local.copy(rig.upperOffset).applyQuaternion(rig.deltoid.quaternion));
    rig.clavicle.quaternion.copy(rig.deltoid.quaternion).multiply(turn.copy(rig.deltoidRest).invert());
    rig.clavicle.position.copy(rig.deltoid.position).sub(local.copy(rig.deltoidOffset).applyQuaternion(rig.clavicle.quaternion));

    for (const finger of FINGERS) {
      const joints = rig.fingers[finger];
      const curl = pose.curl[finger];
      joints.forEach((joint, index) => {
        joint.bone.quaternion.copy(joint.rest);
        if (index === 0) {
          joint.bone.quaternion.multiply(turn.setFromAxisAngle(Z_AXIS, thumbSide * pose.spread[finger] * DEG));
        }
        joint.bone.quaternion.multiply(turn.setFromAxisAngle(X_AXIS, curl[index] * DEG - joint.restCurl));
      });
    }

    const thumb = rig.thumb;
    local.copy(vec(pose.thumb.dir)).normalize();
    thumb[0].bone.quaternion.copy(turn.setFromUnitVectors(rig.thumbRestDir, local)).multiply(thumb[0].rest);
    thumb[0].bone.quaternion.multiply(turn.setFromAxisAngle(Y_AXIS, pose.thumb.twist * DEG));
    for (const index of [1, 2]) {
      thumb[index].bone.quaternion.copy(thumb[index].rest).multiply(turn.setFromAxisAngle(X_AXIS, pose.thumb.curl[index - 1] * DEG - thumb[index].restCurl));
    }
  }

  function apply(pose = HAND_POSE) {
    applySide('right', pose.right);
    applySide('left', pose.left);
  }
  apply();

  return {
    group,
    mesh,
    apply,
    // Forearm and upper-arm lengths in metres, for aiming an arm at something.
    lengths: Object.fromEntries(
      Object.entries(sides).map(([side, rig]) => [side, { forearm: rig.forearmLength / UNITS, upper: rig.upperLength / UNITS }]),
    ),
    // Merge a partial pose (plain JSON) into the current one and re-apply; used to tune the grip from the console.
    setPose(patch) {
      for (const side of ['right', 'left']) {
        if (!patch[side]) continue;
        for (const [key, value] of Object.entries(patch[side])) {
          if (value && typeof value === 'object' && !Array.isArray(value)) Object.assign(HAND_POSE[side][key], value);
          else HAND_POSE[side][key] = value;
        }
      }
      apply();
    },
  };
}
