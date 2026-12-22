import { build } from "esbuild";
import { copyFileSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { gzipSync } from "node:zlib";
import { DOMParser } from "linkedom";
import { describeDarwin } from "../../walk-lab/darwin-world.mjs";

// A tiny pose icon per motion. Read the original 32 ms recordings at build
// time only. The simulator itself uses the controller inputs, never the .bin.
function thumbnail(file, names) {
  const buf = readFileSync(file);
  const data = new Int16Array(buf.buffer, buf.byteOffset, buf.byteLength / 2);
  const stride = names.length * 7;
  if (!data.length || data.length % stride) throw Error("Invalid motion recording: " + file);
  const count = data.length / stride;
  const xyz = (i, b, axis) => data[i * stride + b * 7 + axis];
  const score = (i) => {
    let total = 0;
    for (let b = 1; b < names.length; b++)
      for (let d = 0; d < 3; d++) {
        const relative = (j) => xyz(j, b, d) - xyz(j, 0, d);
        total += (relative(i) - relative(0)) ** 2;
      }
    return total;
  };
  let frame = 0,
    best = -1;
  for (let i = 30; i < count - 60; i += 3) {
    const value = score(i);
    if (value > best) {
      frame = i;
      best = value;
    }
  }
  const project = (b) => {
    const [x, y, z] = [0, 1, 2].map((d) => xyz(frame, b, d) - xyz(frame, 0, d));
    return [22 + (y * 0.86 + x * 0.5) * 0.082, 12 - z * 0.082 + (x * 0.86 - y * 0.5) * 0.011];
  };
  const pts = names.map((_, i) => project(i));
  const extend = (a, b, n) => pts[b].map((x, i) => x + n * (x - pts[a][i]));
  const path = (...points) =>
    "M" + points.map((p) => (Array.isArray(p) ? p : pts[p]).map((n) => +n.toFixed(1)).join(",")).join("L");
  return {
    head: extend(0, 2, 0.45).map((n) => +n.toFixed(1)),
    path:
      path(
        2,
        0,
        pts[9].map((x, d) => (x + pts[15][d]) / 2),
      ) +
      path(extend(4, 5, 0.83), 5, 4, 3, 6, 7, 8, extend(7, 8, 0.83)) +
      path(14, 12, 10, 9, 15, 16, 18, 20),
  };
}

export async function buildMotionLab(out) {
  mkdirSync(out, { recursive: true });
  const read = (file) => readFileSync(file, "utf8");
  const json = (name, value) => writeFileSync(out + "/" + name + ".json", JSON.stringify(value));
  const root = "public/agent-test/motions/";
  const rows = JSON.parse(read(root + "index.json")).filter((row) => row.category !== "soccer");
  const gallery = read("public/agent-test/gait-compare.html");
  const { meshScale, bodies } = JSON.parse(gallery.split("const DATA = ")[1].split(";\n")[0]);
  json("robot", { meshScale, bodies });
  const XML = read("public/mjcf/darwin/darwin.xml");
  const model = describeDarwin(XML, DOMParser);
  if (model.RECORD_BODIES.some((b, i) => b !== bodies[i]?.name)) throw Error("Body order mismatch");
  for (const row of rows) {
    const input = JSON.parse(read(root + row.name + ".json"));
    if (input.name !== row.name || !model.JOINTS.every((j) => input.joints.includes(j)))
      throw Error("Invalid motion " + row.name);
    row.icon = thumbnail(root + "rec/" + row.name + ".bin", model.RECORD_BODIES);
  }
  json("catalog", rows);
  // Keep the actual collision meshes intact and fetch them as a single file.
  const buffers = model.files.map((f) => readFileSync("public/mjcf/darwin/" + f));
  json("physics", {
    XML,
    lengths: buffers.map((b) => b.byteLength),
    stance: JSON.parse(read("walk-lab/video-pick.json")).params,
  });
  writeFileSync(out + "/meshes.gz", gzipSync(Buffer.concat(buffers)));
  for (const f of ["index.html", "lab.css"]) copyFileSync("site/motions/" + f, out + "/" + f);
  copyFileSync("site/mark.svg", out + "/mark.svg");
  await build({
    entryPoints: ["site/motions/app.mjs", "site/motions/worker.mjs"],
    outdir: out,
    format: "esm",
    bundle: true,
    target: "es2022",
    minify: true,
    external: ["/mujoco/wasm/mujoco_wasm.js"],
  });
  console.log("Motion Lab:", rows.length, "DARwIn-OP motions");
}
if (process.argv[1] === fileURLToPath(import.meta.url)) await buildMotionLab("public/motion-lab");
