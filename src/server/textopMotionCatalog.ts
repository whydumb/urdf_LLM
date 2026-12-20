import { existsSync, readdirSync } from "fs";
import path from "path";

export type TextOpMotionSelection = {
  motionUrl?: string;
  label: string;
  motionId?: string;
  source: "artifact" | "public_default" | "unsupported";
  score: number;
  error?: string;
};

type MotionEntry = {
  id: string;
  name: string;
};

type MotionGroup = {
  label: string;
  words: string[];
  include: string[];
  prefer?: string[];
  exclude?: string[];
};

const ARTIFACT_ROOT = path.join(
  process.cwd(),
  "TextOp-main",
  "TextOpTracker",
  "artifacts",
  "Data10k-open",
);

const DEFAULT_MOTION_URL = "/textop/motion.npz";

const UNSUPPORTED_HIGH_RISK_WORDS = [
  "front roll",
  "forward roll",
  "somersault",
  "flip",
  "cartwheel",
  "tumble",
  "\uC55E\uAD6C\uB974\uAE30",
  "\uB4A4\uAD6C\uB974\uAE30",
  "\uAD6C\uB974\uAE30",
  "\uD50C\uB9BD",
  "\uC81C\uBE44\uB3CC\uAE30",
];

const MOTION_GROUPS: MotionGroup[] = [
  {
    label: "dance",
    words: ["dance", "dancing", "\uCDA4", "\uCD94", "\uB304\uC2A4"],
    include: ["dance"],
    prefer: ["dance1"],
  },
  {
    label: "tennis",
    words: ["tennis", "\uD14C\uB2C8\uC2A4"],
    include: ["tennis"],
    prefer: ["tennis_forehand", "tennis_smash"],
  },
  {
    label: "boxing",
    words: [
      "boxing",
      "punch",
      "jab",
      "hook",
      "\uBCF5\uC2F1",
      "\uD380\uCE58",
      "\uC8FC\uBA39",
    ],
    include: ["punch", "jab", "cross", "hook", "uppercut"],
    prefer: ["jableft", "jabright", "crossleft", "crossright"],
    exclude: ["pickupbox", "putdownbox", "boxlift"],
  },
  {
    label: "kick",
    words: ["kick", "\uD0A5", "\uBC1C\uCC28\uAE30", "\uD0DC\uAD8C"],
    include: ["kick", "martialartskicks"],
    prefer: ["kick"],
  },
  {
    label: "wave",
    words: ["wave", "hello", "\uC190\uD754", "\uC6E8\uC774\uBE0C", "\uC778\uC0AC"],
    include: ["wave"],
    prefer: ["wave_both", "wave_left", "wave_right"],
  },
  {
    label: "run",
    words: [
      "run",
      "running",
      "jog",
      "jogging",
      "\uB2EC\uB9AC",
      "\uB2EC\uB824",
      "\uB6F0",
      "\uC870\uAE45",
    ],
    include: ["run", "jog"],
    prefer: ["standtorun", "normal_jog", "walking_run"],
    exclude: ["turn", "backwards", "pickupbox", "putdownbox", "box"],
  },
  {
    label: "exercise",
    words: ["sport", "sports", "exercise", "workout", "\uC6B4\uB3D9", "\uC2A4\uD3EC\uCE20", "\uCCB4\uC870"],
    include: ["warmup", "squat", "jog", "run", "stomp"],
    prefer: ["warmup", "normal_jog", "squat"],
    exclude: ["lie", "fall"],
  },
  {
    label: "squat",
    words: ["squat", "crouch", "\uC2A4\uCFFC\uD2B8", "\uC575\uC544", "\uC549"],
    include: ["squat", "crouch"],
    prefer: ["squat01", "crouch"],
  },
  {
    label: "bow",
    words: ["bow", "\uC808"],
    include: ["bow"],
    prefer: ["walktobow", "bowtoready"],
  },
  {
    label: "victory",
    words: ["victory", "\uC2B9\uB9AC"],
    include: ["victory"],
    prefer: ["victory1", "victory2"],
  },
  {
    label: "walk",
    words: [
      "walk",
      "walking",
      "gait",
      "step",
      "steps",
      "forward",
      "\uAC78",
      "\uAC77",
      "\uBCF4\uD589",
      "\uC804\uC9C4",
      "\uC55E\uC73C\uB85C",
    ],
    include: ["walk", "walking"],
    prefer: ["standtowalk", "walking_forward", "walk1"],
    exclude: ["back", "backwards", "turn", "pickupbox", "putdownbox", "box", "skip", "hop", "crouch", "sidestep"],
  },
];

let cachedMotions: MotionEntry[] | null = null;

function artifactMotionUrl(id: string) {
  return `/api/textop-motion/file?id=${encodeURIComponent(id)}`;
}

function normalizeText(value: unknown) {
  return String(value ?? "").toLowerCase();
}

function queryText(message: string, intent?: unknown) {
  return `${message} ${JSON.stringify(intent ?? "")}`.toLowerCase();
}

function asciiTokens(text: string) {
  return text
    .toLowerCase()
    .split(/[^a-z0-9]+/g)
    .filter((token) => token.length >= 3);
}

export function listTextOpArtifactMotions() {
  if (cachedMotions) return cachedMotions;
  if (!existsSync(ARTIFACT_ROOT)) {
    cachedMotions = [];
    return cachedMotions;
  }

  cachedMotions = readdirSync(ARTIFACT_ROOT, { withFileTypes: true })
    .filter((entry) => entry.isDirectory())
    .map((entry) => entry.name)
    .filter((id) => existsSync(path.join(ARTIFACT_ROOT, id, "motion.npz")))
    .map((id) => ({ id, name: id.toLowerCase() }));

  return cachedMotions;
}

function detectGroup(text: string) {
  return MOTION_GROUPS.find((group) =>
    group.words.some((word) => text.includes(word)),
  );
}

function scoreMotion(entry: MotionEntry, group: MotionGroup | undefined, tokens: string[]) {
  let score = 0;
  const name = entry.name;

  if (group) {
    for (const word of group.include) {
      if (name.includes(word)) score += 80;
    }
    for (const word of group.prefer ?? []) {
      if (name.includes(word)) score += 18;
    }
    for (const word of group.exclude ?? []) {
      if (name.includes(word)) score -= 35;
    }
  }

  for (const token of tokens) {
    if (name.includes(token)) score += 5;
  }

  if (name.includes("standto")) score += 4;
  if (name.includes("t2") || name.includes("t3")) score -= 2;
  return score;
}

export function selectTextOpArtifactMotion(
  message: string,
  intent?: unknown,
): TextOpMotionSelection {
  const text = queryText(message, intent);
  if (UNSUPPORTED_HIGH_RISK_WORDS.some((word) => text.includes(word))) {
    return {
      label: "unsupported",
      source: "unsupported",
      score: 0,
      error:
        "No front-roll/somersault TextOp reference motion is installed. Refusing to substitute a walking motion.",
    };
  }

  const group = detectGroup(text);
  const tokens = asciiTokens(text);
  const motions = listTextOpArtifactMotions();

  let best: MotionEntry | null = null;
  let bestScore = Number.NEGATIVE_INFINITY;

  for (const motion of motions) {
    const score = scoreMotion(motion, group, tokens);
    if (
      score > bestScore ||
      (score === bestScore && best && motion.name.length < best.name.length)
    ) {
      best = motion;
      bestScore = score;
    }
  }

  if (!best || bestScore <= 0) {
    return {
      motionUrl: DEFAULT_MOTION_URL,
      label: "default",
      source: "public_default",
      score: 0,
    };
  }

  return {
    motionUrl: artifactMotionUrl(best.id),
    label: group?.label ?? "matched",
    motionId: best.id,
    source: "artifact",
    score: bestScore,
  };
}

export function resolveTextOpArtifactMotionFile(id: string | null) {
  if (!id || id !== path.basename(id) || id.includes("..")) return null;

  const root = path.resolve(ARTIFACT_ROOT);
  const file = path.resolve(root, id, "motion.npz");
  if (!file.startsWith(`${root}${path.sep}`)) return null;
  if (!existsSync(file)) return null;
  return file;
}
