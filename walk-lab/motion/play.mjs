// Play a retargeted motion in the gravity sim (same model, PD gains and torque
// limit as the console's ?mode=free) and report whether Darwin stays up.
//   node play.mjs motion.json [--tilt 0.8] [--rate 0.08] [--nofb] [--stance]
//   import { play } from "./play.mjs"; play(motion, opts) -> metrics (+frames if record)
// selfCheck: also check the joint targets sent to the servos, every 8 ms tick, for
// parts of the robot driven into each other (collide.mjs) -> selfHit, selfPairs.
// stance: walking parameters -> start from (and end in) that walking stance, as
// the console does, instead of starting exactly in the motion's first frame.
import fs from "node:fs";
import { simulate } from "./simulate.mjs";
import path from "node:path";
import { pathToFileURL } from "node:url";
import * as G from "../gait.mjs";
import { pairsAt } from "./collide.mjs";

const { MotionPlayer } = await import(pathToFileURL(path.join(G.PUB, "mujoco/motionPlayer.js")).href);
const { ZmpWalk } = await import(pathToFileURL(path.join(G.PUB, "mujoco/walkEngine.js")).href);
export const STANCE = JSON.parse(fs.readFileSync(new URL("../video-pick.json", import.meta.url), "utf8")).params;
export function play(motion, options) {
  const run = simulate({ G, MotionPlayer, ZmpWalk, pairsAt }, motion, options);
  let result = run.next();
  while (!result.done) result = run.next();
  return result.value;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const args = process.argv.slice(2);
  const opt = (k, d) => { const i = args.indexOf(k); return i >= 0 ? Number(args.splice(i, 2)[1]) : d; };
  const flag = (k) => { const i = args.indexOf(k); if (i >= 0) { args.splice(i, 1); return true; } return false; };
  const o = { tiltGain: opt("--tilt", 0.8), rateGain: opt("--rate", 0.08), comGain: opt("--com", 0.8), feedback: !flag("--nofb"), stance: flag("--stance") ? STANCE : null };
  for (const f of args) {
    const m = JSON.parse(fs.readFileSync(f, "utf8"));
    console.log(path.basename(f), JSON.stringify(play(m, o)));
  }
}
