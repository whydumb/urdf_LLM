import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import {
  blank,
  darwinClip,
  parseMotion,
  presets,
  put,
  sample,
  serialize,
  type Rig,
} from "../src/app/studio/motion";

const rig: Rig = {
  id: "test",
  name: "Example",
  joints: [
    { name: "a", min: -1, max: 1 },
    { name: "b", min: 0, max: 0.1, linear: true },
  ],
};

test("interpolation holds the first and last pose and honours exact keys", () => {
  const frames = [
    { time: 500, q: [1, 0] },
    { time: 1500, q: [-1, 0.1] },
  ];
  assert.deepEqual(sample(frames, 0), [1, 0]);
  assert.deepEqual(sample(frames, 500), [1, 0]);
  assert.deepEqual(sample(frames, 1000), [0, 0.05]);
  assert.deepEqual(sample(frames, 3000), [-1, 0.1]);
});

test("a key is replaced without mutating an earlier revision", () => {
  const clip = put(blank(rig), 3000, [1, 0]);
  const next = put(put(clip, 1500, [0.5, 0.1]), 3000, [0, 0.1]);
  assert.deepEqual(
    next.frames.map((f) => f.time),
    [0, 1500, 3000],
  );
  assert.deepEqual(clip.frames[1].q, [1, 0]);
  assert.deepEqual(next.frames[2].q, [0, 0.1]);
});

test("JSON round trips and rejects mismatched rigs, invalid limits and unordered keys", () => {
  const clip = put(blank(rig), 4000, [0.9, 0.09]);
  const file = serialize(rig, clip);
  assert.deepEqual(parseMotion(JSON.parse(JSON.stringify(file)), rig), clip);
  for (const patch of [
    { joints: ["b", "a"] },
    { robot: "other" },
    { frames: [] },
    { duration: -1 },
    { frames: [...file.frames].reverse() },
    { frames: [file.frames[0], file.frames[0]] },
    { frames: [{ time: 1, q: [NaN, 0] }] },
    { frames: [{ time: 1, q: [0, 0.2] }] },
    { frames: [{ time: 1, q: [0] }] },
  ]) {
    assert.throws(() => parseMotion({ ...file, ...patch }, rig));
  }
});

test("built-in G1 poses fit all 29 joints of the bundled MJCF", () => {
  const xml = readFileSync("public/mjcf/g1/g1_29dof.xml", "utf8");
  const joints = Array.from(
    xml.matchAll(/<joint name="([^"]+)"[^>]*range="([^"]+)"/g),
    ([, name, range]) => {
      const [min, max] = range.split(" ").map(Number);
      return { name, min, max };
    },
  );
  const g1 = { id: "g1", name: "G1", joints };
  assert.equal(joints.length, 29);
  assert.equal(presets(g1).length, 6);
  for (const { clip } of presets(g1)) {
    assert.ok(clip);
    assert.deepEqual(parseMotion(serialize(g1, clip), g1), clip);
  }
});

test("all walk-lab library items load by joint name and round trip on DARwIn", async (t) => {
  const xml = readFileSync("public/urdf/darwin/darwin.urdf", "utf8");
  const joints = Array.from(
    xml.matchAll(
      /<joint name="([^"]+)" type="revolute">[\s\S]*?<limit [^>]*lower="([^"]+)" upper="([^"]+)"/g,
    ),
    ([, name, min, max]) => ({ name, min: Number(min), max: Number(max) }),
  );
  assert.equal(joints.length, 20);
  const darwin = { id: "darwin", name: "DARwIn-OP", joints };
  const items = JSON.parse(readFileSync("public/agent-test/motions/index.json", "utf8"));
  assert.equal(items.filter((item: { category: string }) => item.category !== "soccer").length, 136);
  const soccer = items.filter((item: { category: string }) => item.category === "soccer");
  assert.equal(soccer.length, 6);
  assert.equal(new Set(items.map((item: { name: string }) => item.name)).size, items.length);
  t.mock.method(
    globalThis,
    "fetch",
    async (path: string) => new Response(readFileSync("public" + path, "utf8")),
  );
  for (const row of items) {
    const clip = await darwinClip({ id: row.name, label: row.label, seconds: row.duration }, darwin);
    assert.deepEqual(parseMotion(serialize(darwin, clip), darwin), clip);
  }
});
