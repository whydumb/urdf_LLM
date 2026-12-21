import * as THREE from "three";
import URDFLoader from "urdf-loader";
import { loadMeshFile } from "@/components/viewer/meshLoaders";
import {
  getPosition,
  getQuaternion,
  loadSceneFromURL,
  stageMjcfSceneToVfs,
} from "../../../public/mujoco/mujocoUtils.js";
import type { Joint, Rig } from "./motion";

export type Model = { id: "g1" | "darwin" } | { id: "local"; files: Record<string, File> };
export type Robot = Rig & {
  root: THREE.Object3D;
  anchors: THREE.Object3D[];
  setPose: (q: number[]) => void;
};

async function checked(path: string, signal: AbortSignal) {
  const response = await fetch(path, { signal });
  if (!response.ok) throw Error("모델 파일을 찾지 못했습니다. " + path);
  return response;
}

type BodyMap = Record<number, THREE.Group>;
type MJModel = {
  names: Int8Array;
  njnt: number;
  name_jntadr: Int32Array;
  jnt_qposadr: Int32Array;
  jnt_type: Int32Array;
  jnt_bodyid: Int32Array;
  jnt_range: Float64Array;
};
type Simulation = { qpos: Float64Array; xpos: Float64Array; xquat: Float64Array; forward(): void };
type Module = { FS: { mkdir: (p: string) => void } };

// Use the same WASM, VFS and three.js scene builder as the original MJCF viewer.
// Each instance has its own WASM heap. Nothing here writes to the live simulator.
async function g1(signal: AbortSignal): Promise<Robot> {
  const moduleURL = "/mujoco/wasm/mujoco_wasm.js";
  const wasm = import(/* webpackIgnore: true */ /* turbopackIgnore: true */ moduleURL);
  const path = "/mjcf/g1/";
  const xml = await (await checked(path + "g1_29dof.xml", signal)).text();
  const doc = new DOMParser().parseFromString(xml, "application/xml");
  // G1 repeats its visual meshes as collision geometry. Only draw group 1.
  doc.querySelectorAll('worldbody geom:not([group="1"])').forEach((el) => el.remove());
  const assets = Array.from(
    doc.querySelectorAll("asset mesh[file]"),
    (el) => "meshes/" + el.getAttribute("file"),
  );
  const [mj, files]: [Module, { path: string; buffer: ArrayBuffer }[]] = await Promise.all([
    wasm.then((mod) => mod.default()),
    Promise.all(
      assets.map(async (file) => ({
        path: file,
        buffer: await (await checked(path + file, signal)).arrayBuffer(),
      })),
    ),
  ]);
  signal.throwIfAborted();
  mj.FS.mkdir("/working");
  const fileName = "g1_29dof.xml";
  await stageMjcfSceneToVfs(mj, fileName, {
    files,
    xml: { fileName, content: new XMLSerializer().serializeToString(doc) },
  });
  const root = new THREE.Group();
  const [model, , sim, bodies] = (await loadSceneFromURL(mj, fileName, { scene: root })) as [
    MJModel,
    unknown,
    Simulation,
    BodyMap,
  ];
  const bodyList = Object.entries(bodies);
  const joints: Joint[] = [],
    anchors: THREE.Object3D[] = [],
    addr: number[] = [];
  const decoder = new TextDecoder();
  for (let k = 0; k < model.njnt; k++) {
    if (model.jnt_type[k] !== 3) continue;
    const offset = model.name_jntadr[k];
    const name = decoder.decode(model.names.subarray(offset, model.names.indexOf(0, offset)));
    joints.push({ name, min: model.jnt_range[k * 2], max: model.jnt_range[k * 2 + 1] });
    addr.push(model.jnt_qposadr[k]);
    anchors.push(bodies[model.jnt_bodyid[k]]);
  }
  const setPose = (q: number[]) => {
    const state = sim.qpos;
    addr.forEach((a, i) => {
      state[a] = q[i];
    });
    sim.forward();
    const pos = sim.xpos,
      quat = sim.xquat;
    for (const [k, body] of bodyList) {
      getPosition(pos, Number(k), body.position);
      getQuaternion(quat, Number(k), body.quaternion);
    }
  };
  root.getObjectsByProperty("isLight", true).forEach((l) => l.removeFromParent());
  return { id: "g1", name: "Unitree G1", root, joints, anchors, setPose };
}

// Resolve package://, folder uploads and flat multi-file selections without
// requesting missing user assets over HTTP. Ambiguous base names are rejected.
function localFiles(files: Record<string, File>, base: string) {
  const urls = new Map<File, string>();
  const entries = Object.entries(files).map(([p, f]) => ({ path: p.replace(/^\/+/, ""), file: f }));
  const resolve = (raw: string) => {
    if (raw.startsWith("data:") || raw.startsWith("blob:")) return raw;
    const path = decodeURIComponent(raw)
      .replace(/^package:\/\//, "")
      .replace(/^\/+/, "");
    const relative = new URL(path, "https://local.invalid/" + base).pathname.slice(1);
    const exact = entries.find((e) => e.path === relative || e.path === path);
    const suffix = entries.filter((e) => e.path.endsWith("/" + path));
    const byName = entries.filter((e) => e.file.name === path.split("/").pop());
    const hit = exact ?? (suffix.length === 1 ? suffix[0] : byName.length === 1 ? byName[0] : null);
    if (!hit) throw Error("참조 파일을 확인해 주세요. " + path);
    if (!urls.has(hit.file)) urls.set(hit.file, URL.createObjectURL(hit.file));
    return urls.get(hit.file)!;
  };
  return { resolve, clear: () => urls.forEach((url) => URL.revokeObjectURL(url)) };
}

export async function loadRobot(source: Model, signal: AbortSignal): Promise<Robot> {
  if (source.id === "g1") return g1(signal);
  const files = source.id === "local" ? source.files : undefined;
  const paths = Object.keys(files ?? {}).filter((f) => /\.urdf$/i.test(f));
  if (files && paths.length !== 1) throw Error("URDF 파일 1개와 참조 메시를 함께 선택해 주세요.");
  const text = files
    ? await files[paths[0]].text()
    : await (await checked("/urdf/darwin/darwin.urdf", signal)).text();
  const xml = new DOMParser().parseFromString(text, "application/xml");
  if (xml.querySelector("parsererror") || xml.documentElement.tagName !== "robot")
    throw Error("URDF XML 형식을 확인해 주세요.");
  const local = files ? localFiles(files, paths[0].replace(/^\/+/, "")) : null;
  const manager = new THREE.LoadingManager();
  if (local) manager.setURLModifier(local.resolve);
  const loader = new URDFLoader(manager);
  const pending: Promise<void>[] = [];
  const missing: string[] = [];
  loader.loadMeshCb = (url, m, done) => {
    pending.push(
      new Promise<void>((resolve) => {
        loadMeshFile(url, m, (obj) => {
          if (obj) done(obj);
          else missing.push(url);
          resolve();
        });
      }),
    );
  };
  try {
    const root = loader.parse(xml);
    await Promise.all(pending);
    if (missing.length) throw Error("메시를 열지 못했습니다. " + missing[0]);
    signal.throwIfAborted();
    if (new THREE.Box3().setFromObject(root).isEmpty()) {
      throw Error("표시할 visual geometry가 없습니다. URDF와 참조 파일을 확인해 주세요.");
    }
    root.rotation.x = -Math.PI / 2;
    const anchors = Object.values(root.joints).filter(
      (j) => ["revolute", "continuous", "prismatic"].includes(j.jointType) && !("mimicJoint" in j),
    );
    const joints = anchors.map((j) => {
      const bounded = j.jointType !== "continuous" && j.limit.upper > j.limit.lower;
      const free = j.jointType === "prismatic" ? 1 : Math.PI;
      return {
        name: j.name,
        min: bounded ? j.limit.lower : -free,
        max: bounded ? j.limit.upper : free,
        linear: j.jointType === "prismatic",
      };
    });
    const name = files ? root.robotName || files[paths[0]].name : "DARwIn-OP";
    // Models sharing a display name may have different degrees of freedom.
    const id = files ? "urdf:" + JSON.stringify([name, joints]) : "darwin";
    return {
      id,
      name,
      joints,
      anchors,
      root,
      setPose(q) {
        anchors.forEach((j, i) => j.setJointValue(q[i]));
      },
    };
  } finally {
    local?.clear();
  }
}
