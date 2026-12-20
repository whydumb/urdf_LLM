import * as THREE from "three";

import {
  loadSceneFromURL,
  getPosition,
  getQuaternion,
  toMujocoPos,
  standardNormal,
  stageMjcfSceneToVfs,
  removeAllMujocoRoots,
} from "./mujocoUtils.js";
import { DragStateManager } from "./utils/DragStateManager.js";
import { JointDragManager } from "./utils/JointDragManager.js";
import { OrbitControls } from "three/addons/controls/OrbitControls.js";
import { TextOpController } from "./textopController.js?v=dance-motion-20260513";
import { DarwinWalk, ZmpWalk } from "./walkEngine.js?v=motion2";
import { MotionPlayer } from "./motionPlayer.js?v=motion2";

import load_mujoco from "./wasm/mujoco_wasm.js";

const mujoco = await load_mujoco();

mujoco.FS.mkdir("/working");
mujoco.FS.mount(mujoco.MEMFS, { root: "." }, "/working");

// =========================================================
// Joint type constants
// =========================================================
const MJJNT_FREE = 0;
const MJJNT_BALL = 1;
const MJJNT_SLIDE = 2;
const MJJNT_HINGE = 3;

// =========================================================
// Robust WASM/Embind access helpers
// =========================================================
const _utf8 = new TextDecoder("utf-8");

function isPtrNumber(x) {
  return typeof x === "number" && Number.isFinite(x);
}

function getI32(fieldOrPtr, index, mujocoInstance) {
  if (isPtrNumber(fieldOrPtr)) {
    return mujocoInstance.HEAP32[(fieldOrPtr >> 2) + index];
  }
  return fieldOrPtr[index];
}

function getNum(fieldOrPtr, index, mujocoInstance) {
  if (isPtrNumber(fieldOrPtr)) {
    return mujocoInstance.HEAPF64[(fieldOrPtr >> 3) + index];
  }
  return fieldOrPtr[index];
}

function readCStringFromHeapU8(HEAPU8, ptr) {
  let end = ptr;
  while (HEAPU8[end] !== 0) end++;
  return _utf8.decode(HEAPU8.subarray(ptr, end));
}

function readCStringFromU8Array(u8, start) {
  let end = start;
  while (end < u8.length && u8[end] !== 0) end++;
  return _utf8.decode(u8.subarray(start, end));
}

function getJointNameRobust(model, mujocoInstance, jointId) {
  const offset = getI32(model.name_jntadr, jointId, mujocoInstance);
  if (isPtrNumber(model.names)) {
    return readCStringFromHeapU8(mujocoInstance.HEAPU8, model.names + offset);
  }
  return readCStringFromU8Array(model.names, offset);
}

function getBodyNameRobust(model, mujocoInstance, bodyId) {
  const offset = getI32(model.name_bodyadr, bodyId, mujocoInstance);
  if (isPtrNumber(model.names)) {
    return readCStringFromHeapU8(mujocoInstance.HEAPU8, model.names + offset);
  }
  return readCStringFromU8Array(model.names, offset);
}

function getNjntRobust(model) {
  return typeof model.njnt === "function" ? model.njnt() : model.njnt;
}

function getNbodyRobust(model) {
  return typeof model.nbody === "function" ? model.nbody() : model.nbody;
}

function getNlightRobust(model) {
  return typeof model.nlight === "function" ? model.nlight() : model.nlight;
}

function getNkeyRobust(model) {
  return typeof model.nkey === "function" ? model.nkey() : model.nkey;
}

function getNqRobust(model) {
  return typeof model.nq === "function" ? model.nq() : model.nq;
}

function getNvRobust(model) {
  return typeof model.nv === "function" ? model.nv() : model.nv;
}

function getNuRobust(model) {
  return typeof model.nu === "function" ? model.nu() : model.nu;
}

// =========================================================
// Simple reset — just resetData + forward
// =========================================================
function resetSimulation(simulation) {
  simulation.resetData();
  if (simulation.qvel) {
    for (let i = 0; i < simulation.qvel.length; i++) {
      simulation.qvel[i] = 0;
    }
  }
  simulation.forward();
}

// =========================================================
// Joint Class
// =========================================================
class Joint {
  constructor(simulation, model, jointId, mujocoInstance) {
    this.simulation = simulation;
    this.model = model;
    this.mj = mujocoInstance;
    this.id = jointId;

    this.type = getI32(model.jnt_type, jointId, this.mj);
    this.qposAddr = getI32(model.jnt_qposadr, jointId, this.mj);
    this.dofAddr = getI32(model.jnt_dofadr, jointId, this.mj);

    this.min = getNum(model.jnt_range, 2 * jointId, this.mj);
    this.max = getNum(model.jnt_range, 2 * jointId + 1, this.mj);

    this.name = "";
    try {
      this.name = getJointNameRobust(model, mujocoInstance, jointId);
    } catch {
      this.name = `joint_${jointId}`;
    }

    if (this.min === 0 && this.max === 0) {
      this.min = -3.14;
      this.max = 3.14;
    }
  }

  get value() {
    return this.simulation.qpos[this.qposAddr];
  }

  set value(val) {
    this.simulation.qpos[this.qposAddr] = val;
  }
}

// =========================================================
// Torso body finder
// =========================================================
function findTorsoBodyId(model, mujocoInstance) {
  const nbody = getNbodyRobust(model);
  const hints = ["torso", "trunk", "body", "chest", "pelvis", "base_link"];

  for (let i = 1; i < nbody; i++) {
    let name = "";
    try {
      name = getBodyNameRobust(model, mujocoInstance, i);
    } catch {
      continue;
    }
    const n = name.toLowerCase();
    for (const h of hints) {
      if (n === h) return i;
    }
  }

  for (let i = 1; i < nbody; i++) {
    let name = "";
    try {
      name = getBodyNameRobust(model, mujocoInstance, i);
    } catch {
      continue;
    }
    const n = name.toLowerCase();
    for (const h of hints) {
      if (n.includes(h)) return i;
    }
  }

  if (nbody > 1) return 1;
  return -1;
}

// =========================================================
// Main Viewer
// =========================================================
export class Mujoco {
  constructor() {
    this.mujoco = mujoco;
    this.model = null;
    this.state = null;
    this.simulation = null;

    this.torsoBodyId = -1;

    this.sensorConfig = {
      enabled: [],
    };

    // RL environment state
    this.rl = {
      enabled: false,
      jointOrder: [],
      qposAdr: [],
      dofAdr: [],
      substeps: 4,
      kp: 60,
      kd: 4,
      obsLayout: "ROOT+Q+QD+PHASE",
      withFeet: false,
      foot: {
        leftBodyHint: "l_foot",
        rightBodyHint: "r_foot",
        leftBodyId: -1,
        rightBodyId: -1,
        contactZ: 0.03,
        contactVz: 0.5,
      },
    };

    // PD drive state
    this.pdDrive = {
      enabled: false,
      kp: 100,
      kd: 8,
      targets: {},
      gains: {},     // optional per-joint [kp, kd]
      tauMax: null,  // optional torque limit (N m), e.g. MX-28 stall torque
    };
    // Darwin walking engine (walkEngine.js), stepped every 8 ms of sim time.
    this.walk = null;
    this.walkActive = false;
    this._walkAccMs = 0;
    this.textop = new TextOpController(this);

    this.params = {
      scene: null,
      paused: true,
      help: false,
      ctrlnoiserate: 0.0,
      ctrlnoisestd: 0.0,
      keyframeNumber: 0,
    };
    this.mujoco_time = 0.0;
    this.bodies = {};
    this.lights = [];
    this.tmpVec = new THREE.Vector3();
    this.tmpQuat = new THREE.Quaternion();

    this.jointMap = {};
    this.lastSync = 0;
    this.lastFrameTime = 0;

    this.container = document.createElement("div");
    document.body.appendChild(this.container);

    this.scene = new THREE.Scene();
    this.scene.name = "scene";

    this.camera = new THREE.PerspectiveCamera(
      45,
      window.innerWidth / window.innerHeight,
      0.001,
      100
    );
    this.camera.name = "PerspectiveCamera";
    this.camera.position.set(2.0, 1.7, 1.7);
    this.scene.add(this.camera);

    this.theme = {
      sceneBg: "#fef4da",
      floor: "#fcf4dc",
      ambient: "#fcf4dc",
      hemi: "#fcf4dc",
    };
    this.scene.background = new THREE.Color(this.theme.sceneBg);

    this._createFillLights();

    this.renderer = new THREE.WebGLRenderer({
      antialias: true,
      powerPreference: "default",
    });

    const MAX_PIXEL_RATIO = 1.5;
    this.renderer.setPixelRatio(
      Math.min(MAX_PIXEL_RATIO, window.devicePixelRatio)
    );
    this.renderer.setSize(window.innerWidth, window.innerHeight);
    this.renderer.shadowMap.enabled = true;
    this.renderer.shadowMap.type = THREE.PCFSoftShadowMap;
    this.renderer.setAnimationLoop(this.render.bind(this));
    this.container.appendChild(this.renderer.domElement);

    this.controls = new OrbitControls(this.camera, this.renderer.domElement);
    this.controls.target.set(0, 0.7, 0);
    this.controls.panSpeed = 2;
    this.controls.zoomSpeed = 1;
    this.controls.enableDamping = true;
    this.controls.dampingFactor = 0.1;
    this.controls.screenSpacePanning = true;
    this.controls.update();

    window.addEventListener("resize", this.onWindowResize.bind(this));

    this.dragStateManager = new DragStateManager(
      this.scene,
      this.renderer,
      this.camera,
      this.container.parentElement,
      this.controls
    );

    this.jointDragManager = new JointDragManager(
      this.scene,
      this.renderer,
      this.camera,
      this.container.parentElement,
      this.controls,
      null
    );

    this.jointDragManager.enable();
    this.dragStateManager.disable();

    this.hoverRaycaster = new THREE.Raycaster();
    this.hoveredBody = null;
    this.mousePos = new THREE.Vector2();
    this.originalMaterials = new Map();
    this.highlightColor = new THREE.Color(0xfbe651);

    this.renderer.domElement.addEventListener(
      "mousemove",
      this.onMouseMove.bind(this)
    );
    this.renderer.domElement.addEventListener(
      "mouseleave",
      this.onMouseLeave.bind(this)
    );

    this.pickMode = false;
    this.renderer.domElement.addEventListener("pointerdown", this._onPickPointerDown.bind(this));
    this.renderer.domElement.addEventListener("pointerup", this._onPickPointerUp.bind(this));
  }

  // =========================
  // RL helpers
  // =========================
  _rlRebuildIndex() {
    const order = this.rl.jointOrder || [];
    this.rl.qposAdr = new Array(order.length);
    this.rl.dofAdr = new Array(order.length);

    for (let i = 0; i < order.length; i++) {
      const name = order[i];
      const j = this.jointMap?.[name];
      if (!j) {
        this.rl.qposAdr[i] = -1;
        this.rl.dofAdr[i] = -1;
        continue;
      }
      this.rl.qposAdr[i] = j.qposAddr;
      this.rl.dofAdr[i] = j.dofAddr;
    }
  }

  _findBodyIdByHint(hint) {
    if (!this.model) return -1;
    const nbody = getNbodyRobust(this.model);
    const h = String(hint ?? "").toLowerCase();

    let best = -1;
    for (let i = 0; i < nbody; i++) {
      let name = "";
      try {
        name = getBodyNameRobust(this.model, this.mujoco, i);
      } catch {
        /* */
      }
      const n = name.toLowerCase();
      if (!n) continue;
      if (n === h) return i;
      if (best < 0 && n.includes(h)) best = i;
    }
    return best;
  }

  _rlResolveFeetBodies() {
    if (!this.rl.withFeet || !this.model) return;

    const L = this._findBodyIdByHint(this.rl.foot.leftBodyHint);
    const R = this._findBodyIdByHint(this.rl.foot.rightBodyHint);

    this.rl.foot.leftBodyId = L;
    this.rl.foot.rightBodyId = R;

    console.log("[RL] Feet resolved:", {
      leftHint: this.rl.foot.leftBodyHint,
      leftBodyId: L,
      rightHint: this.rl.foot.rightBodyHint,
      rightBodyId: R,
    });

    if (L < 0 || R < 0) {
      console.warn("[RL] Foot bodyId resolve failed.");
    }
  }

  _rlGetBodyLinVelWorld(bodyId) {
    const sim = this.simulation;
    if (!sim || bodyId < 0) return [0, 0, 0];

    if (sim.cvel && sim.cvel.length >= bodyId * 6 + 6) {
      const base = bodyId * 6;
      return [sim.cvel[base + 3], sim.cvel[base + 4], sim.cvel[base + 5]];
    }

    if (sim.xvelp && sim.xvelp.length >= bodyId * 3 + 3) {
      const base = bodyId * 3;
      return [
        sim.xvelp[base + 0],
        sim.xvelp[base + 1],
        sim.xvelp[base + 2],
      ];
    }

    return [0, 0, 0];
  }

  _rlEstimateFootContact(bodyId) {
    const sim = this.simulation;
    if (!sim || bodyId < 0) return 0;

    if (!sim.xpos || sim.xpos.length < bodyId * 3 + 3) return 0;
    const z = sim.xpos[bodyId * 3 + 2];
    const [, , vz] = this._rlGetBodyLinVelWorld(bodyId);

    const nearGround = z < this.rl.foot.contactZ;
    const slowVert = Math.abs(vz) < this.rl.foot.contactVz;

    return nearGround && slowVert ? 1 : 0;
  }

  _debugListBodiesContains(substr = "foot") {
    if (!this.model) {
      console.log("[DEBUG] no model loaded");
      return;
    }
    const nbody = getNbodyRobust(this.model);
    const s = substr.toLowerCase();
    console.log("[DEBUG] bodies containing:", s);
    for (let i = 0; i < nbody; i++) {
      let name = "";
      try {
        name = getBodyNameRobust(this.model, this.mujoco, i);
      } catch {
        /* */
      }
      if (name.toLowerCase().includes(s))
        console.log("  ", i, name);
    }
  }

  _rlBuildObs(phase = 0) {
    const n = this.rl.jointOrder.length;
    const extraFeet = this.rl.withFeet ? 2 + 4 : 0;
    const obs = new Float32Array(3 + 4 + 3 + 3 + n + n + 1 + extraFeet);
    let s = 0;

    const qpos = this.simulation.qpos;
    const qvel = this.simulation.qvel;

    obs[s++] = qpos[0];
    obs[s++] = qpos[1];
    obs[s++] = qpos[2];
    obs[s++] = qpos[3];
    obs[s++] = qpos[4];
    obs[s++] = qpos[5];
    obs[s++] = qpos[6];
    obs[s++] = qvel[0];
    obs[s++] = qvel[1];
    obs[s++] = qvel[2];
    obs[s++] = qvel[3];
    obs[s++] = qvel[4];
    obs[s++] = qvel[5];

    for (let i = 0; i < n; i++) {
      const qa = this.rl.qposAdr[i];
      obs[s + i] = qa >= 0 ? this.simulation.qpos[qa] : 0;
    }
    s += n;

    for (let i = 0; i < n; i++) {
      const da = this.rl.dofAdr[i];
      obs[s + i] = da >= 0 ? this.simulation.qvel[da] : 0;
    }
    s += n;

    obs[s++] = phase ?? 0;

    if (this.rl.withFeet) {
      const L = this.rl.foot.leftBodyId;
      const R = this.rl.foot.rightBodyId;
      obs[s++] = this._rlEstimateFootContact(L);
      obs[s++] = this._rlEstimateFootContact(R);
      const [vLx, vLy] = this._rlGetBodyLinVelWorld(L);
      const [vRx, vRy] = this._rlGetBodyLinVelWorld(R);
      obs[s++] = vLx;
      obs[s++] = vLy;
      obs[s++] = vRx;
      obs[s++] = vRy;
    }

    return obs;
  }

  _rlResetToReference(qRef, qdRef) {
    this.simulation.resetData();
    const n = this.rl.jointOrder.length;
    for (let i = 0; i < n; i++) {
      const qa = this.rl.qposAdr[i];
      const da = this.rl.dofAdr[i];
      if (qa >= 0) this.simulation.qpos[qa] = qRef[i] ?? 0;
      if (da >= 0) this.simulation.qvel[da] = qdRef ? qdRef[i] ?? 0 : 0;
    }
    this.simulation.forward();
  }

  _rlApplyPD(qTarget) {
    const n = this.rl.jointOrder.length;
    const kp = this.rl.kp;
    const kd = this.rl.kd;

    for (let i = 0; i < this.simulation.qfrc_applied.length; i++) {
      this.simulation.qfrc_applied[i] = 0.0;
    }

    for (let i = 0; i < n; i++) {
      const qa = this.rl.qposAdr[i];
      const da = this.rl.dofAdr[i];
      if (qa < 0 || da < 0) continue;
      const q = this.simulation.qpos[qa];
      const qd = this.simulation.qvel[da];
      const qt = qTarget[i];
      const tau = kp * (qt - q) - kd * qd;
      this.simulation.qfrc_applied[da] += tau;
    }
  }

  // =========================================================
  // Torso state extraction
  // =========================================================
  _getTorsoState() {
    if (!this.simulation || this.torsoBodyId < 0) return null;

    const bid = this.torsoBodyId;
    const xpos = this.simulation.xpos;
    const xquat = this.simulation.xquat;

    if (!xpos || xpos.length < bid * 3 + 3) return null;
    if (!xquat || xquat.length < bid * 4 + 4) return null;

    const x = xpos[bid * 3 + 0];
    const y = xpos[bid * 3 + 1];
    const height = xpos[bid * 3 + 2];

    const qw = xquat[bid * 4 + 0];
    const qx = xquat[bid * 4 + 1];
    const qy = xquat[bid * 4 + 2];
    const qz = xquat[bid * 4 + 3];

    const sinr_cosp = 2 * (qw * qx + qy * qz);
    const cosr_cosp = 1 - 2 * (qx * qx + qy * qy);
    const roll = Math.atan2(sinr_cosp, cosr_cosp);

    const sinp = 2 * (qw * qy - qz * qx);
    const pitch =
      Math.abs(sinp) >= 1
        ? Math.sign(sinp) * (Math.PI / 2)
        : Math.asin(sinp);

    return { height, pitch, roll, x, y };
  }

  // =========================================================
  // Extra sensors builder
  // =========================================================
  _buildExtraSensors() {
    const enabled = this.sensorConfig.enabled;
    if (!enabled || enabled.length === 0) return {};
    if (!this.simulation || !this.model) return {};

    const result = {};

    for (const sensor of enabled) {
      switch (sensor) {
        case "foot_contact": {
          const lId = this._findBodyIdByHint("l_foot");
          const rId = this._findBodyIdByHint("r_foot");
          const lFoot = lId >= 0 ? lId : this._findBodyIdByHint("l_ank");
          const rFoot = rId >= 0 ? rId : this._findBodyIdByHint("r_ank");

          const contacts = {};

          if (lFoot >= 0) {
            const z = this.simulation.xpos[lFoot * 3 + 2];
            const [, , vz] = this._rlGetBodyLinVelWorld(lFoot);
            const contact = z < 0.04 && Math.abs(vz) < 0.5;
            contacts["l_foot"] = {
              contact,
              z: z,
              vz: vz,
              estimatedForce: contact
                ? Math.max(0, (0.04 - z) * 5000)
                : 0,
            };
          }

          if (rFoot >= 0) {
            const z = this.simulation.xpos[rFoot * 3 + 2];
            const [, , vz] = this._rlGetBodyLinVelWorld(rFoot);
            const contact = z < 0.04 && Math.abs(vz) < 0.5;
            contacts["r_foot"] = {
              contact,
              z: z,
              vz: vz,
              estimatedForce: contact
                ? Math.max(0, (0.04 - z) * 5000)
                : 0,
            };
          }

          result.foot_contact = { contacts };
          break;
        }

        case "joint_torque": {
          const torques = {};
          if (this.simulation.qfrc_applied) {
            for (const [name, joint] of Object.entries(this.jointMap)) {
              if (
                joint.dofAddr >= 0 &&
                joint.dofAddr < this.simulation.qfrc_applied.length
              ) {
                torques[name] = this.simulation.qfrc_applied[joint.dofAddr];
              }
            }
          }
          result.joint_torque = torques;
          break;
        }

        case "center_of_mass": {
          if (
            this.simulation.subtree_com &&
            this.simulation.subtree_com.length >= 3
          ) {
            result.center_of_mass = {
              x: this.simulation.subtree_com[0],
              y: this.simulation.subtree_com[1],
              z: this.simulation.subtree_com[2],
            };
          } else if (this.torsoBodyId >= 0) {
            const bid = this.torsoBodyId;
            result.center_of_mass = {
              x: this.simulation.xpos[bid * 3 + 0],
              y: this.simulation.xpos[bid * 3 + 1],
              z: this.simulation.xpos[bid * 3 + 2],
            };
          }
          break;
        }

        case "velocity": {
          const qvel = this.simulation.qvel;
          if (qvel && qvel.length >= 6) {
            result.velocity = {
              linear: { x: qvel[0], y: qvel[1], z: qvel[2] },
              angular: { x: qvel[3], y: qvel[4], z: qvel[5] },
            };
          }
          break;
        }

        case "energy": {
          let power = 0;
          if (this.simulation.qfrc_applied && this.simulation.qvel) {
            const nv = Math.min(
              this.simulation.qfrc_applied.length,
              this.simulation.qvel.length
            );
            for (let i = 0; i < nv; i++) {
              power += Math.abs(
                this.simulation.qfrc_applied[i] * this.simulation.qvel[i]
              );
            }
          }
          if (!this._cumulativeEnergy) this._cumulativeEnergy = 0;
          const timestep = this.model.getOptions
            ? this.model.getOptions().timestep
            : 0.002;
          this._cumulativeEnergy += power * timestep;

          result.energy = {
            instantPower: power,
            cumulativeEnergy: this._cumulativeEnergy,
          };
          break;
        }

        case "momentum": {
          const qvel = this.simulation.qvel;
          if (qvel && qvel.length >= 3) {
            let totalMass = 0;
            if (this.model.body_mass) {
              const nbody = getNbodyRobust(this.model);
              for (let i = 0; i < nbody; i++) {
                totalMass += this.model.body_mass[i] ?? 0;
              }
            }
            if (totalMass <= 0) totalMass = 4.0;

            result.momentum = {
              linear: {
                x: qvel[0] * totalMass,
                y: qvel[1] * totalMass,
                z: qvel[2] * totalMass,
              },
            };
          }
          break;
        }

        case "joint_positions_all": {
          const positions = {};
          for (const [name, joint] of Object.entries(this.jointMap)) {
            positions[name] = joint.value;
          }
          result.joint_positions_all = positions;
          break;
        }

        case "body_positions": {
          const bodies = {};
          const nbody = getNbodyRobust(this.model);
          for (let i = 0; i < nbody; i++) {
            let name = "";
            try {
              name = getBodyNameRobust(this.model, this.mujoco, i);
            } catch {
              continue;
            }
            if (!name) continue;
            if (
              this.simulation.xpos &&
              this.simulation.xpos.length >= i * 3 + 3
            ) {
              bodies[name] = {
                x: this.simulation.xpos[i * 3 + 0],
                y: this.simulation.xpos[i * 3 + 1],
                z: this.simulation.xpos[i * 3 + 2],
              };
            }
          }
          result.body_positions = bodies;
          break;
        }

        case "ground_reaction": {
          const lFoot = this._findBodyIdByHint("l_foot");
          const rFoot = this._findBodyIdByHint("r_foot");
          const forces = {};

          for (const [label, bid] of [
            ["l_foot", lFoot],
            ["r_foot", rFoot],
          ]) {
            if (bid >= 0 && this.simulation.xpos) {
              const z = this.simulation.xpos[bid * 3 + 2];
              const penetration = Math.max(0, 0.02 - z);
              forces[label] = {
                estimatedNormalForce: penetration * 10000,
                z: z,
              };
            }
          }

          result.ground_reaction = forces;
          break;
        }

        case "stability": {
          const torso = this._getTorsoState();
          if (torso) {
            const tilt = Math.sqrt(
              torso.pitch * torso.pitch + torso.roll * torso.roll
            );

            const lFoot = this._findBodyIdByHint("l_foot");
            const rFoot = this._findBodyIdByHint("r_foot");
            let supportArea = 0;
            let comInSupport = false;

            if (
              lFoot >= 0 &&
              rFoot >= 0 &&
              this.simulation.xpos
            ) {
              const lx = this.simulation.xpos[lFoot * 3 + 0];
              const ly = this.simulation.xpos[lFoot * 3 + 1];
              const rx = this.simulation.xpos[rFoot * 3 + 0];
              const ry = this.simulation.xpos[rFoot * 3 + 1];
              const dx = rx - lx;
              const dy = ry - ly;
              const footDist = Math.sqrt(dx * dx + dy * dy);
              supportArea = footDist * 0.1;

              const midX = (lx + rx) / 2;
              const midY = (ly + ry) / 2;
              const distFromMid = Math.sqrt(
                (torso.x - midX) ** 2 + (torso.y - midY) ** 2
              );
              comInSupport = distFromMid < footDist * 0.6;
            }

            result.stability = {
              tilt,
              supportPolygonArea: supportArea,
              comInsideSupport: comInSupport,
              torsoHeight: torso.height,
            };
          }
          break;
        }

        default:
          break;
      }
    }

    return result;
  }

  // =========================================================
  // Full state snapshot (for GET_STATE RPC)
  // =========================================================
  _getFullState() {
    const jointData = {};
    for (const [name, joint] of Object.entries(this.jointMap)) {
      jointData[name] = {
        id: joint.id,
        val: joint.value,
        min: joint.min,
        max: joint.max,
        vel:
          joint.dofAddr >= 0 && this.simulation.qvel
            ? this.simulation.qvel[joint.dofAddr]
            : 0,
      };
    }

    return {
      joints: jointData,
      torso: this._getTorsoState(),
      time: this.simulation ? this.simulation.time : 0,
      extraSensors: this._buildExtraSensors(),
    };
  }

  // =========================================================
  // Lights
  // =========================================================
  _createFillLights() {
    if (this.ambientLight) this.scene.remove(this.ambientLight);
    if (this.hemiLight) this.scene.remove(this.hemiLight);

    this.ambientLight = new THREE.AmbientLight(
      new THREE.Color(this.theme.ambient),
      0.2
    );
    this.ambientLight.name = "AmbientLight";
    this.scene.add(this.ambientLight);

    this.hemiLight = new THREE.HemisphereLight(
      new THREE.Color(this.theme.hemi),
      new THREE.Color(this.theme.hemi),
      0.1
    );
    this.hemiLight.position.set(0, 1, 0);
    this.hemiLight.name = "HemisphereLight";
    this.scene.add(this.hemiLight);
  }

  // =========================================================
  // Mouse / highlight
  // =========================================================
  // =========================================================
  // Agent console: picking, markers, extra camera views
  // MuJoCo (x, y, z) <-> three (x, z, -y)
  // =========================================================
  _mj2three(p) {
    return new THREE.Vector3(p[0], p[2], -p[1]);
  }

  _onPickPointerDown(event) {
    this._pickDown = { x: event.clientX, y: event.clientY };
  }

  _onPickPointerUp(event) {
    if (!this.pickMode || !this._pickDown) return;
    const dx = event.clientX - this._pickDown.x;
    const dy = event.clientY - this._pickDown.y;
    this._pickDown = null;
    if (dx * dx + dy * dy > 25) return; // a drag that orbits the camera, not a click
    const rect = this.renderer.domElement.getBoundingClientRect();
    const ndc = new THREE.Vector2(
      ((event.clientX - rect.left) / rect.width) * 2 - 1,
      -((event.clientY - rect.top) / rect.height) * 2 + 1
    );
    const ray = new THREE.Raycaster();
    ray.setFromCamera(ndc, this.camera);
    const hits = ray.intersectObjects(this.scene.children, true);
    const hit = hits.find((h) => h.object.visible && !h.object.userData?.agentMarker);
    const msg = {
      type: "SCENE_PICK",
      u: (event.clientX - rect.left) / rect.width,
      v: (event.clientY - rect.top) / rect.height,
      hit: false,
    };
    if (hit) {
      const p = hit.point;
      msg.hit = true;
      msg.point = [p.x, -p.z, p.y];
      const bid = hit.object.bodyID;
      msg.body = bid !== undefined && this.bodies[bid] ? this.bodies[bid].name || "world" : "world";
    }
    window.parent.postMessage(msg, "*");
  }

  _setMarkers(markers) {
    if (!this._markerGroup) {
      this._markerGroup = new THREE.Group();
      this._markerGroup.name = "AgentMarkers";
      this.scene.add(this._markerGroup);
    }
    const g = this._markerGroup;
    while (g.children.length) {
      const c = g.children.pop();
      c.geometry?.dispose();
      c.material?.dispose();
    }
    for (const m of markers) {
      if (!Array.isArray(m.pos) || m.pos.length !== 3) continue;
      const mesh = new THREE.Mesh(
        new THREE.SphereGeometry(m.radius ?? 0.012, 16, 12),
        new THREE.MeshBasicMaterial({
          color: new THREE.Color(m.color ?? "#ff3b30"),
          transparent: true,
          opacity: m.opacity ?? 0.85,
          depthTest: m.depthTest ?? false,
        })
      );
      mesh.renderOrder = 999;
      mesh.userData.agentMarker = true;
      mesh.raycast = () => {};
      mesh.position.copy(this._mj2three(m.pos));
      g.add(mesh);
    }
  }

  _renderView(v) {
    // Render into the bottom-left corner of the main canvas and copy it out in
    // the same task (the drawing buffer is still intact), so tone mapping and
    // colour output match the main view. The next animation frame redraws it.
    const gl = this.renderer.domElement;
    const w = Math.max(64, Math.min(gl.width, v.width | 0 || 320));
    const h = Math.max(64, Math.min(gl.height, v.height | 0 || 240));
    if (!this._viewCanvas || this._viewCanvas.width !== w || this._viewCanvas.height !== h) {
      this._viewCanvas = document.createElement("canvas");
      this._viewCanvas.width = w;
      this._viewCanvas.height = h;
    }
    const cam = new THREE.PerspectiveCamera(v.fov ?? 40, w / h, 0.01, 50);
    if (Array.isArray(v.up)) cam.up.copy(this._mj2three(v.up));
    cam.position.copy(this._mj2three(v.position));
    cam.lookAt(this._mj2three(v.target));
    cam.updateMatrixWorld();

    const dpr = this.renderer.getPixelRatio();
    const size = this.renderer.getSize(new THREE.Vector2());
    this.renderer.setScissorTest(true);
    this.renderer.setViewport(0, 0, w / dpr, h / dpr);
    this.renderer.setScissor(0, 0, w / dpr, h / dpr);
    this.renderer.render(this.scene, cam);
    this._viewCanvas.getContext("2d").drawImage(gl, 0, gl.height - h, w, h, 0, 0, w, h);
    this.renderer.setScissorTest(false);
    this.renderer.setViewport(0, 0, size.x, size.y);
    return this._viewCanvas.toDataURL("image/jpeg", 0.8);
  }

  onMouseMove(event) {
    const rect = this.renderer.domElement.getBoundingClientRect();
    this.mousePos.x =
      ((event.clientX - rect.left) / rect.width) * 2 - 1;
    this.mousePos.y =
      -((event.clientY - rect.top) / rect.height) * 2 + 1;

    this.hoverRaycaster.setFromCamera(this.mousePos, this.camera);
    const intersects = this.hoverRaycaster.intersectObjects(
      this.scene.children,
      true
    );

    let newHoveredBody = null;
    for (let i = 0; i < intersects.length; i++) {
      let obj = intersects[i].object;
      if (obj.bodyID !== undefined && obj.bodyID > 0) {
        const bodyGroup = this.bodies[obj.bodyID];
        if (bodyGroup && bodyGroup.name) {
          newHoveredBody = bodyGroup;
          break;
        }
      }
    }

    if (newHoveredBody !== this.hoveredBody) {
      if (this.hoveredBody) {
        this.removeBodyHighlight(this.hoveredBody);
        window.parent.postMessage(
          { type: "BODY_MOUSEOUT", bodyName: this.hoveredBody.name },
          "*"
        );
      }
      this.hoveredBody = newHoveredBody;
      if (this.hoveredBody) {
        this.applyBodyHighlight(this.hoveredBody);
        window.parent.postMessage(
          { type: "BODY_MOUSEOVER", bodyName: this.hoveredBody.name },
          "*"
        );
      }
    }
  }

  applyBodyHighlight(bodyGroup) {
    bodyGroup.traverse((child) => {
      if (child.isMesh && child.material) {
        if (!child.material.emissive) return;
        if (!this.originalMaterials.has(child.uuid)) {
          this.originalMaterials.set(child.uuid, {
            emissive: child.material.emissive.clone(),
            emissiveIntensity: child.material.emissiveIntensity || 0,
          });
        }
        child.material.emissive.copy(this.highlightColor);
        child.material.emissiveIntensity = 0.3;
      }
    });
  }

  removeBodyHighlight(bodyGroup) {
    bodyGroup.traverse((child) => {
      if (
        child.isMesh &&
        child.material &&
        child.material.emissive &&
        this.originalMaterials.has(child.uuid)
      ) {
        const original = this.originalMaterials.get(child.uuid);
        child.material.emissive.copy(original.emissive);
        child.material.emissiveIntensity = original.emissiveIntensity;
        this.originalMaterials.delete(child.uuid);
      }
    });
  }

  onMouseLeave() {
    if (this.hoveredBody) {
      this.removeBodyHighlight(this.hoveredBody);
      window.parent.postMessage(
        { type: "BODY_MOUSEOUT", bodyName: this.hoveredBody.name },
        "*"
      );
      this.hoveredBody = null;
    }
  }

  updateDragMode() {
    if (this.rl.enabled) {
      this.dragStateManager.disable();
      this.jointDragManager.disable();
      return;
    }
    if (this.params["paused"]) {
      this.dragStateManager.disable();
      this.jointDragManager.enable();
    } else {
      this.jointDragManager.disable();
      this.dragStateManager.enable();
    }
  }

  onWindowResize() {
    this.camera.aspect = window.innerWidth / window.innerHeight;
    this.camera.updateProjectionMatrix();
    this.renderer.setSize(window.innerWidth, window.innerHeight);
    const MAX_PIXEL_RATIO = 1.5;
    this.renderer.setPixelRatio(
      Math.min(MAX_PIXEL_RATIO, window.devicePixelRatio)
    );
  }

  syncToReact(timeMS) {
    if (!this.jointMap || Object.keys(this.jointMap).length === 0) return;

    const jointData = {};
    for (const [name, joint] of Object.entries(this.jointMap)) {
      jointData[name] = {
        id: joint.id,
        val: joint.value,
        min: joint.min,
        max: joint.max,
        vel:
          joint.dofAddr >= 0 && this.simulation?.qvel
            ? this.simulation.qvel[joint.dofAddr]
            : 0,
      };
    }

    const delta = timeMS - (this.lastFrameTime || timeMS - 16);
    const fps = delta > 0 ? Math.round(1000 / delta) : 60;

    const torso = this._getTorsoState();
    const extraSensors = this._buildExtraSensors();

    window.parent.postMessage(
      {
        type: "SYNC_STATE",
        payload: {
          joints: jointData,
          time: this.simulation ? this.simulation.time : 0,
          fps: fps,
          torso: torso,
          extraSensors: extraSensors,
        },
      },
      "*"
    );
    this.lastFrameTime = timeMS;
  }

  render(timeMS) {
    if (!this.model || !this.simulation) {
      this.controls.update();
      this.renderer.render(this.scene, this.camera);
      return;
    }
    this.controls.update();

    if (timeMS - this.lastSync > 100) {
      this.syncToReact(timeMS);
      this.lastSync = timeMS;
    }

    if (!this.rl.enabled) {
      if (this.textop?.enabled) {
        this.textop.tickPolicy(timeMS);
      }

      if (!this.params["paused"]) {
        let timestep = this.model.getOptions().timestep;
        if (timeMS - this.mujoco_time > 35.0) {
          this.mujoco_time = this.textop?.enabled
            ? timeMS - timestep * 1000.0
            : timeMS;
        }
        while (this.mujoco_time < timeMS) {
          if (this.params["ctrlnoisestd"] > 0.0) {
            let rate = Math.exp(
              -timestep /
                Math.max(1e-10, this.params["ctrlnoiserate"])
            );
            let scale =
              this.params["ctrlnoisestd"] *
              Math.sqrt(1 - rate * rate);
            let currentCtrl = this.simulation.ctrl;
            for (let i = 0; i < currentCtrl.length; i++) {
              currentCtrl[i] =
                rate * currentCtrl[i] + scale * standardNormal();
              this.params["Actuator " + i] = currentCtrl[i];
            }
          }

          for (
            let i = 0;
            i < this.simulation.qfrc_applied.length;
            i++
          ) {
            this.simulation.qfrc_applied[i] = 0.0;
          }

          let dragged = this.dragStateManager.physicsObject;
          if (dragged && dragged.bodyID) {
            const nbody = getNbodyRobust(this.model);
            for (let b = 0; b < nbody; b++) {
              if (this.bodies[b]) {
                getPosition(
                  this.simulation.xpos,
                  b,
                  this.bodies[b].position
                );
                getQuaternion(
                  this.simulation.xquat,
                  b,
                  this.bodies[b].quaternion
                );
                this.bodies[b].updateWorldMatrix();
              }
            }

            let bodyID = dragged.bodyID;
            this.dragStateManager.update();
            let force = toMujocoPos(
              this.dragStateManager.currentWorld
                .clone()
                .sub(this.dragStateManager.worldHit)
                .multiplyScalar(
                  this.model.body_mass[bodyID] * 250
                )
            );
            let point = toMujocoPos(
              this.dragStateManager.worldHit.clone()
            );
            this.simulation.applyForce(
              force.x,
              force.y,
              force.z,
              0,
              0,
              0,
              point.x,
              point.y,
              point.z,
              bodyID
            );
          }

          // Retargeted motion (dance, gesture...): legs by IK with balance feedback.
          if (this.motionActive && this.motion && this.pdDrive?.enabled) {
            this._walkAccMs += timestep * 1000.0;
            while (this._walkAccMs >= 8) {
              this._walkAccMs -= 8;
              const q = this.simulation.qpos, v = this.simulation.qvel;
              const measured = {};
              for (const j of this.motion.m.joints) { const jm = this.jointMap?.[j]; if (jm && jm.qposAddr >= 0) measured[j] = q[jm.qposAddr]; }
              Object.assign(this.pdDrive.targets, this.motion.process(0.008, { quat: [q[3], q[4], q[5], q[6]], gyro: [v[3], v[4], v[5]] }, measured));
              // blended back to the walking stance: hand the legs back to the walk engine
              if (this.motion.finished && this.motion.end && this.walk) { this.motionActive = false; this.walkActive = true; break; }
            }
          } else if (this.walkActive && this.walk && this.pdDrive?.enabled) {
            this._walkAccMs += timestep * 1000.0;
            while (this._walkAccMs >= 8) {
              this._walkAccMs -= 8;
              // Free-joint angular velocity is in the torso frame: [roll, pitch, yaw] rates.
              const v = this.simulation.qvel;
              const legTargets = this.walk.process([v[3], v[4], v[5]]);
              Object.assign(this.pdDrive.targets, legTargets);
              const base = this.walkArmBase || {};
              const sign = this.walkArmSign || { right: 1, left: -1 };
              if ("r_sho_pitch" in base) this.pdDrive.targets.r_sho_pitch = base.r_sho_pitch + sign.right * this.walk.armSwing.right;
              if ("l_sho_pitch" in base) this.pdDrive.targets.l_sho_pitch = base.l_sho_pitch + sign.left * this.walk.armSwing.left;
            }
          }

          if (this.textop?.enabled) {
            this.textop.applyPD();
          } else if (this.pdDrive?.enabled) {
            const { kp, kd, targets, gains, tauMax } = this.pdDrive;

            for (const [jointName, qTarget] of Object.entries(targets)) {
              const joint = this.jointMap?.[jointName];
              if (!joint) continue;
              const qa = joint.qposAddr;
              const da = joint.dofAddr;
              if (qa < 0 || da < 0) continue;

              const q = this.simulation.qpos[qa];
              const qd = this.simulation.qvel[da];
              let err = qTarget - q;
              while (err > Math.PI) err -= 2 * Math.PI;
              while (err < -Math.PI) err += 2 * Math.PI;
              const g = gains?.[jointName];
              let tau = (g ? g[0] : kp) * err - (g ? g[1] : kd) * qd;
              if (tauMax) tau = Math.max(-tauMax, Math.min(tauMax, tau));
              this.simulation.qfrc_applied[da] += tau;
            }
          }

          this.simulation.step();
          this._simSteps = (this._simSteps || 0) + 1;
          this._simStepDt = timestep;
          this.mujoco_time += timestep * 1000.0;
        }
      } else {
        if (!this.jointDragManager.active) {
          this.simulation.forward();
        }
      }
    } else {
      if (!this.jointDragManager.active) this.simulation.forward();
    }

    const nbody = getNbodyRobust(this.model);
    for (let b = 0; b < nbody; b++) {
      if (this.bodies[b]) {
        getPosition(
          this.simulation.xpos,
          b,
          this.bodies[b].position
        );
        getQuaternion(
          this.simulation.xquat,
          b,
          this.bodies[b].quaternion
        );
        this.bodies[b].updateWorldMatrix();
      }
    }

    const nlight = getNlightRobust(this.model);
    for (let l = 0; l < nlight; l++) {
      if (this.lights[l]) {
        getPosition(
          this.simulation.light_xpos,
          l,
          this.lights[l].position
        );
        getPosition(
          this.simulation.light_xdir,
          l,
          this.tmpVec
        );
        this.lights[l].lookAt(
          this.tmpVec.add(this.lights[l].position)
        );
      }
    }

    this.renderer.render(this.scene, this.camera);
  }
}

let viewer = new Mujoco();
window.parent.postMessage({ type: "IFRAME_READY" }, "*");

// =========================
// RPC reply helpers
// =========================
function rpcReply(type, requestId, payload) {
  window.parent.postMessage({ type, requestId, payload }, "*");
}
function rpcError(requestId, error) {
  window.parent.postMessage(
    { type: "RPC_ERROR", requestId, error: String(error) },
    "*"
  );
}

function isFloat32Array(x) {
  return x && x.constructor && x.constructor.name === "Float32Array";
}

window.addEventListener("message", async (event) => {
  try {
    const msg = event.data || {};
    const { type, requestId, payload } = msg;

    // =========================
    // RL ENV RPC
    // =========================
    if (type === "ENV_CONFIG") {
      if (!requestId) return;
      if (!viewer?.model || !viewer?.simulation)
        throw new Error("ENV_CONFIG: scene not loaded");

      const jointOrder = payload?.jointOrder ?? [];
      viewer.rl.jointOrder = jointOrder;
      viewer.rl.substeps = payload?.substeps ?? viewer.rl.substeps;
      viewer.rl.kp = payload?.kp ?? viewer.rl.kp;
      viewer.rl.kd = payload?.kd ?? viewer.rl.kd;
      viewer.rl.obsLayout =
        payload?.obsLayout ?? "ROOT+Q+QD+PHASE";
      viewer.rl.withFeet = String(viewer.rl.obsLayout).includes(
        "FEET"
      );

      if (payload?.foot) {
        if (payload.foot.leftBodyHint)
          viewer.rl.foot.leftBodyHint = payload.foot.leftBodyHint;
        if (payload.foot.rightBodyHint)
          viewer.rl.foot.rightBodyHint = payload.foot.rightBodyHint;
        if (payload.foot.contactZ != null)
          viewer.rl.foot.contactZ = payload.foot.contactZ;
        if (payload.foot.contactVz != null)
          viewer.rl.foot.contactVz = payload.foot.contactVz;
      }

      viewer.rl.enabled = true;
      viewer.params.paused = true;
      viewer.updateDragMode();
      viewer._rlRebuildIndex();
      viewer._rlResolveFeetBodies();

      rpcReply("ENV_CONFIG_RESULT", requestId, { ok: true });
      return;
    }

    if (type === "ENV_DISABLE") {
      if (!requestId) return;
      viewer.rl.enabled = false;
      viewer.updateDragMode();
      rpcReply("ENV_DISABLE_RESULT", requestId, { ok: true });
      return;
    }

    if (type === "ENV_RESET") {
      if (!requestId) return;
      if (!viewer?.model || !viewer?.simulation)
        throw new Error("ENV_RESET: scene not loaded");
      if (!viewer.rl.enabled)
        throw new Error("ENV_RESET: RL not enabled");

      const qRef = payload?.qRef;
      const qdRef = payload?.qdRef;
      const phase = payload?.phase ?? 0;

      if (!isFloat32Array(qRef))
        throw new Error(
          "ENV_RESET: payload.qRef must be Float32Array"
        );

      viewer._rlResetToReference(qRef, qdRef);
      const obs = viewer._rlBuildObs(phase);
      rpcReply("ENV_RESET_RESULT", requestId, {
        obs,
        simTime: viewer.simulation.time,
      });
      return;
    }

    if (type === "ENV_STEP") {
      if (!requestId) return;
      if (!viewer?.model || !viewer?.simulation)
        throw new Error("ENV_STEP: scene not loaded");
      if (!viewer.rl.enabled)
        throw new Error("ENV_STEP: RL not enabled");

      const qTarget = payload?.qTarget;
      const phase = payload?.phase ?? 0;
      if (!isFloat32Array(qTarget))
        throw new Error(
          "ENV_STEP: payload.qTarget must be Float32Array"
        );

      for (let i = 0; i < viewer.rl.substeps; i++) {
        viewer._rlApplyPD(qTarget);
        viewer.simulation.step();
      }

      const obs = viewer._rlBuildObs(phase);
      rpcReply("ENV_STEP_RESULT", requestId, {
        obs,
        simTime: viewer.simulation.time,
      });
      return;
    }

    // =========================
    // GET_STATE RPC
    // =========================
    if (type === "GET_STATE") {
      if (!requestId) return;
      if (!viewer?.model || !viewer?.simulation) {
        rpcReply("GET_STATE_RESULT", requestId, {
          joints: {},
          torso: null,
          time: 0,
          extraSensors: {},
        });
        return;
      }
      const state = viewer._getFullState();
      rpcReply("GET_STATE_RESULT", requestId, state);
      return;
    }

    // =========================
    // SET_SENSOR_CONFIG
    // =========================
    if (type === "SET_SENSOR_CONFIG") {
      const sensors = payload?.sensors ?? [];
      viewer.sensorConfig.enabled = sensors;
      console.log("[SENSOR] Config updated:", sensors);
      if (requestId) {
        rpcReply("SET_SENSOR_CONFIG_RESULT", requestId, {
          ok: true,
          sensors,
        });
      }
      return;
    }

    // =========================
    // Existing messages
    // =========================
    switch (type) {
      case "RESET":
      case "RESET_POSE":
        if (viewer?.model && viewer?.simulation) {
          if (viewer.textop) viewer.textop.enabled = false;
          viewer.pdDrive.enabled = false;
          viewer.pdDrive.targets = {};
          resetSimulation(viewer.simulation);
          viewer._cumulativeEnergy = 0;
        }
        if (requestId) {
          rpcReply("RESET_RESULT", requestId, { ok: true });
        }
        break;

      case "PAUSE_SIMULATION":
      case "PAUSE":
        if (viewer?.params) {
          viewer.params.paused = true;
          viewer.updateDragMode();
        }
        if (requestId) {
          rpcReply("PAUSE_RESULT", requestId, { ok: true });
        }
        break;

      case "RESUME_SIMULATION":
      case "RESUME":
        if (viewer?.rl?.enabled || viewer?.textop?.enabled) break;
        if (viewer?.params) {
          viewer.params.paused = false;
          viewer.updateDragMode();
        }
        if (requestId) {
          rpcReply("RESUME_RESULT", requestId, { ok: true });
        }
        break;

      case "LOAD_SCENE": {
        removeAllMujocoRoots(viewer);

        const normalizedRoot = await stageMjcfSceneToVfs(
          mujoco,
          msg.root,
          {
            files: msg.files || [],
            xml: msg.xml || null,
          }
        );

        [
          viewer.model,
          viewer.state,
          viewer.simulation,
          viewer.bodies,
          viewer.lights,
        ] = await loadSceneFromURL(
          mujoco,
          normalizedRoot,
          viewer
        );

        viewer.jointDragManager.simulation = viewer.simulation;
        viewer.jointDragManager.model = viewer.model;

        viewer.jointMap = {};

        resetSimulation(viewer.simulation);

        viewer.torsoBodyId = findTorsoBodyId(
          viewer.model,
          viewer.mujoco
        );
        console.log("[TORSO] Body ID resolved:", viewer.torsoBodyId);

        viewer._cumulativeEnergy = 0;

        if (viewer?.params) {
          viewer.params.paused = true;
          viewer.updateDragMode();
        }

        viewer.rl.enabled = false;
        viewer.rl.jointOrder = [];
        viewer.rl.qposAdr = [];
        viewer.rl.dofAdr = [];
        viewer.rl.withFeet = false;
        viewer.rl.foot.leftBodyId = -1;
        viewer.rl.foot.rightBodyId = -1;
        if (viewer.textop) viewer.textop.enabled = false;

        window.parent.postMessage(
          { type: "SCENE_LOADED", sceneName: normalizedRoot },
          "*"
        );

        viewer._debugListBodiesContains("foot");
        viewer._debugListBodiesContains("ank");
        viewer._debugListBodiesContains("torso");
        viewer._debugListBodiesContains("trunk");
        break;
      }

      case "GET_JOINT_INFO": {
        if (!viewer.model || !viewer.simulation) return;

        viewer.jointMap = {};

        const njnt = getNjntRobust(viewer.model);
        console.log("Model Loaded. NJNT:", njnt);

        for (let i = 0; i < njnt; i++) {
          const jType = getI32(
            viewer.model.jnt_type,
            i,
            viewer.mujoco
          );
          if (!(jType === MJJNT_SLIDE || jType === MJJNT_HINGE))
            continue;

          let name = "";
          try {
            name = getJointNameRobust(
              viewer.model,
              viewer.mujoco,
              i
            );
          } catch (e) {
            console.warn(
              `Failed to extract name for joint ${i}`,
              e
            );
          }

          const finalName =
            name && name.length > 0 ? name : `joint_${i}`;
          viewer.jointMap[finalName] = new Joint(
            viewer.simulation,
            viewer.model,
            i,
            viewer.mujoco
          );
        }

        viewer.textop?.rebuildIndex();

        if (viewer.torsoBodyId < 0) {
          viewer.torsoBodyId = findTorsoBodyId(
            viewer.model,
            viewer.mujoco
          );
        }

        viewer.syncToReact(performance.now());
        break;
      }

      case "SET_JOINT_POSE": {
        if (!viewer.model || !viewer.simulation) return;
        const posePayload = msg.payload || msg;
        const targets = posePayload.targets || {};
        const zeroVelocity = posePayload.zeroVelocity !== false;
        const rootPose =
          posePayload.rootPose === false
            ? null
            : posePayload.rootPose || {
                pos: [0, 0, 0.793],
                quat: [1, 0, 0, 0],
              };

        if (rootPose && viewer.simulation.qpos?.length >= 7) {
          const pos = Array.isArray(rootPose.pos) ? rootPose.pos : [0, 0, 0.793];
          const quat = Array.isArray(rootPose.quat) ? rootPose.quat : [1, 0, 0, 0];
          viewer.simulation.qpos[0] = Number(pos[0]) || 0;
          viewer.simulation.qpos[1] = Number(pos[1]) || 0;
          viewer.simulation.qpos[2] = Number(pos[2]) || 0.793;
          viewer.simulation.qpos[3] = Number(quat[0]) || 1;
          viewer.simulation.qpos[4] = Number(quat[1]) || 0;
          viewer.simulation.qpos[5] = Number(quat[2]) || 0;
          viewer.simulation.qpos[6] = Number(quat[3]) || 0;
        }

        const njnt = getNjntRobust(viewer.model);
        for (let i = 0; i < njnt; i++) {
          const jType = getI32(viewer.model.jnt_type, i, viewer.mujoco);
          if (!(jType === MJJNT_SLIDE || jType === MJJNT_HINGE)) continue;

          let name = "";
          try {
            name = getJointNameRobust(viewer.model, viewer.mujoco, i);
          } catch {
            continue;
          }
          if (!Object.prototype.hasOwnProperty.call(targets, name)) continue;

          const qposAddr = getI32(viewer.model.jnt_qposadr, i, viewer.mujoco);
          const value = Number(targets[name]);
          if (qposAddr >= 0 && Number.isFinite(value)) {
            viewer.simulation.qpos[qposAddr] = value;
          }
        }

        if (zeroVelocity && viewer.simulation.qvel) {
          for (let i = 0; i < viewer.simulation.qvel.length; i++) {
            viewer.simulation.qvel[i] = 0;
          }
        }

        viewer.simulation.forward();
        if (requestId) rpcReply("SET_JOINT_POSE_RESULT", requestId, { ok: true });
        break;
      }

      case "CONTROL_JOINT": {
        if (viewer?.rl?.enabled || viewer?.textop?.enabled) break;
        const { jointName, value } = msg;
        if (viewer.jointMap && viewer.jointMap[jointName]) {
          viewer.jointMap[jointName].value = value;
          if (viewer.params.paused) viewer.simulation.forward();
        }
        break;
      }

      case "SET_JOINT_TARGETS_PD": {
        if (viewer?.rl?.enabled || viewer?.textop?.enabled) break;
        const { enabled = true, targets, kp = 100, kd = 8 } = msg;

        if (!enabled || !targets) {
          viewer.pdDrive.enabled = false;
          viewer.pdDrive.targets = {};
          break;
        }

        viewer.pdDrive.enabled = true;
        // While walking, the engine owns the leg targets; keep them.
        const keep = viewer.walkActive ? viewer.pdDrive.targets : {};
        viewer.pdDrive.targets = { ...targets };
        if (viewer.walkActive && viewer.walk) {
          for (const leg of Object.values(viewer.walk.legs)) {
            for (const j of leg.joints) if (j in keep) viewer.pdDrive.targets[j] = keep[j];
          }
          viewer.walkArmBase = { r_sho_pitch: targets.r_sho_pitch ?? 0, l_sho_pitch: targets.l_sho_pitch ?? 0 };
        }
        viewer.pdDrive.kp = kp;
        viewer.pdDrive.kd = kd;
        if (msg.gains && typeof msg.gains === "object") viewer.pdDrive.gains = msg.gains;
        if ("tauMax" in msg) viewer.pdDrive.tauMax = msg.tauMax;
        if (requestId) rpcReply("SET_JOINT_TARGETS_PD_RESULT", requestId, { ok: true });
        break;
      }

      // ---- Darwin walking engine ----
      case "WALK_INIT": {
        // engine "zmp" = UPenn DARwIn-OP walk; default = ROBOTIS Walking.cpp
        viewer.walk = msg.engine === "zmp" ? new ZmpWalk(msg.xml, msg.params || {}) : new DarwinWalk(msg.xml, msg.params || {});
        viewer.walkActive = false;
        viewer.motionActive = false;
        viewer._walkAccMs = 0;
        if (msg.armSign) viewer.walkArmSign = msg.armSign;
        // Stance pose (walking engine at rest) so the page can place the robot.
        const stance = viewer.walk.process([0, 0, 0]);
        const legs = Object.fromEntries(Object.entries(viewer.walk.legs).map(([k, l]) => [k, { hip: l.hip, err: l.err }]));
        if (requestId) rpcReply("WALK_INIT_RESULT", requestId, { stance, legs });
        break;
      }

      case "WALK_COMMAND": {
        const w = viewer.walk;
        if (!w && msg.action === "off") { // nothing to turn off yet
          if (requestId) rpcReply("WALK_COMMAND_RESULT", requestId, { ok: true });
          break;
        }
        if (!w) throw new Error("WALK_COMMAND: call WALK_INIT first");
        const a = msg.action;
        if (msg.params) w.setParams(msg.params);
        if (a === "start") {
          w.setMove(msg.x ?? 0, msg.y ?? 0, msg.a ?? 0);
          viewer.walkArmBase = {
            r_sho_pitch: viewer.pdDrive.targets.r_sho_pitch ?? 0,
            l_sho_pitch: viewer.pdDrive.targets.l_sho_pitch ?? 0,
          };
          viewer.walkActive = true;
          viewer.motionActive = false;
          w.start();
        } else if (a === "set") {
          w.setMove(msg.x ?? w.X_MOVE_AMPLITUDE, msg.y ?? w.Y_MOVE_AMPLITUDE, msg.a ?? w.A_MOVE_AMPLITUDE);
        } else if (a === "stop") {
          w.stop();
        } else if (a === "hold") {
          // engine keeps producing the stance pose without stepping
          viewer.walkActive = true;
        } else if (a === "off") {
          viewer.walkActive = false;
        }
        if (requestId) rpcReply("WALK_COMMAND_RESULT", requestId, { ok: true });
        break;
      }

      // ---- retargeted motions (walk-lab/motion) ----
      case "MOTION_PLAY": {
        // msg.motion: retarget.mjs output; msg.xml: the unmodified MJCF (kinematics)
        if (viewer.walkActive && viewer.walk?.isRunning()) throw new Error("MOTION_PLAY: the robot is walking; stop the walk first");
        viewer.walkActive = false;
        viewer.motion = new MotionPlayer(msg.xml, msg.motion, { start: { ...(viewer.pdDrive?.targets || {}) }, ...(msg.options || {}) });
        viewer.motionActive = true;
        viewer._walkAccMs = 0;
        if (requestId) rpcReply("MOTION_PLAY_RESULT", requestId, { ok: true, duration: viewer.motion.duration });
        break;
      }
      case "MOTION_STOP": {
        // blend back to the standing pose and hand over to the walk engine, as
        // at the end of a motion; without one, the robot holds the last pose
        if (viewer.motionActive && viewer.motion?.end && viewer.walk) viewer.motion.stop();
        else viewer.motionActive = false;
        if (requestId) rpcReply("MOTION_STOP_RESULT", requestId, { ok: true });
        break;
      }
      case "MOTION_STATUS": {
        const m = viewer.motion;
        if (requestId) rpcReply("MOTION_STATUS_RESULT", requestId, m ? { active: !!viewer.motionActive, time: m.time, duration: m.duration, done: m.done, finished: m.finished, stopped: m.stopAt !== undefined } : { active: false });
        break;
      }

      case "WALK_STATUS": {
        const w = viewer.walk;
        const q = viewer.simulation?.qpos;
        const st = w ? {
          active: viewer.walkActive, running: w.isRunning(), time: w.m_Time,
          x: w.X_MOVE_AMPLITUDE, y: w.Y_MOVE_AMPLITUDE, a: w.A_MOVE_AMPLITUDE,
          ik_err_mm: { right: +(w.legs.right.err * 1000).toFixed(2), left: +(w.legs.left.err * 1000).toFixed(2) },
        } : { active: false };
        if (q) { st.root = { pos: [q[0], q[1], q[2]], quat: [q[3], q[4], q[5], q[6]] }; st.simTime = (viewer._simSteps || 0) * (viewer._simStepDt || 0); }
        if (requestId) rpcReply("WALK_STATUS_RESULT", requestId, st);
        break;
      }

      case "SET_CAMERA": {
        // Point the camera from the parent page, e.g. for small robots that
        // the default G1-sized view shows too far away.
        const { position, target } = msg;
        if (Array.isArray(position) && position.length === 3) {
          viewer.camera.position.set(position[0], position[1], position[2]);
        }
        if (Array.isArray(target) && target.length === 3) {
          viewer.controls.target.set(target[0], target[1], target[2]);
        }
        viewer.controls.update();
        if (requestId) rpcReply("SET_CAMERA_RESULT", requestId, { ok: true });
        break;
      }

      // ---- Agent console helpers (all positions in MuJoCo world frame, z up) ----
      case "GET_BODIES": {
        if (!viewer?.model || !viewer?.simulation) throw new Error("GET_BODIES: scene not loaded");
        const want = Array.isArray(msg.names) ? new Set(msg.names) : null;
        const nbody = getNbodyRobust(viewer.model);
        const xp = viewer.simulation.xpos, xq = viewer.simulation.xquat;
        const bodies = {};
        for (let i = 0; i < nbody; i++) {
          let name = "";
          try { name = getBodyNameRobust(viewer.model, viewer.mujoco, i); } catch { continue; }
          if (!name || (want && !want.has(name))) continue;
          bodies[name] = {
            pos: [xp[i * 3], xp[i * 3 + 1], xp[i * 3 + 2]],
            quat: [xq[i * 4], xq[i * 4 + 1], xq[i * 4 + 2], xq[i * 4 + 3]],
          };
        }
        if (requestId) rpcReply("GET_BODIES_RESULT", requestId, { bodies, time: viewer.simulation.time });
        break;
      }

      case "SET_PICK_MODE": {
        // Clicks on the canvas report a 3D surface point instead of dragging joints.
        viewer.pickMode = !!msg.enabled;
        if (viewer.pickMode) viewer.jointDragManager.disable();
        else viewer.jointDragManager.enable();
        if (requestId) rpcReply("SET_PICK_MODE_RESULT", requestId, { ok: true });
        break;
      }

      case "SET_MARKERS": {
        viewer._setMarkers(Array.isArray(msg.markers) ? msg.markers : []);
        if (requestId) rpcReply("SET_MARKERS_RESULT", requestId, { ok: true });
        break;
      }

      case "RENDER_VIEW": {
        const views = Array.isArray(msg.views) ? msg.views : [];
        const images = views.map((v) => viewer._renderView(v));
        if (requestId) rpcReply("RENDER_VIEW_RESULT", requestId, { images });
        break;
      }

      case "TEXTOP_START": {
        if (!viewer?.textop) throw new Error("TextOp controller is not initialized");
        await viewer.textop.start(payload || {});
        if (requestId) rpcReply("TEXTOP_START_RESULT", requestId, viewer.textop.statusMessage);
        break;
      }

      case "TEXTOP_STOP": {
        viewer?.textop?.stop();
        if (requestId) rpcReply("TEXTOP_STOP_RESULT", requestId, { ok: true });
        break;
      }

      case "TEXTOP_STATUS": {
        if (requestId) {
          rpcReply("TEXTOP_STATUS_RESULT", requestId, {
            enabled: viewer?.textop?.enabled ?? false,
            loading: viewer?.textop?.loading ?? false,
            status: viewer?.textop?.statusMessage ?? "not initialized",
            motionT: viewer?.textop?.motionT ?? 0,
            totalT: viewer?.textop?.motion?.T ?? 0,
          });
        }
        break;
      }

      default:
        break;
    }
  } catch (error) {
    console.error("❌ Error handling message:", error);

    if (event?.data?.requestId) {
      rpcError(
        event.data.requestId,
        error?.message ?? String(error)
      );
      return;
    }

    window.parent.postMessage(
      { type: "ERROR", error: String(error) },
      "*"
    );
  }
});
