// Runtime driver manager & rig: seating, leg/pedal IK, steering-wheel grip with
// hand-over-hand past +-120 deg, 3-phase gearbox shifting, spine/head dynamics,
// finger curl, and cockpit head-mesh hiding.
import * as THREE from "three";
import { GLTFLoader, type GLTF } from "three/addons/loaders/GLTFLoader.js";
import * as SkeletonUtils from "three/addons/utils/SkeletonUtils.js";
import type { CarDef } from "../cars";
import {
  DEFAULT_DRIVER_INPUT,
  driverAssetUrl,
  type CarInteriorTargets,
  type DriverDef,
  type DriversFile,
  type DriverUpdateInput,
} from "./types";
import {
  applyFingerCurl,
  applySpaceDeltaToBone,
  getTransformInSpace,
  solveTwoBoneIK,
  type BoneRestPose,
} from "./ik";

// ---- Constants ----
const DEG2RAD = Math.PI / 180;

// Hand-over-hand steering parameters (GAME_SPEC §5: re-grip past +-120 deg)
const REGRIP_TRIGGER_RAD = 120 * DEG2RAD;
const REGRIP_WINDOW_RAD = 50 * DEG2RAD; // arc transition span
const REGRIP_PERIOD_RAD = 240 * DEG2RAD; // 240 deg cycle keeps L/R >= 60 deg apart
const REGRIP_LIFT_M = 0.065; // lift along +wheelAxis toward driver while re-gripping

// Wrist-to-palm offset so the palm & curled fingers wrap cleanly around the OUTER rim tube
// (wrist->middle knuckle is ~10.5 cm on these rigs; placing wrist ~7.4 cm behind and ~3.0 cm
// radially outside the rim centerline puts the palm pocket directly on the rim tube with zero
// fingers stabbing inward into the spokes or airbag).
const RIM_WRIST_BACK_M = 0.074;
const RIM_WRIST_OUT_M = 0.030;
const RIM_WRIST_TANGENT_M = -0.026;
const KNOB_WRIST_BACK_M = 0.054;
const KNOB_WRIST_UP_M = 0.030;

// Seated posture baseline (pelvis tilt + backrest recline, countered by neck so gaze stays level)
const DEFAULT_RECLINE_DEG = 17;
const PELVIS_TILT_RAD = 0.13; // ~7.5 deg posterior pelvic tilt rotates glutes cleanly into seat pocket

interface HandBasis {
  restFwdLocal: THREE.Vector3;
  restPalmLocal: THREE.Vector3;
}

interface FingerBoneEntry {
  bone: THREE.Bone;
  restQuat: THREE.Quaternion;
  localFlexAxis: THREE.Vector3;
  /** Depth along finger (0 = proximal, 1 = middle, 2 = distal). */
  depth: number;
  isThumb: boolean;
}

interface WheelHandTarget {
  angleRad: number; // clockwise angle from 12 o'clock
  lift: number; // 0 = firmly on rim, 0..1 = lifted off rim during re-grip
}

function smoothstep(edge0: number, edge1: number, x: number): number {
  const t = THREE.MathUtils.clamp((x - edge0) / Math.max(1e-6, edge1 - edge0), 0, 1);
  return t * t * (3 - 2 * t);
}

/**
 * Evaluates a single hand's steering wheel rim angle & lift weight with alternating
 * hand-over-hand re-grips past +-120 deg.
 *
 * `isRight = false` => left hand (starts at -gripRad = 9 o'clock)
 * `isRight = true`  => right hand (starts at +gripRad = 3 o'clock)
 */
function evalWheelHand(
  wheelAngleRad: number,
  gripRad: number,
  isRight: boolean,
  out: WheelHandTarget,
): void {
  const baseAngle = isRight ? gripRad : -gripRad;
  const absA = Math.abs(wheelAngleRad);

  if (absA <= REGRIP_TRIGGER_RAD) {
    out.angleRad = baseAngle + wheelAngleRad;
    out.lift = 0;
    return;
  }

  // Mirror symmetry: compute as if turning RIGHT (a > 0), then reflect for LEFT (a < 0).
  const dir = wheelAngleRad >= 0 ? 1 : -1;
  // When turning right (dir=+1), right hand re-grips first (offset 0), left hand second (+100 deg).
  // When turning left  (dir=-1), left hand re-grips first (offset 0), right hand second (+100 deg).
  const isFirstRegripHand = (dir > 0 && isRight) || (dir < 0 && !isRight);
  const firstTrigger = isFirstRegripHand
    ? REGRIP_TRIGGER_RAD
    : REGRIP_TRIGGER_RAD + 100 * DEG2RAD;

  if (absA <= firstTrigger) {
    out.angleRad = baseAngle + wheelAngleRad;
    out.lift = 0;
    return;
  }

  const shifted = absA - firstTrigger;
  const cycleIndex = Math.floor(shifted / REGRIP_PERIOD_RAD);
  const phase = shifted - cycleIndex * REGRIP_PERIOD_RAD;

  if (phase < REGRIP_WINDOW_RAD) {
    // Active re-grip window: smoothly arc backward by REGRIP_PERIOD_RAD while lifting off rim
    const u = smoothstep(0, REGRIP_WINDOW_RAD, phase);
    const prevSteps = cycleIndex;
    const nextSteps = cycleIndex + 1;
    const prevAngle = baseAngle + wheelAngleRad - dir * prevSteps * REGRIP_PERIOD_RAD;
    const nextAngle = baseAngle + wheelAngleRad - dir * nextSteps * REGRIP_PERIOD_RAD;
    out.angleRad = THREE.MathUtils.lerp(prevAngle, nextAngle, u);
    out.lift = Math.sin(Math.PI * u);
  } else {
    // Firmly re-gripped on the new rim quadrant
    const steps = cycleIndex + 1;
    out.angleRad = baseAngle + wheelAngleRad - dir * steps * REGRIP_PERIOD_RAD;
    out.lift = 0;
  }
}

/** Returns subtle H-pattern gear throw offset in car space (metres). */
function gearGateOffset(gear: string, out: THREE.Vector3): THREE.Vector3 {
  switch (gear) {
    case "1":
      return out.set(-0.018, 0, -0.028);
    case "2":
      return out.set(-0.018, 0, 0.028);
    case "3":
      return out.set(0, 0, -0.028);
    case "4":
      return out.set(0, 0, 0.028);
    case "5":
      return out.set(0.018, 0, -0.028);
    case "R":
      return out.set(0.022, 0, 0.028);
    default:
      return out.set(0, 0, 0);
  }
}

export class DriverRig {
  readonly def: DriverDef;
  readonly root = new THREE.Group();
  private readonly model: THREE.Object3D;

  private readonly bones = new Map<string, THREE.Bone>();
  private readonly restPoses = new Map<THREE.Bone, BoneRestPose>();
  private readonly headObjects: THREE.Object3D[] = [];
  private readonly leftFingerBones: FingerBoneEntry[] = [];
  private readonly rightFingerBones: FingerBoneEntry[] = [];

  // Resolved key skeleton bones
  private hips: THREE.Bone | null = null;
  private pelvis: THREE.Bone | null = null;
  private spine: THREE.Bone | null = null;
  private spine1: THREE.Bone | null = null;
  private spine2: THREE.Bone | null = null;
  private chest: THREE.Bone | null = null;
  private neck: THREE.Bone | null = null;
  private head: THREE.Bone | null = null;
  private leftShoulder: THREE.Bone | null = null;
  private leftUpperArm: THREE.Bone | null = null;
  private leftForearm: THREE.Bone | null = null;
  private leftHand: THREE.Bone | null = null;
  private rightShoulder: THREE.Bone | null = null;
  private rightUpperArm: THREE.Bone | null = null;
  private rightForearm: THREE.Bone | null = null;
  private rightHand: THREE.Bone | null = null;
  private leftThigh: THREE.Bone | null = null;
  private leftCalf: THREE.Bone | null = null;
  private leftFoot: THREE.Bone | null = null;
  private rightThigh: THREE.Bone | null = null;
  private rightCalf: THREE.Bone | null = null;
  private rightFoot: THREE.Bone | null = null;

  // Derived rest-pose hand & foot local bases (orientation-agnostic)
  private leftHandBasis: HandBasis | null = null;
  private rightHandBasis: HandBasis | null = null;
  private leftFootBasis: HandBasis | null = null;
  private rightFootBasis: HandBasis | null = null;

  // Measured rest hips height & eye offset in model space
  private restHipsY = 0.95;
  private restHipsPos = new THREE.Vector3();

  // Mounted car state
  private carRoot: THREE.Object3D | null = null;
  private carDef: CarDef | null = null;
  private interior: CarInteriorTargets | null = null;
  private cockpitMode = false;

  // Steering wheel orthonormal basis in car space
  private readonly swPivot = new THREE.Vector3();
  private readonly swAxis = new THREE.Vector3(0, 0.4, 0.916);
  private readonly swRight = new THREE.Vector3(1, 0, 0);
  private readonly swUp = new THREE.Vector3(0, 0.916, -0.4);
  private swRadius = 0.18;
  private swAxisOffset = 0;
  private swHasNode = true;

  // Smoothed driving dynamics
  private smoothGLat = 0;
  private smoothYaw = 0;
  private smoothThrottle = 0;
  private smoothBrake = 0;

  // Per-frame scratch objects (zero allocations in update())
  private readonly sHipsTarget = new THREE.Vector3();
  private readonly sHipsParentPos = new THREE.Vector3();
  private readonly sHipsParentQuat = new THREE.Quaternion();
  private readonly sHipsParentScale = new THREE.Vector3();
  private readonly sDeltaQuat = new THREE.Quaternion();
  private readonly sAxisX = new THREE.Vector3(1, 0, 0);
  private readonly sAxisY = new THREE.Vector3(0, 1, 0);
  private readonly sAxisZ = new THREE.Vector3(0, 0, 1);
  private readonly sRestArmPole = new THREE.Vector3(0, 0, 1);
  private readonly sRestLegPole = new THREE.Vector3(0, 0, -1);

  private readonly sWheelHandL: WheelHandTarget = { angleRad: -Math.PI / 2, lift: 0 };
  private readonly sWheelHandR: WheelHandTarget = { angleRad: Math.PI / 2, lift: 0 };

  private readonly sRadial = new THREE.Vector3();
  private readonly sTangent = new THREE.Vector3();
  private readonly sTargetL = new THREE.Vector3();
  private readonly sTargetR = new THREE.Vector3();
  private readonly sPoleL = new THREE.Vector3();
  private readonly sPoleR = new THREE.Vector3();
  private readonly sHandFwdL = new THREE.Vector3();
  private readonly sHandPalmL = new THREE.Vector3();
  private readonly sHandFwdR = new THREE.Vector3();
  private readonly sHandPalmR = new THREE.Vector3();

  private readonly sKnobBase = new THREE.Vector3();
  private readonly sKnobFrom = new THREE.Vector3();
  private readonly sKnobTo = new THREE.Vector3();
  private readonly sKnobPos = new THREE.Vector3();
  private readonly sKnobFwd = new THREE.Vector3(0.15, -0.2, -0.96);
  private readonly sKnobPalm = new THREE.Vector3(-0.1, -0.98, -0.15);

  private readonly sFootTargetL = new THREE.Vector3();
  private readonly sFootTargetR = new THREE.Vector3();
  private readonly sKneePoleL = new THREE.Vector3();
  private readonly sKneePoleR = new THREE.Vector3();
  private readonly sFootFwdL = new THREE.Vector3();
  private readonly sFootSoleL = new THREE.Vector3();
  private readonly sFootFwdR = new THREE.Vector3();
  private readonly sFootSoleR = new THREE.Vector3();

  private readonly sShoulderPosL = new THREE.Vector3();
  private readonly sShoulderPosR = new THREE.Vector3();
  private readonly sHipPosL = new THREE.Vector3();
  private readonly sHipPosR = new THREE.Vector3();
  private readonly sTmpPos = new THREE.Vector3();
  private readonly sTmpQuat = new THREE.Quaternion();
  private readonly sTmpV1 = new THREE.Vector3();
  private readonly sTmpQ1 = new THREE.Quaternion();

  constructor(def: DriverDef, clonedScene: THREE.Object3D) {
    this.def = def;
    this.model = clonedScene;
    this.root.name = `driver_rig_${def.id}`;
    this.root.add(this.model);

    this.initSkeletonAndMeshes();
  }

  private initSkeletonAndMeshes(): void {
    const headSet = new Set(this.def.head_meshes ?? []);

    this.model.traverse((obj) => {
      // Index all bones & snapshot rest pose
      if ((obj as THREE.Bone).isBone) {
        const bone = obj as THREE.Bone;
        this.bones.set(bone.name, bone);
        this.restPoses.set(bone, {
          pos: bone.position.clone(),
          quat: bone.quaternion.clone(),
          scale: bone.scale.clone(),
        });
      }

      // Critical Three.js SkinnedMesh gotcha: prevent cockpit frustum culling when hips are behind camera!
      const mesh = obj as THREE.Mesh;
      if (mesh.isMesh) {
        mesh.frustumCulled = false;
        mesh.castShadow = true;
        mesh.receiveShadow = true;
      }

      // Collect head/hair/accessory nodes to hide in cockpit view
      if (headSet.size > 0 && this.matchesHeadMesh(obj, headSet)) {
        this.headObjects.push(obj);
      }
    });

    const b = this.def.bones;
    const findBone = (name: string | null | undefined): THREE.Bone | null => {
      if (!name) return null;
      return this.bones.get(name) ?? null;
    };

    this.hips = findBone(b.hips);
    this.pelvis = findBone(b.pelvis);
    this.spine = findBone(b.spine);
    this.spine1 = findBone(b.spine1);
    this.spine2 = findBone(b.spine2);
    this.chest = findBone(b.chest);
    this.neck = findBone(b.neck);
    this.head = findBone(b.head);

    this.leftShoulder = findBone(b.leftShoulder);
    this.leftUpperArm = findBone(b.leftUpperArm);
    this.leftForearm = findBone(b.leftForearm);
    this.leftHand = findBone(b.leftHand);

    this.rightShoulder = findBone(b.rightShoulder);
    this.rightUpperArm = findBone(b.rightUpperArm);
    this.rightForearm = findBone(b.rightForearm);
    this.rightHand = findBone(b.rightHand);

    this.leftThigh = findBone(b.leftThigh);
    this.leftCalf = findBone(b.leftCalf);
    this.leftFoot = findBone(b.leftFoot);

    this.rightThigh = findBone(b.rightThigh);
    this.rightCalf = findBone(b.rightCalf);
    this.rightFoot = findBone(b.rightFoot);

    // Measure rest hips position in driver root space
    if (this.hips) {
      getTransformInSpace(this.hips, this.root, this.restHipsPos, this.sTmpQuat);
      this.restHipsY = this.restHipsPos.y;
    } else {
      this.restHipsY = this.def.hips_height_m || 0.95;
    }

    // Derive rest-pose local hand & foot bases (orientation-agnostic)
    this.leftHandBasis = this.computeHandBasis(this.leftForearm, this.leftHand, false);
    this.rightHandBasis = this.computeHandBasis(this.rightForearm, this.rightHand, true);
    this.leftFootBasis = this.computeFootBasis(this.leftCalf, this.leftFoot);
    this.rightFootBasis = this.computeFootBasis(this.rightCalf, this.rightFoot);

    // Collect finger bones for natural grip curl
    if (this.leftHand && this.leftHandBasis) {
      this.collectFingers(this.leftHand, this.leftHandBasis, b.leftFingers, this.leftFingerBones);
    }
    if (this.rightHand && this.rightHandBasis) {
      this.collectFingers(this.rightHand, this.rightHandBasis, b.rightFingers, this.rightFingerBones);
    }
  }

  private matchesHeadMesh(obj: THREE.Object3D, headSet: Set<string>): boolean {
    if (headSet.has(obj.name)) return true;
    // GLTFLoader sometimes splits multi-material meshes into "<name>_1", "<name>_2"
    for (const h of headSet) {
      if (obj.name.startsWith(`${h}_`) || obj.name.startsWith(`${h}.`)) return true;
    }
    return false;
  }

  /**
   * Automatically computes a hand bone's local forward (wrist->fingers) and palm
   * normal vectors from its rest pose (finger children, drivers.json bone_axes, or
   * forearm continuation fallback). Works for any T-pose or A-pose rig.
   */
  private computeHandBasis(
    forearm: THREE.Bone | null,
    hand: THREE.Bone | null,
    isRight: boolean,
  ): HandBasis | null {
    if (!hand) return null;

    const handPos = new THREE.Vector3();
    const handQuat = new THREE.Quaternion();
    getTransformInSpace(hand, this.root, handPos, handQuat);
    const invHandQuat = handQuat.clone().invert();

    // Check if drivers.json explicitly specified hand forward/palm axes in root space
    const axes = this.def.bone_axes;
    const explicitFwd = isRight ? axes?.rightHandForward : axes?.leftHandForward;
    const explicitPalm = isRight ? axes?.rightHandPalm : axes?.leftHandPalm;
    if (explicitFwd && explicitPalm) {
      const f = new THREE.Vector3(...explicitFwd).normalize();
      const p = new THREE.Vector3(...explicitPalm).normalize();
      return {
        restFwdLocal: f.applyQuaternion(invHandQuat).normalize(),
        restPalmLocal: p.applyQuaternion(invHandQuat).normalize(),
      };
    }

    // Gather direct child bones of the hand to detect fingers
    const childBones = hand.children.filter((c): c is THREE.Bone => (c as THREE.Bone).isBone);
    const childPos = (bone: THREE.Bone): THREE.Vector3 => {
      const p = new THREE.Vector3();
      getTransformInSpace(bone, this.root, p, this.sTmpQuat);
      return p;
    };

    let fwdSpace: THREE.Vector3 | null = null;
    let palmSpace: THREE.Vector3 | null = null;

    if (childBones.length > 0) {
      const findByPattern = (re: RegExp) => childBones.find((c) => re.test(c.name));
      const indexB = findByPattern(/finger1|index/i);
      const middleB = findByPattern(/finger2|middle/i);
      const pinkyB = findByPattern(/finger4|pinky|little/i);
      const ringB = findByPattern(/finger3|ring/i);
      const thumbB = findByPattern(/finger0|thumb/i);

      // Forward direction: wrist -> middle finger (or average of non-thumb children)
      if (middleB) {
        fwdSpace = childPos(middleB).sub(handPos);
      } else {
        const nonThumb = childBones.filter((c) => c !== thumbB);
        const pool = nonThumb.length > 0 ? nonThumb : childBones;
        fwdSpace = new THREE.Vector3();
        for (const c of pool) fwdSpace.add(childPos(c).sub(handPos));
      }
      if (fwdSpace.lengthSq() > 1e-6) fwdSpace.normalize();
      else fwdSpace = null;

      // Across-knuckles direction: pinky/ring -> index (points toward thumb side)
      const outerB = pinkyB ?? ringB;
      if (fwdSpace && indexB && outerB && indexB !== outerB) {
        const across = childPos(indexB).sub(childPos(outerB));
        if (across.lengthSq() > 1e-6) {
          across.normalize();
          // Right hand: thumbSide x fwd = palm; Left hand: fwd x thumbSide = palm
          palmSpace = isRight
            ? new THREE.Vector3().crossVectors(across, fwdSpace)
            : new THREE.Vector3().crossVectors(fwdSpace, across);
          if (palmSpace.lengthSq() > 1e-6) palmSpace.normalize();
          else palmSpace = null;
        }
      }
    }

    // Fallback forward: continuation of forearm -> hand
    if (!fwdSpace && forearm) {
      const fPos = new THREE.Vector3();
      getTransformInSpace(forearm, this.root, fPos, this.sTmpQuat);
      fwdSpace = handPos.clone().sub(fPos);
      if (fwdSpace.lengthSq() > 1e-6) fwdSpace.normalize();
      else fwdSpace = new THREE.Vector3(isRight ? 1 : -1, 0, 0);
    }
    if (!fwdSpace) fwdSpace = new THREE.Vector3(isRight ? 1 : -1, 0, 0);

    // Fallback palm normal in rest pose (character facing -Z):
    // In T-pose palms face down (-Y); in A-pose palms face inward toward body (-X for R, +X for L).
    // Blend smoothly based on how vertical the arm hangs!
    if (!palmSpace) {
      const armDownness = THREE.MathUtils.clamp(-fwdSpace.y, 0, 1);
      const inwardX = isRight ? -1 : 1;
      palmSpace = new THREE.Vector3(inwardX * armDownness, -(1 - armDownness * 0.7), 0);
      palmSpace.addScaledVector(fwdSpace, -palmSpace.dot(fwdSpace));
      if (palmSpace.lengthSq() < 1e-5) palmSpace.set(0, -1, 0);
      palmSpace.normalize();
    }

    // Convert rest-pose space directions into handBone's local space
    return {
      restFwdLocal: fwdSpace.clone().applyQuaternion(invHandQuat).normalize(),
      restPalmLocal: palmSpace.clone().applyQuaternion(invHandQuat).normalize(),
    };
  }

  /** Computes a foot bone's local forward (towards toes -Z) and sole (-Y) directions in rest pose. */
  private computeFootBasis(calf: THREE.Bone | null, foot: THREE.Bone | null): HandBasis | null {
    if (!foot) return null;
    const footPos = new THREE.Vector3();
    const footQuat = new THREE.Quaternion();
    getTransformInSpace(foot, this.root, footPos, footQuat);
    const invFootQuat = footQuat.clone().invert();

    // Standing character faces -Z, soles face -Y
    let fwdSpace = new THREE.Vector3(0, 0, -1);
    const toeChild = foot.children.find((c): c is THREE.Bone => (c as THREE.Bone).isBone);
    if (toeChild) {
      const toePos = new THREE.Vector3();
      getTransformInSpace(toeChild, this.root, toePos, this.sTmpQuat);
      const diff = toePos.sub(footPos);
      if (diff.lengthSq() > 1e-5) fwdSpace.copy(diff).normalize();
    } else if (calf) {
      // Keep horizontal -Z default
      fwdSpace.set(0, 0, -1);
    }
    const soleSpace = new THREE.Vector3(0, -1, 0);
    return {
      restFwdLocal: fwdSpace.applyQuaternion(invFootQuat).normalize(),
      restPalmLocal: soleSpace.applyQuaternion(invFootQuat).normalize(),
    };
  }

  /** Discovers finger phalanx chains under a hand bone and precomputes each bone's flexion axis. */
  private collectFingers(
    hand: THREE.Bone,
    handBasis: HandBasis,
    explicitNames: string[] | undefined,
    out: FingerBoneEntry[],
  ): void {
    const handPos = new THREE.Vector3();
    const handQuat = new THREE.Quaternion();
    getTransformInSpace(hand, this.root, handPos, handQuat);

    // Rest-pose hand flexion axis in root space: handFwd x handPalm rotates fingers TOWARD palm!
    const handFwdSpace = handBasis.restFwdLocal.clone().applyQuaternion(handQuat).normalize();
    const handPalmSpace = handBasis.restPalmLocal.clone().applyQuaternion(handQuat).normalize();
    const flexAxisSpace = new THREE.Vector3().crossVectors(handFwdSpace, handPalmSpace).normalize();

    const allowed = explicitNames && explicitNames.length > 0 ? new Set(explicitNames) : null;

    const visit = (node: THREE.Object3D, depth: number, isThumbChain: boolean) => {
      for (const child of node.children) {
        if (!(child as THREE.Bone).isBone) continue;
        const bone = child as THREE.Bone;
        const thumb = isThumbChain || /thumb|finger0/i.test(bone.name);
        const include = allowed ? allowed.has(bone.name) : true;

        if (include && depth <= 2) {
          const rest = this.restPoses.get(bone);
          if (rest) {
            const bPos = new THREE.Vector3();
            const bQuat = new THREE.Quaternion();
            getTransformInSpace(bone, this.root, bPos, bQuat);
            const invB = bQuat.clone().invert();
            // For thumb, flex slightly angled inward toward palm
            const axisSpace = thumb
              ? flexAxisSpace.clone().addScaledVector(handFwdSpace, 0.35).normalize()
              : flexAxisSpace;
            const localFlexAxis = axisSpace.clone().applyQuaternion(invB).normalize();
            out.push({
              bone,
              restQuat: rest.quat.clone(),
              localFlexAxis,
              depth,
              isThumb: thumb,
            });
          }
        }
        if (depth < 2) visit(bone, depth + 1, thumb);
      }
    };

    visit(hand, 0, false);
  }

  /**
   * Mounts this driver into a car (`carRoot` = GLB scene root in car space:
   * +Y up, -Z forward, +X right, ground at y = 0 midway between axles).
   */
  mount(carRoot: THREE.Object3D, carDef: CarDef, interior: CarInteriorTargets): void {
    if (this.carRoot) this.unmount();

    this.carRoot = carRoot;
    this.carDef = carDef;
    this.interior = interior;

    this.root.position.set(0, 0, 0);
    this.root.quaternion.identity();
    this.root.scale.set(1, 1, 1);
    this.model.scale.setScalar(interior.driver_scale ?? 0.92);
    carRoot.add(this.root);

    // Build steering wheel orthonormal frame in car space
    this.swPivot.set(...carDef.steering_wheel.pivot);
    this.swAxis.set(...carDef.steering_wheel.axis).normalize();
    // worldUp x axis -> +X (3 o'clock, since axis.z > 0 pointing toward driver)
    this.swRight.crossVectors(this.sAxisY, this.swAxis);
    if (this.swRight.lengthSq() < 1e-5) this.swRight.set(1, 0, 0);
    else this.swRight.normalize();
    this.swUp.crossVectors(this.swAxis, this.swRight).normalize();
    this.swRadius = interior.steering_wheel_radius_m || 0.18;
    this.swAxisOffset = interior.steering_wheel_axis_offset_m ?? 0;
    this.swHasNode = carDef.steering_wheel.node !== null || carDef.id === "focus";

    this.smoothGLat = 0;
    this.smoothYaw = 0;
    this.smoothThrottle = 0;
    this.smoothBrake = 0;

    // Re-apply cockpit visibility setting
    this.setCockpitMode(this.cockpitMode);

    // Pose immediately so the very first frame has hands on the wheel (no T-pose flash!)
    this.update(0, DEFAULT_DRIVER_INPUT);
  }

  /** Hides driver head/hair meshes in cockpit mode only; restores them in chase/showroom views. */
  setCockpitMode(cockpit: boolean): void {
    this.cockpitMode = cockpit;
    for (const obj of this.headObjects) {
      obj.visible = !cockpit;
    }
  }

  get isCockpitMode(): boolean {
    return this.cockpitMode;
  }

  /** Updates seated posture, leg/pedal IK, steering hands, gearshift animation, and finger curl. */
  update(dt: number, partialInput?: Partial<DriverUpdateInput>): void {
    if (!this.carDef || !this.interior) return;

    const input: DriverUpdateInput = partialInput
      ? { ...DEFAULT_DRIVER_INPUT, ...partialInput }
      : DEFAULT_DRIVER_INPUT;

    const alpha = dt > 0 ? 1 - Math.exp(-Math.min(dt, 0.1) * 10) : 1;
    this.smoothGLat = THREE.MathUtils.lerp(this.smoothGLat, THREE.MathUtils.clamp(input.gLat, -1.5, 1.5), alpha);
    this.smoothYaw = THREE.MathUtils.lerp(this.smoothYaw, THREE.MathUtils.clamp(input.yawRate, -2.5, 2.5), alpha);
    this.smoothThrottle = THREE.MathUtils.lerp(this.smoothThrottle, THREE.MathUtils.clamp(input.throttle, 0, 1), alpha);
    this.smoothBrake = THREE.MathUtils.lerp(this.smoothBrake, THREE.MathUtils.clamp(input.brake, 0, 1), alpha);

    // 1. Reset all indexed bones to rest pose (clean, drift-free solve every frame)
    for (const [bone, rest] of this.restPoses) {
      bone.position.copy(rest.pos);
      bone.quaternion.copy(rest.quat);
      bone.scale.copy(rest.scale);
    }

    // 2. Seat hips at interior.seat_hips + tuning offsets (seatForward along -Z, seatHeight along +Y)
    const seat = this.interior.seat_hips;
    this.sHipsTarget.set(
      seat[0],
      seat[1] + input.seatHeight,
      seat[2] - input.seatForward,
    );

    if (this.hips) {
      // Place model root so hips lands accurately at sHipsTarget even if hips has a non-identity parent
      this.model.position.set(0, 0, 0);
      this.model.quaternion.identity();
      if (this.hips.parent && this.hips.parent !== this.root) {
        getTransformInSpace(
          this.hips.parent,
          this.root,
          this.sHipsParentPos,
          this.sHipsParentQuat,
          this.sHipsParentScale,
        );
      } else {
        this.sHipsParentPos.set(0, 0, 0);
        this.sHipsParentQuat.identity();
        this.sHipsParentScale.set(1, 1, 1);
      }
      // Compute offset from current rest hips position in root space to desired sHipsTarget
      getTransformInSpace(this.hips, this.root, this.sTmpPos, this.sTmpQuat);
      this.model.position.set(
        this.sHipsTarget.x - this.sTmpPos.x,
        this.sHipsTarget.y - this.sTmpPos.y,
        this.sHipsTarget.z - this.sTmpPos.z,
      );
    } else {
      // Fallback for unrigged/static mesh: place model floor at seat_hips.y - hips_height_m
      this.model.position.set(
        this.sHipsTarget.x,
        this.sHipsTarget.y - this.restHipsY,
        this.sHipsTarget.z,
      );
      return;
    }

    // 3. Pre-compute gear-shift phase envelope so upper torso & right shoulder can lean
    // naturally toward far-forward console shifters (Logan, Focus, Logan Police) while shifting.
    let rightShiftBlend = 0;
    let rightShiftGrip = 0;
    let shiftArcLift = 0;
    if (input.shifting && input.shiftProgress > 0 && input.shiftProgress < 1) {
      const p = THREE.MathUtils.clamp(input.shiftProgress, 0, 1);
      this.sKnobBase.set(...this.interior.shifter_knob);
      gearGateOffset(input.fromGear, this.sKnobFrom).add(this.sKnobBase);
      gearGateOffset(input.toGear, this.sKnobTo).add(this.sKnobBase);

      // Offset wrist slightly back (+Z) and up (+Y) from knob center so palm cups the knob cleanly
      this.sKnobFrom.y += KNOB_WRIST_UP_M;
      this.sKnobFrom.z += KNOB_WRIST_BACK_M;
      this.sKnobTo.y += KNOB_WRIST_UP_M;
      this.sKnobTo.z += KNOB_WRIST_BACK_M;

      if (p < 0.32) {
        // Phase 1: reach from steering wheel down to shifter knob in a smooth arc clearing rim & knee
        const u = smoothstep(0.0, 0.32, p);
        rightShiftBlend = u;
        rightShiftGrip = smoothstep(0.2, 0.32, p);
        this.sKnobPos.copy(this.sKnobFrom);
        shiftArcLift = Math.sin(Math.PI * u);
      } else if (p < 0.68) {
        // Phase 2: grip knob & push/pull cleanly into target gear gate
        const v = smoothstep(0.32, 0.68, p);
        rightShiftBlend = 1;
        rightShiftGrip = 1;
        this.sKnobPos.lerpVectors(this.sKnobFrom, this.sKnobTo, v);
        shiftArcLift = 0;
      } else {
        // Phase 3: release knob & return smoothly back to live 3 o'clock rim position
        const w = smoothstep(0.68, 1.0, p);
        rightShiftBlend = 1 - w;
        rightShiftGrip = 1 - smoothstep(0.68, 0.8, p);
        this.sKnobPos.copy(this.sKnobTo);
        shiftArcLift = Math.sin(Math.PI * w);
      }
    }

    // 4. Pose pelvis / spine / chest / neck / head (natural seated recline matching car seat backrest)
    const latRoll = THREE.MathUtils.clamp(-this.smoothGLat * 0.045, -0.06, 0.06); // subtle lateral lean (~3 deg)
    const cornerLookYaw = THREE.MathUtils.clamp(
      this.smoothYaw * 0.14 - input.steeringWheelAngle * 0.025,
      -0.22,
      0.22,
    );

    // Slight posterior pelvic tilt seats the buttocks naturally in the seat pocket (thigh IK solves independently)
    if (this.pelvis && this.pelvis !== this.hips) {
      this.applySpaceEulerToBone(this.pelvis, PELVIS_TILT_RAD, 0, 0);
    }

    // Keep spine behind driver_eye so chest/collar/jacket NEVER clip into the cockpit camera
    // during gear shifts; a subtle lean + right-clavicle drop lets the hand reach floor shifters cleanly.
    const shiftPitch = -0.05 * rightShiftBlend;
    const shiftYaw = 0.11 * rightShiftBlend;
    const shiftRoll = -0.055 * rightShiftBlend;
    const baseReclineRad = (this.interior.backrest_recline_deg ?? DEFAULT_RECLINE_DEG) * DEG2RAD;
    const neckCounterRad = -baseReclineRad * 0.72;

    const spineChain: THREE.Bone[] = [];
    if (this.spine) spineChain.push(this.spine);
    if (this.spine1 && this.spine1 !== this.chest) spineChain.push(this.spine1);
    if (this.spine2 && this.spine2 !== this.chest && this.spine2 !== this.spine1) spineChain.push(this.spine2);
    if (this.chest) spineChain.push(this.chest);

    const nSpine = Math.max(1, spineChain.length);
    const perRecline = (baseReclineRad + shiftPitch) / nSpine;
    const perRoll = (latRoll + shiftRoll) / nSpine;
    const perYaw = (cornerLookYaw * 0.15 + shiftYaw) / nSpine;
    for (let i = 0; i < spineChain.length; i++) {
      this.applySpaceEulerToBone(spineChain[i], perRecline, perYaw, perRoll);
    }

    // Neck & head counter-rotate to keep gaze level and forward while reclined or shifting
    this.applySpaceEulerToBone(
      this.neck,
      neckCounterRad - shiftPitch * 0.55,
      cornerLookYaw * 0.4 - shiftYaw * 0.5,
      -latRoll * 0.25 - shiftRoll * 0.4,
    );
    this.applySpaceEulerToBone(
      this.head,
      -baseReclineRad * 0.22 - shiftPitch * 0.35,
      cornerLookYaw * 0.55 - shiftYaw * 0.4,
      -latRoll * 0.3 - shiftRoll * 0.4,
    );

    // 5. Pose legs toward pedals (with outward knee pole hints so knees clear steering column & dash)
    this.poseLegs();

    // 6. Compute steering wheel hand targets (left = 9 o'clock, right = 3 o'clock, hand-over-hand > +-120 deg)
    const gripRad = THREE.MathUtils.clamp(input.handGripAngleDeg, 60, 115) * DEG2RAD;
    const effectiveWheelAngle = this.swHasNode
      ? input.steeringWheelAngle
      : THREE.MathUtils.clamp(input.steeringWheelAngle * 0.035, -0.05, 0.05);

    evalWheelHand(effectiveWheelAngle, gripRad, false, this.sWheelHandL);
    evalWheelHand(effectiveWheelAngle, gripRad, true, this.sWheelHandR);

    this.computeRimTargetAndOrient(
      this.sWheelHandL.angleRad,
      this.sWheelHandL.lift,
      false,
      this.sTargetL,
      this.sHandFwdL,
      this.sHandPalmL,
    );
    this.computeRimTargetAndOrient(
      this.sWheelHandR.angleRad,
      this.sWheelHandR.lift,
      true,
      this.sTargetR,
      this.sHandFwdR,
      this.sHandPalmR,
    );

    // 7. Blend right hand onto the gearbox shifter knob arc during active shift
    if (rightShiftBlend > 0) {
      this.sTargetR.lerp(this.sKnobPos, rightShiftBlend);
      // Clearance arc: lift slightly up (+Y) and back (+Z) mid-transit so forearm clears wheel rim & leg
      this.sTargetR.y += shiftArcLift * 0.055;
      this.sTargetR.z += shiftArcLift * 0.04;

      // Blend right hand orientation from rim grip to palm-down knob grip (pronated wrist)
      this.sHandFwdR.lerp(this.sKnobFwd, rightShiftBlend).normalize();
      this.sHandPalmR.lerp(this.sKnobPalm, rightShiftBlend).normalize();
    }

    // 7. Compute natural outward/downward elbow pole hints so elbows never clip ribcage or door
    if (this.leftUpperArm && this.leftForearm && this.leftHand) {
      getTransformInSpace(this.leftUpperArm, this.root, this.sShoulderPosL, this.sTmpQuat);
      this.sPoleL.set(
        this.sShoulderPosL.x - 0.24,
        this.sShoulderPosL.y - 0.38,
        this.sShoulderPosL.z + 0.14,
      );
      solveTwoBoneIK({
        spaceRoot: this.root,
        shoulderBone: this.leftShoulder,
        shoulderRestQuat: this.leftShoulder ? this.restPoses.get(this.leftShoulder)?.quat : undefined,
        upperBone: this.leftUpperArm,
        upperRestQuat: this.restPoses.get(this.leftUpperArm)!.quat,
        lowerBone: this.leftForearm,
        lowerRestQuat: this.restPoses.get(this.leftForearm)!.quat,
        endBone: this.leftHand,
        endRestQuat: this.restPoses.get(this.leftHand)!.quat,
        targetPos: this.sTargetL,
        polePos: this.sPoleL,
        restPoleDir: this.sRestArmPole,
        maxReachRatio: 0.98,
        clavicleWeight: 0.16,
        endAlign: this.leftHandBasis
          ? {
              targetFwd: this.sHandFwdL,
              targetPalm: this.sHandPalmL,
              restFwdLocal: this.leftHandBasis.restFwdLocal,
              restPalmLocal: this.leftHandBasis.restPalmLocal,
              maxJointAngleRad: 1.28,
              forearmTwistShare: 0.72,
            }
          : undefined,
      });
    }

    if (this.rightUpperArm && this.rightForearm && this.rightHand) {
      getTransformInSpace(this.rightUpperArm, this.root, this.sShoulderPosR, this.sTmpQuat);
      // During a shift, keep right elbow tucked slightly inward/back so it reaches the console smoothly
      const outX = THREE.MathUtils.lerp(0.24, 0.16, rightShiftBlend);
      const backZ = THREE.MathUtils.lerp(0.14, 0.22, rightShiftBlend);
      this.sPoleR.set(
        this.sShoulderPosR.x + outX,
        this.sShoulderPosR.y - 0.38,
        this.sShoulderPosR.z + backZ,
      );
      solveTwoBoneIK({
        spaceRoot: this.root,
        shoulderBone: this.rightShoulder,
        shoulderRestQuat: this.rightShoulder ? this.restPoses.get(this.rightShoulder)?.quat : undefined,
        upperBone: this.rightUpperArm,
        upperRestQuat: this.restPoses.get(this.rightUpperArm)!.quat,
        lowerBone: this.rightForearm,
        lowerRestQuat: this.restPoses.get(this.rightForearm)!.quat,
        endBone: this.rightHand,
        endRestQuat: this.restPoses.get(this.rightHand)!.quat,
        targetPos: this.sTargetR,
        polePos: this.sPoleR,
        restPoleDir: this.sRestArmPole,
        maxReachRatio: 0.985,
        clavicleWeight: THREE.MathUtils.lerp(0.18, 0.45, rightShiftBlend),
        endAlign: this.rightHandBasis
          ? {
              targetFwd: this.sHandFwdR,
              targetPalm: this.sHandPalmR,
              restFwdLocal: this.rightHandBasis.restFwdLocal,
              restPalmLocal: this.rightHandBasis.restPalmLocal,
              maxJointAngleRad: 1.28,
              forearmTwistShare: 0.72,
            }
          : undefined,
      });
    }

    // 8. Curl fingers naturally onto the steering rim / shifter knob (open slightly while lifting)
    const leftGrip = 1 - this.sWheelHandL.lift * 0.45;
    const rightWheelGrip = 1 - this.sWheelHandR.lift * 0.45;
    const rightGrip = THREE.MathUtils.lerp(rightWheelGrip, 0.45 + rightShiftGrip * 0.55, rightShiftBlend);
    this.poseFingers(this.leftFingerBones, leftGrip);
    this.poseFingers(this.rightFingerBones, rightGrip);
  }

  /** Poses both legs cleanly toward the car's left & right pedal targets with natural knee spread. */
  private poseLegs(): void {
    if (!this.interior) return;

    // Left leg -> dead pedal / clutch
    if (this.leftThigh && this.leftCalf && this.leftFoot) {
      getTransformInSpace(this.leftThigh, this.root, this.sHipPosL, this.sTmpQuat);
      this.sFootTargetL.set(...this.interior.pedal_left);
      // Knee pole: forward (-Z), cleanly above the front edge of the seat cushion, slightly outward (-X)
      this.sKneePoleL.set(
        this.sHipPosL.x - 0.07,
        this.sHipPosL.y + 0.16,
        (this.sHipPosL.z + this.sFootTargetL.z) * 0.5 - 0.18,
      );
      this.sFootFwdL.set(0, 0.25, -0.97).normalize();
      this.sFootSoleL.set(0, -0.97, -0.25).normalize();

      solveTwoBoneIK({
        spaceRoot: this.root,
        upperBone: this.leftThigh,
        upperRestQuat: this.restPoses.get(this.leftThigh)!.quat,
        lowerBone: this.leftCalf,
        lowerRestQuat: this.restPoses.get(this.leftCalf)!.quat,
        endBone: this.leftFoot,
        endRestQuat: this.restPoses.get(this.leftFoot)!.quat,
        targetPos: this.sFootTargetL,
        polePos: this.sKneePoleL,
        restPoleDir: this.sRestLegPole,
        maxReachRatio: 0.97,
        endAlign: this.leftFootBasis
          ? {
              targetFwd: this.sFootFwdL,
              targetPalm: this.sFootSoleL,
              restFwdLocal: this.leftFootBasis.restFwdLocal,
              restPalmLocal: this.leftFootBasis.restPalmLocal,
              maxJointAngleRad: 0.75,
              forearmTwistShare: 0.15,
            }
          : undefined,
      });
    }

    // Right leg -> throttle / brake (subtle lateral shift when braking + ankle pitch)
    if (this.rightThigh && this.rightCalf && this.rightFoot) {
      getTransformInSpace(this.rightThigh, this.root, this.sHipPosR, this.sTmpQuat);
      this.sFootTargetR.set(...this.interior.pedal_right);
      // Shift slightly left toward brake pedal when braking, push slightly forward when pressing
      const pedalPress = Math.max(this.smoothThrottle, this.smoothBrake);
      this.sFootTargetR.x -= this.smoothBrake * 0.045;
      this.sFootTargetR.z -= pedalPress * 0.025;

      this.sKneePoleR.set(
        this.sHipPosR.x + 0.07,
        this.sHipPosR.y + 0.16,
        (this.sHipPosR.z + this.sFootTargetR.z) * 0.5 - 0.18,
      );

      // Subtle ankle tilt: neutral toes slightly raised, pressing throttle/brake tips toes forward/down
      const ankleTilt = 0.28 - pedalPress * 0.22;
      this.sFootFwdR.set(0, Math.sin(ankleTilt), -Math.cos(ankleTilt)).normalize();
      this.sFootSoleR.set(0, -Math.cos(ankleTilt), -Math.sin(ankleTilt)).normalize();

      solveTwoBoneIK({
        spaceRoot: this.root,
        upperBone: this.rightThigh,
        upperRestQuat: this.restPoses.get(this.rightThigh)!.quat,
        lowerBone: this.rightCalf,
        lowerRestQuat: this.restPoses.get(this.rightCalf)!.quat,
        endBone: this.rightFoot,
        endRestQuat: this.restPoses.get(this.rightFoot)!.quat,
        targetPos: this.sFootTargetR,
        polePos: this.sKneePoleR,
        restPoleDir: this.sRestLegPole,
        maxReachRatio: 0.97,
        endAlign: this.rightFootBasis
          ? {
              targetFwd: this.sFootFwdR,
              targetPalm: this.sFootSoleR,
              restFwdLocal: this.rightFootBasis.restFwdLocal,
              restPalmLocal: this.rightFootBasis.restPalmLocal,
              maxJointAngleRad: 0.8,
              forearmTwistShare: 0.15,
            }
          : undefined,
      });
    }
  }

  /**
   * Computes wrist IK target position + hand forward/palm orientation on the steering wheel rim
   * at clockwise angle `theta` from 12 o'clock and re-grip lift weight `lift` (0..1).
   */
  private computeRimTargetAndOrient(
    theta: number,
    lift: number,
    isRight: boolean,
    outPos: THREE.Vector3,
    outFwd: THREE.Vector3,
    outPalm: THREE.Vector3,
  ): void {
    const c = Math.cos(theta);
    const s = Math.sin(theta);

    // Radial outward vector from hub to rim grip point
    this.sRadial.copy(this.swUp).multiplyScalar(c).addScaledVector(this.swRight, s).normalize();

    // Tangent pointing "up" toward the driver's thumb along the rim:
    // Left hand: clockwise tangent (-sin*up + cos*right) => +up at 9 o'clock (-pi/2)
    // Right hand: counter-clockwise tangent (sin*up - cos*right) => +up at 3 o'clock (+pi/2)
    if (isRight) {
      this.sTangent.copy(this.swUp).multiplyScalar(s).addScaledVector(this.swRight, -c).normalize();
    } else {
      this.sTangent.copy(this.swUp).multiplyScalar(-s).addScaledVector(this.swRight, c).normalize();
    }

    // Wrist position: behind the rim plane (+swAxis), radially outside (+sRadial), and slightly
    // below along -sTangent so the palm grip pocket wraps snugly around the outer rim tube while
    // curled fingers close cleanly around the front/inside of the rim (never stabbing the spokes/airbag).
    const backOffset = this.swAxisOffset + RIM_WRIST_BACK_M + lift * REGRIP_LIFT_M;
    const radDist = this.swRadius + RIM_WRIST_OUT_M + lift * 0.025;
    outPos
      .copy(this.swPivot)
      .addScaledVector(this.sRadial, radDist)
      .addScaledVector(this.swAxis, backOffset)
      .addScaledVector(this.sTangent, RIM_WRIST_TANGENT_M);

    // Hand forward (wrist -> knuckles): forward across the rim (-swAxis) and up along rim (+sTangent),
    // NOT angled inward toward the airbag hub.
    outFwd
      .copy(this.swAxis)
      .multiplyScalar(-0.89)
      .addScaledVector(this.sTangent, 0.44)
      .addScaledVector(this.sRadial, -0.05)
      .normalize();

    // Palm faces radially inward onto the outer rim tube (-radial) with slight forward wrap (-swAxis)
    outPalm
      .copy(this.sRadial)
      .multiplyScalar(-0.94)
      .addScaledVector(this.swAxis, -0.34)
      .normalize();
  }

  /** Applies small car-space Euler offsets (pitch around +X, yaw around +Y, roll around +Z) to a spine/head bone. */
  private applySpaceEulerToBone(bone: THREE.Bone | null, pitchX: number, yawY: number, rollZ: number): void {
    if (!bone) return;
    const rest = this.restPoses.get(bone);
    if (!rest) return;
    this.sDeltaQuat.identity();
    if (Math.abs(yawY) > 1e-5) {
      this.sTmpQ1.setFromAxisAngle(this.sAxisY, yawY);
      this.sDeltaQuat.multiply(this.sTmpQ1);
    }
    if (Math.abs(pitchX) > 1e-5) {
      this.sTmpQ1.setFromAxisAngle(this.sAxisX, pitchX);
      this.sDeltaQuat.multiply(this.sTmpQ1);
    }
    if (Math.abs(rollZ) > 1e-5) {
      this.sTmpQ1.setFromAxisAngle(this.sAxisZ, rollZ);
      this.sDeltaQuat.multiply(this.sTmpQ1);
    }
    applySpaceDeltaToBone(bone, rest.quat, this.root, this.sDeltaQuat);
  }

  /** Curls discovered finger bones smoothly according to grip strength (0 = open, 1 = gripping rim/knob). */
  private poseFingers(entries: FingerBoneEntry[], gripStrength: number): void {
    const g = THREE.MathUtils.clamp(gripStrength, 0, 1);
    for (let i = 0; i < entries.length; i++) {
      const e = entries[i];
      let angle: number;
      if (e.isThumb) {
        angle = (e.depth === 0 ? 0.18 : e.depth === 1 ? 0.28 : 0.22) * g;
      } else {
        angle = (e.depth === 0 ? 0.92 : e.depth === 1 ? 1.18 : 0.75) * g;
      }
      applyFingerCurl(e.bone, e.restQuat, e.localFlexAxis, angle);
    }
  }

  /** Returns the car's recommended cockpit eye point (aligned with the driver's seated eyes). */
  get driverEye(): [number, number, number] | null {
    return this.interior?.driver_eye ?? null;
  }

  /** Detaches the driver rig from its current car without disposing cached GLB resources. */
  unmount(): void {
    if (this.root.parent) {
      this.root.parent.remove(this.root);
    }
    this.carRoot = null;
    this.carDef = null;
    this.interior = null;
  }

  /** Cleanly unmounts and releases this rig's references. */
  dispose(): void {
    this.unmount();
    this.bones.clear();
    this.restPoses.clear();
    this.headObjects.length = 0;
    this.leftFingerBones.length = 0;
    this.rightFingerBones.length = 0;
  }

  /** Debug helper: returns current car-space positions of key joints (useful for playtest diagnostics). */
  debugJoints(): Record<string, [number, number, number]> {
    const out: Record<string, [number, number, number]> = {};
    const add = (label: string, bone: THREE.Bone | null) => {
      if (!bone) return;
      getTransformInSpace(bone, this.root, this.sTmpV1, this.sTmpQuat);
      out[label] = [+this.sTmpV1.x.toFixed(3), +this.sTmpV1.y.toFixed(3), +this.sTmpV1.z.toFixed(3)];
    };
    add("hips", this.hips);
    add("head", this.head);
    add("leftHand", this.leftHand);
    add("rightHand", this.rightHand);
    add("leftFoot", this.leftFoot);
    add("rightFoot", this.rightFoot);
    return out;
  }
}

/**
 * Loads & caches driver GLB templates from `drivers.json` and spawns independent
 * `DriverRig` instances via `SkeletonUtils.clone`.
 */
export class DriverManager {
  readonly file: DriversFile;
  private readonly loader = new GLTFLoader();
  private readonly cache = new Map<string, THREE.Object3D>();
  private readonly inflight = new Map<string, Promise<THREE.Object3D>>();

  constructor(driversFile: DriversFile) {
    this.file = driversFile;
  }

  get drivers(): DriverDef[] {
    return this.file.drivers;
  }

  getDriverDef(driverId: string): DriverDef | null {
    return this.file.drivers.find((d) => d.id === driverId) ?? null;
  }

  /**
   * Returns exact measured interior targets for `carId` from `drivers.json`,
   * falling back to a safe geometric estimate derived from `carDef` if missing.
   */
  getInteriorTargets(carId: string, carDef?: CarDef): CarInteriorTargets {
    const found = this.file.cars[carId];
    if (found) return found;

    const eye = carDef?.driver_eye ?? [-0.34, 1.2, 0.0];
    const pivot = carDef?.steering_wheel.pivot ?? [eye[0], eye[1] - 0.27, eye[2] - 0.5];
    return {
      steering_wheel_radius_m: 0.18,
      shifter_knob: [0.0, pivot[1] - 0.26, pivot[2] + 0.18],
      seat_hips: [eye[0], eye[1] - 0.72, eye[2] + 0.06],
      pedal_left: [eye[0] - 0.12, eye[1] - 0.92, pivot[2] - 0.28],
      pedal_right: [eye[0] + 0.1, eye[1] - 0.92, pivot[2] - 0.28],
    };
  }

  /** Preloads a driver GLB into the cache. */
  async preload(driverId: string): Promise<void> {
    await this.loadTemplate(driverId);
  }

  /** Preloads every driver GLB in drivers.json into the cache. */
  async preloadAll(): Promise<void> {
    await Promise.all(
      this.file.drivers.map((d) => this.preload(d.id).catch((e) => console.warn(`[driver] preload ${d.id}:`, e))),
    );
  }

  /** Synchronously clones a preloaded driver template (null if not yet cached). */
  createRigSync(driverId: string): DriverRig | null {
    const def = this.getDriverDef(driverId);
    const template = this.cache.get(driverId);
    if (!def || !template) return null;
    return new DriverRig(def, SkeletonUtils.clone(template));
  }

  /** Picks a random preloaded driver and returns a new independent DriverRig. */
  createRandomRigSync(rng: () => number = Math.random): DriverRig | null {
    const ready = this.file.drivers.filter((d) => this.cache.has(d.id));
    if (!ready.length) return null;
    const pick = ready[Math.floor(rng() * ready.length)];
    return this.createRigSync(pick.id);
  }

  /** Creates a new independent `DriverRig` instance for the given driver id. */
  async createRig(driverId: string): Promise<DriverRig> {
    const def = this.getDriverDef(driverId);
    if (!def) throw new Error(`Unknown driver id: "${driverId}"`);
    const template = await this.loadTemplate(driverId);
    const cloned = SkeletonUtils.clone(template);
    return new DriverRig(def, cloned);
  }

  private async loadTemplate(driverId: string): Promise<THREE.Object3D> {
    const cached = this.cache.get(driverId);
    if (cached) return cached;
    const pending = this.inflight.get(driverId);
    if (pending) return pending;

    const def = this.getDriverDef(driverId);
    if (!def) throw new Error(`Unknown driver id: "${driverId}"`);

    const promise = this.loader
      .loadAsync(driverAssetUrl(def.file))
      .then((gltf: GLTF) => {
        this.cache.set(driverId, gltf.scene);
        return gltf.scene;
      })
      .finally(() => {
        this.inflight.delete(driverId);
      });

    this.inflight.set(driverId, promise);
    return promise;
  }
}
