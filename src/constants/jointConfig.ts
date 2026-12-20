// src/constants/jointConfig.ts
// Default MuJoCo control profile: Unitree G1 23DoF TextOp model.

export const MUJOCO_JOINT_ORDER = [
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
  "right_shoulder_pitch_joint",
  "right_shoulder_roll_joint",
  "right_shoulder_yaw_joint",
  "right_elbow_joint",
] as const;

export type JointName = (typeof MUJOCO_JOINT_ORDER)[number];

export interface JointConstraint {
  min: number;
  max: number;
  postProcess: "none" | "abs" | "neg_abs" | "pos_abs";
  note: string;
}

export const JOINT_CONSTRAINTS: Record<JointName, JointConstraint> = {
  left_hip_pitch_joint: {
    min: -2.5307,
    max: 2.8798,
    postProcess: "none",
    note: "left hip pitch; positive usually swings leg forward",
  },
  left_hip_roll_joint: {
    min: -0.5236,
    max: 2.9671,
    postProcess: "none",
    note: "left hip roll; keep near zero for balance",
  },
  left_hip_yaw_joint: {
    min: -2.7576,
    max: 2.7576,
    postProcess: "none",
    note: "left hip yaw; keep small unless turning",
  },
  left_knee_joint: {
    min: -0.087267,
    max: 2.8798,
    postProcess: "none",
    note: "left knee; positive bends the knee",
  },
  left_ankle_pitch_joint: {
    min: -0.87267,
    max: 0.5236,
    postProcess: "none",
    note: "left ankle pitch",
  },
  left_ankle_roll_joint: {
    min: -0.2618,
    max: 0.2618,
    postProcess: "none",
    note: "left ankle roll; keep small",
  },
  right_hip_pitch_joint: {
    min: -2.5307,
    max: 2.8798,
    postProcess: "none",
    note: "right hip pitch; mirror left side for gait",
  },
  right_hip_roll_joint: {
    min: -2.9671,
    max: 0.5236,
    postProcess: "none",
    note: "right hip roll; keep near zero for balance",
  },
  right_hip_yaw_joint: {
    min: -2.7576,
    max: 2.7576,
    postProcess: "none",
    note: "right hip yaw; keep small unless turning",
  },
  right_knee_joint: {
    min: -0.087267,
    max: 2.8798,
    postProcess: "none",
    note: "right knee; positive bends the knee",
  },
  right_ankle_pitch_joint: {
    min: -0.87267,
    max: 0.5236,
    postProcess: "none",
    note: "right ankle pitch",
  },
  right_ankle_roll_joint: {
    min: -0.2618,
    max: 0.2618,
    postProcess: "none",
    note: "right ankle roll; keep small",
  },
  waist_yaw_joint: {
    min: -2.618,
    max: 2.618,
    postProcess: "none",
    note: "waist yaw",
  },
  waist_roll_joint: {
    min: -0.52,
    max: 0.52,
    postProcess: "none",
    note: "waist roll; keep small for balance",
  },
  waist_pitch_joint: {
    min: -0.52,
    max: 0.52,
    postProcess: "none",
    note: "waist pitch; keep small for balance",
  },
  left_shoulder_pitch_joint: {
    min: -3.0892,
    max: 2.6704,
    postProcess: "none",
    note: "left shoulder pitch",
  },
  left_shoulder_roll_joint: {
    min: -1.5882,
    max: 2.2515,
    postProcess: "none",
    note: "left shoulder roll",
  },
  left_shoulder_yaw_joint: {
    min: -2.618,
    max: 2.618,
    postProcess: "none",
    note: "left shoulder yaw",
  },
  left_elbow_joint: {
    min: -1.0472,
    max: 2.0944,
    postProcess: "none",
    note: "left elbow",
  },
  right_shoulder_pitch_joint: {
    min: -3.0892,
    max: 2.6704,
    postProcess: "none",
    note: "right shoulder pitch",
  },
  right_shoulder_roll_joint: {
    min: -2.2515,
    max: 1.5882,
    postProcess: "none",
    note: "right shoulder roll",
  },
  right_shoulder_yaw_joint: {
    min: -2.618,
    max: 2.618,
    postProcess: "none",
    note: "right shoulder yaw",
  },
  right_elbow_joint: {
    min: -1.0472,
    max: 2.0944,
    postProcess: "none",
    note: "right elbow",
  },
};

export const STANDING_POSE: Record<JointName, number> = {
  left_hip_pitch_joint: -0.2,
  left_hip_roll_joint: 0,
  left_hip_yaw_joint: 0,
  left_knee_joint: 0.42,
  left_ankle_pitch_joint: -0.23,
  left_ankle_roll_joint: 0,
  right_hip_pitch_joint: -0.2,
  right_hip_roll_joint: 0,
  right_hip_yaw_joint: 0,
  right_knee_joint: 0.42,
  right_ankle_pitch_joint: -0.23,
  right_ankle_roll_joint: 0,
  waist_yaw_joint: 0,
  waist_roll_joint: 0,
  waist_pitch_joint: 0,
  left_shoulder_pitch_joint: 0,
  left_shoulder_roll_joint: 0.2,
  left_shoulder_yaw_joint: 0.15,
  left_elbow_joint: 1.2,
  right_shoulder_pitch_joint: 0,
  right_shoulder_roll_joint: -0.2,
  right_shoulder_yaw_joint: -0.15,
  right_elbow_joint: 1.2,
};

export const JOINT_ALIASES: Record<string, JointName> = {
  l_hip_pitch: "left_hip_pitch_joint",
  l_hip_roll: "left_hip_roll_joint",
  l_hip_yaw: "left_hip_yaw_joint",
  l_knee: "left_knee_joint",
  l_ank_pitch: "left_ankle_pitch_joint",
  l_ank_roll: "left_ankle_roll_joint",
  l_sho_pitch: "left_shoulder_pitch_joint",
  l_sho_roll: "left_shoulder_roll_joint",
  l_sho_yaw: "left_shoulder_yaw_joint",
  l_el: "left_elbow_joint",
  r_hip_pitch: "right_hip_pitch_joint",
  r_hip_roll: "right_hip_roll_joint",
  r_hip_yaw: "right_hip_yaw_joint",
  r_knee: "right_knee_joint",
  r_ank_pitch: "right_ankle_pitch_joint",
  r_ank_roll: "right_ankle_roll_joint",
  r_sho_pitch: "right_shoulder_pitch_joint",
  r_sho_roll: "right_shoulder_roll_joint",
  r_sho_yaw: "right_shoulder_yaw_joint",
  r_el: "right_elbow_joint",
  torso: "waist_yaw_joint",
};

export function resolveJointName(name: string): JointName | null {
  if ((MUJOCO_JOINT_ORDER as readonly string[]).includes(name)) {
    return name as JointName;
  }

  const norm = name.toLowerCase().replace(/[\s\-_.]/g, "");
  const alias = JOINT_ALIASES[norm] ?? JOINT_ALIASES[name.toLowerCase()];
  if (alias) return alias;

  for (const joint of MUJOCO_JOINT_ORDER) {
    const jointNorm = joint
      .toLowerCase()
      .replace(/_joint$/, "")
      .replace(/[\s\-_.]/g, "");
    if (jointNorm === norm || jointNorm.includes(norm) || norm.includes(jointNorm)) {
      return joint;
    }
  }

  return null;
}

export function applyJointConstraints(
  pose: Record<string, number>,
): Record<JointName, number> {
  const out = {} as Record<JointName, number>;
  for (const name of MUJOCO_JOINT_ORDER) {
    let v = pose[name] ?? 0;
    const c = JOINT_CONSTRAINTS[name];

    switch (c.postProcess) {
      case "abs":
        v = Math.abs(v);
        break;
      case "neg_abs":
        v = -Math.abs(v);
        break;
      case "pos_abs":
        v = Math.abs(v);
        break;
      case "none":
        break;
    }

    out[name] = Math.max(c.min, Math.min(c.max, v));
  }
  return out;
}
