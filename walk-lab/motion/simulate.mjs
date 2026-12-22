// One MuJoCo controller and recorder for both the console tests and Motion Lab.
// Calls yield only progress. The generator returns the final metrics and frames.
export function* simulate(
  { G, MotionPlayer, ZmpWalk, pairsAt },
  motion,
  {
    tiltGain = 0.8,
    rateGain = 0.08,
    comGain = 0.8,
    legKp = 30,
    legKd = 0.6,
    armKp = 8,
    armKd = 0.2,
    tauMax = 4,
    hold = 1.5,
    record = false,
    recordEvery = 8,
    feedback = true,
    probe = null,
    world = G,
    onStep = null,
    stance = null,
    selfCheck = false,
  } = {},
) {
  const sim = world.SIM;
  sim.resetData();
  sim.qfrc_applied.fill(0);
  sim.xfrc_applied.fill(0);
  const J = G.JOINTS,
    mi = J.map((j) => motion.joints.indexOf(j));
  // start pose: the motion's first frame, or a walking stance
  let targets, pose;
  if (stance) {
    const w = new ZmpWalk(G.XML, stance);
    targets = Object.fromEntries(J.map((j) => [j, G.HOME[j] ?? 0]));
    Object.assign(targets, w.process([0, 0, 0]));
    const lean = stance.bodyTilt ?? 0.35;
    pose = [0, 0, 0.3, Math.cos(lean / 2), 0, Math.sin(lean / 2), 0];
  } else {
    targets = Object.fromEntries(J.map((j, k) => [j, motion.q[0][mi[k]]]));
    pose = motion.torso[0].slice();
  }
  const start = stance ? { ...targets } : null;
  const player = new MotionPlayer(G.XML, motion, {
    tiltGain: feedback ? tiltGain : 0,
    rateGain: feedback ? rateGain : 0,
    comGain: feedback ? comGain : 0,
    start,
    end: start,
  });
  const setPose = (z) => {
    sim.qpos.set([pose[0], pose[1], z, ...pose.slice(3, 7)]);
    J.forEach((j, k) => {
      sim.qpos[7 + k] = targets[j];
    });
    sim.qvel.fill(0);
    sim.forward();
  };
  setPose(pose[2]);
  const aR = G.bid("MP_ANKLE2_R"),
    aL = G.bid("MP_ANKLE2_L");
  const ankleZ = Math.min(sim.xpos[aR * 3 + 2], sim.xpos[aL * 3 + 2]);
  setPose(pose[2] - ankleZ + G.SOLE + 0.001);

  const gains = J.map((j) => (/hip|knee|ank/.test(j) ? [legKp, legKd] : [armKp, armKd]));
  const dt = world.MODEL.opt?.timestep ?? 0.002,
    tEnd = (stance ? player.P.blendIn + player.P.blendOut : 0) + motion.duration + hold;
  let fellAt = null,
    maxTilt = 0,
    acc = 0,
    tiltErr2 = 0,
    nErr = 0,
    slip = 0,
    satur = 0,
    nTau = 0;
  const frames = [];
  const plantedAt = { L: null, R: null };
  let selfHit = 0;
  const selfPairs = {},
    selfAt = [];
  for (let k = 0, n = Math.round(tEnd / dt); k < n; k++) {
    // Give the worker a cancellation point without changing the physics clock.
    if (k && k % 160 === 0) yield k / n;
    const t = k * dt;
    acc += dt * 1000;
    while (acc >= 8 - 1e-9) {
      acc -= 8;
      const measured = Object.fromEntries(J.map((j, i) => [j, sim.qpos[7 + i]]));
      Object.assign(
        targets,
        player.process(
          0.008,
          { quat: [...sim.qpos.slice(3, 7)], gyro: [sim.qvel[3], sim.qvel[4], sim.qvel[5]] },
          measured,
        ),
      );
      if (selfCheck && fellAt === null) {
        const hits = pairsAt(targets);
        if (hits.length) {
          selfHit++;
          if (selfAt.length < 6) selfAt.push(+player.time.toFixed(2));
          for (const p of hits) selfPairs[p] = (selfPairs[p] ?? 0) + 1;
        }
      }
    }
    sim.qfrc_applied.fill(0);
    J.forEach((j, i) => {
      let tau = gains[i][0] * (targets[j] - sim.qpos[7 + i]) - gains[i][1] * sim.qvel[6 + i];
      if (Math.abs(tau) > tauMax) {
        tau = Math.sign(tau) * tauMax;
        satur++;
      }
      nTau++;
      sim.qfrc_applied[6 + i] = tau;
    });
    sim.step();
    if (onStep) onStep((k + 1) * dt, sim, k + 1);
    const ang = G.torsoAngles([...sim.qpos.slice(3, 7)]);
    maxTilt = Math.max(maxTilt, ang.tilt);
    if (fellAt === null && (ang.tilt > 50 || sim.qpos[2] < 0.15)) fellAt = +t.toFixed(2);
    if (k % 4 === 0) {
      const ref = player.frame(Math.min(Math.max(0, player.time), motion.duration));
      const refAng = G.torsoAngles(ref.qT);
      tiltErr2 += (ang.pitch - refAng.pitch) ** 2 + (ang.roll - refAng.roll) ** 2;
      nErr++;
      // a planted foot should not slide
      ["L", "R"].forEach((S, si) => {
        const b = S === "L" ? aL : aR,
          p = [sim.xpos[b * 3], sim.xpos[b * 3 + 1]];
        if (ref.contact[si] && sim.xpos[b * 3 + 2] < G.SOLE + 0.004) {
          if (plantedAt[S]) slip = Math.max(slip, Math.hypot(p[0] - plantedAt[S][0], p[1] - plantedAt[S][1]));
          else plantedAt[S] = p;
        } else plantedAt[S] = null;
      });
      if (record && k % recordEvery === 0) {
        // recordEvery: sim steps (2 ms), a multiple of 4
        const fr = [];
        for (const b of G.RECORD_BODIES) {
          const id = G.bid(b);
          fr.push(...sim.xpos.slice(id * 3, id * 3 + 3), ...sim.xquat.slice(id * 4, id * 4 + 4));
        }
        frames.push(fr);
      }
    }
    if (probe && k % 25 === 0) probe(t, sim, player);
    if (fellAt !== null && t > fellAt + 1) break;
  }
  const res = {
    fellAt,
    maxTilt: +maxTilt.toFixed(1),
    tiltErrRms: +Math.sqrt(tiltErr2 / Math.max(1, nErr)).toFixed(1),
    slipMm: Math.round(slip * 1000),
    torqueSatPct: +((100 * satur) / Math.max(1, nTau)).toFixed(1),
  };
  if (selfCheck) Object.assign(res, { selfHit, selfPairs, selfAt }); // selfAt: first motion times (s) with a hit, < 0 = blending in
  if (record) res.frames = frames;
  return res;
}
