// Compile the same fully offline replay for the repository and file:// users.
import fs from "node:fs";
import { fileURLToPath } from "node:url";
import { build } from "esbuild";
import assert from "node:assert/strict";
const url = (path) => new URL(path, import.meta.url);
const read = (path) => fs.readFileSync(url(path), "utf8");
const data = JSON.parse(read(".cache/runs.json"));
const gallery = read("../../public/agent-test/gait-compare.html");
const { meshScale, bodies } = JSON.parse(gallery.split("const DATA = ")[1].split(";\n")[0]);
assert.deepEqual(
  data.bodies,
  bodies.map((b) => b.name),
);
assert.equal(data.rows.length, 60);
const js = await build({
  entryPoints: [fileURLToPath(url("replay.mjs"))],
  write: false,
  bundle: true,
  minify: true,
  target: "es2022",
  platform: "browser",
  format: "iife",
});
const html = read("lab.html")
  .replaceAll("/*MARK*/", fs.readFileSync(url("../../site/mark.svg")).toString("base64"))
  .replace("/*STYLE*/", () => read("lab.css"))
  .replace("/*RUNS*/", () => JSON.stringify({ ...data, meshScale, bodies }))
  .replace("/*JS*/", () => js.outputFiles[0].text.replaceAll("</script>", "<\\/script>"))
  .replace(
    "<!--LICENSE-->",
    () => "<!--\n" + read("../../node_modules/three/LICENSE") + "\n" + read("../../LICENSE") + "\n-->",
  );
fs.writeFileSync(url("../../public/agent-test/darwin-soccer.html"), html.replace(/[ \t]+$/gm, ""));
console.log("Built offline replay", (html.length / 1e6).toFixed(2), "MB");
