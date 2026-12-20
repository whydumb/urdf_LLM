// Re-test the top search results across many conditions and keep the sturdiest.
//   MODE=video node pick.mjs SEARCH.json OUT.json
import fs from "node:fs";
const g = await import("./gait.mjs");
const { toParams } = await import("./common.mjs");
const [src, out] = process.argv.slice(2);
const R = JSON.parse(fs.readFileSync(src, "utf8"));
const res = [];
R.top.forEach((t, i) => {
  const params = { ...toParams(t.v), ...R.fixed }, S = Math.round(t.v.STRIDE);
  const conds = [
    ["fwd", { step: [S, 0, 0] }], ["fwd 0.6", { step: [Math.round(S * 0.6), 0, 0] }], ["2.5Nm", { step: [S, 0, 0], tauMax: 2.5 }], ["3.2Nm", { step: [S, 0, 0], tauMax: 3.2 }],
    ["push+12", { step: [S, 0, 0], push: { t: 3.2, dur: 0.1, fy: 12 } }], ["push-12", { step: [S, 0, 0], push: { t: 3.2, dur: 0.1, fy: -12 } }],
    ["fwd+turn", { step: [S, 0, 6] }], ["kp24", { step: [S, 0, 0], legKp: 24 }],
    ["back", { step: [-25, 0, 0], walkSecs: 4 }], ["turnL", { step: [0, 0, 8], walkSecs: 4 }], ["turnR", { step: [0, 0, -8], walkSecs: 4 }],
    ["sideL", { step: [0, 20, 0], walkSecs: 4 }], ["sideR", { step: [0, -20, 0], walkSecs: 4 }], ["inplace", { step: [0, 0, 0], walkSecs: 4 }],
  ];
  const rs = conds.map(([, c]) => g.run({ engine: "zmp", params, ...c }));
  const fell = conds.filter((_, k) => rs[k].fellAt !== null).map(([n]) => n);
  const drift = [0, 2, 3, 7].reduce((a, k) => a + Math.abs(rs[k].turned), 0);
  const meanCost = [0, 1, 2, 3, 4, 5, 7].reduce((a, k) => a + Math.min(rs[k].cost, 80), 0) / 7;
  res.push({ i, fell, drift: +drift.toFixed(1), meanCost: +meanCost.toFixed(1), params, stride: S, nominal: rs[0] });
  console.log(i, "fell", fell.join(",") || "-", "drift", drift.toFixed(1), "meanCost", meanCost.toFixed(1), "| kneeSt", rs[0].kneeStance, "roll", rs[0].rollStd, "roll2.5", rs[2].rollStd, "step", rs[0].stepLenMm);
});
res.sort((a, b) => a.fell.length - b.fell.length || (a.meanCost + 0.3 * a.drift) - (b.meanCost + 0.3 * b.drift));
fs.writeFileSync(out, JSON.stringify(res[0], null, 1));
console.log("pick", res[0].i);
