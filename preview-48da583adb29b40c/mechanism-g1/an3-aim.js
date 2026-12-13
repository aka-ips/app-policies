// 表示専用の小振幅振り子予測。実物の位置・力・制御を変更しない。
// 今離し、次の手をすぐ終えて下げたとき、輪の中心が y=0.19m を通る位置。
// この高さは輪の下縁がフックの先に届き始める高さ。接触後の動きは予測しない。
export const AIM_HEIGHT_M = 0.19;
export function predictAim(mechanism) {
  const s = mechanism.inspect({ light: true });
  const a = { ...s.anchor };
  const p = { ...mechanism.bodies.ring.translation() };
  const v = { ...mechanism.bodies.ring.linvel() };
  const av = { ...mechanism.bodies.anchor.linvel() };
  const dt = 1 / 240;
  let length = Math.max(0.1, a.y - p.y);
  let spoolSpeed = 0;
  let time = 0;
  // 横の惰性が止まるまでは下げ始めない（案2の進行役と同じ）。
  while (time < 3) {
    const stopped = Math.hypot(av.x, av.z) < 0.001;
    if (stopped) spoolSpeed = Math.min(0.12, spoolSpeed + s.drive.maxAccelerationMps2 * dt);
    const nextLength = Math.min(a.y - AIM_HEIGHT_M, length + spoolSpeed * dt);
    for (const axis of ['x', 'z']) {
      av[axis] -= Math.sign(av[axis]) * Math.min(Math.abs(av[axis]), 0.35 * dt);
      a[axis] += av[axis] * dt;
      const relative = p[axis] - a[axis];
      // 鎖の繰り出しで揺れの角速度が減る項も含める。
      const lengthRate = (nextLength - length) / dt;
      v[axis] += (-9.81 / length * relative - (s.drive.linearDamping + lengthRate / length) * (v[axis] - av[axis])) * dt;
      p[axis] += v[axis] * dt;
    }
    length = nextLength;
    time += dt;
    if (length >= a.y - AIM_HEIGHT_M - 1e-6) break;
  }
  return { x: p.x, z: p.z, y: 0.002, arrivalS: time, referenceHeightM: AIM_HEIGHT_M };
}
