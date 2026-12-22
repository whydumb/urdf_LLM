// Shared by the Node experiments and the browser physics worker.
// Keep the original XML for IK. Only the simulated scene gets a plane
// and leg collisions restricted to contact with the floor.
export function describeDarwin(XML, Parser = DOMParser) {
  const doc = new Parser().parseFromString(XML, "application/xml");
  const files = [
    ...new Set(
      [...doc.querySelectorAll("mesh[file], texture[file]")].map((n) =>
        n.getAttribute("file").replace(/^\.\//, ""),
      ),
    ),
  ];
  const JOINTS = [...doc.querySelectorAll("joint[name]")].map((j) => j.getAttribute("name")); // hinges, in qpos order after the free joint
  const BODIES = [...doc.querySelectorAll("body[name]")].map((b) => b.getAttribute("name"));
  const bid = (n) => BODIES.indexOf(n) + 1; // body 0 = world
  return { XML, JOINTS, BODIES, bid, files, HOME, SOLE, torsoAngles, RECORD_BODIES };
}

export function compileDarwin(mj, { XML: RAW, files }, readAsset, extraBodies = "") {
  const FREE_XML = RAW.replace(
    /(<geom type="mesh"[^>]*mesh="(?:pelvis|thigh1|thigh2|tibia|ankle1|ankle2)_[lr]_coll")/g,
    '$1 contype="2" conaffinity="0"',
  ).replace(
    '<geom name="floor" type="cylinder" size="5 0.05" pos="0 0 -0.05" material="grid" condim="3"/>',
    '<geom name="floor" type="plane" size="5 5 0.05" pos="0 0 0" rgba="0 0 0 0" condim="3" contype="1" conaffinity="3"/>\n' +
      '    <geom name="floor_visual" type="cylinder" size="5 0.05" pos="0 0 -0.05" material="grid" contype="0" conaffinity="0"/>',
  );
  if (FREE_XML === RAW) throw new Error("gravity-mode XML change did not apply");
  // The original t_pose has 27 coordinates and is invalid with more free joints.
  const scene = extraBodies
    ? FREE_XML.replace(/<keyframe>[\s\S]*?<\/keyframe>/, "").replace(
        "</worldbody>",
        () => extraBodies + "</worldbody>",
      )
    : FREE_XML;
  mj.FS.mkdir("/working");
  mj.FS.mount(mj.MEMFS, { root: "." }, "/working");
  mj.FS.mkdir("/working/darwin");
  mj.FS.writeFile("/working/darwin/darwin.xml", scene);
  for (const file of files) mj.FS.writeFile("/working/darwin/" + file, readAsset(file));
  const MODEL = mj.Model.load_from_xml("/working/darwin/darwin.xml");
  if (!MODEL.nstack) throw Error("Failed to compile Darwin MJCF scene");
  const SIM = new mj.Simulation(MODEL, new mj.State(MODEL));
  return { SIM, MODEL };
}

const D = 180 / Math.PI;
// torso orientation -> heading (yaw), forward lean and side tilt in degrees
function torsoAngles(q) {
  const [w, x, y, z] = q;
  const yaw = Math.atan2(2 * (x * y + w * z), 1 - 2 * (y * y + z * z));
  const zx = 2 * (x * z + w * y),
    zy = 2 * (y * z - w * x),
    zz = 1 - 2 * (x * x + y * y); // torso up axis
  const c = Math.cos(yaw),
    s = Math.sin(yaw);
  const fx = c * zx + s * zy,
    fy = -s * zx + c * zy;
  return {
    yaw,
    pitch: Math.atan2(fx, zz) * D,
    roll: Math.atan2(fy, zz) * D,
    tilt: Math.acos(Math.max(-1, Math.min(1, zz))) * D,
  };
}
const HOME = { l_sho_roll: 1.2, r_sho_roll: 1.2, l_hip_roll: -0.5, r_hip_roll: 0.45 };
const RECORD_BODIES = [
  "MP_BODY",
  "MP_NECK",
  "MP_HEAD",
  "MP_SHOULDER_L",
  "MP_ARM_HIGH_L",
  "MP_ARM_LOW_L",
  "MP_SHOULDER_R",
  "MP_ARM_HIGH_R",
  "MP_ARM_LOW_R",
  "MP_PELVIS_L",
  "MP_THIGH1_L",
  "MP_THIGH2_L",
  "MP_TIBIA_L",
  "MP_ANKLE1_L",
  "MP_ANKLE2_L",
  "MP_PELVIS_R",
  "MP_THIGH1_R",
  "MP_THIGH2_R",
  "MP_TIBIA_R",
  "MP_ANKLE1_R",
  "MP_ANKLE2_R",
];
const SOLE = 0.0335;
