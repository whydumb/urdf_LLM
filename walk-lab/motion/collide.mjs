// Self-collision check: does a motion's joint target ever drive one part of
// Darwin into another (arm into torso or head, hand into thigh, leg into leg)?
// MuJoCo finds the contacts: a separate copy of darwin.xml with no floor, every mesh colliding with every other (the console's gravity mode
// only lets the legs touch the floor), and no gravity or joint limits, so the
// only constraint forces left are contacts. For each frame the joints are set to
// the motion's targets; any contact force on a body means it is inside another.
//   node collide.mjs motion.json ...    -> frames hitting, worst pairs
//   import { collisions } from "./collide.mjs"
import fs from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { DOMParser } from "linkedom";
const PUB = process.env.PUB || new URL("../../public", import.meta.url).pathname;

const load = (await import(pathToFileURL(path.join(PUB, "mujoco/wasm/mujoco_wasm.js")).href)).default;
const mj = await load();
const DIR = path.join(PUB, "mjcf/darwin");
const RAW = fs.readFileSync(path.join(DIR, "darwin.xml"), "utf8");
const MARGIN = Number(process.env.COLLIDE_MARGIN ?? 0); // m of clearance asked for; 2 mm already flags arms grazing the torso
const CHECK_XML = RAW
  .replace(/<option ([^>]*)\/>/, `<option $1><flag gravity="disable" limit="disable" frictionloss="disable"/></option>`)
  .replace(/<geom name="floor"[^>]*\/>/, "")
  .replace(/<default>/, `<default><geom margin="${MARGIN}"/>`)
  // the hip and ankle servo housings of these meshes overlap at every angle
  .replace("</worldbody>", `</worldbody>\n  <contact>${["L", "R"].map((s) => `<exclude body1="MP_PELVIS_${s}" body2="MP_THIGH2_${s}"/><exclude body1="MP_TIBIA_${s}" body2="MP_ANKLE2_${s}"/>`).join("")}</contact>`);
if (!CHECK_XML.includes("<exclude") || CHECK_XML.includes('name="floor"') || !CHECK_XML.includes('gravity="disable"')) throw new Error("collision-check XML change did not apply");
mj.FS.mkdir("/c"); mj.FS.mount(mj.MEMFS, { root: "." }, "/c"); mj.FS.mkdir("/c/darwin");
mj.FS.writeFile("/c/darwin/darwin.xml", CHECK_XML);
const doc = new DOMParser().parseFromString(RAW, "application/xml");
for (const f of new Set([...doc.querySelectorAll("mesh[file]")].map((n) => n.getAttribute("file").replace(/^\.\//, "")))) {
  mj.FS.writeFile("/c/darwin/" + f, new Uint8Array(fs.readFileSync(path.join(DIR, f))));
}
const M = mj.Model.load_from_xml("/c/darwin/darwin.xml");
const S = new mj.Simulation(M, new mj.State(M));
const JOINTS = [...doc.querySelectorAll("joint[name]")].map((j) => j.getAttribute("name"));
const BODIES = [...doc.querySelectorAll("body[name]")].map((b) => b.getAttribute("name")); // body i+1
const SHORT = (b) => b.replace("MP_", "").toLowerCase();
const CONTYPE = [...M.geom_contype], CONAFF = [...M.geom_conaffinity];

let lastForce = 0;
function contactBodies() {
  S.forward(); S.rnePostConstraint();
  const hit = [];
  lastForce = 0;
  for (let b = 1; b <= BODIES.length; b++) {
    const f = S.cfrc_ext.slice(b * 6, b * 6 + 6), n = Math.hypot(f[3], f[4], f[5]);
    lastForce += n;
    if (n > 1e-6 || Math.hypot(f[0], f[1], f[2]) > 1e-8) hit.push(b);
  }
  return hit;
}
// with only bodies a and b colliding, is there a contact?
function pairHits(a, b) {
  for (let g = 0; g < M.ngeom; g++) {
    const on = M.geom_bodyid[g] === a || M.geom_bodyid[g] === b;
    M.geom_contype[g] = on ? CONTYPE[g] : 0; M.geom_conaffinity[g] = on ? CONAFF[g] : 0;
  }
  const hit = contactBodies().length > 0;
  M.geom_contype.set(CONTYPE); M.geom_conaffinity.set(CONAFF);
  return hit;
}
// clearance (m) asked for from here on; contacts count from this distance
// (more for the bodies matching `wide`, e.g. the legs, which balance feedback
// moves away from the planned angles: a pair uses the larger of its two)
export function setMargin(m, wide = null, mWide = m) {
  for (let g = 0; g < M.ngeom; g++) M.geom_margin[g] = wide && wide.test(SHORT(BODIES[M.geom_bodyid[g] - 1] ?? "")) ? mWide : m;
}
function setPose(get) {
  // the free base stays (this MuJoCo build gives a model without one no stack);
  // with no gravity and nothing moving it does not matter where it is
  S.qpos.fill(0); S.qvel.fill(0); S.qpos[2] = 0.35; S.qpos[3] = 1;
  JOINTS.forEach((j, i) => { S.qpos[7 + i] = get(j); });
}

// joints: {name: angle}, missing ones 0 -> names of the bodies touching another
// one, and the summed contact force: with nothing moving, it grows with how deep
// the parts are inside each other
export function contactAt(joints) {
  setPose((j) => joints[j] ?? 0);
  const bodies = contactBodies().map((b) => SHORT(BODIES[b - 1]));
  return { bodies, force: lastForce };
}
export const bodiesAt = (joints) => contactAt(joints).bodies;

// joints: {name: angle}, missing ones 0 -> list of "a-b" body pairs in contact
export function pairsAt(joints) {
  setPose((j) => joints[j] ?? 0);
  const hit = contactBodies();
  if (!hit.length) return [];
  const pairs = [];
  for (let i = 0; i < hit.length; i++) for (let k = i + 1; k < hit.length; k++) {
    if (hit.length === 2 || pairHits(hit[i], hit[k])) pairs.push(`${SHORT(BODIES[hit[i] - 1])}-${SHORT(BODIES[hit[k] - 1])}`);
  }
  return pairs;
}

if (bodiesAt({}).length) throw new Error(`parts touch with every joint at 0: ${pairsAt({})}`);

// motion -> { frames: frames with a contact, total, pairs: {pair: frames}, firstAt: s }
export function collisions(motion) {
  const idx = Object.fromEntries(motion.joints.map((j, i) => [j, i]));
  const pairs = {};
  let frames = 0, firstAt = null;
  motion.q.forEach((q, f) => {
    const got = pairsAt(Object.fromEntries(Object.entries(idx).map(([j, i]) => [j, q[i]])));
    if (!got.length) return;
    frames++; if (firstAt === null) firstAt = +(f / motion.fps).toFixed(2);
    for (const p of got) pairs[p] = (pairs[p] ?? 0) + 1;
  });
  return { frames, total: motion.q.length, pairs, firstAt };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  for (const f of process.argv.slice(2)) {
    const m = JSON.parse(fs.readFileSync(f, "utf8"));
    console.log(path.basename(f, ".json"), JSON.stringify(collisions(m)));
  }
}
