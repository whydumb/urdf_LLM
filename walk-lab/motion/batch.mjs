// Retarget + physics-check many Mixamo clips, trying gentler settings until
// Darwin stays up without hitting itself:  original speed -> less torso tilt -> 0.7x -> 0.5x speed.
// Each check starts from the walking stance and returns to it, as the console does.
//   node batch.mjs <out dir> <clip.fbx | dir>...
// Writes <out dir>/<name>.json for every clip that stays up, and
// <out dir>/summary.json for all of them, after each clip. A summary already
// there is added to (a clip run again replaces its entry), so a big set can be
// run a folder at a time, one process each (less memory), or picked up after a stop.
import fs from "node:fs";
import path from "node:path";
import { loadClip } from "./fbx.mjs";
import { retarget } from "./retarget.mjs";
import { play, STANCE } from "./play.mjs";
import { collisions } from "./collide.mjs";

export const TRIES = [
  { tiltScale: 1, speed: 1 },
  { tiltScale: 0.5, speed: 1 },
  { tiltScale: 0.5, speed: 0.7 },
  { tiltScale: 0.5, speed: 0.5 },
];
const r3 = (a) => a.map((v) => (Array.isArray(v) ? r3(v) : typeof v === "number" ? +v.toFixed(3) : v));
// what gets saved (and played by the console): rounded, without debug fields
const saved = (m, extra) => { const { ikErrMm, ...k } = m; for (const f of ["q", "torso", "feet", "com"]) k[f] = r3(k[f]); return { ...k, ...extra }; };
// stays up with the console's feedback gains and with weaker ones (not just by luck),
// and never drives one part of the robot into another (servo targets, collide.mjs)
const check = (m) => {
  const a = play(m, { stance: STANCE, selfCheck: true }), c = collisions(m); // c: the saved frames themselves
  if (c.frames) { a.selfHit += c.frames; for (const [p, n] of Object.entries(c.pairs)) a.selfPairs[p] = (a.selfPairs[p] ?? 0) + n; }
  return a.fellAt !== null ? a : { ...a, alt: play(m, { stance: STANCE, tiltGain: 0.5, comGain: 0.5 }).fellAt };
};
const passes = (r) => r.fellAt === null && r.alt === null && r.selfHit === 0;

const [outDir, ...srcs] = process.argv.slice(2);
fs.mkdirSync(outDir, { recursive: true });
const files = srcs.flatMap((s) => (fs.statSync(s).isDirectory() ? fs.readdirSync(s).filter((f) => /\.fbx$/i.test(f)).sort().map((f) => path.join(s, f)) : [s]));
const SUMMARY = path.join(outDir, "summary.json");
const summary = fs.existsSync(SUMMARY) ? JSON.parse(fs.readFileSync(SUMMARY, "utf8")) : [];
let ran = 0;
for (const f of files) {
  let clip;
  try { clip = loadClip(f, 60); } catch (e) { console.log("ERR ", path.basename(f), e.message); continue; }
  const category = path.basename(path.dirname(f));
  let best = null;
  for (const o of TRIES) {
    const m = saved(retarget(clip, o), { category, tiltScale: o.tiltScale }), r = check(m);
    best = { m, r, o };
    if (passes(r)) break;
  }
  const { m, r, o } = best, ok = passes(r);
  const k = summary.findIndex((s) => s.name === m.name);
  summary.splice(k < 0 ? summary.length : k, k < 0 ? 0 : 1, { name: m.name, category, file: path.basename(f), ok, duration: +m.duration.toFixed(1), ...o, ...m.stats, ...r });
  const out = path.join(outDir, m.name + ".json");
  if (ok) fs.writeFileSync(out, JSON.stringify(m)); else fs.rmSync(out, { force: true });
  fs.writeFileSync(SUMMARY, JSON.stringify(summary, null, 1));
  ran++;
  console.log(ok ? "OK  " : r.fellAt !== null || r.alt !== null ? "FALL" : "HIT ", category.padEnd(10), m.name.padEnd(46), `${m.duration.toFixed(1)}s`.padStart(6), `x${o.speed} tilt${o.tiltScale}`, ok ? `tiltErr ${r.tiltErrRms} slip ${r.slipMm}` : r.fellAt !== null ? `fell ${r.fellAt}` : r.alt !== null ? `fell ${r.alt} with weak gains` : `hits itself ${r.selfHit}x ${Object.keys(r.selfPairs).join(" ")}`);
}
console.log(`ran ${ran}; in ${SUMMARY}: ${summary.filter((s) => s.ok).length} / ${summary.length} stay up`);
