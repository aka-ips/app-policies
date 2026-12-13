import * as THREE from '../vendor/three/build/three.module.js';
import { createMechanism, FIXED_DT } from './mechanism.js';
import {
  AN2, CAMERA_VIEWS, CANE, CHAIN, CRANE_HEAD, GEOMETRY, HOOK_POINTS, HOOK_PROFILE, LAYOUT, PLATFORM, RING_ANCHOR_LOCAL,
  chainBeadPositions, fixtureSolids, platformHookBases, platformTriangle, rotateVector,
} from './shapes.js';
import { an2Message, createAn2Game } from './an2-game.js';
import { createAn3Session } from './an3-game.js';
import { predictAim } from './an3-aim.js';

// 第15回: 既定は三角の台+杖形フック3本(r15-tri)。?hook=r14-cane で第14回の固定フック1本、
// ?hook=r13-j で第13回までのJ字フックを表示する。
const triProfile = HOOK_PROFILE === 'r15-tri';
const caneProfile = HOOK_PROFILE === 'r14-cane';
// 案2(2026-12-13): 既定は「3手で遊ぶ」台(短い鎖で始まる・掛かったら高く上げる・景品が落ちる)。
// ?stage=an1 を付けると、案1(第15回 直し2)の台と、6つのボタンの自由な操作に戻る(見比べ用)。
const pageQuery = new URLSearchParams(location.search);
const an2Stage = triProfile && pageQuery.get('stage') !== 'an1' && !pageQuery.get('mode');

const canvas = document.querySelector('#scene');
const renderer = new THREE.WebGLRenderer({ canvas, antialias: true });
renderer.setPixelRatio(Math.min(devicePixelRatio, 2));
renderer.shadowMap.enabled = true;
renderer.outputColorSpace = THREE.SRGBColorSpace;
renderer.toneMapping = THREE.ACESFilmicToneMapping;
renderer.toneMappingExposure = 1.15;

const scene = new THREE.Scene();
scene.background = new THREE.Color(0x0b202c);
scene.fog = new THREE.Fog(0x0b202c, 1.8, 3.6);
const camera = new THREE.PerspectiveCamera(CAMERA_VIEWS.fovDeg, 1, 0.01, 6);
const fromView = (name) => new THREE.Vector3(CAMERA_VIEWS.positions[name].x, CAMERA_VIEWS.positions[name].y, CAMERA_VIEWS.positions[name].z);
const cameraPositions = triProfile ? {
  // 直し2: 視点の表は shapes.js の CAMERA_VIEWS(クレーンの頭 = 吊り元が、4つの視点とも画面に入る位置)。
  // front: 正面(+z側から)。フックAが奥の中央、B・Cが手前の左右。photo: 写真05と同じ向き(奥側から。左右は画面と逆)。
  front: fromView('front'), side: fromView('side'), top: fromView('top'), photo: fromView('photo'),
} : caneProfile ? {
  front: new THREE.Vector3(0.08, 0.25, 0.92),
  side: new THREE.Vector3(0.86, 0.25, 0.17),
  top: new THREE.Vector3(0.05, 0.96, 0.15),
} : {
  front: new THREE.Vector3(0.12, 0.38, 1.4),
  side: new THREE.Vector3(1.2, 0.38, 0.25),
  top: new THREE.Vector3(0.08, 1.3, 0.15),
};
camera.position.copy(cameraPositions.front);

scene.add(new THREE.HemisphereLight(0xcdf5ff, 0x102737, 2.1));
const key = new THREE.DirectionalLight(0xffffff, 3.2);
key.position.set(3, 6, 5);
key.castShadow = true;
scene.add(key);
const rim = new THREE.PointLight(0x39c6ff, 8, 8);
rim.position.set(-3, 3, 2);
scene.add(rim);

const floor = new THREE.Mesh(
  new THREE.PlaneGeometry(1.4, 1),
  new THREE.MeshStandardMaterial({ color: 0x102a38, roughness: 0.7, metalness: 0.1 }),
);
floor.rotation.x = -Math.PI / 2;
// 床は見た目だけ(当たり判定なし)。綱を最大まで繰り出したリング下端(約0.005m)より下に置き、
// 吊られたリングが床に沈んで見えないようにする。
// 第14回(杖形): 台の上面が y=0 なので、床は筐体の底として台より下に置く。
const floorY = triProfile ? PLATFORM.floorY : caneProfile ? -0.16 : 0;
floor.position.y = floorY;
floor.receiveShadow = true;
scene.add(floor);
const grid = new THREE.GridHelper(1.4, 28, 0x2d708d, 0x1a4052);
grid.position.y = floorY + 0.001;
scene.add(grid);

const ringMaterial = new THREE.MeshPhysicalMaterial({ color: 0x72dcff, metalness: 0.85, roughness: 0.13, clearcoat: 1 });
const hookMaterial = caneProfile || triProfile
  ? new THREE.MeshPhysicalMaterial({ color: 0xe8edf2, metalness: 0.55, roughness: 0.28, clearcoat: 0.5 })
  : new THREE.MeshPhysicalMaterial({ color: 0xffca6c, metalness: 0.9, roughness: 0.16, clearcoat: 1 });
const wireMaterial = new THREE.MeshBasicMaterial({ color: 0xff5a78, wireframe: true, transparent: true, opacity: 0.35 });

function capsuleMesh(collider, material) {
  const mesh = new THREE.Mesh(new THREE.CapsuleGeometry(collider.radius, collider.halfLength * 2, 6, 12), material);
  mesh.position.set(collider.translation.x, collider.translation.y, collider.translation.z);
  mesh.quaternion.set(collider.rotation.x, collider.rotation.y, collider.rotation.z, collider.rotation.w);
  mesh.castShadow = true;
  return mesh;
}

const requestedMode = new URLSearchParams(location.search).get('mode');
// 直し2(その4): 台車の速さの「試し」。?trySpeed=1.5 で、台車の速さを1.5倍にして揺れを見比べられる。
// 既定(何も付けない時)は1倍で、直し1までと同じ。試しの速さでは、試験は回していない。
const trySpeed = Number(new URLSearchParams(location.search).get('trySpeed'));
const carriageSpeedScale = triProfile && Number.isFinite(trySpeed) && trySpeed >= 1 && trySpeed <= 3 ? trySpeed : 1;
const mechanismOptions = requestedMode === 'free-rope-calibration'
  ? { mode: requestedMode }
  : requestedMode === 'safety-stop-calibration'
    ? { mode: 'free-rope-calibration', initialLinearVelocity: { x: 0, y: -20, z: 0 } }
    : { ...(carriageSpeedScale !== 1 ? { carriageSpeedScale } : {}), ...(an2Stage ? { stage: 'an2' } : {}) };
let mechanism = await createMechanism(mechanismOptions);
const debugGeometry = mechanism.debugGeometry();
const ringGroup = new THREE.Group();
for (const collider of debugGeometry.ring) {
  ringGroup.add(capsuleMesh(collider, ringMaterial));
  ringGroup.add(capsuleMesh(collider, wireMaterial));
}
scene.add(ringGroup);

// 直し2: 先が平らな切り口の区間の絵。当たり判定(shapes.js の flatTipDistance)と同じ形:
// 半径 radius の円柱で、先(+y 側)は平らな切り口、角に半径 edge の丸み。根元側は、手前の区間のカプセルの丸みが覆う。
function flatTipMesh(collider, material, edge) {
  const half = collider.halfLength;
  const radius = collider.radius;
  const profile = [new THREE.Vector2(0, half)];
  for (let index = 0; index <= 6; index += 1) {
    const angle = Math.PI / 2 * (1 - index / 6);
    profile.push(new THREE.Vector2(radius - edge + edge * Math.cos(angle), half - edge + edge * Math.sin(angle)));
  }
  profile.push(new THREE.Vector2(radius, -half));
  const mesh = new THREE.Mesh(new THREE.LatheGeometry(profile, 24), material);
  mesh.position.set(collider.translation.x, collider.translation.y, collider.translation.z);
  mesh.quaternion.set(collider.rotation.x, collider.rotation.y, collider.rotation.z, collider.rotation.w);
  mesh.castShadow = true;
  return mesh;
}
const hookGroup = new THREE.Group();
const segmentsPerHook = HOOK_POINTS.length - 1;
debugGeometry.hook.forEach((collider, index) => {
  // 見えているフックは当たり判定の形そのもの(見た目と当たりが同じ形)。
  const flatTip = triProfile && CANE.tipEnd === 'flat' && index % segmentsPerHook === segmentsPerHook - 1;
  hookGroup.add(flatTip ? flatTipMesh(collider, hookMaterial, CANE.tipEdgeRadius) : capsuleMesh(collider, hookMaterial));
  if (!caneProfile && !triProfile) hookGroup.add(capsuleMesh(collider, wireMaterial));
});
scene.add(hookGroup);

if (triProfile) {
  // 第15回: hookGroup が「台」(板+座金3個+フック3本)。物理の台の位置・傾きをそのまま写す。
  // フックのカプセルは台の重心からの位置で入っているので、板と座金も重心からの位置で置く。
  const com = mechanism.platformGeometry.mass.com;
  const triangle = platformTriangle();
  const plateShape = new THREE.Shape();
  // Shape は (x, y) 平面。後で x軸まわりに +90度回すと (x, y) → (x, 0, y) になり、厚みは下(-y)へ伸びる。
  plateShape.moveTo(triangle[0].x - com.x, triangle[0].z - com.z);
  plateShape.lineTo(triangle[1].x - com.x, triangle[1].z - com.z);
  plateShape.lineTo(triangle[2].x - com.x, triangle[2].z - com.z);
  plateShape.closePath();
  const plate = new THREE.Mesh(
    new THREE.ExtrudeGeometry(plateShape, { depth: PLATFORM.thickness, bevelEnabled: false }),
    new THREE.MeshPhysicalMaterial({ color: 0x8fdcff, metalness: 0.1, roughness: 0.08, transparent: true, opacity: 0.45, side: THREE.DoubleSide }),
  );
  plate.rotation.x = Math.PI / 2;
  plate.position.set(0, -com.y, 0);
  plate.receiveShadow = true;
  hookGroup.add(plate);
  const plateEdge = new THREE.LineSegments(
    new THREE.EdgesGeometry(plate.geometry),
    new THREE.LineBasicMaterial({ color: 0x7fe0ff, transparent: true, opacity: 0.95 }),
  );
  plateEdge.rotation.copy(plate.rotation);
  plateEdge.position.copy(plate.position);
  hookGroup.add(plateEdge);
  for (const base of platformHookBases()) {
    const flange = new THREE.Mesh(
      new THREE.CylinderGeometry(CANE.flangeRadius, CANE.flangeRadius, CANE.flangeHeight, 40),
      hookMaterial,
    );
    flange.position.set(base.x - com.x, CANE.flangeHeight / 2 - com.y, base.z - com.z);
    flange.castShadow = true;
    hookGroup.add(flange);
  }

  // 動かない物: 棚(三角の枠)・角の受け金具の壁・上がりすぎ止め・脚。
  // 直し1: 描く形は shapes.js の fixtureSolids() そのもの。リングの当たり判定・めり込みの検査も同じ表を使う
  // (見えている金具 = 当たる金具)。
  const frameMaterial = new THREE.MeshStandardMaterial({ color: 0xc9d3da, metalness: 0.7, roughness: 0.35 });
  // 案2: 上がりすぎ止め(角のひさし)は付けない(蓋=台を大きく開けるため)。当たり判定の表も同じ(mechanism.js)。
  for (const solid of fixtureSolids()) {
    if (an2Stage && solid.kind === 'lip') continue;   // 案2: 上がりすぎ止めは付けない(当たり判定の側も、同じく外してある)
    const shape = new THREE.Shape();
    solid.polygon.forEach((point, index) => (index === 0 ? shape.moveTo(point.x, point.z) : shape.lineTo(point.x, point.z)));
    shape.closePath();
    const mesh = new THREE.Mesh(new THREE.ExtrudeGeometry(shape, { depth: solid.yMax - solid.yMin, bevelEnabled: false }), frameMaterial);
    // Shape の (x, y) → 世界の (x, z)。厚みは yMax から下へ伸びる。
    mesh.rotation.x = Math.PI / 2;
    mesh.position.y = solid.yMax;
    mesh.castShadow = solid.kind !== 'leg';
    mesh.receiveShadow = solid.kind === 'frame';
    scene.add(mesh);
  }
}

if (caneProfile) {
  // 台座(丸い座金)と台(ガラス板)。吊り元の高さと鎖の長さの限界から、リングはここまで下がれない
  // (一番下でも y=0.0132m、台座の上面は 0.011m)ので、当たり判定は付けていない。
  const flange = new THREE.Mesh(
    new THREE.CylinderGeometry(CANE.flangeRadius, CANE.flangeRadius, CANE.flangeHeight, 40),
    hookMaterial,
  );
  flange.position.set(0, CANE.plateTopY + CANE.flangeHeight / 2, 0);
  flange.castShadow = true;
  hookGroup.add(flange);
  const plateThickness = 0.012;
  const plateShape = new THREE.Shape();
  // 写真と同じ三角の台。フックの腕が伸びる +z 側を広くとる。
  plateShape.moveTo(-0.17, 0.09);
  plateShape.lineTo(0.17, 0.09);
  plateShape.lineTo(0, -0.24);
  plateShape.closePath();
  const plate = new THREE.Mesh(
    new THREE.ExtrudeGeometry(plateShape, { depth: plateThickness, bevelEnabled: false }),
    new THREE.MeshPhysicalMaterial({ color: 0x8fdcff, metalness: 0.1, roughness: 0.08, transparent: true, opacity: 0.42 }),
  );
  plate.rotation.x = Math.PI / 2;
  plate.position.set(0, CANE.plateTopY, 0.02);
  plate.receiveShadow = true;
  scene.add(plate);
  const plateEdge = new THREE.LineSegments(
    new THREE.EdgesGeometry(plate.geometry),
    new THREE.LineBasicMaterial({ color: 0x4fc3ff, transparent: true, opacity: 0.85 }),
  );
  plateEdge.rotation.copy(plate.rotation);
  plateEdge.position.copy(plate.position);
  scene.add(plateEdge);
}

const openingLine = new THREE.Line(
  new THREE.BufferGeometry().setFromPoints([
    new THREE.Vector3(HOOK_POINTS[0].x, HOOK_POINTS[0].y, HOOK_POINTS[0].z),
    new THREE.Vector3(HOOK_POINTS.at(-1).x, HOOK_POINTS.at(-1).y, HOOK_POINTS.at(-1).z),
  ]),
  new THREE.LineDashedMaterial({ color: 0xff5a78, dashSize: 0.05, gapSize: 0.035, transparent: true, opacity: 0.7 }),
);
openingLine.computeLineDistances();
if (!caneProfile && !triProfile) hookGroup.add(openingLine);

const hangerCurve = new THREE.CatmullRomCurve3([
  new THREE.Vector3(-0.026, 0.036, 0), new THREE.Vector3(-0.024, 0.01, 0),
  new THREE.Vector3(0, 0, 0), new THREE.Vector3(0.024, 0.01, 0), new THREE.Vector3(0.026, 0.036, 0),
]);
const hanger = new THREE.Mesh(
  new THREE.TubeGeometry(hangerCurve, 24, 0.004, 8, false),
  new THREE.MeshStandardMaterial({ color: 0x2da8ff, metalness: 0.7, roughness: 0.22 }),
);
hanger.castShadow = true;
scene.add(hanger);
const chainBeads = Array.from({ length: CHAIN.maxBeads }, () => {
  const bead = new THREE.Mesh(
    new THREE.SphereGeometry(triProfile ? CHAIN.beadRadiusM * 1.25 : CHAIN.beadRadiusM, 10, 8),
    new THREE.MeshStandardMaterial({ color: 0xdff8ff, metalness: 0.9, roughness: 0.18 }),
  );
  bead.castShadow = true;
  scene.add(bead);
  return bead;
});
// 直し2: クレーンの頭(巻き取り機)。鎖の出口の下端が、物理の吊り元(綱の上の端)。台のある時だけ描く。
// 頭は吊り元と一緒に動く。頭が乗る梁(左右に伸びる)は前後に動き、両端のレール(前後に伸びる)は動かない。
// 絵だけで、当たり判定は無い(輪は鎖で吊られていて、吊り元の高さまで上がれない。試験 r15fix2 がすき間を測る)。
// 四角い部品は、金具と同じ「押し出し」で作る(幅 w・高さ h・奥行き d。中心が原点)。
function slabGeometry(w, h, d) {
  const shape = new THREE.Shape();
  shape.moveTo(-w / 2, -d / 2); shape.lineTo(w / 2, -d / 2); shape.lineTo(w / 2, d / 2); shape.lineTo(-w / 2, d / 2); shape.closePath();
  const geometry = new THREE.ExtrudeGeometry(shape, { depth: h, bevelEnabled: false });
  geometry.rotateX(Math.PI / 2);   // 押し出しの向き(z)を、下向き(-y)へ
  geometry.translate(0, h / 2, 0);
  return geometry;
}
let craneHead = null;
let craneBridge = null;
let craneDrum = null;
if (triProfile) {
  const headMaterial = new THREE.MeshStandardMaterial({ color: 0xf2f4f6, metalness: 0.25, roughness: 0.45 });
  const darkMaterial = new THREE.MeshStandardMaterial({ color: 0x4a5560, metalness: 0.7, roughness: 0.35 });
  const railMaterial = new THREE.MeshStandardMaterial({ color: 0xa8b4bd, metalness: 0.7, roughness: 0.4 });
  craneHead = new THREE.Group();
  const nozzle = new THREE.Mesh(new THREE.CylinderGeometry(CRANE_HEAD.nozzleRadiusM, CRANE_HEAD.nozzleRadiusM, CRANE_HEAD.nozzleLengthM, 20, 1, true), darkMaterial);
  nozzle.material.side = THREE.DoubleSide;
  nozzle.position.y = CRANE_HEAD.nozzleLengthM / 2;
  craneHead.add(nozzle);
  const body = new THREE.Mesh(slabGeometry(CRANE_HEAD.bodyWidthM, CRANE_HEAD.bodyHeightM, CRANE_HEAD.bodyDepthM), headMaterial);
  body.position.y = CRANE_HEAD.nozzleLengthM + CRANE_HEAD.bodyHeightM / 2;
  body.castShadow = true;
  craneHead.add(body);
  // 巻き取りの胴。箱の手前に見える。巻くと回る(回る角度 = 鎖の長さ ÷ 胴の半径)。
  craneDrum = new THREE.Group();
  const drum = new THREE.Mesh(new THREE.CylinderGeometry(CRANE_HEAD.drumRadiusM, CRANE_HEAD.drumRadiusM, CRANE_HEAD.drumWidthM, 24), darkMaterial);
  drum.rotation.z = Math.PI / 2;
  craneDrum.add(drum);
  for (const side of [-1, 1]) {
    const mark = new THREE.Mesh(slabGeometry(0.004, CRANE_HEAD.drumRadiusM * 1.7, 0.006), new THREE.MeshStandardMaterial({ color: 0xffca6c }));
    mark.position.x = side * (CRANE_HEAD.drumWidthM / 2 + 0.002);
    craneDrum.add(mark);
  }
  craneDrum.position.set(0, CRANE_HEAD.nozzleLengthM + CRANE_HEAD.bodyHeightM / 2, CRANE_HEAD.bodyDepthM / 2 + CRANE_HEAD.drumRadiusM * 0.55);
  craneHead.add(craneDrum);
  scene.add(craneHead);
  const railY = LAYOUT.dynamicAnchor.y + CRANE_HEAD.nozzleLengthM + CRANE_HEAD.bodyHeightM + CRANE_HEAD.railHeightM / 2;
  const spanX = LAYOUT.anchorXMax - LAYOUT.anchorXMin + 2 * CRANE_HEAD.railOverhangM;
  const spanZ = LAYOUT.anchorZMax - LAYOUT.anchorZMin + 2 * CRANE_HEAD.railOverhangM;
  craneBridge = new THREE.Mesh(slabGeometry(spanX, CRANE_HEAD.railHeightM, 0.022), railMaterial);
  craneBridge.position.set((LAYOUT.anchorXMax + LAYOUT.anchorXMin) / 2, railY, 0);
  scene.add(craneBridge);
  for (const x of [LAYOUT.anchorXMin - CRANE_HEAD.railOverhangM, LAYOUT.anchorXMax + CRANE_HEAD.railOverhangM]) {
    const rail = new THREE.Mesh(slabGeometry(0.022, CRANE_HEAD.railHeightM, spanZ), railMaterial);
    rail.position.set(x, railY + CRANE_HEAD.railHeightM, (LAYOUT.anchorZMax + LAYOUT.anchorZMin) / 2);
    scene.add(rail);
  }
}
// 案2: 景品(箱)。形は物理の箱(shapes.js の AN2.prize)と同じ寸法。位置と向きは、物理の箱をそのまま写す。
let prizeGroup = null;
if (an2Stage) {
  const spec = AN2.prize;
  const w = spec.halfWidthM * 2; const h = spec.halfHeightM * 2; const d = spec.halfDepthM * 2;
  prizeGroup = new THREE.Group();
  const box = new THREE.Mesh(slabGeometry(w, h, d), new THREE.MeshStandardMaterial({ color: 0xff7a9c, metalness: 0.05, roughness: 0.55 }));
  box.castShadow = true;
  prizeGroup.add(box);
  // リボン(箱の面から0.4mmだけ外。絵だけ)。
  const ribbonMaterial = new THREE.MeshStandardMaterial({ color: 0xffe27a, metalness: 0.2, roughness: 0.4 });
  prizeGroup.add(new THREE.Mesh(slabGeometry(w + 0.0008, h + 0.0008, d * 0.2), ribbonMaterial));
  prizeGroup.add(new THREE.Mesh(slabGeometry(w * 0.2, h + 0.0008, d + 0.0008), ribbonMaterial));
  scene.add(prizeGroup);
}

// 案3の台の上の目印。白色は今離した場合、金色はフックAの狙い所。
// 目印専用のシーンを最後に重ね、透明なガラスや景品にも隠されない。
const aimOverlay = an2Stage ? new THREE.Scene() : null;
let aimMark = null;
let lastAim = null;
let aimGoal = null;
let lastSignalKey = null;
if (an2Stage) {
  const material = new THREE.MeshBasicMaterial({ color: 0xffffff, depthTest: false, depthWrite: false, toneMapped: false });
  aimMark = new THREE.Group();
  for (const [w,d] of [[0.080,0.005],[0.005,0.080]]) {
    aimMark.add(new THREE.Mesh(slabGeometry(w,0.001,d), material));
  }
  aimMark.renderOrder = 100;
  aimOverlay.add(aimMark);
  const goal = new THREE.Mesh(new THREE.TorusGeometry(0.0225, 0.00375, 8, 32), new THREE.MeshBasicMaterial({color:0xffd36b, depthTest:false, depthWrite:false, toneMapped:false}));
  aimGoal = goal;
  goal.rotation.x = Math.PI / 2; goal.position.set(0,0.003,0.052); goal.renderOrder = 99;
  aimOverlay.add(goal);
}

// 案2: 「ピンポーン」の音。景品が落ちた時に1回だけ鳴らす。音の素材は使わず、その場で作る(ミ→ドの2音)。
// スマホは、指で触るまで音を出せない。最初にボタンに触った時に、音の出口を開けておく。
let audioContext = null;
let chimeCount = 0;
function unlockAudio() {
  try {
    const AudioContextClass = window.AudioContext || window.webkitAudioContext;
    if (!AudioContextClass) return;
    audioContext ??= new AudioContextClass();
    if (audioContext.state === 'suspended') audioContext.resume();
  } catch { /* 音が使えない環境では、表示だけ出す */ }
}
function playPingPong() {
  chimeCount += 1;
  if (!audioContext) return;
  const note = (frequency, startS, lengthS) => {
    for (const [multiple, level] of [[1, 0.30], [2, 0.08]]) {
      const oscillator = audioContext.createOscillator();
      const gain = audioContext.createGain();
      oscillator.type = 'sine';
      oscillator.frequency.setValueAtTime(frequency * multiple, startS);
      gain.gain.setValueAtTime(0.0001, startS);
      gain.gain.exponentialRampToValueAtTime(level, startS + 0.015);
      gain.gain.exponentialRampToValueAtTime(0.0001, startS + lengthS);
      oscillator.connect(gain).connect(audioContext.destination);
      oscillator.start(startS);
      oscillator.stop(startS + lengthS + 0.02);
    }
  };
  const now = audioContext.currentTime + 0.03;
  note(659.25, now, 0.5);          // ピン(ミ)
  note(523.25, now + 0.33, 1.0);   // ポーン(ド)
}

// 案2: 3手の進行役。ボタンは、進行役が受け付けた時だけ、物理へ届く。
const session = an2Stage ? createAn3Session() : null;
let game = session;
let rebuilding = false;
let gameView = game ? game.inspect() : null;
let wonShown = false;

const activeControls = new Set();
const inputLog = [];
const buttons = [...document.querySelectorAll('[data-control]')];

function stopAllControls() {
  if (game) { game.releaseActive(); for (const button of buttons) button.setAttribute('aria-pressed', 'false'); return; }
  for (const control of activeControls) mechanism.setControl(control, false);
  activeControls.clear();
  for (const button of buttons) button.setAttribute('aria-pressed', 'false');
}

function setButtonControl(button, active) {
    const control = button.dataset.control;
    if (game) {
      // 案2: 押してよい手かどうかは、進行役が決める。受け付けなかった押しは、何も起こさない。
      if (active) unlockAudio();
      const accepted = active ? game.press(control) : game.release(control);
      if (accepted) {
        inputLog.push({ control, pressed: Boolean(active), simS: mechanism.inspect({ light: true }).elapsed });
        if (inputLog.length > 400) inputLog.shift();
        button.setAttribute('aria-pressed', String(active));
      }
      refreshGameUi(game.inspect());
      return;
    }
    const opposites = { left: ['right'], right: ['left'], up: ['down'], down: ['up'], forward: ['back'], back: ['forward'] };
    for (const opposite of opposites[control] || []) {
      activeControls.delete(opposite);
      mechanism.setControl(opposite, false);
      document.querySelector(`[data-control="${opposite}"]`)?.setAttribute('aria-pressed', 'false');
    }
    if (active) activeControls.add(control); else activeControls.delete(control);
    mechanism.setControl(control, active);
    // 記録用(読むだけ): ボタンが押された・離された時の物理時間。録画の操作記録で、実際の長押しの長さを書くのに使う。
    inputLog.push({ control, pressed: Boolean(active), simS: mechanism.inspect({ light: true }).elapsed });
    if (inputLog.length > 400) inputLog.shift();
    button.setAttribute('aria-pressed', String(active));
}

for (const button of buttons) {
  button.addEventListener('pointerdown', (event) => { button.setPointerCapture(event.pointerId); setButtonControl(button, true); });
  for (const type of ['pointerup', 'pointercancel', 'lostpointercapture']) {
    button.addEventListener(type, () => setButtonControl(button, false));
  }
}
window.addEventListener('blur', stopAllControls);
// 案2のキー: ←→ = 左右、↑ = 後ろへ(奥)、↓ = 前へ(手前)、スペース = 下げる。案1(?stage=an1)は、元のまま。
const keyControls = an2Stage
  ? { ArrowLeft: 'left', ArrowRight: 'right', ArrowUp: 'back', ArrowDown: 'forward', ' ': 'down', w: 'back', s: 'forward' }
  : { ArrowLeft: 'left', ArrowRight: 'right', ArrowUp: 'up', ArrowDown: 'down', w: 'forward', s: 'back' };
window.addEventListener('keydown', (event) => { const c = keyControls[event.key]; if (c && an2Stage) event.preventDefault(); if (c && !event.repeat) setButtonControl(document.querySelector(`[data-control="${c}"]`), true); });
window.addEventListener('keyup', (event) => { const c = keyControls[event.key]; if (c) setButtonControl(document.querySelector(`[data-control="${c}"]`), false); });

const resetButton = document.querySelector('#reset');
resetButton.addEventListener('click', async () => {
  if (an2Stage && (rebuilding || session.inspect().screen === 'playing')) return;
  rebuilding = an2Stage;
  resetButton.disabled = true;
  for (const button of buttons) button.disabled = true;
  stopAllControls();
  if (an2Stage) {
    const previous = mechanism;
    try { mechanism = await createMechanism(mechanismOptions); }
    catch (error) { rebuilding = false; resetButton.disabled = false; return; }
    previous.dispose();
  } else {
    mechanism.dispose();
    mechanism = await createMechanism(mechanismOptions);
  }
  activeControls.clear();
  for (const button of buttons) {
    button.setAttribute('aria-pressed', 'false');
    button.disabled = false;
  }
  resetButton.disabled = false;
  if (an2Stage) {
    // 案2: 台を直す(景品を置き直し、輪を元の位置へ)。進行役も最初から。
    session.start(mechanism);
    shownGameKey = ''; 
    wonShown = false;
    refreshGameUi(game.inspect());
  }
  rebuilding = false;
});

// 案2: ボタンの見た目(今の手だけ押せる)と、案内の文。
const guide = document.querySelector('#guide');
let shownGameKey = '';
function refreshGameUi(view) {
  const enteringDepth = view.phase === 'z' && gameView?.phase !== 'z';
  gameView = view;
  if (enteringDepth) selectView('top');
  const key = `${view.screen}|${view.plays}|${view.phase}|${view.round}|${view.active}|${view.reason}`;
  if (key === shownGameKey) return;
  shownGameKey = key;
  const stepOf = { left: 'x', right: 'x', forward: 'z', back: 'z', down: 'down' };
  for (const button of buttons) {
    const control = button.dataset.control;
    if (!(control in stepOf)) continue;
    const mine = stepOf[control] === view.phase;
    button.disabled = !(view.canPress[control] || view.active === control);
    button.classList.toggle('now', mine && (view.active === null || view.active === control));
    button.classList.toggle('used', Boolean(view.used[stepOf[control]]));
  }
  if (guide) guide.textContent = view.screen === 'start' ? '白い十字を金色の小丸へ合わせよう' : view.screen === 'result' ? (view.result === 'win' ? '当たり！ 景品ゲット' : view.result === 'held' ? '今回は取れませんでした' : 'はずれ。次は十字を小丸へ！') : `${view.plays + 1}回目　${an2Message(view)}`;
  document.querySelector('#play-count').textContent = `遊んだ回数 ${view.plays} ／ 取れた数 ${view.wins}`;
  document.querySelector('#start-card').hidden = view.screen !== 'start';
  document.querySelector('#result-card').hidden = view.screen !== 'result';
  document.querySelector('#result-text').textContent = view.result === 'win' ? '当たり！' : '今回は取れませんでした';
  resetButton.hidden = view.screen !== 'result';
  resetButton.disabled = view.screen !== 'result';
  document.querySelector('.control-grid').hidden = view.screen !== 'playing';
  const ended = view.phase === 'won' || view.phase === 'held';
  resetButton.classList.toggle('now', ended);
  document.body.dataset.phase = view.phase;
}
if (an2Stage) {
  const labels = { left: '① ← 左', right: '① 右 →', forward: '② 前へ', back: '② 後ろへ', down: '③ ↓ 下げる' };
  for (const button of buttons) {
    if (labels[button.dataset.control]) button.textContent = labels[button.dataset.control];
    if (button.dataset.control === 'up') button.hidden = true;   // 上げるのは自動
  }
  resetButton.textContent = 'もう一回';
  document.querySelector('.controls').append(resetButton);
  document.body.classList.add('an3');
  document.title = 'リングクレーン';
  document.querySelector('h1').textContent = 'リングクレーン';
  document.querySelector('.eyebrow').textContent = '3手でチャレンジ';
  document.querySelector('#play-count').hidden = false;
  document.querySelector('#aim-help').hidden = false;
  document.querySelector('#start-card p:nth-child(2)').textContent = '白い十字で狙い、小丸が光ったら離す。';
  document.querySelector('#aim-help').innerHTML = '①左右・②前後とも、小丸が光ったら指を離す<br>白い十字＝予測 ／ ②は自動で上面へ';
  document.querySelector('#start-play').addEventListener('click', () => { unlockAudio(); session.start(mechanism); refreshGameUi(session.inspect()); });
  document.addEventListener('pointerdown', unlockAudio, { once: true });
  document.body.classList.add('an2');
  refreshGameUi(game.inspect());
}

let selectedView = triProfile && new URLSearchParams(location.search).get('view') || 'front';
if (!cameraPositions[selectedView]) selectedView = 'front';
document.querySelectorAll('[data-view]').forEach((item) => {
  if (!cameraPositions[item.dataset.view]) item.hidden = true;
  item.classList.toggle('selected', item.dataset.view === selectedView);
});
function selectView(name) {
  selectedView = name;
  document.querySelectorAll('[data-view]').forEach((item) => item.classList.toggle('selected', item.dataset.view === name));
}
document.querySelectorAll('[data-view]').forEach((button) => button.addEventListener('click', () => selectView(button.dataset.view)));

function resize() {
  const bounds = canvas.getBoundingClientRect();
  renderer.setSize(Math.max(1, bounds.width), Math.max(1, bounds.height), false);
  camera.aspect = bounds.width / bounds.height;
  camera.updateProjectionMatrix();
}
window.addEventListener('resize', resize);
resize();

const cameraTarget = triProfile
  ? new THREE.Vector3(CAMERA_VIEWS.target.x, CAMERA_VIEWS.target.y, CAMERA_VIEWS.target.z)
  : caneProfile ? new THREE.Vector3(0.02, 0.15, 0.06) : new THREE.Vector3(0.02, 0.27, 0.04);
const cameraGoal = new THREE.Vector3();
let lastState = mechanism.inspect();
let last = performance.now();
// engagedは②から残ることがある。③の押下と実際の繰り出しを両方見る。
function aimVisible(view) {
  return view.screen === 'playing' && (['x','z'].includes(view.phase) || (view.phase === 'down' && !(view.active === 'down' && view.lowering)));
}
// 表示用の早めの合図。①は左右、②は前後だけを見る。
function aimSignal(view, aim) {
  if (!aim || view.screen !== 'playing' || !['x','z'].includes(view.phase)) return false;
  const leadM = 0.012; // 9候補で最多8/12。より早い16〜52mmは当たりが減った。
  const error = view.phase === 'x' ? aim.x : aim.z - 0.052;
  const direction = ({left:-1,right:1,forward:1,back:-1})[view.active] || 0;
  if (!direction) return Math.abs(error) <= 0.012;
  const aheadM = -error * direction;
  return aheadM >= -0.012 && aheadM <= leadM;
}
function aimSignalText(view, aim, ready) {
  const cue = ready ? `${view.phase === 'x' ? '①' : '②'} 合図！ 指を離す` : '小丸が光ったら、指を離す';
  return view.phase === 'z' && aim && Math.abs(aim.x) > 0.012
    ? `${cue}。左右は少しずれています。前後だけ合わせて` : cue;
}
function updateAimSignal(view) {
  const ready = aimMark.visible && aimSignal(view, lastAim);
  aimGoal.scale.setScalar(ready ? 1.4 : 1);
  aimGoal.material.color.setHex(ready ? 0xb6ff45 : 0xffd36b);
  const signal = document.querySelector('#aim-signal');
  const sideways = view.phase === 'z' && lastAim && Math.abs(lastAim.x) > 0.012;
  const key = `${view.phase}|${ready}|${aimMark.visible}|${Boolean(sideways)}`;
  if (key === lastSignalKey) return;
  lastSignalKey = key;
  signal.hidden = !aimMark.visible || !['x','z'].includes(view.phase);
  signal.classList.toggle('ready', ready);
  signal.textContent = aimSignalText(view, lastAim, ready);
}
function animate(now) {
  requestAnimationFrame(animate);
  const delta = Math.min((now - last) / 1000, FIXED_DT * 8);
  last = now;
  if (!rebuilding) mechanism.advanceFrame(delta);
  const state = mechanism.inspect({ light: true });
  lastState = state;
  if (game) {
    refreshGameUi(game.update(state));
    aimMark.visible = aimVisible(gameView);
    if (aimMark.visible) { lastAim = predictAim(mechanism); aimMark.position.set(lastAim.x, lastAim.y, lastAim.z); }
    updateAimSignal(gameView);
    // 景品が落ちた合図: 「ピンポーン」の音と表示を、1回だけ出す。
    if (state.prize.fallen && !wonShown) { wonShown = true; playPingPong(); }
    const prizePose = mechanism.renderPrizePose();
    prizeGroup.position.set(prizePose.translation.x, prizePose.translation.y, prizePose.translation.z);
    prizeGroup.quaternion.set(prizePose.rotation.x, prizePose.rotation.y, prizePose.rotation.z, prizePose.rotation.w);
    const prizeText = document.querySelector('#prize');
    if (prizeText) prizeText.textContent = state.prize.fallen ? '景品: 落ちた' : state.prize.onPlate ? '景品: 台の上' : '景品: 動いている';
  }
  const pose = mechanism.renderPose();
  ringGroup.position.set(pose.translation.x, pose.translation.y, pose.translation.z);
  ringGroup.quaternion.set(pose.rotation.x, pose.rotation.y, pose.rotation.z, pose.rotation.w);
  const platformPose = mechanism.renderPlatformPose();
  if (platformPose) {
    hookGroup.position.set(platformPose.translation.x, platformPose.translation.y, platformPose.translation.z);
    hookGroup.quaternion.set(platformPose.rotation.x, platformPose.rotation.y, platformPose.rotation.z, platformPose.rotation.w);
  }
  const start = new THREE.Vector3(state.suspension.craneAnchorWorld.x, state.suspension.craneAnchorWorld.y, state.suspension.craneAnchorWorld.z);
  const ringAnchorOffset = rotateVector(RING_ANCHOR_LOCAL, pose.rotation);
  const end = new THREE.Vector3(
    pose.translation.x + ringAnchorOffset.x,
    pose.translation.y + ringAnchorOffset.y,
    pose.translation.z + ringAnchorOffset.z,
  );
  hanger.position.copy(start);
  if (triProfile) {
    // 直し2: 鎖は、物理の綱の長さ(chainLength)だけ描く。玉の間隔は決まっていて、巻き取った分の玉は頭の中に入って見えない。
    hanger.visible = false;
    const chain = chainBeadPositions(start, end, state.suspension.chainLength);
    chainBeads.forEach((bead, index) => {
      const at = chain.beads[index];
      bead.visible = Boolean(at);
      if (at) bead.position.set(at.x, at.y, at.z);
    });
    craneHead.position.copy(start);
    craneBridge.position.z = start.z;
    craneDrum.rotation.x = state.suspension.chainLength / CRANE_HEAD.drumRadiusM;
    const chainText = document.querySelector('#chain');
    if (chainText) chainText.textContent = `鎖 ${(state.suspension.chainLength * 100).toFixed(1)} cm（頭の中に玉${chain.woundBeads}個）`;
  } else {
    const slack = Math.max(0, state.suspension.chainLength - state.suspension.distance);
    chainBeads.forEach((bead, index) => {
      const amount = index / (chainBeads.length - 1);
      bead.position.lerpVectors(start, end, amount);
      bead.position.y -= Math.min(0.18, slack * 0.75) * 4 * amount * (1 - amount);
    });
  }
  document.querySelector('#physics').textContent = `${state.physicsSteps} step / 120 Hz`;
  document.querySelector('#outcome').textContent = ({
    'no-contact': '無接触', approach: '接近', 'tip-slide': '先端滑り', 'mid-lift-slip': '途中外れ', hold: '保持', 'physical-anomaly': '物理異常',
  })[state.outcome];
  document.querySelector('#contact').textContent = `接触 ${state.contacts.filter((event) => event.type === 'begin').length}件`;
  document.querySelector('#force').textContent = `実接触 ${state.metrics.activeManifoldContacts}点 / 最大 ${state.metrics.maxContactForceN.toFixed(3)} N`;
  const resting = state.ring.linearSpeedMps <= 0.01 && state.ring.angularSpeedRadps <= 0.1;
  document.querySelector('#speed').textContent = `速さ ${state.ring.linearSpeedMps.toFixed(3)} m/s${resting ? '（静止）' : ''}`;
  // 直し3: 台のある時は、フックの太さも入れた判定(深い・浅い・輪の外)を出す。
  document.querySelector('#thread').textContent = triProfile
    ? ({
      deep: `フック${state.aperture.engagedHook}が輪を貫いている（深い）`,
      shallow: `フック${state.aperture.engagedHook}の先だけ輪の中（浅い）`,
      none: 'フックは輪の外',
    })[state.aperture.grade]
    : state.aperture.armThroughHole ? `フック${state.aperture.hook || ''}が輪の中` : 'フックは輪の外';
  if (state.platform) {
    // 台の表示。合図は表示だけで、物理には何も返さない。
    const platformState = state.platform;
    const liftMm = Math.max(0, platformState.liftM * 1000);
    document.querySelector('#lift').textContent = `台の浮き ${liftMm.toFixed(1)} mm${platformState.onShelf ? '（棚の上）' : ''}`;
    const signal = platformState.liftSignal;
    const banner = document.querySelector('#lift-signal');
    banner.textContent = signal.success
      ? `持ち上げ成功（${signal.successAtS.toFixed(1)}秒）`
      : signal.holdS > 0 ? `3cm以上 ${signal.holdS.toFixed(1)}秒…` : '持ち上げ: まだ';
    banner.classList.toggle('success', signal.success);
    // 案2: 大きい表示は「景品が落ちた時」だけ(ピンポーン)。案1は、持ち上げの合図で出す。
    const bigBanner = document.querySelector('#success-banner');
    if (an2Stage) {
      bigBanner.textContent = 'ピンポーン！ 景品ゲット';
      bigBanner.hidden = !wonShown;
    } else bigBanner.hidden = !signal.success;
  }
  document.querySelector('#depth').textContent = `最大めり込み ${(state.audit.maxDepth * 1000).toFixed(2)} mm`;
  document.querySelector('#energy-audit').textContent = state.energyAudit.status === 'unconfirmed'
    ? '監査未確定'
    : '監査状態不明';
  document.querySelector('#events').textContent = state.contacts.length
    ? state.contacts.map((event) => `${event.at.toFixed(3)}s ${event.type} (${event.source})`).join('\n')
    : 'まだ接触していません。';
  const contactNow = state.metrics.activeManifoldContacts > 0;
  ringMaterial.emissive.setHex(contactNow ? 0x8a1430 : 0x000000);
  // 縦長のスマホ画面では、同じ向きのまま注視点へ寄って大きく見せる。
  const closeness = triProfile ? (camera.aspect < 1 ? CAMERA_VIEWS.phoneCloseness : CAMERA_VIEWS.wideCloseness) : camera.aspect < 1 ? 0.7 : 1;
  const closeTop = an2Stage && selectedView === 'top' && canvas.clientWidth <= 480 && camera.aspect > 1.3;
  const lookAt = closeTop ? new THREE.Vector3(0, 0.22, 0.13) : cameraTarget;
  if (closeTop) cameraGoal.set(0, 1.55, 0.68);
  else cameraGoal.copy(cameraPositions[selectedView]).sub(cameraTarget).multiplyScalar(closeness).add(cameraTarget);
  camera.position.lerp(cameraGoal, 0.09);
  camera.lookAt(lookAt);
  renderer.render(scene, camera);
  if (an2Stage) {
    renderer.autoClear = false;
    renderer.clearDepth();
    renderer.render(aimOverlay, camera);
    renderer.autoClear = true;
  }
}
requestAnimationFrame(animate);

// last(): 直近の描画で画面に出した値をそのまま返す(記録用の読み取り専用)。
window.__g1 = {
  inspect: () => mechanism.inspect(), last: () => lastState, reset: () => resetButton.click(), inputs: () => inputLog.slice(),
  // 案2(読むだけ): 進行役の状態・できごと、「ピンポーン」を鳴らした回数、音の出口の状態。
  stage: an2Stage ? 'an3' : 'an1',
  aim: () => lastAim && ({ ...lastAim }),
  aimSignal: () => an2Stage && aimMark.visible && aimSignal(gameView, lastAim),
  game: () => (game ? game.inspect() : null),
  gameEvents: () => (game ? game.events() : []),
  chimes: () => ({ count: chimeCount, audio: audioContext ? audioContext.state : 'none' }),
};
if (caneProfile || triProfile) document.querySelector('.hook-dot')?.style.setProperty('background', '#e8edf2');
if (!triProfile) {
  for (const id of ['#lift', '#lift-signal']) document.querySelector(id)?.setAttribute('hidden', '');
  const label = document.querySelector('#hook-label');
  if (label) label.textContent = '固定フック';
}
if (carriageSpeedScale !== 1) {
  const note = document.querySelector('.eyebrow');
  if (note) note.textContent += ` ／ 試し: 台車の速さ ${carriageSpeedScale}倍（試験なし）`;
}
document.body.dataset.ready = 'true';
