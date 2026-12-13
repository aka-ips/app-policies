const clamp = (value, minimum, maximum) => Math.max(minimum, Math.min(maximum, value));

export function createReelController({
  initialLengthM,
  minimumLengthM,
  maximumLengthM,
  maximumSpeedMps,
  accelerationMps2,
}) {
  let commandedLengthM = clamp(initialLengthM, minimumLengthM, maximumLengthM);
  let speedMps = 0;
  let controlState = 'stopped-hold';
  let previousDirection = 0;

  function inspect() {
    return {
      commandedLengthM,
      speedMps,
      controlState,
      driveActive: controlState === 'winding' || controlState === 'payout',
    };
  }

  function step({ up, down, dtS, actualLengthM }) {
    const actual = clamp(actualLengthM, minimumLengthM, maximumLengthM);
    const direction = Number(Boolean(down)) - Number(Boolean(up));
    if (direction === 0) {
      commandedLengthM = actual;
      speedMps = 0;
      controlState = 'stopped-hold';
      previousDirection = 0;
      return inspect();
    }

    if (previousDirection === 0 || previousDirection !== direction) {
      commandedLengthM = actual;
      speedMps = 0;
    }
    const targetSpeedMps = direction * maximumSpeedMps;
    const maximumChangeMps = accelerationMps2 * dtS;
    speedMps += clamp(targetSpeedMps - speedMps, -maximumChangeMps, maximumChangeMps);
    const nextCommandM = clamp(commandedLengthM + speedMps * dtS, minimumLengthM, maximumLengthM);
    const saturated = nextCommandM === minimumLengthM && speedMps < 0
      || nextCommandM === maximumLengthM && speedMps > 0;
    commandedLengthM = nextCommandM;
    if (saturated) {
      speedMps = 0;
      controlState = direction < 0 ? 'saturated-minimum' : 'saturated-maximum';
    } else {
      controlState = direction < 0 ? 'winding' : 'payout';
    }
    previousDirection = direction;
    return inspect();
  }

  function synchronize({ actualLengthM, overloadSlip = false }) {
    commandedLengthM = clamp(actualLengthM, minimumLengthM, maximumLengthM);
    if (overloadSlip) {
      speedMps = 0;
      controlState = 'overload-slip';
      previousDirection = 0;
    }
    return inspect();
  }

  function stop({ actualLengthM }) {
    commandedLengthM = clamp(actualLengthM, minimumLengthM, maximumLengthM);
    speedMps = 0;
    controlState = 'stopped-hold';
    previousDirection = 0;
    return inspect();
  }

  return { inspect, step, stop, synchronize };
}
