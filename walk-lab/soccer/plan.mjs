// Original DARwIn-OP trajectories in metres, radians and seconds. +X points
// downfield, +Y to the robot's left. No source clips or fitted human poses.
import { DOMParser } from "linkedom";
import * as G from "../gait.mjs";
import { Leg } from "../../public/mujoco/walkEngine.js";
import { comFromZmp, wholeBodyCom } from "../motion/balance.mjs";
import { add, sub, qmul, qconj, qrot, qy, qz, smoothstep } from "../motion/math.mjs";

const doc = new DOMParser().parseFromString(G.XML, "application/xml");
const fps = 50;
const round = (x) => +x.toFixed(6);
const ramp = (t, a, b) => smoothstep((t - a) / (b - a));
export const variants = [
  { id: "touch", title: "Short pass", ko: "짧은 패스", back: 0.021, reach: 0.057, swing: 0.46 },
  { id: "drive", title: "Driven pass", ko: "강한 패스", back: 0.042, reach: 0.086, swing: 0.32 },
  {
    id: "feint",
    title: "Feint & pass",
    ko: "페인트 패스",
    back: 0.036,
    reach: 0.075,
    swing: 0.39,
    fake: true,
  },
];

export function plan(variant, side, offset = 0) {
  const { back, reach, swing, fake } = variant;
  const s = side === "L" ? 1 : -1;
  const delay = fake ? 0.9 : 0;
  const duration = 3.8 + delay;
  const legs = [new Leg(doc, "left"), new Leg(doc, "right")];
  const frames = Array.from({ length: Math.round(duration * fps) + 1 }, (_, i) => {
    const t = i / fps - delay;
    const ready = ramp(t, 0.24, 0.94) - ramp(t, 2.72, 3.46);
    const shift = ramp(t, 0.52, 1.12) - ramp(t, 2.54, 3.14);
    const prep = ramp(t, 1.14, 1.62);
    const send = ramp(t, 1.62, 1.62 + swing);
    const reset = ramp(t, 2.12, 2.54);
    const dummy = fake ? ramp(t, -0.75, -0.3) - ramp(t, -0.25, 0.25) : 0;
    // Limit forward extension to 106 mm to avoid near-straight knees.
    const x =
      Math.min(offset, 0.106 - reach) * (prep - reset) - back * (prep - send) + reach * (send - reset);
    const lift = 0.027 * (prep - reset) + 0.009 * (send - reset);
    const counter = 0.45 * (send - reset) - 0.22 * (prep - send);
    const feet = [1, -1].map((sign) =>
      sign === s
        ? [x, s * (0.04 + 0.015 * (prep - reset)), lift, 1, 0, 0, 0]
        : [0, sign * 0.04, 0, 1, 0, 0, 0],
    );
    const rot = qmul(qz(s * (0.32 * dummy - 0.12 * counter)), qy(0.09 + 0.06 * ready));
    const upper = {
      head_pan: s * (0.83 * dummy + 0.17 * ready - 0.12 * (send - reset)),
      // The MJCF head hinge points along -Y in the torso frame.
      head_tilt: -0.08 - 0.28 * ready + 0.22 * (send - reset),
      l_el: -0.55 - 0.26 * ready,
      r_el: 0.55 + 0.26 * ready,
      l_sho_pitch: -0.08 + s * (counter - 0.33 * dummy),
      r_sho_pitch: 0.08 + s * (counter - 0.33 * dummy),
      l_sho_roll: 1.18 - 0.45 * ready - 0.18 * dummy,
      r_sho_roll: 1.18 - 0.45 * ready - 0.18 * dummy,
    };
    return {
      feet,
      upper,
      rot,
      zmp: [0.008 + 0.003 * ready, s * (0.019 * dummy - 0.041 * shift)],
      p: [0, 0, 0.322 - 0.01 * ready - 0.008 * dummy],
      offset: [0, 0],
    };
  });
  let h = 0.215,
    maxIK = 0,
    maxCoM = 0;
  // Invert the cart-table ZMP relation, then compensate the centroid offset
  // introduced by the moving legs and counter-swinging arms.
  for (let pass = 0; pass < 6; pass++) {
    const paths = [0, 1].map((k) =>
      comFromZmp(
        frames.map((f) => f.zmp[k]),
        h,
        1 / fps,
      ),
    );
    let z = 0;
    for (const [i, f] of frames.entries()) {
      f.com = paths.map((a) => a[i]);
      for (const k of [0, 1]) f.p[k] = f.com[k] - f.offset[k];
      const inv = qconj(f.rot),
        joints = { ...f.upper };
      legs.forEach((leg, k) => {
        const foot = f.feet[k],
          rot = foot.slice(3);
        const ankle = add(foot.slice(0, 3), qrot(rot, [0, 0, G.SOLE]));
        const angles = leg.solve(qrot(inv, sub(ankle, f.p)), qmul(qmul(inv, rot), leg.R0), 30);
        leg.joints.forEach((name, j) => (joints[name] = angles[j]));
        if (pass === 5) maxIK = Math.max(maxIK, leg.err);
      });
      const c = wholeBodyCom(f.p, f.rot, joints);
      f.offset = sub(c, f.p);
      z += c[2];
      if (pass === 5) maxCoM = Math.max(maxCoM, Math.hypot(c[0] - f.com[0], c[1] - f.com[1]));
      f.q = G.JOINTS.map((j) => round(joints[j]));
    }
    h = z / frames.length;
  }
  const q = frames.map((f) => f.q);
  const maxRate = Math.max(...q.slice(1).flatMap((row, i) => row.map((a, k) => Math.abs(a - q[i][k]) * fps)));
  return {
    name: "soccer-" + variant.id + "-" + side.toLowerCase(),
    fps,
    duration: round(duration),
    speed: 1,
    joints: G.JOINTS,
    q,
    torso: frames.map((f) => [...f.p, ...f.rot].map(round)),
    feet: frames.map((f) => f.feet.flat().map(round)),
    contact: frames.map((f) => f.feet.map((foot) => +(foot[2] < 0.0001))),
    com: frames.map((f) => f.com.map(round)),
    stats: {
      maxIkErrMm: round(1000 * maxIK),
      maxComErrMm: round(1000 * maxCoM),
      maxJointSpeed: round(maxRate),
    },
  };
}
