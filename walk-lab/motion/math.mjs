// Small vector / quaternion helpers (quaternions are [w, x, y, z], as in MuJoCo).
export const add = (a, b) => [a[0] + b[0], a[1] + b[1], a[2] + b[2]];
export const sub = (a, b) => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
export const scale = (a, s) => [a[0] * s, a[1] * s, a[2] * s];
export const dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
export const cross = (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
export const norm = (a) => Math.hypot(a[0], a[1], a[2]);
export const unit = (a) => scale(a, 1 / (norm(a) || 1));
export const lerp = (a, b, t) => a.map((v, i) => v + (b[i] - v) * t);
export const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v));
export const smoothstep = (t) => { t = clamp(t, 0, 1); return t * t * (3 - 2 * t); };

export function qmul(a, b) {
  return [
    a[0] * b[0] - a[1] * b[1] - a[2] * b[2] - a[3] * b[3],
    a[0] * b[1] + a[1] * b[0] + a[2] * b[3] - a[3] * b[2],
    a[0] * b[2] - a[1] * b[3] + a[2] * b[0] + a[3] * b[1],
    a[0] * b[3] + a[1] * b[2] - a[2] * b[1] + a[3] * b[0],
  ];
}
export const qconj = (q) => [q[0], -q[1], -q[2], -q[3]];
export function qrot(q, v) {
  const r = qmul(qmul(q, [0, v[0], v[1], v[2]]), qconj(q));
  return [r[1], r[2], r[3]];
}
export const qx = (a) => [Math.cos(a / 2), Math.sin(a / 2), 0, 0];
export const qy = (a) => [Math.cos(a / 2), 0, Math.sin(a / 2), 0];
export const qz = (a) => [Math.cos(a / 2), 0, 0, Math.sin(a / 2)];
export const qnorm = (q) => { const n = Math.hypot(...q) || 1; return q.map((v) => v / n); };
export function slerp(a, b, t) {
  let d = a[0] * b[0] + a[1] * b[1] + a[2] * b[2] + a[3] * b[3];
  if (d < 0) { b = b.map((v) => -v); d = -d; }
  if (d > 0.9995) return qnorm(lerp(a, b, t));
  const th = Math.acos(d), s = Math.sin(th);
  return a.map((v, i) => (v * Math.sin((1 - t) * th) + b[i] * Math.sin(t * th)) / s);
}
// rotation (axis * angle) taking qc to qt, in the frame both are expressed in
export function rotErr(qt, qc) {
  let e = qmul(qt, qconj(qc));
  if (e[0] < 0) e = e.map((v) => -v);
  const s = Math.hypot(e[1], e[2], e[3]);
  if (s < 1e-9) return [0, 0, 0];
  const a = 2 * Math.atan2(s, e[0]);
  return [e[1] / s * a, e[2] / s * a, e[3] / s * a];
}
export const yawOf = (q) => Math.atan2(2 * (q[0] * q[3] + q[1] * q[2]), 1 - 2 * (q[2] * q[2] + q[3] * q[3]));
// quaternion from an orthonormal basis given as the columns x, y, z
export function quatFromBasis(x, y, z) {
  const m00 = x[0], m11 = y[1], m22 = z[2], tr = m00 + m11 + m22;
  let q;
  if (tr > 0) { const s = Math.sqrt(tr + 1) * 2; q = [0.25 * s, (y[2] - z[1]) / s, (z[0] - x[2]) / s, (x[1] - y[0]) / s]; }
  else if (m00 > m11 && m00 > m22) { const s = Math.sqrt(1 + m00 - m11 - m22) * 2; q = [(y[2] - z[1]) / s, 0.25 * s, (y[0] + x[1]) / s, (z[0] + x[2]) / s]; }
  else if (m11 > m22) { const s = Math.sqrt(1 + m11 - m00 - m22) * 2; q = [(z[0] - x[2]) / s, (y[0] + x[1]) / s, 0.25 * s, (z[1] + y[2]) / s]; }
  else { const s = Math.sqrt(1 + m22 - m00 - m11) * 2; q = [(x[1] - y[0]) / s, (z[0] + x[2]) / s, (z[1] + y[2]) / s, 0.25 * s]; }
  return qnorm(q);
}
// Solve A x = b (small dense, partial pivoting).
export function solve(A, b) {
  const n = b.length, M = A.map((r, i) => [...r, b[i]]);
  for (let c = 0; c < n; c++) {
    let p = c;
    for (let r = c + 1; r < n; r++) if (Math.abs(M[r][c]) > Math.abs(M[p][c])) p = r;
    [M[c], M[p]] = [M[p], M[c]];
    for (let r = c + 1; r < n; r++) {
      const f = M[r][c] / (M[c][c] || 1e-12);
      for (let k = c; k <= n; k++) M[r][k] -= f * M[c][k];
    }
  }
  const x = new Array(n).fill(0);
  for (let r = n - 1; r >= 0; r--) {
    let s = M[r][n];
    for (let k = r + 1; k < n; k++) s -= M[r][k] * x[k];
    x[r] = s / (M[r][r] || 1e-12);
  }
  return x;
}
// Damped least squares step for a residual function f(q) -> number[] (numeric Jacobian).
export function dlsSolve(f, q, { iters = 20, lambda = 1e-4, maxStep = 0.25, clampQ = (x) => x, tol = 1e-5 } = {}) {
  for (let it = 0; it < iters; it++) {
    const e = f(q);
    if (Math.hypot(...e) < tol) break;
    const n = q.length, J = [];
    for (let i = 0; i < n; i++) {
      const dq = q.slice(); dq[i] += 1e-5;
      const e2 = f(dq);
      J.push(e2.map((v, k) => (e[k] - v) * 1e5)); // d(model)/dq: residual = target - model
    }
    const A = [...Array(n)].map((_, r) => [...Array(n)].map((_, c) => J[r].reduce((s, v, k) => s + v * J[c][k], r === c ? lambda : 0)));
    const b = J.map((col) => col.reduce((s, v, k) => s + v * e[k], 0));
    let d = solve(A, b);
    const m = Math.max(...d.map(Math.abs));
    if (m > maxStep) d = d.map((v) => (v * maxStep) / m);
    q = clampQ(q.map((v, i) => v + d[i]));
  }
  return q;
}
