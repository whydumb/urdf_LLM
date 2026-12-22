import assert from "node:assert/strict";
import { test } from "node:test";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { gunzipSync } from "node:zlib";
import { DOMParser } from "linkedom/worker";
import load from "../public/mujoco/wasm/mujoco_wasm.js";
import { MotionPlayer } from "../public/mujoco/motionPlayer.js";
import { ZmpWalk } from "../public/mujoco/walkEngine.js";
import { buildMotionLab } from "../site/motions/build.mjs";
import { describeDarwin, compileDarwin } from "../walk-lab/darwin-world.mjs";
import { simulate } from "../walk-lab/motion/simulate.mjs";

const json = (file) => JSON.parse(readFileSync(file, "utf8"));
test("Motion Lab packages all 136 motions and runs the original model without recordings", async (t) => {
  const out = mkdtempSync(join(tmpdir(), "kickshift-"));
  t.after(() => rmSync(out, { recursive: true, force: true }));
  await buildMotionLab(out);
  const catalog = json(join(out, "catalog.json"));
  assert.equal(new Set(catalog.map((r) => r.name)).size, 136);
  assert.equal(new Set(catalog.map((r) => r.category)).size, 7);
  for (const row of catalog) {
    assert.notEqual(row.category, "soccer");
    assert.match(row.name, /^[a-z0-9_-]+$/i);
    assert.ok(row.icon.head.every(Number.isFinite));
    assert.doesNotMatch(row.icon.path, /NaN/);
  }
  const { XML, lengths, stance } = json(join(out, "physics.json"));
  const bytes = gunzipSync(readFileSync(join(out, "meshes.gz")));
  const G = describeDarwin(XML, DOMParser);
  const meshes = new Map();
  let offset = 0;
  for (const [i, file] of G.files.entries()) {
    const data = bytes.subarray(offset, offset + lengths[i]);
    offset += lengths[i];
    assert.deepEqual(data, readFileSync("public/mjcf/darwin/" + file));
    meshes.set(file, data);
  }
  assert.equal(offset, bytes.length);
  assert.deepEqual(
    G.RECORD_BODIES,
    json(join(out, "robot.json")).bodies.map((b) => b.name),
  );
  Object.assign(
    G,
    compileDarwin(await load(), G, (file) => meshes.get(file)),
  );
  globalThis.DOMParser = DOMParser;
  t.after(() => {
    delete globalThis.DOMParser;
  });
  function run(id, feedback = true) {
    return simulate({ G, MotionPlayer, ZmpWalk }, json("public/agent-test/motions/" + id + ".json"), {
      stance,
      record: true,
      feedback,
    });
  }
  function finish(generator) {
    let step = generator.next();
    while (!step.done) {
      assert.ok(step.value > 0 && step.value < 1);
      step = generator.next();
    }
    const { frames, ...metrics } = step.value;
    assert.ok(frames.length > 200);
    assert.ok(frames.every((f) => f.length === 21 * 7 && f.every(Number.isFinite)));
    return metrics;
  }
  const baseline = finish(run("doing_the_ymca_dance"));
  assert.equal(baseline.fellAt, null);
  assert.notDeepEqual(finish(run("doing_the_ymca_dance", false)), baseline);
  const stale = run("dancing_the_macarena");
  assert.equal(stale.next().done, false);
  stale.return();
  assert.deepEqual(finish(run("doing_the_ymca_dance")), baseline);
});
