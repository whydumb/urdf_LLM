"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import {
  ArrowDownToLine,
  Box,
  Braces,
  Camera,
  Check,
  ChevronDown,
  CircleHelp,
  Crosshair,
  FileUp,
  FolderOpen,
  Grid2x2,
  Layers3,
  LoaderCircle,
  Maximize,
  Minimize,
  Mouse,
  Orbit,
  SlidersHorizontal,
  Goal,
  Activity,
  Upload,
  X,
  TriangleAlert,
} from "lucide-react";
import { dataTransferToFiles } from "@/lib/robotUploadSupport";
import {
  blank,
  darwinClip,
  describe,
  parseMotion,
  presets,
  put,
  sample,
  serialize,
  type Clip,
  type Choice,
} from "./motion";
import { loadRobot, type Model, type Robot } from "./rig";
import { createScene, views, type View } from "./scene";
import { Inspector, Library, Timeline } from "./Panels";

type Stage = ReturnType<typeof createScene>;
type Popup = "import" | "help" | "export" | "library" | "inspector" | null;
type Saved = Record<string, Clip>;
function download(href: string, filename: string) {
  const a = document.createElement("a");
  a.href = href;
  a.download = filename;
  a.click();
}
function key(r: Robot) {
  return "urdf_LLM:studio:v1:" + r.id;
}
function savedFor(r: Robot) {
  const data: Saved = {};
  try {
    const records = JSON.parse(localStorage.getItem(key(r)) || "{}");
    for (const [id, raw] of Object.entries(records)) {
      if (!id.startsWith("user/")) continue;
      try {
        data[id] = parseMotion(raw, r);
      } catch {
        /* incompatible model revision */
      }
    }
  } catch {
    /* Storage can be unavailable in private windows. */
  }
  return data;
}
const freshId = () => "user/" + Date.now() + "-" + Math.random().toString(36).slice(2, 7);
const message = (err: unknown) => (err instanceof Error ? err.message : String(err));
function initialModel(): Model {
  if (typeof window !== "undefined") {
    const params = new URLSearchParams(window.location.search);
    if (params.has("soccer") || params.has("motion")) return { id: "darwin" };
  }
  return { id: "g1" };
}

export default function Studio() {
  const host = useRef<HTMLDivElement>(null);
  const stage = useRef<Stage | null>(null);
  const [source, load] = useState<Model>(initialModel);
  const [robot, setRobot] = useState<Robot | null>(null);
  const [loading, setLoading] = useState(true);
  const [failure, fail] = useState("");
  const [popup, show] = useState<Popup>(null);
  const [notice, tell] = useState("");
  const [choices, setChoices] = useState<Choice[]>([]);
  const [saved, setSaved] = useState<Saved>({});
  const [storageOk, setStorageOk] = useState(true);
  const [active, setActive] = useState("");
  const [clip, setClip] = useState<Clip | null>(null);
  const [time, setTime] = useState(0);
  const [playing, play] = useState(false);
  const [loop, repeat] = useState(true);
  const [speed, rate] = useState(1);
  const [selected, select] = useState(0);
  const [grid, setGrid] = useState(true);
  const [wire, setWire] = useState(false);
  const [full, expand] = useState(false);
  const [view, setView] = useState<View>("원근 보기");
  const [past, setPast] = useState<Clip[]>([]);
  const [future, setFuture] = useState<Clip[]>([]);
  const generation = useRef(0);
  const editing = useRef<"idle" | "start" | "moving">("idle");
  const file = useRef<HTMLInputElement>(null),
    folder = useRef<HTMLInputElement>(null),
    motion = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (notice) {
      const id = setTimeout(() => tell(""), 3600);
      return () => clearTimeout(id);
    }
  }, [notice]);
  const openClip = useCallback((id: string, c: Clip, t = 0) => {
    generation.current++;
    setActive(id);
    setClip(c);
    setTime(t);
    setPast([]);
    setFuture([]);
    play(false);
    editing.current = "idle";
  }, []);
  useEffect(() => {
    const abort = new AbortController();
    const { signal } = abort;
    let mounted: Stage | undefined;
    setLoading(true);
    fail("");
    setRobot(null);
    setClip(null);
    setChoices([]);
    play(false);
    generation.current++;
    async function start() {
      const r = await loadRobot(source, signal);
      const base = presets(r);
      let first = base[0]?.clip;
      let firstId = base[0]?.id;
      let requested = false;
      if (r.id === "darwin") {
        const res = await fetch("/agent-test/motions/index.json", { signal });
        const rows: { name: string; label: string; duration: number; categoryLabel: string }[] =
          await res.json();
        for (const row of rows)
          base.push({
            id: row.name,
            label: row.label,
            seconds: row.duration,
            category: row.categoryLabel,
          });
        const params = new URLSearchParams(window.location.search);
        const id = params.has("soccer")
          ? "soccer-" + (params.get("soccer") || "drive-r")
          : params.get("motion");
        const target = base.find((i) => i.id === id);
        requested = !!target;
        const chosen = target ?? base.find((i) => i.id === "soccer-drive-r") ?? base[0];
        first = await darwinClip(chosen, r);
        firstId = chosen.id;
      }
      signal.throwIfAborted();
      const stored = savedFor(r);
      const last = requested ? undefined : Object.keys(stored)[0];
      const initial = (last ? stored[last] : undefined) ?? first ?? blank(r);
      r.setPose(sample(initial.frames, 0));
      mounted = createScene(host.current!, r, select);
      stage.current = mounted;
      setRobot(r);
      setChoices(base);
      setSaved(stored);
      select(
        Math.max(
          0,
          r.joints.findIndex((j) => j.name === "right_elbow_joint" || j.name === "r_el"),
        ),
      );
      setGrid(true);
      setWire(false);
      setView("원근 보기");
      const startTime = last
        ? 0
        : r.id === "g1"
          ? 900
          : firstId?.startsWith("soccer-")
            ? initial.duration - 1740
            : 0;
      openClip(last ?? firstId ?? freshId(), initial, startTime);
      setLoading(false);
    }
    start().catch((err) => {
      if (signal.aborted) return;
      console.error(err);
      fail(
        message(err).includes("WebGL")
          ? "WebGL 2를 사용할 수 없습니다. 브라우저의 그래픽 가속을 확인해 주세요."
          : message(err),
      );
      setLoading(false);
    });
    return () => {
      abort.abort();
      mounted?.dispose();
      stage.current = null;
    };
  }, [source, openClip]);

  useEffect(() => {
    if (!robot || !clip || !active.startsWith("user/")) return;
    setSaved((s) =>
      s[active] === clip
        ? s
        : { [active]: clip, ...Object.fromEntries(Object.entries(s).filter(([id]) => id !== active)) },
    );
  }, [active, robot, clip]);
  useEffect(() => {
    if (!robot) return;
    try {
      localStorage.setItem(
        key(robot),
        JSON.stringify(
          Object.fromEntries(Object.entries(saved).map(([id, c]) => [id, serialize(robot, c)])),
        ),
      );
      setStorageOk(true);
    } catch {
      setStorageOk(false);
    }
  }, [saved, robot]);

  const q = clip ? sample(clip.frames, time) : [];
  useEffect(() => {
    if (clip) stage.current?.pose(sample(clip.frames, time), selected);
  }, [clip, time, selected, robot]);
  const seek = useCallback((t: number) => {
    play(false);
    setTime(t);
  }, []);
  const toggle = useCallback(() => {
    if (!clip) return;
    if (time >= clip.duration) setTime(0);
    play((p) => !p);
  }, [clip, time]);
  const origin = useRef(0);
  origin.current = time;
  useEffect(() => {
    if (!playing || !clip) return;
    const base = performance.now(),
      start = origin.current;
    let id = 0;
    const tick = (now: number) => {
      const next = Math.max(0, Math.round(start + (now - base) * speed));
      if (!loop && next >= clip.duration) {
        seek(clip.duration);
        return;
      }
      setTime(next % clip.duration);
      id = requestAnimationFrame(tick);
    };
    id = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(id);
  }, [playing, clip, loop, speed, seek]);

  function edit(next: Clip) {
    if (!clip) return;
    generation.current++;
    play(false);
    if (!active.startsWith("user/")) {
      setActive(freshId());
      if (next.name === clip.name) next = { ...next, name: clip.name + " 사본" };
    }
    if (editing.current !== "moving") setPast((p) => [...p.slice(-49), clip]);
    if (editing.current === "start") editing.current = "moving";
    setFuture([]);
    setClip(next);
  }
  const undo = useCallback(
    (back = true) => {
      const from = back ? past : future;
      if (!clip || !from.length) return;
      const next = from[from.length - 1];
      (back ? setFuture : setPast)((s) => [...s, clip]);
      (back ? setPast : setFuture)((s) => s.slice(0, -1));
      setClip(next);
      seek(Math.min(time, next.duration));
    },
    [past, future, clip, time, seek],
  );
  useEffect(() => {
    function handle(e: KeyboardEvent) {
      if (e.key === "Escape") {
        if (popup) show(null);
        else expand(false);
        return;
      }
      if (popup || (e.target as HTMLElement)?.matches("input,select,textarea")) return;
      if (e.code === "Space") {
        e.preventDefault();
        if (!e.repeat) toggle();
      }
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "z") {
        e.preventDefault();
        undo(!e.shiftKey);
      }
    }
    window.addEventListener("keydown", handle);
    return () => window.removeEventListener("keydown", handle);
  }, [popup, undo, toggle]);

  async function change(item: Choice) {
    if (!robot) return;
    if (item.clip) {
      openClip(item.id, item.clip);
      return;
    }
    const seq = ++generation.current;
    try {
      const c = await darwinClip(item, robot);
      if (seq === generation.current) openClip(item.id, c);
    } catch (err) {
      if (seq === generation.current) tell(message(err));
    }
  }
  function remove(id: string) {
    if (!robot || !window.confirm("이 브라우저에 저장된 동작을 삭제할까요?")) return;
    const next = { ...saved };
    delete next[id];
    setSaved(next);
    if (id === active) {
      const fallback = Object.keys(next)[0];
      openClip(fallback ?? "empty", next[fallback] ?? blank(robot));
    }
  }
  function model(m: Model) {
    show(null);
    load(m);
    expand(false);
  }
  async function receive(files: Record<string, File>) {
    const list = Object.values(files);
    if (list.length === 1 && /\.json$/i.test(list[0].name)) {
      if (!robot) {
        tell("먼저 로봇 모델을 선택해 주세요.");
        return;
      }
      try {
        const c = parseMotion(JSON.parse(await list[0].text()), robot);
        openClip(freshId(), c);
        show(null);
        tell("동작을 불러왔습니다.");
      } catch (e) {
        tell(e instanceof SyntaxError ? "올바른 JSON 파일이 아닙니다." : message(e));
      }
      return;
    }
    if (list.filter((f) => /\.urdf$/i.test(f.name)).length !== 1) {
      tell("URDF 파일 한 개와 참조 메시를 함께 선택해 주세요.");
      return;
    }
    model({ id: "local", files });
  }
  const inputProps = {
    type: "file",
    hidden: true,
    onChange: (e: React.ChangeEvent<HTMLInputElement>) => {
      const files = Array.from(e.target.files ?? []);
      if (files.length)
        void receive(Object.fromEntries(files.map((f) => [f.webkitRelativePath || f.name, f])));
      e.target.value = "";
    },
  };
  const entries: Choice[] = [
    ...Object.entries(saved).map(([id, c]) => ({
      id,
      label: c.name,
      seconds: c.duration / 1000,
      clip: c,
      category: "내 동작",
    })),
    ...choices,
  ];
  const pick = robot?.joints[selected];
  return (
    <main
      className={
        "ms " +
        (full ? "wide " : "") +
        (popup === "library" ? "mobileLib" : popup === "inspector" ? "mobileIns" : "")
      }
      onDragOver={(e) => {
        if (e.dataTransfer.types.includes("Files")) e.preventDefault();
      }}
      onDrop={async (e) => {
        e.preventDefault();
        try {
          await receive(await dataTransferToFiles(e.dataTransfer));
        } catch (err) {
          tell(message(err));
        }
      }}
    >
      <input {...inputProps} multiple ref={file} />
      <input {...inputProps} multiple ref={folder} {...{ webkitdirectory: "" }} />
      <input {...inputProps} ref={motion} accept=".json" />
      <header className="top">
        <div className="wordmark">
          <svg viewBox="0 0 32 32" width="31" height="31" fill="none" aria-hidden>
            <path d="M16 1 30 9 16 17 2 9Z" fill="#758aff" />
            <path d="M2 12 14.5 19V31L2 24Z" fill="#3b59f4" />
            <path d="M30 12 17.5 19V31L30 24Z" fill="#202f9c" />
            <path d="m9 9 7-4 7 4-7 4Z" fill="white" />
          </svg>
          {process.env.NEXT_PUBLIC_KICKSHIFT ? "KickShift" : "urdf_LLM"}
        </div>
        <i className="slash">/</i>
        <span className="appName">Motion Studio</span>
        <a
          className="soccerLink"
          href={process.env.NEXT_PUBLIC_KICKSHIFT ? "/" : "/agent-test/darwin-soccer.html"}
          title="DARwIn-OP 축구 실험실"
          aria-label="DARwIn-OP 축구 실험실"
        >
          <Goal size={17} /> <span>다윈 축구 실험실</span>
        </a>
        <a
          className="motionLink"
          href={robot?.id === "darwin" && !active.startsWith("soccer-") && choices.some(c => c.id === active)
            ? "/motions?motion=" + encodeURIComponent(active)
            : "/motions"}
          title="DARwIn-OP 원본 동작 시뮬레이션"
          aria-label="DARwIn-OP 원본 동작 시뮬레이션"
        >
          <Activity size={17} /> <span>동작 시뮬레이션</span>
        </a>
        <div className="status">
          {robot &&
            (!storageOk ? (
              <>
                <TriangleAlert size={15} />
                저장 공간 부족 · JSON으로 보관하세요
              </>
            ) : active.startsWith("user/") ? (
              <>
                <Check size={16} />이 브라우저에 저장됨
              </>
            ) : (
              <>
                <span />
                로컬 편집
              </>
            ))}
        </div>
        <button title="사용 방법" className="icon help" onClick={() => show("help")}>
          <CircleHelp />
        </button>
        <button className="btn" aria-label="불러오기" onClick={() => show("import")}>
          <Upload size={16} />
          <span>불러오기</span>
        </button>
        <button
          className="btn primary"
          disabled={!clip}
          onClick={() => show(popup === "export" ? null : "export")}
        >
          <ArrowDownToLine size={16} />
          내보내기
          <ChevronDown size={14} />
        </button>
      </header>
      <div className="workspace">
        {(popup === "library" || popup === "inspector") && (
          <button className="shade handheld" aria-label="패널 닫기" onClick={() => show(null)} />
        )}
        {robot && clip && (
          <Library
            rig={robot}
            active={active}
            items={entries}
            change={change}
            open={() => show("import")}
            close={() => show(null)}
            remove={remove}
            add={() => {
              openClip(freshId(), blank(robot, "새 동작 " + (Object.keys(saved).length + 1)));
              show(null);
            }}
          />
        )}
        <section className="viewport" ref={host}>
          <div className="marker" data-marker hidden>
            <i />
            {pick && <span>{describe(pick.name).label}</span>}
          </div>
          {loading ? (
            <div className="loadBox">
              <LoaderCircle className="spin" />
              로봇 모델을 불러오는 중…
            </div>
          ) : failure ? (
            <div className="loadBox">
              <TriangleAlert />
              <b>모델을 열 수 없습니다</b>
              <p>{failure}</p>
              <button className="btn primary" onClick={() => model({ id: "g1" })}>
                G1 다시 열기
              </button>
            </div>
          ) : (
            <>
              <div className="viewTop">
                <div className="tools">
                  <button
                    title="동작 라이브러리"
                    className="icon handheld"
                    onClick={() => show("library")}
                  >
                    <Layers3 />
                  </button>
                  <label className="viewSelect">
                    <Box size={16} />
                    {view}
                    <ChevronDown size={14} />
                    <select
                      value={view}
                      aria-label="카메라"
                      onChange={(e) => {
                        const next = e.target.value as View;
                        setView(next);
                        stage.current?.fit(next);
                      }}
                    >
                      {views.map((v) => (
                        <option key={v}>{v}</option>
                      ))}
                    </select>
                  </label>
                </div>
                <div className="tools">
                  <button
                    className={"icon " + (grid ? "enabled" : "")}
                    title="바닥 그리드"
                    aria-pressed={grid}
                    onClick={() => {
                      stage.current?.grid(!grid);
                      setGrid(!grid);
                    }}
                  >
                    <Grid2x2 />
                  </button>
                  <button
                    className={"icon " + (wire ? "enabled" : "")}
                    title="와이어프레임"
                    aria-pressed={wire}
                    onClick={() => {
                      stage.current?.wire(!wire);
                      setWire(!wire);
                    }}
                  >
                    <Orbit />
                  </button>
                  <button className="icon" title="카메라 초기화" onClick={() => stage.current?.fit()}>
                    <Crosshair />
                  </button>
                  <button
                    className="icon"
                    title={full ? "패널 표시" : "화면 확장"}
                    onClick={() => expand(!full)}
                  >
                    {full ? <Minimize /> : <Maximize />}
                  </button>
                  <button title="관절 제어" className="icon handheld" onClick={() => show("inspector")}>
                    <SlidersHorizontal />
                  </button>
                </div>
              </div>
              <svg className="axis" width="70" height="70" viewBox="0 0 70 70" aria-hidden>
                {["#eb5464", "#10986a", "#4268f7"].map((color, i) => (
                  <g key={i}>
                    <line
                      data-line
                      x1="35"
                      y1="35"
                      stroke={color}
                      strokeWidth="2.2"
                      strokeLinecap="round"
                    />
                    <text data-axis fill={color} fontSize="10" fontWeight="700" textAnchor="middle">
                      {"XYZ"[i]}
                    </text>
                  </g>
                ))}
                <circle cx="35" cy="35" r="3.2" fill="#7a89a1" />
              </svg>
              <div className="mouseGuide">
                <Mouse size={14} />
                드래그 회전 <i /> 휠 확대·축소 <i /> 관절 클릭
              </div>
              <button
                className="icon photo"
                title="이미지 저장"
                onClick={() => download(stage.current!.image(), (robot?.name || "pose") + ".png")}
              >
                <Camera />
              </button>
            </>
          )}
        </section>
        {robot && clip && (
          <Inspector
            rig={robot}
            q={q}
            selected={selected}
            setSelected={select}
            close={() => show(null)}
            start={() => {
              editing.current = "start";
              play(false);
            }}
            end={() => (editing.current = "idle")}
            reset={() => edit(put(clip, time, blank(robot).frames[0].q))}
            change={(i, v) => {
              const pose = q.slice();
              pose[i] = v;
              edit(put(clip, time, pose));
            }}
          />
        )}
      </div>
      {clip && (
        <Timeline
          clip={clip}
          time={time}
          seek={seek}
          playing={playing}
          toggle={toggle}
          speed={speed}
          rate={rate}
          loop={loop}
          repeat={() => repeat(!loop)}
          edit={edit}
          undo={past.length ? () => undo() : null}
          redo={future.length ? () => undo(false) : null}
          openFile={() => motion.current?.click()}
        />
      )}
      {(popup === "export" || popup === "import" || popup === "help") && (
        <div
          className={"backdrop " + (popup === "export" ? "transparent" : "")}
          onMouseDown={(e) => {
            if (e.target === e.currentTarget) show(null);
          }}
        >
          {popup === "export" && robot && clip ? (
            <div className="exportMenu">
              <button
                onClick={() => {
                  const url = URL.createObjectURL(
                    new Blob([JSON.stringify(serialize(robot, clip))], { type: "application/json" }),
                  );
                  download(url, clip.name + ".json");
                  setTimeout(() => URL.revokeObjectURL(url), 5000);
                  show(null);
                }}
              >
                <Braces />
                동작 JSON
              </button>
              <button
                onClick={() => {
                  download(stage.current!.image(), clip.name + ".png");
                  show(null);
                }}
              >
                <Camera />
                현재 화면 PNG
              </button>
            </div>
          ) : (
            <div className="dialog" role="dialog" aria-modal="true">
              <div className="panelTitle">
                {popup === "help" ? "Motion Studio 사용법" : "불러오기"}
                <button autoFocus title="닫기" className="icon push" onClick={() => show(null)}>
                  <X />
                </button>
              </div>
              {popup === "help" ? (
                <>
                  <p>
                    로봇의 부품을 클릭하고 관절 슬라이더를 움직이세요. 현재 시각에 키프레임이 생기고 원본
                    동작은 별도 사본으로 편집됩니다.
                  </p>
                  <p>
                    타임라인을 클릭해 이동하고 마름모를 드래그해 시간을 바꾸세요. 같은 키에서 추가하면
                    다음 구간에 복제됩니다.
                  </p>
                  <p>Space 재생 · Ctrl/⌘ Z 실행 취소 · Esc 닫기</p>
                  <p>
                    관절 위치를 보간하는 미리보기입니다. 물리적 안정성은 검증하지 않으며 실제 로봇에
                    명령을 보내지 않습니다.
                  </p>
                </>
              ) : (
                <>
                  <p>기본 모델 선택</p>
                  <div className="modelOptions">
                    {(["g1", "darwin"] as const).map((id) => (
                      <button key={id} onClick={() => model({ id })}>
                        <span className={"modelPic " + id} />
                        <b>{id === "g1" ? "Unitree G1" : "DARwIn-OP"}</b>
                        <small>{id === "g1" ? "MJCF · 29 DOF" : "URDF · 20 DOF"}</small>
                      </button>
                    ))}
                  </div>
                  <p>
                    URDF와 참조 메시를 함께 선택하거나 폴더를 여기에 놓으세요. 파일은 이 브라우저에서
                    처리됩니다.
                  </p>
                  <div className="inputs">
                    <button className="btn" onClick={() => file.current?.click()}>
                      <FileUp />
                      파일 선택
                    </button>
                    <button className="btn" onClick={() => folder.current?.click()}>
                      <FolderOpen />
                      폴더 선택
                    </button>
                    <button className="btn" disabled={!robot} onClick={() => motion.current?.click()}>
                      <Braces />
                      동작 JSON
                    </button>
                  </div>
                </>
              )}
            </div>
          )}
        </div>
      )}
      {notice && (
        <div role="status" className="toast">
          {notice}
        </div>
      )}
    </main>
  );
}
