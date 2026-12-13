// 第15回: 三角の台(フック3本つき)を「重さのある動く物」として解く。
//
// 物体は2つ(リング・台)。相手は 棚の上面・角の受け金具(壁と、上がりすぎ止めのひさし)・筐体の床(どれも固定)。
// 接触は全部、逐次インパルス法で一緒に解く。出すのは「押す向きの力(λn>=0)」と「クーロン摩擦(|λt|<=μλn)」だけ。
// 速さの代入・位置の書き換え・吸着・見えない固定・合図で止める処理は無い。
// 重力は m*g*dt の力積として同じ場所で渡す(第13回・第14回のリングと同じやり方)。
import {
  CANE,
  GEOMETRY,
  HOOK_POINTS,
  PLATFORM,
  fixtureSolids,
  flangeDistance,
  platePrismDistance,
  platformEdgeNormals,
  platformHookBases,
  platformHookCapsules,
  platformTriangle,
  prismDistance,
  ringSegments,
  rotateAboutPlatformCenter,
  rotateVector,
  segmentFlatTipClosest,
} from './shapes.js';

const add = (a, b) => ({ x: a.x + b.x, y: a.y + b.y, z: a.z + b.z });
const subtract = (a, b) => ({ x: a.x - b.x, y: a.y - b.y, z: a.z - b.z });
const scale = (a, s) => ({ x: a.x * s, y: a.y * s, z: a.z * s });
const dot = (a, b) => a.x * b.x + a.y * b.y + a.z * b.z;
const cross = (a, b) => ({ x: a.y * b.z - a.z * b.y, y: a.z * b.x - a.x * b.z, z: a.x * b.y - a.y * b.x });
const magnitude = (a) => Math.hypot(a.x, a.y, a.z);
const clamp = (value, low, high) => Math.max(low, Math.min(high, value));
const conjugate = (q) => ({ x: -q.x, y: -q.y, z: -q.z, w: q.w });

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

// 直し2: リングの管の1区間(線分)と、フックの1区間の、一番近い所。
// ふつうの区間はカプセル(線分どうしの最近点)。先の区間(flatEnd)は b の側が平らな切り口なので、
// 最近点が切り口の近く(端から edge 以内)に来た時だけ、平らな切り口の形で測り直す。
// それ以外(棒の横に当たる時)は、直し1までと全く同じ計算。
// 戻り値: { distance: 管の中心線から棒の表面までの距離 - 0 ではなく「中心どうしの距離に相当する値」, normal, hookSurface }
export function ringHookClosest(ringA, ringB, a, b, hookCapsule) {
  const closest = closestSegmentPoints(ringA, ringB, a, b);
  if (hookCapsule.flatEnd) {
    const axis = subtract(b, a);
    const length = magnitude(axis);
    const along = dot(subtract(closest.second, a), axis) / length;
    if (along > length - CANE.tipEdgeRadius - 1e-9) {
      const tip = segmentFlatTipClosest(ringA, ringB, a, b, hookCapsule.radius, CANE.tipEdgeRadius);
      // surfaceGap: 管の中心線から棒の表面まで。normal: 棒の表面から管へ。
      return { surfaceGap: tip.distance, normal: tip.normal, ringPoint: tip.point, flat: true, feature: tip.feature };
    }
  }
  if (closest.distance < 1e-9) return null;
  return {
    surfaceGap: closest.distance - hookCapsule.radius,
    normal: scale(subtract(closest.first, closest.second), 1 / closest.distance),
    ringPoint: closest.first,
    flat: false,
  };
}

// 台の質量・重心・慣性(台の座標)。板は一様な正三角形、フックは中心線に沿って一様とみなす。
export function platformMassProperties() {
  const parts = [];
  // 板: 重心は台の中心、厚さの真ん中。
  const plateCenter = { x: PLATFORM.center.x, y: -PLATFORM.thickness / 2, z: PLATFORM.center.z };
  const side = PLATFORM.sideLength;
  // フック: 中心線の各区間の中点に、長さに比例した質点を置く。
  const hookPointMasses = [];
  let hookLength = 0;
  for (let index = 1; index < HOOK_POINTS.length; index += 1) {
    const a = HOOK_POINTS[index - 1];
    const b = HOOK_POINTS[index];
    const length = magnitude(subtract(b, a));
    hookLength += length;
    hookPointMasses.push({ point: scale(add(a, b), 0.5), length });
  }
  for (let hookIndex = 0; hookIndex < 3; hookIndex += 1) {
    for (const item of hookPointMasses) {
      parts.push({
        point: rotateAboutPlatformCenter(item.point, hookIndex),
        mass: PLATFORM.hookMassKg * item.length / hookLength,
      });
    }
  }
  const massKg = PLATFORM.plateMassKg + 3 * PLATFORM.hookMassKg;
  let com = scale(plateCenter, PLATFORM.plateMassKg);
  for (const part of parts) com = add(com, scale(part.point, part.mass));
  com = scale(com, 1 / massKg);
  // 3回対称なので主軸は鉛直(y)と水平。水平まわりは x と z で等しい。
  const plateVertical = PLATFORM.plateMassKg * side * side / 12;
  const plateHorizontal = PLATFORM.plateMassKg * (side * side / 24 + PLATFORM.thickness ** 2 / 12);
  let vertical = plateVertical;
  let horizontalX = plateHorizontal + PLATFORM.plateMassKg * (plateCenter.y - com.y) ** 2;
  let horizontalZ = horizontalX;
  for (const part of parts) {
    const r = subtract(part.point, com);
    vertical += part.mass * (r.x * r.x + r.z * r.z);
    horizontalX += part.mass * (r.y * r.y + r.z * r.z);
    horizontalZ += part.mass * (r.y * r.y + r.x * r.x);
  }
  const horizontal = (horizontalX + horizontalZ) / 2;
  return {
    massKg,
    weightN: massKg * 9.81,
    com,
    inertia: { x: horizontal, y: vertical, z: horizontal },
    asymmetry: Math.abs(horizontalX - horizontalZ),
  };
}

// 案2: lips=false で、上がりすぎ止め(ひさし)を付けない。既定(案1)は付ける。
export function createPlatformGeometry({ lips = true } = {}) {
  const mass = platformMassProperties();
  const toBody = (point) => subtract(point, mass.com);
  const hookCapsules = platformHookCapsules().map((capsule) => ({
    id: capsule.id, hookIndex: capsule.hookIndex, a: toBody(capsule.a), b: toBody(capsule.b), radius: capsule.radius,
    flatEnd: Boolean(capsule.flatEnd),
  }));
  const hookBounds = [0, 1, 2].map((hookIndex) => {
    const own = hookCapsules.filter((capsule) => capsule.hookIndex === hookIndex);
    let center = { x: 0, y: 0, z: 0 };
    for (const capsule of own) center = add(center, scale(add(capsule.a, capsule.b), 0.5));
    center = scale(center, 1 / own.length);
    let radius = 0;
    for (const capsule of own) {
      radius = Math.max(radius, magnitude(subtract(capsule.a, center)), magnitude(subtract(capsule.b, center)));
    }
    return { center, radius: radius + GEOMETRY.hookRadius };
  });
  const hookCenterlines = [0, 1, 2].map((hookIndex) => HOOK_POINTS.map((point) => toBody(rotateAboutPlatformCenter(point, hookIndex))));
  const hookBasesPlate = platformHookBases();
  const triangle = platformTriangle();
  const edgeNormals = platformEdgeNormals();
  const bottomVertices = triangle.map((vertex) => ({ x: vertex.x, y: -PLATFORM.thickness, z: vertex.z }));
  const topVertices = triangle.map((vertex) => ({ x: vertex.x, y: 0, z: vertex.z }));
  // 棚(枠)の上面の外周: 角3点と辺の真ん中3点(世界に固定)。台の下面が、この点に乗る。
  const shelfTriangle = platformTriangle(PLATFORM.vertexRadius - 2 * PLATFORM.shelfInset)
    .map((vertex) => ({ x: vertex.x, y: PLATFORM.shelfTopY, z: vertex.z }));
  const shelfPoints = [];
  for (let index = 0; index < 3; index += 1) {
    shelfPoints.push({ id: `shelf-corner-${PLATFORM.hookNames[index]}`, point: shelfTriangle[index] });
    const next = shelfTriangle[(index + 1) % 3];
    shelfPoints.push({
      id: `shelf-mid-${PLATFORM.hookNames[index]}${PLATFORM.hookNames[(index + 1) % 3]}`,
      point: scale(add(shelfTriangle[index], next), 0.5),
    });
  }
  // 角の受け金具: 頂点 k の両隣の辺(辺 e は頂点 e の向かい)の外に立つ低い壁。
  const brackets = [];
  for (let vertexIndex = 0; vertexIndex < 3; vertexIndex += 1) {
    for (let edgeIndex = 0; edgeIndex < 3; edgeIndex += 1) {
      if (edgeIndex === vertexIndex) continue;
      // 壁に当たるのは、台の角の下の点と上の点(台が傾くと上の角が外へ出るため、両方見る)。
      for (const level of ['bottom', 'top']) {
        brackets.push({
          id: `bracket-${PLATFORM.hookNames[vertexIndex]}-edge${PLATFORM.hookNames[edgeIndex]}-${level}`,
          vertexIndex,
          level,
          normal: edgeNormals[edgeIndex],
          restVertex: (level === 'bottom' ? bottomVertices : topVertices)[vertexIndex],
        });
      }
    }
  }
  return {
    mass,
    toBody,
    fixtures: fixtureSolids({ lips }),
    lipEnabled: lips,
    hookCapsules,
    hookBounds,
    hookCenterlines,
    hookBasesBody: hookBasesPlate.map(toBody),
    hookBasesPlate,
    bottomVerticesBody: bottomVertices.map(toBody),
    topVerticesBody: topVertices.map(toBody),
    bottomVerticesRest: bottomVertices,
    shelfPoints,
    brackets,
    triangle,
  };
}

// 世界の点 → 台の座標(台が動いた分を戻す)。
export function worldToPlate(point, pose, com) {
  return add(com, rotateVector(subtract(point, pose.translation), conjugate(pose.rotation)));
}
export function bodyToWorld(point, pose) {
  return add(pose.translation, rotateVector(point, pose.rotation));
}

// リングの形(世界)から、台・座金・床との接触に使う球(管の半径)を作る。1カプセルにつき端点と中点。
function ringSpheres(ringCapsules, perCapsule) {
  const spheres = [];
  for (let index = 0; index < ringCapsules.length; index += 1) {
    const capsule = ringCapsules[index];
    for (let step = 0; step < perCapsule; step += 1) {
      const amount = step / perCapsule;
      spheres.push({
        ringIndex: index,
        center: add(capsule.a, scale(subtract(capsule.b, capsule.a), amount)),
      });
    }
  }
  return spheres;
}

// 台の角(上面の頂点)が、上がりすぎ止めのひさしの下にあるか。ひさしは、両脇の壁の内面から lipDepth だけ内へ張り出す。
function underLip(geometry, vertexIndex, vertex) {
  for (const bracket of geometry.brackets) {
    if (bracket.vertexIndex !== vertexIndex || bracket.level !== 'top') continue;
    const fromWall = PLATFORM.bracketGap - dot(subtract(vertex, bracket.restVertex), bracket.normal);
    if (fromWall > PLATFORM.lipDepth) return false;
  }
  return true;
}

// 形だけから、めり込みの深さを測る(解いた結果とは独立の検査)。
// 戻り値: 種類ごとの最大の深さと、許容(0.75mm)を超えた組の記録。
export function auditPlatformPose(geometry, ringCapsules, ringCenter, platformPose, at, tolerance = GEOMETRY.penetrationTolerance) {
  const records = [];
  const byType = {
    'ring-hook': 0, 'ring-plate': 0, 'ring-flange': 0, 'ring-floor': 0,
    'ring-bracket': 0, 'ring-lip': 0, 'ring-frame': 0, 'ring-leg': 0,
    'plate-shelf': 0, 'plate-bracket': 0, 'plate-lip': 0, 'plate-floor': 0,
  };
  let auditedPairs = 0;
  let minimumHookSeparation = Infinity;
  const note = (type, targetA, targetB, depth) => {
    auditedPairs += 1;
    if (depth > byType[type]) byType[type] = depth;
    if (depth > tolerance) records.push({ type, targetA, targetB, depth, at, source: 'independent-geometry' });
  };
  // リング × フック3本(カプセル同士)
  for (let hookIndex = 0; hookIndex < 3; hookIndex += 1) {
    const bound = geometry.hookBounds[hookIndex];
    const boundCenter = bodyToWorld(bound.center, platformPose);
    const gap = magnitude(subtract(ringCenter, boundCenter)) - bound.radius - GEOMETRY.ringOuterRadius;
    if (gap > 0.02) { minimumHookSeparation = Math.min(minimumHookSeparation, gap); continue; }
    for (const hookCapsule of geometry.hookCapsules) {
      if (hookCapsule.hookIndex !== hookIndex) continue;
      const a = bodyToWorld(hookCapsule.a, platformPose);
      const b = bodyToWorld(hookCapsule.b, platformPose);
      for (const ringCapsule of ringCapsules) {
        const near = hookCapsule.flatEnd ? ringHookClosest(ringCapsule.a, ringCapsule.b, a, b, hookCapsule) : null;
        const separation = near
          ? near.surfaceGap - GEOMETRY.ringTubeRadius
          : closestSegmentPoints(ringCapsule.a, ringCapsule.b, a, b).distance - GEOMETRY.ringTubeRadius - hookCapsule.radius;
        minimumHookSeparation = Math.min(minimumHookSeparation, separation);
        note('ring-hook', ringCapsule.id, hookCapsule.id, Math.max(0, -separation));
      }
    }
  }
  // リング × 台の板・座金・床(リングの管の中心線を細かく刻んだ球)
  const spheres = ringSpheres(ringCapsules, 4);
  for (const sphere of spheres) {
    const local = worldToPlate(sphere.center, platformPose, geometry.mass.com);
    if (local.y - GEOMETRY.ringTubeRadius < CANE.flangeHeight + 0.01 && local.y > -PLATFORM.thickness - 0.03) {
      const plate = platePrismDistance(local);
      note('ring-plate', `ring-${sphere.ringIndex}`, 'plate', Math.max(0, GEOMETRY.ringTubeRadius - plate.distance));
      for (let hookIndex = 0; hookIndex < 3; hookIndex += 1) {
        const flange = flangeDistance(local, geometry.hookBasesPlate[hookIndex]);
        if (Number.isFinite(flange.distance)) {
          note('ring-flange', `ring-${sphere.ringIndex}`, `flange-${PLATFORM.hookNames[hookIndex]}`,
            Math.max(0, GEOMETRY.ringTubeRadius - flange.distance));
        }
      }
    }
    note('ring-floor', `ring-${sphere.ringIndex}`, 'floor', Math.max(0, PLATFORM.floorY + GEOMETRY.ringTubeRadius - sphere.center.y));
  }
  // リング × 動かない見える金具(受け金具の壁・上がりすぎ止め・棚の枠・脚)。直し1で追加。
  // 管の中心線を細かく刻んだ球(半径=管の半径)と、有限の柱との距離。近くに無い金具も「調べた組」に数える。
  for (const solid of geometry.fixtures) {
    const type = `ring-${solid.kind}`;
    const reach = magnitude(subtract(ringCenter, solid.boundCenter)) - solid.boundRadius - GEOMETRY.ringOuterRadius;
    if (reach > 0.005) { auditedPairs += 1; continue; }
    let deepest = 0;
    let deepestRing = null;
    for (const sphere of spheres) {
      const depth = GEOMETRY.ringTubeRadius - prismDistance(solid, sphere.center).distance;
      if (depth > deepest) { deepest = depth; deepestRing = sphere.ringIndex; }
    }
    note(type, `ring-${deepestRing}`, solid.id, deepest);
  }
  // 台 × 棚
  for (const shelf of geometry.shelfPoints) {
    const local = worldToPlate(shelf.point, platformPose, geometry.mass.com);
    const plate = platePrismDistance(local);
    note('plate-shelf', 'plate', shelf.id, Math.max(0, -plate.distance));
  }
  // 台 × 角の受け金具
  for (const bracket of geometry.brackets) {
    const vertex = bodyToWorld((bracket.level === 'bottom' ? geometry.bottomVerticesBody : geometry.topVerticesBody)[bracket.vertexIndex], platformPose);
    if (vertex.y > PLATFORM.bracketTopY || vertex.y < PLATFORM.bracketBottomY) { auditedPairs += 1; continue; }
    // 壁の高さの範囲にいる角が、壁の面より外にあれば、その分は全部「めり込み」として数える(上限なし)。
    const beyond = dot(subtract(vertex, bracket.restVertex), bracket.normal) - PLATFORM.bracketGap;
    note('plate-bracket', 'plate', bracket.id, Math.max(0, beyond));
  }
  // 台 × 上がりすぎ止め(ひさし)
  for (let index = 0; index < (geometry.lipEnabled ? 3 : 0); index += 1) {
    const vertex = bodyToWorld(geometry.topVerticesBody[index], platformPose);
    if (!underLip(geometry, index, vertex)) { auditedPairs += 1; continue; }
    note('plate-lip', 'plate', `lip-${PLATFORM.hookNames[index]}`, Math.max(0, vertex.y - PLATFORM.lipY));
  }
  // 台 × 床
  for (const set of [geometry.bottomVerticesBody, geometry.topVerticesBody]) {
    for (let index = 0; index < 3; index += 1) {
      const vertex = bodyToWorld(set[index], platformPose);
      note('plate-floor', `plate-vertex-${index}`, 'floor', Math.max(0, PLATFORM.floorY - vertex.y));
    }
  }
  let maxDepth = 0;
  for (const value of Object.values(byType)) maxDepth = Math.max(maxDepth, value);
  return { source: 'independent-geometry', auditedPairs, maxDepth, byType, minimumSeparation: minimumHookSeparation, records };
}

// ringFixtureContacts: false は「試験に歯があること」を確かめる時だけ使う(金具の当たり判定を外すと、試験がめり込みを見つけること)。既定は true。
export function createPlatformSolver({ geometry, physicsDt, ringMassKg, ringInertia, constants, ringFixtureContacts = true }) {
  const {
    friction, restitution, restitutionThreshold, margin: baseMargin, slop, baumgarte, maxCorrection, iterations, gravity,
  } = constants;
  const ringSegmentList = ringSegments();
  const platformMass = geometry.mass;

  // bodies: 0 = リング, 1 = 台。相手が固定物のときは -1。
  function solve({ ringPose, ringLinear, ringAngular, platformPose, platformLinear, platformAngular }) {
    const bodies = [
      {
        pose: ringPose, invMass: 1 / ringMassKg,
        invInertia: { x: 1 / ringInertia.x, y: 1 / ringInertia.y, z: 1 / ringInertia.z },
        linear: { x: ringLinear.x, y: ringLinear.y - gravity * physicsDt, z: ringLinear.z },
        angular: { ...ringAngular },
      },
      {
        pose: platformPose, invMass: 1 / platformMass.massKg,
        invInertia: { x: 1 / platformMass.inertia.x, y: 1 / platformMass.inertia.y, z: 1 / platformMass.inertia.z },
        linear: { x: platformLinear.x, y: platformLinear.y - gravity * physicsDt, z: platformLinear.z },
        angular: { ...platformAngular },
      },
    ];
    for (const body of bodies) {
      const inverse = conjugate(body.pose.rotation);
      body.inverseInertiaTimes = (value) => {
        const local = rotateVector(value, inverse);
        return rotateVector(
          { x: local.x * body.invInertia.x, y: local.y * body.invInertia.y, z: local.z * body.invInertia.z },
          body.pose.rotation,
        );
      };
    }
    const ringSpeedBound = (magnitude(bodies[0].linear) + magnitude(ringAngular) * GEOMETRY.ringOuterRadius
      + magnitude(bodies[1].linear) + magnitude(platformAngular) * 0.35) * physicsDt;
    const margin = Math.max(baseMargin, ringSpeedBound * 1.5);
    const platformSpeedBound = (magnitude(bodies[1].linear) + magnitude(platformAngular) * 0.35) * physicsDt;
    const platformMargin = Math.max(baseMargin, platformSpeedBound * 1.5);
    const contacts = [];
    const push = (type, a, b, normal, point, separation, ids, contactFriction = friction) => {
      const basis = tangentBasis(normal);
      contacts.push({
        type, a, b, normal, point, separation, ids, friction: contactFriction,
        tangentFirst: basis.first, tangentSecond: basis.second,
        normalImpulse: 0, tangentFirstImpulse: 0, tangentSecondImpulse: 0,
      });
    };

    // --- リング × フック3本 ---
    const ringCapsules = ringSegmentList.map((segment) => {
      const axis = rotateVector(rotateVector({ x: 0, y: segment.halfLength, z: 0 }, segment.rotation), ringPose.rotation);
      const middle = add(ringPose.translation, rotateVector({ x: segment.x, y: segment.y, z: segment.z }, ringPose.rotation));
      return { id: segment.id, a: subtract(middle, axis), b: add(middle, axis), middle, half: segment.halfLength };
    });
    const combinedRadius = GEOMETRY.ringTubeRadius + GEOMETRY.hookRadius;
    for (let hookIndex = 0; hookIndex < 3; hookIndex += 1) {
      const bound = geometry.hookBounds[hookIndex];
      const boundCenter = bodyToWorld(bound.center, platformPose);
      if (magnitude(subtract(ringPose.translation, boundCenter)) > bound.radius + GEOMETRY.ringOuterRadius + margin) continue;
      for (let capsuleIndex = 0; capsuleIndex < geometry.hookCapsules.length; capsuleIndex += 1) {
        const hookCapsule = geometry.hookCapsules[capsuleIndex];
        if (hookCapsule.hookIndex !== hookIndex) continue;
        const a = bodyToWorld(hookCapsule.a, platformPose);
        const b = bodyToWorld(hookCapsule.b, platformPose);
        const hookMiddle = scale(add(a, b), 0.5);
        const hookHalf = magnitude(subtract(b, a)) / 2;
        for (let ringIndex = 0; ringIndex < ringCapsules.length; ringIndex += 1) {
          const ringCapsule = ringCapsules[ringIndex];
          if (magnitude(subtract(ringCapsule.middle, hookMiddle)) > ringCapsule.half + hookHalf + combinedRadius + margin) continue;
          if (hookCapsule.flatEnd) {
            // 直し2: 先の区間。切り口の近くは平らな切り口の形で当てる。棒の横は下の式と同じ値になる。
            const near = ringHookClosest(ringCapsule.a, ringCapsule.b, a, b, hookCapsule);
            if (!near) continue;
            if (near.flat) {
              const separation = near.surfaceGap - GEOMETRY.ringTubeRadius;
              if (separation > margin) continue;
              const point = subtract(near.ringPoint, scale(near.normal, GEOMETRY.ringTubeRadius + separation / 2));
              push('ring-hook', 0, 1, near.normal, point, separation, { ringIndex, hookIndex, hookId: hookCapsule.id, tipFeature: near.feature });
              continue;
            }
          }
          const closest = closestSegmentPoints(ringCapsule.a, ringCapsule.b, a, b);
          const separation = closest.distance - combinedRadius;
          if (separation > margin || closest.distance < 1e-9) continue;
          const normal = scale(subtract(closest.first, closest.second), 1 / closest.distance);
          const point = add(closest.second, scale(normal, GEOMETRY.hookRadius + separation / 2));
          push('ring-hook', 0, 1, normal, point, separation, { ringIndex, hookIndex, hookId: hookCapsule.id });
        }
      }
    }

    // --- リング × 台の板・座金、リング × 床 ---
    const ringLocalCenter = worldToPlate(ringPose.translation, platformPose, platformMass.com);
    const nearPlate = ringLocalCenter.y - GEOMETRY.ringOuterRadius < CANE.flangeHeight + margin
      && ringLocalCenter.y + GEOMETRY.ringOuterRadius > -PLATFORM.thickness - margin;
    const nearFloor = ringPose.translation.y - GEOMETRY.ringOuterRadius < PLATFORM.floorY + margin;
    if (nearPlate || nearFloor) {
      for (const sphere of ringSpheres(ringCapsules, 2)) {
        if (nearPlate) {
          const local = worldToPlate(sphere.center, platformPose, platformMass.com);
          const candidates = [{ ...platePrismDistance(local), target: 'plate', type: 'ring-plate' }];
          for (let hookIndex = 0; hookIndex < 3; hookIndex += 1) {
            const flange = flangeDistance(local, geometry.hookBasesPlate[hookIndex]);
            if (Number.isFinite(flange.distance)) {
              candidates.push({ ...flange, target: `flange-${PLATFORM.hookNames[hookIndex]}`, type: 'ring-flange' });
            }
          }
          for (const candidate of candidates) {
            const separation = candidate.distance - GEOMETRY.ringTubeRadius;
            if (separation > margin) continue;
            const normal = rotateVector(candidate.normal, platformPose.rotation);
            const point = subtract(sphere.center, scale(normal, GEOMETRY.ringTubeRadius + separation / 2));
            push(candidate.type, 0, 1, normal, point, separation, { ringIndex: sphere.ringIndex, target: candidate.target });
          }
        }
        if (nearFloor) {
          const separation = sphere.center.y - GEOMETRY.ringTubeRadius - PLATFORM.floorY;
          if (separation <= margin) {
            push('ring-floor', 0, -1, { x: 0, y: 1, z: 0 },
              { x: sphere.center.x, y: PLATFORM.floorY + separation / 2, z: sphere.center.z }, separation,
              { ringIndex: sphere.ringIndex, target: 'floor' });
          }
        }
      }
    }

    // --- リング × 動かない見える金具(受け金具の壁・上がりすぎ止め・棚の枠・脚)。直し1で追加 ---
    // 画面に描く形(shapes.js の fixtureSolids)そのものに、押す力と摩擦だけで当てる。相手は固定物。
    let fixtureSpheres = null;
    for (const solid of ringFixtureContacts ? geometry.fixtures : []) {
      if (magnitude(subtract(ringPose.translation, solid.boundCenter)) > solid.boundRadius + GEOMETRY.ringOuterRadius + margin) continue;
      fixtureSpheres ??= ringSpheres(ringCapsules, 4);
      for (const sphere of fixtureSpheres) {
        const hit = prismDistance(solid, sphere.center);
        const separation = hit.distance - GEOMETRY.ringTubeRadius;
        if (separation > margin) continue;
        const point = subtract(sphere.center, scale(hit.normal, GEOMETRY.ringTubeRadius + separation / 2));
        push(`ring-${solid.kind}`, 0, -1, hit.normal, point, separation, { ringIndex: sphere.ringIndex, target: solid.id });
      }
    }

    // --- 台 × 棚(棚の点が台の下面に当たる) ---
    const platformUp = rotateVector({ x: 0, y: 1, z: 0 }, platformPose.rotation);
    for (const shelf of geometry.shelfPoints) {
      const local = worldToPlate(shelf.point, platformPose, platformMass.com);
      const plate = platePrismDistance(local);
      // 台の下面より下にある(=離れている)か、下面から少しだけ入っている時だけ。台の外・上にある時は当たらない。
      if (plate.feature !== 'bottom') continue;
      if (plate.distance > platformMargin) continue;
      push('plate-shelf', 1, -1, platformUp, shelf.point, plate.distance, { target: shelf.id });
    }
    // --- 台 × 角の受け金具(台の下の角が、低い壁に当たる) ---
    for (const bracket of geometry.brackets) {
      const vertex = bodyToWorld((bracket.level === 'bottom' ? geometry.bottomVerticesBody : geometry.topVerticesBody)[bracket.vertexIndex], platformPose);
      if (vertex.y > PLATFORM.bracketTopY || vertex.y < PLATFORM.bracketBottomY) continue;
      const separation = PLATFORM.bracketGap - dot(subtract(vertex, bracket.restVertex), bracket.normal);
      if (separation > platformMargin) continue;
      // 受け金具は「すべる案内」。摩擦は0(横から押し返すだけ)。摩擦でくさびのように噛み込むのを防ぐ。
      push('plate-bracket', 1, -1, scale(bracket.normal, -1), vertex, separation, { target: bracket.id }, PLATFORM.bracketFriction);
    }
    // --- 台 × 上がりすぎ止め(受け金具の上のひさし。台の角の上面が当たると、下へ押し返すだけ。摩擦0) ---
    for (let index = 0; index < (geometry.lipEnabled ? 3 : 0); index += 1) {
      const vertex = bodyToWorld(geometry.topVerticesBody[index], platformPose);
      const separation = PLATFORM.lipY - vertex.y;
      if (separation > platformMargin || !underLip(geometry, index, vertex)) continue;
      push('plate-lip', 1, -1, { x: 0, y: -1, z: 0 }, vertex, separation, { target: `lip-${PLATFORM.hookNames[index]}` }, 0);
    }
    // --- 台 × 床(台が棚から落ちた時だけ) ---
    if (platformPose.translation.y - 0.3 < PLATFORM.floorY + platformMargin) {
      for (const set of [geometry.bottomVerticesBody, geometry.topVerticesBody, geometry.hookCenterlines.map((line) => line.at(-1))]) {
        for (let index = 0; index < 3; index += 1) {
          const vertex = bodyToWorld(set[index], platformPose);
          const separation = vertex.y - PLATFORM.floorY;
          if (separation > platformMargin) continue;
          push('plate-floor', 1, -1, { x: 0, y: 1, z: 0 }, vertex, separation, { target: 'floor' });
        }
      }
    }

    // --- 逐次インパルス ---
    const pointVelocity = (bodyIndex, arm) => add(bodies[bodyIndex].linear, cross(bodies[bodyIndex].angular, arm));
    const relativeVelocity = (contact) => {
      const first = pointVelocity(contact.a, contact.armA);
      return contact.b < 0 ? first : subtract(first, pointVelocity(contact.b, contact.armB));
    };
    const prepare = (contact, direction) => {
      const bodyA = bodies[contact.a];
      const responseA = bodyA.inverseInertiaTimes(cross(contact.armA, direction));
      let inverse = bodyA.invMass + dot(cross(contact.armA, direction), responseA);
      let responseB = null;
      if (contact.b >= 0) {
        const bodyB = bodies[contact.b];
        responseB = bodyB.inverseInertiaTimes(cross(contact.armB, direction));
        inverse += bodyB.invMass + dot(cross(contact.armB, direction), responseB);
      }
      return { responseA, responseB, effectiveMass: 1 / inverse };
    };
    for (const contact of contacts) {
      contact.armA = subtract(contact.point, bodies[contact.a].pose.translation);
      if (contact.b >= 0) contact.armB = subtract(contact.point, bodies[contact.b].pose.translation);
      contact.normalRow = prepare(contact, contact.normal);
      contact.tangentFirstRow = prepare(contact, contact.tangentFirst);
      contact.tangentSecondRow = prepare(contact, contact.tangentSecond);
      const approachSpeed = dot(relativeVelocity(contact), contact.normal);
      if (contact.separation > 0) {
        contact.targetNormalSpeed = -contact.separation / physicsDt;
      } else {
        const excess = Math.max(0, -contact.separation - slop);
        contact.targetNormalSpeed = Math.min(maxCorrection, baumgarte * excess / physicsDt);
        if (approachSpeed < -restitutionThreshold) {
          contact.targetNormalSpeed = Math.max(contact.targetNormalSpeed, -restitution * approachSpeed);
        }
      }
    }
    const applyRow = (contact, direction, row, impulse) => {
      const bodyA = bodies[contact.a];
      bodyA.linear = add(bodyA.linear, scale(direction, impulse * bodyA.invMass));
      bodyA.angular = add(bodyA.angular, scale(row.responseA, impulse));
      if (contact.b >= 0) {
        const bodyB = bodies[contact.b];
        bodyB.linear = subtract(bodyB.linear, scale(direction, impulse * bodyB.invMass));
        bodyB.angular = subtract(bodyB.angular, scale(row.responseB, impulse));
      }
    };
    for (let iteration = 0; iteration < iterations; iteration += 1) {
      for (const contact of contacts) {
        const normalSpeed = dot(relativeVelocity(contact), contact.normal);
        const wanted = contact.normalRow.effectiveMass * (contact.targetNormalSpeed - normalSpeed);
        const nextNormal = Math.max(0, contact.normalImpulse + wanted);
        applyRow(contact, contact.normal, contact.normalRow, nextNormal - contact.normalImpulse);
        contact.normalImpulse = nextNormal;

        const limit = contact.friction * contact.normalImpulse;
        const velocity = relativeVelocity(contact);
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

    // --- 合計の力積(重力を含む)。物体へは「力積」として渡す ---
    const totals = [
      { linear: { x: 0, y: -ringMassKg * gravity * physicsDt, z: 0 }, angular: { x: 0, y: 0, z: 0 } },
      { linear: { x: 0, y: -platformMass.massKg * gravity * physicsDt, z: 0 }, angular: { x: 0, y: 0, z: 0 } },
    ];
    const summary = {};
    for (const type of ['ring-hook', 'ring-plate', 'ring-flange', 'ring-floor', 'ring-bracket', 'ring-lip', 'ring-frame', 'ring-leg',
      'plate-shelf', 'plate-bracket', 'plate-lip', 'plate-floor']) {
      summary[type] = { numContacts: 0, forceN: 0, verticalForceN: 0, frictionForceN: 0, minDistance: Infinity, strongest: null };
    }
    const hookForceN = [0, 0, 0];
    const hookContacts = [0, 0, 0];
    for (const contact of contacts) {
      const impulse = add(
        scale(contact.normal, contact.normalImpulse),
        add(scale(contact.tangentFirst, contact.tangentFirstImpulse), scale(contact.tangentSecond, contact.tangentSecondImpulse)),
      );
      totals[contact.a].linear = add(totals[contact.a].linear, impulse);
      totals[contact.a].angular = add(totals[contact.a].angular, cross(contact.armA, impulse));
      if (contact.b >= 0) {
        totals[contact.b].linear = subtract(totals[contact.b].linear, impulse);
        totals[contact.b].angular = subtract(totals[contact.b].angular, cross(contact.armB, impulse));
      }
      if (contact.separation > constants.distanceTolerance) continue;
      const entry = summary[contact.type];
      const force = contact.normalImpulse / physicsDt;
      entry.numContacts += 1;
      entry.forceN += force;
      entry.verticalForceN += impulse.y / physicsDt;
      entry.frictionForceN += Math.hypot(contact.tangentFirstImpulse, contact.tangentSecondImpulse) / physicsDt;
      entry.minDistance = Math.min(entry.minDistance, contact.separation);
      if (!entry.strongest || force > entry.strongest.forceN) {
        entry.strongest = { ...contact.ids, point: contact.point, normal: contact.normal, forceN: force, distance: contact.separation };
      }
      if (contact.type === 'ring-hook') {
        hookForceN[contact.ids.hookIndex] += force;
        hookContacts[contact.ids.hookIndex] += 1;
      }
    }
    return { totals, summary, hookForceN, hookContacts, candidatePairs: contacts.length, ringCapsules };
  }

  return { solve };
}
