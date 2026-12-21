// Additional, deterministic offset check at between-grid positions.
// Only the plan's assumed x changes. Both modes see the same physical setup.
import fs from "node:fs";
import { trial, passed } from "./trial.mjs";
import { plan, variants } from "./plan.mjs";
import { collisions } from "../motion/collide.mjs";

const lines = [
  "motion,foot,actual_x_mm,abs_y_mm,estimated_x_mm,mode,pass,forward_600ms_m,lateral_600ms_m,peak_horizontal_m_s,peak_tilt_deg,fell_at_s,ref_overlaps,target_overlaps,measured_overlaps",
];
const totals = { fixed: 0, adjusted: 0 };
for (const v of variants)
  for (const side of ["R", "L"]) {
    const plans = new Map();
    for (const x of [110, 120, 130, 140])
      for (const sign of [-1, 1]) {
        const estimate = x + sign * 5;
        const y = 53 + (x % 20 === 0 ? sign : -sign) * 8;
        for (const mode of ["fixed", "adjusted"]) {
          const assumed = mode === "fixed" ? 115 : estimate;
          if (!plans.has(assumed)) {
            const motion = plan(v, side, (assumed - 115) / 1000);
            plans.set(assumed, { motion, overlaps: collisions(motion).frames });
          }
          const { motion, overlaps } = plans.get(assumed);
          const r = trial(motion, side, { x: x / 1000, y: y / 1000, check: true });
          const ok = passed(r, overlaps);
          totals[mode] += Number(ok);
          lines.push(
            [
              v.id,
              side,
              x,
              y,
              estimate,
              mode,
              +ok,
              r.forward,
              r.lateral,
              r.peak,
              r.maxTilt,
              r.fellAt,
              overlaps,
              r.selfHit,
              r.measuredOverlaps,
            ].join(","),
          );
        }
      }
    console.log(v.id, side, totals, "of", (lines.length - 1) / 2);
  }
fs.writeFileSync(
  new URL("../../public/agent-test/soccer-offsets.csv", import.meta.url),
  lines.join("\n") + "\n",
);
