// src/utils/llmMotionPrompt.ts
// Prompt builders for the MuJoCo motor LLM.

import {
  MUJOCO_JOINT_ORDER,
  JOINT_CONSTRAINTS,
} from "@/constants/jointConfig";

export function buildMotorPrompt(
  task: string,
  failureHistory: string[],
  currentPose?: Record<string, number> | null,
): string {
  const jointSpec = MUJOCO_JOINT_ORDER
    .map((name) => {
      const c = JOINT_CONSTRAINTS[name];
      const cur = currentPose?.[name];
      const curStr = cur !== undefined ? ` current=${cur.toFixed(3)}` : "";
      return `  ${name}: [${c.min}, ${c.max}]${curStr}${c.note ? ` // ${c.note}` : ""}`;
    })
    .join("\n");

  const historyBlock =
    failureHistory.length > 0
      ? `\nPREVIOUS ATTEMPTS:\n${failureHistory.slice(-5).join("\n")}\n`
      : "";

  return `You are a bipedal humanoid robot motion designer.
Generate a smooth keyframe motion at 30fps.

ROBOT: Unitree G1 23DoF TextOp MJCF controlled by a PD controller.
Simulation runs at 60Hz. The keyframes you output are interpolated smoothly.

JOINTS (exact name: [min_rad, max_rad]):
${jointSpec}

CRITICAL PHYSICS RULES:
1. Use ONLY the exact G1 joint names listed above.
2. Keep hip_roll, ankle_roll, waist_roll, and waist_pitch small for balance.
3. Both knee joints bend mostly in the positive direction.
4. Opposite legs should move anti-phase for walking.
5. Arms should counter-swing gently; do not overdrive shoulders or elbows.
6. Smooth transitions: max 0.3 rad change between adjacent keyframes.
7. Start and end poses should be similar for looping motions.
8. A full gait cycle should be 30-60 frames.
9. During stance, keep knees slightly bent and ankles compensating.
${historyBlock}
TASK: ${task}

OUTPUT FORMAT: Return ONLY a valid JSON array. No markdown, no explanation:
[
  {"frame":0,"pose":{"left_hip_pitch_joint":0,"left_hip_roll_joint":0,"left_hip_yaw_joint":0,"left_knee_joint":0.08,"left_ankle_pitch_joint":-0.04,"left_ankle_roll_joint":0,"right_hip_pitch_joint":0,"right_hip_roll_joint":0,"right_hip_yaw_joint":0,"right_knee_joint":0.08,"right_ankle_pitch_joint":-0.04,"right_ankle_roll_joint":0,"waist_yaw_joint":0,"waist_roll_joint":0,"waist_pitch_joint":0,"left_shoulder_pitch_joint":0,"left_shoulder_roll_joint":0,"left_shoulder_yaw_joint":0,"left_elbow_joint":0.15,"right_shoulder_pitch_joint":0,"right_shoulder_roll_joint":0,"right_shoulder_yaw_joint":0,"right_elbow_joint":0.15}},
  {"frame":10,"pose":{...}}
]

Every keyframe MUST include ALL ${MUJOCO_JOINT_ORDER.length} joints. Frames start at 0.`;
}

export function buildIntentPrompt(userMessage: string): string {
  return `Classify the user's intent for a humanoid robot controller.

Categories:
- "walk": user wants the robot to walk, move forward, take steps
- "stand": user wants the robot to stand still, balance, stop
- "pose": user wants a specific pose
- "reset": user wants to reset the robot
- "chat": general conversation, question about the robot

User message: "${userMessage}"

Respond with ONLY one word from: walk, stand, pose, reset, chat`;
}

export function buildPosePrompt(
  userMessage: string,
  currentPose?: Record<string, number> | null,
): string {
  const jointSpec = MUJOCO_JOINT_ORDER
    .map((name) => {
      const c = JOINT_CONSTRAINTS[name];
      const cur = currentPose?.[name];
      const curStr = cur !== undefined ? ` current=${cur.toFixed(3)}` : "";
      return `  ${name}: [${c.min}, ${c.max}]${curStr}`;
    })
    .join("\n");

  return `You are a Unitree G1 23DoF pose designer.
The user wants a specific pose. Generate a SINGLE keyframe pose.

JOINTS (exact name: [min_rad, max_rad]):
${jointSpec}

CONSTRAINTS:
- Use only exact joint names from the list.
- Values are radians.
- Keep balance-critical roll and waist joints small unless requested.

User request: "${userMessage}"

OUTPUT: ONLY a valid JSON object, no other text:
{"left_hip_pitch_joint":0,"left_hip_roll_joint":0,...all ${MUJOCO_JOINT_ORDER.length} joints...}`;
}
