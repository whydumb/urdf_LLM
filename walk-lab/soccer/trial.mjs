import * as G from "../gait.mjs";
import { play, STANCE } from "../motion/play.mjs";
import { pairsAt } from "../motion/collide.mjs";
import { variants, plan } from "./plan.mjs";
import { pathToFileURL } from "node:url";

export const radius = 0.043;
export const mass = 0.09;
const world = await G.makeWorld(`<body name="ball" pos="0.13 0 0.043">
  <freejoint/>
  <geom type="sphere" size="${radius}" mass="${mass}" contype="4" conaffinity="3"
    priority="1" condim="6" friction="0.55 0.001 0.00065" solref="0.008 1"/>
</body>`);
const ball = G.JOINTS.length + 7;
const round = (x) => +x.toFixed(5);
const ids = G.RECORD_BODIES.map(G.bid);
export function passed(r, referenceOverlaps) {
  const clean = r.fellAt === null && referenceOverlaps === 0 && r.selfHit === 0 && r.measuredOverlaps === 0;
  return r.onset !== null && r.onset > 2.5 && r.forward >= 0.05 && Math.abs(r.lateral) <= 0.03 && clean;
}

export function trial(
  motion,
  side,
  { x = 0.115, y = 0.053, record = false, check = false, gain = 1, log = false } = {},
) {
  const sign = side === "L" ? 1 : -1;
  world.MODEL.qpos0.set([x, sign * y, radius], ball);
  let onset = null,
    peak = 0,
    forward = 0,
    lateral = 0,
    overlaps = 0;
  const frames = [];
  const snapshot = (sim) => {
    const row = [];
    for (const id of [...ids, G.BODIES.length + 1])
      row.push(...sim.xpos.slice(id * 3, id * 3 + 3), ...sim.xquat.slice(id * 4, id * 4 + 4));
    frames.push(row);
  };
  const result = play(motion, {
    world,
    stance: STANCE,
    hold: 1,
    selfCheck: check,
    tiltGain: 0.8 * gain,
    rateGain: 0.08 * gain,
    comGain: 0.8 * gain,
    onStep(t, sim, k) {
      const p = sim.qpos,
        v = sim.qvel,
        velocity = Math.hypot(v[ball - 1], v[ball]);
      if (k === 1 && Math.abs(p[ball + 1] - sign * y) > 0.0001) throw Error("Ball not reset");
      if (velocity > 0.02 && onset === null) onset = round(t);
      peak = Math.max(peak, velocity);
      if (onset !== null && t <= onset + 0.600001) {
        forward = p[ball] - x;
        lateral = p[ball + 1] - sign * y;
      }
      if (check && k % 4 === 0 && pairsAt(Object.fromEntries(G.JOINTS.map((j, i) => [j, p[7 + i]]))).length)
        overlaps++;
      if (log && k % 50 === 0 && t > 1.9 && t < 3.75)
        console.log(
          t.toFixed(2),
          Array.from(sim.xpos.slice(G.bid("MP_ANKLE2_" + side) * 3, G.bid("MP_ANKLE2_" + side) * 3 + 3)).map(
            round,
          ),
          p[ball].toFixed(3),
          velocity.toFixed(3),
        );
      // mj_step leaves Cartesian body transforms at the start of the step.
      if (record && k % 10 === 1) snapshot(sim);
    },
  });
  if (record) {
    world.SIM.forward();
    snapshot(world.SIM);
  }
  return {
    ...result,
    onset,
    peak: round(peak),
    forward: round(forward),
    lateral: round(lateral),
    measuredOverlaps: check ? overlaps : null,
    frames,
  };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  for (const v of variants)
    for (const s of ["R", "L"]) {
      const m = plan(v, s);
      const { frames, ...metrics } = trial(m, s, { check: true, log: s === "R" && v.id === "drive" });
      console.log(m.name, m.stats, metrics);
    }
}
