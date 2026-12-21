// One deterministic run per cell. Both modes use identical feedback and ball
// parameters, with no subsequent observation of the ball by the controller.
import fs from "node:fs";
import assert from "node:assert/strict";
import { deflateSync } from "node:zlib";
import { trial, radius, mass, passed } from "./trial.mjs";
import { variants, plan } from "./plan.mjs";
import { collisions } from "../motion/collide.mjs";
import { play, STANCE } from "../motion/play.mjs";
import * as G from "../gait.mjs";

const cache = new URL(".cache/", import.meta.url);
const target = new URL("../../public/agent-test/", import.meta.url);
fs.mkdirSync(cache, { recursive: true });
const starts = [105, 115, 125, 135, 145],
  rows = [],
  clips = [],
  records = [];
const results = [],
  motions = [];
const limits = [
  ...new DOMParser().parseFromString(G.XML, "application/xml").querySelectorAll("joint[name]"),
].map((j) => j.getAttribute("range").split(" ").map(Number));

// Quantize translations to 0.1 mm and orientations to signed unit quaternions.
// Frame-wise deltas keep the interactive offline file small.
function pack(frames) {
  const stride = (G.RECORD_BODIES.length + 1) * 7;
  const out = new Int16Array(frames.length * stride);
  const previous = new Int16Array(stride);
  frames.forEach((row, k) => {
    assert.equal(row.length, stride);
    row.forEach((n, j) => {
      const q = Math.round(n * (j % 7 < 3 ? 10000 : 32767));
      assert(Number.isFinite(q) && Math.abs(q) <= 32767);
      out[k * stride + j] = q - previous[j];
      previous[j] = q;
    });
  });
  return deflateSync(Buffer.from(out.buffer), { level: 9 }).toString("base64");
}

for (const v of variants)
  for (const side of ["R", "L"]) {
    const fixed = plan(v, side);
    const name = fixed.name;
    const dry = play(fixed, { stance: STANCE, selfCheck: true });
    assert.equal(dry.fellAt, null);
    assert.equal(dry.selfHit, 0);
    motions.push(fixed);
    clips.push({
      name,
      label: (side === "R" ? "오른발 " : "왼발 ") + v.ko,
      category: "soccer",
      categoryLabel: "로봇 축구",
      duration: fixed.duration,
      speed: 1,
    });
    for (const mm of starts)
      for (const mode of ["fixed", "adjusted"]) {
        const offset = mode === "adjusted" ? (mm - 115) / 1000 : 0;
        const m = offset === 0 ? fixed : plan(v, side, offset);
        assert.equal(m.q.length, Math.round(m.duration * m.fps) + 1);
        assert(m.stats.maxIkErrMm < 0.1 && m.stats.maxJointSpeed < 6);
        assert(
          m.q.every(
            (row) => row.length === 20 && row.every((val, i) => val >= limits[i][0] && val <= limits[i][1]),
          ),
        );
        const overlaps = collisions(m).frames;
        const { frames, ...r } = trial(m, side, { x: mm / 1000, check: true, record: true });
        const record = pack(frames);
        let index = records.indexOf(record);
        if (index < 0) index = records.push(record) - 1;
        const hit = passed(r, overlaps);
        const entry = { id: v.id, side, mm, mode, index, hit, ...r, ...m.stats };
        rows.push(entry);
        results.push([
          v.id,
          side,
          mm,
          mode,
          +hit,
          r.onset,
          r.forward,
          r.lateral,
          r.peak,
          r.maxTilt,
          r.fellAt,
          overlaps,
          r.selfHit,
          r.measuredOverlaps,
          r.slipMm,
          r.torqueSatPct,
          m.stats.maxIkErrMm,
          m.stats.maxComErrMm,
          m.stats.maxJointSpeed,
        ]);
        console.log(name, mm, mode, hit, r.forward, r.peak, r.fellAt, r.selfHit, r.measuredOverlaps);
      }
  }
const header =
  "motion,foot,ball_x_mm,mode,pass,onset_s,forward_600ms_m,lateral_600ms_m,peak_horizontal_m_s,peak_tilt_deg,fell_at_s,ref_overlap_frames,target_overlap_ticks,measured_overlap_ticks,slip_mm,torque_sat_pct,max_ik_mm,max_com_err_mm,peak_ref_rad_s";
const csv = [header, ...results.map((row) => row.join(","))].join("\n") + "\n";
const manifest = new URL("motions/index.json", target);
const existing = JSON.parse(fs.readFileSync(manifest)).filter((c) => c.category !== "soccer");
for (const m of motions) fs.writeFileSync(new URL("motions/" + m.name + ".json", target), JSON.stringify(m));
fs.writeFileSync(manifest, JSON.stringify([...clips, ...existing], null, 1));
fs.writeFileSync(new URL("soccer-results.csv", target), csv);
fs.writeFileSync(
  new URL("runs.json", cache),
  JSON.stringify({ csv, rows, records, starts, radius, mass, dt: 0.02, bodies: G.RECORD_BODIES }),
);
for (const mode of ["fixed", "adjusted"]) {
  const trials = rows.filter((r) => r.mode === mode);
  console.log(mode, trials.filter((r) => r.hit).length, "/", trials.length);
}
