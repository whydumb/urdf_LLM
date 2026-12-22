// Static release only. No Next.js route handlers or server keys are deployed.
import { buildMotionLab } from "./motions/build.mjs";
import { build } from "esbuild";
import { copyFileSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

process.chdir(fileURLToPath(new URL("../", import.meta.url)));
const dist = "dist";
rmSync(dist, { recursive: true, force: true });
mkdirSync(join(dist, "studio"), { recursive: true });
function copy(file, source = "public/" + file) {
  const target = join(dist, file);
  mkdirSync(dirname(target), { recursive: true });
  copyFileSync(source, target);
}
copy("index.html", "public/agent-test/darwin-soccer.html");
copy("favicon.svg", "site/mark.svg");
copy("LICENSE", "LICENSE");
for (const item of readdirSync("public/agent-test/motions").filter(x=>x.endsWith(".json"))) {
  copy("agent-test/motions/" + item);
}
for (const file of ["agent-test/soccer-results.csv", "agent-test/soccer-offsets.csv","urdf/darwin/darwin.urdf",
  "urdf/darwin/darwin.png", "mjcf/g1/g1_29dof.xml", "mjcf/g1/images/g1_29dof.png",
  "mujoco/wasm/mujoco_wasm.js", "mujoco/wasm/mujoco_wasm.wasm"]) copy(file);
for (const [,file] of readFileSync("public/urdf/darwin/darwin.urdf","utf8").matchAll(/filename="package:\/\/(urdf\/darwin\/meshes\/[^"]+)"/g)) copy(file);
for (const [,file] of readFileSync("public/mjcf/g1/g1_29dof.xml","utf8").matchAll(/<mesh [^>]*file="([^"]+)"/g)) copy("mjcf/g1/meshes/"+file);
await build({
  stdin: {
    contents: `import {createRoot} from "react-dom/client";
      import Studio from "./src/app/studio/Studio";
      createRoot(document.getElementById("root")).render(<Studio />);`,
    resolveDir: process.cwd(),
    loader: "tsx"
  },
  bundle:true, target:"es2022", platform:"browser", format:"esm", jsx:"automatic",
  minify:true, outfile:"dist/studio/studio.js", tsconfig:"tsconfig.json",
  define: { "process.env.NODE_ENV": '"production"', "process.env.NEXT_PUBLIC_KICKSHIFT": "true" }
});
writeFileSync("dist/studio/studio.css", ["node_modules/tailwindcss/preflight.css","src/app/studio/studio.css"]
  .map(p=>readFileSync(p,"utf8")).join("\n"));
writeFileSync("dist/studio/index.html",`<!doctype html><html lang="ko"><head>
<meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>KickShift · Motion Studio</title><link rel="icon" href="/favicon.svg">
<link rel="stylesheet" href="/studio/studio.css"></head>
<body><div id="root"></div><script type="module" src="/studio/studio.js"></script></body></html>`);
await buildMotionLab("dist/motion-lab");
console.log("KickShift, Motion Lab and Motion Studio are ready in dist/");
