// Copy the motions that stayed up (batch.mjs output) into the console, and
// build the motion gallery page:
//   public/agent-test/motions/<name>.json   motion for the console
//   public/agent-test/motions/index.json    list with Korean labels
//   public/agent-test/motions/rec/<name>.bin  physics recording (int16)
//   public/agent-test/motion-gallery.html   viewer for the recordings
//   node publish.mjs <batch out dir>
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { play, STANCE } from "./play.mjs";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const PAGES = path.join(HERE, "../../public/agent-test");
const DEST = path.join(PAGES, "motions"), REC = path.join(DEST, "rec");
const L = JSON.parse(fs.readFileSync(path.join(HERE, "labels-ko.json"), "utf8"));
const ORDER = Object.keys(L.categories);
const REC_EVERY = 16; // sim steps of 2 ms -> 32 ms per recorded frame

const src = process.argv[2];
const summary = JSON.parse(fs.readFileSync(path.join(src, "summary.json"), "utf8")).filter((s) => s.ok);
fs.mkdirSync(REC, { recursive: true });
// Preserve the independently generated soccer clips and catalogue entries.
const oldIndex = path.join(DEST, "index.json");
const soccer = fs.existsSync(oldIndex) ?
  JSON.parse(fs.readFileSync(oldIndex)).filter(row => row.category === "soccer") : [];
const keep = new Set(soccer.map(row => row.name + ".json"));
for (const d of [DEST, REC]) for (const f of fs.readdirSync(d)) if (!keep.has(f) && /\.(json|bin)$/.test(f)) fs.unlinkSync(path.join(d, f));
const index = summary.map((s) => ({
  name: s.name, label: L.motions[s.name] ?? s.name.replace(/_/g, " "),
  category: s.category, categoryLabel: L.categories[s.category] ?? s.category,
  duration: s.duration, speed: s.speed, tiltErr: s.tiltErrRms, slipMm: s.slipMm,
})).sort((a, b) => ORDER.indexOf(a.category) - ORDER.indexOf(b.category) || a.label.localeCompare(b.label, "ko"));

let bytes = 0, fell = [];
for (const m of index) {
  const file = path.join(src, m.name + ".json");
  fs.copyFileSync(file, path.join(DEST, m.name + ".json"));
  const r = play(JSON.parse(fs.readFileSync(file, "utf8")), { stance: STANCE, record: true, recordEvery: REC_EVERY });
  if (r.fellAt !== null) fell.push(m.name);
  const q = new Int16Array(r.frames.length * r.frames[0].length);
  let k = 0;
  for (const fr of r.frames) fr.forEach((v, i) => { q[k++] = Math.round((i % 7) < 3 ? v * 1000 : v * 32767); });
  fs.writeFileSync(path.join(REC, m.name + ".bin"), Buffer.from(q.buffer));
  bytes += q.byteLength + fs.statSync(file).size;
}
fs.writeFileSync(path.join(DEST, "index.json"), JSON.stringify([...soccer, ...index].map(({ tiltErr, slipMm, ...m }) => m), null, 1));

// gallery page: meshes and renderer from the gait comparison page
const cmp = fs.readFileSync(path.join(PAGES, "gait-compare.html"), "utf8");
const i0 = cmp.indexOf("const DATA = "), i1 = cmp.indexOf("\n", i0);
const cmpData = JSON.parse(cmp.slice(i0 + "const DATA = ".length, i1).replace(/;\s*$/, ""));
const renderer = cmp.slice(cmp.indexOf("// ---- WebGL ----"), cmp.indexOf("// ---- playback ----"));
const data = { dt: (REC_EVERY * 0.002), meshScale: cmpData.meshScale, bodies: cmpData.bodies, motions: index };
const page = fs.readFileSync(path.join(HERE, "gallery-template.html"), "utf8")
  .replace("/*DATA*/null", () => JSON.stringify(data)).replace("/*RENDERER*/", () => renderer);
fs.writeFileSync(path.join(PAGES, "motion-gallery.html"), page);
console.log(`${index.length} motions -> agent-test/motions (${(bytes / 1e6).toFixed(1)} MB), motion-gallery.html ${(page.length / 1e6).toFixed(2)} MB`);
if (fell.length) console.log("fell when recorded (check):", fell.join(", "));
