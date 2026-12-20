// Read a Mixamo FBX in Node and sample its skeleton, in robot axes.
//   loadClip(file, fps) -> { name, fps, duration, rest, frames }
//   rest / frames[i]: { <Bone>: { p:[x,y,z], q:[w,x,y,z] } } world pose per bone
// Robot axes: x forward, y left, z up (Mixamo: y up, character faces +z, its left is +x).
// Bone names lose their "mixamorig:" prefix (Hips, LeftArm, RightFoot, ...).
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { parseHTML } from "linkedom";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const NM = path.join(HERE, "../../code-main/node_modules");
if (!globalThis.document) {
  const { window } = parseHTML("<html><body></body></html>");
  globalThis.window = window; globalThis.document = window.document; globalThis.self = globalThis;
}
const THREE = await import(path.join(NM, "three/build/three.module.js"));
const { FBXLoader } = await import(path.join(NM, "three/examples/jsm/loaders/FBXLoader.js"));

export const BONES = ["Hips", "Spine", "Spine1", "Spine2", "Neck", "Head",
  "LeftShoulder", "LeftArm", "LeftForeArm", "LeftHand", "RightShoulder", "RightArm", "RightForeArm", "RightHand",
  "LeftUpLeg", "LeftLeg", "LeftFoot", "LeftToeBase", "RightUpLeg", "RightLeg", "RightFoot", "RightToeBase"];
const bareName = (n) => n.replace(/^mixamorig\d*[:_]?/, "");
const toRobotP = (v) => [v.z, v.x, v.y];
const toRobotQ = (q) => [q.w, q.z, q.x, q.y];

export function loadClip(file, fps = 60) {
  const buf = fs.readFileSync(file);
  const root = new FBXLoader().parse(buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength), "");
  const bones = {};
  root.traverse((o) => { if (o.isBone && BONES.includes(bareName(o.name)) && !bones[bareName(o.name)]) bones[bareName(o.name)] = o; });
  const missing = BONES.filter((b) => !bones[b]);
  if (missing.length) throw new Error(`${path.basename(file)}: missing bones ${missing.join(", ")}`);
  const v = new THREE.Vector3(), q = new THREE.Quaternion();
  const sample = () => {
    root.updateMatrixWorld(true);
    return Object.fromEntries(BONES.map((b) => [b, { p: toRobotP(bones[b].getWorldPosition(v)), q: toRobotQ(bones[b].getWorldQuaternion(q)) }]));
  };
  const rest = sample(); // bind pose (T-pose) before any animation is applied
  const clip = root.animations[0];
  if (!clip) throw new Error(`${path.basename(file)}: no animation`);
  const mixer = new THREE.AnimationMixer(root);
  mixer.clipAction(clip).play();
  const n = Math.max(2, Math.round(clip.duration * fps) + 1);
  const frames = [];
  for (let i = 0; i < n; i++) { mixer.setTime(Math.min(clip.duration, i / fps)); frames.push(sample()); }
  return { name: path.basename(file, path.extname(file)).replace(/^mixamo_/, ""), fps, duration: (n - 1) / fps, rest, frames };
}
