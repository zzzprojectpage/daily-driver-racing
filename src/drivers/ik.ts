// Analytic two-bone IK solver & skeleton-space helpers.
// Completely rest-orientation agnostic: computes exact bone directions from the
// posed skeleton in a shared reference space (car space), never relying on
// hardcoded bone Euler conventions.
import * as THREE from "three";

export interface BoneRestPose {
  pos: THREE.Vector3;
  quat: THREE.Quaternion;
  scale: THREE.Vector3;
}

export interface EndAlignOptions {
  /** Desired forward direction of the hand/foot in spaceRoot (e.g. wrist -> knuckles). */
  targetFwd: THREE.Vector3;
  /** Desired palm/sole direction in spaceRoot (perpendicular-ish to targetFwd). */
  targetPalm: THREE.Vector3;
  /** Forward direction in the endBone's own local space (derived once from rest pose). */
  restFwdLocal: THREE.Vector3;
  /** Palm/sole direction in the endBone's own local space (derived once from rest pose). */
  restPalmLocal: THREE.Vector3;
  /** Maximum angular bend allowed at the wrist/ankle joint relative to rest (radians). */
  maxJointAngleRad?: number;
  /** Fraction [0..1] of axial forearm/shin pronation-supination twist shared onto lowerBone. */
  forearmTwistShare?: number;
}

export interface TwoBoneIKOptions {
  /** Reference coordinate frame (typically DriverRig.root == car space). */
  spaceRoot: THREE.Object3D;
  /** Optional clavicle/shoulder bone for subtle reach assist. */
  shoulderBone?: THREE.Bone | null;
  shoulderRestQuat?: THREE.Quaternion;
  upperBone: THREE.Bone;
  upperRestQuat: THREE.Quaternion;
  lowerBone: THREE.Bone;
  lowerRestQuat: THREE.Quaternion;
  endBone: THREE.Bone;
  endRestQuat?: THREE.Quaternion;
  /** Target position for endBone in spaceRoot coordinates. */
  targetPos: THREE.Vector3;
  /** Pole hint position in spaceRoot coordinates (where elbow/knee should point). */
  polePos: THREE.Vector3;
  /** Unit vector in spaceRoot pointing toward convex joint bend side in the rest pose
   *  (e.g. +Z for arms facing -Z so elbows flex forward, -Z for legs so knees flex back). */
  restPoleDir: THREE.Vector3;
  /** Maximum reach clamp as fraction of (L1 + L2) to avoid straight-arm lock / NaN. */
  maxReachRatio?: number;
  /** Subtle clavicle assist weight (0..0.35). Only used if shoulderBone is set. */
  clavicleWeight?: number;
  /** Optional orientation alignment for the end effector (hand/foot). */
  endAlign?: EndAlignOptions;
}

export interface TwoBoneIKResult {
  solved: boolean;
  clamped: boolean;
  upperLen: number;
  lowerLen: number;
  endPos: THREE.Vector3;
}

// ---- Pre-allocated module scratch objects (zero per-frame allocations) ----
const sChain: THREE.Object3D[] = [];
const sMat = new THREE.Matrix4();
const sMatBasisA = new THREE.Matrix4();

const sPosS = new THREE.Vector3();
const sPosA = new THREE.Vector3();
const sPosB = new THREE.Vector3();
const sPosC = new THREE.Vector3();
const sScale = new THREE.Vector3();

const sQuatParentS = new THREE.Quaternion();
const sQuatS0 = new THREE.Quaternion();
const sQuatParentA = new THREE.Quaternion();
const sQuatA0 = new THREE.Quaternion();
const sQuatParentB = new THREE.Quaternion();
const sQuatB0 = new THREE.Quaternion();
const sQuatParentC = new THREE.Quaternion();
const sQuatC0 = new THREE.Quaternion();

const sV1 = new THREE.Vector3();
const sV2 = new THREE.Vector3();
const sV3 = new THREE.Vector3();
const sDirAT = new THREE.Vector3();
const sBendDir = new THREE.Vector3();
const sDAB0 = new THREE.Vector3();
const sDAB = new THREE.Vector3();
const sDBC = new THREE.Vector3();
const sDBCcur = new THREE.Vector3();
const sPBnew = new THREE.Vector3();
const sPCnew = new THREE.Vector3();
const sRestPolePerp = new THREE.Vector3();
const sCurPolePerp = new THREE.Vector3();
const sTgtPolePerp = new THREE.Vector3();

const sQ1 = new THREE.Quaternion();
const sQ2 = new THREE.Quaternion();
const sQ3 = new THREE.Quaternion();
const sQ4 = new THREE.Quaternion();
const sQSwing = new THREE.Quaternion();
const sQTwist = new THREE.Quaternion();
const sQInv = new THREE.Quaternion();

const sBx = new THREE.Vector3();
const sBy = new THREE.Vector3();
const sBz = new THREE.Vector3();

const FALLBACK_Y = new THREE.Vector3(0, 1, 0);
const FALLBACK_X = new THREE.Vector3(1, 0, 0);
const FALLBACK_Z = new THREE.Vector3(0, 0, 1);

/**
 * Computes `obj`'s position, orientation, and scale relative to `spaceRoot`
 * by composing local matrices along the ancestor chain. Independent of
 * `spaceRoot.matrixWorld`, so moving/rotating cars never cause drift or stale matrices.
 */
export function getTransformInSpace(
  obj: THREE.Object3D,
  spaceRoot: THREE.Object3D,
  outPos: THREE.Vector3,
  outQuat: THREE.Quaternion,
  outScale: THREE.Vector3 = sScale,
): void {
  sChain.length = 0;
  let cur: THREE.Object3D | null = obj;
  while (cur && cur !== spaceRoot) {
    sChain.push(cur);
    cur = cur.parent;
  }
  sMat.identity();
  for (let i = sChain.length - 1; i >= 0; i--) {
    const node = sChain[i];
    node.updateMatrix();
    sMat.multiply(node.matrix);
  }
  sMat.decompose(outPos, outQuat, outScale);
}

/**
 * Applies a rotation delta specified in `spaceRoot` coordinates onto `bone`
 * starting from `restLocalQuat`.
 */
export function applySpaceDeltaToBone(
  bone: THREE.Bone,
  restLocalQuat: THREE.Quaternion,
  spaceRoot: THREE.Object3D,
  deltaSpaceQuat: THREE.Quaternion,
): void {
  bone.quaternion.copy(restLocalQuat);
  const parent = bone.parent;
  if (!parent || parent === spaceRoot) {
    bone.quaternion.copy(deltaSpaceQuat).multiply(restLocalQuat).normalize();
    return;
  }
  getTransformInSpace(parent, spaceRoot, sV1, sQ1);
  sQ2.copy(sQ1).multiply(restLocalQuat); // current orientation in spaceRoot
  sQ3.copy(deltaSpaceQuat).multiply(sQ2); // desired orientation in spaceRoot
  sQInv.copy(sQ1).invert();
  bone.quaternion.copy(sQInv).multiply(sQ3).normalize();
}

/** Builds a right-handed rotation quaternion from forward (+Z) and up/palm (+Y) hints. */
function quatFromFwdAndUp(fwd: THREE.Vector3, upHint: THREE.Vector3, outQuat: THREE.Quaternion): boolean {
  const fLen = fwd.length();
  if (fLen < 1e-6) return false;
  sBz.copy(fwd).divideScalar(fLen);

  // Project upHint perpendicular to sBz
  sBy.copy(upHint).addScaledVector(sBz, -upHint.dot(sBz));
  let uLen = sBy.length();
  if (uLen < 1e-5) {
    // Degenerate: pick an arbitrary perpendicular fallback
    const ref = Math.abs(sBz.dot(FALLBACK_Y)) < 0.9 ? FALLBACK_Y : FALLBACK_X;
    sBy.copy(ref).addScaledVector(sBz, -ref.dot(sBz));
    uLen = sBy.length();
    if (uLen < 1e-5) return false;
  }
  sBy.divideScalar(uLen);
  sBx.crossVectors(sBy, sBz).normalize();
  sBy.crossVectors(sBz, sBx).normalize();

  sMatBasisA.makeBasis(sBx, sBy, sBz);
  outQuat.setFromRotationMatrix(sMatBasisA);
  return true;
}

/** Extracts the twist component of `q` around unit axis `axis` (with canonical w >= 0). */
function extractTwistAroundAxis(
  q: THREE.Quaternion,
  axis: THREE.Vector3,
  outTwist: THREE.Quaternion,
): number {
  const sign = q.w < 0 ? -1 : 1;
  const qx = q.x * sign;
  const qy = q.y * sign;
  const qz = q.z * sign;
  const qw = q.w * sign;

  const proj = qx * axis.x + qy * axis.y + qz * axis.z;
  outTwist.set(axis.x * proj, axis.y * proj, axis.z * proj, qw);
  const lenSq = outTwist.lengthSq();
  if (lenSq < 1e-10) {
    outTwist.identity();
    return 0;
  }
  outTwist.normalize();
  // Signed angle in [-pi, pi]
  const sinHalf = outTwist.x * axis.x + outTwist.y * axis.y + outTwist.z * axis.z;
  return 2 * Math.atan2(sinHalf, outTwist.w);
}

/** Clamps a quaternion's rotation angle to `maxAngleRad`. */
function clampQuaternionAngle(q: THREE.Quaternion, maxAngleRad: number): void {
  const w = THREE.MathUtils.clamp(q.w, -1, 1);
  const halfAngle = Math.acos(Math.abs(w));
  const angle = 2 * halfAngle;
  if (angle <= maxAngleRad || angle < 1e-6) return;
  const sign = q.w < 0 ? -1 : 1;
  const sinHalf = Math.sin(halfAngle);
  if (sinHalf < 1e-6) return;
  const targetHalf = maxAngleRad * 0.5;
  const scale = (Math.sin(targetHalf) / sinHalf) * sign;
  q.set(q.x * scale, q.y * scale, q.z * scale, Math.cos(targetHalf));
}

/**
 * Exact analytic two-bone IK solver in `spaceRoot` (car space).
 *
 * Solves `upperBone -> lowerBone -> endBone` to place `endBone` at `targetPos`
 * with the mid joint bending toward `polePos`, clamping reach at `0.98 * (L1 + L2)`
 * to prevent straight-limb lock or NaN, and optionally aligning `endBone` (hand/foot)
 * with smooth forearm pronation sharing and wrist angle clamping.
 */
export function solveTwoBoneIK(opts: TwoBoneIKOptions): TwoBoneIKResult {
  const {
    spaceRoot,
    shoulderBone,
    shoulderRestQuat,
    upperBone,
    upperRestQuat,
    lowerBone,
    lowerRestQuat,
    endBone,
    endRestQuat,
    targetPos,
    polePos,
    restPoleDir,
    maxReachRatio = 0.98,
    clavicleWeight = 0.18,
    endAlign,
  } = opts;

  const result: TwoBoneIKResult = {
    solved: false,
    clamped: false,
    upperLen: 0,
    lowerLen: 0,
    endPos: new THREE.Vector3(),
  };

  // 1. Reset chain to rest local rotations for a clean, drift-free solve.
  if (shoulderBone && shoulderRestQuat) shoulderBone.quaternion.copy(shoulderRestQuat);
  upperBone.quaternion.copy(upperRestQuat);
  lowerBone.quaternion.copy(lowerRestQuat);
  if (endRestQuat) endBone.quaternion.copy(endRestQuat);

  // 2. Subtle clavicle protraction/elevation toward the target (extends natural reach).
  if (shoulderBone && shoulderRestQuat && clavicleWeight > 0) {
    getTransformInSpace(shoulderBone, spaceRoot, sPosS, sQuatS0);
    getTransformInSpace(upperBone, spaceRoot, sPosA, sQuatA0);
    sV1.subVectors(sPosA, sPosS);
    sV2.subVectors(targetPos, sPosS);
    const l1 = sV1.length();
    const l2 = sV2.length();
    if (l1 > 1e-4 && l2 > 1e-4) {
      sV1.divideScalar(l1);
      sV2.divideScalar(l2);
      sQSwing.setFromUnitVectors(sV1, sV2);
      sQ1.identity().slerp(sQSwing, THREE.MathUtils.clamp(clavicleWeight, 0, 0.5));
      clampQuaternionAngle(sQ1, clavicleWeight > 0.25 ? 0.34 : 0.175); // <= 10-19 deg clavicle shift
      if (shoulderBone.parent && shoulderBone.parent !== spaceRoot) {
        getTransformInSpace(shoulderBone.parent, spaceRoot, sV3, sQuatParentS);
        sQ2.copy(sQ1).multiply(sQuatS0);
        sQInv.copy(sQuatParentS).invert();
        shoulderBone.quaternion.copy(sQInv).multiply(sQ2).normalize();
      } else {
        shoulderBone.quaternion.copy(sQ1).multiply(shoulderRestQuat).normalize();
      }
    }
  }

  // 3. Measure rest joint positions & exact segment lengths in spaceRoot.
  if (upperBone.parent && upperBone.parent !== spaceRoot) {
    getTransformInSpace(upperBone.parent, spaceRoot, sV3, sQuatParentA);
  } else {
    sQuatParentA.identity();
  }
  getTransformInSpace(upperBone, spaceRoot, sPosA, sQuatA0);
  getTransformInSpace(lowerBone, spaceRoot, sPosB, sQuatB0);
  getTransformInSpace(endBone, spaceRoot, sPosC, sQuatC0);

  sDAB0.subVectors(sPosB, sPosA);
  const L1 = sDAB0.length();
  sV1.subVectors(sPosC, sPosB);
  const L2 = sV1.length();
  if (L1 < 1e-5 || L2 < 1e-5) {
    result.endPos.copy(sPosC);
    return result;
  }
  sDAB0.divideScalar(L1);
  result.upperLen = L1;
  result.lowerLen = L2;

  // 4. Clamp target distance safely within [minReach, maxReachRatio * (L1 + L2)].
  sDirAT.subVectors(targetPos, sPosA);
  const rawDist = sDirAT.length();
  const maxReach = THREE.MathUtils.clamp(maxReachRatio, 0.5, 0.995) * (L1 + L2);
  const minReach = Math.max(Math.abs(L1 - L2) + 0.02 * (L1 + L2), 0.04);

  let d: number;
  if (rawDist < 1e-5) {
    sDirAT.copy(sDAB0);
    d = minReach;
    result.clamped = true;
  } else {
    sDirAT.divideScalar(rawDist);
    d = THREE.MathUtils.clamp(rawDist, minReach, maxReach);
    result.clamped = rawDist > maxReach || rawDist < minReach;
  }

  // 5. Build orthonormal bend plane {dirAT, bendDir} from polePos.
  sBendDir.subVectors(polePos, sPosA);
  sBendDir.addScaledVector(sDirAT, -sBendDir.dot(sDirAT));
  let bendLen = sBendDir.length();
  if (bendLen < 1e-4) {
    const fb = Math.abs(sDirAT.dot(FALLBACK_Y)) < 0.9 ? FALLBACK_Y : FALLBACK_X;
    sBendDir.copy(fb).addScaledVector(sDirAT, -fb.dot(sDirAT));
    bendLen = sBendDir.length();
    if (bendLen < 1e-4) sBendDir.copy(FALLBACK_Z);
    else sBendDir.divideScalar(bendLen);
  } else {
    sBendDir.divideScalar(bendLen);
  }

  // 6. Analytic law of cosines -> exact upper & lower directions (zero acos needed!).
  const cosAlpha = THREE.MathUtils.clamp((L1 * L1 + d * d - L2 * L2) / (2 * L1 * d), -1, 1);
  const sinAlpha = Math.sqrt(Math.max(0, 1 - cosAlpha * cosAlpha));

  sDAB.copy(sDirAT).multiplyScalar(cosAlpha).addScaledVector(sBendDir, sinAlpha).normalize();
  sPBnew.copy(sPosA).addScaledVector(sDAB, L1);
  sPCnew.copy(sPosA).addScaledVector(sDirAT, d);
  sDBC.subVectors(sPCnew, sPBnew);
  const dbcLen = sDBC.length();
  if (dbcLen < 1e-5) {
    sDBC.copy(sDirAT);
  } else {
    sDBC.divideScalar(dbcLen);
  }

  // 7. Solve upperBone: minimal swing + axial twist aligning rest elbow/knee plane with bendDir.
  sQSwing.setFromUnitVectors(sDAB0, sDAB);

  // Project restPoleDir perpendicular to rest upper-bone direction dAB0.
  sRestPolePerp.copy(restPoleDir).addScaledVector(sDAB0, -restPoleDir.dot(sDAB0));
  if (sRestPolePerp.lengthSq() < 1e-6) {
    const fb = Math.abs(sDAB0.dot(FALLBACK_Z)) < 0.9 ? FALLBACK_Z : FALLBACK_Y;
    sRestPolePerp.copy(fb).addScaledVector(sDAB0, -fb.dot(sDAB0));
  }
  sRestPolePerp.normalize();

  // After swing, where does the rest convex side point?
  sCurPolePerp.copy(sRestPolePerp).applyQuaternion(sQSwing);
  sCurPolePerp.addScaledVector(sDAB, -sCurPolePerp.dot(sDAB)).normalize();

  // Target convex direction perpendicular to sDAB in the solved plane:
  // orthogonal to sDAB and pointing toward +sBendDir.
  sTgtPolePerp.copy(sDirAT).multiplyScalar(-sinAlpha).addScaledVector(sBendDir, cosAlpha).normalize();

  const cosT = THREE.MathUtils.clamp(sCurPolePerp.dot(sTgtPolePerp), -1, 1);
  const sinT = sV1.crossVectors(sCurPolePerp, sTgtPolePerp).dot(sDAB);
  const twistAngle = Math.atan2(sinT, cosT);
  sQTwist.setFromAxisAngle(sDAB, twistAngle);

  // Compose upperBone solved orientation in spaceRoot, convert to parent-local.
  sQ1.copy(sQTwist).multiply(sQSwing).multiply(sQuatA0);
  sQInv.copy(sQuatParentA).invert();
  upperBone.quaternion.copy(sQInv).multiply(sQ1).normalize();

  // 8. Solve lowerBone: re-read lower/end after upperBone update, hinge cleanly to sDBC.
  if (lowerBone.parent && lowerBone.parent !== spaceRoot) {
    getTransformInSpace(lowerBone.parent, spaceRoot, sV3, sQuatParentB);
  } else {
    sQuatParentB.identity();
  }
  getTransformInSpace(lowerBone, spaceRoot, sPosB, sQuatB0);
  getTransformInSpace(endBone, spaceRoot, sPosC, sQuatC0);

  sDBCcur.subVectors(sPosC, sPosB);
  const curLen = sDBCcur.length();
  if (curLen > 1e-5) {
    sDBCcur.divideScalar(curLen);
    sQSwing.setFromUnitVectors(sDBCcur, sDBC);
    sQ2.copy(sQSwing).multiply(sQuatB0);
    sQInv.copy(sQuatParentB).invert();
    lowerBone.quaternion.copy(sQInv).multiply(sQ2).normalize();
  }

  // 9. Optional endBone orientation (wrist/hand or ankle/foot) + forearm pronation split.
  if (endAlign && endRestQuat) {
    if (endBone.parent && endBone.parent !== spaceRoot) {
      getTransformInSpace(endBone.parent, spaceRoot, sV3, sQuatParentC);
    } else {
      sQuatParentC.identity();
    }
    sQuatC0.copy(sQuatParentC).multiply(endRestQuat);

    // Current hand/foot forward & palm vectors in spaceRoot
    sV1.copy(endAlign.restFwdLocal).applyQuaternion(sQuatC0);
    sV2.copy(endAlign.restPalmLocal).applyQuaternion(sQuatC0);

    const okCur = quatFromFwdAndUp(sV1, sV2, sQ1);
    const okTgt = quatFromFwdAndUp(endAlign.targetFwd, endAlign.targetPalm, sQ2);

    if (okCur && okTgt) {
      // Delta rotation in spaceRoot from current end orientation to desired target orientation
      sQ3.copy(sQ2).multiply(sQInv.copy(sQ1).invert()).normalize();

      // Share pronation/supination twist along sDBC onto lowerBone (moves endBone by 0 m!)
      const twistShare = THREE.MathUtils.clamp(endAlign.forearmTwistShare ?? 0.55, 0, 0.85);
      if (twistShare > 0.01) {
        const rawTwist = extractTwistAroundAxis(sQ3, sDBC, sQTwist);
        const clampedTwist = THREE.MathUtils.clamp(rawTwist, -1.85, 1.85); // <= ~106 deg
        const lowerTwistAngle = clampedTwist * twistShare;
        if (Math.abs(lowerTwistAngle) > 1e-4) {
          sQ4.setFromAxisAngle(sDBC, lowerTwistAngle);
          getTransformInSpace(lowerBone, spaceRoot, sPosB, sQuatB0);
          sQ4.multiply(sQuatB0);
          sQInv.copy(sQuatParentB).invert();
          lowerBone.quaternion.copy(sQInv).multiply(sQ4).normalize();

          // Re-read endBone's updated current orientation after forearm twist
          if (endBone.parent && endBone.parent !== spaceRoot) {
            getTransformInSpace(endBone.parent, spaceRoot, sV3, sQuatParentC);
          } else {
            sQuatParentC.identity();
          }
          sQuatC0.copy(sQuatParentC).multiply(endRestQuat);
          sV1.copy(endAlign.restFwdLocal).applyQuaternion(sQuatC0);
          sV2.copy(endAlign.restPalmLocal).applyQuaternion(sQuatC0);
          if (quatFromFwdAndUp(sV1, sV2, sQ1)) {
            sQ3.copy(sQ2).multiply(sQInv.copy(sQ1).invert()).normalize();
          }
        }
      }

      // Clamp wrist/ankle bend so joints never twist unnaturally or snap backwards
      const maxWrist = endAlign.maxJointAngleRad ?? 1.05; // ~60 deg
      clampQuaternionAngle(sQ3, maxWrist);

      sQ4.copy(sQ3).multiply(sQuatC0);
      sQInv.copy(sQuatParentC).invert();
      endBone.quaternion.copy(sQInv).multiply(sQ4).normalize();
    }
  }

  result.solved = true;
  result.endPos.copy(sPCnew);
  return result;
}

/**
 * Helper: builds a local quaternion delta for curling a finger phalanx around its
 * rest-derived local flexion axis.
 */
export function applyFingerCurl(
  bone: THREE.Bone,
  restLocalQuat: THREE.Quaternion,
  localFlexAxis: THREE.Vector3,
  curlRad: number,
): void {
  if (Math.abs(curlRad) < 1e-4) {
    bone.quaternion.copy(restLocalQuat);
    return;
  }
  sQ1.setFromAxisAngle(localFlexAxis, curlRad);
  // Apply curl in bone's rest frame: restLocalQuat * qLocalCurl
  bone.quaternion.copy(restLocalQuat).multiply(sQ1).normalize();
}
