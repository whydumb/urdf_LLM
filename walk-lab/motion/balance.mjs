import * as G from "../gait.mjs";
const g = 9.81;

// Thomas algorithm: CoM path c whose cart-table ZMP  c - (h/g) c''  equals p.
export function comFromZmp(p, h, dt) {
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
// ---- whole-body CoM via MuJoCo ---------------------------------------------
const JIDX = Object.fromEntries(G.JOINTS.map((j, i) => [j, i]));
const ROOT = G.bid("MP_BODY");
export function wholeBodyCom(p, q, joints) {
  const sim = G.SIM;
  sim.qpos.set([...p, ...q]);
  for (const j of G.JOINTS) sim.qpos[7 + JIDX[j]] = joints[j] ?? 0;
  sim.forward();
  return [sim.subtree_com[ROOT * 3], sim.subtree_com[ROOT * 3 + 1], sim.subtree_com[ROOT * 3 + 2]];
}
