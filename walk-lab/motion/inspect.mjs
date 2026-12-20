// Print a retargeted motion over time: contacts, feet, torso, IK error.
//   node inspect.mjs motion.json [step seconds]
import fs from "node:fs";
const m = JSON.parse(fs.readFileSync(process.argv[2], "utf8")), every = Number(process.argv[3] ?? 0.2);
const yaw = (w, x, y, z) => Math.atan2(2 * (w * z + x * y), 1 - 2 * (y * y + z * z));
const f3 = (a) => a.map((v) => v.toFixed(3)).join(",");
console.log(m.name, JSON.stringify(m.stats));
for (let i = 0; i < m.q.length; i += Math.max(1, Math.round(every * m.fps))) {
  const t = m.torso[i], f = m.feet[i];
  console.log((i / m.fps).toFixed(1).padStart(5), "c", m.contact[i].join(""), "ik", String(m.ikErrMm?.[i] ?? "").padStart(3), "T", f3(t.slice(0, 3)), "yaw", yaw(...t.slice(3)).toFixed(2),
    "L", f3(f.slice(0, 3)), yaw(...f.slice(3, 7)).toFixed(2), "R", f3(f.slice(7, 10)), yaw(...f.slice(10, 14)).toFixed(2), "com", m.com ? f3(m.com[i]) : "");
}
