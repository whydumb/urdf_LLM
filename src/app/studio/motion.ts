// Times are integer milliseconds. Joint values use radians or metres throughout.
export type Joint = { name: string; min: number; max: number; linear?: boolean };
export type Frame = { time: number; q: number[] };
export type Clip = { name: string; duration: number; frames: Frame[] };
export type Rig = { id: string; name: string; joints: Joint[] };
export type Choice = { id: string; label: string; seconds: number; clip?: Clip; category?: string };
export const clamp = (x: number, min: number, max: number) => Math.min(max, Math.max(min, x));
export const rad = Math.PI / 180;
export const limit = (joint: Joint, x: number) => clamp(x, joint.min, joint.max);

export function sample(frames: Frame[], t: number): number[] {
  const i = frames.findIndex((f) => f.time >= t);
  if (i < 0) return frames[frames.length - 1].q;
  const b = frames[i];
  if (!i || b.time === t) return b.q;
  const a = frames[i - 1];
  const u = (t - a.time) / (b.time - a.time);
  const w = u * u * (3 - 2 * u);
  return a.q.map((v, k) => v + (b.q[k] - v) * w);
}

export function put(clip: Clip, t: number, q: number[]): Clip {
  const time = clamp(Math.round(t), 0, clip.duration);
  const frames = clip.frames.filter((f) => f.time !== time);
  frames.push({ time, q: q.slice() });
  frames.sort((a, b) => a.time - b.time);
  return { ...clip, frames };
}

export function serialize(rig: Rig, clip: Clip) {
  return { format: "urdf_LLM.motion/1", robot: rig.id, joints: rig.joints.map((j) => j.name), ...clip };
}

export function parseMotion(raw: unknown, rig: Rig): Clip {
  if (!raw || typeof raw !== "object") throw Error("동작 파일을 확인해 주세요.");
  const c = raw as ReturnType<typeof serialize>;
  if (
    c.format !== "urdf_LLM.motion/1" ||
    c.robot !== rig.id ||
    JSON.stringify(c.joints) !== JSON.stringify(rig.joints.map((j) => j.name))
  ) {
    throw Error("현재 모델과 동작 파일의 관절 구성이 다릅니다.");
  }
  if (
    typeof c.name !== "string" ||
    !c.name.trim() ||
    !Number.isInteger(c.duration) ||
    c.duration < 100 ||
    c.duration > 300000 ||
    !Array.isArray(c.frames) ||
    !c.frames.length ||
    c.frames.length > 10000
  )
    throw Error("지원하지 않는 동작 형식입니다.");
  let last = -1;
  const frames = c.frames.map((f) => {
    if (
      !f ||
      !Number.isInteger(f.time) ||
      f.time <= last ||
      f.time > c.duration ||
      !Array.isArray(f.q) ||
      f.q.length !== rig.joints.length ||
      f.q.some((x, i) => !Number.isFinite(x) || limit(rig.joints[i], x) !== x)
    ) {
      throw Error("키프레임 시간이나 관절 범위를 확인해 주세요.");
    }
    last = f.time;
    return { time: f.time, q: f.q.slice() };
  });
  return { name: c.name.trim().slice(0, 60), duration: c.duration, frames };
}

export function blank(rig: Rig, name = "새 동작"): Clip {
  return { name, duration: 4000, frames: [{ time: 0, q: rig.joints.map((j) => limit(j, 0)) }] };
}

// These are editable kinematic examples for the repository's g1_29dof.xml.
export function presets(rig: Rig): Choice[] {
  if (rig.id !== "g1") return [];
  const pose = (v: Record<string, number>) =>
    rig.joints.map((j) => limit(j, (v[j.name.replace(/_joint$/, "")] ?? 0) * rad));
  const home = {
    left_shoulder_roll: 10,
    right_shoulder_roll: -10,
    left_elbow: 73,
    right_elbow: 73,
    left_shoulder_pitch: -6,
    right_shoulder_pitch: -6,
  };
  const wave = {
    ...home,
    right_shoulder_pitch: -78,
    right_shoulder_roll: -64,
    right_elbow: 5,
    right_shoulder_yaw: -46,
    right_wrist_roll: 74,
    left_elbow: 54,
    waist_yaw: 4,
  };
  const reach = {
    ...home,
    left_shoulder_pitch: -48,
    right_shoulder_pitch: -48,
    right_elbow: 45,
    left_elbow: 45,
    left_shoulder_roll: 4,
    right_shoulder_roll: -4,
  };
  const stretch = {
    ...home,
    left_shoulder_roll: 88,
    right_shoulder_roll: -88,
    left_elbow: 90,
    right_elbow: 90,
  };
  const bend = {
    ...home,
    left_hip_pitch: -47,
    right_hip_pitch: -47,
    left_knee: 82,
    right_knee: 82,
    left_ankle_pitch: -35,
    right_ankle_pitch: -35,
    left_elbow: 18,
    right_elbow: 18,
  };
  const make = (id: string, label: string, steps: [number, Record<string, number>][]): Choice => {
    const frames = steps.map(([time, v]) => ({ time, q: pose(v) }));
    const duration = frames[frames.length - 1].time;
    return { id, label, seconds: duration / 1000, clip: { name: label, duration, frames } };
  };
  return [
    make("wave", "손 흔들기", [
      [0, home],
      [900, wave],
      [1450, { ...wave, right_shoulder_yaw: -18 }],
      [2000, wave],
      [2550, { ...wave, right_shoulder_yaw: -18 }],
      [3100, wave],
      [4000, home],
    ]),
    make("bow", "인사하기", [
      [0, home],
      [950, { ...home, waist_pitch: 28 }],
      [1500, { ...home, waist_pitch: 28 }],
      [2500, home],
    ]),
    make("stretch", "양팔 펼치기", [
      [0, home],
      [1400, stretch],
      [2400, stretch],
      [3800, home],
    ]),
    make("reach", "앞으로 뻗기", [
      [0, home],
      [1000, reach],
      [2000, { ...reach, waist_pitch: 12 }],
      [3200, home],
    ]),
    make("turn", "상체 회전", [
      [0, home],
      [1200, { ...home, waist_yaw: -48 }],
      [3000, { ...home, waist_yaw: 48 }],
      [4200, home],
    ]),
    make("squat", "스쿼트", [
      [0, home],
      [1200, bend],
      [1800, bend],
      [3000, home],
    ]),
  ];
}

export async function darwinClip(item: Choice, rig: Rig): Promise<Clip> {
  const res = await fetch("/agent-test/motions/" + encodeURIComponent(item.id) + ".json");
  if (!res.ok) throw Error("동작을 열지 못했습니다.");
  const data: { fps: number; joints: string[]; q: number[][] } = await res.json();
  const indices = rig.joints.map((j) => data.joints.indexOf(j.name));
  if (indices.includes(-1)) throw Error("DARwIn 관절 순서를 확인하세요.");
  const frames = data.q.map((row, k) => ({
    time: Math.round((k * 1000) / data.fps),
    q: indices.map((idx, i) => limit(rig.joints[i], row[idx])),
  }));
  return { name: item.label, duration: frames[frames.length - 1].time, frames };
}

const labels: Record<string, string> = {
  shoulder_pitch: "어깨 피치",
  shoulder_roll: "어깨 롤",
  shoulder_yaw: "어깨 요",
  elbow: "팔꿈치",
  wrist_pitch: "손목 피치",
  wrist_roll: "손목 롤",
  wrist_yaw: "손목 요",
  hip_pitch: "고관절 피치",
  hip_roll: "고관절 롤",
  hip_yaw: "고관절 요",
  knee: "무릎",
  ankle_pitch: "발목 피치",
  ankle_roll: "발목 롤",
  waist_yaw: "허리 요",
  waist_pitch: "허리 피치",
  waist_roll: "허리 롤",
  head_pan: "머리 회전",
  head_tilt: "머리 기울기",
};
export function describe(name: string) {
  const part = name
    .replace(/^(right|left|l|r)_/, "")
    .replace(/_joint$/, "")
    .replace(/^sho_/, "shoulder_")
    .replace(/^el$/, "elbow")
    .replace(/^ank_/, "ankle_");
  const side = /^(r|right)_/.test(name) ? "오른" : /^(l|left)_/.test(name) ? "왼" : "";
  const group = !side
    ? /^(waist|head)/.test(name)
      ? "몸통 · 머리"
      : "기타 관절"
    : side + (/^(hip|ankle|knee)/.test(part) ? "다리" : "팔");
  return { label: labels[part] ?? name, group };
}
