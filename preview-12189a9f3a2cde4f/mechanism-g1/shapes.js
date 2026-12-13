// 第14回: フックの形を「形状プロファイル」で切り替える。
//   r14-cane (既定) … 正解の写真と同じ向き。台の上に立つ柱が上で曲がり、先が下を向く(杖の持ち手の形)。
//   r13-j           … 第13回までのJ字フック(上から下がり、先が上を向く)。第13回までの試験を
//                      そのままの数値で再実行するためだけに残してある。画面の既定では使わない。
// 選び方: Node は環境変数 G1_HOOK_PROFILE、ブラウザは URL の ?hook=r13-j。
// 切り替わるのは形と配置の数字だけで、接触・綱・減衰などの物理の計算は共通。
function resolveHookProfileName() {
  if (typeof globalThis.__G1_HOOK_PROFILE__ === 'string') return globalThis.__G1_HOOK_PROFILE__;
  if (typeof process !== 'undefined' && process.env && process.env.G1_HOOK_PROFILE) return process.env.G1_HOOK_PROFILE;
  try {
    if (typeof location !== 'undefined' && location.search) {
      const requested = new URLSearchParams(location.search).get('hook');
      if (requested) return requested;
    }
  } catch { /* URLが読めない環境では既定を使う */ }
  return 'r15-tri';
}

function resolveTipEnd() {
  let requested = null;
  if (typeof process !== 'undefined' && process.env && process.env.G1_TIP_END) requested = process.env.G1_TIP_END;
  try {
    if (typeof location !== 'undefined' && location.search) requested = new URLSearchParams(location.search).get('tip') || requested;
  } catch { /* URLが読めない環境では既定を使う */ }
  return requested === 'flat' ? 'flat' : 'round';
}

// 第15回: 既定は r15-tri(三角の台の角に杖形フック3本。台は棚に乗った、重さのある動く物)。
//   r14-cane … 第14回の固定フック1本。第14回の数値を同じ計算で再実行するためだけに残してある。
export const HOOK_PROFILE = resolveHookProfileName();
if (HOOK_PROFILE !== 'r15-tri' && HOOK_PROFILE !== 'r14-cane' && HOOK_PROFILE !== 'r13-j') {
  throw new Error(`Unknown hook profile: ${HOOK_PROFILE}`);
}
const LEGACY_J = HOOK_PROFILE === 'r13-j';
const TRI = HOOK_PROFILE === 'r15-tri';

// 第14回の杖形フックの寸法(単位 m)。写真 05_実物_リングと3本フック.png を測って決めた。
// 座標: 台の上面が y=0、柱の中心が x=0,z=0、腕は +z へ伸びる。
const CANE_R14 = Object.freeze({
  rodRadius: 0.0105,          // 丸棒の半径(太さ21mm)
  postBottomY: 0.005,         // 柱の当たり判定の下端(台座の中)
  postTopY: 0.1145,           // 柱のまっすぐな部分の上端(ここから曲がる)
  bendRadius: 0.017,          // 曲がりの半径(丸棒の中心線で)
  bendAngleDeg: 110,          // 曲がる角度。90度を超えた20度ぶん、先が下を向く
  bendSegments: 11,           // 曲がりを10度ずつの短いカプセルで近似する
  tipStraightLength: 0.030,   // 曲がりの後のまっすぐな先の長さ(中心線)
  plateTopY: 0,               // 台(ガラス板)の上面
  flangeRadius: 0.0275,       // 台座(丸い座金)の半径(直径55mm)
  flangeHeight: 0.011,        // 台座の厚さ
});
// 第15回: 「きれいに、もう少し深く」。曲がりを大きな半径でなめらかにし(内側の半径=丸棒の半径)、
// 曲げ角を110度→120度にした(先は水平より30度下)。一番高い所は第14回と同じ142mm。
const CANE_R15 = Object.freeze({
  rodRadius: 0.0105,          // 丸棒の半径(太さ21mm)。第14回と同じ
  postBottomY: 0.005,
  postTopY: 0.1105,           // 142mm - 丸棒の半径10.5mm - 曲がりの半径21mm
  bendRadius: 0.021,          // 曲がりの半径(中心線)。第14回は17mm
  bendAngleDeg: 120,          // 第14回は110度。90度を超えた30度ぶん、先が下を向く
  bendSegments: 20,           // 6度ずつの短いカプセル(第14回は10度ずつ)
  tipStraightLength: 0.024,
  plateTopY: 0,
  flangeRadius: 0.0275,
  flangeHeight: 0.011,
  // 第15回 直し2: 先の端の形。既定は 'round'(直し1までと同じ。先の端は半径10.5mmの半球 = カプセルの端)。
  // 'flat' は「平らな切り口」(正解の写真05のフックは、丸棒を平らに切った端)。直し2で1回試した形。
  //   結果: 第15回の試験4件と直し1の試験1件が落ち、輪が先に乗ったまま台が上がる事も残った(試験記録に数字)。
  //   そのため既定にはしていない。同じ結果を出し直せるように、切り替えだけ残してある
  //   (Node は環境変数 G1_TIP_END=flat、ブラウザは URL の ?tip=flat)。
  // 切り口の角は、半径1mmの丸み(バリ取りの面取りを1mmと仮定。写真からは測れない)。
  tipEnd: resolveTipEnd(),
  tipEdgeRadius: 0.001,
});
export const CANE = TRI ? CANE_R15 : CANE_R14;

function canePoints() {
  const points = [
    { x: 0, y: CANE.postBottomY, z: 0 },
    { x: 0, y: CANE.postTopY, z: 0 },
  ];
  const bend = CANE.bendAngleDeg * Math.PI / 180;
  for (let index = 1; index <= CANE.bendSegments; index += 1) {
    const angle = bend * index / CANE.bendSegments;
    points.push({
      x: 0,
      y: CANE.postTopY + CANE.bendRadius * Math.sin(angle),
      z: CANE.bendRadius * (1 - Math.cos(angle)),
    });
  }
  const last = points.at(-1);
  points.push({
    x: 0,
    y: last.y + CANE.tipStraightLength * Math.cos(bend),
    z: last.z + CANE.tipStraightLength * Math.sin(bend),
  });
  return points;
}
const CANE_POINTS = canePoints();
const CANE_TIP = CANE_POINTS.at(-1);

export const GEOMETRY = Object.freeze({
  unitSystem: 'SI',
  ringOuterRadius: 0.060,
  ringTubeRadius: 0.006,
  ringSegments: 48,
  ringMaterial: 'solid nylon reference model',
  ringMaterialDensityKgM3: 1150,
  hookRadius: LEGACY_J ? 0.005 : CANE.rodRadius,
  // r13-j: J字の開口。r14-cane: 先端の一番低い所と台の上面のすき間(リングが下から入れる高さ)。
  hookOpening: LEGACY_J ? 0.090 : CANE_TIP.y - CANE.rodRadius - CANE.plateTopY,
  hookSegments: LEGACY_J ? 23 : CANE_POINTS.length - 1,
  chainLengthMin: 0.150,
  chainLengthMax: 0.420,
  penetrationTolerance: 0.00075,
  colliderApproximationError: 0.00012,
});

export const HOOK_CONTROL_POINTS = Object.freeze(LEGACY_J ? [
  Object.freeze({ x: 0.000, y: 0.304, z: 0.000 }),
  Object.freeze({ x: 0.000, y: 0.224, z: 0.000 }),
  Object.freeze({ x: 0.000, y: 0.182, z: 0.010 }),
  Object.freeze({ x: 0.000, y: 0.166, z: 0.032 }),
  Object.freeze({ x: 0.000, y: 0.158, z: 0.040 }),
  Object.freeze({ x: 0.000, y: 0.166, z: 0.048 }),
  Object.freeze({ x: 0.000, y: 0.172, z: 0.076 }),
  Object.freeze({ x: 0.000, y: 0.206, z: 0.088 }),
] : CANE_POINTS.map((point) => Object.freeze(point)));

// 配置(吊り元とリングの初期位置など)。形に合わせて決まる数字をここにまとめる。
export const LAYOUT = Object.freeze(LEGACY_J ? {
  profile: 'r13-j',
  dynamicAnchor: Object.freeze({ x: 0.100, y: 0.544, z: 0.040 }),
  dynamicRing: Object.freeze({ x: 0.100, y: 0.190, z: 0.040 }),
  dynamicSpoolLength: 0.300,
  anchorZMin: 0.02,
  anchorZMax: 0.22,
  staticRing: Object.freeze({ x: 0, y: 0.190, z: 0.040 }),
  staticAnchor: Object.freeze({ x: 0, y: 0.300, z: 0.040 }),
  aperturePathStart: Object.freeze({ x: 0, y: 0.220, z: 0.152 }),
  aperturePathEnd: Object.freeze({ x: 0, y: 0.220, z: 0.088 }),
} : TRI ? {
  profile: 'r15-tri',
  // 吊り元の高さ・初期位置の考え方は第14回と同じ(フックAの右横から始め、第10回の試験Aと同じ操作で掛かる)。
  dynamicAnchor: Object.freeze({ x: 0.100, y: 0.558, z: -0.004 }),
  dynamicRing: Object.freeze({ x: 0.100, y: 0.098, z: -0.004 }),
  dynamicSpoolLength: 0.406,
  // 巻き上げの上限(鎖の一番短い長さ)。掛かった角が上がるのは最大で約4.5cm(案内の壁の高さ6cmより低い)。
  // 第14回までは 0.150m。台のある時だけ使う。
  spoolMin: 0.295,
  // 吊り元が動ける範囲。3本のフックの上まで届くように広げた(第14回は x±0.15, z-0.02〜0.22)。
  anchorXMin: -0.26,
  anchorXMax: 0.26,
  anchorZMin: -0.06,
  anchorZMax: 0.42,
  staticRing: Object.freeze({ x: 0, y: 0.0975, z: 0.024 }),
  staticAnchor: Object.freeze({ x: 0, y: 0.558, z: 0.024 }),
  aperturePathStart: Object.freeze({ x: 0, y: 0.106, z: 0.130 }),
  aperturePathEnd: Object.freeze({ x: 0, y: 0.106, z: 0.040 }),
} : {
  profile: 'r14-cane',
  // 吊り元の高さ0.558m: 鎖を最大まで出してもリングの一番下が台座の上面より上に残る高さ
  // (0.558 - 鎖の限界0.43082 - リングの差し渡し0.114 = 0.0132 > 台座の上面0.011)。
  // 初期位置はフックの右横(柱の真横)。鎖の初期の長さ0.406mで、輪の中心がフックの先より少し低い。
  // ここから第10回の試験Aと同じ操作(前へ→左→上げる→後ろへ→下げる)で、フックの前へ回り込んで掛かる。
  dynamicAnchor: Object.freeze({ x: 0.100, y: 0.558, z: -0.004 }),
  dynamicRing: Object.freeze({ x: 0.100, y: 0.098, z: -0.004 }),
  dynamicSpoolLength: 0.406,
  anchorZMin: -0.02,
  anchorZMax: 0.22,
  staticRing: Object.freeze({ x: 0, y: 0.0955, z: 0.0185 }),
  staticAnchor: Object.freeze({ x: 0, y: 0.558, z: 0.0185 }),
  // 先端の正面から、先端が輪の中に入る高さで後ろへ進む道筋(固体に当たらず輪に通せることの確認用)。
  aperturePathStart: Object.freeze({ x: 0, y: 0.108, z: 0.130 }),
  aperturePathEnd: Object.freeze({ x: 0, y: 0.108, z: 0.040 }),
});

function chaikin(points) {
  const rounded = [points[0]];
  for (let index = 1; index < points.length; index += 1) {
    const first = points[index - 1];
    const second = points[index];
    rounded.push({
      x: first.x * 0.75 + second.x * 0.25,
      y: first.y * 0.75 + second.y * 0.25,
      z: first.z * 0.75 + second.z * 0.25,
    });
    rounded.push({
      x: first.x * 0.25 + second.x * 0.75,
      y: first.y * 0.25 + second.y * 0.75,
      z: first.z * 0.25 + second.z * 0.75,
    });
  }
  rounded.push(points.at(-1));
  return rounded;
}

// r13-j は制御点を2回丸めて使う。r14-cane は円弧を直接刻んであるので丸めない。
export const HOOK_POINTS = Object.freeze(
  (LEGACY_J ? chaikin(chaikin(HOOK_CONTROL_POINTS)) : HOOK_CONTROL_POINTS).map((point) => Object.freeze(point)),
);

export const RING_ANCHOR_LOCAL = Object.freeze({
  x: 0,
  y: GEOMETRY.ringOuterRadius - GEOMETRY.ringTubeRadius,
  z: 0,
});

const identityRotation = Object.freeze({ x: 0, y: 0, z: 0, w: 1 });

export function rotationFromYAxis(dx, dy, dz) {
  const length = Math.hypot(dx, dy, dz);
  const x = dx / length;
  const y = dy / length;
  const z = dz / length;
  if (y < -0.999999) return Object.freeze({ x: 1, y: 0, z: 0, w: 0 });
  const q = { x: z, y: 0, z: -x, w: 1 + y };
  const qLength = Math.hypot(q.x, q.y, q.z, q.w);
  return Object.freeze({ x: q.x / qLength, y: 0, z: q.z / qLength, w: q.w / qLength });
}

export function ringSegments() {
  const segments = [];
  const radius = GEOMETRY.ringOuterRadius - GEOMETRY.ringTubeRadius;
  for (let index = 0; index < GEOMETRY.ringSegments; index += 1) {
    const start = index / GEOMETRY.ringSegments * Math.PI * 2;
    const end = (index + 1) / GEOMETRY.ringSegments * Math.PI * 2;
    const middle = (start + end) / 2;
    const chord = 2 * radius * Math.sin((end - start) / 2);
    segments.push(Object.freeze({
      x: Math.cos(middle) * radius,
      y: Math.sin(middle) * radius,
      z: 0,
      halfLength: chord / 2,
      angleZ: middle,
      rotation: Object.freeze({ x: 0, y: 0, z: Math.sin(middle / 2), w: Math.cos(middle / 2) }),
      id: `ring-${index}`,
    }));
  }
  return segments;
}

export function hookSegments() {
  return HOOK_POINTS.slice(1).map((point, index) => {
    const previous = HOOK_POINTS[index];
    const dx = point.x - previous.x;
    const dy = point.y - previous.y;
    const dz = point.z - previous.z;
    const length = Math.hypot(dx, dy, dz);
    return Object.freeze({
      x: (point.x + previous.x) / 2,
      y: (point.y + previous.y) / 2,
      z: (point.z + previous.z) / 2,
      halfLength: length / 2,
      angleZ: Math.atan2(-dx, dy),
      rotation: rotationFromYAxis(dx, dy, dz),
      id: `hook-${index}`,
    });
  });
}

export function rotateVector(vector, rotation = identityRotation) {
  const tx = 2 * (rotation.y * vector.z - rotation.z * vector.y);
  const ty = 2 * (rotation.z * vector.x - rotation.x * vector.z);
  const tz = 2 * (rotation.x * vector.y - rotation.y * vector.x);
  return {
    x: vector.x + rotation.w * tx + (rotation.y * tz - rotation.z * ty),
    y: vector.y + rotation.w * ty + (rotation.z * tx - rotation.x * tz),
    z: vector.z + rotation.w * tz + (rotation.x * ty - rotation.y * tx),
  };
}

export function transformPoint(point, pose = {}) {
  const rotated = rotateVector(point, pose.rotation || identityRotation);
  const translation = pose.translation || { x: 0, y: 0, z: 0 };
  return { x: rotated.x + translation.x, y: rotated.y + translation.y, z: rotated.z + translation.z };
}

export function inverseTransformPoint(point, pose = {}) {
  const translation = pose.translation || { x: 0, y: 0, z: 0 };
  const rotation = pose.rotation || identityRotation;
  return rotateVector(
    { x: point.x - translation.x, y: point.y - translation.y, z: point.z - translation.z },
    { x: -rotation.x, y: -rotation.y, z: -rotation.z, w: rotation.w },
  );
}

export function capsuleWorld(segment, radius, pose = {}) {
  const axis = rotateVector({ x: 0, y: segment.halfLength, z: 0 }, segment.rotation);
  const localA = { x: segment.x - axis.x, y: segment.y - axis.y, z: segment.z - axis.z };
  const localB = { x: segment.x + axis.x, y: segment.y + axis.y, z: segment.z + axis.z };
  return { id: segment.id, a: transformPoint(localA, pose), b: transformPoint(localB, pose), radius };
}

function dot(a, b) { return a.x * b.x + a.y * b.y + a.z * b.z; }
function subtract(a, b) { return { x: a.x - b.x, y: a.y - b.y, z: a.z - b.z }; }

export function segmentDistance(first, second) {
  const u = subtract(first.b, first.a);
  const v = subtract(second.b, second.a);
  const w = subtract(first.a, second.a);
  const a = dot(u, u);
  const b = dot(u, v);
  const c = dot(v, v);
  const d = dot(u, w);
  const e = dot(v, w);
  const denominator = a * c - b * b;
  let sNumerator = denominator;
  let sDenominator = denominator;
  let tNumerator = denominator;
  let tDenominator = denominator;

  if (denominator < 1e-12) {
    sNumerator = 0;
    sDenominator = 1;
    tNumerator = e;
    tDenominator = c;
  } else {
    sNumerator = b * e - c * d;
    tNumerator = a * e - b * d;
    if (sNumerator < 0) {
      sNumerator = 0;
      tNumerator = e;
      tDenominator = c;
    } else if (sNumerator > sDenominator) {
      sNumerator = sDenominator;
      tNumerator = e + b;
      tDenominator = c;
    }
  }
  if (tNumerator < 0) {
    tNumerator = 0;
    if (-d < 0) sNumerator = 0;
    else if (-d > a) sNumerator = sDenominator;
    else { sNumerator = -d; sDenominator = a; }
  } else if (tNumerator > tDenominator) {
    tNumerator = tDenominator;
    if (-d + b < 0) sNumerator = 0;
    else if (-d + b > a) sNumerator = sDenominator;
    else { sNumerator = -d + b; sDenominator = a; }
  }
  const sc = Math.abs(sNumerator) < 1e-12 ? 0 : sNumerator / sDenominator;
  const tc = Math.abs(tNumerator) < 1e-12 ? 0 : tNumerator / tDenominator;
  return Math.hypot(
    w.x + sc * u.x - tc * v.x,
    w.y + sc * u.y - tc * v.y,
    w.z + sc * u.z - tc * v.z,
  );
}

export function auditCapsuleSets(firstSet, secondSet, at = 0, tolerance = GEOMETRY.penetrationTolerance) {
  const records = [];
  let maxDepth = 0;
  let minimumSeparation = Infinity;
  let auditedPairs = 0;
  for (const first of firstSet) for (const second of secondSet) {
    auditedPairs += 1;
    const separation = segmentDistance(first, second) - first.radius - second.radius;
    minimumSeparation = Math.min(minimumSeparation, separation);
    const depth = Math.max(0, -separation);
    maxDepth = Math.max(maxDepth, depth);
    if (depth > tolerance) records.push({
      targetA: first.id,
      targetB: second.id,
      depth,
      at,
      source: 'independent-capsule-geometry',
    });
  }
  return { source: 'independent-capsule-geometry', auditedPairs, maxDepth, minimumSeparation, records };
}

export function inspectAperturePath() {
  const hook = hookSegments().map((segment) => capsuleWorld(segment, GEOMETRY.hookRadius));
  const samples = 257;
  const pathStart = { ...LAYOUT.aperturePathStart };
  const pathEnd = { ...LAYOUT.aperturePathEnd };
  const pathLength = Math.hypot(pathEnd.x - pathStart.x, pathEnd.y - pathStart.y, pathEnd.z - pathStart.z);
  const maxSampleSpacingM = pathLength / (samples - 1);
  let maxDepth = 0;
  let solidPenetrations = 0;
  let minimumSampleClearanceM = Infinity;
  let armThroughHole = false;
  for (let index = 0; index < samples; index += 1) {
    const amount = index / (samples - 1);
    const pose = { translation: {
      x: pathStart.x + (pathEnd.x - pathStart.x) * amount,
      y: pathStart.y + (pathEnd.y - pathStart.y) * amount,
      z: pathStart.z + (pathEnd.z - pathStart.z) * amount,
    }, rotation: identityRotation };
    const ring = ringSegments().map((segment) => capsuleWorld(segment, GEOMETRY.ringTubeRadius, pose));
    const audit = auditCapsuleSets(ring, hook, index / (samples - 1));
    maxDepth = Math.max(maxDepth, audit.maxDepth);
    solidPenetrations += audit.records.length;
    for (const first of ring) for (const second of hook) {
      minimumSampleClearanceM = Math.min(minimumSampleClearanceM, segmentDistance(first, second) - first.radius - second.radius);
    }
    if (inspectRingAperture(pose).armThroughHole) armThroughHole = true;
  }
  const guaranteedClearanceM = minimumSampleClearanceM - maxSampleSpacingM / 2;
  return Object.freeze({
    method: 'lipschitz-bounded-sweep',
    clear: guaranteedClearanceM > GEOMETRY.penetrationTolerance && armThroughHole,
    samples,
    pathStart,
    pathEnd,
    maxSampleSpacingM,
    minimumSampleClearanceM,
    guaranteedClearanceM,
    solidPenetrations,
    maxDepth,
    armThroughHole,
  });
}

// hookPoints を渡すと、動いた後のフック(世界座標の中心線)で調べる。省略時はフックAの静止位置。
export function inspectRingAperture(pose, hookPoints = HOOK_POINTS) {
  const innerRadius = GEOMETRY.ringOuterRadius - GEOMETRY.ringTubeRadius * 2;
  let crossings = 0;
  let minimumRadial = Infinity;
  for (let index = 1; index < hookPoints.length; index += 1) {
    const first = inverseTransformPoint(hookPoints[index - 1], pose);
    const second = inverseTransformPoint(hookPoints[index], pose);
    if ((first.z > 0 && second.z > 0) || (first.z < 0 && second.z < 0)) continue;
    const denominator = first.z - second.z;
    const amount = Math.abs(denominator) < 1e-12 ? 0 : first.z / denominator;
    if (amount < 0 || amount > 1) continue;
    const x = first.x + (second.x - first.x) * amount;
    const y = first.y + (second.y - first.y) * amount;
    const radial = Math.hypot(x, y);
    minimumRadial = Math.min(minimumRadial, radial);
    if (radial < innerRadius) crossings += 1;
  }
  return { armThroughHole: crossings > 0, crossings, minimumRadial: Number.isFinite(minimumRadial) ? minimumRadial : null, innerRadius };
}

// ---------------------------------------------------------------------------------------------
// 第15回: 三角の台(フック3本つき)・棚・角の受け金具・筐体の床。単位 m。
// 座標は「台が棚に乗って止まっている時」の世界座標(台の上面が y=0、フックAの柱の中心が原点)。
// フックAの腕は +z(画面の「前へ」)向きで、台の中心を向く。B・C は台の中心を軸に120度ずつ回した位置。
// ---------------------------------------------------------------------------------------------
const yaw = (degrees) => {
  const radians = degrees * Math.PI / 180;
  return Object.freeze({ x: 0, y: Math.sin(radians / 2), z: 0, w: Math.cos(radians / 2) });
};
const PLATFORM_CENTER_DISTANCE = 0.200;   // フックの柱の中心から台の中心(重心の真上)までの水平距離
const PLATFORM_VERTEX_RADIUS = 0.265;     // 台の中心から三角の頂点まで(フックより65mm外)
const PLATFORM_THICKNESS = 0.008;         // 台(板)の厚さ
const SHELF_INSET = 0.010;                // 棚(枠)の外周は、台の外周より10mm内側(台が10mmはみ出して乗る)
export const PLATFORM = Object.freeze({
  enabled: TRI,
  center: Object.freeze({ x: 0, y: 0, z: PLATFORM_CENTER_DISTANCE }),
  centerDistance: PLATFORM_CENTER_DISTANCE,
  vertexRadius: PLATFORM_VERTEX_RADIUS,
  inradius: PLATFORM_VERTEX_RADIUS / 2,
  sideLength: PLATFORM_VERTEX_RADIUS * Math.sqrt(3),
  thickness: PLATFORM_THICKNESS,
  hookNames: Object.freeze(['A', 'B', 'C']),
  hookYawDeg: Object.freeze([0, 120, 240]),
  hookYaw: Object.freeze([yaw(0), yaw(120), yaw(240)]),
  // 重さ(仮定)。巻き上げの力の上限(リングの重さの3倍)を変えずに、角を持ち上げられる重さにした。
  plateMassKg: 0.066,
  hookMassKg: 0.018,           // フック1本(座金を含む)
  shelfTopY: -PLATFORM_THICKNESS,
  shelfInset: SHELF_INSET,
  shelfBandWidth: 0.030,
  // 角の受け金具: 台の角の両脇に立つ壁(棚の上面から75mmの高さ。2回目に60mm→75mmにし、上にひさしを付けた)。台の角が横にずれるのを、すき間2mmで受ける。
  // 壁は面で押し返すだけ(摩擦0のすべる案内)。台が棚から横へ引きずり出されないようにする、目に見える部品。
  bracketGap: 0.001,             // 2回目に 2mm→1mm (すき間2mmでは、台が棚に戻った時の横ずれが最大4mmまで許され、基準の2mmを超えた)
  bracketFriction: 0,          // 受け金具は、すべる案内(摩擦なし)
  bracketTopY: -PLATFORM_THICKNESS + 0.075,
  // 上がりすぎ止め(2回目に追加): 受け金具の上に付いた、内向きの「ひさし」(コの字の上の爪)。目に見える部品。
  // 台の角の上面がここ(棚に乗っている時より60mm上)に当たると、下向きに押し返すだけ(摩擦0)。
  // これが無いと、掛けたまま横へ強く引いた時に、台の角が壁(当時60mm)の上へ出て枠から外れた(めり込み記録13〜22mm)。
  lipY: 0.060,
  lipDepth: 0.020,             // ひさしが壁の内面から内側へ張り出す長さ
  lipThickness: 0.006,
  bracketBottomY: -0.030,
  bracketLength: 0.028,
  bracketThickness: 0.006,
  floorY: -0.300,              // 筐体の床
  liftSignalHeightM: 0.030,    // 「持ち上げ成功」の合図: フックの根元が棚から3cm以上
  liftSignalHoldS: 1.0,        // …を1秒保つ
});

// 台の中心を軸に、台の座標の点を degrees 度回す(フックAの形をB・Cの位置へ写すのに使う)。
export function rotateAboutPlatformCenter(point, hookIndex) {
  const rotated = rotateVector(
    { x: point.x - PLATFORM.center.x, y: point.y, z: point.z - PLATFORM.center.z },
    PLATFORM.hookYaw[hookIndex],
  );
  return { x: rotated.x + PLATFORM.center.x, y: rotated.y, z: rotated.z + PLATFORM.center.z };
}

// 3本のフックのカプセル(台の座標)。hookIndex 0=A, 1=B, 2=C。
export function platformHookCapsules() {
  const capsules = [];
  for (let hookIndex = 0; hookIndex < 3; hookIndex += 1) {
    for (let index = 1; index < HOOK_POINTS.length; index += 1) {
      capsules.push(Object.freeze({
        id: `hook${PLATFORM.hookNames[hookIndex]}-${index - 1}`,
        hookIndex,
        a: Object.freeze(rotateAboutPlatformCenter(HOOK_POINTS[index - 1], hookIndex)),
        b: Object.freeze(rotateAboutPlatformCenter(HOOK_POINTS[index], hookIndex)),
        radius: GEOMETRY.hookRadius,
        // 直し2: 最後の区間(先のまっすぐな所)は、b の側が平らな切り口。
        flatEnd: CANE.tipEnd === 'flat' && index === HOOK_POINTS.length - 1,
      }));
    }
  }
  return capsules;
}

// フックの根元(台の上面、柱の中心)。
export function platformHookBases() {
  return [0, 1, 2].map((hookIndex) => rotateAboutPlatformCenter({ x: 0, y: 0, z: 0 }, hookIndex));
}
// 辺 k (頂点 k の向かいの辺)の外向きの法線(水平)。
export function platformEdgeNormals() {
  return [0, 1, 2].map((index) => rotateVector({ x: 0, y: 0, z: 1 }, PLATFORM.hookYaw[index]));
}
// 三角の頂点(水平位置)。radius を変えると棚の外周などにも使える。
export function platformTriangle(radius = PLATFORM.vertexRadius) {
  return [0, 1, 2].map((index) => rotateAboutPlatformCenter({ x: 0, y: 0, z: PLATFORM.center.z - radius }, index));
}

function closestOnSegment2(px, pz, a, b) {
  const ex = b.x - a.x;
  const ez = b.z - a.z;
  const amount = Math.max(0, Math.min(1, ((px - a.x) * ex + (pz - a.z) * ez) / (ex * ex + ez * ez)));
  return { x: a.x + ex * amount, z: a.z + ez * amount };
}

// 台(三角柱)の表面までの符号つき距離と外向きの法線。点は台の座標。中にいる時は負。
export function platePrismDistance(point) {
  const normals = PLATE_EDGE_NORMALS;
  const triangle = PLATE_TRIANGLE;
  const relX = point.x - PLATFORM.center.x;
  const relZ = point.z - PLATFORM.center.z;
  let inside2 = true;
  let deepest = -Infinity;
  let deepestIndex = 0;
  for (let index = 0; index < 3; index += 1) {
    const value = relX * normals[index].x + relZ * normals[index].z - PLATFORM.inradius;
    if (value > 0) inside2 = false;
    if (value > deepest) { deepest = value; deepestIndex = index; }
  }
  const top = 0;
  const bottom = -PLATFORM.thickness;
  if (inside2) {
    if (point.y >= top) return { distance: point.y - top, normal: { x: 0, y: 1, z: 0 }, feature: 'top' };
    if (point.y <= bottom) return { distance: bottom - point.y, normal: { x: 0, y: -1, z: 0 }, feature: 'bottom' };
    const toTop = top - point.y;
    const toBottom = point.y - bottom;
    const toSide = -deepest;
    if (toTop <= toBottom && toTop <= toSide) return { distance: -toTop, normal: { x: 0, y: 1, z: 0 }, feature: 'top' };
    if (toBottom <= toSide) return { distance: -toBottom, normal: { x: 0, y: -1, z: 0 }, feature: 'bottom' };
    return { distance: -toSide, normal: { x: normals[deepestIndex].x, y: 0, z: normals[deepestIndex].z }, feature: 'side' };
  }
  let best = null;
  for (let index = 0; index < 3; index += 1) {
    const candidate = closestOnSegment2(point.x, point.z, triangle[index], triangle[(index + 1) % 3]);
    const gap = Math.hypot(point.x - candidate.x, point.z - candidate.z);
    if (!best || gap < best.gap) best = { ...candidate, gap };
  }
  const clampedY = Math.max(bottom, Math.min(top, point.y));
  const dx = point.x - best.x;
  const dy = point.y - clampedY;
  const dz = point.z - best.z;
  const distance = Math.hypot(dx, dy, dz);
  return {
    distance,
    normal: distance > 1e-12 ? { x: dx / distance, y: dy / distance, z: dz / distance } : { x: 0, y: 1, z: 0 },
    feature: 'edge',
  };
}

// 座金(円柱)の表面までの符号つき距離と外向きの法線。点は台の座標。
export function flangeDistance(point, base) {
  const dx = point.x - base.x;
  const dz = point.z - base.z;
  const radial = Math.hypot(dx, dz);
  const height = CANE.flangeHeight;
  const radius = CANE.flangeRadius;
  const unit = radial > 1e-12 ? { x: dx / radial, z: dz / radial } : { x: 1, z: 0 };
  if (radial <= radius) {
    if (point.y >= height) return { distance: point.y - height, normal: { x: 0, y: 1, z: 0 }, feature: 'flange-top' };
    if (point.y <= 0) return { distance: Infinity, normal: { x: 0, y: 1, z: 0 }, feature: 'none' };
    const toTop = height - point.y;
    const toSide = radius - radial;
    if (toTop <= toSide) return { distance: -toTop, normal: { x: 0, y: 1, z: 0 }, feature: 'flange-top' };
    return { distance: -toSide, normal: { x: unit.x, y: 0, z: unit.z }, feature: 'flange-side' };
  }
  const clampedY = Math.max(0, Math.min(height, point.y));
  const cx = base.x + unit.x * radius;
  const cz = base.z + unit.z * radius;
  const vx = point.x - cx;
  const vy = point.y - clampedY;
  const vz = point.z - cz;
  const distance = Math.hypot(vx, vy, vz);
  return {
    distance,
    normal: distance > 1e-12 ? { x: vx / distance, y: vy / distance, z: vz / distance } : { x: unit.x, y: 0, z: unit.z },
    feature: 'flange-edge',
  };
}

const PLATE_EDGE_NORMALS = Object.freeze(platformEdgeNormals().map((value) => Object.freeze(value)));
const PLATE_TRIANGLE = Object.freeze(platformTriangle().map((value) => Object.freeze(value)));

// フックの先の向き(台が棚に乗っている時)。先端のまっすぐな部分の向きと、水平から下への角度。
export function hookTipDirections() {
  const from = HOOK_POINTS.at(-2);
  const to = HOOK_POINTS.at(-1);
  const length = Math.hypot(to.x - from.x, to.y - from.y, to.z - from.z);
  const local = { x: (to.x - from.x) / length, y: (to.y - from.y) / length, z: (to.z - from.z) / length };
  return [0, 1, 2].map((hookIndex) => {
    const direction = rotateVector(local, PLATFORM.hookYaw[hookIndex]);
    const base = platformHookBases()[hookIndex];
    const toCenter = { x: PLATFORM.center.x - base.x, z: PLATFORM.center.z - base.z };
    const horizontal = Math.hypot(direction.x, direction.z);
    const cos = (direction.x * toCenter.x + direction.z * toCenter.z) / (horizontal * Math.hypot(toCenter.x, toCenter.z));
    return {
      hook: PLATFORM.hookNames[hookIndex],
      base,
      tipDirection: direction,
      belowHorizontalDeg: Math.atan2(-direction.y, horizontal) * 180 / Math.PI,
      mouthAzimuthDeg: Math.atan2(direction.x, direction.z) * 180 / Math.PI,
      angleFromCenterDirectionDeg: Math.acos(Math.max(-1, Math.min(1, cos))) * 180 / Math.PI,
    };
  });
}

// ---- 第15回 直し1: 動かない見える金具(受け金具の壁・上がりすぎ止め・棚の枠・脚)の形 ----
// 画面に描く形と、リングの当たり判定・めり込みの検査に使う形を、この1つの表から作る(見た目と当たりが同じ形)。
// どれも「上から見て凸の多角形を、鉛直に yMin〜yMax まで伸ばした柱」。
export const SHELF_DEPTH = 0.020;   // 棚の枠の厚み(上面から下へ)
export const LEG_WIDTH = 0.016;     // 脚の太さ(四角)
export const LEG_INSET = 0.030;     // 脚は、枠の角から台の中心へ30mm寄った所

function finishSolid(id, kind, polygon, yMin, yMax) {
  // 多角形の向きをそろえ(反時計回り: x→z の向き)、辺の外向きの法線を作っておく。
  let area = 0;
  for (let index = 0; index < polygon.length; index += 1) {
    const a = polygon[index];
    const b = polygon[(index + 1) % polygon.length];
    area += a.x * b.z - b.x * a.z;
  }
  const points = (area < 0 ? [...polygon].reverse() : polygon).map((point) => Object.freeze({ x: point.x, z: point.z }));
  const edges = points.map((a, index) => {
    const b = points[(index + 1) % points.length];
    const length = Math.hypot(b.x - a.x, b.z - a.z);
    return Object.freeze({ a, b, normal: Object.freeze({ x: (b.z - a.z) / length, z: -(b.x - a.x) / length }) });
  });
  let cx = 0;
  let cz = 0;
  for (const point of points) { cx += point.x / points.length; cz += point.z / points.length; }
  const boundCenter = Object.freeze({ x: cx, y: (yMin + yMax) / 2, z: cz });
  let boundRadius = 0;
  for (const point of points) boundRadius = Math.max(boundRadius, Math.hypot(point.x - cx, (yMax - yMin) / 2, point.z - cz));
  return Object.freeze({ id, kind, polygon: Object.freeze(points), edges: Object.freeze(edges), yMin, yMax, boundCenter, boundRadius });
}

// 案2: lips=false で「上がりすぎ止め」を付けない(蓋=台を大きく開けるため)。既定(案1)は付ける。
export function fixtureSolids({ lips = true } = {}) {
  if (!PLATFORM.enabled) return [];
  const solids = [];
  const triangle = platformTriangle();
  const normals = platformEdgeNormals();
  const names = PLATFORM.hookNames;
  for (let vertexIndex = 0; vertexIndex < 3; vertexIndex += 1) {
    const corner = triangle[vertexIndex];
    // 受け金具の壁: 角の両脇。頂点から、台の内側へ向かう辺に沿って bracketLength だけ伸びる。
    for (let edgeIndex = 0; edgeIndex < 3; edgeIndex += 1) {
      if (edgeIndex === vertexIndex) continue;
      const normal = normals[edgeIndex];
      const along = { x: -normal.z, z: normal.x };
      const otherIndex = 3 - vertexIndex - edgeIndex;
      const toOther = { x: triangle[otherIndex].x - corner.x, z: triangle[otherIndex].z - corner.z };
      const sign = Math.sign(along.x * toOther.x + along.z * toOther.z) || 1;
      const at = (alongAmount, outAmount) => ({
        x: corner.x + along.x * sign * alongAmount + normal.x * outAmount,
        z: corner.z + along.z * sign * alongAmount + normal.z * outAmount,
      });
      const inner = PLATFORM.bracketGap;
      const outer = PLATFORM.bracketGap + PLATFORM.bracketThickness;
      solids.push(finishSolid(
        `bracket-${names[vertexIndex]}-edge${names[edgeIndex]}`, 'bracket',
        [at(0, inner), at(PLATFORM.bracketLength, inner), at(PLATFORM.bracketLength, outer), at(0, outer)],
        PLATFORM.bracketBottomY, PLATFORM.bracketTopY,
      ));
    }
    // 上がりすぎ止めのひさし: 壁の上から内側へ張り出す、角の三角の板。
    const inward = { x: PLATFORM.center.x - corner.x, z: PLATFORM.center.z - corner.z };
    const inwardLength = Math.hypot(inward.x, inward.z);
    const out = PLATFORM.bracketGap + PLATFORM.bracketThickness;
    const tip = { x: corner.x - inward.x / inwardLength * out * 2, z: corner.z - inward.z / inwardLength * out * 2 };
    const pick = (normal) => {
      const side = { x: -normal.z, z: normal.x };
      return side.x * inward.x + side.z * inward.z >= 0 ? side : { x: -side.x, z: -side.z };
    };
    const along1 = pick(normals[(vertexIndex + 1) % 3]);
    const along2 = pick(normals[(vertexIndex + 2) % 3]);
    const span = (PLATFORM.lipDepth + PLATFORM.bracketGap) * 2 + out * 2;
    if (lips) solids.push(finishSolid(
      `lip-${names[vertexIndex]}`, 'lip',
      [tip, { x: tip.x + along1.x * span, z: tip.z + along1.z * span }, { x: tip.x + along2.x * span, z: tip.z + along2.z * span }],
      PLATFORM.lipY, PLATFORM.lipY + PLATFORM.lipThickness,
    ));
  }
  // 棚の枠: 三角の帯。3本の台形の柱に分ける(それぞれ凸)。
  const outerTriangle = platformTriangle(PLATFORM.vertexRadius - 2 * PLATFORM.shelfInset);
  const innerTriangle = platformTriangle(PLATFORM.vertexRadius - 2 * PLATFORM.shelfInset - 2 * PLATFORM.shelfBandWidth);
  for (let index = 0; index < 3; index += 1) {
    const next = (index + 1) % 3;
    solids.push(finishSolid(
      `frame-${names[index]}${names[next]}`, 'frame',
      [outerTriangle[index], outerTriangle[next], innerTriangle[next], innerTriangle[index]],
      PLATFORM.shelfTopY - SHELF_DEPTH, PLATFORM.shelfTopY,
    ));
  }
  // 脚: 枠の角の下の四角い柱。
  for (let index = 0; index < 3; index += 1) {
    const corner = outerTriangle[index];
    const toCenter = { x: PLATFORM.center.x - corner.x, z: PLATFORM.center.z - corner.z };
    const length = Math.hypot(toCenter.x, toCenter.z);
    const cx = corner.x + toCenter.x / length * LEG_INSET;
    const cz = corner.z + toCenter.z / length * LEG_INSET;
    const half = LEG_WIDTH / 2;
    solids.push(finishSolid(
      `leg-${names[index]}`, 'leg',
      [{ x: cx - half, z: cz - half }, { x: cx + half, z: cz - half }, { x: cx + half, z: cz + half }, { x: cx - half, z: cz + half }],
      PLATFORM.floorY, PLATFORM.shelfTopY - SHELF_DEPTH,
    ));
  }
  return solids;
}

// 柱(fixtureSolids の1つ)の表面までの符号つき距離と、外向きの法線。点は世界座標。中にいる時は負。
export function prismDistance(solid, point) {
  let inside = true;
  let deepest = -Infinity;
  let deepestNormal = null;
  for (const edge of solid.edges) {
    const value = (point.x - edge.a.x) * edge.normal.x + (point.z - edge.a.z) * edge.normal.z;
    if (value > 0) inside = false;
    if (value > deepest) { deepest = value; deepestNormal = edge.normal; }
  }
  let planar = deepest;            // 上から見た距離(中は負)
  let planarNormal = deepestNormal;
  if (!inside) {
    let best = Infinity;
    let bestPoint = null;
    for (const edge of solid.edges) {
      const candidate = closestOnSegment2(point.x, point.z, edge.a, edge.b);
      const gap = Math.hypot(point.x - candidate.x, point.z - candidate.z);
      if (gap < best) { best = gap; bestPoint = candidate; }
    }
    planar = best;
    if (best > 1e-12) planarNormal = { x: (point.x - bestPoint.x) / best, z: (point.z - bestPoint.z) / best };
  }
  const above = point.y - solid.yMax;
  const below = solid.yMin - point.y;
  const vertical = Math.max(above, below);   // 高さ方向の距離(中は負)
  const verticalSign = above >= below ? 1 : -1;
  if (planar <= 0 && vertical <= 0) {
    if (planar > vertical) return { distance: planar, normal: { x: planarNormal.x, y: 0, z: planarNormal.z } };
    return { distance: vertical, normal: { x: 0, y: verticalSign, z: 0 } };
  }
  if (planar <= 0) return { distance: vertical, normal: { x: 0, y: verticalSign, z: 0 } };
  if (vertical <= 0) return { distance: planar, normal: { x: planarNormal.x, y: 0, z: planarNormal.z } };
  const distance = Math.hypot(planar, vertical);
  return {
    distance,
    normal: { x: planarNormal.x * planar / distance, y: verticalSign * vertical / distance, z: planarNormal.z * planar / distance },
  };
}

// ---- 第15回 直し2: 先が平らな切り口の丸棒(最後の区間)の形 ----
// 形: a から e まで半径 radius の円柱。e の側は平らな切り口で、角に半径 edge の丸み。
// (= 半径 radius-edge で e-edge まで伸びる円柱の「芯」を、edge だけ太らせた形。凸。)
// a の側は、手前の区間のカプセルが覆うので、ここでは後ろへ無限に続く円柱として扱う。
// 戻り値: 表面までの符号つき距離(中は負)と、外向きの法線。
export function flatTipDistance(point, a, e, radius, edge) {
  const ax = e.x - a.x; const ay = e.y - a.y; const az = e.z - a.z;
  const length = Math.hypot(ax, ay, az);
  const dx = ax / length; const dy = ay / length; const dz = az / length;
  // 芯の端(切り口より edge だけ手前)からの、軸方向の位置 h と、軸からの距離 q。
  const px = point.x - (e.x - dx * edge); const py = point.y - (e.y - dy * edge); const pz = point.z - (e.z - dz * edge);
  const h = px * dx + py * dy + pz * dz;
  const vx = px - h * dx; const vy = py - h * dy; const vz = pz - h * dz;
  const q = Math.hypot(vx, vy, vz);
  const core = radius - edge;
  const ux = q > 1e-12 ? vx / q : 0; const uy = q > 1e-12 ? vy / q : 0; const uz = q > 1e-12 ? vz / q : 0;
  if (h <= 0) {
    // 横(円柱の側面)。q が 0 に近い時(軸の上)は法線を決められないので、切り口向きにしておく(深いめり込みの時だけ)。
    if (q <= 1e-12) return { distance: -radius, normal: { x: dx, y: dy, z: dz }, feature: 'side' };
    return { distance: q - radius, normal: { x: ux, y: uy, z: uz }, feature: 'side' };
  }
  const over = Math.max(0, q - core);
  const gap = Math.hypot(h, over);
  return {
    distance: gap - edge,
    normal: { x: (h * dx + over * ux) / gap, y: (h * dy + over * uy) / gap, z: (h * dz + over * uz) / gap },
    feature: over > 0 ? 'edge' : 'face',
  };
}

// 線分 p0-p1 (輪の管の中心線の1区間)と、先が平らな丸棒との、一番近い所。
// 形が凸なので、線分に沿った距離は谷が1つ。黄金分割で谷を探す。
export function segmentFlatTipClosest(p0, p1, a, e, radius, edge) {
  const at = (s) => ({ x: p0.x + (p1.x - p0.x) * s, y: p0.y + (p1.y - p0.y) * s, z: p0.z + (p1.z - p0.z) * s });
  const value = (s) => flatTipDistance(at(s), a, e, radius, edge).distance;
  const ratio = (Math.sqrt(5) - 1) / 2;
  let low = 0; let high = 1;
  let first = high - ratio * (high - low); let second = low + ratio * (high - low);
  let valueFirst = value(first); let valueSecond = value(second);
  for (let iteration = 0; iteration < 48; iteration += 1) {
    if (valueFirst <= valueSecond) {
      high = second; second = first; valueSecond = valueFirst;
      first = high - ratio * (high - low); valueFirst = value(first);
    } else {
      low = first; first = second; valueFirst = valueSecond;
      second = low + ratio * (high - low); valueSecond = value(second);
    }
  }
  let best = (low + high) / 2;
  let bestValue = value(best);
  for (const end of [0, 1]) { const v = value(end); if (v < bestValue) { best = end; bestValue = v; } }
  const point = at(best);
  return { amount: best, point, ...flatTipDistance(point, a, e, radius, edge) };
}

// ---- 第15回 直し3: 「フックが輪の中か」を、フックの太さも入れて調べる ----
// 直し1までの判定(inspectRingAperture)は、フックの「中心線」が輪の穴を横切るかだけを見ていた。
// フックは太さ21mmの棒なので、棒の先が輪の穴に入っていても、中心線の終点が輪の面に届く前は「輪の外」と出た。
// ここでは次の3つに分ける(台が動いた後のフックの中心線 hookPoints を渡す):
//   deep    … 棒が輪の穴を貫いていて、輪の面が、先のまっすぐな所より奥(曲がり・柱)を横切る。
//   shallow … 棒の先のまっすぐな所だけが輪の穴に入っている(先の端の一部だけが入っている時も含む)。
//   none    … 棒は輪の穴に入っていない。
// 戻り値の depthM は、切り口から輪の面までの、棒に沿った長さ(入っている深さ)。
export function inspectRingEngagement(pose, hookPoints = HOOK_POINTS, { radius = GEOMETRY.hookRadius, tipStraightLength = CANE.tipStraightLength, tipEnd = CANE.tipEnd || 'round' } = {}) {
  const innerRadius = GEOMETRY.ringOuterRadius - GEOMETRY.ringTubeRadius * 2;
  const local = hookPoints.map((point) => inverseTransformPoint(point, pose));
  // 切り口(終点)から手前へたどり、中心線が輪の面(z=0)を穴の中で横切る所を全部集める。
  const crossings = [];
  let arc = 0;
  for (let index = local.length - 1; index >= 1; index -= 1) {
    const from = local[index];        // 切り口に近い側
    const to = local[index - 1];
    const length = Math.hypot(to.x - from.x, to.y - from.y, to.z - from.z);
    if ((from.z > 0) !== (to.z > 0) && Math.abs(from.z - to.z) > 1e-12) {
      const amount = from.z / (from.z - to.z);
      const x = from.x + (to.x - from.x) * amount;
      const y = from.y + (to.y - from.y) * amount;
      if (Math.hypot(x, y) < innerRadius) crossings.push(arc + length * amount);
    }
    arc += length;
  }
  if (crossings.length > 0) {
    const depthM = crossings[0];     // 切り口に一番近い横切り
    // 横切りが奇数回 = 輪は棒に通っている(棒を先まで滑らせないと抜けない)。偶数回は、先が入ってまた出ているだけ。
    const threaded = crossings.length % 2 === 1;
    const grade = threaded && depthM >= tipStraightLength ? 'deep' : 'shallow';
    return { grade, inHole: true, threaded, depthM, crossings: crossings.length, innerRadius };
  }
  // 中心線は横切っていない。棒の先の端(太さの分)が、輪の面を穴の中で横切っているかを見る。
  const end = local.at(-1);
  if (tipEnd !== 'flat') {
    // 丸い端(半径 radius の半球): 端の中心から輪の面までが radius より近ければ、端は面を横切っている。
    if (Math.abs(end.z) < radius && Math.hypot(end.x, end.y) < innerRadius) {
      return { grade: 'shallow', inHole: true, threaded: false, depthM: 0, crossings: 0, faceOnly: true, pokeM: radius - Math.abs(end.z), innerRadius };
    }
  } else {
    // 平らな切り口(半径 radius の円板)。
    const before = local.at(-2);
    const axisLength = Math.hypot(end.x - before.x, end.y - before.y, end.z - before.z);
    const axis = { x: (end.x - before.x) / axisLength, y: (end.y - before.y) / axisLength, z: (end.z - before.z) / axisLength };
    // 切り口の面の中で、輪の面の法線(z)に一番向いた向き w。
    const wx = -axis.z * axis.x; const wy = -axis.z * axis.y; const wz = 1 - axis.z * axis.z;
    const wLength = Math.hypot(wx, wy, wz);
    if (wLength > 1e-9) {
      const reach = radius * wLength;                  // 切り口の縁が、輪の面の向きに届く長さ
      if (Math.abs(end.z) < reach) {
        // 切り口の面と輪の面の交わる線の上で、切り口の中心に一番近い点。
        const shift = -end.z / wLength;
        const x = end.x + (wx / wLength) * shift;
        const y = end.y + (wy / wLength) * shift;
        if (Math.hypot(x, y) < innerRadius) {
          return { grade: 'shallow', inHole: true, threaded: false, depthM: 0, crossings: 0, faceOnly: true, pokeM: reach - Math.abs(end.z), innerRadius };
        }
      }
    }
  }
  return { grade: 'none', inHole: false, threaded: false, depthM: 0, crossings: 0, innerRadius };
}

// ---- 第15回 直し2(その1): 鎖の巻き取りの絵。物理の綱の長さ(spoolLength)と同じ長さだけ、鎖を描く ----
// 鎖は、玉の間隔が決まった玉鎖。玉は輪の側から数える(輪に付いた玉は輪と一緒に動く)。
// 巻き取ると、上の玉から順に、クレーンの頭の口(吊り元)に入って見えなくなる。玉の間隔は詰まらない。
//   間隔 26.25mm = 一番長い鎖 0.42m ÷ 16 (直し1までの絵の、一番長い時の間隔と同じ)。
export const CHAIN = Object.freeze({
  pitchM: GEOMETRY.chainLengthMax / 16,
  beadRadiusM: 0.0035,
  maxBeads: 17,
});
// クレーンの頭(巻き取り機)の絵の寸法。鎖の出口(口の下端)が、物理の吊り元(綱の上の端)と同じ点。
// 頭とレールには当たり判定が無い(輪は鎖より上へは行けない。鎖は押せないので、輪を頭まで持ち上げる物が無い)。
export const CRANE_HEAD = Object.freeze({
  nozzleRadiusM: 0.008,     // 鎖の出口の筒
  nozzleLengthM: 0.016,
  bodyWidthM: 0.10,         // 頭の箱(左右)
  bodyDepthM: 0.07,         // (前後)
  bodyHeightM: 0.05,
  drumRadiusM: 0.018,       // 巻き取りの胴(見える。巻くと回る)
  drumWidthM: 0.050,
  railHeightM: 0.014,       // 頭が乗る梁(左右に伸びる)と、その梁が乗るレール(前後に伸びる)
  railOverhangM: 0.06,
});
// 鎖の玉の位置。start: 吊り元(頭の口)、end: 輪の吊り点、spoolLength: 物理の綱の長さ。
// 戻り値: 見える玉の位置(輪の側から順)と、その時に描いている鎖の長さ。
export function chainBeadPositions(start, end, spoolLength) {
  const dx = end.x - start.x; const dy = end.y - start.y; const dz = end.z - start.z;
  const distance = Math.hypot(dx, dy, dz);
  // 張っている時は、綱は spoolLength よりわずかに伸びている(計算上のやわらかさ。最大約1cm)。その時は実際の長さで描く。
  const drawnLength = Math.max(spoolLength, distance);
  const slack = Math.max(0, spoolLength - distance);
  const sag = Math.min(0.18, slack * 0.75);
  const beads = [];
  for (let index = 0; index < CHAIN.maxBeads; index += 1) {
    const fromRing = index * CHAIN.pitchM;
    if (fromRing > drawnLength + 1e-9) break;       // ここから上の玉は、頭の中に巻き取られている
    const amount = 1 - fromRing / drawnLength;      // 0 = 吊り元、1 = 輪
    beads.push({
      x: start.x + dx * amount,
      y: start.y + dy * amount - sag * 4 * amount * (1 - amount),
      z: start.z + dz * amount,
      fromRingM: fromRing,
    });
  }
  return { beads, drawnLengthM: drawnLength, woundBeads: CHAIN.maxBeads - beads.length };
}

// 直し2(その1): 画面の視点(カメラの位置と注視点)。クレーンの頭(吊り元)が4つの視点とも画面に入る位置。
// app.js はこの表を使う。試験は、この表から吊り元の画面上の位置を計算して、画面に入っている事を確かめる。
export const CAMERA_VIEWS = Object.freeze({
  fovDeg: 34,
  target: Object.freeze({ x: 0, y: 0.285, z: PLATFORM_CENTER_DISTANCE }),
  phoneCloseness: 0.98,   // 縦長の画面では、注視点へこの割合まで寄る
  wideCloseness: 1.0,     // 横長の画面(直し1までは0.8。0.8では、吊り元が一番手前の時に頭の上が画面から出る)
  positions: Object.freeze({
    front: Object.freeze({ x: 0.0, y: 0.54, z: 1.64 }),
    side: Object.freeze({ x: 1.56, y: 0.50, z: 0.20 }),
    top: Object.freeze({ x: 0.0, y: 1.95, z: 0.42 }),
    photo: Object.freeze({ x: 0.0, y: 0.60, z: -1.52 }),
  }),
});
// 世界の点が、視点 view の画面のどこに写るか(-1〜1 が画面の中。x: 右が+、y: 上が+)。three.js の lookAt と同じ計算。
export function projectToView(point, view, aspect, closeness = CAMERA_VIEWS.phoneCloseness) {
  const target = CAMERA_VIEWS.target;
  const base = CAMERA_VIEWS.positions[view];
  const eye = {
    x: target.x + (base.x - target.x) * closeness, y: target.y + (base.y - target.y) * closeness, z: target.z + (base.z - target.z) * closeness,
  };
  const normalize = (v) => { const l = Math.hypot(v.x, v.y, v.z); return { x: v.x / l, y: v.y / l, z: v.z / l }; };
  const crossProduct = (a, b) => ({ x: a.y * b.z - a.z * b.y, y: a.z * b.x - a.x * b.z, z: a.x * b.y - a.y * b.x });
  const back = normalize({ x: eye.x - target.x, y: eye.y - target.y, z: eye.z - target.z });
  let right = crossProduct({ x: 0, y: 1, z: 0 }, back);
  if (Math.hypot(right.x, right.y, right.z) < 1e-9) right = { x: 1, y: 0, z: 0 };
  right = normalize(right);
  const up = crossProduct(back, right);
  const rel = { x: point.x - eye.x, y: point.y - eye.y, z: point.z - eye.z };
  const depth = -(rel.x * back.x + rel.y * back.y + rel.z * back.z);
  const scaleY = 1 / Math.tan(CAMERA_VIEWS.fovDeg * Math.PI / 360);
  return {
    x: (rel.x * right.x + rel.y * right.y + rel.z * right.z) * scaleY / aspect / depth,
    y: (rel.x * up.x + rel.y * up.y + rel.z * up.z) * scaleY / depth,
    depth,
  };
}

// ---------------------------------------------------------------------------------------------
// 案2(2026-12-13): 台の設定。createMechanism({ stage: 'an2' }) の時だけ使う。既定(案1)の数字は変えない。
//   1. 動く時は鎖を短く巻いておく(輪はフック3本より上)。下げる時だけ伸びる。
//   2. 掛かったら高く上げる。巻き上げの上限 = 動く時の長さ。上がりすぎ止め(角のひさし)は付けない。
//   3. 景品は台(蓋)の真ん中に乗る箱。台が大きく傾くと、すべって落ちる。
// ---------------------------------------------------------------------------------------------
// 動く時の鎖の長さ = 巻き上げの上限。案1は、始まり40.6cm・上限29.5cm。
// 21.5cm にした理由(実験の数字は result/SUMMARY.md):
//   掛かったまま上限まで上げると、台(蓋)は約25度まで開く(巻き上げの力は案1と同じ = 輪の重さの3倍。変えていない)。
//   角の受け金具のすき間は1mm。厚さ8mmの台は、約22度より傾くと、角の上と下が金具の壁に同時に当たり始め、
//   30度を超えると、めり込みが基準(0.75mm)を超える。21.5cm なら、力が余っても、約30度より開かない。
//   この長さで、輪の一番下は、フック3本の一番高い所より約8.7cm上。
const AN2_TRAVEL_SPOOL = 0.215;
export const AN2 = Object.freeze({
  travelSpoolLengthM: AN2_TRAVEL_SPOOL,
  // 待つ位置(吊り元)。案1の始まりの位置と同じ(フックAの右横)。
  homeAnchor: Object.freeze({ ...LAYOUT.dynamicAnchor }),
  homeRing: Object.freeze({
    x: LAYOUT.dynamicAnchor.x,
    y: LAYOUT.dynamicAnchor.y - AN2_TRAVEL_SPOOL - (GEOMETRY.ringOuterRadius - GEOMETRY.ringTubeRadius),
    z: LAYOUT.dynamicAnchor.z,
  }),
  // フック3本の一番高い所(台が棚に乗っている時)。丸棒の上の面。
  hookTopY: CANE.postTopY + CANE.bendRadius + CANE.rodRadius,
  // 景品(箱)。重さ・大きさ・すべりやすさは仮定(小さい菓子箱くらい)。
  prize: Object.freeze({
    halfWidthM: 0.032, halfHeightM: 0.022, halfDepthM: 0.032,
    massKg: 0.020,
    // 箱と台(アクリル)の間の摩擦。0.20 は「フィルムで包んだ、つるつるの小箱」の仮定(約11度より傾くとすべり始める)。
    // 0.25・0.30 も試した: 掛かった回の約半分で、台が14〜21度で止まり、箱が落ちなかった(巻き上げの力が案1のままでは、そこで止まる)。
    friction: 0.20,
    restitution: 0.15,
    // 「落ちた」の合図: 箱の中心が、棚の上面より下へこれだけ下がった時(台から完全に落ちた)。
    fallenBelowShelfM: 0.060,
  }),
});
