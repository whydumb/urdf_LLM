// Plays a retargeted motion (walk-lab/motion/retarget.mjs output) on Darwin-OP.
//
//   const p = new MotionPlayer(xmlText, motion, { start: currentTargets });
//   every 8 ms:  Object.assign(targets, p.process(0.008, { quat, gyro }));
//
// The motion stores the torso pose and both foot poses over time (plus arm and
// head angles). Each tick the legs are solved by IK for the torso orientation
//   commanded = (tilt correction) * reference,
// where the correction pushes against the measured tilt error and tilt rate
// (`quat`: torso orientation [w,x,y,z]; `gyro`: body-frame angular velocity).
// Planted feet stay put on the floor, so this works the ankles and hips to hold
// the torso, like a person balancing on their feet.
import { Leg } from "./walkEngine.js?v=motion2";

const SOLE = 0.0335; // ankle joint height above the sole
const qmul = (a, b) => [
  a[0] * b[0] - a[1] * b[1] - a[2] * b[2] - a[3] * b[3],
  a[0] * b[1] + a[1] * b[0] + a[2] * b[3] - a[3] * b[2],
  a[0] * b[2] - a[1] * b[3] + a[2] * b[0] + a[3] * b[1],
  a[0] * b[3] + a[1] * b[2] - a[2] * b[1] + a[3] * b[0],
];
const qconj = (q) => [q[0], -q[1], -q[2], -q[3]];
const qrot = (q, v) => { const r = qmul(qmul(q, [0, ...v]), qconj(q)); return [r[1], r[2], r[3]]; };
const qz = (a) => [Math.cos(a / 2), 0, 0, Math.sin(a / 2)];
const yawOf = (q) => Math.atan2(2 * (q[0] * q[3] + q[1] * q[2]), 1 - 2 * (q[2] * q[2] + q[3] * q[3]));
const add = (a, b) => [a[0] + b[0], a[1] + b[1], a[2] + b[2]];
const sub = (a, b) => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const lerp = (a, b, t) => a.map((v, i) => v + (b[i] - v) * t);
function slerp(a, b, t) {
  let d = a[0] * b[0] + a[1] * b[1] + a[2] * b[2] + a[3] * b[3];
  if (d < 0) { b = b.map((v) => -v); d = -d; }
  if (d > 0.9995) { const r = lerp(a, b, t), n = Math.hypot(...r); return r.map((v) => v / n); }
  const th = Math.acos(d), s = Math.sin(th);
  return a.map((v, i) => (v * Math.sin((1 - t) * th) + b[i] * Math.sin(t * th)) / s);
}
function rotErr(qt, qc) { // axis * angle taking qc to qt (world frame)
  let e = qmul(qt, qconj(qc));
  if (e[0] < 0) e = e.map((v) => -v);
  const s = Math.hypot(e[1], e[2], e[3]);
  if (s < 1e-9) return [0, 0, 0];
  const a = 2 * Math.atan2(s, e[0]);
  return [e[1] / s * a, e[2] / s * a, e[3] / s * a];
}
const expq = (v) => { const a = Math.hypot(...v); return a < 1e-9 ? [1, 0, 0, 0] : [Math.cos(a / 2), ...v.map((x) => (x / a) * Math.sin(a / 2))]; };
const smooth = (t) => { t = Math.min(1, Math.max(0, t)); return t * t * (3 - 2 * t); };

// Whole-body mass model from the MJCF: every body's frame, joint and inertial,
// relative to the torso (MP_BODY). fk(angles) -> { com, pos: {body: [x,y,z]} } in the torso frame.
// darwin.xml gives the torso no <inertial> (MuJoCo derives it from the mesh), so
// its values are filled in here, as MuJoCo computes them.
const INFERRED = { MP_BODY: { mass: 1.14858, ipos: [-0.01844, 0.00005, -0.02743] } };
class BodyModel {
  constructor(doc) {
    const num = (s, d) => (s ? s.trim().split(/\s+/).map(Number) : d);
    this.nodes = [];
    const walk = (el, parent) => {
      const j = el.querySelector(":scope > joint"), inert = el.querySelector(":scope > inertial");
      const idx = this.nodes.length;
      this.nodes.push({
        name: el.getAttribute("name"), parent,
        pos: parent < 0 ? [0, 0, 0] : num(el.getAttribute("pos"), [0, 0, 0]),
        quat: parent < 0 ? [1, 0, 0, 0] : num(el.getAttribute("quat"), [1, 0, 0, 0]),
        joint: j ? j.getAttribute("name") : null,
        mass: inert ? Number(inert.getAttribute("mass")) : 0, ipos: inert ? num(inert.getAttribute("pos"), [0, 0, 0]) : [0, 0, 0],
        ...(inert ? {} : INFERRED[el.getAttribute("name")] ?? {}),
      });
      for (const c of el.querySelectorAll(":scope > body")) walk(c, idx);
    };
    walk(doc.querySelector('body[name="MP_BODY"]'), -1);
    this.mass = this.nodes.reduce((s, n) => s + n.mass, 0);
  }
  fk(angles) {
    const P = [], R = [], pos = {};
    let c = [0, 0, 0];
    this.nodes.forEach((n, i) => {
      let p = n.pos, r = n.quat;
      if (n.parent >= 0) { p = add(P[n.parent], qrot(R[n.parent], n.pos)); r = qmul(R[n.parent], n.quat); }
      if (n.joint) r = qmul(r, qz(angles[n.joint] ?? 0));
      P.push(p); R.push(r); pos[n.name] = p;
      const ci = add(p, qrot(r, n.ipos));
      c = add(c, [ci[0] * n.mass, ci[1] * n.mass, ci[2] * n.mass]);
    });
    return { com: c.map((v) => v / this.mass), pos };
  }
}

export class MotionPlayer {
  // start / end: joint targets to blend in from (where the robot stands now) and
  // out to after the last frame (e.g. the walking stance); `finished` turns true
  // once that is done.
  constructor(xmlText, motion, { tiltGain = 0.8, rateGain = 0.08, comGain = 0.8, comTau = 0.04, blendIn = 1.0, blendOut = 1.0, start = null, end = null } = {}) {
    const doc = new DOMParser().parseFromString(xmlText, "application/xml");
    this.legs = { L: new Leg(doc, "left"), R: new Leg(doc, "right") };
    this.body = new BodyModel(doc);
    this.m = motion;
    this.P = { tiltGain, rateGain, comGain, comTau, blendIn, blendOut };
    this.end = end;
    this.finished = false;
    this.comShift = [0, 0];
    this.start = start;  // joint targets to blend from (e.g. the standing pose)
    this.time = -(start ? blendIn : 0);
    this.done = false;
    this.legIdx = { L: this.legs.L.joints.map((j) => motion.joints.indexOf(j)), R: this.legs.R.joints.map((j) => motion.joints.indexOf(j)) };
    for (const S of ["L", "R"]) this.legs[S].q = this.legIdx[S].map((k) => motion.q[0][k]); // warm start at frame 0
    this.legs.L.firstSolve = this.legs.R.firstSolve = false;
  }
  get duration() { return this.m.duration; }
  // Stop early: hold the reference where it is and blend to `end` from there.
  stop() { if (this.stopAt === undefined) this.stopAt = Math.max(0, this.time); }
  get endTime() { return Math.min(this.duration, this.stopAt ?? Infinity); }
  // reference at time t (linear / slerp between frames)
  frame(t) {
    const m = this.m, f = Math.min(Math.max(0, t) * m.fps, m.q.length - 1), i = Math.floor(f), j = Math.min(i + 1, m.q.length - 1), a = f - i;
    const T0 = m.torso[i], T1 = m.torso[j], F0 = m.feet[i], F1 = m.feet[j];
    return {
      q: lerp(m.q[i], m.q[j], a),
      pT: lerp(T0.slice(0, 3), T1.slice(0, 3), a), qT: slerp(T0.slice(3, 7), T1.slice(3, 7), a),
      feet: {
        L: { p: lerp(F0.slice(0, 3), F1.slice(0, 3), a), q: slerp(F0.slice(3, 7), F1.slice(3, 7), a) },
        R: { p: lerp(F0.slice(7, 10), F1.slice(7, 10), a), q: slerp(F0.slice(10, 14), F1.slice(10, 14), a) },
      },
      contact: m.contact[a < 0.5 ? i : j],
      com: m.com ? lerp(m.com[i], m.com[j], a) : null,
    };
  }
  // Joint targets for this tick.
  //   imu = { quat, gyro }: torso orientation and body-frame rate (no feedback without it)
  //   measured = { joint: angle }: present joint angles, for the centre-of-mass feedback
  process(dt, imu = null, measured = null) {
    this.time += dt;
    const t = Math.max(0, Math.min(this.time, this.stopAt ?? Infinity));
    if (this.time >= this.endTime) this.done = true;
    const ref = this.frame(t), P = this.P;
    let qCmd = ref.qT;
    if (imu && imu.quat && (P.tiltGain || P.rateGain)) {
      const qm = qmul(qz(yawOf(ref.qT) - yawOf(imu.quat)), imu.quat); // compare tilt only: line up the headings
      const e = rotErr(ref.qT, qm); e[2] = 0;
      const w = imu.gyro ? qrot(qm, imu.gyro) : [0, 0, 0];
      const c = [P.tiltGain * e[0] - P.rateGain * w[0], P.tiltGain * e[1] - P.rateGain * w[1], 0];
      qCmd = qmul(expq(c), ref.qT);
    }
    // Centre of mass: where it is over the planted feet now (kinematics + IMU,
    // nothing from the simulator) against where the reference puts it; shift
    // the torso to close the gap.
    let pT = ref.pT;
    if (imu && imu.quat && measured && ref.com && P.comGain && ref.contact.some(Boolean)) {
      const fk = this.body.fk(measured);
      const qal = qmul(qz(yawOf(ref.qT) - yawOf(imu.quat)), imu.quat);
      const planted = ["L", "R"].filter((S, k) => ref.contact[k]);
      const ankRef = (S) => add(ref.feet[S].p, qrot(ref.feet[S].q, [0, 0, SOLE]));
      const ankMeas = (S) => qrot(qal, fk.pos[S === "L" ? "MP_ANKLE2_L" : "MP_ANKLE2_R"]);
      const mean = (f) => { const v = planted.map(f); return [0, 1].map((k) => v.reduce((s, x) => s + x[k], 0) / v.length); };
      const supR = mean(ankRef), supM = mean(ankMeas), comM = qrot(qal, fk.com);
      const e = [0, 1].map((k) => (ref.com[k] - supR[k]) - (comM[k] - supM[k]));
      const a = Math.min(1, dt / P.comTau);
      this.comShift = this.comShift.map((v, k) => v + a * (Math.max(-0.03, Math.min(0.03, P.comGain * e[k])) - v));
      pT = [ref.pT[0] + this.comShift[0], ref.pT[1] + this.comShift[1], ref.pT[2]];
    }
    const out = {};
    this.m.joints.forEach((j, k) => { out[j] = ref.q[k]; });
    const qInv = qconj(qCmd);
    for (const S of ["L", "R"]) {
      const Lg = this.legs[S], ft = ref.feet[S];
      const ankW = add(ft.p, qrot(ft.q, [0, 0, SOLE]));
      const q = Lg.solve(qrot(qInv, sub(ankW, pT)), qmul(qmul(qInv, ft.q), Lg.R0));
      Lg.joints.forEach((j, k) => { out[j] = q[k]; });
    }
    if (this.start && this.time < 0) { // blend in from where the robot stands now
      const w = smooth(1 + this.time / P.blendIn);
      for (const j of Object.keys(out)) if (j in this.start) out[j] = this.start[j] + (out[j] - this.start[j]) * w;
    }
    if (this.done) {
      const w = this.end && P.blendOut > 0 ? smooth((this.time - this.endTime) / P.blendOut) : 1;
      if (this.end) for (const j of Object.keys(out)) if (j in this.end) out[j] += (this.end[j] - out[j]) * w;
      if (w >= 1) this.finished = true;
    }
    return out;
  }
}
