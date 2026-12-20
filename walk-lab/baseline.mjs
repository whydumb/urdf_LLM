// Re-run the runs stored in the old comparison page and compare metrics.
import fs from "node:fs";
const g = await import("./gait.mjs");
const keys = ["fellAt", "forward", "turned", "speed", "pitchMean", "rollStd", "bobMm", "slipMmS", "tau95", "liftMm", "kneeStance", "toeDownDeg", "toeUpDeg"];
for (const r of JSON.parse(fs.readFileSync("baseline-runs.json", "utf8"))) {
  const m = g.run({ engine: r.params.tStep ? "zmp" : "robotis", params: r.params, step: r.step });
  console.log(r.short.padEnd(12), keys.map((k) => `${k} ${r.metrics[k]}→${m[k]}`).join("  "));
}
