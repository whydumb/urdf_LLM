// Parallel random search + local refinement over ZmpWalk settings for the
// DrGuero2001-style walk. Each candidate is scored on: nominal walk, 0.7x
// stride, MX-28 torque limit (2.5 Nm), and a 12 N side push.
//   MODE=video node search.mjs OUT.json [SEEDS.json]
import { fork } from "node:child_process";
import fs from "node:fs";
import { fileURLToPath } from "node:url";
import os from "node:os";

const RANGES = {
  tStep: [0.42, 0.62], tZmp: [0.13, 0.24], bodyHeight: [0.28, 0.305], bodyTiltDeg: [0, 10], stepHeight: [0.03, 0.065],
  ph1: [0.1, 0.32], supportX: [-0.02, 0.03], supportY: [-0.015, 0.03], footX: [-0.03, 0.01],
  ankleGyroX: [0, 0.15], ankleGyroY: [0, 0.18], toeOff: [0.35, 0.55], heelStrike: [0.2, 0.4],
  kneeStance: [0.03, 0.2], kneeMin: [0.05, 0.3], heightTau: [0.02, 0.06],
  swingZPeak: [0.2, 0.5], swingXPow: [1, 1.8], armSwing: [6, 9.5], STRIDE: [100, 130],
};
export const FIXED = { headingGain: 0.6, stopDecel: true, maxRise: 0.05 };

if (process.argv[2] === "worker") {
  const g = await import("./gait.mjs");
  const { toParams } = await import("./common.mjs");
  process.on("message", (job) => {
    try {
      const params = { ...toParams(job.v), ...FIXED }, S = Math.round(job.v.STRIDE);
      const rs = [
        g.run({ engine: "zmp", params, step: [S, 0, 0] }),
        g.run({ engine: "zmp", params, step: [Math.round(S * 0.7), 0, 0] }),
        g.run({ engine: "zmp", params, step: [S, 0, 0], tauMax: 2.5 }),
        g.run({ engine: "zmp", params, step: [S, 0, 0], push: { t: 3.2, dur: 0.1, fy: -12 } }),
        g.run({ engine: "zmp", params, step: [S, 0, 0], push: { t: 3.2, dur: 0.1, fy: 12 } }),
        g.run({ engine: "zmp", params, step: [S, 0, 0], push: { t: 3.45, dur: 0.1, fy: 12 } }),
      ];
      const falls = rs.filter((r) => r.fellAt !== null).length;
      const score = falls ? 1000 + falls : rs[0].cost + 0.25 * rs[1].cost + 0.4 * rs[2].cost + 0.1 * (rs[3].cost + rs[4].cost + rs[5].cost);
      process.send({ id: job.id, v: job.v, score, nominal: rs[0], tau25: rs[2] });
    } catch (e) { process.send({ id: job.id, v: job.v, score: 3000, error: String(e?.stack || e).slice(0, 300) }); }
  });
  process.send({ ready: true });
} else {
  const OUT = process.argv[2] || "search-out.json";
  const seeds = process.argv[3] ? JSON.parse(fs.readFileSync(process.argv[3], "utf8")) : [];
  const N = Math.max(2, Math.min(7, os.cpus().length - 1));
  let rng = 12345;
  const rand = () => ((rng = (rng * 1103515245 + 12345) % 2147483648) / 2147483648);
  const clampv = (k, x) => Math.max(RANGES[k][0], Math.min(RANGES[k][1], x));
  const fill = (v) => Object.fromEntries(Object.keys(RANGES).map((k) => [k, clampv(k, v[k] ?? (RANGES[k][0] + RANGES[k][1]) / 2)]));
  const sample = () => Object.fromEntries(Object.entries(RANGES).map(([k, [lo, hi]]) => [k, lo + rand() * (hi - lo)]));
  const perturb = (v, s) => Object.fromEntries(Object.entries(RANGES).map(([k, [lo, hi]]) => [k, clampv(k, v[k] + (rand() * 2 - 1) * s * (hi - lo))]));
  const workers = await Promise.all(Array.from({ length: N }, () => new Promise((res) => {
    const w = fork(fileURLToPath(import.meta.url), ["worker"], { env: process.env, silent: true });
    w.on("message", (m) => { if (m.ready) res(w); });
  })));
  const all = []; let errs = 0;
  async function evalAll(list) {
    let next = 0; const out = [];
    await Promise.all(workers.map((w) => new Promise((done) => {
      const go = () => {
        if (next >= list.length) return done();
        const id = next++;
        w.once("message", (m) => { if (m.error && errs++ < 3) console.error(m.error); out[id] = m; go(); });
        w.send({ id, v: list[id] });
      };
      go();
    })));
    all.push(...out);
    return out;
  }
  const t0 = Date.now();
  await evalAll([...seeds.map(fill), ...Array.from({ length: Number(process.env.NRAND ?? 140) }, sample)]);
  for (let round = 0; round < 6; round++) {
    const best = [...all].sort((a, b) => a.score - b.score).slice(0, 8);
    const s = 0.12 * Math.pow(0.65, round);
    await evalAll(best.flatMap((b) => Array.from({ length: 7 }, () => perturb(b.v, s))));
    const top = [...all].sort((a, b) => a.score - b.score)[0];
    console.log(`round ${round} best ${top.score.toFixed(2)} (${((Date.now() - t0) / 1000).toFixed(0)} s, ${all.length} evals)`);
  }
  const top = [...all].sort((a, b) => a.score - b.score).slice(0, 15);
  fs.writeFileSync(OUT, JSON.stringify({ fixed: FIXED, top }, null, 1));
  workers.forEach((w) => w.kill());
}
