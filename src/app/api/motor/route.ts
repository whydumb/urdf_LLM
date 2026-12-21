// /api/motor/route.ts

export const runtime = "nodejs";

import { NextResponse } from "next/server";
import { Prompter } from "@/llm/prompter";
import { getModelForStage, shouldDebugModels } from "@/server/llm/modelConfig";

function isLegacyGpt5(modelName: string) {
  const m = modelName.toLowerCase();
  if (!m.startsWith("gpt-5")) return false;
  return !(m.startsWith("gpt-5.1") || m.startsWith("gpt-5.2"));
}

function readIntEnv(name: string, fallback: number) {
  const raw = process.env[name];
  if (!raw) return fallback;
  const n = Number(raw);
  return Number.isFinite(n) ? n : fallback;
}

function shouldUseImmediateLocalFallback() {
  const raw =
    process.env.OPENAI_FORCE_LOCAL ??
    process.env.OPENAI_DISABLE_REMOTE ??
    process.env.LLM_LOCAL_ONLY;
  return raw === "1" || raw?.toLowerCase() === "true";
}

// ─── MuJoCo context 판별 ─────────────────────────────────────

function isMujocoContext(context?: string): boolean {
  if (!context) return false;
  return (
    context.includes("MUJOCO_JOINT_CONTEXT") ||
    context.includes("left_hip_pitch_joint") ||
    context.includes("right_knee_joint") ||
    context.includes("l_hip_pitch") ||
    context.includes("r_knee")
  );
}

// ─── system prompt: 기존 URDF용 ──────────────────────────────

const SYSTEM_PROMPT_URDF = `
You are the Motor Compiler (Stage-2) for Mechaverse robots.

IMPORTANT: Output must be valid json. (json only)
Return ONLY a JSON object with this shape:
{ "motions": [ { "joint": "<string>", "angle": <number radians>, "time": <number ms>, "speed": <optional number> } ] }

Hard rules:
- No extra keys. No text. No reasoning. JSON only.
- motions must be a non-empty array.
- angle is radians, time is milliseconds.

URDF rules (if provided):
- If availableJoints is provided: motions[].joint MUST be exactly one of them.
- Respect jointLimitsRadians if present (stay within bounds).
- Keep it conservative and <= 20 motions.
`;

// ─── MuJoCo 관절 정의 (★ MJCF 기준 정확한 range) ────────────

const MUJOCO_JOINT_ORDER = [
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

type JointName = (typeof MUJOCO_JOINT_ORDER)[number];

const G1_START_POSE: Record<JointName, number> = {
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

// ★ MJCF <joint range="..."> 에서 직접 추출
const JOINT_CONSTRAINTS: Record<string, { min: number; max: number; note: string }> = {
  left_hip_pitch_joint: { min: -2.5307, max: 2.8798, note: "left hip pitch" },
  l_hip_roll:   { min: -1.047, max: 0,      note: "// NEGATIVE ONLY — 0=straight" },
  left_hip_yaw_joint: { min: -2.7576, max: 2.7576, note: "left hip yaw; keep small unless turning" },
  l_knee:       { min: -2.269, max: 0,       note: "// NEGATIVE ONLY — bend is negative" },
  l_ank_pitch:  { min: -1.047, max: 1.047,  note: "" },
  l_ank_roll:   { min: -0.524, max: 1.047,  note: "" },
  r_hip_pitch:  { min: -1.745, max: 0.524,  note: "// negative=forward swing (mirrored)" },
  r_hip_roll:   { min: 0,      max: 1.047,  note: "// POSITIVE ONLY — 0=straight" },
  r_hip_yaw:    { min: -2.618, max: 0.785,  note: "// hip twist (mirrored)" },
  r_knee:       { min: 0,      max: 2.269,  note: "// POSITIVE ONLY — bend is positive" },
  r_ank_pitch:  { min: -1.047, max: 1.047,  note: "" },
  r_ank_roll:   { min: -0.524, max: 1.047,  note: "" },
  l_sho_pitch:  { min: -4.363, max: 4.363,  note: "" },
  l_sho_roll:   { min: -1.745, max: 1.745,  note: "" },
  l_el:         { min: -2.793, max: 0,       note: "// NEGATIVE ONLY" },
  r_sho_pitch:  { min: -4.363, max: 4.363,  note: "" },
  r_sho_roll:   { min: -1.745, max: 1.745,  note: "" },
  r_el:         { min: 0,      max: 2.793,  note: "// POSITIVE ONLY" },
  head_pan:     { min: -2.618, max: 2.618,  note: "" },
  head_tilt:    { min: -1.047, max: 0.524,  note: "" },
  left_hip_roll_joint: { min: -0.5236, max: 2.9671, note: "left hip roll; keep near zero" },
  left_knee_joint: { min: -0.087267, max: 2.8798, note: "left knee; positive bends the knee" },
  left_ankle_pitch_joint: { min: -0.87267, max: 0.5236, note: "left ankle pitch" },
  left_ankle_roll_joint: { min: -0.2618, max: 0.2618, note: "left ankle roll; keep small" },
  right_hip_pitch_joint: { min: -2.5307, max: 2.8798, note: "right hip pitch" },
  right_hip_roll_joint: { min: -2.9671, max: 0.5236, note: "right hip roll; keep near zero" },
  right_hip_yaw_joint: { min: -2.7576, max: 2.7576, note: "right hip yaw; keep small unless turning" },
  right_knee_joint: { min: -0.087267, max: 2.8798, note: "right knee; positive bends the knee" },
  right_ankle_pitch_joint: { min: -0.87267, max: 0.5236, note: "right ankle pitch" },
  right_ankle_roll_joint: { min: -0.2618, max: 0.2618, note: "right ankle roll; keep small" },
  waist_yaw_joint: { min: -2.618, max: 2.618, note: "waist yaw" },
  waist_roll_joint: { min: -0.52, max: 0.52, note: "waist roll; keep small" },
  waist_pitch_joint: { min: -0.52, max: 0.52, note: "waist pitch; keep small" },
  left_shoulder_pitch_joint: { min: -3.0892, max: 2.6704, note: "left shoulder pitch" },
  left_shoulder_roll_joint: { min: -1.5882, max: 2.2515, note: "left shoulder roll" },
  left_shoulder_yaw_joint: { min: -2.618, max: 2.618, note: "left shoulder yaw" },
  left_elbow_joint: { min: -1.0472, max: 2.0944, note: "left elbow" },
  right_shoulder_pitch_joint: { min: -3.0892, max: 2.6704, note: "right shoulder pitch" },
  right_shoulder_roll_joint: { min: -2.2515, max: 1.5882, note: "right shoulder roll" },
  right_shoulder_yaw_joint: { min: -2.618, max: 2.618, note: "right shoulder yaw" },
  right_elbow_joint: { min: -1.0472, max: 2.0944, note: "right elbow" },
};

const JOINT_ALIASES: Record<string, JointName> = {
  lhippitch: "left_hip_pitch_joint",
  lhiproll: "left_hip_roll_joint",
  lhipyaw: "left_hip_yaw_joint",
  lknee: "left_knee_joint",
  lankpitch: "left_ankle_pitch_joint",
  lankroll: "left_ankle_roll_joint",
  lshopitch: "left_shoulder_pitch_joint",
  lshoroll: "left_shoulder_roll_joint",
  lshoyaw: "left_shoulder_yaw_joint",
  lel: "left_elbow_joint",
  rhippitch: "right_hip_pitch_joint",
  rhiproll: "right_hip_roll_joint",
  rhipyaw: "right_hip_yaw_joint",
  rknee: "right_knee_joint",
  rankpitch: "right_ankle_pitch_joint",
  rankroll: "right_ankle_roll_joint",
  rshopitch: "right_shoulder_pitch_joint",
  rshoroll: "right_shoulder_roll_joint",
  rshoyaw: "right_shoulder_yaw_joint",
  rel: "right_elbow_joint",
  torso: "waist_yaw_joint",
};

function resolveMotorJoint(joint: string): JointName | null {
  if ((MUJOCO_JOINT_ORDER as readonly string[]).includes(joint)) {
    return joint as JointName;
  }
  const norm = joint.toLowerCase().replace(/[\s\-_.]/g, "");
  if (JOINT_ALIASES[norm]) return JOINT_ALIASES[norm];
  for (const name of MUJOCO_JOINT_ORDER) {
    const jointNorm = name
      .toLowerCase()
      .replace(/_joint$/, "")
      .replace(/[\s\-_.]/g, "");
    if (jointNorm === norm || jointNorm.includes(norm) || norm.includes(jointNorm)) {
      return name;
    }
  }
  return null;
}

// ★ 서버 사이드 관절 클램프 + 부호 보정
function clampMotionToMjcf(joint: string, angle: number): { joint: string; angle: number; clamped: boolean } {
  const resolved = resolveMotorJoint(joint);
  if (!resolved) return { joint, angle, clamped: false };
  const c = JOINT_CONSTRAINTS[resolved];

  let fixed = angle;

  // ★ 부호 자동 보정: 범위가 한쪽만 허용인데 반대 부호로 온 경우
  if (c.min >= 0 && fixed < 0) {
    // 양수만 허용 (r_knee, r_hip_roll, r_el)인데 음수가 옴 → 절대값으로
    fixed = Math.abs(fixed);
  } else if (c.max <= 0 && fixed > 0) {
    // 음수만 허용 (l_knee, l_hip_roll, l_el)인데 양수가 옴 → 부호 반전
    fixed = -Math.abs(fixed);
  }

  // range 클램프
  fixed = Math.max(c.min, Math.min(c.max, fixed));

  return { joint: resolved, angle: fixed, clamped: resolved !== joint || fixed !== angle };
}

const G1_SAFE_TARGET_RANGES: Partial<Record<JointName, { min: number; max: number }>> = {
  left_hip_pitch_joint: { min: -0.42, max: 0.18 },
  right_hip_pitch_joint: { min: -0.42, max: 0.18 },
  left_hip_roll_joint: { min: -0.05, max: 0.05 },
  right_hip_roll_joint: { min: -0.05, max: 0.05 },
  left_hip_yaw_joint: { min: -0.08, max: 0.08 },
  right_hip_yaw_joint: { min: -0.08, max: 0.08 },
  left_knee_joint: { min: 0.32, max: 0.68 },
  right_knee_joint: { min: 0.32, max: 0.68 },
  left_ankle_pitch_joint: { min: -0.36, max: -0.1 },
  right_ankle_pitch_joint: { min: -0.36, max: -0.1 },
  left_ankle_roll_joint: { min: -0.04, max: 0.04 },
  right_ankle_roll_joint: { min: -0.04, max: 0.04 },
  waist_yaw_joint: { min: -0.2, max: 0.2 },
  waist_roll_joint: { min: -0.04, max: 0.04 },
  waist_pitch_joint: { min: -0.04, max: 0.04 },
  left_shoulder_pitch_joint: { min: -0.5, max: 0.5 },
  right_shoulder_pitch_joint: { min: -0.5, max: 0.5 },
  left_shoulder_roll_joint: { min: -0.15, max: 0.65 },
  right_shoulder_roll_joint: { min: -0.65, max: 0.15 },
  left_shoulder_yaw_joint: { min: -0.2, max: 0.45 },
  right_shoulder_yaw_joint: { min: -0.45, max: 0.2 },
  left_elbow_joint: { min: 0.8, max: 1.6 },
  right_elbow_joint: { min: 0.8, max: 1.6 },
};

function clampMotionToG1SafeRange(joint: JointName, angle: number) {
  const range = G1_SAFE_TARGET_RANGES[joint];
  if (!range) return { angle, clamped: false };
  const fixed = Math.max(range.min, Math.min(range.max, angle));
  return { angle: fixed, clamped: fixed !== angle };
}

// ─── system prompt: MuJoCo용 (★ 자율성 + 정확한 부호 규칙) ──

const SYSTEM_PROMPT_MUJOCO = `You are a MuJoCo bipedal humanoid motor controller with FULL AUTONOMY.

You must respond with a JSON object. Required field: "motions". All other fields are optional but encouraged.

RESPONSE FORMAT:
{
  "analysis": "한국어로 현재 상태 진단 + 전략 설명",
  "hypothesis": "이번 모션의 예상 결과",
  "experiment": "이번에 테스트하는 것",
  "config": { "kp": 80, "kd": 6 },
  "observe": ["foot_contact", "joint_torque"],
  "reset": false,
  "motions": [
    {"joint": "left_hip_pitch_joint", "angle": 0.3, "time": 0},
    {"joint": "left_knee_joint", "angle": 0.4, "time": 0}
  ]
}

FIELD DESCRIPTIONS:
- "analysis": Korean text explaining your reasoning (현재 상태 진단, 이전 문제, 전략, 예상 결과)
- "hypothesis": what you expect to happen
- "experiment": what you're testing this iteration
- "config": { "kp": number(10-200), "kd": number(1-30), "duration_ms": number } — PD gains. Default kp=80, kd=6
- "observe": request sensor data for next iteration. Options: "foot_contact", "joint_torque", "center_of_mass", "velocity", "energy", "momentum", "stability"
- "reset": true to request environment reset (use after falls)
- "motions": array of joint commands (REQUIRED)

JOINTS (${MUJOCO_JOINT_ORDER.length}) — ★ LEFT AND RIGHT LEGS ARE SIGN-MIRRORED:
${MUJOCO_JOINT_ORDER.map((name) => {
  const c = JOINT_CONSTRAINTS[name as JointName];
  return `  ${name}: [${c.min}, ${c.max}] ${c.note}`;
}).join("\n")}

TEXTOP G1 START POSE - absolute stable standing targets, NOT zeros:
${MUJOCO_JOINT_ORDER.map((name) => `  ${name}: ${G1_START_POSE[name as JointName]}`).join("\n")}

ANGLE SEMANTICS:
- Every "angle" you output is an ABSOLUTE joint target in radians.
- Do not treat 0 as the neutral standing pose. For this G1, stable standing is the TextOp start pose above.
- For lower-body motions, start from the TextOp start pose and apply only small deltas around it.
- During walking, keep knees around 0.32-0.68 rad and ankle_pitch around -0.36 to -0.10 rad.

CRITICAL RULES — SIGN CONVENTIONS:
- Use left_hip_pitch_joint and right_hip_pitch_joint for leg swing.
- Move left and right legs in anti-phase for walking.
- Both knee joints bend mostly in the positive direction.
- Keep knee angles small for standing and moderate for stepping.
- Keep hip_roll, ankle_roll, waist_roll, and waist_pitch close to zero.
- Use shoulders and elbows for counter-swing without overdriving arms.
- Use only exact G1 joint names from the list.
- hip_roll should stay CLOSE TO ZERO for standing (±0.05 max for balance)
- DO NOT set hip_roll to large values — this causes legs to spread apart

WALKING RULES:
- Legs MUST be anti-phase (when left swings forward, right swings back)
- Arms swing opposite to same-side leg
- Same magnitude, OPPOSITE sign for mirrored joints
- Keep movements smooth, max delta ±0.15 rad between consecutive keyframes
- Spread motions across time (0, 200, 400... ms)
- Start conservative, increase amplitude gradually
- FIRST PRIORITY: stay standing. Only attempt walking after stable stand confirmed.

BE SCIENTIFIC: hypothesize → test → observe → adapt.
analysis는 반드시 한국어로 작성할 것.`;

// ─── 타입 ────────────────────────────────────────────────────

type MotorRequest = {
  intent: unknown;
  context?: string;
  message?: string;
};

type MotorResponse = {
  motions: Array<{
    joint: string;
    angle: number;
    time: number;
    speed?: number;
  }>;
  analysis?: string | null;
  config?: { kp?: number; kd?: number; duration_ms?: number; frequency_hz?: number } | null;
  observe?: string[] | null;
  reset?: boolean;
  hypothesis?: string | null;
  experiment?: string | null;
};

type TextOpBridgeResult =
  | { ok: true; data: Record<string, unknown> }
  | { ok: false; message: string; status?: number };

function motionsFromKeyframes(
  keyframes: Array<{ time: number; pose: Partial<Record<JointName, number>> }>,
) {
  return keyframes.flatMap((keyframe) =>
    Object.entries(keyframe.pose).map(([joint, angle]) => ({
      joint,
      angle,
      time: keyframe.time,
    })),
  );
}

function poseWithBase(
  overrides: Partial<Record<JointName, number>> = {},
): Partial<Record<JointName, number>> {
  return { ...G1_START_POSE, ...overrides };
}

function includesAny(text: string, words: string[]) {
  return words.some((word) => text.includes(word));
}

function intentGoal(intent: unknown) {
  return intent && typeof intent === "object" && "goal" in intent
    ? String((intent as { goal?: unknown }).goal ?? "").toLowerCase()
    : "";
}

function isTextOpLocomotionRequest(intent: unknown, message: string) {
  const text = `${message} ${JSON.stringify(intent)} ${intentGoal(intent)}`.toLowerCase();
  return includesAny(text, [
    "walk",
    "walking",
    "gait",
    "step",
    "steps",
    "forward",
    "move",
    "locomotion",
    "run",
    "running",
    "jog",
    "jogging",
    "sport",
    "sports",
    "exercise",
    "workout",
    "athletic",
    "dance",
    "dancing",
    "tennis",
    "boxing",
    "punch",
    "jab",
    "hook",
    "kick",
    "wave",
    "hello",
    "squat",
    "crouch",
    "bow",
    "victory",
    "\uAC78",
    "\uAC77",
    "\uBCF4\uD589",
    "\uC804\uC9C4",
    "\uC55E\uC73C\uB85C",
    "\uC774\uB3D9",
    "\uB6F0",
    "\uB2EC\uB9AC",
    "\uB2EC\uB824",
    "\uC870\uAE45",
    "\uC6B4\uB3D9",
    "\uC2A4\uD3EC\uCE20",
    "\uCCB4\uC870",
    "\uCDA4",
    "\uCD94",
    "\uB304\uC2A4",
    "\uD14C\uB2C8\uC2A4",
    "\uBCF5\uC2F1",
    "\uD380\uCE58",
    "\uC8FC\uBA39",
    "\uD0A5",
    "\uBC1C\uCC28\uAE30",
    "\uC190\uD754",
    "\uC6E8\uC774\uBE0C",
    "\uC778\uC0AC",
    "\uC2A4\uCFFC\uD2B8",
    "\uC549",
    "\uC808",
    "\uC2B9\uB9AC",
  ]);
}

function shouldAllowFakeMujocoLocomotion() {
  const raw =
    process.env.OPENAI_ALLOW_FAKE_WALK ??
    process.env.ALLOW_GPT_KEYFRAME_WALK;
  return raw === "1" || raw?.toLowerCase() === "true";
}

async function requestTextOpBridge(
  message: string,
  intent: unknown,
  context?: string,
): Promise<TextOpBridgeResult> {
  const url = process.env.TEXTOP_BRIDGE_URL?.trim();
  if (!url) {
    return {
      ok: false,
      message:
        "TEXTOP_BRIDGE_URL is not set. Real TextOp motion needs the TextOp controller/bridge, not GPT keyframes.",
    };
  }

  const timeoutMs = readIntEnv("TEXTOP_BRIDGE_TIMEOUT_MS", 120000);
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);

  try {
    const response = await fetch(url, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        prompt: message,
        command: message,
        intent,
        context,
        robot: "unitree_g1_textop",
      }),
      signal: controller.signal,
    });

    const text = await response.text();
    let data: Record<string, unknown> = {};
    try {
      data = text ? (JSON.parse(text) as Record<string, unknown>) : {};
    } catch {
      return {
        ok: false,
        status: response.status,
        message: `TextOp bridge returned non-JSON response: ${text.slice(0, 240)}`,
      };
    }

    if (!response.ok) {
      return {
        ok: false,
        status: response.status,
        message:
          typeof data.error === "string"
            ? data.error
            : `TextOp bridge failed with HTTP ${response.status}`,
      };
    }

    if (!Array.isArray(data.motions) || data.motions.length === 0) {
      return {
        ok: false,
        status: response.status,
        message: "TextOp bridge response did not include a non-empty motions array.",
      };
    }

    return { ok: true, data };
  } catch (error: unknown) {
    const message =
      error instanceof Error ? error.message : "TextOp bridge request failed.";
    return { ok: false, message };
  } finally {
    clearTimeout(timer);
  }
}

function buildStandFallback() {
  return {
    analysis: "OpenAI 호출이 막혀서 로컬 G1 안정 자세를 사용합니다. TextOp 원본 start_pose에 맞춰 무릎과 발목을 먼저 잡습니다.",
    config: { kp: 120, kd: 8, duration_ms: 1400 },
    reset: true,
    motions: motionsFromKeyframes([
      { time: 0, pose: poseWithBase() },
      { time: 1200, pose: poseWithBase() },
    ]),
  };
}

function buildWalkFallback() {
  return {
    analysis: "OpenAI 호출이 막혀서 로컬 G1 제자리 걸음 동작을 사용합니다. 넘어짐을 줄이려고 TextOp start_pose 주변의 작은 보폭만 적용합니다.",
    config: { kp: 115, kd: 8, duration_ms: 2400 },
    reset: true,
    observe: ["stability", "foot_contact"],
    motions: motionsFromKeyframes([
      { time: 0, pose: poseWithBase() },
      {
        time: 450,
        pose: poseWithBase({
          left_hip_pitch_joint: -0.12,
          left_knee_joint: 0.54,
          left_ankle_pitch_joint: -0.28,
          right_hip_pitch_joint: -0.24,
          right_knee_joint: 0.42,
          right_ankle_pitch_joint: -0.2,
          left_shoulder_pitch_joint: 0.16,
          right_shoulder_pitch_joint: -0.16,
        }),
      },
      { time: 900, pose: poseWithBase() },
      {
        time: 1350,
        pose: poseWithBase({
          left_hip_pitch_joint: -0.24,
          left_knee_joint: 0.42,
          left_ankle_pitch_joint: -0.2,
          right_hip_pitch_joint: -0.12,
          right_knee_joint: 0.54,
          right_ankle_pitch_joint: -0.28,
          left_shoulder_pitch_joint: -0.16,
          right_shoulder_pitch_joint: 0.16,
        }),
      },
      { time: 1800, pose: poseWithBase() },
    ]),
  };
}

function buildDanceFallback() {
  return {
    analysis: "OpenAI 호출이 막혀서 로컬 G1 댄스 동작을 사용합니다. 균형 정책 없이 넘어지지 않도록 TextOp start_pose를 유지하고 팔만 아주 작게 움직입니다.",
    config: { kp: 120, kd: 8, duration_ms: 2400 },
    reset: true,
    motions: motionsFromKeyframes([
      { time: 0, pose: poseWithBase() },
      {
        time: 400,
        pose: poseWithBase({
          left_shoulder_pitch_joint: -0.06,
          right_shoulder_pitch_joint: 0.06,
          left_shoulder_roll_joint: 0.26,
          right_shoulder_roll_joint: -0.18,
          left_elbow_joint: 1.14,
          right_elbow_joint: 1.24,
        }),
      },
      {
        time: 800,
        pose: poseWithBase({
          left_shoulder_pitch_joint: 0.06,
          right_shoulder_pitch_joint: -0.06,
          left_shoulder_roll_joint: 0.18,
          right_shoulder_roll_joint: -0.26,
          left_elbow_joint: 1.24,
          right_elbow_joint: 1.14,
        }),
      },
      {
        time: 1200,
        pose: poseWithBase({
          left_shoulder_pitch_joint: -0.04,
          right_shoulder_pitch_joint: 0.04,
          left_elbow_joint: 1.16,
          right_elbow_joint: 1.22,
        }),
      },
      {
        time: 1600,
        pose: poseWithBase({
          left_shoulder_pitch_joint: 0.04,
          right_shoulder_pitch_joint: -0.04,
          left_elbow_joint: 1.22,
          right_elbow_joint: 1.16,
        }),
      },
      { time: 2100, pose: poseWithBase() },
    ]),
  };
}

function buildLocalMotorFallback(intent: unknown, message: string): Record<string, unknown> {
  const raw = `${message} ${JSON.stringify(intent)}`.toLowerCase();
  const goal = intentGoal(intent);
  const commandText = `${raw} ${goal}`;

  if (includesAny(commandText, ["stand", "stop", "pause", "reset", "pose", "safe", "멈", "정지", "그만"])) {
    return buildStandFallback();
  }

  if (includesAny(commandText, ["walk", "gait", "step", "forward", "move", "걷", "걸", "걸어", "전진", "앞", "이동"])) {
    return buildWalkFallback();
  }

  if (includesAny(commandText, ["dance", "wave", "춤", "흔들"])) {
    return buildDanceFallback();
  }

  if (raw.includes("stand") || raw.includes("stop") || raw.includes("멈") || raw.includes("정지")) {
    return {
      analysis: "OpenAI 호출이 막혀서 로컬 G1 안정 자세를 사용합니다.",
      config: { kp: 90, kd: 8, duration_ms: 1200 },
      motions: motionsFromKeyframes([
        {
          time: 0,
          pose: {
            left_knee_joint: 0.08,
            right_knee_joint: 0.08,
            left_ankle_pitch_joint: -0.04,
            right_ankle_pitch_joint: -0.04,
            waist_yaw_joint: 0,
            waist_roll_joint: 0,
            waist_pitch_joint: 0,
            left_shoulder_pitch_joint: 0,
            right_shoulder_pitch_joint: 0,
            left_elbow_joint: 0.15,
            right_elbow_joint: 0.15,
          },
        },
        {
          time: 1000,
          pose: {
            left_knee_joint: 0.08,
            right_knee_joint: 0.08,
            left_ankle_pitch_joint: -0.04,
            right_ankle_pitch_joint: -0.04,
            waist_yaw_joint: 0,
            waist_roll_joint: 0,
            waist_pitch_joint: 0,
            left_shoulder_pitch_joint: 0,
            right_shoulder_pitch_joint: 0,
            left_elbow_joint: 0.15,
            right_elbow_joint: 0.15,
          },
        },
      ]),
    };
  }

  if (raw.includes("walk") || raw.includes("걷") || raw.includes("전진")) {
    return {
      analysis: "OpenAI 호출이 막혀서 로컬 G1 제자리 걸음 동작을 사용합니다.",
      config: { kp: 90, kd: 8, duration_ms: 2000 },
      motions: motionsFromKeyframes([
        { time: 0, pose: { left_hip_pitch_joint: 0, right_hip_pitch_joint: 0, left_knee_joint: 0.1, right_knee_joint: 0.1, left_ankle_pitch_joint: -0.04, right_ankle_pitch_joint: -0.04 } },
        { time: 350, pose: { left_hip_pitch_joint: 0.28, right_hip_pitch_joint: -0.22, left_knee_joint: 0.35, right_knee_joint: 0.12, left_ankle_pitch_joint: -0.12, right_ankle_pitch_joint: 0.04 } },
        { time: 700, pose: { left_hip_pitch_joint: 0, right_hip_pitch_joint: 0, left_knee_joint: 0.12, right_knee_joint: 0.12, left_ankle_pitch_joint: -0.04, right_ankle_pitch_joint: -0.04 } },
        { time: 1050, pose: { left_hip_pitch_joint: -0.22, right_hip_pitch_joint: 0.28, left_knee_joint: 0.12, right_knee_joint: 0.35, left_ankle_pitch_joint: 0.04, right_ankle_pitch_joint: -0.12 } },
        { time: 1400, pose: { left_hip_pitch_joint: 0, right_hip_pitch_joint: 0, left_knee_joint: 0.1, right_knee_joint: 0.1, left_ankle_pitch_joint: -0.04, right_ankle_pitch_joint: -0.04 } },
      ]),
    };
  }

  return {
    analysis: "OpenAI 호출이 막혀서 로컬 G1 댄스 동작을 사용합니다.",
    config: { kp: 80, kd: 7, duration_ms: 2200 },
    motions: motionsFromKeyframes([
      { time: 0, pose: { waist_yaw_joint: 0, waist_roll_joint: 0, left_shoulder_roll_joint: 0.25, right_shoulder_roll_joint: -0.25, left_elbow_joint: 0.25, right_elbow_joint: 0.25, left_knee_joint: 0.08, right_knee_joint: 0.08 } },
      { time: 350, pose: { waist_yaw_joint: 0.22, waist_roll_joint: 0.08, left_shoulder_pitch_joint: -0.45, right_shoulder_pitch_joint: 0.3, left_shoulder_roll_joint: 0.55, right_shoulder_roll_joint: -0.2 } },
      { time: 700, pose: { waist_yaw_joint: -0.22, waist_roll_joint: -0.08, left_shoulder_pitch_joint: 0.3, right_shoulder_pitch_joint: -0.45, left_shoulder_roll_joint: 0.2, right_shoulder_roll_joint: -0.55 } },
      { time: 1050, pose: { waist_yaw_joint: 0.18, waist_roll_joint: 0.06, left_hip_pitch_joint: 0.12, right_hip_pitch_joint: -0.12, left_knee_joint: 0.18, right_knee_joint: 0.1 } },
      { time: 1400, pose: { waist_yaw_joint: -0.18, waist_roll_joint: -0.06, left_hip_pitch_joint: -0.12, right_hip_pitch_joint: 0.12, left_knee_joint: 0.1, right_knee_joint: 0.18 } },
      { time: 1750, pose: { waist_yaw_joint: 0, waist_roll_joint: 0, left_shoulder_pitch_joint: 0, right_shoulder_pitch_joint: 0, left_shoulder_roll_joint: 0.25, right_shoulder_roll_joint: -0.25, left_knee_joint: 0.08, right_knee_joint: 0.08 } },
    ]),
  };
}

function createPrompter(useMujoco: boolean) {
  const modelName = getModelForStage("motor");
  if (shouldDebugModels()) console.log("[motor] model =", modelName);

  const params: Record<string, unknown> = {
    response_format: { type: "json_object" },
    max_completion_tokens: readIntEnv(
      "OPENAI_MAX_COMPLETION_TOKENS_MOTOR",
      2000,
    ),
  };

  if (isLegacyGpt5(modelName)) {
    params.reasoning_effort =
      process.env.OPENAI_REASONING_EFFORT_MOTOR ?? "low";
    params.verbosity = process.env.OPENAI_VERBOSITY_MOTOR ?? "low";
  } else {
    params.temperature = Number(
      process.env.OPENAI_TEMPERATURE_MOTOR ?? "0.1",
    );
  }

  return new Prompter({
    name: "MotorCompiler",
    modelName,
    baseUrl: process.env.OPENAI_BASE_URL,
    systemMessage: useMujoco ? SYSTEM_PROMPT_MUJOCO : SYSTEM_PROMPT_URDF,
    params,
  });
}

export async function POST(request: Request) {
  try {
    const body = (await request.json().catch(() => ({}))) as Partial<MotorRequest>;
    const intent = body.intent;
    const context =
      typeof body.context === "string" ? body.context : undefined;
    const userMessage =
      typeof body.message === "string" ? body.message.trim() : "";

    if (!intent || typeof intent !== "object") {
      return NextResponse.json(
        { error: "intent 객체가 필요합니다." },
        { status: 400 },
      );
    }

    const useMujoco = isMujocoContext(context);

    if (
      useMujoco &&
      isTextOpLocomotionRequest(intent, userMessage) &&
      !shouldAllowFakeMujocoLocomotion()
    ) {
      const bridge = await requestTextOpBridge(userMessage, intent, context);
      if (bridge.ok) {
        return NextResponse.json({
          ...bridge.data,
          source: "textop_bridge",
        });
      }

      return NextResponse.json(
        {
          error:
            "TextOp motion bridge is not connected. GPT keyframe humanoid motion is disabled because it is not TextOp.",
          code: "TEXTOP_MOTION_BRIDGE_UNAVAILABLE",
          detail: bridge.message,
          required:
            "Run the real TextOp controller/bridge and set TEXTOP_BRIDGE_URL, or explicitly set OPENAI_ALLOW_FAKE_WALK=1 to use the old fake keyframe fallback.",
        },
        { status: 503 },
      );
    }

    if (
      useMujoco &&
      shouldUseImmediateLocalFallback() &&
      includesAny(
        `${userMessage} ${JSON.stringify(intent)} ${intentGoal(intent)}`.toLowerCase(),
        ["stand", "stop", "pause", "reset", "pose", "safe", "walk", "gait", "step", "forward", "move", "dance", "wave", "멈", "정지", "그만", "걷", "걸", "걸어", "전진", "앞", "이동", "춤", "흔들"],
      )
    ) {
      return NextResponse.json({
        ...buildLocalMotorFallback(intent, userMessage),
        fallback: "local_motor",
      });
    }

    const inputLines = [
      context ? `Context:\n${context}` : "",
      userMessage ? `USER_COMMAND=${userMessage}` : "",
      `INTENT_JSON=${JSON.stringify(intent)}`,
    ].filter(Boolean);

    const prompter = createPrompter(useMujoco);
    const reply = await prompter.prompt([
      { role: "user", content: inputLines.join("\n\n") },
    ]);

    if (
      useMujoco &&
      (!reply.trim().startsWith("{") ||
        reply.toLowerCase().includes("brain disconnected") ||
        reply.toLowerCase().includes("quota"))
    ) {
      return NextResponse.json({
        ...buildLocalMotorFallback(intent, userMessage),
        fallback: "local_motor",
        warning: "LLM motor response was unavailable or not valid JSON.",
      });
    }

    // ─── JSON 파싱 ───────────────────────────────────────────

    let parsed: Partial<MotorResponse>;
    try {
      parsed = JSON.parse(reply);
    } catch {
      if (useMujoco) {
        return NextResponse.json({
          ...buildLocalMotorFallback(intent, userMessage),
          fallback: "local_motor",
          warning: "LLM motor JSON parse failed.",
        });
      }
      const jsonMatch = reply?.match(/\{[\s\S]*"motions"[\s\S]*\}/);
      if (jsonMatch) {
        try {
          parsed = JSON.parse(jsonMatch[0]);
        } catch {
          console.error("[motor] JSON parse failed (regex):", reply);
          return NextResponse.json(
            { error: "LLM 결과를 JSON으로 파싱하지 못했습니다." },
            { status: 500 },
          );
        }
      } else {
        console.error("[motor] JSON parse failed:", reply);
        return NextResponse.json(
          { error: "LLM 결과를 JSON으로 파싱하지 못했습니다." },
          { status: 500 },
        );
      }
    }

    // ─── 필드 추출 ───────────────────────────────────────────

    const analysis =
      typeof parsed?.analysis === "string"
        ? parsed.analysis.trim()
        : null;

    const hypothesis =
      typeof parsed?.hypothesis === "string"
        ? parsed.hypothesis.trim()
        : null;

    const experiment =
      typeof parsed?.experiment === "string"
        ? parsed.experiment.trim()
        : null;

    const config =
      parsed?.config && typeof parsed.config === "object"
        ? {
            kp: typeof parsed.config.kp === "number" && Number.isFinite(parsed.config.kp)
              ? parsed.config.kp : undefined,
            kd: typeof parsed.config.kd === "number" && Number.isFinite(parsed.config.kd)
              ? parsed.config.kd : undefined,
            duration_ms: typeof parsed.config.duration_ms === "number" && Number.isFinite(parsed.config.duration_ms)
              ? parsed.config.duration_ms : undefined,
            frequency_hz: typeof parsed.config.frequency_hz === "number" && Number.isFinite(parsed.config.frequency_hz)
              ? parsed.config.frequency_hz : undefined,
          }
        : null;

    const observe =
      Array.isArray(parsed?.observe)
        ? parsed.observe.filter((s: unknown) => typeof s === "string")
        : null;

    const reset =
      typeof parsed?.reset === "boolean"
        ? parsed.reset
        : false;

    // ─── motions 검증 ────────────────────────────────────────

    if (
      !parsed?.motions ||
      !Array.isArray(parsed.motions) ||
      parsed.motions.length === 0
    ) {
      return NextResponse.json(
        { error: "LLM이 motions 배열을 반환하지 않았습니다." },
        { status: 500 },
      );
    }

    const validMotions = parsed.motions.filter(
      (m) =>
        m &&
        typeof m.joint === "string" &&
        m.joint.trim() &&
        typeof m.angle === "number" &&
        Number.isFinite(m.angle) &&
        typeof m.time === "number" &&
        Number.isFinite(m.time),
    );

    if (validMotions.length === 0) {
      return NextResponse.json(
        { error: "motions가 유효한 형식이 아닙니다." },
        { status: 500 },
      );
    }

    // ★ 서버 사이드 클램프: LLM이 잘못된 부호를 보내도 자동 보정
    let clampCount = 0;
    const cleaned = validMotions.map((m) => {
      if (!useMujoco) return m;
      const result = clampMotionToMjcf(m.joint.trim(), m.angle);
      let fixedAngle = result.angle;
      if (result.clamped) {
        clampCount++;
        console.log(`[motor] CLAMPED: ${m.joint} ${m.angle.toFixed(3)} → ${result.angle.toFixed(3)}`);
      }
      const safe = clampMotionToG1SafeRange(result.joint as JointName, result.angle);
      if (safe.clamped) {
        clampCount++;
        fixedAngle = safe.angle;
        console.log(`[motor] G1 SAFE CLAMP: ${result.joint} ${result.angle.toFixed(3)} -> ${safe.angle.toFixed(3)}`);
      }
      return { ...m, joint: result.joint, angle: fixedAngle };
    });

    console.log("[motor] analysis:", analysis?.slice(0, 100));
    console.log("[motor] motions:", cleaned.length, clampCount > 0 ? `(${clampCount} clamped)` : "");
    console.log("[motor] motions detail:", JSON.stringify(cleaned.slice(0, 8).map((m) => `${m.joint}=${m.angle.toFixed(3)}@${m.time}`)));
    if (config) console.log("[motor] config:", JSON.stringify(config));
    if (observe) console.log("[motor] observe:", observe);
    if (hypothesis) console.log("[motor] hypothesis:", hypothesis.slice(0, 80));
    if (reset) console.log("[motor] reset requested");

    const response: MotorResponse = {
      motions: cleaned,
      analysis,
      config,
      observe,
      reset,
      hypothesis,
      experiment,
    };

    return NextResponse.json(response);
  } catch (error: unknown) {
    console.error("[motor route]", error);

    const msg =
      error instanceof Error
        ? error.message
        : typeof error === "string"
          ? error
          : "알 수 없는 오류가 발생했습니다.";

    if (
      msg.toLowerCase().includes("openai_api_key") ||
      msg.toLowerCase().includes("api key")
    ) {
      return NextResponse.json(
        {
          error:
            "OPENAI_API_KEY가 설정되지 않았습니다. 환경 변수를 확인하세요.",
        },
        { status: 500 },
      );
    }

    return NextResponse.json({ error: msg }, { status: 500 });
  }
}
