import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { inflateSync } from "node:zlib";
const read = (path) => readFileSync("public/agent-test/" + path, "utf8");
const data = JSON.parse(
  read("darwin-soccer.html").split('<script id="trials" type="application/json">')[1].split("</script>")[0],
);

test("six reference motions use both feet, stay in range and recover double support", () => {
  const xml = readFileSync("public/mjcf/darwin/darwin.xml", "utf8");
  const limits = new Map(
    [...xml.matchAll(/<joint name="([^"]+)"[^>]*range="([^"]+)"/g)].map((m) => [
      m[1],
      m[2].split(" ").map(Number),
    ]),
  );
  for (const id of ["drive", "touch", "feint"])
    for (const foot of ["l", "r"]) {
      const m = JSON.parse(read("motions/soccer-" + id + "-" + foot + ".json"));
      assert.equal(m.joints.length, 20);
      assert.equal(m.q.length, 1 + Math.round(m.duration * m.fps));
      for (const channel of [m.torso, m.feet, m.contact, m.com]) assert.equal(channel.length, m.q.length);
      assert.deepEqual(m.contact[0], [1, 1]);
      assert.deepEqual(m.contact.at(-1), [1, 1]);
      assert.ok(m.contact.some((c) => c[foot === "l" ? 0 : 1] === 0));
      assert.ok(m.contact.every((c) => c[foot === "l" ? 1 : 0] === 1));
      assert.ok(m.stats.maxIkErrMm < 0.1 && m.stats.maxJointSpeed < 6);
      assert.ok(
        m.q.every(
          (q) =>
            q.length === 20 &&
            q.every((v, k) => {
              const [lo, hi] = limits.get(m.joints[k]);
              return v >= lo && v <= hi;
            }),
        ),
      );
    }
});
test("all 60 replays decode and reproduce their measured ball displacement", () => {
  assert.equal(read("soccer-results.csv"), data.csv);
  assert.equal(data.rows.length, 60);
  assert.equal(new Set(data.rows.map((r) => [r.mode, r.mm, r.side, r.id].join("/"))).size, 60);
  const stride = (data.bodies.length + 1) * 7;
  for (const r of data.rows) {
    const bytes = inflateSync(Buffer.from(data.records[r.index], "base64"));
    const poses = new Int16Array(bytes.buffer, bytes.byteOffset, bytes.length / 2);
    for (let i = stride; i < poses.length; i++) poses[i] += poses[i - stride];
    const x = (frame) => poses[(frame + 1) * stride - 7] / 10000;
    const y = (frame) => poses[(frame + 1) * stride - 6] / 10000;
    assert.ok(Math.abs(x(0) - r.mm / 1000) < 0.0002);
    assert.equal(y(0), r.side === "L" ? 0.053 : -0.053);
    assert.equal(poses.length / stride, r.id === "feint" ? 386 : 341);
    const frame = Math.round(((r.onset ?? 3) + 0.6) / data.dt);
    assert.ok(Math.abs(x(frame) - x(0) - r.forward) < 0.005);
    assert.equal(r.fellAt, null);
    assert.equal(r.selfHit + r.measuredOverlaps, 0);
    if (r.mm === 115)
      assert.equal(
        r.index,
        data.rows.find((other) => other.mm === 115 && other.side === r.side && other.id === r.id).index,
      );
  }
  assert.equal(data.rows.filter((r) => r.hit && r.mode === "adjusted").length, 30);
  assert.equal(data.rows.filter((r) => r.hit && r.mode === "fixed").length, 26);
});
