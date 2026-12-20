// Darwin-OP walking engine for the MuJoCo viewer.
//
// The gait generator is a port of ROBOTIS Framework/src/motion/modules/Walking.cpp
// (Darwin-OP's stock walking module: sine-wave foot trajectories, no learning),
// with the parameters from RobotListener/config.ini. Process() runs every 8 ms of
// simulation time, like MotionManager on the robot.
//
// Instead of porting ROBOTIS' analytic leg IK and its motor sign table, the foot
// poses are solved with damped least squares against the kinematic tree of the
// MJCF itself, so joint axes and signs always match the simulated model.
//
// Frames: torso (MP_BODY) frame, x forward, y left, z up. Gait units follow
// ROBOTIS: millimetres, degrees, milliseconds.

const PI = 3.14159265;
const TIME_UNIT = 8; // ms
const THIGH = 93.0, CALF = 93.0, ANKLE = 33.5;
const LEG_LENGTH = THIGH + CALF + ANKLE; // 219.5 mm

// ---------------- math ----------------------------------------------------
const add = (a, b) => [a[0] + b[0], a[1] + b[1], a[2] + b[2]];
const sub = (a, b) => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const scale = (a, s) => [a[0] * s, a[1] * s, a[2] * s];
function qmul(a, b) {
  return [
    a[0] * b[0] - a[1] * b[1] - a[2] * b[2] - a[3] * b[3],
    a[0] * b[1] + a[1] * b[0] + a[2] * b[3] - a[3] * b[2],
    a[0] * b[2] - a[1] * b[3] + a[2] * b[0] + a[3] * b[1],
    a[0] * b[3] + a[1] * b[2] - a[2] * b[1] + a[3] * b[0],
  ];
}
const qconj = (q) => [q[0], -q[1], -q[2], -q[3]];
function qrot(q, v) {
  const r = qmul(qmul(q, [0, v[0], v[1], v[2]]), qconj(q));
  return [r[1], r[2], r[3]];
}
const qx = (a) => [Math.cos(a / 2), Math.sin(a / 2), 0, 0];
const qy = (a) => [Math.cos(a / 2), 0, Math.sin(a / 2), 0];
const qz = (a) => [Math.cos(a / 2), 0, 0, Math.sin(a / 2)];
// Rotation error as a rotation vector (target relative to current), torso frame.
function rotErr(qt, qc) {
  let e = qmul(qt, qconj(qc));
  if (e[0] < 0) e = e.map((v) => -v);
  return [2 * e[1], 2 * e[2], 2 * e[3]];
}
// Solve A x = b (n x n) by Gaussian elimination with partial pivoting.
function solve(A, b) {
  const n = b.length;
  const M = A.map((row, i) => [...row, b[i]]);
  for (let c = 0; c < n; c++) {
    let p = c;
    for (let r = c + 1; r < n; r++) if (Math.abs(M[r][c]) > Math.abs(M[p][c])) p = r;
    [M[c], M[p]] = [M[p], M[c]];
    const d = M[c][c] || 1e-12;
    for (let r = c + 1; r < n; r++) {
      const f = M[r][c] / d;
      for (let k = c; k <= n; k++) M[r][k] -= f * M[c][k];
    }
  }
  const x = new Array(n).fill(0);
  for (let r = n - 1; r >= 0; r--) {
    let s = M[r][n];
    for (let k = r + 1; k < n; k++) s -= M[r][k] * x[k];
    x[r] = s / (M[r][r] || 1e-12);
  }
  return x;
}
const wsin = (time, period, periodShift, mag, magShift) =>
  mag * Math.sin((2 * 3.141592 / period) * time - periodShift) + magShift;

// ---------------- kinematics from MJCF --------------------------------------
function parseChain(doc, endBody) {
  const num = (s, d) => (s ? s.trim().split(/\s+/).map(Number) : d);
  const chain = [];
  let b = doc.querySelector(`body[name="${endBody}"]`);
  for (; b && b.getAttribute("name") !== "MP_BODY"; b = b.parentElement.closest("body")) {
    const j = b.querySelector(":scope > joint");
    chain.unshift({
      name: b.getAttribute("name"),
      pos: num(b.getAttribute("pos"), [0, 0, 0]),
      quat: num(b.getAttribute("quat"), [1, 0, 0, 0]),
      joint: j ? j.getAttribute("name") : null,
      range: j && j.getAttribute("range") ? num(j.getAttribute("range")) : null,
    });
  }
  return chain;
}
// Pose of the chain's last body (or of `upTo`) in the torso frame.
function fkChain(chain, q, upTo = null) {
  let p = [0, 0, 0], R = [1, 0, 0, 0], k = 0;
  for (const b of chain) {
    p = add(p, qrot(R, b.pos));
    R = qmul(R, b.quat);
    if (b.joint) R = qmul(R, qz(q[k++])); // every Darwin joint turns about its body z
    if (upTo === b.name) break;
  }
  return { p, R };
}

class Leg {
  constructor(doc, side) {
    const s = side === "right" ? "R" : "L";
    this.chain = parseChain(doc, `MP_ANKLE2_${s}`);
    this.joints = this.chain.filter((b) => b.joint).map((b) => b.joint);
    this.range = this.chain.filter((b) => b.joint).map((b) => b.range);
    const zero = new Array(6).fill(0);
    this.hip = fkChain(this.chain, zero, `MP_THIGH2_${s}`).p;  // hip roll/pitch axes meet here
    const a0 = fkChain(this.chain, zero);
    this.ankleOffset = sub(sub(a0.p, this.hip), [0, 0, -(THIGH + CALF) / 1000]);
    this.R0 = a0.R; // foot orientation with all joints at zero (foot flat)
    // Warm start with the knee bent: a straight knee is singular and sits on
    // its joint limit, so the solver could never bend it from there.
    this.q = this.joints.map((j, i) => (/knee/.test(j) ? Math.sign(this.range[i][0] + this.range[i][1]) * 0.6 : 0));
    this.firstSolve = true;
  }
  clamp(q) {
    return q.map((v, i) => Math.min(this.range[i][1], Math.max(this.range[i][0], v)));
  }
  // Damped least squares on position + orientation, warm-started.
  solve(pT, RT, iters = 12) {
    if (this.firstSolve) { iters = 200; this.firstSolve = false; }
    const W = 0.05; // metres per radian of orientation error
    let q = this.q.slice();
    for (let it = 0; it < iters; it++) {
      const f = fkChain(this.chain, q);
      const e = [...sub(pT, f.p), ...scale(rotErr(RT, f.R), W)];
      if (Math.hypot(...e) < 2e-5) break;
      const J = []; // 6 columns
      for (let i = 0; i < 6; i++) {
        const dq = q.slice(); dq[i] += 1e-5;
        const g = fkChain(this.chain, dq);
        J.push([...scale(sub(g.p, f.p), 1e5), ...scale(rotErr(g.R, f.R), W * 1e5)]);
      }
      const A = [...Array(6)].map((_, r) => [...Array(6)].map((_, c) => {
        let s = r === c ? 1e-6 : 0;
        for (let k = 0; k < 6; k++) s += J[r][k] * J[c][k];
        return s;
      }));
      const b = J.map((col) => col.reduce((s, v, k) => s + v * e[k], 0));
      const dq = solve(A, b);
      q = this.clamp(q.map((v, i) => v + Math.max(-0.3, Math.min(0.3, dq[i]))));
    }
    const f = fkChain(this.chain, q);
    this.err = Math.hypot(...sub(pT, f.p));
    this.q = q;
    return q;
  }
}

// ---------------- ROBOTIS gait generator --------------------------------------
export class DarwinWalk {
  constructor(xmlText, params = {}) {
    const doc = new DOMParser().parseFromString(xmlText, "application/xml");
    this.legs = { right: new Leg(doc, "right"), left: new Leg(doc, "left") };
    // [Walking Config] of RobotListener/config.ini
    this.P = {
      X_OFFSET: -10, Y_OFFSET: 5, Z_OFFSET: 20, R_OFFSET: 0, P_OFFSET: 0, A_OFFSET: 0,
      HIP_PITCH_OFFSET: 13.0, PERIOD_TIME: 600, DSP_RATIO: 0.1, STEP_FB_RATIO: 0.28,
      Z_MOVE_AMPLITUDE: 40, Y_SWAP_AMPLITUDE: 20, Z_SWAP_AMPLITUDE: 5, PELVIS_OFFSET: 3.0,
      ARM_SWING_GAIN: 1.5, BALANCE_ANKLE_PITCH_GAIN: 0.1, BALANCE_ANKLE_ROLL_GAIN: 0.05,
      // Additions (not in ROBOTIS); the defaults keep the original gait.
      // MOVE_RAMP: the step length changes by at most this many mm (A: deg) per
      //   half step, so starts and stops ease in and out. 0 = jump at once.
      // ARM_ELBOW: elbow bend in deg while walking (null = leave elbows alone);
      //   ARM_ELBOW_SWING: extra bend per deg of forward arm swing.
      // HEAD_LEVEL: 0..1, tilts the head back by that share of the torso lean
      //   so the gaze stays level; HEAD_TILT: extra head tilt in deg (+ = down).
      MOVE_RAMP: 0, ARM_ELBOW: null, ARM_ELBOW_SWING: 0, HEAD_LEVEL: 0, HEAD_TILT: 0,
      ...params,
    };
    this.X_MOVE_AMPLITUDE = 0; this.Y_MOVE_AMPLITUDE = 0; this.A_MOVE_AMPLITUDE = 0;
    this.BALANCE_ENABLE = true;
    this.initialize();
  }
  setParams(p) { Object.assign(this.P, p); }
  setMove(x = 0, y = 0, a = 0) { this.X_MOVE_AMPLITUDE = x; this.Y_MOVE_AMPLITUDE = y; this.A_MOVE_AMPLITUDE = a; }

  update_param_time() {
    const P = this.P;
    this.m_PeriodTime = P.PERIOD_TIME;
    this.m_DSP_Ratio = P.DSP_RATIO;
    this.m_SSP_Ratio = 1 - P.DSP_RATIO;
    this.m_X_Swap_PeriodTime = this.m_PeriodTime / 2;
    this.m_X_Move_PeriodTime = this.m_PeriodTime * this.m_SSP_Ratio;
    this.m_Y_Swap_PeriodTime = this.m_PeriodTime;
    this.m_Y_Move_PeriodTime = this.m_PeriodTime * this.m_SSP_Ratio;
    this.m_Z_Swap_PeriodTime = this.m_PeriodTime / 2;
    this.m_Z_Move_PeriodTime = this.m_PeriodTime * this.m_SSP_Ratio / 2;
    this.m_A_Move_PeriodTime = this.m_PeriodTime * this.m_SSP_Ratio;
    this.m_SSP_Time = this.m_PeriodTime * this.m_SSP_Ratio;
    this.m_SSP_Time_Start_L = (1 - this.m_SSP_Ratio) * this.m_PeriodTime / 4;
    this.m_SSP_Time_End_L = (1 + this.m_SSP_Ratio) * this.m_PeriodTime / 4;
    this.m_SSP_Time_Start_R = (3 - this.m_SSP_Ratio) * this.m_PeriodTime / 4;
    this.m_SSP_Time_End_R = (3 + this.m_SSP_Ratio) * this.m_PeriodTime / 4;
    this.m_Phase_Time1 = (this.m_SSP_Time_End_L + this.m_SSP_Time_Start_L) / 2;
    this.m_Phase_Time2 = (this.m_SSP_Time_Start_R + this.m_SSP_Time_End_L) / 2;
    this.m_Phase_Time3 = (this.m_SSP_Time_End_R + this.m_SSP_Time_Start_R) / 2;
    // ROBOTIS keeps these in motor ticks; here they stay in degrees of joint angle.
    this.m_Pelvis_Offset = P.PELVIS_OFFSET;
    this.m_Pelvis_Swing = this.m_Pelvis_Offset * 0.35;
    this.m_Arm_Swing_Gain = P.ARM_SWING_GAIN;
  }
  update_param_move() {
    const P = this.P;
    const r = P.MOVE_RAMP;
    const toward = (cur, want, d) => (d > 0 ? cur + Math.max(-d, Math.min(d, want - cur)) : want);
    this.rX = toward(this.rX ?? 0, this.X_MOVE_AMPLITUDE, r);
    this.rY = toward(this.rY ?? 0, this.Y_MOVE_AMPLITUDE, r);
    this.rA = toward(this.rA ?? 0, this.A_MOVE_AMPLITUDE, r / 2);
    this.m_X_Move_Amplitude = this.rX;
    this.m_X_Swap_Amplitude = this.rX * P.STEP_FB_RATIO;
    this.m_Y_Move_Amplitude = this.rY / 2;
    this.m_Y_Move_Amplitude_Shift = Math.abs(this.m_Y_Move_Amplitude);
    this.m_Y_Swap_Amplitude = P.Y_SWAP_AMPLITUDE + this.m_Y_Move_Amplitude_Shift * 0.04;
    this.m_Z_Move_Amplitude = P.Z_MOVE_AMPLITUDE / 2;
    this.m_Z_Move_Amplitude_Shift = this.m_Z_Move_Amplitude / 2;
    this.m_Z_Swap_Amplitude = P.Z_SWAP_AMPLITUDE;
    this.m_Z_Swap_Amplitude_Shift = this.m_Z_Swap_Amplitude;
    this.m_A_Move_Amplitude = this.rA * PI / 180.0 / 2;
    this.m_A_Move_Amplitude_Shift = Math.abs(this.m_A_Move_Amplitude);
  }
  update_param_balance() {
    const P = this.P;
    this.m_X_Offset = P.X_OFFSET; this.m_Y_Offset = P.Y_OFFSET; this.m_Z_Offset = P.Z_OFFSET;
    this.m_R_Offset = P.R_OFFSET * PI / 180; this.m_P_Offset = P.P_OFFSET * PI / 180; this.m_A_Offset = P.A_OFFSET * PI / 180;
  }
  initialize() {
    this.X_MOVE_AMPLITUDE = 0; this.Y_MOVE_AMPLITUDE = 0; this.A_MOVE_AMPLITUDE = 0;
    this.m_X_Swap_Phase_Shift = PI; this.m_X_Swap_Amplitude_Shift = 0;
    this.m_X_Move_Phase_Shift = PI / 2; this.m_X_Move_Amplitude_Shift = 0;
    this.m_Y_Swap_Phase_Shift = 0; this.m_Y_Swap_Amplitude_Shift = 0;
    this.m_Y_Move_Phase_Shift = PI / 2;
    this.m_Z_Swap_Phase_Shift = PI * 3 / 2;
    this.m_Z_Move_Phase_Shift = PI / 2;
    this.m_A_Move_Phase_Shift = PI / 2;
    this.m_Ctrl_Running = false; this.m_Real_Running = false;
    this.rX = 0; this.rY = 0; this.rA = 0;
    this.m_Time = 0;
    this.update_param_time();
    this.update_param_move();
  }
  start() { this.m_Ctrl_Running = true; this.m_Real_Running = true; }
  stop() { this.m_Ctrl_Running = false; }
  isRunning() { return this.m_Real_Running; }

  // One 8 ms tick. gyro = [roll rate, pitch rate, yaw rate] in rad/s (torso frame).
  // Returns joint targets in radians keyed by MJCF joint name.
  process(gyro = [0, 0, 0]) {
    const T = this.m_Time;
    if (T === 0) {
      this.update_param_time();
      if (!this.m_Ctrl_Running) {
        if (this.m_X_Move_Amplitude === 0 && this.m_Y_Move_Amplitude === 0 && this.m_A_Move_Amplitude === 0) this.m_Real_Running = false;
        else { this.X_MOVE_AMPLITUDE = 0; this.Y_MOVE_AMPLITUDE = 0; this.A_MOVE_AMPLITUDE = 0; }
      }
    } else if (T >= this.m_Phase_Time1 - TIME_UNIT / 2 && T < this.m_Phase_Time1 + TIME_UNIT / 2) {
      this.update_param_move();
    } else if (T >= this.m_Phase_Time2 - TIME_UNIT / 2 && T < this.m_Phase_Time2 + TIME_UNIT / 2) {
      this.update_param_time();
      this.m_Time = this.m_Phase_Time2;
      if (!this.m_Ctrl_Running) {
        if (this.m_X_Move_Amplitude === 0 && this.m_Y_Move_Amplitude === 0 && this.m_A_Move_Amplitude === 0) this.m_Real_Running = false;
        else { this.X_MOVE_AMPLITUDE = 0; this.Y_MOVE_AMPLITUDE = 0; this.A_MOVE_AMPLITUDE = 0; }
      }
    } else if (T >= this.m_Phase_Time3 - TIME_UNIT / 2 && T < this.m_Phase_Time3 + TIME_UNIT / 2) {
      this.update_param_move();
    }
    this.update_param_balance();
    const t = this.m_Time;

    const x_swap = wsin(t, this.m_X_Swap_PeriodTime, this.m_X_Swap_Phase_Shift, this.m_X_Swap_Amplitude, this.m_X_Swap_Amplitude_Shift);
    const y_swap = wsin(t, this.m_Y_Swap_PeriodTime, this.m_Y_Swap_Phase_Shift, this.m_Y_Swap_Amplitude, this.m_Y_Swap_Amplitude_Shift);
    const z_swap = wsin(t, this.m_Z_Swap_PeriodTime, this.m_Z_Swap_Phase_Shift, this.m_Z_Swap_Amplitude, this.m_Z_Swap_Amplitude_Shift);

    const XP = this.m_X_Move_PeriodTime, YP = this.m_Y_Move_PeriodTime, ZP = this.m_Z_Move_PeriodTime, AP = this.m_A_Move_PeriodTime;
    const XA = this.m_X_Move_Amplitude, XS = this.m_X_Move_Amplitude_Shift;
    const YA = this.m_Y_Move_Amplitude, YS = this.m_Y_Move_Amplitude_Shift;
    const ZA = this.m_Z_Move_Amplitude, ZS = this.m_Z_Move_Amplitude_Shift;
    const AA = this.m_A_Move_Amplitude, AS = this.m_A_Move_Amplitude_Shift;
    const sL = this.m_SSP_Time_Start_L, eL = this.m_SSP_Time_End_L, sR = this.m_SSP_Time_Start_R, eR = this.m_SSP_Time_End_R;
    const phL = (P) => (2 * PI / P) * sL, phR = (P) => (2 * PI / P) * sR + PI;
    const xps = this.m_X_Move_Phase_Shift, yps = this.m_Y_Move_Phase_Shift, zps = this.m_Z_Move_Phase_Shift, aps = this.m_A_Move_Phase_Shift;
    const zL = (tt) => wsin(tt, ZP, zps + (2 * PI / ZP) * sL, ZA, ZS);
    const zR = (tt) => wsin(tt, ZP, zps + (2 * PI / ZP) * sR, ZA, ZS);

    let xl, yl, zl, cl, xr, yr, zr, cr, pel_l, pel_r;
    const firstHalf = (tt) => {
      xl = wsin(tt, XP, xps + phL(XP), XA, XS); yl = wsin(tt, YP, yps + phL(YP), YA, YS); cl = wsin(tt, AP, aps + phL(AP), AA, AS);
      xr = wsin(tt, XP, xps + phL(XP), -XA, -XS); yr = wsin(tt, YP, yps + phL(YP), -YA, -YS); cr = wsin(tt, AP, aps + phL(AP), -AA, -AS);
    };
    const secondHalf = (tt) => {
      xl = wsin(tt, XP, xps + phR(XP), XA, XS); yl = wsin(tt, YP, yps + phR(YP), YA, YS); cl = wsin(tt, AP, aps + phR(AP), AA, AS);
      xr = wsin(tt, XP, xps + phR(XP), -XA, -XS); yr = wsin(tt, YP, yps + phR(YP), -YA, -YS); cr = wsin(tt, AP, aps + phR(AP), -AA, -AS);
    };
    if (t <= sL) {
      firstHalf(sL); zl = zL(sL); zr = zR(sR); pel_l = 0; pel_r = 0;
    } else if (t <= eL) {
      firstHalf(t); zl = zL(t); zr = zR(sR);
      pel_l = wsin(t, ZP, zps + (2 * PI / ZP) * sL, this.m_Pelvis_Swing / 2, this.m_Pelvis_Swing / 2);
      pel_r = wsin(t, ZP, zps + (2 * PI / ZP) * sL, -this.m_Pelvis_Offset / 2, -this.m_Pelvis_Offset / 2);
    } else if (t <= sR) {
      firstHalf(eL); zl = zL(eL); zr = zR(sR); pel_l = 0; pel_r = 0;
    } else if (t <= eR) {
      secondHalf(t); zl = zL(eL); zr = zR(t);
      pel_l = wsin(t, ZP, zps + (2 * PI / ZP) * sR, this.m_Pelvis_Offset / 2, this.m_Pelvis_Offset / 2);
      pel_r = wsin(t, ZP, zps + (2 * PI / ZP) * sR, -this.m_Pelvis_Swing / 2, -this.m_Pelvis_Swing / 2);
    } else {
      secondHalf(eR); zl = zL(eL); zr = zR(eR); pel_l = 0; pel_r = 0;
    }

    const ep = {
      right: [x_swap + xr + this.m_X_Offset, y_swap + yr - this.m_Y_Offset / 2, z_swap + zr + this.m_Z_Offset,
              -this.m_R_Offset / 2, this.m_P_Offset, cr - this.m_A_Offset / 2],
      left: [x_swap + xl + this.m_X_Offset, y_swap + yl + this.m_Y_Offset / 2, z_swap + zl + this.m_Z_Offset,
             this.m_R_Offset / 2, this.m_P_Offset, cl + this.m_A_Offset / 2],
    };
    // Gyro balance (ROBOTIS feeds gyro into knee / ankle ticks; here it tilts the
    // foot targets, which the IK turns into ankle motion).
    if (this.BALANCE_ENABLE) {
      for (const k of ["right", "left"]) {
        ep[k][3] += this.P.BALANCE_ANKLE_ROLL_GAIN * gyro[0];
        ep[k][4] += this.P.BALANCE_ANKLE_PITCH_GAIN * gyro[1];
      }
    }
    this.lastEp = ep;

    // Arm swing (degrees in ROBOTIS); positive = hand forward for that arm.
    const armR = XA === 0 ? 0 : wsin(t, this.m_PeriodTime, PI * 1.5, -XA * this.m_Arm_Swing_Gain, 0);
    const armL = XA === 0 ? 0 : wsin(t, this.m_PeriodTime, PI * 1.5, XA * this.m_Arm_Swing_Gain, 0);

    if (this.m_Real_Running) {
      this.m_Time += TIME_UNIT;
      if (this.m_Time >= this.m_PeriodTime) this.m_Time = 0;
    }

    const out = {};
    const lean = qy((-this.P.HIP_PITCH_OFFSET * PI) / 180); // torso leans forward
    for (const [k, e] of Object.entries(ep)) {
      const leg = this.legs[k];
      const pel = ((k === "right" ? pel_r : pel_l) * PI) / 180;
      const Rf = qmul(qz(e[5]), qmul(qy(e[4]), qx(e[3])));
      const Rleg = qmul(lean, qx(pel));
      // ankle point relative to the hip, before the hip-level rotations
      const ankleV = add([e[0] / 1000, e[1] / 1000, (e[2] - LEG_LENGTH) / 1000], qrot(Rf, [0, 0, ANKLE / 1000]));
      const pT = add(leg.hip, qrot(Rleg, add(ankleV, leg.ankleOffset)));
      const RT = qmul(qmul(Rleg, Rf), leg.R0);
      const q = leg.solve(pT, RT);
      leg.joints.forEach((j, i) => { out[j] = q[i]; });
    }
    this.armSwing = { right: (armR * PI) / 180, left: (armL * PI) / 180 };
    const P2 = this.P;
    if (P2.ARM_ELBOW !== null && P2.ARM_ELBOW !== undefined) {
      // Elbows bend forward: r_el positive, l_el negative (MJCF joint ranges).
      const bend = (sw) => ((P2.ARM_ELBOW + P2.ARM_ELBOW_SWING * Math.max(0, sw)) * PI) / 180;
      out.r_el = bend(armR);
      out.l_el = -bend(armL);
    }
    if (P2.HEAD_LEVEL || P2.HEAD_TILT) {
      // head_tilt + = nose down; the torso leans forward by HIP_PITCH_OFFSET.
      out.head_tilt = ((P2.HEAD_TILT - P2.HEAD_LEVEL * P2.HIP_PITCH_OFFSET) * PI) / 180;
    }
    return out;
  }
}

// ---------------------------------------------------------------------------
// ZmpWalk: port of Team DARwIn / UPennalizers BasicWalk.lua, the DARwIn-OP walk
// that won RoboCup 2011 KidSize (open source, github.com/UPenn-RoboCup).
// Each step is planned on its own: footstep targets from the velocity, then a
// torso path from the analytic solution of the linear inverted pendulum for a
// piecewise-linear ZMP (torso -> support foot -> next torso). Swing feet follow
// a skewed cosine. Same interface as DarwinWalk so the viewer can run either.
// Units as in UPenn: metres, radians, seconds; setMove takes mm and degrees
// per step like DarwinWalk.
// ---------------------------------------------------------------------------
const se2 = {
  global: (p, u) => { const c = Math.cos(u[2]), s = Math.sin(u[2]); return [u[0] + c * p[0] - s * p[1], u[1] + s * p[0] + c * p[1], u[2] + p[2]]; },
  relative: (p, u) => { const c = Math.cos(u[2]), s = Math.sin(u[2]), dx = p[0] - u[0], dy = p[1] - u[1]; return [c * dx + s * dy, -s * dx + c * dy, p[2] - u[2]]; },
  interp: (t, a, b) => { const da = Math.atan2(Math.sin(b[2] - a[2]), Math.cos(b[2] - a[2])); return [a[0] + t * (b[0] - a[0]), a[1] + t * (b[1] - a[1]), a[2] + t * da]; },
};
const clamp = (v, lo, hi) => Math.min(Math.max(v, lo), hi);
// UPenn's DARwIn-OP torso frame has the hips at (0, +-0.037, -0.096); in this
// MJCF they are at (-0.005, +-0.037, -0.1222) from MP_BODY.
const UPENN_TO_MPBODY = [-0.005, 0, -0.0262];
const FOOT_HEIGHT = 0.0335;

export class ZmpWalk {
  constructor(xmlText, params = {}) {
    const doc = new DOMParser().parseFromString(xmlText, "application/xml");
    this.legs = { right: new Leg(doc, "right"), left: new Leg(doc, "left") };
    // Config_OP_Walk.lua (real DARwIn-OP), plus additions marked (+).
    this.P = {
      stanceLimitX: [-0.10, 0.10], stanceLimitY: [0.07, 0.20], stanceLimitA: [0, 30 * PI / 180],
      velLimitX: [-0.03, 0.08], velLimitY: [-0.03, 0.03], velLimitA: [-0.4, 0.4], velDelta: [0.02, 0.02, 0.15],
      footSizeX: [-0.05, 0.05], stanceLimitMarginY: 0.015,
      bodyHeight: 0.295, bodyTilt: 20 * PI / 180, footX: -0.020, footY: 0.035, supportX: 0, supportY: 0.010,
      tStep: 0.25, tZmp: 0.165, stepHeight: 0.035, phSingle: [0.1, 0.9],
      // gyro feedback, rad of foot tilt per rad/s (UPenn adds it to the ankle joints)
      ankleGyroX: 0.05, ankleGyroY: 0.05, gyroSmooth: 0.9,
      // (+) arm swing in rad per m of foot advance, elbow bend, head level
      armSwing: 0, armElbow: null, headLevel: 0,
      // (+) human-style roll-over, as in DrGuero2001's "natural walking" videos:
      // the trailing foot lifts its heel and pivots on the toe before it swings
      // (toeOff, rad), lands heel first with the toe up (heelStrike, rad) and
      // rolls flat. footToe/footHeel: sole length ahead of / behind the ankle.
      toeOff: 0, heelStrike: 0, footToe: 0.052, footHeel: 0.052,
      // (+) straight-knee stance: while walking, the torso height is set each tick
      // so the support knee bends kneeStance rad (null = fixed bodyHeight), but
      // no higher than a grounded other foot reaches with kneeMin, and at most
      // maxRise above bodyHeight; heightTau (s) smooths it.
      kneeStance: null, kneeMin: 0.12, maxRise: 0.03, heightTau: 0.04,
      // (+) swing shape: swingZPeak = share of the swing where the foot is highest
      // (0.5 = UPenn); swingXPow > 1 holds the foot back early so it rises behind
      // (heel kicked up, knee folded) and then reaches forward to land.
      swingZPeak: 0.5, swingXPow: 1,
      // (+) heading hold: the yaw-rate gyro is integrated while walking and each
      // step adds -headingGain * (heading error) rad of turn (at most headingMax),
      // so slipping feet do not slowly turn the robot. 0 = off (UPenn).
      headingGain: 0, headingMax: 0.08,
      // (+) stopDecel: on stop(), slow down by velDelta per step first and only
      // then bring the feet together (UPenn stops in one step from any speed,
      // which spins the robot on its support foot after long strides).
      stopDecel: false,
      ...params,
    };
    this.t = 0;
    this.uTorso = [this.P.supportX, 0, 0];
    this.uLeft = se2.global([-this.P.supportX, this.P.footY, 0], this.uTorso);
    this.uRight = se2.global([-this.P.supportX, -this.P.footY, 0], this.uTorso);
    this.uLeft1 = this.uLeft2 = this.uLeft; this.uRight1 = this.uRight2 = this.uRight;
    this.uTorso1 = this.uTorso2 = this.uTorso; this.uSupport = this.uTorso;
    this.velCurrent = [0, 0, 0]; this.velCommand = [0, 0, 0];
    this.active = false; this.started = false; this.iStep0 = -1; this.iStep = 0; this.tLastStep = 0;
    this.stopRequest = 2; this.initialStep = 2; this.supportLeg = 0; this.ph = 0;
    this.aXP = this.aXN = this.aYP = this.aYN = 0; this.m1X = this.m2X = this.m1Y = this.m2Y = 0;
    this.ankleShift = [0, 0];
    this.zLeft = 0; this.zRight = 0;
    this.armSwing = { right: 0, left: 0 };
    this.zTorso = this.P.bodyHeight;
    this.yawEst = 0; this.yawRef = 0;
  }
  // DarwinWalk compatibility
  get m_Ctrl_Running() { return this.active && this.stopRequest === 0; }
  get m_Time() { return this.t; }
  isRunning() { return this.active; }
  setParams(p) { Object.assign(this.P, p); }
  get HIP_PITCH_OFFSET_DEG() { return (this.P.bodyTilt * 180) / PI; }
  setMove(x = 0, y = 0, a = 0) {
    const P = this.P;
    this.velCommand = [clamp(x / 1000, P.velLimitX[0], P.velLimitX[1]), clamp(y / 1000, P.velLimitY[0], P.velLimitY[1]), clamp((a * PI) / 180, P.velLimitA[0], P.velLimitA[1])];
  }
  start() {
    this.stopRequest = 0;
    if (!this.active) { this.active = true; this.started = false; this.iStep0 = -1; this.tLastStep = this.t; this.initialStep = 2; }
  }
  stop() {
    if (this.P.stopDecel && this.stopRequest === 0) { this.velCommand = [0, 0, 0]; this.stopRequest = 3; } // 3 = slowing down
    else if (this.stopRequest !== 3) this.stopRequest = Math.max(1, this.stopRequest);
  }

  stepDestination(left, vel) {
    const P = this.P, u0 = se2.interp(0.5, this.uLeft1, this.uRight1);
    const u2 = se2.global(scale(vel, 0.5), se2.global(vel, u0));
    const other = left ? this.uRight1 : this.uLeft1, s = left ? 1 : -1;
    const rel = se2.relative(se2.global([0, s * P.footY, 0], u2), other);
    const toe = -s * P.footSizeX[0] * rel[2], heel = -s * P.footSizeX[1] * rel[2];
    const limitY = Math.max(P.stanceLimitY[0], 2 * P.footY - P.stanceLimitMarginY + Math.max(toe, heel));
    rel[0] = clamp(rel[0], P.stanceLimitX[0], P.stanceLimitX[1]);
    rel[1] = left ? clamp(rel[1], limitY, P.stanceLimitY[1]) : clamp(rel[1], -P.stanceLimitY[1], -limitY);
    rel[2] = left ? clamp(rel[2], P.stanceLimitA[0], P.stanceLimitA[1]) : clamp(rel[2], -P.stanceLimitA[1], -P.stanceLimitA[0]);
    return se2.global(rel, other);
  }
  stepTorso(uL, uR, f) {
    const P = this.P;
    return se2.interp(f, se2.global([P.supportX, P.supportY, 0], uL), se2.global([P.supportX, -P.supportY, 0], uR));
  }
  zmpSolve(zs, z1, z2, x1, x2) {
    const P = this.P, T = P.tStep, T1 = T * P.phSingle[0], T2 = T * P.phSingle[1], tz = P.tZmp;
    const m1 = (zs - z1) / T1, m2 = -(zs - z2) / (T - T2);
    const c1 = x1 - z1 + tz * m1 * Math.sinh(-T1 / tz), c2 = x2 - z2 + tz * m2 * Math.sinh((T - T2) / tz);
    const e = Math.exp(T / tz);
    return [(c2 - c1 / e) / (e - 1 / e), (c1 * e - c2) / (e - 1 / e)];
  }
  zmpCom(ph) {
    const P = this.P, T = P.tStep, tz = P.tZmp, e = Math.exp((T * ph) / tz);
    const com = [this.uSupport[0] + this.aXP * e + this.aXN / e, this.uSupport[1] + this.aYP * e + this.aYN / e, 0];
    if (ph < P.phSingle[0]) {
      const d = T * (ph - P.phSingle[0]);
      com[0] += this.m1X * d - tz * this.m1X * Math.sinh(d / tz); com[1] += this.m1Y * d - tz * this.m1Y * Math.sinh(d / tz);
    } else if (ph > P.phSingle[1]) {
      const d = T * (ph - P.phSingle[1]);
      com[0] += this.m2X * d - tz * this.m2X * Math.sinh(d / tz); com[1] += this.m2Y * d - tz * this.m2Y * Math.sinh(d / tz);
    }
    com[2] = ph * (this.uLeft2[2] + this.uRight2[2]) / 2 + (1 - ph) * (this.uLeft1[2] + this.uRight1[2]) / 2;
    return com;
  }
  footPhase(ph) {
    const P = this.P;
    const s = Math.min(Math.max(ph - P.phSingle[0], 0) / (P.phSingle[1] - P.phSingle[0]), 1);
    const sk = Math.pow(s, 0.8) - 0.17 * s * (1 - s);
    const p = P.swingZPeak, sz = sk < p ? 0.5 * sk / p : 0.5 + 0.5 * (sk - p) / (1 - p);
    return [0.5 * (1 - Math.cos(PI * Math.pow(sk, P.swingXPow))), 0.5 * (1 - Math.cos(2 * PI * sz)), s];
  }
  // (+) torso height for a straight-ish support knee. Hip-to-ankle distance for
  // knee angle k is 2*THIGH*cos(k/2) (equal links, no ankle offset in this MJCF).
  torsoHeight(feet, uT, qTorso) {
    const P = this.P;
    if (P.kneeStance === null || P.kneeStance === undefined || !this.active) return [P.bodyHeight, Infinity];
    const reachZ = (f, k) => {
      const hipOff = qrot(qTorso, [0, f.side === "left" ? 0.037 : -0.037, -0.096]); // UPenn hip
      const hx = f.ankleW[0] - uT[0] - hipOff[0], hy = f.ankleW[1] - uT[1] - hipOff[1];
      const d = (2 * THIGH / 1000) * Math.cos(k / 2);
      return f.ankleW[2] - hipOff[2] + Math.sqrt(Math.max(0, d * d - hx * hx - hy * hy));
    };
    const support = this.supportLeg === 0 ? "left" : "right";
    let z = Infinity, reach = Infinity; // reach: highest torso any grounded leg still reaches (knee 0.03 rad)
    for (const f of feet) {
      if (f.side !== support && !f.grounded) continue;
      z = Math.min(z, reachZ(f, f.side === support ? P.kneeStance : P.kneeMin));
      reach = Math.min(reach, reachZ(f, 0.03));
    }
    return [clamp(z, P.bodyHeight - 0.01, P.bodyHeight + P.maxRise), reach];
  }
  // (+) pitch of the moving foot over one step: heel rises during the first
  // double support, toe-down to toe-up through the swing, flat again after landing.
  footPitch(ph, s) {
    const P = this.P, sm = (x) => { x = clamp(x, 0, 1); return x * x * (3 - 2 * x); };
    // only when walking forward; stepping in place, turning or backing up stays flat-footed
    const k = clamp(this.velCurrent[0] / 0.02, 0, 1);
    if (ph < P.phSingle[0]) return k * P.toeOff * sm(ph / P.phSingle[0]);
    if (ph > P.phSingle[1]) return -k * P.heelStrike * (1 - sm((ph - P.phSingle[1]) / (1 - P.phSingle[1])));
    const b = sm(s);
    return k * (P.toeOff * (1 - b) - P.heelStrike * b);
  }
  updateVelocity() {
    const P = this.P;
    for (let i = 0; i < 3; i++) this.velCurrent[i] += clamp(this.velCommand[i] - this.velCurrent[i], -P.velDelta[i], P.velDelta[i]);
    if (this.initialStep > 0) { this.velCurrent = [0, 0, 0]; this.initialStep--; }
  }
  newStep() {
    const P = this.P;
    this.updateVelocity();
    if (this.stopRequest === 3 && Math.max(...this.velCurrent.map(Math.abs)) <= P.velDelta[0] + 1e-9) this.stopRequest = 1;
    this.iStep0 = this.iStep;
    this.supportLeg = this.iStep % 2; // 0 = left support
    this.uLeft1 = this.uLeft2; this.uRight1 = this.uRight2; this.uTorso1 = this.uTorso2;
    if (this.stopRequest === 1) { // final step: bring the feet together
      this.stopRequest = 2; this.velCurrent = [0, 0, 0]; this.velCommand = [0, 0, 0];
      if (this.supportLeg === 0) this.uRight2 = se2.global([0, -2 * P.footY, 0], this.uLeft1);
      else this.uLeft2 = se2.global([0, 2 * P.footY, 0], this.uRight1);
    } else {
      // heading hold: the intended heading advances by the commanded turn only
      this.yawRef += this.velCurrent[2];
      const corr = clamp(-P.headingGain * (this.yawEst - this.yawRef), -P.headingMax, P.headingMax);
      const vel = [this.velCurrent[0], this.velCurrent[1], this.velCurrent[2] + corr];
      if (this.supportLeg === 0) this.uRight2 = this.stepDestination(false, vel);
      else this.uLeft2 = this.stepDestination(true, vel);
    }
    this.uTorso2 = this.stepTorso(this.uLeft2, this.uRight2, 0.5);
    const sup = this.supportLeg === 0 ? this.uLeft1 : this.uRight1;
    this.uSupport = se2.global([P.supportX, this.supportLeg === 0 ? P.supportY : -P.supportY, 0], sup);
    const T = P.tStep;
    this.m1X = (this.uSupport[0] - this.uTorso1[0]) / (T * P.phSingle[0]);
    this.m2X = (this.uTorso2[0] - this.uSupport[0]) / (T * (1 - P.phSingle[1]));
    this.m1Y = (this.uSupport[1] - this.uTorso1[1]) / (T * P.phSingle[0]);
    this.m2Y = (this.uTorso2[1] - this.uSupport[1]) / (T * (1 - P.phSingle[1]));
    [this.aXP, this.aXN] = this.zmpSolve(this.uSupport[0], this.uTorso1[0], this.uTorso2[0], this.uTorso1[0], this.uTorso2[0]);
    [this.aYP, this.aYN] = this.zmpSolve(this.uSupport[1], this.uTorso1[1], this.uTorso2[1], this.uTorso1[1], this.uTorso2[1]);
  }

  // One 8 ms tick. gyro = [roll rate, pitch rate, yaw rate] in rad/s (torso frame).
  process(gyro = [0, 0, 0]) {
    const P = this.P;
    this.t += TIME_UNIT / 1000;
    let zL = 0, zR = 0, phS = 0, pitchL = 0, pitchR = 0;
    if (this.active) {
      if (!this.started) { this.started = true; this.tLastStep = this.t; }
      let ph = (this.t - this.tLastStep) / P.tStep;
      if (ph > 1) { this.iStep++; ph -= Math.floor(ph); this.tLastStep += P.tStep; }
      if (this.iStep > this.iStep0 && this.stopRequest === 2) { this.stopRequest = 0; this.active = false; }
      else {
        if (this.iStep > this.iStep0) this.newStep();
        const [xf, zf, s] = this.footPhase(ph);
        const lift = this.initialStep > 0 ? 0 : P.stepHeight * zf;
        const pitch = this.initialStep > 0 || this.stopRequest === 2 ? 0 : this.footPitch(ph, s);
        if (this.supportLeg === 0) { this.uRight = se2.interp(xf, this.uRight1, this.uRight2); zR = lift; pitchR = pitch; }
        else { this.uLeft = se2.interp(xf, this.uLeft1, this.uLeft2); zL = lift; pitchL = pitch; }
        this.uTorso = this.zmpCom(ph);
        this.ph = ph; phS = s;
      }
    }
    if (!this.active) this.uTorso = this.stepTorso(this.uLeft, this.uRight, 0.5);
    const uT = se2.global([-P.footX, 0, 0], this.uTorso);

    if (this.active) this.yawEst += gyro[2] * TIME_UNIT / 1000;
    else { this.yawEst = 0; this.yawRef = 0; }
    // gyro feedback (low-passed like UPenn), applied as foot tilt
    const k = P.gyroSmooth;
    this.ankleShift[0] += k * (P.ankleGyroX * gyro[1] - this.ankleShift[0]);
    this.ankleShift[1] += k * (P.ankleGyroY * gyro[0] - this.ankleShift[1]);

    // torso pose in the walk frame, then each foot relative to the torso
    const qTorso = qmul(qz(uT[2]), qy(P.bodyTilt));
    const feet = [];
    for (const [side, u, z, pitch] of [["left", this.uLeft, zL, pitchL], ["right", this.uRight, zR, pitchR]]) {
      // pitch > 0 = toe down, pivoting on the toe; < 0 = toe up, on the heel
      const pivot = [pitch > 0 ? P.footToe : -P.footHeel, 0, 0];
      const qPitch = qmul(qz(u[2]), qy(pitch));
      const sole = add(add([u[0], u[1], z], qrot(qz(u[2]), pivot)), scale(qrot(qPitch, pivot), -1));
      const qFoot = qmul(qPitch, qmul(qy(this.ankleShift[0]), qx(this.ankleShift[1])));
      const ankleW = add(sole, qrot(qFoot, [0, 0, FOOT_HEIGHT]));
      feet.push({ side, ankleW, qFoot, grounded: z < 0.006 }); // near the floor: limits the torso height too
    }
    const [zTarget, zReach] = this.torsoHeight(feet, uT, qTorso);
    this.zTorso += (1 - Math.exp(-TIME_UNIT / 1000 / P.heightTau)) * (zTarget - this.zTorso);
    this.zTorso = Math.min(this.zTorso, zReach); // the smoothing must not lift a foot off the floor
    const pTorso = [uT[0], uT[1], this.zTorso];
    const qTorsoInv = qconj(qTorso);
    const out = {};
    for (const { side, ankleW, qFoot } of feet) {
      const pRel = qrot(qTorsoInv, sub(ankleW, pTorso));      // UPenn torso frame
      const pT = add(pRel, UPENN_TO_MPBODY);                  // MP_BODY frame
      const RT = qmul(qmul(qTorsoInv, qFoot), this.legs[side].R0);
      const q = this.legs[side].solve(pT, RT);
      this.legs[side].joints.forEach((j, i) => { out[j] = q[i]; });
    }
    // (+) arms swing against the legs: each hand follows the opposite foot
    const adv = (u) => se2.relative(u, uT)[0];
    this.armSwing = { right: P.armSwing * adv(this.uLeft), left: P.armSwing * adv(this.uRight) };
    if (P.armElbow !== null && P.armElbow !== undefined) {
      const bend = (sw) => P.armElbow + 0.6 * Math.max(0, sw);
      out.r_el = bend(this.armSwing.right); out.l_el = -bend(this.armSwing.left);
    }
    if (P.headLevel) out.head_tilt = -P.headLevel * P.bodyTilt;
    this.lastPhase = phS;
    return out;
  }
}

// Kinematics helpers, also used by the motion retargeting tools.
export { Leg, parseChain, fkChain };
