import { unzipSync } from "three/addons/libs/fflate.module.js";
import * as ort from "/vendor/onnxruntime-web/ort.wasm.bundle.min.mjs";

const decoder = new TextDecoder("latin1");

const ISAAC_ORDER_29 = [
  "left_hip_pitch_joint",
  "right_hip_pitch_joint",
  "waist_yaw_joint",
  "left_hip_roll_joint",
  "right_hip_roll_joint",
  "waist_roll_joint",
  "left_hip_yaw_joint",
  "right_hip_yaw_joint",
  "waist_pitch_joint",
  "left_knee_joint",
  "right_knee_joint",
  "left_shoulder_pitch_joint",
  "right_shoulder_pitch_joint",
  "left_ankle_pitch_joint",
  "right_ankle_pitch_joint",
  "left_shoulder_roll_joint",
  "right_shoulder_roll_joint",
  "left_ankle_roll_joint",
  "right_ankle_roll_joint",
  "left_shoulder_yaw_joint",
  "right_shoulder_yaw_joint",
  "left_elbow_joint",
  "right_elbow_joint",
  "left_wrist_roll_joint",
  "right_wrist_roll_joint",
  "left_wrist_pitch_joint",
  "right_wrist_pitch_joint",
  "left_wrist_yaw_joint",
  "right_wrist_yaw_joint",
];

export const TEXTOP_MUJOCO_ORDER_29 = [
  "left_hip_pitch_joint",
  "left_hip_roll_joint",
  "left_hip_yaw_joint",
  "left_knee_joint",
  "left_ankle_pitch_joint",
  "left_ankle_roll_joint",
  "right_hip_pitch_joint",
  "right_hip_roll_joint",
  "right_hip_yaw_joint",
  "right_knee_joint",
  "right_ankle_pitch_joint",
  "right_ankle_roll_joint",
  "waist_yaw_joint",
  "waist_roll_joint",
  "waist_pitch_joint",
  "left_shoulder_pitch_joint",
  "left_shoulder_roll_joint",
  "left_shoulder_yaw_joint",
  "left_elbow_joint",
  "left_wrist_roll_joint",
  "left_wrist_pitch_joint",
  "left_wrist_yaw_joint",
  "right_shoulder_pitch_joint",
  "right_shoulder_roll_joint",
  "right_shoulder_yaw_joint",
  "right_elbow_joint",
  "right_wrist_roll_joint",
  "right_wrist_pitch_joint",
  "right_wrist_yaw_joint",
];

export const TEXTOP_START_POSE_29 = [
  -0.2, 0, 0, 0.42, -0.23, 0,
  -0.2, 0, 0, 0.42, -0.23, 0,
  0, 0, 0,
  0, 0.2, 0.15, 1.2, 0, 0, 0,
  0, -0.2, -0.15, 1.2, 0, 0, 0,
];

const DEFAULT_ANGLES_29 = [
  -0.312, 0, 0, 0.669, -0.363, 0,
  -0.312, 0, 0, 0.669, -0.363, 0,
  0, 0, 0,
  0.2, 0.2, 0, 0.6, 0, 0, 0,
  0.2, -0.2, 0, 0.6, 0, 0, 0,
];

const ACTION_SCALE_29 = [
  0.5475464652142303, 0.3506614663788243, 0.5475464652142303,
  0.3506614663788243, 0.43857731392336724, 0.43857731392336724,
  0.5475464652142303, 0.3506614663788243, 0.5475464652142303,
  0.3506614663788243, 0.43857731392336724, 0.43857731392336724,
  0.5475464652142303, 0.43857731392336724, 0.43857731392336724,
  0.43857731392336724, 0.43857731392336724, 0.43857731392336724,
  0.43857731392336724, 0.43857731392336724, 0.07450087032950714,
  0.07450087032950714, 0.43857731392336724, 0.43857731392336724,
  0.43857731392336724, 0.43857731392336724, 0.43857731392336724,
  0.07450087032950714, 0.07450087032950714,
];

const KPS_29 = [
  40.17923847137318, 99.09842777666113, 40.17923847137318,
  99.09842777666113, 28.50124619574858, 28.50124619574858,
  40.17923847137318, 99.09842777666113, 40.17923847137318,
  99.09842777666113, 28.50124619574858, 28.50124619574858,
  40.17923847137318, 28.50124619574858, 28.50124619574858,
  14.25062309787429, 14.25062309787429, 14.25062309787429,
  14.25062309787429, 14.25062309787429, 16.77832748089279,
  16.77832748089279, 14.25062309787429, 14.25062309787429,
  14.25062309787429, 14.25062309787429, 14.25062309787429,
  16.77832748089279, 16.77832748089279,
];

const KDS_29 = [
  2.5578897650279457, 6.3088018534966395, 2.5578897650279457,
  6.3088018534966395, 1.814445686584846, 1.814445686584846,
  2.5578897650279457, 6.3088018534966395, 2.5578897650279457,
  6.3088018534966395, 1.814445686584846, 1.814445686584846,
  2.5578897650279457, 1.814445686584846, 1.814445686584846,
  0.907222843292423, 0.907222843292423, 0.907222843292423,
  0.907222843292423, 0.907222843292423, 1.06814150219,
  1.06814150219, 0.907222843292423, 0.907222843292423,
  0.907222843292423, 0.907222843292423, 0.907222843292423,
  1.06814150219, 1.06814150219,
];

const ISAAC_TO_MUJOCO = ISAAC_ORDER_29.map((name) =>
  TEXTOP_MUJOCO_ORDER_29.indexOf(name),
);
const MUJOCO_TO_ISAAC = TEXTOP_MUJOCO_ORDER_29.map((name) =>
  ISAAC_ORDER_29.indexOf(name),
);

function parseShape(header) {
  const match = header.match(/'shape'\s*:\s*\(([^)]*)\)/);
  if (!match) return [];
  return match[1]
    .split(",")
    .map((x) => x.trim())
    .filter(Boolean)
    .map((x) => Number(x));
}

function parseNpy(bytes) {
  if (bytes[0] !== 0x93 || decoder.decode(bytes.subarray(1, 6)) !== "NUMPY") {
    throw new Error("Invalid NPY file");
  }
  const major = bytes[6];
  const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const headerLen = major <= 1 ? dv.getUint16(8, true) : dv.getUint32(8, true);
  const headerStart = major <= 1 ? 10 : 12;
  const header = decoder.decode(bytes.subarray(headerStart, headerStart + headerLen));
  const descr = header.match(/'descr'\s*:\s*'([^']+)'/)?.[1] ?? "";
  const shape = parseShape(header);
  const dataOffset = headerStart + headerLen;
  const data = bytes.subarray(dataOffset);
  const buffer = data.buffer.slice(data.byteOffset, data.byteOffset + data.byteLength);

  if (descr.endsWith("f4")) {
    return { shape, data: new Float32Array(buffer) };
  }
  if (descr.endsWith("f8")) {
    return { shape, data: Float32Array.from(new Float64Array(buffer)) };
  }
  if (descr.endsWith("i8")) {
    const raw = new BigInt64Array(buffer);
    return { shape, data: Array.from(raw, Number) };
  }
  if (descr.endsWith("i4")) {
    return { shape, data: Array.from(new Int32Array(buffer)) };
  }
  throw new Error(`Unsupported NPY dtype: ${descr}`);
}

async function loadNpz(url) {
  const response = await fetch(url);
  if (!response.ok) throw new Error(`Failed to load ${url}: HTTP ${response.status}`);
  const zip = unzipSync(new Uint8Array(await response.arrayBuffer()));
  const read = (name) => {
    const bytes = zip[`${name}.npy`] ?? zip[name];
    if (!bytes) throw new Error(`NPZ missing ${name}`);
    return parseNpy(bytes);
  };
  const fps = read("fps");
  const jointPos = read("joint_pos");
  const jointVel = read("joint_vel");
  const bodyPos = read("body_pos_w");
  const bodyQuat = read("body_quat_w");
  return {
    fps: Number(fps.data[0] ?? 50),
    jointPos: jointPos.data,
    jointVel: jointVel.data,
    bodyPos: bodyPos.data,
    bodyQuat: bodyQuat.data,
    T: jointPos.shape[0],
  };
}

function quatInv(q) {
  const [w, x, y, z] = q;
  const n = Math.max(w * w + x * x + y * y + z * z, 1e-9);
  return [w / n, -x / n, -y / n, -z / n];
}

function quatMul(a, b) {
  const [w1, x1, y1, z1] = a;
  const [w2, x2, y2, z2] = b;
  return [
    w1 * w2 - x1 * x2 - y1 * y2 - z1 * z2,
    w1 * x2 + x1 * w2 + y1 * z2 - z1 * y2,
    w1 * y2 - x1 * z2 + y1 * w2 + z1 * x2,
    w1 * z2 + x1 * y2 - y1 * x2 + z1 * w2,
  ];
}

function matrixFromQuat(q) {
  const [w, x, y, z] = q;
  return [
    1 - 2 * (y * y + z * z),
    2 * (x * y - w * z),
    2 * (x * z + w * y),
    2 * (x * y + w * z),
    1 - 2 * (x * x + z * z),
    2 * (y * z - w * x),
    2 * (x * z - w * y),
    2 * (y * z + w * x),
    1 - 2 * (x * x + y * y),
  ];
}

function quatApply(q, v) {
  const m = matrixFromQuat(q);
  return [
    m[0] * v[0] + m[1] * v[1] + m[2] * v[2],
    m[3] * v[0] + m[4] * v[1] + m[5] * v[2],
    m[6] * v[0] + m[7] * v[1] + m[8] * v[2],
  ];
}

function quatRotateInverse(q, v) {
  const qw = q[0];
  const qv = [q[1], q[2], q[3]];
  const cross = [
    qv[1] * v[2] - qv[2] * v[1],
    qv[2] * v[0] - qv[0] * v[2],
    qv[0] * v[1] - qv[1] * v[0],
  ];
  const dot = qv[0] * v[0] + qv[1] * v[1] + qv[2] * v[2];
  return [
    v[0] * (2 * qw * qw - 1) - cross[0] * qw * 2 + qv[0] * dot * 2,
    v[1] * (2 * qw * qw - 1) - cross[1] * qw * 2 + qv[1] * dot * 2,
    v[2] * (2 * qw * qw - 1) - cross[2] * qw * 2 + qv[2] * dot * 2,
  ];
}

function headingQuat(q) {
  const yaw = Math.atan2(
    2 * (q[0] * q[3] + q[1] * q[2]),
    1 - 2 * (q[2] * q[2] + q[3] * q[3]),
  );
  return [Math.cos(yaw * 0.5), 0, 0, Math.sin(yaw * 0.5)];
}

function subtractFrameTransforms(posA, quatA, posB, quatB) {
  const inv = quatInv(quatA);
  const relQuat = quatMul(inv, quatB);
  const diff = [posB[0] - posA[0], posB[1] - posA[1], posB[2] - posA[2]];
  return [quatApply(inv, diff), relQuat];
}

function clamp(x, lo, hi) {
  return Math.max(lo, Math.min(hi, x));
}

function getMetadataShape(metadata, names, index = 0) {
  const name = names?.[index];
  const record =
    (Array.isArray(metadata) ? metadata[index] : null) ??
    (name && metadata ? metadata[name] : null) ??
    (metadata && typeof metadata === "object" ? Object.values(metadata)[index] : null);
  return record?.shape ?? record?.dims ?? record?.dimensions ?? [];
}

export class TextOpController {
  constructor(viewer) {
    this.viewer = viewer;
    this.enabled = false;
    this.loading = false;
    this.session = null;
    this.motion = null;
    this.loadedPolicyUrl = "";
    this.loadedMotionUrl = "";
    this.motionT = 0;
    this.lockT = false;
    this.pending = false;
    this.nextPolicyMs = 0;
    this.target = Float32Array.from(TEXTOP_START_POSE_29);
    this.action = new Float32Array(29);
    this.qposAdr = new Array(29).fill(-1);
    this.dofAdr = new Array(29).fill(-1);
    this.frameInitialized = false;
    this.robotInitPos = [0, 0, 0.793];
    this.robotInitQuat = [1, 0, 0, 0];
    this.refInitPos = [0, 0, 0];
    this.refInitQuat = [1, 0, 0, 0];
    this.refToRobotQuat = [1, 0, 0, 0];
    this.statusMessage = "idle";
  }

  postStatus(extra = {}) {
    window.parent.postMessage({
      type: "TEXTOP_STATUS",
      payload: {
        enabled: this.enabled,
        loading: this.loading,
        motionT: this.motionT,
        totalT: this.motion?.T ?? 0,
        status: this.statusMessage,
        ...extra,
      },
    }, "*");
  }

  async ensureLoaded(policyUrl, motionUrl) {
    const hasPolicy = this.session && this.loadedPolicyUrl === policyUrl;
    const hasMotion = this.motion && this.loadedMotionUrl === motionUrl;
    if (hasPolicy && hasMotion) return;
    this.loading = true;
    this.statusMessage = "loading TextOp policy";
    this.postStatus();

    ort.env.wasm.wasmPaths = "/vendor/onnxruntime-web/";
    ort.env.wasm.numThreads = 1;

    try {
      const [session, motion] = await Promise.all([
        hasPolicy
          ? Promise.resolve(this.session)
          : ort.InferenceSession.create(policyUrl, { executionProviders: ["wasm"] }),
        hasMotion ? Promise.resolve(this.motion) : loadNpz(motionUrl),
      ]);

      const inputShape = getMetadataShape(session.inputMetadata, session.inputNames, 0);
      if (inputShape?.[1] !== 431) {
        throw new Error(`Unexpected TextOp policy obs shape: ${JSON.stringify(inputShape)}`);
      }

      this.session = session;
      this.motion = motion;
      this.loadedPolicyUrl = policyUrl;
      this.loadedMotionUrl = motionUrl;
      this.loading = false;
      this.statusMessage = "TextOp policy loaded";
      this.postStatus({
        inputNames: session.inputNames,
        outputNames: session.outputNames,
        fps: motion.fps,
      });
    } catch (error) {
      this.loading = false;
      this.statusMessage = `TextOp load failed: ${error?.message ?? error}`;
      this.postStatus({ error: this.statusMessage });
      throw error;
    }
  }

  rebuildIndex() {
    for (let i = 0; i < TEXTOP_MUJOCO_ORDER_29.length; i++) {
      const joint = this.viewer.jointMap?.[TEXTOP_MUJOCO_ORDER_29[i]];
      this.qposAdr[i] = joint?.qposAddr ?? -1;
      this.dofAdr[i] = joint?.dofAddr ?? -1;
    }
  }

  resetRobotToStartPose() {
    const sim = this.viewer.simulation;
    if (!sim) return;
    sim.resetData();
    if (sim.qpos?.length >= 7) {
      sim.qpos[0] = 0;
      sim.qpos[1] = 0;
      sim.qpos[2] = 0.793;
      sim.qpos[3] = 1;
      sim.qpos[4] = 0;
      sim.qpos[5] = 0;
      sim.qpos[6] = 0;
    }
    this.rebuildIndex();
    for (let i = 0; i < 29; i++) {
      const qa = this.qposAdr[i];
      if (qa >= 0) sim.qpos[qa] = TEXTOP_START_POSE_29[i];
    }
    if (sim.qvel) {
      for (let i = 0; i < sim.qvel.length; i++) sim.qvel[i] = 0;
    }
    sim.forward();
  }

  resetState() {
    this.motionT = 0;
    this.lockT = false;
    this.pending = false;
    this.nextPolicyMs = 0;
    this.frameInitialized = false;
    this.target = Float32Array.from(TEXTOP_START_POSE_29);
    this.action = new Float32Array(29);
    for (let mujocoIdx = 0; mujocoIdx < 29; mujocoIdx++) {
      const isaacIdx = MUJOCO_TO_ISAAC[mujocoIdx];
      this.action[isaacIdx] =
        (TEXTOP_START_POSE_29[mujocoIdx] - DEFAULT_ANGLES_29[mujocoIdx]) /
        ACTION_SCALE_29[mujocoIdx];
    }
  }

  async start(payload = {}) {
    if (!this.viewer?.model || !this.viewer?.simulation) {
      throw new Error("TextOp start failed: scene is not loaded");
    }

    await this.ensureLoaded(
      payload.policyUrl ?? "/textop/policy.onnx",
      payload.motionUrl ?? "/textop/motion.npz",
    );

    this.resetState();
    this.resetRobotToStartPose();
    this.viewer.rl.enabled = false;
    this.viewer.pdDrive.enabled = false;
    this.viewer.params.paused = false;
    this.viewer.updateDragMode?.();
    this.enabled = true;
    this.statusMessage = "TextOp ONNX control running";
    this.postStatus();
  }

  stop() {
    this.enabled = false;
    this.pending = false;
    this.viewer.pdDrive.enabled = true;
    this.viewer.pdDrive.kp = 100;
    this.viewer.pdDrive.kd = 8;
    this.viewer.pdDrive.targets = {};
    for (let i = 0; i < TEXTOP_MUJOCO_ORDER_29.length; i++) {
      const name = TEXTOP_MUJOCO_ORDER_29[i];
      if (this.viewer.jointMap?.[name]) {
        this.viewer.pdDrive.targets[name] = TEXTOP_START_POSE_29[i];
      }
    }
    this.statusMessage = "TextOp stopped";
    this.postStatus();
  }

  getJointQ(mujocoIdx) {
    const qa = this.qposAdr[mujocoIdx];
    if (qa < 0) return DEFAULT_ANGLES_29[mujocoIdx] ?? 0;
    return this.viewer.simulation.qpos[qa] ?? DEFAULT_ANGLES_29[mujocoIdx] ?? 0;
  }

  getJointDq(mujocoIdx) {
    const da = this.dofAdr[mujocoIdx];
    if (da < 0) return 0;
    return this.viewer.simulation.qvel[da] ?? 0;
  }

  bodyPosAt(t) {
    const base = t * 30 * 3;
    return [
      this.motion.bodyPos[base + 0] ?? 0,
      this.motion.bodyPos[base + 1] ?? 0,
      this.motion.bodyPos[base + 2] ?? 0,
    ];
  }

  bodyQuatAt(t) {
    const base = t * 30 * 4;
    return [
      this.motion.bodyQuat[base + 0] ?? 1,
      this.motion.bodyQuat[base + 1] ?? 0,
      this.motion.bodyQuat[base + 2] ?? 0,
      this.motion.bodyQuat[base + 3] ?? 0,
    ];
  }

  setupFrame(robotPos, robotQuat) {
    this.robotInitPos = [...robotPos];
    this.robotInitQuat = headingQuat(robotQuat);
    this.refInitPos = this.bodyPosAt(0);
    this.refInitQuat = headingQuat(this.bodyQuatAt(0));
    this.refToRobotQuat = quatMul(this.robotInitQuat, quatInv(this.refInitQuat));
    this.frameInitialized = true;
  }

  transformRefToRobotFrame(refPos, refQuat) {
    if (!this.frameInitialized) return [refPos, refQuat];
    const posDiff = [
      refPos[0] - this.refInitPos[0],
      refPos[1] - this.refInitPos[1],
      refPos[2] - this.refInitPos[2],
    ];
    const posRel = quatApply(quatInv(this.refInitQuat), posDiff);
    return [
      [
        this.robotInitPos[0] + posRel[0],
        this.robotInitPos[1] + posRel[1],
        this.robotInitPos[2] + posRel[2],
      ],
      quatMul(this.refToRobotQuat, refQuat),
    ];
  }

  buildObservation() {
    const sim = this.viewer.simulation;
    const qpos = sim.qpos;
    const qvel = sim.qvel;
    const obs = new Float32Array(431);
    let s = 0;

    const robotPos = [qpos[0] ?? 0, qpos[1] ?? 0, qpos[2] ?? 0.793];
    const robotQuat = [qpos[3] ?? 1, qpos[4] ?? 0, qpos[5] ?? 0, qpos[6] ?? 0];
    if (!this.frameInitialized || this.motionT === 0) this.setupFrame(robotPos, robotQuat);

    for (let k = 0; k < 5; k++) {
      const t = Math.min(this.motionT + k, this.motion.T - 1);
      const base = t * 29;
      for (let j = 0; j < 29; j++) obs[s++] = this.motion.jointPos[base + j] ?? 0;
    }
    for (let k = 0; k < 5; k++) {
      const t = Math.min(this.motionT + k, this.motion.T - 1);
      const base = t * 29;
      for (let j = 0; j < 29; j++) obs[s++] = this.motion.jointVel[base + j] ?? 0;
    }

    // TextOp deploy currently zeros anchor position commands.
    s += 15;

    for (let k = 0; k < 5; k++) {
      const t = Math.min(this.motionT + k, this.motion.T - 1);
      const [refPosB, refQuatB] = this.transformRefToRobotFrame(this.bodyPosAt(t), this.bodyQuatAt(t));
      const [, oriB] = subtractFrameTransforms(robotPos, robotQuat, refPosB, refQuatB);
      const m = matrixFromQuat(oriB);
      obs[s++] = m[0];
      obs[s++] = m[1];
      obs[s++] = m[3];
      obs[s++] = m[4];
      obs[s++] = m[6];
      obs[s++] = m[7];
    }

    const [qw, qx, qy, qz] = robotQuat;
    obs[s++] = 2 * (-qz * qx + qw * qy);
    obs[s++] = -2 * (qz * qy + qw * qx);
    obs[s++] = 1 - 2 * (qw * qw + qz * qz);

    const linVelB = quatRotateInverse(robotQuat, [
      qvel[0] ?? 0,
      qvel[1] ?? 0,
      qvel[2] ?? 0,
    ]);
    obs[s++] = linVelB[0];
    obs[s++] = linVelB[1];
    obs[s++] = linVelB[2];
    obs[s++] = qvel[3] ?? 0;
    obs[s++] = qvel[4] ?? 0;
    obs[s++] = qvel[5] ?? 0;

    for (let isaacIdx = 0; isaacIdx < 29; isaacIdx++) {
      const mujocoIdx = ISAAC_TO_MUJOCO[isaacIdx];
      obs[s++] = this.getJointQ(mujocoIdx) - DEFAULT_ANGLES_29[mujocoIdx];
    }
    for (let isaacIdx = 0; isaacIdx < 29; isaacIdx++) {
      const mujocoIdx = ISAAC_TO_MUJOCO[isaacIdx];
      obs[s++] = this.getJointDq(mujocoIdx);
    }
    for (let i = 0; i < 29; i++) obs[s++] = this.action[i] ?? 0;
    return obs;
  }

  async runPolicy() {
    if (!this.session || !this.motion || this.pending || !this.enabled) return;
    this.pending = true;
    try {
      const obs = this.buildObservation();
      const feeds = {
        [this.session.inputNames[0]]: new ort.Tensor("float32", obs, [1, 431]),
      };
      const outputs = await this.session.run(feeds);
      const action = outputs[this.session.outputNames[0]]?.data;
      if (!action) throw new Error("TextOp policy returned no action");
      this.action = Float32Array.from(action);
      const target = new Float32Array(29);
      for (let mujocoIdx = 0; mujocoIdx < 29; mujocoIdx++) {
        const isaacIdx = MUJOCO_TO_ISAAC[mujocoIdx];
        target[mujocoIdx] =
          this.action[isaacIdx] * ACTION_SCALE_29[mujocoIdx] +
          DEFAULT_ANGLES_29[mujocoIdx];
        target[mujocoIdx] = clamp(target[mujocoIdx], -3.2, 3.2);
      }
      this.target = target;
      if (!this.lockT) this.motionT++;
      if (this.motionT >= this.motion.T) {
        this.motionT = this.motion.T - 1;
        this.lockT = true;
        this.statusMessage = "TextOp motion ended; holding final policy target";
        this.postStatus();
      }
    } catch (error) {
      this.enabled = false;
      this.statusMessage = `TextOp policy error: ${error?.message ?? error}`;
      this.postStatus({ error: this.statusMessage });
      console.error("[TextOp]", error);
    } finally {
      this.pending = false;
    }
  }

  tickPolicy(timeMs) {
    if (!this.enabled || this.loading || !this.session || !this.motion) return;
    if (timeMs < this.nextPolicyMs || this.pending) return;
    this.nextPolicyMs = timeMs + 20;
    void this.runPolicy();
  }

  applyPD() {
    if (!this.enabled || !this.viewer?.simulation) return;
    const sim = this.viewer.simulation;
    for (let i = 0; i < 29; i++) {
      const qa = this.qposAdr[i];
      const da = this.dofAdr[i];
      if (qa < 0 || da < 0) continue;
      const q = sim.qpos[qa];
      const qd = sim.qvel[da];
      const tau = KPS_29[i] * (this.target[i] - q) - KDS_29[i] * qd;
      sim.qfrc_applied[da] += tau;
    }
  }
}
