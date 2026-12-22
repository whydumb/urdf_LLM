import { DOMParser } from "linkedom/worker";
import load from "/mujoco/wasm/mujoco_wasm.js";
import { MotionPlayer } from "../../public/mujoco/motionPlayer.js";
import { ZmpWalk } from "../../public/mujoco/walkEngine.js";
import { describeDarwin, compileDarwin } from "../../walk-lab/darwin-world.mjs";
import { simulate } from "../../walk-lab/motion/simulate.mjs";

globalThis.DOMParser = DOMParser;
async function get(url, signal) {
  const response = await fetch(url, { signal });
  if (!response.ok) throw Error(url + " (" + response.status + ")");
  return response;
}
async function loadWorld() {
  const [mj, config, meshFile] = await Promise.all([
    load(),
    get("physics.json").then((r) => r.json()),
    get("meshes.gz"),
  ]);
  // Some static servers add Content-Encoding to .gz and fetch decodes it.
  const packed = await meshFile.blob();
  const magic = new Uint8Array(await packed.slice(0, 2).arrayBuffer());
  const bytes = new Uint8Array(
    await (
      magic[0] === 31 && magic[1] === 139
        ? new Response(packed.stream().pipeThrough(new DecompressionStream("gzip")))
        : packed
    ).arrayBuffer(),
  );
  const G = describeDarwin(config.XML);
  let offset = 0;
  const assets = new Map(
    G.files.map((file, i) => {
      const start = offset;
      offset += config.lengths[i];
      return [file, bytes.subarray(start, offset)];
    }),
  );
  if (offset !== bytes.length) throw Error("Invalid DARwIn mesh data");
  Object.assign(
    G,
    compileDarwin(mj, G, (f) => assets.get(f)),
  );
  return { G, stance: config.stance };
}
let pending, world;
const yieldTask = () => globalThis.scheduler?.yield?.() ?? new Promise((done) => setTimeout(done, 0));
self.onmessage = async ({ data: { seq, name, gain } }) => {
  pending?.abort();
  const job = (pending = new AbortController());
  try {
    if (!/^[a-z0-9_-]+$/i.test(name) || ![0, 0.5, 1].includes(gain))
      throw Error("Invalid simulation parameters");
    world ??= loadWorld().catch((e) => {
      world = null;
      throw e;
    });
    const [{ G, stance }, motion] = await Promise.all([
      world,
      get("/agent-test/motions/" + name + ".json", job.signal).then((r) => r.json()),
    ]);
    if (job.signal.aborted) return;
    const recordEvery = 8;
    const run = simulate({ G, MotionPlayer, ZmpWalk }, motion, {
      stance,
      record: true,
      recordEvery,
      tiltGain: 0.8 * gain,
      rateGain: 0.08 * gain,
      comGain: 0.8 * gain,
    });
    let next = run.next(),
      last = performance.now();
    while (!next.done) {
      if (performance.now() - last >= 45) {
        postMessage({ seq, progress: next.value });
        await yieldTask();
        if (job.signal.aborted) return;
        last = performance.now();
      }
      next = run.next();
    }
    const { frames, ...metrics } = next.value;
    const stride = G.RECORD_BODIES.length * 7;
    const poses = new Float32Array(frames.length * stride);
    frames.forEach((frame, i) => poses.set(frame, i * stride));
    if (frames.length < 2 || !poses.every(Number.isFinite)) throw Error("Invalid pose data");
    postMessage(
      {
        seq,
        name,
        metrics,
        poses,
        dt: recordEvery * (G.MODEL.opt?.timestep ?? 0.002),
        duration: motion.duration,
      },
      [poses.buffer],
    );
  } catch (e) {
    if (!job.signal.aborted) postMessage({ seq, error: String(e.message || e) });
  }
};
