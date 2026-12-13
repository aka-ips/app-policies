import RAPIER from '../vendor/@dimforge/rapier3d-compat/dist/rapier.mjs';
import {
  AN2,
  CANE,
  GEOMETRY,
  HOOK_PROFILE,
  LAYOUT,
  RING_ANCHOR_LOCAL,
  auditCapsuleSets,
  capsuleWorld,
  hookSegments,
  inspectAperturePath,
  inspectRingAperture,
  inspectRingEngagement,
  PLATFORM,
  ringSegments,
  rotateVector,
  rotationFromYAxis,
} from './shapes.js';
import {
  auditPlatformPose,
  bodyToWorld,
  createPlatformGeometry,
  createPlatformSolver,
} from './platform.js';
import { createReelController } from './reel-controller.js';

export const FIXED_DT = 1 / 120;
export const MAX_CATCHUP_STEPS = 8;
const CONTROL_ACCELERATION = 0.35;
const CONTROL_MAX_SPEED = 0.08;
const WINCH_ACCELERATION = 0.15;
const WINCH_MAX_SPEED = 0.12;
const ROPE_STIFFNESS = 2400;
const ROPE_DAMPING = 20;
const MAX_TENSION_WEIGHT_RATIO = 3;
const PASSIVE_ROPE_MAX_FORCE_N = 15;
// 横移動(吊り元の台車)のモーターが出せる力の上限。第15回 直し1で、決め方を「物の理屈」に変えた。
//   前提: 台車の左右・前後のモーターは、巻き上げと同じ型のモーターと、同じすべり継手(クラッチ)を使う。
//   巻き上げは、力 F_w = リングの重さ×3 (= maxTensionN, 約1.30N) まで、速さ v_w = WINCH_MAX_SPEED (0.12 m/s) で出せる。
//   台車は、同じモーターを歯車で v_c = CONTROL_MAX_SPEED (0.08 m/s) に落として使う。歯車は速さを落とした分だけ力を増やすので、
//     F_c = F_w × v_w / v_c = 1.30N × 0.12 / 0.08 = 1.95N (巻き上げの上限の1.5倍)。
//   左右と前後は別々のモーターなので、軸ごとに比べる。
// 試験の合否を見て選んだ値ではない(第15回の「2倍」は試験が通る一番小さい値だったので、やめた)。
// この式で出た値で試験を回し、結果はそのまま記録する。
const CARRIAGE_FORCE_LIMIT_RATIO = WINCH_MAX_SPEED / CONTROL_MAX_SPEED;
const ROPE_ENDPOINT_ALLOWANCE_M = 0.01082;
const DEFAULT_LINEAR_DAMPING = 0.35;
const DEFAULT_ANGULAR_DAMPING = 0.45;
const CONTACT_DISTANCE_TOLERANCE = 0.0002;
const SUPPORT_RATIO_MIN = 0.5;
const HOLD_MIN_SECONDS = 0.5;
const ENERGY_GROWTH_TOLERANCE_J = 0.0005;
const SAMPLE_LIMIT = 40000;
// 第13回: リングとフックの接触を、同じ分割カプセル形状のまま逐次インパルス法で解く。
// 速度の直接代入・位置の直接移動・吸着・成功フラグは使わない。接触は押す向きの力だけを出す。
const CONTACT_FRICTION = 0.58;
const CONTACT_RESTITUTION = 0.02;
const CONTACT_RESTITUTION_THRESHOLD_MPS = 0.1;
const CONTACT_MARGIN_M = 0.004;
const CONTACT_SLOP_M = 0.0001;
const CONTACT_BAUMGARTE = 0.2;
const CONTACT_MAX_CORRECTION_MPS = 0.05;
const CONTACT_ITERATIONS = 40;
const GRAVITY_MPS2 = 9.81;

export const RING_VOLUME_M3 = 2 * Math.PI ** 2
  * (GEOMETRY.ringOuterRadius - GEOMETRY.ringTubeRadius)
  * GEOMETRY.ringTubeRadius ** 2;
export const RING_MASS_KG = RING_VOLUME_M3 * GEOMETRY.ringMaterialDensityKgM3;

// 2線分の最近点。距離だけでなく両端点も返す。
function closestSegmentPoints(p1, q1, p2, q2) {
  const d1 = subtract(q1, p1);
  const d2 = subtract(q2, p2);
  const r = subtract(p1, p2);
  const a = dot(d1, d1);
  const e = dot(d2, d2);
  const f = dot(d2, r);
  let s = 0;
  let t = 0;
  if (a <= 1e-18 && e <= 1e-18) {
    s = 0; t = 0;
  } else if (a <= 1e-18) {
    t = clamp(f / e, 0, 1);
  } else {
    const c = dot(d1, r);
    if (e <= 1e-18) {
      s = clamp(-c / a, 0, 1);
    } else {
      const b = dot(d1, d2);
      const denominator = a * e - b * b;
      s = denominator > 1e-18 ? clamp((b * f - c * e) / denominator, 0, 1) : 0;
      t = (b * s + f) / e;
      if (t < 0) { t = 0; s = clamp(-c / a, 0, 1); }
      else if (t > 1) { t = 1; s = clamp((b - c) / a, 0, 1); }
    }
  }
  const first = add(p1, scale(d1, s));
  const second = add(p2, scale(d2, t));
  return { first, second, distance: magnitude(subtract(first, second)) };
}

function tangentBasis(normal) {
  const reference = Math.abs(normal.x) < 0.7 ? { x: 1, y: 0, z: 0 } : { x: 0, y: 1, z: 0 };
  const firstRaw = cross(normal, reference);
  const first = scale(firstRaw, 1 / magnitude(firstRaw));
  return { first, second: cross(normal, first) };
}

let rapierPromise;
function initializeRapier() {
  rapierPromise ??= RAPIER.init();
  return rapierPromise;
}

const clamp = (value, low, high) => Math.max(low, Math.min(high, value));
const round = (value, places = 5) => Number(value.toFixed(places));
const vector = (value) => ({ x: value.x, y: value.y, z: value.z });
const magnitude = (value) => Math.hypot(value.x, value.y, value.z);
const subtract = (first, second) => ({ x: first.x - second.x, y: first.y - second.y, z: first.z - second.z });
const add = (first, second) => ({ x: first.x + second.x, y: first.y + second.y, z: first.z + second.z });
const scale = (value, amount) => ({ x: value.x * amount, y: value.y * amount, z: value.z * amount });
const dot = (first, second) => first.x * second.x + first.y * second.y + first.z * second.z;
const cross = (first, second) => ({
  x: first.y * second.z - first.z * second.y,
  y: first.z * second.x - first.x * second.z,
  z: first.x * second.y - first.y * second.x,
});
const divide = (value, amount) => scale(value, 1 / amount);
const multiplySymmetricMatrix = (matrix, value) => ({
  x: matrix.m11 * value.x + matrix.m12 * value.y + matrix.m13 * value.z,
  y: matrix.m12 * value.x + matrix.m22 * value.y + matrix.m23 * value.z,
  z: matrix.m13 * value.x + matrix.m23 * value.y + matrix.m33 * value.z,
});

function inverseRotateVector(value, rotation) {
  return rotateVector(value, { x: -rotation.x, y: -rotation.y, z: -rotation.z, w: rotation.w });
}

function normalizeQuaternion(rotation) {
  const length = Math.hypot(rotation.x, rotation.y, rotation.z, rotation.w) || 1;
  return { x: rotation.x / length, y: rotation.y / length, z: rotation.z / length, w: rotation.w / length };
}

export function interpolatePose(previous, current, alpha) {
  const rotation = normalizeQuaternion({
    x: previous.rotation.x + (current.rotation.x - previous.rotation.x) * alpha,
    y: previous.rotation.y + (current.rotation.y - previous.rotation.y) * alpha,
    z: previous.rotation.z + (current.rotation.z - previous.rotation.z) * alpha,
    w: previous.rotation.w + (current.rotation.w - previous.rotation.w) * alpha,
  });
  return {
    translation: {
      x: previous.translation.x + (current.translation.x - previous.translation.x) * alpha,
      y: previous.translation.y + (current.translation.y - previous.translation.y) * alpha,
      z: previous.translation.z + (current.translation.z - previous.translation.z) * alpha,
    },
    rotation,
  };
}

function addCapsule(world, body, segment, radius, density) {
  const descriptor = RAPIER.ColliderDesc.capsule(segment.halfLength, radius)
    .setTranslation(segment.x, segment.y, segment.z)
    .setRotation(segment.rotation)
    .setFriction(0.58)
    .setRestitution(0.02);
  if (density != null) descriptor.setDensity(density);
  return world.createCollider(descriptor, body);
}

function addSensorCapsule(world, body, segment, radius) {
  const descriptor = RAPIER.ColliderDesc.capsule(segment.halfLength, radius)
    .setTranslation(segment.x, segment.y, segment.z)
    .setRotation(segment.rotation)
    .setDensity(0)
    .setSensor(true);
  return world.createCollider(descriptor, body);
}

function addInternalEdgeCompound(world, body, segments, radius, density) {
  const shapes = segments.map((segment) => new RAPIER.Capsule(segment.halfLength, radius));
  const positions = segments.map((segment) => ({ x: segment.x, y: segment.y, z: segment.z }));
  const rotations = segments.map((segment) => ({ ...segment.rotation }));
  const descriptor = RAPIER.ColliderDesc.compound(
    shapes,
    positions,
    rotations,
    RAPIER.CompoundFlags.FIX_INTERNAL_EDGES,
  )
    .setFriction(0.58)
    .setRestitution(0.02);
  if (density != null) descriptor.setDensity(density);
  return world.createCollider(descriptor, body);
}

function calibrateRapierDamping(fixedDt, linearDamping, angularDamping) {
  const gravity = { x: 0, y: -9.81, z: 0 };
  const world = new RAPIER.World(gravity);
  world.timestep = fixedDt;
  const initialLinear = { x: 1, y: 2, z: 3 };
  const initialAngular = { x: 1, y: 2, z: 3 };
  const body = world.createRigidBody(
    RAPIER.RigidBodyDesc.dynamic()
      .setLinvel(initialLinear.x, initialLinear.y, initialLinear.z)
      .setAngvel(initialAngular)
      .setLinearDamping(linearDamping)
      .setAngularDamping(angularDamping),
  );
  world.createCollider(RAPIER.ColliderDesc.ball(0.05).setDensity(1), body);
  world.step();
  const measuredLinear = vector(body.linvel());
  const measuredAngular = vector(body.angvel());
  const linearFactor = 1 / (1 + fixedDt * linearDamping);
  const angularFactor = 1 / (1 + fixedDt * angularDamping);
  const expectedLinear = scale(add(initialLinear, scale(gravity, fixedDt)), linearFactor);
  const expectedAngular = scale(initialAngular, angularFactor);
  const linearErrorMps = magnitude(subtract(measuredLinear, expectedLinear));
  const angularErrorRadps = magnitude(subtract(measuredAngular, expectedAngular));
  world.free();
  return {
    method: 'independent-free-translation-and-rotation-one-step',
    updateOrder: 'gravity-then-implicit-damping',
    linearFactor,
    angularFactor,
    measuredLinear,
    expectedLinear,
    measuredAngular,
    expectedAngular,
    linearErrorMps,
    angularErrorRadps,
    tolerance: 0.00001,
    pass: linearErrorMps <= 0.00001 && angularErrorRadps <= 0.00001,
  };
}

export async function createMechanism(options = {}) {
  await initializeRapier();
  const mode = options.mode || 'dynamic';
  const physicsDt = options.fixedDt || FIXED_DT;
  const linearDamping = options.linearDamping ?? DEFAULT_LINEAR_DAMPING;
  const angularDamping = options.angularDamping ?? DEFAULT_ANGULAR_DAMPING;
  const dampingCalibration = calibrateRapierDamping(physicsDt, linearDamping, angularDamping);
  const auditEnabled = options.auditEnabled !== false;
  const ringContactShape = options.ringContactShape || options.contactShape || 'segmented';
  const hookContactShape = options.hookContactShape || options.contactShape || 'segmented';
  const analyticContact = ringContactShape === 'analytic-sweep' && hookContactShape === 'analytic-sweep';
  // 既定は自前の逐次インパルス接触。'rapier' を指定すると第10回までのRapier接触を再現できる。
  const contactSolver = options.contactSolver || 'sequential-impulse';
  const capsuleContact = contactSolver === 'sequential-impulse'
    && ringContactShape === 'segmented' && hookContactShape === 'segmented'
    && mode !== 'free-rope-calibration';
  const ropeEnabled = options.ropeEnabled !== false;
  // 直し2(その4): 台車の速さの「試し」の倍率。既定は1(直し1までと同じ値。1を掛ける・1で割るだけなので、計算結果は1桁も変わらない)。
  // 揺れを大きくする理屈の通った手は台車の速さだけ(揺れ幅 = 速さの変化 ÷ 振り子の角振動数)だが、既定の速さ0.08m/sは
  // 第15回までの試験の操作列(長押しの秒数)が前提にしているので変えていない。試しの倍率では、試験は回していない。
  const carriageSpeedScale = options.carriageSpeedScale ?? 1;
  // 第15回: 三角の台(フック3本つき)を動く物として解く。自由綱の校正(D)ではフックも台も作らない(第14回までと同じ)。
  const platformEnabled = PLATFORM.enabled && capsuleContact;
  // 案2の台の設定(shapes.js の AN2)。stage: 'an2' の時だけ。既定(案1)では、ここから下の分かれ道は全部、元の値を通る。
  const an2 = options.stage === 'an2' && platformEnabled && mode === 'dynamic';
  const platformGeometry = platformEnabled ? createPlatformGeometry({ lips: !an2 }) : null;
  // 第14回: 初期配置はフックの形(形状プロファイル)に合わせて shapes.js の LAYOUT から取る。
  const staticRing = options.staticRing || { ...LAYOUT.staticRing };
  const staticAnchor = options.staticAnchor || { ...LAYOUT.staticAnchor };
  const initial = mode === 'free-rope-calibration'
    ? { anchor: { x: 0, y: 0.620, z: 0.156 }, ring: { x: 0, y: 0.416, z: 0.156 } }
    : mode === 'static-load'
    ? { anchor: staticAnchor, ring: staticRing }
    : mode === 'blocked-calibration'
      ? { anchor: { x: 0, y: 0.620, z: 0.156 }, ring: { x: 0, y: 0.386, z: 0.156 } }
      : an2 ? { anchor: { ...AN2.homeAnchor }, ring: { ...AN2.homeRing } }
      : { anchor: { ...LAYOUT.dynamicAnchor }, ring: { ...LAYOUT.dynamicRing } };
  const world = new RAPIER.World({ x: 0, y: -9.81, z: 0 });
  world.timestep = physicsDt;
  world.integrationParameters.lengthUnit = 0.1;
  world.integrationParameters.maxCcdSubsteps = 10;
  world.integrationParameters.numSolverIterations = 20;
  world.integrationParameters.numInternalPgsIterations = 8;

  const anchor = world.createRigidBody(
    RAPIER.RigidBodyDesc.kinematicVelocityBased().setTranslation(initial.anchor.x, initial.anchor.y, initial.anchor.z),
  );
  world.createCollider(RAPIER.ColliderDesc.ball(0.005).setSensor(true), anchor);

  const ringCenterlineRadius = GEOMETRY.ringOuterRadius - GEOMETRY.ringTubeRadius;
  const ringInertiaXY = RING_MASS_KG * (0.5 * ringCenterlineRadius ** 2 + 0.625 * GEOMETRY.ringTubeRadius ** 2);
  const ringInertiaZ = RING_MASS_KG * (ringCenterlineRadius ** 2 + 0.75 * GEOMETRY.ringTubeRadius ** 2);
  const ringDescriptor = RAPIER.RigidBodyDesc.dynamic()
      .setTranslation(initial.ring.x, initial.ring.y, initial.ring.z)
      .setRotation(options.initialRotation || { x: 0, y: 0, z: 0, w: 1 })
      .setAdditionalMassProperties(
        RING_MASS_KG,
        { x: 0, y: 0, z: 0 },
        { x: ringInertiaXY, y: ringInertiaXY, z: ringInertiaZ },
        { x: 0, y: 0, z: 0, w: 1 },
      )
      .setLinearDamping(linearDamping)
      .setAngularDamping(angularDamping)
      .setCcdEnabled(true)
      // 検証用: canSleep:false でエンジンの休止(スリープ)を切っても自然に止まることを確かめられる。
      // 第15回(台あり): エンジンの休止は使わない。止まったかどうかは、解いた速さそのもので見る。
      .setCanSleep(platformEnabled ? false : options.canSleep !== false);
  // 自前接触のときは重力も同じ場所で力積(m*g*dt)として渡す。Rapierは重力を刻み内で細分して
  // 足すため、接触と同じ時刻で釣り合わせないと静止時に浮きと残留速度が出る。
  if (capsuleContact) ringDescriptor.setGravityScale(0);
  const ring = world.createRigidBody(ringDescriptor);
  const ringColliders = analyticContact || capsuleContact
    ? ringSegments().map((segment) => addSensorCapsule(world, ring, segment, GEOMETRY.ringTubeRadius))
    : ringContactShape === 'internal-edge-compound'
    ? [addInternalEdgeCompound(world, ring, ringSegments(), GEOMETRY.ringTubeRadius, 0)]
    : ringSegments().map((segment) => addCapsule(world, ring, segment, GEOMETRY.ringTubeRadius, 0));
  const ringColliderIds = analyticContact
    ? ringSegments().map((segment) => segment.id)
    : ringContactShape === 'internal-edge-compound'
    ? ['ring-internal-edge-compound']
    : ringSegments().map((segment) => segment.id);
  ring.setAdditionalMassProperties(
    RING_MASS_KG,
    { x: 0, y: 0, z: 0 },
    { x: ringInertiaXY, y: ringInertiaXY, z: ringInertiaZ },
    { x: 0, y: 0, z: 0, w: 1 },
    true,
  );
  if (options.initialLinearVelocity) ring.setLinvel(options.initialLinearVelocity, true);
  if (options.initialAngularVelocity) ring.setAngvel(options.initialAngularVelocity, true);

  const hook = world.createRigidBody(RAPIER.RigidBodyDesc.fixed());
  // 台(板+フック3本)。重さと慣性を持つ動く物。位置は重心。重力と接触は solvePlatformContacts が力積で渡す。
  let platform = null;
  let platformRest = null;
  if (platformEnabled) {
    const mass = platformGeometry.mass;
    const start = options.platformTranslation || mass.com;
    platform = world.createRigidBody(
      RAPIER.RigidBodyDesc.dynamic()
        .setTranslation(start.x, start.y, start.z)
        .setRotation(options.platformRotation || { x: 0, y: 0, z: 0, w: 1 })
        .setAdditionalMassProperties(mass.massKg, { x: 0, y: 0, z: 0 }, mass.inertia, { x: 0, y: 0, z: 0, w: 1 })
        .setLinearDamping(linearDamping)
        .setAngularDamping(angularDamping)
        .setGravityScale(0)
        .setCcdEnabled(false)
        .setCanSleep(false),
    );
    platformRest = { translation: { ...mass.com }, rotation: { x: 0, y: 0, z: 0, w: 1 } };
  }
  const platformHookSegments = platformEnabled ? platformGeometry.hookCapsules.map((capsule) => {
    const dx = capsule.b.x - capsule.a.x;
    const dy = capsule.b.y - capsule.a.y;
    const dz = capsule.b.z - capsule.a.z;
    return {
      id: capsule.id,
      x: (capsule.a.x + capsule.b.x) / 2, y: (capsule.a.y + capsule.b.y) / 2, z: (capsule.a.z + capsule.b.z) / 2,
      halfLength: Math.hypot(dx, dy, dz) / 2,
      rotation: rotationFromYAxis(dx, dy, dz),
    };
  }) : null;
  const hookColliders = mode === 'free-rope-calibration'
    ? []
    : platformEnabled
      ? platformHookSegments.map((segment) => addSensorCapsule(world, platform, segment, GEOMETRY.hookRadius))
    : analyticContact || capsuleContact
      ? hookSegments().map((segment) => addSensorCapsule(world, hook, segment, GEOMETRY.hookRadius))
    : hookContactShape === 'internal-edge-compound'
      ? [addInternalEdgeCompound(world, hook, hookSegments(), GEOMETRY.hookRadius)]
      : hookSegments().map((segment) => addCapsule(world, hook, segment, GEOMETRY.hookRadius));
  const hookColliderIds = mode === 'free-rope-calibration'
    ? []
    : platformEnabled
      ? platformHookSegments.map((segment) => segment.id)
    : analyticContact
      ? hookSegments().map((segment) => segment.id)
    : hookContactShape === 'internal-edge-compound'
      ? ['hook-internal-edge-compound']
      : hookSegments().map((segment) => segment.id);

  // ---- 案2: 景品(台=蓋の真ん中に乗る箱) ----
  // 景品は物理エンジン(Rapier)の動く物。相手は「台の写し」・床・見える金具・輪。
  //   台の写し: 台(板・座金・フック3本)と同じ形の、動かされる物。毎刻み、台と同じ位置へ動かす。
  //   景品が台を押す力(重さ・摩擦)は、次の刻みに、同じ大きさ・逆向きの力積として台へ返す(1刻み遅れ)。
  //   輪には、景品にだけ当たる当たり判定を足す(輪とフック・台の当たりは、これまでと同じ逐次インパルスのまま)。
  // 景品を固定する物・吸い付ける物・合図で動かす物は無い。台が傾いて、摩擦で止まれなくなると、すべって落ちる。
  let prize = null;
  if (an2 && options.prize !== false) {
    const spec = AN2.prize;
    const PRIZE_BIT = 0x0002;
    const SOLID_BIT = 0x0004;
    const prizeGroups = (PRIZE_BIT << 16) | SOLID_BIT;   // 景品: 「景品に当たる物」にだけ当たる
    const solidGroups = (SOLID_BIT << 16) | PRIZE_BIT;   // 景品に当たる物: 景品にだけ当たる(互いには当たらない)
    const com = platformGeometry.mass.com;
    const shadow = world.createRigidBody(
      RAPIER.RigidBodyDesc.kinematicPositionBased().setTranslation(com.x, com.y, com.z),
    );
    const platePoints = [];
    for (const vertex of platformGeometry.triangle) {
      platePoints.push(vertex.x - com.x, -com.y, vertex.z - com.z);
      platePoints.push(vertex.x - com.x, -PLATFORM.thickness - com.y, vertex.z - com.z);
    }
    world.createCollider(
      RAPIER.ColliderDesc.convexHull(new Float32Array(platePoints))
        .setFriction(spec.friction).setRestitution(spec.restitution).setCollisionGroups(solidGroups),
      shadow,
    );
    for (const segment of platformHookSegments) {
      world.createCollider(
        RAPIER.ColliderDesc.capsule(segment.halfLength, GEOMETRY.hookRadius)
          .setTranslation(segment.x, segment.y, segment.z).setRotation(segment.rotation)
          .setFriction(spec.friction).setRestitution(spec.restitution).setCollisionGroups(solidGroups),
        shadow,
      );
    }
    for (const base of platformGeometry.hookBasesBody) {
      world.createCollider(
        RAPIER.ColliderDesc.cylinder(CANE.flangeHeight / 2, CANE.flangeRadius)
          .setTranslation(base.x, base.y + CANE.flangeHeight / 2, base.z)
          .setFriction(spec.friction).setRestitution(spec.restitution).setCollisionGroups(solidGroups),
        shadow,
      );
    }
    // 動かない物: 見える金具(受け金具の壁・棚の枠・脚)と、筐体の床。
    const fixed = world.createRigidBody(RAPIER.RigidBodyDesc.fixed());
    for (const solid of platformGeometry.fixtures) {
      const points = [];
      for (const point of solid.polygon) {
        points.push(point.x, solid.yMin, point.z);
        points.push(point.x, solid.yMax, point.z);
      }
      world.createCollider(
        RAPIER.ColliderDesc.convexHull(new Float32Array(points))
          .setFriction(0.5).setRestitution(spec.restitution).setCollisionGroups(solidGroups),
        fixed,
      );
    }
    world.createCollider(
      RAPIER.ColliderDesc.cuboid(1.5, 0.02, 1.5).setTranslation(0, PLATFORM.floorY - 0.02, 0)
        .setFriction(0.6).setRestitution(spec.restitution).setCollisionGroups(solidGroups),
      fixed,
    );
    // 輪(景品にだけ当たる)。重さは足さない(密度0)。
    for (const segment of ringSegments()) {
      world.createCollider(
        RAPIER.ColliderDesc.capsule(segment.halfLength, GEOMETRY.ringTubeRadius)
          .setTranslation(segment.x, segment.y, segment.z).setRotation(segment.rotation)
          .setDensity(0).setFriction(0.5).setRestitution(spec.restitution).setCollisionGroups(solidGroups),
        ring,
      );
    }
    const start = { x: PLATFORM.center.x, y: spec.halfHeightM, z: PLATFORM.center.z };
    const body = world.createRigidBody(
      RAPIER.RigidBodyDesc.dynamic().setTranslation(start.x, start.y, start.z).setCanSleep(false).setCcdEnabled(true),
    );
    const collider = world.createCollider(
      RAPIER.ColliderDesc.cuboid(spec.halfWidthM, spec.halfHeightM, spec.halfDepthM)
        .setDensity(spec.massKg / (8 * spec.halfWidthM * spec.halfHeightM * spec.halfDepthM))
        .setFriction(spec.friction).setRestitution(spec.restitution).setCollisionGroups(prizeGroups),
      body,
    );
    prize = {
      spec, body, collider, shadow, start,
      pendingReaction: null,      // 次の刻みに台へ返す力積
      fallen: false, fallenAtS: null,
      onPlate: false, plateForceN: { x: 0, y: 0, z: 0 },
      previousPose: { translation: { ...start }, rotation: { x: 0, y: 0, z: 0, w: 1 } },
      currentPose: { translation: { ...start }, rotation: { x: 0, y: 0, z: 0, w: 1 } },
    };
  }

  const initialSpoolLength = options.initialSpoolLength ?? (mode === 'free-rope-calibration'
    ? GEOMETRY.chainLengthMin
    : mode === 'static-load'
    ? GEOMETRY.chainLengthMax
    : mode === 'blocked-calibration' ? 0.180 : an2 ? AN2.travelSpoolLengthM : LAYOUT.dynamicSpoolLength);
  const maxTensionN = RING_MASS_KG * 9.81 * MAX_TENSION_WEIGHT_RATIO;
  const maximumAllowedDistanceM = GEOMETRY.chainLengthMax + ROPE_ENDPOINT_ALLOWANCE_M;
  // 綱の伸び切り止めが働く長さ: 安全停止の限界より、台車が2刻みで進む長さだけ手前。
  const ropeEndStopDistanceM = maximumAllowedDistanceM - 2 * CONTROL_MAX_SPEED * carriageSpeedScale * physicsDt;
  // 第15回(台あり): 巻き上げの上限を配置(LAYOUT.spoolMin)から取る。校正(台なし)は第14回までと同じ 0.150m。
  // 案2: 巻き上げの上限 = 動く時の鎖の長さ(掛かったら、ここまで高く上げる)。
  const spoolMinimumM = an2 ? AN2.travelSpoolLengthM
    : platformEnabled && LAYOUT.spoolMin ? LAYOUT.spoolMin : GEOMETRY.chainLengthMin;
  const reelController = createReelController({
    initialLengthM: initialSpoolLength,
    minimumLengthM: spoolMinimumM,
    maximumLengthM: GEOMETRY.chainLengthMax,
    maximumSpeedMps: WINCH_MAX_SPEED,
    accelerationMps2: WINCH_ACCELERATION,
  });
  const aperturePath = inspectAperturePath();

  const state = {
    mode,
    accumulator: 0,
    droppedTime: 0,
    elapsed: 0,
    physicsSteps: 0,
    controls: { left: false, right: false, forward: false, back: false, up: false, down: false },
    pendingInputs: [],
    anchorVelocity: { x: 0, y: 0, z: 0 },
    spoolLength: initialSpoolLength,
    commandedLength: initialSpoolLength,
    clutchPayoutM: 0,
    winchSpeed: 0,
    controlState: 'stopped-hold',
    tensionN: 0,
    passiveRopeReactionN: 0,
    motorForceN: 0,
    maxTensionN,
    maxPassiveRopeReactionN: 0,
    clutchSlipping: false,
    carriageStalled: false,
    carriageStallS: 0,
    ropeEndStop: false,
    ropeEndStopS: 0,
    ropePullOnAnchor: null,
    clutchSlipDuration: 0,
    ropeSamples: [],
    forceSamples: [],
    energySamples: [],
    energyAuditStartS: 5,
    work: { anchorJ: 0, reelJ: 0, clutchDissipationJ: 0, ropeDissipationJ: 0 },
    power: { anchorW: 0, reelW: 0, clutchDissipationW: 0, ropeDissipationW: 0 },
    motorWorkJ: 0,
    positiveMotorWorkAfterReleaseJ: 0,
    balance: { cumulativeSignedResidualJ: 0, cumulativeAbsoluteResidualJ: 0 },
    safety: { stopped: false, reason: null, faultAtS: null, faultSnapshot: null },
    contacts: [],
    contactSamples: [],
    contactActive: false,
    analyticContact: null,
    capsuleContact: null,
    loadBearingActive: false,
    loadBearingSeen: false,
    loadBearingLiftSeen: false,
    loadBearingEndedWhileLifting: false,
    supportDuration: 0,
    currentSupportDuration: 0,
    holdEstablished: false,
    holdEnded: false,
    maxContactForceN: 0,
    maxManifoldContacts: 0,
    maxSupportRatio: 0,
    maxMeasuredTensionN: 0,
    nonFiniteValues: 0,
    auditEnabled,
    audit: {
      auditedPairs: 0,
      forbiddenPairs: 0,
      maxDepth: 0,
      currentMaxDepth: 0,
      currentMinimumSeparation: Infinity,
      violationDuration: 0,
      currentViolation: false,
      records: [],
      omittedRecords: 0,
      status: auditEnabled ? 'ok' : 'missing',
    },
    trace: [],
    platformContact: null,
    platformSamples: [],
    platformEvents: [],
    platformAuditByType: {},
    lift: {
      holdS: 0, success: false, successAtS: null, successHook: null, maxLiftM: 0, maxComLiftM: 0,
      aboveThreshold: false, peakSinceRestM: 0, returns: [],
    },
    previousPlatformPose: platformEnabled ? { translation: vector(platform.translation()), rotation: { ...platform.rotation() } } : null,
    currentPlatformPose: platformEnabled ? { translation: vector(platform.translation()), rotation: { ...platform.rotation() } } : null,
    previousPose: {
      translation: vector(ring.translation()),
      rotation: { ...ring.rotation() },
    },
    currentPose: {
      translation: vector(ring.translation()),
      rotation: { ...ring.rotation() },
    },
  };

  // 吊り元が動ける範囲。台のある時だけ、3本のフックの上まで広げる。校正(台なし)は第14回と同じ値。
  const anchorLimits = platformEnabled
    ? { xMin: LAYOUT.anchorXMin, xMax: LAYOUT.anchorXMax, zMin: LAYOUT.anchorZMin, zMax: LAYOUT.anchorZMax }
    : PLATFORM.enabled
      ? { xMin: -0.15, xMax: 0.15, zMin: -0.02, zMax: 0.22 }
      : { xMin: -0.15, xMax: 0.15, zMin: LAYOUT.anchorZMin, zMax: LAYOUT.anchorZMax };

  function setControl(control, pressed) {
    if (!(control in state.controls)) throw new Error(`Unknown control: ${control}`);
    if (state.safety.stopped) return false;
    state.controls[control] = Boolean(pressed);
    return true;
  }

  function scheduleInput(events) {
    if (state.safety.stopped) return false;
    state.pendingInputs = events.map((event) => ({ ...event })).sort((a, b) => a.at - b.at);
    state.energyAuditStartS = Math.max(5, ...events.map((event) => event.at + 5));
    return true;
  }

  function rotationalKineticEnergy(angularVelocity, rotation) {
    const local = inverseRotateVector(angularVelocity, rotation);
    return 0.5 * (
      ringInertiaXY * local.x ** 2
      + ringInertiaXY * local.y ** 2
      + ringInertiaZ * local.z ** 2
    );
  }

  function captureRingState() {
    return {
      translation: vector(ring.translation()),
      rotation: { ...ring.rotation() },
      linearVelocity: vector(ring.linvel()),
      angularVelocity: vector(ring.angvel()),
    };
  }

  function measureRingSystemEnergy(snapshot = captureRingState()) {
    const translationalKineticEnergyJ = 0.5 * RING_MASS_KG * dot(snapshot.linearVelocity, snapshot.linearVelocity);
    const rotationalKineticEnergyJ = rotationalKineticEnergy(snapshot.angularVelocity, snapshot.rotation);
    const gravitationalPotentialEnergyJ = RING_MASS_KG * 9.81 * snapshot.translation.y;
    return {
      ...snapshot,
      translationalKineticEnergyJ,
      rotationalKineticEnergyJ,
      gravitationalPotentialEnergyJ,
      elasticPotentialEnergyJ: 0,
      totalSystemEnergyJ: translationalKineticEnergyJ + rotationalKineticEnergyJ + gravitationalPotentialEnergyJ,
    };
  }

  function updateDrive() {
    ring.resetForces(true);
    ring.resetTorques(true);
    const clearedForce = vector(ring.userForce());
    const clearedTorque = vector(ring.userTorque());
    const targetX = (Number(state.controls.right) - Number(state.controls.left)) * CONTROL_MAX_SPEED * carriageSpeedScale;
    const targetZ = (Number(state.controls.forward) - Number(state.controls.back)) * CONTROL_MAX_SPEED * carriageSpeedScale;
    const rate = CONTROL_ACCELERATION * carriageSpeedScale * physicsDt;
    // 横移動の力の上限(台のある時)。綱が吊り元を引き戻す力の、その軸の成分が、台車のモーターの上限
    // (CARRIAGE_FORCE_LIMIT_RATIO の説明を参照。約1.95N)を超えている間は、引かれる向きと逆へ進む指令を0にする
    // (すべり継手がすべって、その軸の台車は進めない)。左右と前後は別のモーターなので、軸ごとに見る。
    // 変えるのは「吊り元(動かす側)の指令」だけ。リングと台の速さ・位置には触れない。
    let commandX = targetX;
    let commandZ = targetZ;
    state.carriageStalled = false;
    if (platformEnabled && state.ropePullOnAnchor) {
      const pull = state.ropePullOnAnchor;
      const limit = state.maxTensionN * CARRIAGE_FORCE_LIMIT_RATIO / carriageSpeedScale;
      if (commandX * pull.x < 0 && Math.abs(pull.x) > limit) { commandX = 0; state.carriageStalled = true; }
      if (commandZ * pull.z < 0 && Math.abs(pull.z) > limit) { commandZ = 0; state.carriageStalled = true; }
      if (state.carriageStalled) state.carriageStallS += physicsDt;
    }
    state.anchorVelocity.x += clamp(commandX - state.anchorVelocity.x, -rate, rate);
    state.anchorVelocity.z += clamp(commandZ - state.anchorVelocity.z, -rate, rate);
    // 綱の伸び切り止め(台のある時。直し1で追加)。綱は「伸び切ったら、それ以上は伸びない物」。
    // この計算の綱は少し伸びる(数値のためのやわらかさ)が、本物の綱は伸び切ると台車を引き止める(綱は台車のモーターより強い、と仮定)。
    // そこで、綱が伸びの限界(一番長い綱+許容伸び。超えると安全停止する既存の値)の手前2刻みぶんまで来たら、
    // 綱をさらに伸ばす向きの台車の動きを、その軸だけ止める(動ける範囲の端で止まるのと同じ扱い)。
    // 止めるのは「吊り元(動かす側)」だけ。リングと台の速さ・位置には触れない。
    state.ropeEndStop = false;
    if (platformEnabled && ropeEnabled && state.ropeSpan && state.ropeSpan.distance >= ropeEndStopDistanceM) {
      const toRing = state.ropeSpan.direction;
      if (state.anchorVelocity.x * toRing.x < 0) { state.anchorVelocity.x = 0; state.ropeEndStop = true; }
      if (state.anchorVelocity.z * toRing.z < 0) { state.anchorVelocity.z = 0; state.ropeEndStop = true; }
      if (state.ropeEndStop) state.ropeEndStopS += physicsDt;
    }
    const position = anchor.translation();
    if (position.x < anchorLimits.xMin && state.anchorVelocity.x < 0) state.anchorVelocity.x = 0;
    if (position.x > anchorLimits.xMax && state.anchorVelocity.x > 0) state.anchorVelocity.x = 0;
    if (position.z < anchorLimits.zMin && state.anchorVelocity.z < 0) state.anchorVelocity.z = 0;
    if (position.z > anchorLimits.zMax && state.anchorVelocity.z > 0) state.anchorVelocity.z = 0;
    state.anchorVelocity.y = 0;
    anchor.setLinvel(state.anchorVelocity, true);

    const ringPose = poseFromRing();
    const ringAnchorArm = rotateVector(RING_ANCHOR_LOCAL, ringPose.rotation);
    const ringAnchorWorld = add(ringPose.translation, ringAnchorArm);
    const craneAnchorWorld = vector(anchor.translation());
    const fromCraneToRing = subtract(ringAnchorWorld, craneAnchorWorld);
    const distance = magnitude(fromCraneToRing);
    const direction = distance > 1e-12 ? scale(fromCraneToRing, 1 / distance) : { x: 0, y: -1, z: 0 };
    const ringLinearVelocity = vector(ring.linvel());
    const ringAngularVelocity = vector(ring.angvel());
    const ringAnchorVelocityFromComponents = add(ringLinearVelocity, cross(ringAngularVelocity, ringAnchorArm));
    const ringAnchorVelocity = vector(ring.velocityAtPoint(ringAnchorWorld));
    const separationSpeed = dot(subtract(ringAnchorVelocity, state.anchorVelocity), direction);

    const reelCommand = reelController.step({
      up: state.controls.up,
      down: state.controls.down,
      dtS: physicsDt,
      actualLengthM: state.spoolLength,
    });
    state.commandedLength = reelCommand.commandedLengthM;
    state.winchSpeed = reelCommand.speedMps;
    state.controlState = reelCommand.controlState;
    const candidateLength = state.commandedLength;
    const maximumReelTravel = WINCH_MAX_SPEED * physicsDt;
    const previousSpoolLength = state.spoolLength;
    state.spoolLength = clamp(
      state.spoolLength + clamp(candidateLength - state.spoolLength, -maximumReelTravel, maximumReelTravel),
      spoolMinimumM,
      GEOMETRY.chainLengthMax,
    );
    state.clutchSlipping = false;
    state.clutchPayoutM = Math.max(0, state.spoolLength - state.commandedLength);

    const extension = Math.max(0, distance - state.spoolLength);
    const slack = Math.max(0, state.spoolLength - distance);
    const preImpulseEnergy = measureRingSystemEnergy();
    const angularJacobian = cross(ringAnchorArm, direction);
    const worldInverseInertia = ring.effectiveWorldInvInertia();
    const angularResponse = multiplySymmetricMatrix(worldInverseInertia, angularJacobian);
    const effectiveInverseMass = ring.invMass() + dot(angularJacobian, angularResponse);
    const softnessGamma = 1 / (physicsDt * (ROPE_DAMPING + physicsDt * ROPE_STIFFNESS));
    const positionBias = extension * physicsDt * ROPE_STIFFNESS * softnessGamma;
    const requestedImpulseNs = ropeEnabled && extension > 0
      ? Math.max(0, (separationSpeed + positionBias) / (effectiveInverseMass + softnessGamma))
      : 0;
    const appliedImpulseNs = Math.min(requestedImpulseNs, PASSIVE_ROPE_MAX_FORCE_N * physicsDt);
    state.passiveRopeReactionN = appliedImpulseNs / physicsDt;
    state.motorForceN = Math.min(state.passiveRopeReactionN, state.maxTensionN);
    state.tensionN = state.passiveRopeReactionN;
    // 綱が吊り元を引く力の横成分(次の刻みの、横移動の力の上限で使う)。
    state.ropePullOnAnchor = { x: direction.x * state.tensionN, z: direction.z * state.tensionN };
    state.ropeSpan = { distance, direction };
    if (state.controls.up && state.passiveRopeReactionN > state.maxTensionN + 1e-9) {
      state.spoolLength = previousSpoolLength;
      const synchronized = reelController.synchronize({ actualLengthM: state.spoolLength, overloadSlip: true });
      state.commandedLength = synchronized.commandedLengthM;
      state.winchSpeed = synchronized.speedMps;
      state.controlState = synchronized.controlState;
      state.clutchSlipping = true;
      state.clutchSlipDuration += physicsDt;
      state.clutchPayoutM = Math.max(0, state.spoolLength - candidateLength);
    }
    const actualReelSpeedMps = (state.spoolLength - previousSpoolLength) / physicsDt;
    state.power.anchorW = state.passiveRopeReactionN * dot(state.anchorVelocity, direction);
    const motorDriveActive = state.controls.up || state.controls.down;
    state.power.reelW = -state.motorForceN * actualReelSpeedMps;
    state.power.clutchDissipationW = -Math.abs(state.motorForceN * (state.winchSpeed - actualReelSpeedMps));
    state.power.ropeDissipationW = -ROPE_DAMPING * Math.max(0, separationSpeed) ** 2;
    state.work.anchorJ += state.power.anchorW * physicsDt;
    state.work.reelJ += state.power.reelW * physicsDt;
    state.motorWorkJ += state.power.reelW * physicsDt;
    if (!motorDriveActive && state.power.reelW > 0) {
      state.positiveMotorWorkAfterReleaseJ += state.power.reelW * physicsDt;
    }
    state.work.clutchDissipationJ += state.power.clutchDissipationW * physicsDt;
    state.work.ropeDissipationJ += state.power.ropeDissipationW * physicsDt;
    state.maxMeasuredTensionN = Math.max(state.maxMeasuredTensionN, state.tensionN);
    state.maxPassiveRopeReactionN = Math.max(state.maxPassiveRopeReactionN, state.passiveRopeReactionN);
    const appliedForce = state.tensionN !== 0 ? scale(direction, -state.tensionN) : { x: 0, y: 0, z: 0 };
    const appliedImpulse = scale(direction, -appliedImpulseNs);
    const angularImpulse = cross(ringAnchorArm, appliedImpulse);
    const expectedAngularVelocityDelta = multiplySymmetricMatrix(worldInverseInertia, angularImpulse);
    if (appliedImpulseNs !== 0) {
      ring.applyImpulseAtPoint(appliedImpulse, ringAnchorWorld, true);
    }
    const postImpulseEnergy = measureRingSystemEnergy();
    const actualAngularVelocityDelta = subtract(postImpulseEnergy.angularVelocity, preImpulseEnergy.angularVelocity);
    const angularImpulseResidualRadps = magnitude(subtract(actualAngularVelocityDelta, expectedAngularVelocityDelta));
    const appliedTorque = cross(subtract(ringAnchorWorld, ringPose.translation), appliedForce);
    const userForceAfterApply = vector(ring.userForce());
    const userTorqueAfterApply = vector(ring.userTorque());
    state.forceSamples.push({
      at: round(state.elapsed + physicsDt, 8),
      clearedForce,
      clearedForceMagnitudeN: round(magnitude(clearedForce), 8),
      clearedTorque,
      clearedTorqueMagnitudeNm: round(magnitude(clearedTorque), 8),
      appliedForce,
      appliedForceMagnitudeN: round(magnitude(appliedForce), 8),
      appliedTorque,
      appliedTorqueMagnitudeNm: round(magnitude(appliedTorque), 8),
      appliedAngularImpulseNsM: angularImpulse,
      expectedAngularVelocityDeltaRadps: expectedAngularVelocityDelta,
      actualAngularVelocityDeltaRadps: actualAngularVelocityDelta,
      angularImpulseResidualRadps,
      userForceAfterApply,
      userForceAfterApplyMagnitudeN: round(magnitude(userForceAfterApply), 8),
      userTorqueAfterApply,
      userTorqueAfterApplyMagnitudeNm: round(magnitude(userTorqueAfterApply), 8),
      tensionN: round(state.tensionN),
      passiveRopeReactionN: round(state.passiveRopeReactionN),
      motorForceN: round(state.motorForceN),
      spoolLengthM: round(state.spoolLength),
      commandedLengthM: round(state.commandedLength),
      clutchPayoutM: round(state.clutchPayoutM),
      extensionM: round(extension),
      distanceM: round(distance),
      direction,
      ringAnchorWorld,
      craneAnchorWorld,
      ringAnchorArmM: ringAnchorArm,
      ringAnchorVelocityMps: ringAnchorVelocity,
      ringAnchorVelocityFromComponentsMps: ringAnchorVelocityFromComponents,
      separationSpeedMps: round(separationSpeed, 8),
      ringLinearVelocityMps: ringLinearVelocity,
      ringAngularVelocityRadps: ringAngularVelocity,
      effectiveInverseMassKgInverse: round(effectiveInverseMass, 8),
      appliedImpulseNs: round(appliedImpulseNs, 8),
      forceAppliedAs: 'impulse/dt',
      dtS: physicsDt,
      actualReelSpeedMps: round(actualReelSpeedMps, 8),
      motorPowerW: state.power.reelW,
      motorWorkJ: state.motorWorkJ,
      controlState: state.controlState,
      maximumAllowedDistanceM,
      preStepPositionM: preImpulseEnergy.translation,
      preStepRotation: preImpulseEnergy.rotation,
      preStepLinearVelocityMps: preImpulseEnergy.linearVelocity,
      preStepAngularVelocityRadps: preImpulseEnergy.angularVelocity,
      postImpulseLinearVelocityMps: postImpulseEnergy.linearVelocity,
      postImpulseAngularVelocityRadps: postImpulseEnergy.angularVelocity,
      contactForceN: 0,
    });
    if (state.forceSamples.length > SAMPLE_LIMIT) state.forceSamples.shift();
    state.ropeSamples.push({
      at: round(state.elapsed + physicsDt, 8),
      spoolLengthM: round(state.spoolLength),
      commandedLengthM: round(state.commandedLength),
      clutchPayoutM: round(state.clutchPayoutM),
      distanceM: round(distance),
      extensionM: round(extension),
      speedMps: round(state.winchSpeed),
      motorPowerW: state.power.reelW,
      motorWorkJ: state.motorWorkJ,
      controlState: state.controlState,
      tensionN: round(state.tensionN),
      passiveRopeReactionN: round(state.passiveRopeReactionN),
      motorForceN: round(state.motorForceN),
      clutchSlipping: state.clutchSlipping,
      ringAnchorWorld,
      craneAnchorWorld,
    });
    if (state.ropeSamples.length > SAMPLE_LIMIT) state.ropeSamples.shift();
    return { preImpulseEnergy, postImpulseEnergy, appliedImpulse, angularImpulse };
  }

  function recordEnergy(stepContext, solverPostEnergy, postStepEnergy) {
    const linearFactor = dampingCalibration.linearFactor;
    const angularFactor = dampingCalibration.angularFactor;
    const undampedLinearVelocity = divide(solverPostEnergy.linearVelocity, linearFactor);
    const undampedAngularVelocity = divide(solverPostEnergy.angularVelocity, angularFactor);
    const undampedLinearKineticEnergyJ = 0.5 * RING_MASS_KG * dot(undampedLinearVelocity, undampedLinearVelocity);
    const solverLinearKineticEnergyJ = 0.5 * RING_MASS_KG
      * dot(solverPostEnergy.linearVelocity, solverPostEnergy.linearVelocity);
    const undampedAngularKineticEnergyJ = rotationalKineticEnergy(undampedAngularVelocity, solverPostEnergy.rotation);
    const solverAngularKineticEnergyJ = rotationalKineticEnergy(solverPostEnergy.angularVelocity, solverPostEnergy.rotation);
    const linearDampingLossJ = undampedLinearKineticEnergyJ - solverLinearKineticEnergyJ;
    const angularDampingLossJ = undampedAngularKineticEnergyJ - solverAngularKineticEnergyJ;
    const ropeImpulseWorkJ = stepContext.postImpulseEnergy.totalSystemEnergyJ
      - stepContext.preImpulseEnergy.totalSystemEnergyJ;
    const deltaSystemEnergyJ = postStepEnergy.totalSystemEnergyJ
      - stepContext.preImpulseEnergy.totalSystemEnergyJ;
    const signedBalanceResidualJ = deltaSystemEnergyJ - ropeImpulseWorkJ
      + linearDampingLossJ + angularDampingLossJ;
    state.balance.cumulativeSignedResidualJ += signedBalanceResidualJ;
    state.balance.cumulativeAbsoluteResidualJ += Math.abs(signedBalanceResidualJ);
    state.energySamples.push({
      at: round(state.elapsed + physicsDt, 8),
      phaseConvention: 'pre-impulse -> post-impulse -> post-solver -> post-mutation',
      translationalKineticEnergyJ: postStepEnergy.translationalKineticEnergyJ,
      rotationalKineticEnergyJ: postStepEnergy.rotationalKineticEnergyJ,
      gravitationalPotentialEnergyJ: postStepEnergy.gravitationalPotentialEnergyJ,
      elasticPotentialEnergyJ: 0,
      totalMechanicalEnergyJ: postStepEnergy.totalSystemEnergyJ,
      preStepSystemEnergyJ: stepContext.preImpulseEnergy.totalSystemEnergyJ,
      postImpulseSystemEnergyJ: stepContext.postImpulseEnergy.totalSystemEnergyJ,
      postSolverSystemEnergyJ: solverPostEnergy.totalSystemEnergyJ,
      postStepSystemEnergyJ: postStepEnergy.totalSystemEnergyJ,
      deltaSystemEnergyJ,
      ropeImpulseWorkJ,
      linearDampingLossJ,
      angularDampingLossJ,
      unmeasuredSolverTransferJ: null,
      signedBalanceResidualJ,
      absoluteBalanceResidualJ: Math.abs(signedBalanceResidualJ),
      cumulativeSignedResidualJ: state.balance.cumulativeSignedResidualJ,
      cumulativeAbsoluteResidualJ: state.balance.cumulativeAbsoluteResidualJ,
      preStepPositionM: stepContext.preImpulseEnergy.translation,
      preStepRotation: stepContext.preImpulseEnergy.rotation,
      preStepLinearVelocityMps: stepContext.preImpulseEnergy.linearVelocity,
      preStepAngularVelocityRadps: stepContext.preImpulseEnergy.angularVelocity,
      postImpulsePositionM: stepContext.postImpulseEnergy.translation,
      postImpulseRotation: stepContext.postImpulseEnergy.rotation,
      postImpulseLinearVelocityMps: stepContext.postImpulseEnergy.linearVelocity,
      postImpulseAngularVelocityRadps: stepContext.postImpulseEnergy.angularVelocity,
      postSolverPositionM: solverPostEnergy.translation,
      postSolverRotation: solverPostEnergy.rotation,
      postSolverLinearVelocityMps: solverPostEnergy.linearVelocity,
      postSolverAngularVelocityRadps: solverPostEnergy.angularVelocity,
      postStepPositionM: postStepEnergy.translation,
      postStepRotation: postStepEnergy.rotation,
      postStepLinearVelocityMps: postStepEnergy.linearVelocity,
      postStepAngularVelocityRadps: postStepEnergy.angularVelocity,
      appliedImpulseNs: stepContext.appliedImpulse,
      appliedAngularImpulseNsM: stepContext.angularImpulse,
      anchorPowerEstimateW: state.power.anchorW,
      reelPowerEstimateW: state.power.reelW,
      clutchDissipationEstimateW: Math.abs(state.power.clutchDissipationW),
      cumulativeAnchorWorkEstimateJ: state.work.anchorJ,
      cumulativeReelWorkEstimateJ: state.work.reelJ,
      cumulativeClutchDissipationEstimateJ: Math.abs(state.work.clutchDissipationJ),
    });
    if (state.energySamples.length > SAMPLE_LIMIT) state.energySamples.shift();
  }

  function closestPointOnHookToRing(pose) {
    const centerlineRadius = GEOMETRY.ringOuterRadius - GEOMETRY.ringTubeRadius;
    let closest = null;
    for (const segment of hookSegments()) {
      const hookCapsule = capsuleWorld(segment, 0);
      const evaluate = (amount) => {
        const worldPoint = add(hookCapsule.a, scale(subtract(hookCapsule.b, hookCapsule.a), amount));
        const localPoint = inverseRotateVector(subtract(worldPoint, pose.translation), pose.rotation);
        const radial = Math.hypot(localPoint.x, localPoint.y);
        const ringLocal = radial > 1e-12
          ? { x: localPoint.x * centerlineRadius / radial, y: localPoint.y * centerlineRadius / radial, z: 0 }
          : { x: centerlineRadius, y: 0, z: 0 };
        const ringWorld = add(pose.translation, rotateVector(ringLocal, pose.rotation));
        const delta = subtract(ringWorld, worldPoint);
        return { amount, worldPoint, ringWorld, distance: magnitude(delta), delta };
      };

      const samples = 8;
      let bestIndex = 0;
      let best = evaluate(0);
      for (let index = 1; index <= samples; index += 1) {
        const candidate = evaluate(index / samples);
        if (candidate.distance < best.distance) {
          best = candidate;
          bestIndex = index;
        }
      }
      let low = Math.max(0, (bestIndex - 1) / samples);
      let high = Math.min(1, (bestIndex + 1) / samples);
      for (let iteration = 0; iteration < 14; iteration += 1) {
        const first = low + (high - low) / 3;
        const second = high - (high - low) / 3;
        if (evaluate(first).distance <= evaluate(second).distance) high = second;
        else low = first;
      }
      best = evaluate((low + high) / 2);
      if (!closest || best.distance < closest.distance) closest = { ...best, hookId: segment.id };
    }
    if (!closest) return null;
    const combinedRadius = GEOMETRY.ringTubeRadius + GEOMETRY.hookRadius;
    const normal = closest.distance > 1e-12
      ? scale(closest.delta, 1 / closest.distance)
      : { x: 1, y: 0, z: 0 };
    return {
      ...closest,
      normal,
      penetration: combinedRadius - closest.distance,
      separation: closest.distance - combinedRadius,
      point: add(closest.ringWorld, scale(normal, -GEOMETRY.ringTubeRadius)),
    };
  }

  function solveAnalyticContact() {
    state.analyticContact = null;
    if (!analyticContact || mode === 'free-rope-calibration') return;
    const contact = closestPointOnHookToRing(poseFromRing());
    if (!contact || contact.separation > GEOMETRY.penetrationTolerance) return;

    let normalImpulseNs = 0;
    let frictionImpulseNs = 0;
    for (let iteration = 0; iteration < 4; iteration += 1) {
      const arm = subtract(contact.point, vector(ring.translation()));
      const velocity = vector(ring.velocityAtPoint(contact.point));
      const normalSpeed = dot(velocity, contact.normal);
      const angularJacobian = cross(arm, contact.normal);
      const angularResponse = multiplySymmetricMatrix(ring.effectiveWorldInvInertia(), angularJacobian);
      const effectiveInverseMass = ring.invMass() + dot(angularJacobian, angularResponse);
      const biasSpeed = Math.min(0.2, Math.max(0, contact.penetration) * 0.6 / physicsDt);
      const impulse = Math.max(0, (biasSpeed - normalSpeed) / Math.max(effectiveInverseMass, 1e-12));
      if (impulse > 0) {
        ring.applyImpulseAtPoint(scale(contact.normal, impulse), contact.point, true);
        normalImpulseNs += impulse;
      }

      const updatedVelocity = vector(ring.velocityAtPoint(contact.point));
      const tangentVelocity = subtract(updatedVelocity, scale(contact.normal, dot(updatedVelocity, contact.normal)));
      const tangentSpeed = magnitude(tangentVelocity);
      if (tangentSpeed > 1e-9 && normalImpulseNs > 0) {
        const tangent = scale(tangentVelocity, 1 / tangentSpeed);
        const tangentJacobian = cross(arm, tangent);
        const tangentResponse = multiplySymmetricMatrix(ring.effectiveWorldInvInertia(), tangentJacobian);
        const tangentInverseMass = ring.invMass() + dot(tangentJacobian, tangentResponse);
        const requestedFriction = tangentSpeed / Math.max(tangentInverseMass, 1e-12);
        const availableFriction = Math.max(0, 0.58 * normalImpulseNs - frictionImpulseNs);
        const frictionImpulse = Math.min(requestedFriction, availableFriction);
        if (frictionImpulse > 0) {
          ring.applyImpulseAtPoint(scale(tangent, -frictionImpulse), contact.point, true);
          frictionImpulseNs += frictionImpulse;
        }
      }
    }

    state.analyticContact = {
      numContacts: 1,
      forceN: normalImpulseNs / physicsDt,
      frictionForceN: frictionImpulseNs / physicsDt,
      minDistance: -Math.max(0, contact.penetration),
      ringId: 'ring-analytic-torus',
      hookId: contact.hookId,
      point: contact.point,
      normal: contact.normal,
      separation: contact.separation,
    };
  }

  const ringSegmentList = ringSegments();
  const hookCapsuleList = hookSegments().map((segment) => capsuleWorld(segment, GEOMETRY.hookRadius));
  const hookBounds = hookCapsuleList.reduce((bounds, capsule) => ({
    minX: Math.min(bounds.minX, capsule.a.x, capsule.b.x), maxX: Math.max(bounds.maxX, capsule.a.x, capsule.b.x),
    minY: Math.min(bounds.minY, capsule.a.y, capsule.b.y), maxY: Math.max(bounds.maxY, capsule.a.y, capsule.b.y),
    minZ: Math.min(bounds.minZ, capsule.a.z, capsule.b.z), maxZ: Math.max(bounds.maxZ, capsule.a.z, capsule.b.z),
  }), { minX: Infinity, maxX: -Infinity, minY: Infinity, maxY: -Infinity, minZ: Infinity, maxZ: -Infinity });

  // リング(動的)と固定フックの接触を逐次インパルス法で解く。
  // 重力はRapierがこの後の world.step() で加えるので、拘束は「重力を加えた後の速度」で評価する。
  // 出すのは接触法線方向の押す力(λn>=0)とクーロン摩擦(|λt|<=μλn)だけ。
  function solveCapsuleContacts() {
    if (!capsuleContact) return;
    if (ring.isSleeping()) return;
    const pose = poseFromRing();
    const center = pose.translation;
    const gravityImpulse = { x: 0, y: -RING_MASS_KG * GRAVITY_MPS2 * physicsDt, z: 0 };
    // 速いときは1刻みで進む距離より広く相手を探す(すり抜け防止)。
    const travelBound = (magnitude(add(vector(ring.linvel()), { x: 0, y: -GRAVITY_MPS2 * physicsDt, z: 0 }))
      + magnitude(ring.angvel()) * GEOMETRY.ringOuterRadius) * physicsDt;
    const margin = Math.max(CONTACT_MARGIN_M, travelBound * 1.5);
    const reach = GEOMETRY.ringOuterRadius + GEOMETRY.hookRadius + margin;
    const nearHook = !(center.x + reach < hookBounds.minX || center.x - reach > hookBounds.maxX
      || center.y + reach < hookBounds.minY || center.y - reach > hookBounds.maxY
      || center.z + reach < hookBounds.minZ || center.z - reach > hookBounds.maxZ);
    const combinedRadius = GEOMETRY.ringTubeRadius + GEOMETRY.hookRadius;
    const contacts = [];
    for (let ringIndex = 0; nearHook && ringIndex < ringSegmentList.length; ringIndex += 1) {
      const ringCapsule = capsuleWorld(ringSegmentList[ringIndex], GEOMETRY.ringTubeRadius, pose);
      const ringMiddle = scale(add(ringCapsule.a, ringCapsule.b), 0.5);
      const ringHalf = ringSegmentList[ringIndex].halfLength;
      for (let hookIndex = 0; hookIndex < hookCapsuleList.length; hookIndex += 1) {
        const hookCapsule = hookCapsuleList[hookIndex];
        const hookMiddleDistance = Math.hypot(
          ringMiddle.x - (hookCapsule.a.x + hookCapsule.b.x) / 2,
          ringMiddle.y - (hookCapsule.a.y + hookCapsule.b.y) / 2,
          ringMiddle.z - (hookCapsule.a.z + hookCapsule.b.z) / 2,
        );
        const hookHalf = magnitude(subtract(hookCapsule.b, hookCapsule.a)) / 2;
        if (hookMiddleDistance > ringHalf + hookHalf + combinedRadius + margin) continue;
        const closest = closestSegmentPoints(ringCapsule.a, ringCapsule.b, hookCapsule.a, hookCapsule.b);
        const separation = closest.distance - combinedRadius;
        if (separation > margin || closest.distance < 1e-9) continue;
        const normal = scale(subtract(closest.first, closest.second), 1 / closest.distance);
        const point = add(closest.second, scale(normal, GEOMETRY.hookRadius + separation / 2));
        const arm = subtract(point, center);
        const basis = tangentBasis(normal);
        contacts.push({
          ringIndex, hookIndex, normal, point, arm, separation,
          tangentFirst: basis.first, tangentSecond: basis.second,
          normalImpulse: 0, tangentFirstImpulse: 0, tangentSecondImpulse: 0,
        });
      }
    }
    if (contacts.length === 0) {
      state.capsuleContact = null;
      ring.applyImpulse(gravityImpulse, false);
      return;
    }

    // 質量と慣性はリングの寸法から直接求める(Rapierの戻り値は後続呼び出しで上書きされるため使わない)。
    const inverseMass = 1 / RING_MASS_KG;
    const inverseInertiaTimes = (value) => {
      const local = inverseRotateVector(value, pose.rotation);
      return rotateVector(
        { x: local.x / ringInertiaXY, y: local.y / ringInertiaXY, z: local.z / ringInertiaZ },
        pose.rotation,
      );
    };
    const startLinear = vector(ring.linvel());
    const startAngular = vector(ring.angvel());
    // 重力を加えた後の予測速度。インパルスはこの上に足していく。
    let linear = { x: startLinear.x, y: startLinear.y - GRAVITY_MPS2 * physicsDt, z: startLinear.z };
    let angular = { ...startAngular };
    const pointVelocity = (contact) => add(linear, cross(angular, contact.arm));
    const prepare = (contact, direction) => {
      const angularJacobian = cross(contact.arm, direction);
      const response = inverseInertiaTimes(angularJacobian);
      return { response, effectiveMass: 1 / (inverseMass + dot(angularJacobian, response)) };
    };
    for (const contact of contacts) {
      contact.normalRow = prepare(contact, contact.normal);
      contact.tangentFirstRow = prepare(contact, contact.tangentFirst);
      contact.tangentSecondRow = prepare(contact, contact.tangentSecond);
      const approachSpeed = dot(pointVelocity(contact), contact.normal);
      if (contact.separation > 0) {
        // まだ離れている: この1刻みで表面に届く速さまでは許す(すり抜け防止)。
        contact.targetNormalSpeed = -contact.separation / physicsDt;
      } else {
        const excess = Math.max(0, -contact.separation - CONTACT_SLOP_M);
        contact.targetNormalSpeed = Math.min(CONTACT_MAX_CORRECTION_MPS, CONTACT_BAUMGARTE * excess / physicsDt);
        if (approachSpeed < -CONTACT_RESTITUTION_THRESHOLD_MPS) {
          contact.targetNormalSpeed = Math.max(contact.targetNormalSpeed, -CONTACT_RESTITUTION * approachSpeed);
        }
      }
    }
    const applyRow = (contact, direction, row, impulse) => {
      linear = add(linear, scale(direction, impulse * inverseMass));
      angular = add(angular, scale(row.response, impulse));
    };
    for (let iteration = 0; iteration < CONTACT_ITERATIONS; iteration += 1) {
      for (const contact of contacts) {
        const normalSpeed = dot(pointVelocity(contact), contact.normal);
        const wanted = contact.normalRow.effectiveMass * (contact.targetNormalSpeed - normalSpeed);
        const nextNormal = Math.max(0, contact.normalImpulse + wanted);
        applyRow(contact, contact.normal, contact.normalRow, nextNormal - contact.normalImpulse);
        contact.normalImpulse = nextNormal;

        const limit = CONTACT_FRICTION * contact.normalImpulse;
        const velocity = pointVelocity(contact);
        let nextFirst = contact.tangentFirstImpulse
          - contact.tangentFirstRow.effectiveMass * dot(velocity, contact.tangentFirst);
        let nextSecond = contact.tangentSecondImpulse
          - contact.tangentSecondRow.effectiveMass * dot(velocity, contact.tangentSecond);
        const size = Math.hypot(nextFirst, nextSecond);
        if (size > limit) {
          const ratio = size > 1e-18 ? limit / size : 0;
          nextFirst *= ratio;
          nextSecond *= ratio;
        }
        applyRow(contact, contact.tangentFirst, contact.tangentFirstRow, nextFirst - contact.tangentFirstImpulse);
        applyRow(contact, contact.tangentSecond, contact.tangentSecondRow, nextSecond - contact.tangentSecondImpulse);
        contact.tangentFirstImpulse = nextFirst;
        contact.tangentSecondImpulse = nextSecond;
      }
    }

    // 合計インパルスを物体へ「力積」として渡す。速度の代入はしない。
    let totalImpulse = { ...gravityImpulse };
    let totalAngularImpulse = { x: 0, y: 0, z: 0 };
    for (const contact of contacts) {
      const impulse = add(
        scale(contact.normal, contact.normalImpulse),
        add(scale(contact.tangentFirst, contact.tangentFirstImpulse), scale(contact.tangentSecond, contact.tangentSecondImpulse)),
      );
      totalImpulse = add(totalImpulse, impulse);
      totalAngularImpulse = add(totalAngularImpulse, cross(contact.arm, impulse));
    }
    ring.applyImpulse(totalImpulse, false);
    ring.applyTorqueImpulse(totalAngularImpulse, false);

    let numContacts = 0;
    let forceN = 0;
    let frictionForceN = 0;
    let minDistance = Infinity;
    let strongest = null;
    for (const contact of contacts) {
      if (contact.separation > CONTACT_DISTANCE_TOLERANCE) continue;
      const contactForce = contact.normalImpulse / physicsDt;
      numContacts += 1;
      forceN += contactForce;
      frictionForceN += Math.hypot(contact.tangentFirstImpulse, contact.tangentSecondImpulse) / physicsDt;
      minDistance = Math.min(minDistance, contact.separation);
      if (!strongest || contactForce > strongest.forceN) {
        strongest = {
          ringId: ringColliderIds[contact.ringIndex],
          hookId: hookColliderIds[contact.hookIndex],
          point: contact.point,
          normal: contact.normal,
          forceN: contactForce,
          distance: contact.separation,
        };
      }
    }
    state.capsuleContact = numContacts > 0
      ? { numContacts, forceN, frictionForceN, minDistance, strongest, candidatePairs: contacts.length }
      : null;
  }

  const platformSolver = platformEnabled ? createPlatformSolver({
    geometry: platformGeometry,
    ringFixtureContacts: options.ringFixtureContacts !== false,
    physicsDt,
    ringMassKg: RING_MASS_KG,
    ringInertia: { x: ringInertiaXY, y: ringInertiaXY, z: ringInertiaZ },
    constants: {
      friction: CONTACT_FRICTION,
      restitution: CONTACT_RESTITUTION,
      restitutionThreshold: CONTACT_RESTITUTION_THRESHOLD_MPS,
      margin: CONTACT_MARGIN_M,
      slop: CONTACT_SLOP_M,
      baumgarte: CONTACT_BAUMGARTE,
      maxCorrection: CONTACT_MAX_CORRECTION_MPS,
      iterations: CONTACT_ITERATIONS,
      gravity: GRAVITY_MPS2,
      distanceTolerance: CONTACT_DISTANCE_TOLERANCE,
    },
  }) : null;

  function poseFromPlatform() {
    return { translation: vector(platform.translation()), rotation: { ...platform.rotation() } };
  }

  // 第15回: リング・台・棚・受け金具・床の接触をまとめて解き、合計の力積を2つの物体へ渡す。
  // 接触の定数(摩擦0.58・反発0.02など)は第13回・第14回と同じものを使う。
  function solvePlatformContacts() {
    const result = platformSolver.solve({
      ringPose: poseFromRing(),
      ringLinear: vector(ring.linvel()),
      ringAngular: vector(ring.angvel()),
      platformPose: poseFromPlatform(),
      platformLinear: vector(platform.linvel()),
      platformAngular: vector(platform.angvel()),
    });
    ring.applyImpulse(result.totals[0].linear, true);
    ring.applyTorqueImpulse(result.totals[0].angular, true);
    platform.applyImpulse(result.totals[1].linear, true);
    platform.applyTorqueImpulse(result.totals[1].angular, true);
    state.platformContact = result;
    const hooks = result.summary['ring-hook'];
    state.capsuleContact = hooks.numContacts > 0
      ? {
        numContacts: hooks.numContacts,
        forceN: hooks.forceN,
        frictionForceN: hooks.frictionForceN,
        minDistance: hooks.minDistance,
        strongest: hooks.strongest ? {
          ringId: ringColliderIds[hooks.strongest.ringIndex],
          hookId: hooks.strongest.hookId,
          point: hooks.strongest.point,
          normal: hooks.strongest.normal,
          forceN: hooks.strongest.forceN,
          distance: hooks.strongest.distance,
        } : null,
        candidatePairs: result.candidatePairs,
      }
      : null;
  }

  // フックの中心線(世界座標)。台が動いた後の位置。
  function hookCenterlinesWorld(platformPose) {
    return platformGeometry.hookCenterlines.map((line) => line.map((point) => bodyToWorld(point, platformPose)));
  }
  function apertureNow(ringPose) {
    if (!platformEnabled) return { ...inspectRingAperture(ringPose), hookIndex: null, perHook: null };
    const lines = hookCenterlinesWorld(poseFromPlatform());
    const perHook = lines.map((line) => inspectRingAperture(ringPose, line));
    const index = perHook.findIndex((item) => item.armThroughHole);
    const chosen = index >= 0 ? perHook[index] : perHook[0];
    // 直し3: 画面の表示用。フックの太さも入れた判定(深い・浅い・輪の外)。上の armThroughHole(中心線だけの判定)は、
    // 第15回までの試験が使うので、式も値もそのまま残す。
    const engagements = lines.map((line) => inspectRingEngagement(ringPose, line));
    const rank = { deep: 2, shallow: 1, none: 0 };
    let engagedIndex = -1;
    engagements.forEach((item, hookIndex) => {
      if (item.grade !== 'none' && (engagedIndex < 0 || rank[item.grade] > rank[engagements[engagedIndex].grade])) engagedIndex = hookIndex;
    });
    return {
      ...chosen,
      armThroughHole: index >= 0,
      hookIndex: index >= 0 ? index : null,
      hook: index >= 0 ? PLATFORM.hookNames[index] : null,
      perHook: perHook.map((item) => item.armThroughHole),
      grade: engagedIndex >= 0 ? engagements[engagedIndex].grade : 'none',
      engagedHook: engagedIndex >= 0 ? PLATFORM.hookNames[engagedIndex] : null,
      engagedDepthM: engagedIndex >= 0 ? engagements[engagedIndex].depthM : 0,
      engagedFaceOnly: engagedIndex >= 0 ? Boolean(engagements[engagedIndex].faceOnly) : false,
      perHookGrade: engagements.map((item) => item.grade),
    };
  }

  // 台の状態を測って記録し、「持ち上げ成功」の合図を出す。読むだけで、物理には何も書き戻さない。
  function recordPlatform() {
    if (!platformEnabled) return;
    const pose = poseFromPlatform();
    const mass = platformGeometry.mass;
    const linear = vector(platform.linvel());
    const angular = vector(platform.angvel());
    const hookLiftM = platformGeometry.hookBasesBody.map((point, index) => bodyToWorld(point, pose).y - platformGeometry.hookBasesPlate[index].y);
    const vertexLiftM = platformGeometry.bottomVerticesBody.map((point, index) => bodyToWorld(point, pose).y - platformGeometry.bottomVerticesRest[index].y);
    let maxPointSpeedMps = magnitude(linear);
    for (const point of platformGeometry.bottomVerticesBody) {
      const arm = rotateVector(point, pose.rotation);
      maxPointSpeedMps = Math.max(maxPointSpeedMps, magnitude(add(linear, cross(angular, arm))));
    }
    const up = rotateVector({ x: 0, y: 1, z: 0 }, pose.rotation);
    const tiltDeg = Math.acos(clamp(up.y, -1, 1)) * 180 / Math.PI;
    const liftM = Math.max(...hookLiftM);
    const liftHook = hookLiftM.indexOf(liftM);
    const comLiftM = pose.translation.y - mass.com.y;
    const offsetM = Math.hypot(pose.translation.x - mass.com.x, pose.translation.z - mass.com.z);
    const summary = state.platformContact.summary;
    const localAngular = inverseRotateVector(angular, pose.rotation);
    const kineticJ = 0.5 * mass.massKg * dot(linear, linear) + 0.5 * (
      mass.inertia.x * localAngular.x ** 2 + mass.inertia.y * localAngular.y ** 2 + mass.inertia.z * localAngular.z ** 2);
    const potentialJ = mass.massKg * GRAVITY_MPS2 * pose.translation.y;
    const lift = state.lift;
    lift.maxLiftM = Math.max(lift.maxLiftM, liftM);
    lift.maxComLiftM = Math.max(lift.maxComLiftM, comLiftM);
    const above = liftM >= PLATFORM.liftSignalHeightM;
    if (above) lift.holdS += physicsDt; else lift.holdS = 0;
    if (above !== lift.aboveThreshold) {
      state.platformEvents.push({ type: above ? 'lift-above-3cm' : 'lift-below-3cm', at: round(state.elapsed), liftM: round(liftM, 6), hook: PLATFORM.hookNames[liftHook] });
      lift.aboveThreshold = above;
    }
    if (!lift.success && lift.holdS >= PLATFORM.liftSignalHoldS - 1e-9) {
      // 合図だけ。ここで物を止めたり固定したりはしない。
      lift.success = true;
      lift.successAtS = round(state.elapsed);
      lift.successHook = PLATFORM.hookNames[liftHook];
      state.platformEvents.push({ type: 'lift-success-signal', at: lift.successAtS, liftM: round(liftM, 6), hook: lift.successHook });
    }
    // 「棚に戻った」の記録: 5mm以上浮いた後、全部の角が0.5mm以内に戻った時刻。
    const maxVertexLift = Math.max(...vertexLiftM);
    if (maxVertexLift > 0.005) lift.peakSinceRestM = Math.max(lift.peakSinceRestM, liftM);
    else if (lift.peakSinceRestM > 0 && maxVertexLift < 0.0005) {
      lift.returns.push({ at: round(state.elapsed), peakLiftM: round(lift.peakSinceRestM, 6) });
      state.platformEvents.push({ type: 'returned-to-shelf', at: round(state.elapsed), peakLiftM: round(lift.peakSinceRestM, 6) });
      lift.peakSinceRestM = 0;
    }
    state.platformSamples.push({
      at: round(state.elapsed, 8),
      hookLiftM,
      vertexLiftM,
      liftM,
      comLiftM,
      offsetM,
      tiltDeg,
      linearSpeedMps: magnitude(linear),
      angularSpeedRadps: magnitude(angular),
      maxPointSpeedMps,
      shelfContacts: summary['plate-shelf'].numContacts,
      shelfVerticalForceN: summary['plate-shelf'].verticalForceN,
      bracketContacts: summary['plate-bracket'].numContacts,
      bracketForceN: summary['plate-bracket'].forceN,
      lipContacts: summary['plate-lip'].numContacts,
      lipForceN: summary['plate-lip'].forceN,
      floorContacts: summary['plate-floor'].numContacts + summary['ring-floor'].numContacts,
      ringHookForceN: summary['ring-hook'].forceN,
      ringHookVerticalForceN: summary['ring-hook'].verticalForceN,
      ringPlateContacts: summary['ring-plate'].numContacts + summary['ring-flange'].numContacts,
      ringPlateVerticalForceN: summary['ring-plate'].verticalForceN + summary['ring-flange'].verticalForceN,
      hookForceN: [...state.platformContact.hookForceN],
      kineticEnergyJ: kineticJ,
      potentialEnergyJ: potentialJ,
      tensionN: state.tensionN,
    });
    if (state.platformSamples.length > SAMPLE_LIMIT) state.platformSamples.shift();
  }

  function readContacts() {
    let numContacts = 0;
    let forceN = 0;
    let minDistance = Infinity;
    let strongest = null;
    if (capsuleContact) {
      if (state.capsuleContact) {
        numContacts = state.capsuleContact.numContacts;
        forceN = state.capsuleContact.forceN;
        minDistance = state.capsuleContact.minDistance;
        strongest = state.capsuleContact.strongest;
      }
    } else if (analyticContact && state.analyticContact) {
      numContacts = state.analyticContact.numContacts;
      forceN = state.analyticContact.forceN;
      minDistance = state.analyticContact.minDistance;
      strongest = state.analyticContact;
    } else for (let ringIndex = 0; ringIndex < ringColliders.length; ringIndex += 1) {
      for (let hookIndex = 0; hookIndex < hookColliders.length; hookIndex += 1) {
        world.contactPair(ringColliders[ringIndex], hookColliders[hookIndex], (manifold, flipped) => {
          const rawNormal = manifold.normal();
          const normal = scale(rawNormal, flipped ? -1 : 1);
          for (let contactIndex = 0; contactIndex < manifold.numContacts(); contactIndex += 1) {
            const distance = manifold.contactDist(contactIndex);
            if (distance > CONTACT_DISTANCE_TOLERANCE) continue;
            const impulse = Math.abs(manifold.contactImpulse(contactIndex));
            const contactForce = impulse / physicsDt;
            numContacts += 1;
            forceN += contactForce;
            minDistance = Math.min(minDistance, distance);
            if (!strongest || contactForce > strongest.forceN) {
              const solverIndex = Math.min(contactIndex, Math.max(0, manifold.numSolverContacts() - 1));
              const point = manifold.numSolverContacts() > 0 ? manifold.solverContactPoint(solverIndex) : { x: 0, y: 0, z: 0 };
              strongest = {
                ringId: ringColliderIds[ringIndex],
                hookId: hookColliderIds[hookIndex],
                point: vector(point),
                normal: vector(normal),
                forceN: contactForce,
                distance,
              };
            }
          }
        });
      }
    }

    const weightN = RING_MASS_KG * 9.81;
    const supportRatio = weightN > 0 ? forceN / weightN : 0;
    const touching = numContacts > 0;
    const lifting = state.controls.up || state.winchSpeed < -0.001;
    const loadBearing = touching && supportRatio >= SUPPORT_RATIO_MIN;
    const contactSource = capsuleContact
      ? 'capsule-sequential-impulse'
      : analyticContact ? 'analytic-sweep-impulse' : 'rapier-manifold';
    if (touching && !state.contactActive) state.contacts.push({ type: 'begin', at: round(state.elapsed), source: contactSource });
    if (!touching && state.contactActive) state.contacts.push({ type: 'end', at: round(state.elapsed), source: contactSource });
    if (loadBearing && lifting) state.loadBearingLiftSeen = true;
    if (state.loadBearingActive && !loadBearing && state.loadBearingLiftSeen) state.loadBearingEndedWhileLifting = true;
    if (loadBearing) {
      state.loadBearingSeen = true;
      state.supportDuration += physicsDt;
      state.currentSupportDuration += physicsDt;
      if (state.currentSupportDuration >= HOLD_MIN_SECONDS && apertureNow(poseFromRing()).armThroughHole) {
        state.holdEstablished = true;
      }
    } else {
      if (state.holdEstablished && state.loadBearingActive) state.holdEnded = true;
      state.currentSupportDuration = 0;
    }
    state.contactActive = touching;
    state.loadBearingActive = loadBearing;
    state.maxContactForceN = Math.max(state.maxContactForceN, forceN);
    state.maxManifoldContacts = Math.max(state.maxManifoldContacts, numContacts);
    state.maxSupportRatio = Math.max(state.maxSupportRatio, supportRatio);

    if (touching) {
      state.contactSamples.push({
        at: round(state.elapsed),
        numContacts,
        forceN: round(forceN),
        supportRatio: round(supportRatio),
        tensionN: round(state.tensionN),
        minDistance: round(minDistance),
        ringId: strongest?.ringId,
        hookId: strongest?.hookId,
        point: strongest?.point,
        normal: strongest?.normal,
      });
      if (state.contactSamples.length > 4000) state.contactSamples.shift();
    }
  }

  function poseFromRing() {
    return { translation: vector(ring.translation()), rotation: { ...ring.rotation() } };
  }

  // ---- 案2: 景品の刻み(景品のある時だけ) ----
  // (1) 前の刻みに景品が台を押した力を、台へ返す。台の接触を解く前に呼ぶ。
  function applyPrizeReaction() {
    if (!prize || !prize.pendingReaction) return;
    platform.applyImpulseAtPoint(prize.pendingReaction.impulse, prize.pendingReaction.point, true);
    prize.pendingReaction = null;
  }
  // (2) 台の写しを、この刻みの終わりの台の位置へ動かす。台の接触を解いた後・エンジンを進める前に呼ぶ。
  //     エンジンは「速さ × 減衰の係数」で位置を進めるので、同じ式で先の位置を出す。
  function drivePrizeShadow() {
    if (!prize) return null;
    const linear = scale(vector(platform.linvel()), dampingCalibration.linearFactor);
    const angular = scale(vector(platform.angvel()), dampingCalibration.angularFactor);
    const at = vector(platform.translation());
    const q = platform.rotation();
    const half = physicsDt / 2;
    const next = normalizeQuaternion({
      x: q.x + half * (angular.x * q.w + angular.y * q.z - angular.z * q.y),
      y: q.y + half * (angular.y * q.w + angular.z * q.x - angular.x * q.z),
      z: q.z + half * (angular.z * q.w + angular.x * q.y - angular.y * q.x),
      w: q.w - half * (angular.x * q.x + angular.y * q.y + angular.z * q.z),
    });
    prize.shadow.setNextKinematicTranslation(add(at, scale(linear, physicsDt)));
    prize.shadow.setNextKinematicRotation(next);
    return vector(prize.body.linvel());
  }
  // (3) エンジンを進めた後: 景品が受けた接触の力(速さの変化から重力を引いた分)を測る。
  //     触れている相手が台の写しだけなら、その逆向きを、次の刻みに台へ返す。
  function recordPrize(velocityBefore) {
    if (!prize) return;
    const spec = prize.spec;
    const velocityAfter = vector(prize.body.linvel());
    const contactImpulse = add(
      scale(subtract(velocityAfter, velocityBefore), spec.massKg),
      { x: 0, y: spec.massKg * GRAVITY_MPS2 * physicsDt, z: 0 },
    );
    let onShadow = false;
    let onOther = false;
    world.contactPairsWith(prize.collider, (other) => {
      let touching = false;
      world.contactPair(prize.collider, other, (manifold) => { if (manifold.numContacts() > 0) touching = true; });
      if (!touching) return;
      if (other.parent().handle === prize.shadow.handle) onShadow = true; else onOther = true;
    });
    prize.onPlate = onShadow;
    const pose = { translation: vector(prize.body.translation()), rotation: { ...prize.body.rotation() } };
    if (onShadow && !onOther) {
      prize.plateForceN = scale(contactImpulse, 1 / physicsDt);
      // 力の掛かる点: 景品の中心から、台の面に垂直に、箱の半分の高さだけ下がった所。
      const down = rotateVector({ x: 0, y: -spec.halfHeightM, z: 0 }, platform.rotation());
      prize.pendingReaction = { impulse: scale(contactImpulse, -1), point: add(pose.translation, down) };
    } else {
      prize.plateForceN = { x: 0, y: 0, z: 0 };
      prize.pendingReaction = null;
    }
    prize.previousPose = prize.currentPose;
    prize.currentPose = pose;
    // 「落ちた」の合図: 箱の中心が、棚の上面より fallenBelowShelfM 以上、下にある。合図だけで、物は止めない。
    if (!prize.fallen && pose.translation.y < PLATFORM.shelfTopY - spec.fallenBelowShelfM) {
      prize.fallen = true;
      prize.fallenAtS = round(state.elapsed);
      state.platformEvents.push({ type: 'prize-fallen', at: prize.fallenAtS, position: pose.translation });
    }
    if (!Object.values(pose.translation).every(Number.isFinite)) state.nonFiniteValues += 1;
  }
  function inspectPrize() {
    if (!prize) return null;
    const last = state.platformSamples.at(-1);
    return {
      massKg: prize.spec.massKg,
      weightN: prize.spec.massKg * GRAVITY_MPS2,
      halfExtentsM: { x: prize.spec.halfWidthM, y: prize.spec.halfHeightM, z: prize.spec.halfDepthM },
      friction: prize.spec.friction,
      position: prize.currentPose.translation,
      rotation: prize.currentPose.rotation,
      speedMps: magnitude(prize.body.linvel()),
      onPlate: prize.onPlate,
      plateForceN: prize.plateForceN,
      fallen: prize.fallen,
      fallenAtS: prize.fallenAtS,
      fallenDefinition: '箱の中心が、棚の上面より6cm以上、下にある(台から完全に落ちた)。合図だけで、物は止めない',
      platformTiltDeg: last ? last.tiltDeg : 0,
    };
  }

  function auditPose(pose, at, platformPose = null) {
    if (!state.auditEnabled) return null;
    if (platformEnabled) {
      const ringCapsules = ringSegmentList.map((segment) => capsuleWorld(segment, GEOMETRY.ringTubeRadius, pose));
      const audit = auditPlatformPose(platformGeometry, ringCapsules, pose.translation, platformPose, at);
      state.audit.auditedPairs += audit.auditedPairs;
      state.audit.maxDepth = Math.max(state.audit.maxDepth, audit.maxDepth);
      state.audit.forbiddenPairs += audit.records.length;
      for (const [type, depth] of Object.entries(audit.byType)) {
        state.platformAuditByType[type] = Math.max(state.platformAuditByType[type] || 0, depth);
      }
      if (state.audit.records.length < 500) state.audit.records.push(...audit.records.slice(0, 500 - state.audit.records.length));
      state.audit.omittedRecords = state.audit.forbiddenPairs - state.audit.records.length;
      return audit;
    }
    const ringCapsules = ringSegments().map((segment) => capsuleWorld(segment, GEOMETRY.ringTubeRadius, pose));
    const hookCapsules = hookSegments().map((segment) => capsuleWorld(segment, GEOMETRY.hookRadius));
    const audit = auditCapsuleSets(ringCapsules, hookCapsules, at);
    state.audit.auditedPairs += audit.auditedPairs;
    state.audit.maxDepth = Math.max(state.audit.maxDepth, audit.maxDepth);
    state.audit.forbiddenPairs += audit.records.length;
    if (state.audit.records.length < 500) state.audit.records.push(...audit.records.slice(0, 500 - state.audit.records.length));
    state.audit.omittedRecords = state.audit.forbiddenPairs - state.audit.records.length;
    return audit;
  }

  function auditMotion(currentPose) {
    const currentPlatformPose = platformEnabled ? poseFromPlatform() : null;
    const midpoint = auditPose(
      interpolatePose(state.currentPose, currentPose, 0.5),
      state.elapsed - physicsDt / 2,
      platformEnabled ? interpolatePose(state.currentPlatformPose, currentPlatformPose, 0.5) : null,
    );
    const endpoint = auditPose(currentPose, state.elapsed, currentPlatformPose);
    if (platformEnabled) {
      state.previousPlatformPose = state.currentPlatformPose;
      state.currentPlatformPose = currentPlatformPose;
    }
    if (!state.auditEnabled) {
      state.audit.status = 'missing';
    } else {
      const records = [...midpoint.records, ...endpoint.records];
      state.audit.currentMaxDepth = Math.max(midpoint.maxDepth, endpoint.maxDepth);
      state.audit.currentMinimumSeparation = Math.min(midpoint.minimumSeparation, endpoint.minimumSeparation);
      state.audit.currentViolation = records.length > 0;
      if (state.audit.currentViolation) state.audit.violationDuration += physicsDt;
      state.audit.status = state.audit.currentViolation || state.audit.forbiddenPairs > 0 ? 'violation' : 'ok';
    }
    state.previousPose = state.currentPose;
    state.currentPose = currentPose;
  }

  function latchSafetyStop(reason, snapshot) {
    if (state.safety.stopped) return;
    state.safety.stopped = true;
    state.safety.reason = reason;
    state.safety.faultAtS = round(state.elapsed, 8);
    state.safety.faultSnapshot = snapshot;
    for (const control of Object.keys(state.controls)) state.controls[control] = false;
    state.pendingInputs = [];
    state.anchorVelocity = { x: 0, y: 0, z: 0 };
    anchor.setLinvel(state.anchorVelocity, true);
    ring.setLinvel({ x: 0, y: 0, z: 0 }, true);
    ring.setAngvel({ x: 0, y: 0, z: 0 }, true);
    const stoppedReel = reelController.stop({ actualLengthM: state.spoolLength });
    state.commandedLength = stoppedReel.commandedLengthM;
    state.winchSpeed = stoppedReel.speedMps;
    state.controlState = stoppedReel.controlState;
  }

  function stepPhysics() {
    if (state.safety.stopped) {
      state.elapsed += physicsDt;
      state.physicsSteps += 1;
      return;
    }
    while (state.pendingInputs.length > 0 && state.pendingInputs[0].at <= state.elapsed + 1e-9) {
      const event = state.pendingInputs.shift();
      setControl(event.control, event.pressed);
    }
    const stepContext = updateDrive();
    solveAnalyticContact();
    applyPrizeReaction();
    if (platformEnabled) solvePlatformContacts(); else solveCapsuleContacts();
    const prizeVelocityBefore = drivePrizeShadow();
    world.step();
    solveAnalyticContact();
    const solverPostEnergy = measureRingSystemEnergy();
    const postStepEnergy = measureRingSystemEnergy();
    recordEnergy(stepContext, solverPostEnergy, postStepEnergy);
    state.elapsed += physicsDt;
    state.physicsSteps += 1;
    readContacts();
    recordPlatform();
    recordPrize(prizeVelocityBefore);
    const lastForceSample = state.forceSamples.at(-1);
    if (lastForceSample) {
      lastForceSample.ringLinearVelocityAfterSolverMps = solverPostEnergy.linearVelocity;
      lastForceSample.ringAngularVelocityAfterSolverRadps = solverPostEnergy.angularVelocity;
      lastForceSample.ringLinearVelocityAfterStepMps = postStepEnergy.linearVelocity;
      lastForceSample.ringAngularVelocityAfterStepRadps = postStepEnergy.angularVelocity;
      lastForceSample.postStepPositionM = postStepEnergy.translation;
      lastForceSample.postStepRotation = postStepEnergy.rotation;
      lastForceSample.contactActive = state.contactActive;
      lastForceSample.contactForceN = state.contactActive
        ? round(state.contactSamples.at(-1)?.forceN || 0)
        : 0;
    }
    const currentPose = poseFromRing();
    const currentSpeed = magnitude(ring.linvel());
    const outsideEnvelope = Math.abs(currentPose.translation.x) > 2
      || currentPose.translation.y < -2 || currentPose.translation.y > 2
      || Math.abs(currentPose.translation.z) > 2;
    if (outsideEnvelope || currentSpeed > 10) {
      latchSafetyStop(outsideEnvelope ? 'outside-calibration-envelope' : 'abnormal-speed', {
        position: currentPose.translation,
        linearVelocity: vector(ring.linvel()),
        angularVelocity: vector(ring.angvel()),
        spoolLengthM: state.spoolLength,
      });
    }
    const currentDistanceM = magnitude(subtract(vector(anchor.translation()), add(
      currentPose.translation,
      rotateVector(RING_ANCHOR_LOCAL, currentPose.rotation),
    )));
    if (ropeEnabled && !state.safety.stopped && currentDistanceM > maximumAllowedDistanceM + 0.000001) {
      latchSafetyStop('rope-capacity-exceeded', {
        position: currentPose.translation,
        distanceM: currentDistanceM,
        linearVelocity: vector(ring.linvel()),
        angularVelocity: vector(ring.angvel()),
        spoolLengthM: state.spoolLength,
      });
    }
    auditMotion(currentPose);
    if (state.physicsSteps % 6 === 0 || state.contactActive) {
      const ringAnchorWorld = add(currentPose.translation, rotateVector(RING_ANCHOR_LOCAL, currentPose.rotation));
      state.trace.push({
        at: round(state.elapsed),
        ring: { translation: currentPose.translation, rotation: currentPose.rotation },
        platform: platformEnabled ? { translation: state.currentPlatformPose.translation, rotation: state.currentPlatformPose.rotation } : null,
        craneAnchor: vector(anchor.translation()),
        ringAnchor: ringAnchorWorld,
        contactForceN: round(state.contactSamples.at(-1)?.forceN || 0),
        tensionN: round(state.tensionN),
        manifoldContacts: state.contactActive ? state.contactSamples.at(-1)?.numContacts || 0 : 0,
      });
      if (state.trace.length > 6000) state.trace.shift();
    }
    const values = [
      ...(platformEnabled ? [...Object.values(platform.translation()), ...Object.values(platform.linvel()),
        ...Object.values(platform.rotation()), ...Object.values(platform.angvel())] : []),
      ...Object.values(ring.translation()),
      ...Object.values(ring.linvel()),
      ...Object.values(ring.rotation()),
      ...Object.values(ring.angvel()),
    ];
    if (values.some((value) => !Number.isFinite(value))) state.nonFiniteValues += 1;
  }

  function advanceFrame(renderDelta) {
    const safeDelta = clamp(Number.isFinite(renderDelta) ? renderDelta : 0, 0, 10);
    state.accumulator += safeDelta;
    let steps = 0;
    while (state.accumulator + 1e-12 >= physicsDt && steps < MAX_CATCHUP_STEPS) {
      stepPhysics();
      state.accumulator -= physicsDt;
      steps += 1;
    }
    if (state.accumulator >= physicsDt) {
      const retained = state.accumulator % physicsDt;
      state.droppedTime += state.accumulator - retained;
      state.accumulator = retained;
    }
    return steps;
  }

  function classifyObservation() {
    if (state.safety.stopped) return 'physical-anomaly';
    if (state.audit.status !== 'ok') return 'physical-anomaly';
    if (state.contactActive && state.holdEstablished) return 'hold';
    if (!state.contactActive && state.holdEnded) return 'mid-lift-slip';
    if (state.contacts.length === 0 && state.audit.currentMinimumSeparation < 0.015) return 'approach';
    if (state.contacts.length === 0) return 'no-contact';
    return 'tip-slide';
  }

  // light: true は画面の毎コマ表示用。エネルギー集計(全標本の走査)を省くだけで、他の値は同じ。
  function inspect({ light = false } = {}) {
    const ringPosition = ring.translation();
    const ringRotation = ring.rotation();
    const ringPose = { translation: vector(ringPosition), rotation: { ...ringRotation } };
    const ringAnchorWorld = add(vector(ringPosition), rotateVector(RING_ANCHOR_LOCAL, ringRotation));
    const craneAnchorWorld = vector(anchor.translation());
    const weightN = RING_MASS_KG * 9.81;
    const settledEnergySamples = light ? [] : state.energySamples.filter((sample) => sample.at >= state.energyAuditStartS);
    const firstEnergyWindow = settledEnergySamples.filter((sample) => sample.at < state.energyAuditStartS + 1);
    const finalEnergyWindow = settledEnergySamples.filter((sample) => sample.at > state.elapsed - 1);
    const averageEnergy = (samples) => samples.length
      ? samples.reduce((total, sample) => total + sample.totalMechanicalEnergyJ, 0) / samples.length
      : state.energySamples.at(-1)?.totalMechanicalEnergyJ || 0;
    const postInputGrowthJ = averageEnergy(finalEnergyWindow) - averageEnergy(firstEnergyWindow);
    const summarizeResiduals = (samples) => {
      const signedResidualJ = samples.reduce((sum, sample) => sum + sample.signedBalanceResidualJ, 0);
      return {
        steps: samples.length,
        signedResidualJ,
        absoluteResidualJ: Math.abs(signedResidualJ),
        sumAbsoluteStepResidualJ: samples.reduce((sum, sample) => sum + sample.absoluteBalanceResidualJ, 0),
        maximumAbsoluteStepResidualJ: samples.reduce((maximum, sample) => Math.max(maximum, sample.absoluteBalanceResidualJ), 0),
      };
    };
    const fullInterval = summarizeResiduals(light ? [] : state.energySamples);
    const postInputInterval = summarizeResiduals(settledEnergySamples);
    return {
      rapierVersion: RAPIER.version(),
      physicsSteps: state.physicsSteps,
      fixedDt: physicsDt,
      elapsed: round(state.elapsed),
      droppedTime: state.droppedTime,
      contacts: state.contacts.map((event) => ({ ...event })),
      outcome: classifyObservation(),
      trialPass: state.audit.status === 'ok' && !state.safety.stopped,
      units: { length: 'm', mass: 'kg', force: 'N', impulse: 'N*s', time: 's' },
      ring: {
        bodyType: ring.isDynamic() ? 'dynamic' : 'other',
        ccd: ring.isCcdEnabled(),
        colliderCount: ringColliders.length,
        position: { x: round(ringPosition.x), y: round(ringPosition.y), z: round(ringPosition.z) },
        rotation: { x: round(ringRotation.x), y: round(ringRotation.y), z: round(ringRotation.z), w: round(ringRotation.w) },
        // 表示・記録用の読み取り値(物理には使わない)。
        linearSpeedMps: magnitude(ring.linvel()),
        angularSpeedRadps: magnitude(ring.angvel()),
        sleeping: ring.isSleeping(),
      },
      anchor: craneAnchorWorld,
      hook: { colliderCount: hookColliders.length, plane: 'world-yz' },
      drive: {
        kind: 'bounded-tension-winch',
        tensionSource: 'applied-unilateral-rope-impulse',
        integrator: 'effective-mass-implicit-impulse',
        diagnosticOnly: false,
        maxTensionN: round(state.maxTensionN),
        maxMotorForceN: round(state.maxTensionN),
        maxPassiveRopeReactionN: round(state.maxPassiveRopeReactionN),
        passiveRopeForceLimitN: PASSIVE_ROPE_MAX_FORCE_N,
        spoolLengthM: round(state.spoolLength),
        commandedLengthM: round(state.commandedLength),
        clutchPayoutM: round(state.clutchPayoutM),
        winchSpeedMps: round(state.winchSpeed),
        controlState: state.controlState,
        motorWorkJ: state.motorWorkJ,
        positiveMotorWorkAfterReleaseJ: state.positiveMotorWorkAfterReleaseJ,
        maximumAllowedDistanceM,
        clutchSlipping: state.clutchSlipping,
        clutchSlipDuration: round(state.clutchSlipDuration),
        carriageStalled: state.carriageStalled,
        carriageStallS: round(state.carriageStallS),
        ropeEndStop: state.ropeEndStop,
        ropeEndStopS: round(state.ropeEndStopS),
        carriageForceLimitN: round(state.maxTensionN * CARRIAGE_FORCE_LIMIT_RATIO / carriageSpeedScale, 6),
        carriageMaxSpeedMps: CONTROL_MAX_SPEED * carriageSpeedScale,
        carriageSpeedScale,
        stiffnessNPerM: ROPE_STIFFNESS,
        dampingNsPerM: ROPE_DAMPING,
        maxSpeedMps: WINCH_MAX_SPEED,
        maxAccelerationMps2: WINCH_ACCELERATION,
        linearDamping,
        angularDamping,
        ropeEnabled,
      },
      classification: { minimumHoldSeconds: HOLD_MIN_SECONDS },
      controls: { ...state.controls },
      holdEstablished: state.holdEstablished,
      holdEnded: state.holdEnded,
      energyAudit: {
        measured: false,
        status: 'unconfirmed',
        method: 'raw-observation-only-unclosed',
        systemBoundary: 'ring-only',
        ropeStorage: 'none; compliance is solver regularization without a persistent energy state',
        residualFormula: 'delta-system-energy - rope-impulse-work + measured-damping-loss; solver transfer remains unmeasured',
        unmeasuredTerms: ['Rapier substep position integration and constraint projection'],
        dampingCalibration,
        comparisonWindowsS: [
          [state.energyAuditStartS, state.energyAuditStartS + 1],
          [Math.max(state.energyAuditStartS, state.elapsed - 1), state.elapsed],
        ],
        growthToleranceJ: ENERGY_GROWTH_TOLERANCE_J,
        postInputGrowthJ,
        sustainedGrowth: postInputGrowthJ > ENERGY_GROWTH_TOLERANCE_J,
        finalMechanicalEnergyJ: state.energySamples.at(-1)?.totalMechanicalEnergyJ || 0,
        fullInterval,
        postInputInterval,
      },
      safety: { ...state.safety, envelopeM: { x: [-2, 2], y: [-2, 2], z: [-2, 2] }, maximumSpeedMps: 10 },
      suspension: {
        craneAnchorWorld,
        ringAnchorWorld,
        ringAnchorLocal: RING_ANCHOR_LOCAL,
        distance: round(magnitude(subtract(craneAnchorWorld, ringAnchorWorld))),
        chainLength: round(state.spoolLength),
      },
      load: {
        massKg: round(RING_MASS_KG),
        weightN: round(weightN),
        volumeM3: RING_VOLUME_M3,
        material: GEOMETRY.ringMaterial,
        materialDensityKgM3: GEOMETRY.ringMaterialDensityKgM3,
        assumption: true,
      },
      metrics: {
        maxManifoldContacts: state.maxManifoldContacts,
        maxContactForceN: round(state.maxContactForceN),
        maxSupportRatio: round(state.maxSupportRatio),
        maxTensionN: round(state.maxMeasuredTensionN),
        supportDuration: round(state.supportDuration),
        currentSupportDuration: round(state.currentSupportDuration),
        activeManifoldContacts: state.contactActive ? state.contactSamples.at(-1)?.numContacts || 0 : 0,
      },
      geometry: {
        ...GEOMETRY,
        ringContactShape,
        hookContactShape,
        contactSolver: capsuleContact ? 'capsule-sequential-impulse' : analyticContact ? 'analytic-sweep-impulse' : 'rapier-manifold',
        ringInnerRadius: GEOMETRY.ringOuterRadius - GEOMETRY.ringTubeRadius * 2,
        ringPlane: 'local-xy',
        hookPlane: 'world-yz',
        hookProfile: HOOK_PROFILE,
        aperturePath,
      },
      aperture: apertureNow(ringPose),
      platform: platformEnabled ? inspectPlatform() : null,
      stage: an2 ? 'an2' : 'an1',
      prize: inspectPrize(),
      audit: {
        byType: platformEnabled ? Object.fromEntries(Object.entries(state.platformAuditByType).map(([type, depth]) => [type, round(depth, 6)])) : null,
        auditedPairs: state.audit.auditedPairs,
        maxDepth: round(state.audit.maxDepth),
        currentMaxDepth: round(state.audit.currentMaxDepth),
        currentMinimumSeparation: Number.isFinite(state.audit.currentMinimumSeparation)
          ? round(state.audit.currentMinimumSeparation)
          : null,
        forbiddenPairs: state.audit.forbiddenPairs,
        recordedPairs: state.audit.records.length,
        omittedRecords: state.audit.omittedRecords,
        violationDuration: round(state.audit.violationDuration),
        status: state.audit.status,
        nonFiniteValues: state.nonFiniteValues,
      },
    };
  }

  function inspectPlatform() {
    const pose = poseFromPlatform();
    const mass = platformGeometry.mass;
    const last = state.platformSamples.at(-1);
    return {
      massKg: mass.massKg,
      weightN: mass.weightN,
      plateMassKg: PLATFORM.plateMassKg,
      hookMassKg: PLATFORM.hookMassKg,
      inertiaKgM2: mass.inertia,
      centerOfMassRest: mass.com,
      bodyType: platform.isDynamic() ? 'dynamic' : 'other',
      canSleep: false,
      sleeping: platform.isSleeping(),
      position: pose.translation,
      rotation: pose.rotation,
      hookCount: 3,
      hookLiftM: last ? last.hookLiftM : [0, 0, 0],
      vertexLiftM: last ? last.vertexLiftM : [0, 0, 0],
      liftM: last ? last.liftM : 0,
      comLiftM: last ? last.comLiftM : 0,
      offsetM: last ? last.offsetM : 0,
      tiltDeg: last ? last.tiltDeg : 0,
      linearSpeedMps: magnitude(platform.linvel()),
      angularSpeedRadps: magnitude(platform.angvel()),
      maxPointSpeedMps: last ? last.maxPointSpeedMps : 0,
      shelfContacts: last ? last.shelfContacts : 0,
      shelfVerticalForceN: last ? last.shelfVerticalForceN : 0,
      shelfSupportRatio: last ? last.shelfVerticalForceN / mass.weightN : 0,
      ringHookForceN: last ? last.ringHookForceN : 0,
      hookForceN: last ? last.hookForceN : [0, 0, 0],
      onShelf: last ? last.shelfContacts >= 3 && Math.max(...last.vertexLiftM) < 0.0005 : false,
      liftSignal: {
        thresholdM: PLATFORM.liftSignalHeightM,
        holdRequiredS: PLATFORM.liftSignalHoldS,
        definition: 'フックの根元(台の上面)が、棚に乗っている時より3cm以上高い状態が1秒続いたら合図。物は止めない',
        holdS: round(state.lift.holdS),
        success: state.lift.success,
        successAtS: state.lift.successAtS,
        successHook: state.lift.successHook,
        maxLiftM: state.lift.maxLiftM,
        maxComLiftM: state.lift.maxComLiftM,
        returns: state.lift.returns.map((item) => ({ ...item })),
      },
      events: state.platformEvents.map((event) => ({ ...event })),
    };
  }

  function evidence() {
    return {
      platformSamples: state.platformSamples.map((sample) => ({ ...sample })),
      contactSamples: state.contactSamples.map((sample) => ({ ...sample })),
      ropeSamples: state.ropeSamples.map((sample) => ({ ...sample })),
      forceSamples: state.forceSamples.map((sample) => ({ ...sample })),
      energySamples: state.energySamples.map((sample) => ({ ...sample })),
      trace: state.trace.map((sample) => ({ ...sample })),
      auditRecords: state.audit.records.map((record) => ({ ...record })),
    };
  }

  function debugGeometry() {
    const describe = (collider, id) => ({
      id,
      handle: collider.handle,
      translation: vector(collider.translationWrtParent()),
      rotation: { ...collider.rotationWrtParent() },
      halfLength: collider.halfHeight(),
      radius: collider.radius(),
    });
    return {
      ring: ringColliders.map((collider, index) => describe(collider, ringColliderIds[index])),
      hook: hookColliders.map((collider, index) => describe(collider, hookColliderIds[index])),
    };
  }

  function dispose() { world.free(); }

  function renderPlatformPose() {
    if (!platformEnabled) return null;
    return interpolatePose(state.previousPlatformPose, state.currentPlatformPose, clamp(state.accumulator / physicsDt, 0, 1));
  }

  function renderPose() {
    return interpolatePose(state.previousPose, state.currentPose, clamp(state.accumulator / physicsDt, 0, 1));
  }

  function renderPrizePose() {
    if (!prize) return null;
    return interpolatePose(prize.previousPose, prize.currentPose, clamp(state.accumulator / physicsDt, 0, 1));
  }

  return {
    advanceFrame, debugGeometry, dispose, evidence, inspect, renderPose, renderPlatformPose, renderPrizePose, scheduleInput, setControl, world,
    platformGeometry,
    bodies: { anchor, ring, hook, platform, prize: prize ? prize.body : null },
  };
}

export async function replayInput(mechanism, events, { renderHz = 120, renderDeltas = null, seconds = 5 } = {}) {
  mechanism.scheduleInput(events);
  const frameDelta = 1 / renderHz;
  const targetSteps = Math.round(seconds / mechanism.inspect().fixedDt);
  let frame = 0;
  while (mechanism.inspect({ light: true }).physicsSteps < targetSteps) {
    mechanism.advanceFrame(renderDeltas ? renderDeltas[frame++ % renderDeltas.length] : frameDelta);
  }
  const final = { ...mechanism.inspect(), ...mechanism.evidence() };
  const digest = JSON.stringify({
    outcome: final.outcome,
    contacts: final.contacts,
    position: final.ring.position,
    rotation: final.ring.rotation,
  });
  return { ...final, digest };
}

export async function runPenetrationFixture() {
  const first = [{ id: 'fixture-ring', a: { x: 0, y: 0, z: 0 }, b: { x: 0, y: 1, z: 0 }, radius: 0.1 }];
  const second = [{ id: 'fixture-hook', a: { x: 0.15, y: 0, z: 0 }, b: { x: 0.15, y: 1, z: 0 }, radius: 0.1 }];
  const audit = auditCapsuleSets(first, second, 0, GEOMETRY.penetrationTolerance);
  return { ...audit, outcome: audit.records.length ? 'physical-anomaly' : 'ok', trialPass: audit.records.length === 0, pairs: audit.records };
}

