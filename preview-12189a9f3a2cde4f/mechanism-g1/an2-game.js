// 案2(2026-12-13): 本物のクレーンゲームと同じ「3手」の進行役。
//
//   1手目: 左右(← か → のどちらかを、1回だけ)
//   2手目: 前後(前へ か 後ろへ のどちらかを、1回だけ)
//   3手目: 下げる(1回だけ)
//   どの手も、押している間だけ動く。離すと、その手は終わる(やり直せない)。
//   下げた後は、自動で上げる。掛かっていなければ、自動で元の位置へ戻り、次の回になる。
//   掛かっていれば、巻き上げの上限まで高く上げる。景品が落ちたら「当たり」。
//
// ここは「どのボタンを、いつ押してよいか」を決めるだけ。物は動かさない。
// 物理へ出すのは、案1と同じ6つのボタン(left/right/forward/back/up/down)の、押す・離すだけ。
// 輪・台・景品の位置や速さには、触れない。
import { AN2 } from './shapes.js';

const AXIS = Object.freeze({ left: 'x', right: 'x', forward: 'z', back: 'z', down: 'down' });
export const AN2_GAME = Object.freeze({
  raisePauseS: 0.4,          // 下げ終わってから、上げ始めるまでの間
  carriageStoppedMps: 0.001, // 台車が「止まった」とみなす速さ
  stallS: 1.0,               // 巻き上げが進まない(すべり継手がすべる)のが、これだけ続いたら、上げ終わり
  stallProgressM: 0.0005,
  judgeS: 2.5,               // 上げ終わってから、景品が落ちるのを待つ長さ
  liftedM: 0.005,            // 台が「浮いている」とみなす高さ
  raiseTimeoutS: 14,
  returnTimeoutS: 15,
  homeToleranceM: 0.003,     // 元の位置に「戻った」とみなす、ずれ
  carriageAccelerationMps2: 0.35,   // mechanism.js の CONTROL_ACCELERATION と同じ値(止まるまでの長さの計算に使う)
  nextRoundPauseS: 0.3,
});

export function createAn2Game(mechanism, { home = AN2.homeAnchor, travelSpoolLengthM = AN2.travelSpoolLengthM, onEvent = null } = {}) {
  const game = {
    phase: 'x',            // x → z → down → raising → judging → returning → x …。終わりは won / held
    round: 1,
    active: null,          // 今、押されているボタン
    engaged: false,        // 「下げる」を物理へ出したか(台車が止まってから出す)
    used: { x: null, z: null, down: null },   // 各手で使ったボタンと、押していた長さ
    pressedAtS: null,
    phaseAtS: 0,
    outcome: null,         // 'win' | 'miss' | 'held'
    reason: null,
    history: [],           // 終わった回の記録
    events: [],
    mechanismControls: { left: false, right: false, forward: false, back: false, up: false, down: false },
    lastAnchor: null,
    lastAtS: null,
    anchorSpeed: { x: 0, z: 0 },
    stall: { sinceS: null, spoolM: null },
    returning: { x: 'go', z: 'go' },
    prizeFallenSeen: false,
    lastState: null,
  };

  const emit = (type, detail = {}) => {
    const event = { type, atS: game.lastAtS ?? 0, round: game.round, ...detail };
    game.events.push(event);
    if (game.events.length > 400) game.events.shift();
    if (onEvent) onEvent(event);
  };
  const drive = (control, pressed) => {
    if (game.mechanismControls[control] === pressed) return;
    game.mechanismControls[control] = pressed;
    mechanism.setControl(control, pressed);
  };
  const releaseAll = () => { for (const control of Object.keys(game.mechanismControls)) drive(control, false); };
  const enter = (phase) => { game.phase = phase; game.phaseAtS = game.lastAtS ?? 0; emit('phase', { phase }); };

  function canPress(control) {
    return game.active === null && AXIS[control] === game.phase;
  }

  // ボタンを押した。受け付けたら true。受け付けない時(その手ではない・もう使った・他を押している)は、何もしない。
  function press(control) {
    if (!(control in AXIS) || !canPress(control)) {
      emit('refused', { control, phase: game.phase });
      return false;
    }
    game.active = control;
    game.pressedAtS = game.lastAtS ?? 0;
    game.engaged = false;
    // 左右・前後は、すぐ動かす。下げるは、台車が止まってから(update で出す)。動く時は鎖を短いままにする。
    if (control !== 'down') { drive(control, true); game.engaged = true; }
    emit('press', { control });
    return true;
  }

  // ボタンを離した。その手は終わり、次の手へ進む。
  function release(control) {
    if (game.active !== control) return false;
    drive(control, false);
    const heldS = (game.lastAtS ?? 0) - game.pressedAtS;
    game.used[AXIS[control]] = { control, heldS };
    game.active = null;
    emit('release', { control, heldS });
    if (game.phase === 'x') enter('z');
    else if (game.phase === 'z') enter('down');
    else if (game.phase === 'down') {
      game.stall = { sinceS: null, spoolM: null };
      enter('raising');
    }
    return true;
  }

  // 押している物を、全部離す(画面が隠れた時など)。
  function releaseActive() {
    if (game.active) release(game.active);
  }

  function finishRound(outcome, reason) {
    game.outcome = outcome;
    game.reason = reason;
    game.history.push({ round: game.round, outcome, reason, used: { ...game.used }, atS: game.lastAtS });
    emit('round-end', { outcome, reason });
  }

  // 元の位置へ戻す: 1つの軸について、押す向きを決める。止まるまでに進む長さ(v²/2a)を見て、手前で離す。
  function steerHome(axis, error, speed) {
    const negative = axis === 'x' ? 'left' : 'back';
    const positive = axis === 'x' ? 'right' : 'forward';
    const stopDistance = speed * speed / (2 * AN2_GAME.carriageAccelerationMps2);
    const moving = Math.abs(speed) > AN2_GAME.carriageStoppedMps;
    let want = 0;
    if (game.returning[axis] === 'go') {
      if (Math.abs(error) <= Math.max(stopDistance, 0.0004)) game.returning[axis] = 'coast';
      else want = Math.sign(error);
    } else if (game.returning[axis] === 'coast' && !moving) {
      // 止まった。ずれが大きければ、もう1回寄せる。
      game.returning[axis] = Math.abs(error) > AN2_GAME.homeToleranceM ? 'go' : 'done';
    }
    drive(negative, want < 0);
    drive(positive, want > 0);
  }

  // 毎コマ(または毎刻み)呼ぶ。state は mechanism.inspect({ light: true }) の結果。
  function update(state = mechanism.inspect({ light: true })) {
    const atS = state.elapsed;
    const anchor = state.suspension.craneAnchorWorld;
    if (game.lastAnchor && atS > game.lastAtS) {
      const dt = atS - game.lastAtS;
      game.anchorSpeed = { x: (anchor.x - game.lastAnchor.x) / dt, z: (anchor.z - game.lastAnchor.z) / dt };
    }
    if (!game.lastAnchor || atS > game.lastAtS) { game.lastAnchor = { x: anchor.x, z: anchor.z }; game.lastAtS = atS; }
    game.lastState = state;
    const carriageStopped = Math.hypot(game.anchorSpeed.x, game.anchorSpeed.z) < AN2_GAME.carriageStoppedMps;
    const spool = state.drive.spoolLengthM;
    const fallen = Boolean(state.prize && state.prize.fallen);
    if (fallen && !game.prizeFallenSeen) {
      game.prizeFallenSeen = true;
      emit('prize-fallen', { phase: game.phase });
    }
    if (state.safety.stopped && game.phase !== 'held' && game.phase !== 'won') {
      releaseAll();
      game.active = null;
      finishRound('held', 'safety-stop');
      enter('held');
      return inspect();
    }

    if (game.phase === 'down') {
      if (game.active === 'down' && !game.engaged && carriageStopped) { drive('down', true); game.engaged = true; emit('lowering'); }
    } else if (game.phase === 'raising') {
      const sincePhase = atS - game.phaseAtS;
      if (sincePhase >= AN2_GAME.raisePauseS) drive('up', true);
      // 景品が落ちたら、巻き上げを止めて「当たり」。
      if (fallen) {
        drive('up', false);
        finishRound('win', 'prize-fallen');
        enter('won');
        return inspect();
      }
      if (game.mechanismControls.up) {
        const atTop = spool <= travelSpoolLengthM + 1e-6;
        if (game.stall.spoolM === null || game.stall.spoolM - spool > AN2_GAME.stallProgressM) game.stall = { sinceS: atS, spoolM: spool };
        const stalled = atS - game.stall.sinceS >= AN2_GAME.stallS;
        if (atTop || stalled || sincePhase > AN2_GAME.raiseTimeoutS) {
          drive('up', false);
          emit('raise-end', { atTop, stalled, spoolM: spool, liftM: state.platform.liftM });
          enter('judging');
        }
      }
    } else if (game.phase === 'judging') {
      const lifted = state.platform.liftM > AN2_GAME.liftedM;
      if (fallen) {
        finishRound('win', 'prize-fallen');
        enter('won');
      } else if (!lifted && spool <= travelSpoolLengthM + 1e-6) {
        // 掛かっていない。元の位置へ戻る。
        game.returning = { x: 'go', z: 'go' };
        enter('returning');
      } else if (atS - game.phaseAtS >= AN2_GAME.judgeS) {
        if (lifted) {
          // 台は浮いたままだが、景品は落ちなかった。輪が掛かったままなので、戻らない。
          finishRound('held', 'lifted-but-prize-stayed');
          enter('held');
        } else {
          // 途中で外れて、台は棚に戻った。上まで巻き直してから戻る。
          game.stall = { sinceS: null, spoolM: null };
          enter('raising');
        }
      }
    } else if (game.phase === 'returning') {
      steerHome('x', home.x - anchor.x, game.anchorSpeed.x);
      steerHome('z', home.z - anchor.z, game.anchorSpeed.z);
      if (fallen) {
        releaseAll();
        finishRound('win', 'prize-fallen');
        enter('won');
      } else if (game.returning.x === 'done' && game.returning.z === 'done') {
        releaseAll();
        finishRound('miss', 'returned-home');
        enter('rest');
      } else if (atS - game.phaseAtS > AN2_GAME.returnTimeoutS) {
        releaseAll();
        finishRound('held', 'return-timeout');
        enter('held');
      }
    } else if (game.phase === 'rest') {
      if (atS - game.phaseAtS >= AN2_GAME.nextRoundPauseS) {
        game.round += 1;
        game.used = { x: null, z: null, down: null };
        game.outcome = null;
        game.reason = null;
        enter('x');
      }
    }
    return inspect();
  }

  function inspect() {
    return {
      phase: game.phase,
      round: game.round,
      active: game.active,
      lowering: game.phase === 'down' && game.engaged,
      used: { x: game.used.x && { ...game.used.x }, z: game.used.z && { ...game.used.z }, down: game.used.down && { ...game.used.down } },
      canPress: {
        left: canPress('left'), right: canPress('right'), forward: canPress('forward'), back: canPress('back'), down: canPress('down'),
      },
      outcome: game.outcome,
      reason: game.reason,
      controls: { ...game.mechanismControls },
      history: game.history.map((item) => ({ ...item })),
    };
  }

  return { press, release, releaseActive, update, inspect, events: () => game.events.map((event) => ({ ...event })) };
}

// 画面に出す文(進行役の状態 → 日本語)。スマホの1行に入る長さにする。
export function an2Message(view) {
  switch (view.phase) {
    case 'x': return view.active ? '① 左右：離すと、横が決まる' : '① 左右：← か → を長押し（1回だけ）';
    case 'z': return view.active ? '② 前後：離すと、奥行きが決まる' : '② 前後：どちらかを長押し（1回だけ）';
    case 'down': return view.active ? '③ 下げる：離すと、自動で上がる' : '③ 下げる：長押しの間、下がる（1回だけ）';
    case 'raising': return '自動で上げています…';
    case 'judging': return '上げ終わり。景品を見ています…';
    case 'returning': return '自動で元の位置へ戻っています…';
    case 'rest': return 'はずれ。「もう一回」を押す';
    case 'won': return 'ピンポーン！ 景品が落ちました';
    case 'held': return view.reason === 'lifted-but-prize-stayed'
      ? '台は上がったが、景品は落ちなかった'
      : '止まりました。「もう一回」を押す';
    default: return '';
  }
}
