// search vector (degrees, ph1, STRIDE) -> ZmpWalk params
const r3 = (x) => +x.toFixed(3);
export const VIDEO_BASE = { footY: 0.040, stanceLimitY: [0.08, 0.20], armElbow: 0.44, headLevel: 0.8, velLimitX: [-0.03, 0.15], stanceLimitX: [-0.16, 0.16] };
export function toParams(v, base = VIDEO_BASE) {
  const p = { ...base };
  for (const [k, x] of Object.entries(v)) if (!["STRIDE", "bodyTiltDeg", "ph1"].includes(k)) p[k] = r3(x);
  if ("bodyTiltDeg" in v) p.bodyTilt = r3(v.bodyTiltDeg * Math.PI / 180);
  if ("ph1" in v) p.phSingle = [r3(v.ph1), r3(1 - v.ph1)];
  return p;
}
