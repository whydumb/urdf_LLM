// Mixamo clip -> Darwin-OP motion that keeps its balance.
//   node retarget.mjs <clip.fbx> [out.json] [--speed 0.8] [--tilt 0.7]
//
// 1. Scale the human to Darwin's leg length (0.186 m hip-to-ankle).
// 2. Feet: find when each human foot is planted. A planted robot foot stays put
//    (flat, at the mean planted spot); a swinging foot follows the human foot,
//    corrected so it lifts off and lands exactly at those spots. Feet are kept
//    at least FOOT_GAP apart sideways, since Darwin's feet are wide, and never
//    turned towards each other more than TOE_IN (the knees would meet).
// 3. Torso orientation follows the human chest frame. Arms match the human upper
//    arm and forearm directions, the head the human head's facing direction.
// 4. Balance: the ZMP must stay under the planted foot (or between both feet).
//    From that ZMP path, solve for the centre-of-mass path (cart-table model,
//    solved as one tridiagonal system, so the robot shifts its weight *before*
//    lifting a foot), then move the torso until the whole-body CoM (computed by
//    MuJoCo from every body's mass) follows it.
// 5. Self-collision: where MuJoCo finds an arm inside the torso, head or a leg,
//    or the head inside the torso, those joints are stepped out of it, and the
//    fixes spread smoothly over the neighbouring frames. Where the legs touch
//    each other, the feet are moved apart and it all runs again; where a thigh
//    meets the torso, the torso is raised (see retarget below).
import fs from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { DOMParser } from "linkedom";
import * as G from "../gait.mjs";
import { loadClip } from "./fbx.mjs";
import * as M from "./math.mjs";
import { bodiesAt, contactAt, pairsAt, setMargin } from "./collide.mjs";

const { Leg, parseChain, fkChain } = await import(pathToFileURL(path.join(G.PUB, "mujoco/walkEngine.js")).href);
const doc = new DOMParser().parseFromString(G.XML, "application/xml");

const LEG_LEN = 0.186;       // Darwin thigh + calf
const SOLE = G.SOLE;         // ankle joint height above the sole
const FOOT_GAP = 0.08;       // minimum distance between the two ankles, sideways (= the walking stance)
const KNEE_NOM = 0.6;        // knee bend when the human stands straight (a straight knee is singular)
const KNEE_MIN = 0.12;       // never ask for a straighter knee than this
const KNEE_MAX = 2.0;        // nor a deeper bend: past ~2.2 rad the heel hits the hip and the thigh the torso
const STEP_X = 0.08;         // a planted foot lands at most this far ahead of / behind the other one
const STEP_Y = 0.15;         // ... and at most this far out sideways (at least FOOT_GAP)
const STEP_YAW = 0.6;        // ... turned at most this much against it
const TOE_IN = Number(process.env.TOE_IN ?? 0.15); // ... but toes turned towards each other at most this much (pigeon-toed, the knees meet)
const SWING_X = 0.1;         // a swinging foot stays within this of the standing foot, fore and aft,
const SWING_Z = [0.012, 0.07]; // and between these heights mid-swing (no stomping the floor, no high kicks)
const TORSO_TWIST = 0.25; // rad the torso may turn past the feet (hip yaw)
const SHIFT_TIME = 0.35;     // s on both feet before a foot lifts, to move the weight over (stretched if shorter)
const PAD = [0.3, 0.8];      // s of standing still added before / after the clip
const VMAX = 6;              // rad/s, about an MX-28's no-load speed: arm and head angles are rate-limited to it
const CLEAR_STEP = 0.04;     // rad per step when moving an arm or the head out of a collision
const CLEAR_EXTRA = 0.03;    // rad more once clear, for some room
const CLEAR_MARGIN = 0.0005; // m: parts are cleared to this gap, so rounding and in-between frames stay clear
const LEG_MARGIN = 0.003;    // m: ... arms from the legs to this one (balance feedback moves the legs off the planned angles)
const LEG_BODIES = /^(pelvis|thigh|tibia|ankle)/;
const SPREAD_STEP = 0.01;    // m each foot moves out per round where the legs touch each other
const SPREAD_ROUNDS = 4;     // at most this many rounds (4 cm per foot)
const LIFT_STEP = 0.008;     // m the torso is raised per round where a thigh meets it (the hips bend less)
const g = 9.81;
const SIDES = ["L", "R"];
const HUMAN = { L: "Left", R: "Right" };

// ---- robot kinematics --------------------------------------------------------
const ARMS = Object.fromEntries(SIDES.map((s) => {
  const chain = parseChain(doc, `MP_ARM_LOW_${s}`);
  const joints = chain.filter((b) => b.joint).map((b) => b.joint);
  const range = chain.filter((b) => b.joint).map((b) => b.range);
  const tip = [0.12, s === "R" ? -0.016 : 0.016, 0];
  const S = fkChain(chain, [0, 0, 0], `MP_ARM_HIGH_${s}`).p; // shoulder: where pitch and roll axes meet
  const E0 = fkChain(chain, [0, 0, 0]).p;
  return [s, { chain, joints, range, tip, S, L1: M.norm(M.sub(E0, S)), L2: M.norm(tip) }];
}));
const armFK = (A, q) => { const f = fkChain(A.chain, q); return { E: f.p, H: M.add(f.p, M.qrot(f.R, A.tip)) }; };
const HEAD = (() => {
  const chain = parseChain(doc, "MP_HEAD");
  const range = chain.filter((b) => b.joint).map((b) => b.range);
  const fwdLocal = M.qrot(M.qconj(fkChain(chain, [0, 0]).R), [1, 0, 0]);
  return { chain, range, dir: (q) => M.qrot(fkChain(chain, q).R, fwdLocal) };
})();
const clampTo = (range) => (q) => q.map((v, i) => M.clamp(v, range[i][0], range[i][1]));

// ---- human frames ------------------------------------------------------------
function chestFrame(F) {
  const up = M.unit(M.sub(F.Neck.p, F.Hips.p)); // Darwin's torso is one piece: take the whole spine
  let left = M.add(M.sub(F.LeftArm.p, F.RightArm.p), M.sub(F.LeftUpLeg.p, F.RightUpLeg.p));
  left = M.unit(M.sub(left, M.scale(up, M.dot(left, up))));
  return M.quatFromBasis(M.cross(left, up), left, up);
}
const dist = (a, b) => M.norm(M.sub(a, b));
const pct = (a, p) => { const s = [...a].sort((x, y) => x - y); return s[Math.min(s.length - 1, Math.floor(p * s.length))]; };

// runs of true in a boolean array -> [{a, b}] (inclusive)
const runs = (arr, val = true) => {
  const out = []; let a = -1;
  arr.forEach((v, i) => { if (v === val && a < 0) a = i; if (v !== val && a >= 0) { out.push({ a, b: i - 1 }); a = -1; } });
  if (a >= 0) out.push({ a, b: arr.length - 1 });
  return out;
};
// fill gaps of `val` shorter than n frames with !val
const dropShort = (arr, val, n) => { for (const r of runs(arr, val)) if (r.b - r.a + 1 < n && r.a > 0 && r.b < arr.length - 1) for (let i = r.a; i <= r.b; i++) arr[i] = !val; };

// Thomas algorithm: CoM path c whose cart-table ZMP  c - (h/g) c''  equals p.
function comFromZmp(p, h, dt) {
  const n = p.length, a = h / (g * dt * dt);
  if (n < 3) return p.slice();
  const cp = new Array(n).fill(0), dp = new Array(n).fill(0), c = new Array(n);
  // boundary rows: c0 = p0, c_{n-1} = p_{n-1}
  cp[0] = 0; dp[0] = p[0];
  for (let i = 1; i < n - 1; i++) {
    const m = (1 + 2 * a) - (-a) * cp[i - 1];
    cp[i] = -a / m; dp[i] = (p[i] + a * dp[i - 1]) / m;
  }
  c[n - 1] = p[n - 1];
  for (let i = n - 2; i >= 0; i--) c[i] = dp[i] - cp[i] * c[i + 1];
  return c;
}
const gaussSmooth = (a, sigma) => {
  if (sigma <= 0) return a.slice();
  const r = Math.ceil(3 * sigma), w = [...Array(2 * r + 1)].map((_, k) => Math.exp(-((k - r) ** 2) / (2 * sigma * sigma)));
  return a.map((_, i) => { let s = 0, ws = 0; for (let k = -r; k <= r; k++) { const j = M.clamp(i + k, 0, a.length - 1); s += a[j] * w[k + r]; ws += w[k + r]; } return s / ws; });
};

// ---- whole-body CoM via MuJoCo ---------------------------------------------
const JIDX = Object.fromEntries(G.JOINTS.map((j, i) => [j, i]));
const ROOT = G.bid("MP_BODY");
function wholeBodyCom(p, q, joints) {
  const sim = G.SIM;
  sim.qpos.set([...p, ...q]);
  for (const j of G.JOINTS) sim.qpos[7 + JIDX[j]] = joints[j] ?? 0;
  sim.forward();
  return [sim.subtree_com[ROOT * 3], sim.subtree_com[ROOT * 3 + 1], sim.subtree_com[ROOT * 3 + 2]];
}

// Legs touching each other (knees, shins) cannot be stepped apart like an arm:
// their angles follow from where the feet are. So retarget, find the frames
// where the legs touch, move the feet out sideways there (a planted foot over
// its whole plant, a swinging one smoothly), and retarget again. Where a thigh
// meets the torso, raise the torso there instead.
export function retarget(clip, opts = {}) {
  let push = null, m;
  for (let round = 0; ; round++) {
    m = retargetOnce(clip, opts, push);
    const { legHit, hipHit, ...out } = m;
    if (!(legHit.some(Boolean) || hipHit.some(Boolean)) || round >= SPREAD_ROUNDS) {
      const mm = (a) => (push ? Math.round(1000 * Math.max(...a)) : 0);
      return { ...out, stats: { ...out.stats, spreadMm: mm(push?.L.concat(push.R)), liftMm: mm(push?.Z) } };
    }
    push ??= { L: new Array(legHit.length).fill(0), R: new Array(legHit.length).fill(0), Z: new Array(legHit.length).fill(0) };
    const near = Math.round(0.1 * (opts.fps ?? 30)); // and the frames just around them
    const around = (hit) => hit.map((_, i) => hit.slice(Math.max(0, i - near), i + near + 1).some(Boolean));
    const spread = around(legHit), lift = around(hipHit);
    for (const S of SIDES) spread.forEach((g, i) => { if (g) push[S][i] += SPREAD_STEP; });
    lift.forEach((g, i) => { if (g) push.Z[i] += LIFT_STEP; });
  }
}

// Move each foot out sideways by push[S][i]: a planted foot by the most any of
// its frames asks for (it must not slide), a swinging foot from where it left
// to where it lands, plus what its own frames ask for mid-swing.
function spreadFeet(feet, plantsOf, yawT, push, N) {
  for (const S of SIDES) {
    const sg = S === "L" ? 1 : -1, out = (yaw) => [-sg * Math.sin(yaw), sg * Math.cos(yaw), 0];
    const shift = new Array(N).fill(null);
    for (const P of plantsOf[S]) {
      let e = 0; for (let i = P.a; i <= P.b; i++) e = Math.max(e, push[S][i]);
      P.shift = M.scale(out(P.yaw), e);
      for (let i = P.a; i <= P.b; i++) shift[i] = P.shift;
    }
    for (const r of runs(shift.map((v) => v === null))) {
      const A = plantsOf[S].find((P) => P.b === r.a - 1), B = plantsOf[S].find((P) => P.a === r.b + 1);
      let e = 0; for (let i = r.a; i <= r.b; i++) e = Math.max(e, push[S][i]);
      for (let i = r.a; i <= r.b; i++) {
        const tau = feet[S][i].tau ?? 0.5, mid = M.smoothstep(Math.min(tau, 1 - tau) / 0.2);
        const ends = M.lerp(A ? A.shift : [0, 0, 0], B ? B.shift : [0, 0, 0], M.smoothstep(tau));
        const bump = Math.max(0, e - M.norm(ends)) * mid;
        shift[i] = M.add(ends, M.scale(out(yawT[i]), bump));
      }
    }
    for (let i = 0; i < N; i++) { const f = feet[S][i]; f.p = [f.p[0] + shift[i][0], f.p[1] + shift[i][1], f.p[2]]; }
  }
}

function retargetOnce(clip, { speed = 1, tiltScale = 1, fps = 30 } = {}, push = null) {
  // resample at the output rate, slowed down by 1/speed
  const srcDt = 1 / clip.fps, dt = 1 / fps;
  let N = Math.max(2, Math.floor(clip.duration / speed / dt) + 1);
  const at = (i) => clip.frames[Math.min(clip.frames.length - 1, Math.round((i * dt * speed) / srcDt))];
  let F = [...Array(N)].map((_, i) => at(i));
  const R = clip.rest;
  const Lh = (dist(R.LeftUpLeg.p, R.LeftLeg.p) + dist(R.LeftLeg.p, R.LeftFoot.p) + dist(R.RightUpLeg.p, R.RightLeg.p) + dist(R.RightLeg.p, R.RightFoot.p)) / 2;
  const s = LEG_LEN / Lh;
  let origin = [F[0].Hips.p[0], F[0].Hips.p[1]];
  const toXY = (p) => [(p[0] - origin[0]) * s, (p[1] - origin[1]) * s];

  // ---- torso orientation (relative to the bind pose), tilt scaled down ----
  const qRest = chestFrame(R);
  let qTorso = F.map((f) => {
    const q = M.qmul(chestFrame(f), M.qconj(qRest));
    const yaw = M.yawOf(q), tilt = M.qmul(M.qz(-yaw), q); // yaw first, then tilt
    const e = M.rotErr(tilt, [1, 0, 0, 0]);
    const ang = Math.min(M.norm(e) * tiltScale, 0.6);
    const tq = ang > 1e-6 ? [Math.cos(ang / 2), ...M.scale(M.unit(e), Math.sin(ang / 2))] : [1, 0, 0, 0];
    return M.qnorm(M.qmul(M.qz(yaw), tq));
  });
  let yawT = qTorso.map(M.yawOf);

  // ---- foot contacts ----
  const ank = (f, S) => f[`${HUMAN[S]}Foot`].p, toe = (f, S) => f[`${HUMAN[S]}ToeBase`].p;
  const gA = pct(F.flatMap((f) => SIDES.map((S) => ank(f, S)[2])), 0.03);
  const gT = pct(F.flatMap((f) => SIDES.map((S) => toe(f, S)[2])), 0.03);
  const hspeed = (get, i) => { const a = get(F[Math.max(0, i - 1)]), b = get(F[Math.min(N - 1, i + 1)]); return Math.hypot(b[0] - a[0], b[1] - a[1]) / (2 * dt * speed * (i > 0 && i < N - 1 ? 1 : 0.5)); }; // per second of the clip
  const contact = {};
  for (const S of SIDES) {
    contact[S] = F.map((f, i) => {
      const a = ank(f, S), t = toe(f, S);
      const heel = a[2] - gA < 0.05 * Lh && hspeed((x) => ank(x, S), i) < 0.5 * Lh;
      const ball = t[2] - gT < 0.03 * Lh && hspeed((x) => toe(x, S), i) < 0.5 * Lh;
      return heel || ball;
    });
    const n = Math.max(2, Math.round(0.12 / dt));
    dropShort(contact[S], false, n); dropShort(contact[S], true, n);
  }
  for (let i = 0; i < N; i++) if (!contact.L[i] && !contact.R[i]) contact[ank(F[i], "L")[2] <= ank(F[i], "R")[2] ? "L" : "R"][i] = true; // no flight phases
  // Never hand over from one foot straight to the other: a foot that lifts as
  // the other lands keeps its contact two frames longer (stretched below).
  for (let i = 1; i < N; i++) for (const S of SIDES) {
    const O = S === "L" ? "R" : "L";
    if (contact[S][i] && !contact[S][i - 1] && !contact[O][i] && contact[O][i - 1]) for (let k = i; k < Math.min(N, i + 2); k++) contact[O][k] = true;
  }

  // Start and end standing on both feet: cut the part of a clip that begins or
  // ends mid-step (handovers count: they are 2 frames of double support), but
  // keep at least 70% of it.
  {
    const both = [...Array(N)].map((_, i) => contact.L[i] && contact.R[i]);
    const ds = runs(both);
    if (ds.length) {
      const a = both[0] ? 0 : ds[0].a, b = both[N - 1] ? N - 1 : ds[ds.length - 1].b;
      if ((a > 0 || b < N - 1) && b > a && (b - a + 1) >= 0.7 * N) {
        const cut = (arr) => arr.slice(a, b + 1);
        F = cut(F); qTorso = cut(qTorso); yawT = cut(yawT);
        for (const S of SIDES) contact[S] = cut(contact[S]);
        N = F.length;
        origin = [F[0].Hips.p[0], F[0].Hips.p[1]];
      }
    }
  }

  // Give every weight shift time: before each lift-off, stretch the double
  // support to SHIFT_TIME (the robot holds that part of the pose a little
  // longer); pad the start and end with standing still.
  {
    const both = [...Array(N)].map((_, i) => contact.L[i] && contact.R[i]);
    const reps = new Array(N).fill(1);
    for (const r of runs(both)) {
      if (r.b >= N - 1) continue; // the clip ends on both feet: nothing lifts
      const need = Math.round(SHIFT_TIME / dt), have = r.b - r.a + 1;
      if (have < need) for (let i = r.a; i <= r.b; i++) reps[i] = Math.ceil(need / have);
    }
    reps[0] += Math.round(PAD[0] / dt); reps[N - 1] += Math.round(PAD[1] / dt);
    const idx = reps.flatMap((n, i) => Array(n).fill(i));
    F = idx.map((i) => F[i]); qTorso = idx.map((i) => qTorso[i]); yawT = idx.map((i) => yawT[i]);
    for (const S of SIDES) contact[S] = idx.map((i) => contact[S][i]);
    N = idx.length;
  }

  // ---- planted spots and swing paths ----
  const wH = Math.abs(R.LeftFoot.p[1] - R.RightFoot.p[1]) * s;
  const spread = Math.max(0, (FOOT_GAP - wH) / 2);
  const sideSign = { L: 1, R: -1 };
  const rawFoot = (S, i) => {
    const xy = toXY(ank(F[i], S)), y = yawT[i];
    return [xy[0] - sideSign[S] * spread * Math.sin(y), xy[1] + sideSign[S] * spread * Math.cos(y)];
  };
  const heading = (f, S) => { const d = M.sub(toe(f, S), ank(f, S)); return Math.atan2(d[1], d[0]); };
  const restHeading = { L: heading(R, "L"), R: heading(R, "R") };
  const MAX_SPLAY = 0.45; // Darwin's hip yaw can't splay the feet like a person's
  const footYaw = (S, i) => {
    const y = heading(F[i], S) - restHeading[S], rel = Math.atan2(Math.sin(y - yawT[i]), Math.cos(y - yawT[i]));
    return yawT[i] + M.clamp(rel, -MAX_SPLAY, MAX_SPLAY);
  };
  const unwrap = (a, ref) => a + 2 * Math.PI * Math.round((ref - a) / (2 * Math.PI));
  const feet = { L: new Array(N), R: new Array(N) };
  const plantsOf = {};
  for (const S of SIDES) {
    plantsOf[S] = runs(contact[S]).map((r) => {
      let x = 0, y = 0, cs = 0, sn = 0;
      for (let i = r.a; i <= r.b; i++) { const p = rawFoot(S, i), w = footYaw(S, i); x += p[0]; y += p[1]; cs += Math.cos(w); sn += Math.sin(w); }
      const n = r.b - r.a + 1;
      return { ...r, S, xy: [x / n, y / n], yaw: Math.atan2(sn, cs) };
    });
  }
  // Start in the walking stance (ankles side by side, FOOT_GAP apart, feet
  // along the torso heading), so the console can blend in from standing
  // without sliding the feet; later steps are then measured from there.
  {
    const L0 = plantsOf.L[0], R0 = plantsOf.R[0];
    if (L0 && R0) {
      const h = yawT[0], mid = M.lerp(L0.xy, R0.xy, 0.5);
      for (const P of [L0, R0]) { const sg = sideSign[P.S]; P.xy = [mid[0] - sg * FOOT_GAP / 2 * Math.sin(h), mid[1] + sg * FOOT_GAP / 2 * Math.cos(h)]; P.yaw = h; }
    }
  }
  // Each landing must be a step Darwin can make from the foot it stands on.
  for (const P of [...plantsOf.L, ...plantsOf.R].sort((a, b) => a.a - b.a)) {
    const other = plantsOf[P.S === "L" ? "R" : "L"].filter((O) => O.a <= P.a).pop();
    if (!other) continue;
    const h = yawT[P.a], c = Math.cos(h), sn = Math.sin(h), d = [P.xy[0] - other.xy[0], P.xy[1] - other.xy[1]];
    const x = M.clamp(c * d[0] + sn * d[1], -STEP_X, STEP_X);
    const y = sideSign[P.S] * M.clamp(sideSign[P.S] * (-sn * d[0] + c * d[1]), FOOT_GAP, STEP_Y);
    P.xy = [other.xy[0] + c * x - sn * y, other.xy[1] + sn * x + c * y];
    const dy = Math.atan2(Math.sin(P.yaw - other.yaw), Math.cos(P.yaw - other.yaw));
    const sg = sideSign[P.S];
    P.yaw = other.yaw + sg * M.clamp(sg * dy, -TOE_IN, STEP_YAW);
  }
  // End in the walking stance too, so the console can blend back to standing.
  {
    const side = (P, O, h) => { // put P beside O
      const sg = sideSign[P.S];
      P.xy = [O.xy[0] - sg * FOOT_GAP * Math.sin(h), O.xy[1] + sg * FOOT_GAP * Math.cos(h)];
      P.yaw = h;
    };
    const L0 = plantsOf.L[0], R0 = plantsOf.R[0];
    const Ln = plantsOf.L[plantsOf.L.length - 1], Rn = plantsOf.R[plantsOf.R.length - 1];
    if (Ln && Rn && (Ln !== L0 || Rn !== R0)) { // it stepped: the foot that landed last goes beside the other
      const [late, early] = Ln.a >= Rn.a ? [Ln, Rn] : [Rn, Ln];
      if (late !== L0 && late !== R0) side(late, early, early.yaw);
    }
  }
  for (const S of SIDES) {
    const plants = plantsOf[S];
    for (const P of plants) for (let i = P.a; i <= P.b; i++) feet[S][i] = { p: [...P.xy, 0], q: M.qz(P.yaw), planted: true };
    // swings between plants (or at the clip's ends)
    for (const r of runs(contact[S], false)) {
      const A = plants.find((P) => P.b === r.a - 1), B = plants.find((P) => P.a === r.b + 1);
      const i0 = A ? A.b : r.a, i1 = B ? B.a : r.b;
      const c0 = A ? M.sub([...A.xy, 0], [...rawFoot(S, i0), 0]) : [0, 0, 0];
      const c1 = B ? M.sub([...B.xy, 0], [...rawFoot(S, i1), 0]) : [0, 0, 0];
      const rz = (i) => (ank(F[i], S)[2] - gA) * s;
      const z0 = A ? rz(i0) : 0, z1 = B ? rz(i1) : 0;
      const y0 = A ? A.yaw - unwrap(footYaw(S, i0), A.yaw) : 0, y1 = B ? B.yaw - unwrap(footYaw(S, i1), B.yaw) : 0;
      for (let i = r.a; i <= r.b; i++) {
        const tau = i1 > i0 ? (i - i0) / (i1 - i0) : 0.5, w = M.smoothstep(tau);
        const xy = M.add([...rawFoot(S, i), 0], M.lerp(c0, c1, w));
        const qRel = M.qmul(F[i][`${HUMAN[S]}Foot`].q, M.qconj(R[`${HUMAN[S]}Foot`].q));
        const yaw = footYaw(S, i) + y0 + (y1 - y0) * w;
        const tiltW = M.smoothstep(Math.min(tau, 1 - tau) / 0.25); // flat at lift-off and touch-down
        const tilt = M.slerp([1, 0, 0, 0], M.qmul(M.qz(-M.yawOf(qRel)), qRel), tiltW);
        const e = M.rotErr(tilt, [1, 0, 0, 0]);
        let z = Math.max(0, rz(i) - (z0 + (z1 - z0) * tau));
        z += 0.052 * Math.abs(Math.sin(e[1])) + 0.033 * Math.abs(Math.sin(e[0])); // keep the tilted sole's edge off the floor
        feet[S][i] = { p: [xy[0], xy[1], z], q: M.qnorm(M.qmul(M.qz(yaw), tilt)), planted: false, tau };
      }
    }
  }

  // A swinging foot stays near the standing one and clear of the floor.
  for (let i = 0; i < N; i++) for (const S of SIDES) {
    const f = feet[S][i], o = feet[S === "L" ? "R" : "L"][i];
    if (f.planted || !o.planted) continue;
    const mid = M.smoothstep(Math.min(f.tau, 1 - f.tau) / 0.2); // 0 at lift-off / touch-down, 1 mid-swing
    const h = yawT[i], c = Math.cos(h), sn = Math.sin(h), d = [f.p[0] - o.p[0], f.p[1] - o.p[1]];
    const x = M.clamp(c * d[0] + sn * d[1], -SWING_X, SWING_X);
    const y = sideSign[S] * M.clamp(sideSign[S] * (-sn * d[0] + c * d[1]), FOOT_GAP * 0.9, STEP_Y + 0.01);
    const p = [o.p[0] + c * x - sn * y, o.p[1] + sn * x + c * y];
    f.p = [f.p[0] + (p[0] - f.p[0]) * mid, f.p[1] + (p[1] - f.p[1]) * mid, M.clamp(f.p[2], SWING_Z[0] * mid, SWING_Z[1])];
    // nor turns its toes in towards it
    const oy = M.yawOf(o.q), fy = unwrap(M.yawOf(f.q), oy), sg = sideSign[S];
    const dyaw = (oy + sg * Math.max(sg * (fy - oy), -TOE_IN) - fy) * mid;
    if (dyaw) f.q = M.qnorm(M.qmul(M.qz(dyaw), f.q));
  }

  if (push) spreadFeet(feet, plantsOf, yawT, push, N);

  // A person turns by pivoting on planted feet; Darwin's planted feet keep their
  // yaw, so the torso may only turn as far as the feet (plus what the hip yaw
  // joints allow). Clamp, smooth both ways (no lag), clamp again.
  {
    const lim = (i) => {
      const y = yawT[i], w = SIDES.map((S) => unwrap(M.yawOf(feet[S][i].q), y));
      return [Math.min(...w) - TORSO_TWIST, Math.max(...w) + TORSO_TWIST];
    };
    let yw = yawT.map((y, i) => { const [lo, hi] = lim(i); return M.clamp(y, lo, hi); });
    const a = 1 - Math.exp(-dt / 0.08);
    for (let i = 1; i < N; i++) yw[i] = yw[i - 1] + a * (unwrap(yw[i], yw[i - 1]) - yw[i - 1]);
    for (let i = N - 2; i >= 0; i--) yw[i] = yw[i + 1] + a * (unwrap(yw[i], yw[i + 1]) - yw[i + 1]);
    yw = yw.map((y, i) => { const [lo, hi] = lim(i); return M.clamp(unwrap(y, yawT[i]), lo, hi); });
    for (let i = 0; i < N; i++) { qTorso[i] = M.qnorm(M.qmul(M.qz(yw[i] - yawT[i]), qTorso[i])); yawT[i] = yw[i]; }
  }

  // ---- arms and head (joint angles, independent of balance) ----
  const upper = [];
  const armQ = { L: clampTo(ARMS.L.range)([0, -1.2, -0.5]), R: clampTo(ARMS.R.range)([0, 1.2, 0.5]) };
  let headQ = [0, 0];
  for (let i = 0; i < N; i++) {
    const f = F[i], qc = M.qconj(chestFrame(f)), out = {};
    for (const S of SIDES) {
      const A = ARMS[S], h = HUMAN[S];
      const u = M.unit(M.qrot(qc, M.sub(f[`${h}ForeArm`].p, f[`${h}Arm`].p)));
      const v = M.unit(M.qrot(qc, M.sub(f[`${h}Hand`].p, f[`${h}ForeArm`].p)));
      const Et = M.add(A.S, M.scale(u, A.L1)), Ht = M.add(Et, M.scale(v, A.L2));
      const prev = armQ[S];
      armQ[S] = M.dlsSolve((q) => { const k = armFK(A, q); return [...M.scale(M.sub(Et, k.E), 0.7), ...M.sub(Ht, k.H)]; },
        armQ[S], { iters: i === 0 ? 200 : 25, clampQ: clampTo(A.range), lambda: 1e-5 });
      if (i > 0) armQ[S] = armQ[S].map((v, k) => prev[k] + M.clamp(v - prev[k], -VMAX * dt, VMAX * dt));
      A.joints.forEach((j, k) => { out[j] = armQ[S][k]; });
    }
    const hrel = M.qmul(f.Head.q, M.qconj(R.Head.q));                // head rotation since the bind pose (world)
    const dir = M.qrot(qc, M.qrot(hrel, [1, 0, 0]));                 // its facing direction in the chest frame
    const prevHead = headQ;
    headQ = M.dlsSolve((q) => M.sub(dir, HEAD.dir(q)), headQ, { iters: 20, clampQ: clampTo(HEAD.range) });
    if (i > 0) headQ = headQ.map((v, k) => prevHead[k] + M.clamp(v - prevHead[k], -VMAX * dt, VMAX * dt));
    out.head_pan = headQ[0]; out.head_tilt = headQ[1];
    upper.push(out);
  }

  // ---- legs + balance ----
  const legs = { L: new Leg(doc, "left"), R: new Leg(doc, "right") };
  const hipZ = legs.L.hip[2] + legs.L.ankleOffset[2];
  const zNom = SOLE - hipZ + LEG_LEN * Math.cos(KNEE_NOM / 2);
  const zMin = SOLE - hipZ + LEG_LEN * Math.cos(KNEE_MAX / 2); // lowest torso, feet flat under the hips
  const hipStand = pct(F.map((f) => f.Hips.p[2]), 0.9);
  const zHuman = F.map((f) => zNom + (f.Hips.p[2] - hipStand) * s);
  const legQ = { L: new Array(N), R: new Array(N) };
  const pTorso = F.map((f) => [...toXY(f.Hips.p), 0]);
  const jointsAt = (i) => ({ ...upper[i], ...Object.fromEntries(SIDES.flatMap((S) => legs[S].joints.map((j, k) => [j, legQ[S][i][k]]))) });
  const solveLegs = (i, iters) => {
    const qT = qTorso[i], qInv = M.qconj(qT);
    for (const S of SIDES) {
      const Lg = legs[S], ft = feet[S][i];
      if (legQ[S][i]) Lg.q = legQ[S][i].slice(); else if (i > 0 && legQ[S][i - 1]) Lg.q = legQ[S][i - 1].slice();
      const ankW = M.add(ft.p, M.qrot(ft.q, [0, 0, SOLE]));
      const pT = M.qrot(qInv, M.sub(ankW, pTorso[i]));
      const RT = M.qmul(M.qmul(qInv, ft.q), Lg.R0);
      legQ[S][i] = Lg.solve(pT, RT, iters).slice();
      Lg.lastErr = Lg.err;
    }
  };
  // torso height: the human's hip height, capped so every planted foot is reachable with knee >= KNEE_MIN
  const capZ = (i) => {
    let zmax = Infinity;
    for (const S of SIDES) {
      const ft = feet[S][i]; const Lg = legs[S];
      const ankW = M.add(ft.p, M.qrot(ft.q, [0, 0, SOLE]));
      const hipW = M.add([pTorso[i][0], pTorso[i][1], 0], M.qrot(qTorso[i], M.add(Lg.hip, [Lg.ankleOffset[0], Lg.ankleOffset[1], Lg.ankleOffset[2]])));
      const d = LEG_LEN * Math.cos(KNEE_MIN / 2);
      const hx = ankW[0] - hipW[0], hy = ankW[1] - hipW[1];
      if (!ft.planted && ft.p[2] > 0.01) continue;
      const hz = Math.sqrt(Math.max(0, d * d - hx * hx - hy * hy));
      zmax = Math.min(zmax, ankW[2] - hipW[2] + hz);
    }
    return zmax;
  };

  // ZMP reference: under the planted foot; between both feet in double support,
  // moving to the next stance foot over the last part of the double support.
  const ankXY = (S, i) => { const f = feet[S][i]; return [f.p[0], f.p[1]]; };
  const single = [...Array(N)].map((_, i) => (contact.L[i] && contact.R[i] ? null : contact.L[i] ? "L" : "R"));
  const zmp = new Array(N);
  const RAMP = Math.max(1, Math.round(0.35 / dt));
  const dsRuns = runs(single.map((v) => v === null));
  for (let i = 0; i < N; i++) if (single[i]) zmp[i] = ankXY(single[i], i);
  for (const r of dsRuns) {
    const prev = r.a > 0 ? single[r.a - 1] : null, next = r.b < N - 1 ? single[r.b + 1] : null;
    for (let i = r.a; i <= r.b; i++) {
      const mid = M.lerp(ankXY("L", i), ankXY("R", i), 0.5);
      let p = mid;
      if (prev) { const w = M.smoothstep((i - r.a + 1) / Math.min(RAMP, r.b - r.a + 2)); p = M.lerp(ankXY(prev, i), p, w); }
      if (next) { const w = M.smoothstep((r.b + 1 - i) / Math.min(RAMP, r.b - r.a + 2)); p = M.lerp(ankXY(next, i), p, w); }
      zmp[i] = p;
    }
  }

  // iterate: CoM offset from the torso depends on the leg angles, which depend on the torso position
  const comOff = new Array(N).fill(null).map(() => [0, 0]);
  const ikErr = new Array(N).fill(0);
  let comH = 0.2, comPath = null, stats = {};
  for (let pass = 0; pass < 4; pass++) {
    if (pass > 0) {
      comPath = [0, 1].map((k) => comFromZmp(zmp.map((p) => p[k]), comH, dt));
      for (let i = 0; i < N; i++) { pTorso[i][0] = comPath[0][i] - comOff[i][0]; pTorso[i][1] = comPath[1][i] - comOff[i][1]; }
    }
    const zs = [];
    for (let i = 0; i < N; i++) zs.push(Math.min(Math.max(zHuman[i], zMin) + (push?.Z[i] ?? 0), capZ(i)));
    const zsm = gaussSmooth(zs, 2).map((z, i) => Math.min(z, zs[i] + 0.003));
    let hsum = 0;
    for (let i = 0; i < N; i++) {
      pTorso[i][2] = zsm[i];
      solveLegs(i, pass === 0 && i === 0 ? 200 : 30);
      const c = wholeBodyCom(pTorso[i], qTorso[i], jointsAt(i));
      comOff[i] = [c[0] - pTorso[i][0], c[1] - pTorso[i][1]];
      hsum += c[2];
      if (pass === 3) {
        stats.comErr = Math.max(stats.comErr ?? 0, comPath ? Math.hypot(c[0] - comPath[0][i], c[1] - comPath[1][i]) : 0);
        ikErr[i] = Math.max(legs.L.lastErr, legs.R.lastErr);
        stats.ikErr = Math.max(stats.ikErr ?? 0, ikErr[i]);
      }
    }
    comH = hsum / N;
  }

  // ---- self-collision: move arms out of the body, the head off the chest ----
  setMargin(CLEAR_MARGIN, LEG_BODIES, LEG_MARGIN);
  let near;
  try {
    clearSelfCollisions(N, dt, jointsAt, upper);
    setMargin(CLEAR_MARGIN); near = selfContacts(N, jointsAt); // legs too close: spread / lift (retarget)
  } finally { setMargin(0); }
  const selfHits = selfContacts(N, jointsAt);

  // ---- output ----
  const JOINTS = G.JOINTS;
  const q = [...Array(N)].map((_, i) => { const j = jointsAt(i); return JOINTS.map((n) => +(j[n] ?? 0).toFixed(4)); });
  let vmax = 0, vjoint = "";
  for (let i = 1; i < N; i++) JOINTS.forEach((n, k) => { const v = Math.abs(q[i][k] - q[i - 1][k]) / dt; if (v > vmax) { vmax = v; vjoint = n; } });
  let minGap = Infinity;
  for (let i = 0; i < N; i++) if (contact.L[i] && contact.R[i]) minGap = Math.min(minGap, Math.hypot(...M.sub(feet.L[i].p, feet.R[i].p).slice(0, 2)));
  const r4 = (a) => a.map((v) => +v.toFixed(4));
  return {
    name: clip.name, fps, duration: (N - 1) * dt, speed, joints: JOINTS,
    q, torso: pTorso.map((p, i) => r4([...p, ...qTorso[i]])),
    feet: [...Array(N)].map((_, i) => r4([...feet.L[i].p, ...feet.L[i].q, ...feet.R[i].p, ...feet.R[i].q])),
    contact: [...Array(N)].map((_, i) => [contact.L[i] ? 1 : 0, contact.R[i] ? 1 : 0]),
    ikErrMm: ikErr.map((e) => Math.round(e * 1000)),
    com: comPath ? [...Array(N)].map((_, i) => r4([comPath[0][i], comPath[1][i]])) : null,
    stats: {
      scale: +s.toFixed(4), comHeight: +comH.toFixed(3), maxIkErrMm: +((stats.ikErr ?? 0) * 1000).toFixed(1), maxComErrMm: +((stats.comErr ?? 0) * 1000).toFixed(1),
      maxJointSpeed: +vmax.toFixed(2), fastestJoint: vjoint, singleSupport: +(single.filter(Boolean).length / N).toFixed(2),
      minFootGapMm: Number.isFinite(minGap) ? Math.round(minGap * 1000) : null,
      selfHitFrames: selfHits.frames, selfHitPairs: selfHits.pairs,
    },
    legHit: near.legHit, hipHit: near.hipHit,
  };
}

// Where MuJoCo finds parts of the robot inside each other at a frame's joint
// angles and an arm or the head is one of them: step the joints that move that
// part (shoulder for the upper arm, shoulder and elbow for the forearm, the head
// joints), one CLEAR_STEP at a time, whichever way lowers the contact force
// most, until clear. Each joint's correction is then carried
// over the neighbouring frames, fading at no more than half the joint speed
// limit, so it never jumps; a carried correction can put a part into another
// in a frame that was clear, so check and fix again (4 rounds, then any frame
// still touching on its own, without carrying). Legs touching
// each other or the torso cannot be fixed here (their angles come from the
// feet: retarget moves those and runs again), so those, and anything else
// still touching, are left (selfContacts counts them).
// Changes `upper` in place; returns how many frames needed a fix.
function clearSelfCollisions(N, dt, jointsAt, upper) {
  const range = {};
  for (const S of SIDES) ARMS[S].joints.forEach((n, k) => { range[n] = ARMS[S].range[k]; });
  range.head_pan = HEAD.range[0]; range.head_tilt = HEAD.range[1];
  // only joints that move a part that is touching (the elbow cannot pull the
  // upper arm out, it would only change the contact force)
  const free = (hit) => SIDES.flatMap((S) => {
    const s = S.toLowerCase(), lo = hit.includes(`arm_low_${s}`), hi = hit.includes(`arm_high_${s}`);
    return lo ? [`${s}_sho_pitch`, `${s}_sho_roll`, `${s}_el`] : hi ? [`${s}_sho_pitch`, `${s}_sho_roll`] : [];
  }).concat(hit.includes("head") ? ["head_tilt", "head_pan"] : []);
  const base = upper.map((u) => ({ ...u })); // as retargeted
  const delta = upper.map(() => ({}));       // correction per frame and joint
  const fixFrame = (i) => { // -> true if still touching
    const j = jointsAt(i);
    for (let t = 0; t < 60; t++) {
      const c = contactAt(j), js = free(c.bodies);
      if (!c.bodies.length) return false;
      if (!js.length) return true; // legs only
      let best = null;
      for (const n of js) for (const sg of [1, -1]) {
        const v = M.clamp(j[n] + sg * CLEAR_STEP, ...range[n]);
        if (v === j[n]) continue;
        const old = j[n]; j[n] = v;
        const f = contactAt(j).force;
        j[n] = old;
        if (!best || f < best.f) best = { n, v, f };
      }
      if (!best || best.f >= c.force) return true; // stuck
      j[best.n] = best.v;
      delta[i][best.n] = j[best.n] - base[i][best.n];
    }
    return contactAt(j).bodies.length > 0;
  };
  const fall = 0.5 * VMAX * dt;
  let fixed = 0;
  for (let round = 0; round < 4; round++) {
    let touched = 0;
    for (let i = 0; i < N; i++) if (bodiesAt(jointsAt(i)).length) { touched++; if (round === 0) fixed++; fixFrame(i); }
    if (!touched) break;
    // carry each correction over the neighbouring frames (some room past the fix)
    const names = [...new Set(delta.flatMap((d) => Object.keys(d)))];
    for (const n of names) {
      const e = delta.map((d) => (d[n] ? d[n] + Math.sign(d[n]) * CLEAR_EXTRA : 0));
      const pass = (i, k) => { const c = e[k] - Math.sign(e[k]) * Math.min(fall, Math.abs(e[k])); if (Math.abs(c) > Math.abs(e[i])) e[i] = c; };
      for (let i = 1; i < N; i++) pass(i, i - 1);
      for (let i = N - 2; i >= 0; i--) pass(i, i + 1);
      for (let i = 0; i < N; i++) { upper[i][n] = M.clamp(base[i][n] + e[i], ...range[n]); delta[i][n] = upper[i][n] - base[i][n]; }
    }
  }
  // what the carrying put back into contact: fix those frames on their own
  for (let i = 0; i < N; i++) {
    if (!bodiesAt(jointsAt(i)).length) continue;
    const before = { ...delta[i] };
    fixFrame(i);
    for (const n of Object.keys(delta[i])) {
      if (delta[i][n] === before[n]) continue;
      const d = delta[i][n] + Math.sign(delta[i][n] - (before[n] ?? 0)) * 0.01; // a little room (the saved file is rounded)
      upper[i][n] = M.clamp(base[i][n] + d, ...range[n]); delta[i][n] = upper[i][n] - base[i][n];
    }
  }
  return fixed;
}
// frames with parts inside each other, and which
// (legHit[i]: the left leg touches the right one; hipHit[i]: a thigh the torso)
const LEG = /^(pelvis|thigh\d|tibia|ankle\d)_([lr])$/;
const legsCross = (pair) => { const [a, b] = pair.split("-").map((n) => n.match(LEG)); return !!(a && b && a[2] !== b[2]); };
const thighInBody = (pair) => /^body-thigh\d_[lr]$|^thigh\d_[lr]-body$/.test(pair);
function selfContacts(N, jointsAt) {
  const pairs = {}, legHit = new Array(N).fill(false), hipHit = new Array(N).fill(false); let frames = 0;
  for (let i = 0; i < N; i++) {
    const p = pairsAt(jointsAt(i));
    if (p.length) { frames++; for (const k of p) pairs[k] = (pairs[k] ?? 0) + 1; legHit[i] = p.some(legsCross); hipHit[i] = p.some(thighInBody); }
  }
  return { frames, pairs, legHit, hipHit };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const args = process.argv.slice(2);
  const opt = (k, d) => { const i = args.indexOf(k); return i >= 0 ? Number(args.splice(i, 2)[1]) : d; };
  const speed = opt("--speed", 1), tiltScale = opt("--tilt", 1);
  const [src, out] = args;
  const m = retarget(loadClip(src, 60), { speed, tiltScale });
  const dst = out || path.basename(src).replace(/\.fbx$/i, ".json").replace(/^mixamo_/, "");
  fs.writeFileSync(dst, JSON.stringify(m));
  console.log(dst, `${m.duration.toFixed(1)}s`, JSON.stringify(m.stats));
}
