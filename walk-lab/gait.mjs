// Headless copy of the Darwin console's gravity walk (?mode=free): same MJCF
// changes, PD gains, torque limit and 8 ms walk-engine tick as
// public/mujoco/main.js + agent-test/darwin-console.html.
//   run({ engine, params, step, ... }) -> metrics (+ frames for the viewer)
// Usage: node gait.mjs '[{"engine":"zmp","params":{},"step":[40,0,0]}]'
import fs from "node:fs";
import path from "node:path";
import { pathToFileURL, fileURLToPath } from "node:url";
import { DOMParser } from "linkedom";
globalThis.DOMParser = DOMParser;

const HERE = path.dirname(fileURLToPath(import.meta.url));
export const PUB = process.env.PUB || path.join(HERE, "../public");
const { DarwinWalk, ZmpWalk } = await import(pathToFileURL(path.join(PUB, "mujoco/walkEngine.js")).href);
const load = (await import(pathToFileURL(path.join(PUB, "mujoco/wasm/mujoco_wasm.js")).href)).default;


// ---- scene: darwin.xml with the console's gravity-mode changes ----
const DIR = path.join(PUB, "mjcf/darwin");
const RAW = fs.readFileSync(path.join(DIR, "darwin.xml"), "utf8");
export const XML = RAW; // the walk engines read the unmodified kinematics, as in the console
const FREE_XML = RAW
  .replace(/(<geom type="mesh"[^>]*mesh="(?:pelvis|thigh1|thigh2|tibia|ankle1|ankle2)_[lr]_coll")/g, '$1 contype="2" conaffinity="0"')
  .replace('<geom name="floor" type="cylinder" size="5 0.05" pos="0 0 -0.05" material="grid" condim="3"/>',
    '<geom name="floor" type="plane" size="5 5 0.05" pos="0 0 0" rgba="0 0 0 0" condim="3" contype="1" conaffinity="3"/>\n' +
    '    <geom name="floor_visual" type="cylinder" size="5 0.05" pos="0 0 -0.05" material="grid" contype="0" conaffinity="0"/>');
if (FREE_XML === RAW) throw new Error("gravity-mode XML change did not apply");
const doc = new DOMParser().parseFromString(RAW, "application/xml");
// Keep each simulation on a separate WASM heap, with the same gravity-mode setup.
export async function makeWorld(extraBodies = "") {
  const mj = await load();
  // The original t_pose has 27 coordinates and is invalid with more free joints.
  const scene = extraBodies ? FREE_XML.replace(/<keyframe>[\s\S]*?<\/keyframe>/, "")
    .replace("</worldbody>", () => extraBodies + "</worldbody>") : FREE_XML;
  mj.FS.mkdir("/working"); mj.FS.mount(mj.MEMFS, { root: "." }, "/working"); mj.FS.mkdir("/working/darwin");
  mj.FS.writeFile("/working/darwin/darwin.xml", scene);
  for (const f of new Set([...doc.querySelectorAll("mesh[file], texture[file]")].map((n) => n.getAttribute("file").replace(/^\.\//, "")))) {
    mj.FS.writeFile("/working/darwin/" + f, new Uint8Array(fs.readFileSync(path.join(DIR, f))));
  }
  const MODEL = mj.Model.load_from_xml("/working/darwin/darwin.xml");
  if (!MODEL.nstack) throw Error("Failed to compile Darwin MJCF scene");
  const SIM = new mj.Simulation(MODEL, new mj.State(MODEL));
  return { SIM, MODEL };
}
const { SIM, MODEL } = await makeWorld();

export const JOINTS = [...doc.querySelectorAll("joint[name]")].map((j) => j.getAttribute("name")); // hinges, in qpos order after the free joint
export const BODIES = [...doc.querySelectorAll("body[name]")].map((b) => b.getAttribute("name"));
const bid = (n) => BODIES.indexOf(n) + 1; // body 0 = world
const J = (n) => JOINTS.indexOf(n);
const HOME = { l_sho_roll: 1.2, r_sho_roll: 1.2, l_hip_roll: -0.5, r_hip_roll: 0.45 };
const ARM_SIGN = { right: 1, left: -1 }; // + swing = hand forward
const KNEE_R = J("r_knee"), KNEE_L = J("l_knee");
export const RECORD_BODIES = ["MP_BODY", "MP_NECK", "MP_HEAD", "MP_SHOULDER_L", "MP_ARM_HIGH_L", "MP_ARM_LOW_L", "MP_SHOULDER_R", "MP_ARM_HIGH_R", "MP_ARM_LOW_R", "MP_PELVIS_L", "MP_THIGH1_L", "MP_THIGH2_L", "MP_TIBIA_L", "MP_ANKLE1_L", "MP_ANKLE2_L", "MP_PELVIS_R", "MP_THIGH1_R", "MP_THIGH2_R", "MP_TIBIA_R", "MP_ANKLE1_R", "MP_ANKLE2_R"];
const SOLE = 0.0335;

const mean = (a) => a.reduce((s, v) => s + v, 0) / Math.max(1, a.length);
const std = (a) => { const m = mean(a); return Math.sqrt(mean(a.map((v) => (v - m) ** 2))); };
const pct = (a, p) => { if (!a.length) return 0; const s = [...a].sort((x, y) => x - y); return s[Math.min(s.length - 1, Math.floor(p * s.length))]; };
const detrend = (a) => { const n = a.length, xm = (n - 1) / 2, ym = mean(a); let sxy = 0, sxx = 0; a.forEach((y, i) => { sxy += (i - xm) * (y - ym); sxx += (i - xm) ** 2; }); const b = sxx ? sxy / sxx : 0; return a.map((y, i) => y - ym - b * (i - xm)); };
const D = 180 / Math.PI;
// torso orientation -> heading (yaw), forward lean and side tilt in degrees
function torsoAngles(q) {
  const [w, x, y, z] = q;
  const yaw = Math.atan2(2 * (x * y + w * z), 1 - 2 * (y * y + z * z));
  const zx = 2 * (x * z + w * y), zy = 2 * (y * z - w * x), zz = 1 - 2 * (x * x + y * y); // torso up axis
  const c = Math.cos(yaw), s = Math.sin(yaw);
  const fx = c * zx + s * zy, fy = -s * zx + c * zy;
  return { yaw, pitch: Math.atan2(fx, zz) * D, roll: Math.atan2(fy, zz) * D, tilt: Math.acos(Math.max(-1, Math.min(1, zz))) * D };
}
const quatYDeg = (q, q0) => { // rotation about world y from q0 to q (+ = toe down)
  const [w1, x1, y1, z1] = q, [w0, x0, y0, z0] = q0;
  const rw = w1 * w0 + x1 * x0 + y1 * y0 + z1 * z0, ry = -w1 * y0 + y1 * w0 - z1 * x0 + x1 * z0;
  return 2 * Math.atan2(ry, rw) * D;
};

export function run({ engine = "robotis", params = {}, step = [25, 0, 0], legKp = 30, legKd = 0.6, armKp = 8, armKd = 0.2, tauMax = 4,
  standSecs = 1, walkSecs = 6, settle = 2, record = false, push = null, probe = null } = {}) {
  const sim = SIM; sim.resetData();
  sim.qfrc_applied.fill(0); sim.xfrc_applied.fill(0);
  const w = engine === "zmp" ? new ZmpWalk(XML, params) : new DarwinWalk(XML, params);
  const targets = Object.fromEntries(JOINTS.map((j) => [j, HOME[j] ?? 0]));
  Object.assign(targets, w.process([0, 0, 0]));
  const armBase = { r: targets.r_sho_pitch, l: targets.l_sho_pitch };
  // place the robot standing, feet on the floor (as placeStanding() does)
  const lean = engine === "zmp" ? (w.P.bodyTilt ?? 20 * Math.PI / 180) : ((w.P.HIP_PITCH_OFFSET ?? 13) * Math.PI / 180);
  const setPose = (z) => {
    sim.qpos.set([0, 0, z, Math.cos(lean / 2), 0, Math.sin(lean / 2), 0]);
    JOINTS.forEach((j, i) => { sim.qpos[7 + i] = targets[j]; });
    sim.qvel.fill(0); sim.forward();
  };
  setPose(0.5);
  const ankleZ = Math.min(sim.xpos[bid("MP_ANKLE2_R") * 3 + 2], sim.xpos[bid("MP_ANKLE2_L") * 3 + 2]);
  setPose(0.5 - ankleZ + SOLE + 0.002);

  const gains = JOINTS.map((j) => (/hip|knee|ank/.test(j) ? [legKp, legKd] : [armKp, armKd]));
  const isLeg = JOINTS.map((j) => /hip|knee|ank/.test(j));
  const dt = MODEL.opt?.timestep ?? 0.002;
  const tWalk = standSecs, tStop = standSecs + walkSecs, tEnd = tStop + settle;
  const S = { pitch: [], roll: [], z: [], y: [], angv: [], yawRate: [], tau: [], slip: [], lift: [], knee: [], kneeSt: [], kneeMax: [], fp: [], sep: [], arm: [] };
  let fellAt = null, maxTilt = 0, acc = 0, started = false, stopped = false, t = 0;
  let p0 = null, yaw0 = 0, pw0 = null, pw1 = null, tw0 = 0, tw1 = 0, q0f = null, prevAnk = null;
  const frames = [];
  const tb = bid("MP_BODY"), aR = bid("MP_ANKLE2_R"), aL = bid("MP_ANKLE2_L");
  const nSteps = Math.round(tEnd / dt);
  for (let k = 0; k < nSteps; k++) {
    t = k * dt;
    if (!started && t >= tWalk) {
      started = true; w.setMove(...step); w.start();
      q0f = { R: [...sim.xquat.slice(aR * 4, aR * 4 + 4)], L: [...sim.xquat.slice(aL * 4, aL * 4 + 4)] };
      p0 = [sim.qpos[0], sim.qpos[1]]; yaw0 = torsoAngles([...sim.qpos.slice(3, 7)]).yaw;
    }
    if (started && !stopped && t >= tStop) { stopped = true; w.stop(); }
    // walk engine tick every 8 ms
    acc += dt * 1000;
    while (acc >= 8 - 1e-9) {
      acc -= 8;
      Object.assign(targets, w.process([sim.qvel[3], sim.qvel[4], sim.qvel[5]]));
      targets.r_sho_pitch = armBase.r + ARM_SIGN.right * w.armSwing.right;
      targets.l_sho_pitch = armBase.l + ARM_SIGN.left * w.armSwing.left;
      if (probe) probe(w, sim, t, torsoAngles([...sim.qpos.slice(3, 7)]));
    }
    // PD torques
    sim.qfrc_applied.fill(0);
    let tauLeg = 0;
    JOINTS.forEach((j, i) => {
      let tau = gains[i][0] * (targets[j] - sim.qpos[7 + i]) - gains[i][1] * sim.qvel[6 + i];
      tau = Math.max(-tauMax, Math.min(tauMax, tau));
      sim.qfrc_applied[6 + i] = tau;
      if (isLeg[i]) tauLeg = Math.max(tauLeg, Math.abs(tau));
    });
    sim.xfrc_applied.fill(0);
    if (push && started && t - tWalk >= push.t && t - tWalk < push.t + push.dur) sim.xfrc_applied[tb * 6 + 1] = push.fy;
    sim.step();

    const ang = torsoAngles([...sim.qpos.slice(3, 7)]);
    maxTilt = Math.max(maxTilt, ang.tilt);
    if (fellAt === null && (ang.tilt > 50 || sim.qpos[2] < 0.15)) fellAt = +t.toFixed(2);
    // sample every 8 ms while walking, skipping the first second (start-up steps)
    if (k % 4 === 0 && started && !stopped && t >= tWalk + 1) {
      if (!pw0) { pw0 = [sim.qpos[0], sim.qpos[1]]; tw0 = t; }
      pw1 = [sim.qpos[0], sim.qpos[1]]; tw1 = t;
      S.pitch.push(ang.pitch); S.roll.push(ang.roll); S.z.push(sim.qpos[2]);
      S.y.push(-Math.sin(yaw0) * (sim.qpos[0] - p0[0]) + Math.cos(yaw0) * (sim.qpos[1] - p0[1]));
      S.angv.push(Math.hypot(sim.qvel[3], sim.qvel[4]) * D); S.yawRate.push(sim.qvel[5] * D);
      S.tau.push(tauLeg);
      const zr = sim.xpos[aR * 3 + 2], zl = sim.xpos[aL * 3 + 2];
      const ank = [sim.xpos[aR * 3], sim.xpos[aR * 3 + 1], zr, sim.xpos[aL * 3], sim.xpos[aL * 3 + 1], zl];
      if (prevAnk) for (const o of [0, 3]) if (ank[o + 2] < SOLE + 0.003) S.slip.push(Math.hypot(ank[o] - prevAnk[o], ank[o + 1] - prevAnk[o + 1]) / (4 * dt) * 1000);
      prevAnk = ank;
      S.lift.push((Math.max(zr, zl) - SOLE) * 1000);
      const kr = Math.abs(sim.qpos[7 + KNEE_R]), kl = Math.abs(sim.qpos[7 + KNEE_L]);
      S.knee.push((kr + kl) / 2); S.kneeMax.push(Math.max(kr, kl));
      if (Math.abs(zr - zl) > 0.008) S.kneeSt.push(zr < zl ? kr : kl);
      S.fp.push(quatYDeg([...sim.xquat.slice(aR * 4, aR * 4 + 4)], q0f.R), quatYDeg([...sim.xquat.slice(aL * 4, aL * 4 + 4)], q0f.L));
      const c = Math.cos(yaw0), s = Math.sin(yaw0);
      S.sep.push(Math.abs(c * (ank[0] - ank[3]) + s * (ank[1] - ank[4])) * 1000);
      S.arm.push(sim.qpos[7 + J("r_sho_pitch")]);
    }
    if (record && k % Math.round(0.04 / dt) === 0) {
      const f = [];
      for (const n of RECORD_BODIES) { const b = bid(n); f.push(...sim.xpos.slice(b * 3, b * 3 + 3), ...sim.xquat.slice(b * 4, b * 4 + 4)); }
      frames.push(f);
    }
  }
  const angEnd = torsoAngles([...sim.qpos.slice(3, 7)]);
  const c = Math.cos(yaw0), s = Math.sin(yaw0), dx = sim.qpos[0] - p0[0], dy = sim.qpos[1] - p0[1];
  const wdx = pw1 ? pw1[0] - pw0[0] : 0, wdy = pw1 ? pw1[1] - pw0[1] : 0;
  let turned = (angEnd.yaw - yaw0) * D; turned = ((turned + 540) % 360) - 180;
  const m = {
    fellAt, maxTilt: +maxTilt.toFixed(1),
    forward: +(c * dx + s * dy).toFixed(3), left: +(-s * dx + c * dy).toFixed(3), turned: +turned.toFixed(1),
    speed: +((c * wdx + s * wdy) / Math.max(1e-6, tw1 - tw0)).toFixed(3),
    pitchMean: +mean(S.pitch).toFixed(1), pitchStd: +std(S.pitch).toFixed(2), rollStd: +std(S.roll).toFixed(2),
    yawRateStd: +std(S.yawRate).toFixed(1), bobMm: +(std(S.z) * 1000).toFixed(2), swayMm: +(std(detrend(S.y)) * 1000).toFixed(1),
    angvRms: +Math.sqrt(mean(S.angv.map((v) => v * v))).toFixed(1), tau95: +pct(S.tau, 0.95).toFixed(2), slipMmS: +mean(S.slip).toFixed(1),
    toeDownDeg: +pct(S.fp, 0.99).toFixed(1), toeUpDeg: +(-pct(S.fp, 0.01)).toFixed(1),
    liftMm: +pct(S.lift, 0.95).toFixed(1), stepLenMm: +pct(S.sep, 0.95).toFixed(0), swingKneeDeg: +(pct(S.kneeMax, 0.97) * D).toFixed(0),
    armSwingDeg: +((pct(S.arm, 0.97) - pct(S.arm, 0.03)) / 2 * D).toFixed(0),
    kneeMean: +mean(S.knee).toFixed(2), kneeStance: S.kneeSt.length ? +mean(S.kneeSt).toFixed(2) : null,
    yawDriftDegS: +(turned / walkSecs).toFixed(2),
    ikErrMm: +(Math.max(w.legs.right.err ?? 0, w.legs.left.err ?? 0) * 1000).toFixed(2), stepped: w.iStep ?? null,
  };
  if (fellAt !== null) m.maxTilt = Math.max(m.maxTilt, 50);
  m.cost = grace(m);
  if (record) m.frames = frames;
  return m;
}

// Lower = calmer, more graceful. MODE=video adds the DrGuero2001-style targets.
const MODE = process.env.MODE || "";
export function grace(m) {
  if (m.fellAt !== null) return 1000 + (10 - Math.min(10, m.fellAt));
  let c = 2 * m.rollStd + 2 * m.pitchStd + 0.4 * Math.abs(m.pitchMean - 5) + 0.6 * m.bobMm + 0.12 * m.swayMm +
    0.08 * m.angvRms + 0.03 * m.yawRateStd + 0.04 * m.slipMmS + 4 * Math.max(0, m.tau95 - 2.5) +
    3 * Math.abs(m.yawDriftDegS) + 60 * Math.max(0, 0.12 - m.speed);
  if (MODE === "video") c +=
    0.4 * Math.max(0, 30 - m.liftMm) +              // clear feet
    20 * Math.max(0, (m.kneeStance ?? 1) - 0.25) +   // straight support knee (video: ~0)
    0.3 * Math.max(0, 110 - m.stepLenMm) +           // long steps
    0.15 * Math.max(0, 85 - m.swingKneeDeg) +        // swing knee folded (video: ~90 deg)
    0.2 * Math.max(0, 25 - m.armSwingDeg);           // arms swinging
  return +c.toFixed(3);
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  for (const cfg of JSON.parse(process.argv[2] || "[{}]")) {
    const { frames, ...m } = run(cfg);
    console.log(JSON.stringify({ cfg, ...m }));
  }
}

// Shared with the motion tools (motion/*.mjs): same model, same single Simulation.
export { SIM, MODEL, HOME, SOLE, torsoAngles, bid };
