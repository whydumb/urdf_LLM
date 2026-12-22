import { stage } from "./stage.mjs";

const el = (id) => document.getElementById(id);
const all = (q) => document.querySelectorAll(q);
const params = new URLSearchParams(location.search);
const normalize = (s) => s.toLowerCase().replace(/[\s_·-]/g, "");
const reduce = matchMedia("(prefers-reduced-motion: reduce)").matches;
const viewer = document.querySelector(".viewer");
const progress = document.querySelector("progress");
const names = {
  dance: "춤",
  emote: "감정 표현",
  talk: "대화",
  idle: "서 있기",
  idle_break: "두리번",
  turn: "회전",
  locomotion: "이동·자세",
};
let rows = [],
  filtered = [],
  selected,
  category = "",
  gain = ["0", "0.5"].includes(params.get("gain")) ? Number(params.get("gain")) : 1;
let model,
  scene,
  worker,
  seq = 0,
  result,
  t = 0,
  end = 0,
  stamp = 0,
  loop = true,
  playing = false,
  raf = 0;
let copyTimer;
function pressed(attr, value) {
  for (const button of all("[data-" + attr + "]"))
    button.setAttribute("aria-pressed", String(button.dataset[attr] === String(value)));
}
function showError(e) {
  play(false);
  el("loader").hidden = false;
  progress.hidden = true;
  el("message").textContent = "시뮬레이션을 열 수 없습니다. " + (e.message || e);
  el("retry").hidden = false;
}
el("retry").onclick = () => location.reload();
async function read(name) {
  const res = await fetch("/motion-lab/" + name + ".json");
  if (!res.ok) throw Error(name + " " + res.status);
  return res.json();
}
function rowButton(row) {
  const b = document.createElement("button");
  b.dataset.name = row.name;
  b.setAttribute("aria-current", String(selected === row));
  b.title = row.name.replaceAll("_", " ");
  const svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
  svg.setAttribute("viewBox", "0 0 44 44");
  svg.setAttribute("class", "pose");
  svg.setAttribute("aria-hidden", "true");
  const head = document.createElementNS(svg.namespaceURI, "circle");
  const body = document.createElementNS(svg.namespaceURI, "path");
  head.setAttribute("cx", row.icon.head[0]);
  head.setAttribute("cy", row.icon.head[1]);
  head.setAttribute("r", "3.6");
  head.setAttribute("stroke", "none");
  head.setAttribute("fill", "currentColor");
  body.setAttribute("d", row.icon.path);
  svg.append(body, head);
  const label = document.createElement("span"),
    sub = document.createElement("em"),
    time = document.createElement("time");
  label.textContent = row.label;
  sub.textContent = row.categoryLabel;
  time.textContent = row.duration.toFixed(1) + " s";
  label.append(sub);
  b.append(svg, label, time);
  b.onclick = () => {
    select(row);
    if (innerWidth <= 800)
      el("stage").scrollIntoView({ block: "center", behavior: reduce ? "instant" : "smooth" });
  };
  return b;
}
function filter() {
  const value = normalize(el("query").value);
  filtered = rows.filter(
    (r) =>
      (!category || r.category === category) &&
      normalize(r.label + " " + r.name + " " + r.categoryLabel).includes(value),
  );
  el("count").textContent = filtered.length;
  el("list").replaceChildren(...filtered.map(rowButton));
  el("list").scrollTop = 0;
  el("empty").hidden = filtered.length > 0;
  for (const id of ["next", "prev", "random"]) el(id).disabled = !filtered.length;
  pressed("category", category);
}
function mark() {
  const list = el("list");
  for (const button of list.children) {
    const active = button.dataset.name === selected.name;
    button.setAttribute("aria-current", String(active));
    if (active) {
      const d = button.getBoundingClientRect().top - list.getBoundingClientRect().top;
      if (d < 0 || d + button.offsetHeight > list.clientHeight)
        list.scrollTop += d - list.clientHeight / 2 + button.offsetHeight / 2;
    }
  }
}
function move(delta) {
  if (!filtered.length) return;
  const pos = filtered.indexOf(selected);
  const n =
    pos < 0 ? (delta > 0 ? 0 : filtered.length - 1) : (pos + delta + filtered.length) % filtered.length;
  select(filtered[n]);
}
function tick(now) {
  if (!playing) return;
  const time = t + Math.max(0, now - stamp) * 0.001 * Number(el("rate").value);
  stamp = now;
  if (time >= end && !loop) {
    seek(end);
    play(false);
    return;
  }
  seek(time % end);
  raf = requestAnimationFrame(tick);
}
function play(on) {
  cancelAnimationFrame(raf);
  playing = Boolean(on && result);
  el("play").setAttribute("aria-label", playing ? "일시정지" : "재생");
  el("symbol").setAttribute("d", playing ? "M5 4H10V20H5ZM14 4H19V20H14Z" : "M6 3 21 12 6 21Z");
  if (playing) {
    if (t >= end) seek(0);
    stamp = performance.now();
    raf = requestAnimationFrame(tick);
  }
}
function seek(time) {
  if (!result) return;
  t = Math.min(Math.max(time, 0), end);
  scene.show(result, t);
  el("time").value = Math.round(t * 1000);
  el("time").style.setProperty("--t", (100 * t) / end + "%");
  el("clock").textContent = t.toFixed(2) + " / " + end.toFixed(2);
  const fall = result.metrics.fellAt;
  el("phase").textContent =
    fall !== null && t >= fall
      ? "넘어짐"
      : t < 1
        ? "준비 자세"
        : t < 1 + result.duration
          ? "동작 수행"
          : t < 2 + result.duration
            ? "자세 복귀"
            : "자세 유지";
}
function select(row) {
  play(false);
  selected = row;
  mark();
  const url = new URL(location.href);
  url.searchParams.set("motion", row.name);
  if (gain === 1) url.searchParams.delete("gain");
  else url.searchParams.set("gain", gain);
  history.replaceState(null, "", url);
  pressed("gain", gain);
  result = null;
  delete document.body.dataset.ready;
  el("category").textContent = "DARwIn-OP  /  " + row.categoryLabel;
  el("title").textContent = row.label;
  document.title = row.label + " · KickShift Motion Lab";
  el("edit").href = "/studio?motion=" + encodeURIComponent(row.name);
  el("message").textContent = scene ? "물리 시뮬레이션 계산 중" : "DARwIn-OP 불러오는 중";
  el("loader").hidden = false;
  progress.hidden = false;
  progress.removeAttribute("value");
  el("time").disabled = el("play").disabled = true;
  el("time").value = 0;
  el("time").style.setProperty("--t", "0%");
  el("clock").textContent = "0.00 / —";
  for (const id of ["tilt", "slip", "verdict"]) el(id).textContent = "—";
  worker.postMessage({ name: row.name, gain, seq: ++seq });
}
async function receive({ data }) {
  if (data.seq !== seq) return;
  if (data.error) throw Error(data.error);
  if (data.progress !== undefined) {
    progress.value = data.progress;
    el("message").textContent = "물리 시뮬레이션 계산 중 " + Math.round(100 * data.progress) + "%";
    return;
  }
  const renderer = await model;
  if (data.seq !== seq) return;
  scene = renderer;
  result = data;
  end = (data.poses.length / scene.stride - 1) * data.dt;
  el("time").max = Math.round(end * 1000);
  el("time").disabled = el("play").disabled = false;
  const { fellAt, maxTilt, slipMm } = data.metrics;
  el("tilt").textContent = maxTilt.toFixed(1) + "°";
  el("slip").textContent = slipMm + " mm";
  el("verdict").classList.toggle("fell", fellAt !== null);
  el("verdict").textContent = fellAt === null ? "유지" : "넘어짐";
  el("verdict").title = fellAt === null ? "끝까지 균형 유지" : fellAt.toFixed(2) + "초에 넘어짐";
  seek(reduce || params.has("pause") ? Math.min(end, 1 + data.duration * 0.35) : 0);
  play(!reduce && !params.has("pause"));
  el("loader").hidden = true;
  document.body.dataset.ready = String(seq);
}
async function main() {
  worker = new Worker("/motion-lab/worker.js", { type: "module" });
  worker.onmessage = (e) => receive(e).catch(showError);
  worker.onerror = (e) => showError(e.message || "MuJoCo WebAssembly");
  model = read("robot").then((data) => stage(el("scene"), data));
  model.catch(showError);
  rows = await read("catalog");
  const featured = [
    "doing_the_ymca_dance",
    "dancing_the_macarena",
    "waving_with_both_hands",
    "clap_while_standing",
    "walking_to_standing_idle",
    "45_degree_left_turn_from_idle",
  ];
  const rank = (r) => (featured.includes(r.name) ? featured.indexOf(r.name) : featured.length);
  rows.sort((a, b) => rank(a) - rank(b));
  for (const [key, label] of Object.entries({ "": "전체", ...names })) {
    const b = document.createElement("button");
    b.dataset.category = key;
    b.textContent = label;
    b.onclick = () => {
      category = key;
      filter();
    };
    el("filters").append(b);
  }
  el("query").oninput = filter;
  el("clear").onclick = () => {
    el("query").value = "";
    category = "";
    filter();
  };
  el("prev").onclick = () => move(-1);
  el("next").onclick = () => move(1);
  el("random").onclick = () => {
    const choices = filtered.filter((r) => r !== selected);
    select(choices[Math.floor(Math.random() * choices.length)] ?? filtered[0]);
  };
  el("play").onclick = () => play(!playing);
  el("time").oninput = (e) => {
    play(false);
    seek(e.target.value / 1000);
  };
  el("repeat").onclick = () => {
    loop = !loop;
    el("repeat").setAttribute("aria-pressed", loop);
  };
  for (const button of all("[data-gain]"))
    button.onclick = () => {
      gain = Number(button.dataset.gain);
      select(selected);
    };
  for (const button of all("[data-view]"))
    button.onclick = () => {
      scene?.view(button.dataset.view);
      pressed("view", button.dataset.view);
    };
  el("share").onclick = async () => {
    try {
      await navigator.clipboard.writeText(location.href);
      const label = el("share").lastChild;
      label.textContent = "복사 완료";
      clearTimeout(copyTimer);
      copyTimer = setTimeout(() => (label.textContent = "링크 복사"), 1500);
    } catch {
      prompt("동작 링크", location.href);
    }
  };
  el("help").onclick = () => el("info").showModal();
  el("expand").onclick = async () => {
    if (document.fullscreenElement) return document.exitFullscreen();
    if (viewer.requestFullscreen)
      try {
        await viewer.requestFullscreen();
        return;
      } catch {}
    viewer.classList.toggle("full");
  };
  document.addEventListener("keydown", (e) => {
    if (e.key === "Escape") viewer.classList.remove("full");
    if (e.target.closest("input,select,button,a") || el("info").open || e.altKey || e.metaKey || e.ctrlKey)
      return;
    if (e.code === "Space") {
      e.preventDefault();
      play(!playing);
    }
    if (e.key === "ArrowRight" || e.key === "ArrowLeft") {
      e.preventDefault();
      play(false);
      seek(t + (e.key === "ArrowRight" ? 0.1 : -0.1));
    }
  });
  filter();
  select(rows.find((r) => r.name === params.get("motion")) ?? rows[0]);
}
main().catch(showError);
