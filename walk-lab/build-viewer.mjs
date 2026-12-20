// Record runs and swap them into the comparison page (meshes and viewer code
// are reused from the existing page).
//   node build-viewer.mjs PAGE.html SPECS.json [TITLE_LINE]
// SPECS: [{ label, short, engine, params, step, best? }]
import fs from "node:fs";
const g = await import("./gait.mjs");
const [page, specFile, intro] = process.argv.slice(2);
const html = fs.readFileSync(page, "utf8");
const lines = html.split("\n");
const di = lines.findIndex((l) => l.startsWith("const DATA = "));
if (di < 0) throw new Error("no DATA line in " + page);
const DATA = JSON.parse(lines[di].slice(13).replace(/;\s*$/, ""));
if (DATA.bodies.map((b) => b.name).join() !== g.RECORD_BODIES.join()) throw new Error("body order differs from the page");
const specs = JSON.parse(fs.readFileSync(specFile, "utf8"));
DATA.runs = specs.map((s) => {
  const { frames, ...metrics } = g.run({ engine: s.engine, params: s.params, step: s.step, record: true });
  console.log(s.label, JSON.stringify(metrics));
  const f32 = Float32Array.from(frames.flat());
  return { label: s.label, short: s.short, best: !!s.best, params: s.params, step: s.step, metrics, frames: Buffer.from(f32.buffer).toString("base64") };
});
lines[di] = "const DATA = " + JSON.stringify(DATA) + ";";
let out = lines.join("\n");
if (intro) out = out.replace(/(<h1>[^<]*<\/h1>\s*<p>)[^<]*(<\/p>)/, `$1${intro}$2`);
fs.writeFileSync(page, out);
console.log("wrote", page, (out.length / 1e6).toFixed(2), "MB");
