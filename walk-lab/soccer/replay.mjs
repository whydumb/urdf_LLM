import { pitch, bytes } from "./pitch.mjs";
const el = (id) => document.getElementById(id);
const data = JSON.parse(el("trials").textContent);
const stride = (data.bodies.length + 1) * 7;
const decoded = new Map();
async function track(index) {
  if (decoded.has(index)) return decoded.get(index);
  const stream = new Blob([bytes(data.records[index])])
    .stream()
    .pipeThrough(new DecompressionStream("deflate"));
  const poses = new Int16Array(await new Response(stream).arrayBuffer());
  for (let i = stride; i < poses.length; i++) poses[i] += poses[i - stride];
  decoded.set(index, poses);
  return poses;
}
const showError = (err) => {
  el("error").hidden = false;
  el("error").textContent = "Replay requires WebGL 2 and a recent browser. " + err.message;
};
function main() {
  const scene = pitch(el("scene"), data);
  const choices = { id: "touch", mm: 145, mode: "adjusted", side: "R" };
  const titles = { drive: "Driven pass", touch: "Short pass", feint: "Feint & pass" };
  const params = new URLSearchParams(location.search);
  for (const key in choices) {
    const value = params.get(key);
    if (data.rows.some((r) => String(r[key]) === value)) choices[key] = key === "mm" ? Number(value) : value;
  }
  let split = !params.has("mode");
  const auto = !matchMedia("(prefers-reduced-motion: reduce)").matches && !params.has("pause");
  let row,
    poses,
    fixed,
    stop,
    stamp,
    time = 0,
    sequence = 0,
    playing = false,
    raf = 0,
    strike = 0;
  function loop(now) {
    if (!playing) return;
    const dt = Math.max(0, (now - stamp) / 1000);
    stamp = now;
    seek((time + dt * Number(el("rate").value)) % stop);
    raf = requestAnimationFrame(loop);
  }
  function play(next) {
    cancelAnimationFrame(raf);
    playing = next && !!poses;
    el("play").setAttribute("aria-label", playing ? "Pause" : "Play");
    el("symbol").setAttribute("d", playing ? "M5 4H10V20H5ZM14 4H19V20H14Z" : "M6 3 21 12 6 21Z");
    if (playing) {
      stamp = performance.now();
      raf = requestAnimationFrame(loop);
    }
  }
  function seek(t) {
    if (!poses) return;
    time = Math.min(stop, Math.max(0, t));
    const f = time / data.dt,
      i = Math.min(poses.length / stride - 2, Math.floor(f));
    scene.sample(poses, i, f - i, split ? fixed : null);
    el("time").value = Math.round(time * 1000);
    el("time").style.setProperty("--t", (time / stop) * 100 + "%");
    el("clock").textContent = time.toFixed(2) + " / " + stop.toFixed(2);
    const delay = row.id === "feint" ? 0.9 : 0;
    const phase =
      time < 1
        ? "Set stance"
        : time < 1 + delay
          ? "Body feint"
          : time < 2.14 + delay
            ? "Weight shift"
            : time < strike - 0.12
              ? "Backswing"
              : time < strike + 0.2
                ? "Strike"
                : time < 4.5 + delay
                  ? "Recovery"
                  : "Hold";
    el("phaseText").textContent = phase;
  }
  async function select(key, value) {
    const seq = ++sequence;
    play(false);
    if (key === "mode") split = false;
    if (key === "both") {
      split = true;
      choices.mode = "adjusted";
    } else if (key) choices[key] = value;
    const { side, id, mm, mode } = choices;
    const pair = data.rows.filter((r) => r.side === side && r.id === id && r.mm === mm);
    const next = pair.find((r) => r.mode === mode);
    const [values, reference] = await Promise.all([track(next.index),track(pair.find(r=>r.mode==="fixed").index)]);
    if (seq !== sequence) return;
    poses = values;
    fixed = reference;
    el("both").setAttribute("aria-pressed", String(split));
    el("stage").classList.toggle("paired",split);
    el("scores").hidden = !split;
    document.querySelectorAll(".metricMode").forEach(node => node.textContent=(mode==="fixed"?"Fixed":"Adjusted")+" peak");
    if (/^https?:$/.test(location.protocol)) {
      const url = new URL(location.href);
      for (const [key,val] of Object.entries(choices)) url.searchParams.set(key,String(val));
      if (split) url.searchParams.delete("mode");
      history.replaceState(null,"",url);
    }
    row = next;
    stop = (poses.length / stride - 1) * data.dt;
    strike = row.onset ?? pair.find((r) => r.onset)?.onset ?? 3;
    el("edit").href = "/studio?soccer=" + id + "-" + side.toLowerCase();
    el("edit").title = "Open the nominal 115 mm reference motion";
    el("name").textContent = titles[id];
    el("tag").textContent = (side === "L" ? "LEFT" : "RIGHT") + " FOOT  ·  " + mode.toUpperCase();
    el("speed").textContent = next.peak.toFixed(2);
    el("tilt").textContent = next.maxTilt.toFixed(1);
    el("time").max = Math.round(stop * 1000);
    el("jump").style.left = (strike / stop) * 100 + "%";
    for (const k in choices)
      document
        .querySelectorAll("[data-" + k + "]")
        .forEach((btn) => btn.setAttribute("aria-pressed", String(btn.dataset[k] === String(choices[k]))));
    for (const r of pair) {
      const btn = document.querySelector('[data-mode="' + r.mode + '"]');
      btn.querySelector("b").style.width = Math.max(0, Math.min(100, (r.forward / 0.27) * 100)) + "%";
      btn.querySelector("strong").textContent =
        r.onset === null ? "Miss" : (r.forward * 100).toFixed(1) + " cm";
      el(r.mode==="fixed"?"before":"after").textContent = btn.querySelector("strong").textContent;
    }
    seek(auto ? (id === "feint" ? 1 : 1.58) : strike + 0.09);
    play(auto);
    document.body.dataset.ready = String(seq);
  }
  for (const mm of data.starts) {
    const b = document.createElement("button");
    b.textContent = b.dataset.mm = String(mm);
    el("positions").append(b);
  }
  for (const key in choices)
    document.querySelectorAll("[data-" + key + "]").forEach((b) => {
      b.onclick = () => select(key, key === "mm" ? Number(b.dataset.mm) : b.dataset[key]).catch(showError);
    });
  for (const m of ["fixed", "adjusted"]) {
    const subset = data.rows.filter((r) => r.mode === m);
    el(m).textContent = subset.filter((r) => r.hit).length + "/" + subset.length;
  }
  el("both").onclick=()=>select("both").catch(showError);
  el("motions").hidden = el("edit").hidden = !/^https?:$/.test(location.protocol);
  el("play").onclick = () => play(!playing);
  el("reset").onclick = () => {
    seek(0);
    play(true);
  };
  el("jump").onclick = () => {
    play(false);
    seek(strike);
  };
  el("time").oninput = (e) => {
    play(false);
    seek(Number(e.target.value) / 1000);
  };
  window.addEventListener("keydown", (e) => {
    if (el("method").open || e.target.closest("button,input,select,a")) return;
    if (e.code === "Space") {
      e.preventDefault();
      play(!playing);
    }
    if (e.key === "ArrowRight" || e.key === "ArrowLeft") {
      e.preventDefault();
      play(false);
      seek(time + (e.key === "ArrowRight" ? 1 : -1) * data.dt);
    }
  });
  document.querySelectorAll("[data-camera]").forEach(
    (b) =>
      (b.onclick = () => {
        scene.setView(b.dataset.camera);
        document
          .querySelectorAll("[data-camera]")
          .forEach((btn) => btn.setAttribute("aria-pressed", String(b === btn)));
      }),
  );
  select().catch(showError);
}
el("about").onclick = () => el("method").showModal();
el("close").onclick = () => el("method").close();
el("csv").onclick = () => {
  const a = document.createElement("a");
  a.download = "darwin-soccer-results.csv";
  a.href = URL.createObjectURL(new Blob([data.csv], { type: "text/csv" }));
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 5000);
};
try {
  main();
} catch (e) {
  showError(e);
}
