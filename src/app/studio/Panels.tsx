import { useState, useRef, useEffect } from "react";
import {
  ChevronDown,
  RotateCcw,
  Plus,
  Search,
  X,
  SlidersHorizontal,
  Pause,
  Play,
  SkipBack,
  SkipForward,
  Repeat2,
  Trash2,
  DiamondPlus,
  Diamond,
  Undo2,
  Redo2,
  Pencil,
  GripVertical,
  FolderOpen,
  UserRound,
  ArrowLeft,
  FolderInput,
} from "lucide-react";

import {
  put,
  sample,
  describe,
  clamp,
  rad,
  limit,
  type Choice,
  type Rig,
  type Clip,
  type Joint,
} from "./motion";

function PoseIcon({ id }: { id: string }) {
  const paths: Record<string, string> = {
    soccer: "M14 15L9 18L3 15M18 15L23 18L29 13M16 23L12 34M16 23L24 28L30 23",
    wave: "M14 15L8 14L5 6M18 15L23 18L24 24M16 23L12 34M16 23L21 34",
    bow: "M11 15L17 21L19 27M15 15L22 20L25 26M18 23L14 34M18 23L22 34",
    stretch: "M15 15L2 15M17 15L30 15M16 23L10 34M16 23L22 34",
    reach: "M14 15L2 13M16 15L4 17M16 23L14 34M16 23L20 34",
    turn: "M14 15L6 19L13 21M17 15L25 18L19 22M16 23L11 34M16 23L22 34",
    squat: "M14 19L3 18M16 19L5 21M20 26L11 26L10 34M20 26L18 29L20 34",
  };
  if (id.startsWith("soccer-")) id = "soccer";
  const [x, y] = id === "squat" ? [13, 12] : id === "bow" ? [8, 10] : [16, 7];
  return (
    <svg
      viewBox="0 0 32 40"
      width="30"
      height="36"
      fill="none"
      stroke="currentColor"
      strokeWidth="3.4"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden
    >
      <circle cx={x} cy={y} r="3.6" fill="currentColor" stroke="none" />
      <path
        strokeWidth="5.5"
        d={id === "squat" ? "M15 19L20 26" : id === "bow" ? "M12 15L18 23" : "M16 14L16 23"}
      />
      <path d={paths[id] ?? "M14 15L9 20L7 25M18 15L24 20L25 25M16 23L11 34M16 23L22 34"} />
    </svg>
  );
}

export function Library({
  rig,
  items,
  active,
  change,
  open,
  add,
  remove,
  close,
}: {
  rig: Rig;
  items: Choice[];
  active: string;
  change: (i: Choice) => void;
  open: () => void;
  add: () => void;
  remove: (id: string) => void;
  close: () => void;
}) {
  const [filter, setFilter] = useState("");
  const filtered = items.filter((i) =>
    (i.label + i.id + (i.category ?? "")).toLowerCase().includes(filter.toLowerCase()),
  );
  return (
    <aside className="library">
      <div className="panelTitle">
        로봇 모델
        <button className="handheld icon" aria-label="닫기" onClick={close}>
          <X />
        </button>
      </div>
      <button className="modelCard" onClick={open} title="모델 바꾸기">
        {rig.id === "g1" || rig.id === "darwin" ? (
          <span className={"modelPic " + rig.id} />
        ) : (
          <FolderOpen />
        )}
        <span className="modelName">
          <b>{rig.name}</b>
          <small>
            {rig.id === "g1" ? "MJCF" : "URDF"} · {rig.joints.length} DOF
          </small>
        </span>
        <ChevronDown size={16} />
      </button>
      <div className="divider" />
      <div className="panelTitle">
        동작 라이브러리 <span className="counter">{items.length}</span>
        <button className="icon push" title="새 동작" onClick={add}>
          <Plus />
        </button>
      </div>
      <div className="find">
        <Search size={16} />
        <input
          aria-label="동작 검색"
          placeholder="동작 검색"
          value={filter}
          onChange={(e) => setFilter(e.target.value)}
        />
        {filter && (
          <button className="icon" title="검색 지우기" onClick={() => setFilter("")}>
            <X />
          </button>
        )}
      </div>
      <div className="clips">
        {filtered.map((i) => (
          <div className={"clipRow " + (active === i.id ? "selected" : "")} key={i.id}>
            <button
              aria-pressed={active === i.id}
              onClick={() => {
                change(i);
                close();
              }}
            >
              <span className="pose">
                {i.id.startsWith("user/") ? <UserRound size={19} /> : <PoseIcon id={i.id} />}
              </span>
              <span className="clipTitle">
                <b>{i.label}</b>
                <small>
                  {i.seconds.toFixed(1)}초{i.category ? " · " + i.category : ""}
                </small>
              </span>
              {active === i.id && <i className="playingDot" />}
            </button>
            {i.id.startsWith("user/") && (
              <button title="저장한 동작 삭제" className="icon delete" onClick={() => remove(i.id)}>
                <Trash2 />
              </button>
            )}
          </div>
        ))}
        {!filtered.length && (
          <div className="empty">
            {items.length ? "일치하는 동작이 없습니다." : "＋로 첫 동작을 만드세요."}
          </div>
        )}
      </div>
      <a href={process.env.NEXT_PUBLIC_KICKSHIFT ? "/?id=touch" : "/"} className="returnLink">
        <ArrowLeft size={16} /> {process.env.NEXT_PUBLIC_KICKSHIFT ? "KickShift로 돌아가기" : "기존 뷰어로 돌아가기"}
      </a>
    </aside>
  );
}

function JointControl({
  j,
  value,
  focus,
  select,
  change,
  start,
  end,
}: {
  j: Joint;
  value: number;
  focus: boolean;
  select: () => void;
  change: (v: number) => void;
  start: () => void;
  end: () => void;
}) {
  const mult = j.linear ? 1000 : 1 / rad;
  const unit = j.linear ? "mm" : "°";
  const [editing, setEditing] = useState<string | null>(null);
  const label = describe(j.name).label;
  function submit() {
    if (editing !== null && editing.trim() && Number.isFinite(Number(editing)))
      change(limit(j, Number(editing) / mult));
    setEditing(null);
  }
  return (
    <div
      className={"joint " + (focus ? "focused" : "")}
      data-id={j.name}
      onPointerDown={select}
      onFocus={select}
    >
      <div>
        <button title={j.name} onClick={select}>
          {label}
        </button>
        <label>
          <input
            aria-label={j.name + " 값"}
            type="text"
            inputMode="decimal"
            value={editing ?? String(Number((value * mult).toFixed(1)))}
            onFocus={(e) => e.target.select()}
            onChange={(e) => setEditing(e.target.value)}
            onBlur={submit}
            onKeyDown={(e) => {
              if (e.key === "Enter") e.currentTarget.blur();
              if (e.key === "Escape") {
                setEditing(null);
                e.stopPropagation();
              }
            }}
          />
          {unit}
        </label>
      </div>
      <input
        aria-label={j.name}
        type="range"
        min={j.min}
        max={j.max}
        step="any"
        value={value}
        style={{
          background:
            "linear-gradient(to right, var(--accent) " +
            ((value - j.min) * 100) / (j.max - j.min) +
            "%, #e1e5ed 0%)",
        }}
        onPointerDown={start}
        onPointerUp={end}
        onPointerCancel={end}
        onBlur={end}
        onChange={(e) => change(Number(e.target.value))}
        title={Math.round(j.min * mult) + unit + " ~ " + Math.round(j.max * mult) + unit}
      />
    </div>
  );
}

export function Inspector({
  rig,
  q,
  selected,
  setSelected,
  change,
  reset,
  start,
  end,
  close,
}: {
  rig: Rig;
  q: number[];
  selected: number;
  setSelected: (i: number) => void;
  change: (i: number, v: number) => void;
  reset: () => void;
  start: () => void;
  end: () => void;
  close: () => void;
}) {
  const [expanded, toggle] = useState<string>("오른팔");
  const groups = new Map<string, number[]>();
  const list = useRef<HTMLDivElement>(null);
  rig.joints.forEach((j, i) => {
    const { group } = describe(j.name);
    if (!groups.has(group)) groups.set(group, []);
    groups.get(group)!.push(i);
  });
  const group = rig.joints[selected] ? describe(rig.joints[selected].name).group : "";
  const order = ["오른팔", "왼팔", "몸통 · 머리", "오른다리", "왼다리", "기타 관절"];
  useEffect(() => {
    toggle(group);
    const id = requestAnimationFrame(() => {
      const row = list.current?.querySelector(".focused");
      if (row && list.current) {
        const b = row.getBoundingClientRect(),
          p = list.current.getBoundingClientRect();
        if (b.top < p.top || b.bottom > p.bottom) row.scrollIntoView({ block: "nearest" });
      }
    });
    return () => cancelAnimationFrame(id);
  }, [group, selected]);
  return (
    <aside className="inspector">
      <div className="panelTitle">
        <SlidersHorizontal size={17} />
        관절 제어
        <button className="reset push" onClick={reset} title="현재 자세를 0에 가장 가까운 각도로 초기화">
          <RotateCcw size={14} /> 초기화
        </button>
        <button onClick={close} aria-label="닫기" className="handheld icon">
          <X />
        </button>
      </div>
      <div className="groupList" ref={list}>
        {order
          .filter((g) => groups.has(g))
          .map((g) => (
            <section key={g}>
              <button
                className="sectionHead"
                aria-expanded={expanded === g}
                onClick={() => toggle(g === expanded ? "" : g)}
              >
                <ChevronDown size={15} />
                {g}
                <span className="counter">{groups.get(g)!.length}</span>
              </button>
              {expanded === g &&
                groups
                  .get(g)!
                  .map((i) => (
                    <JointControl
                      key={i}
                      j={rig.joints[i]}
                      value={q[i]}
                      focus={i === selected}
                      select={() => setSelected(i)}
                      change={(v) => change(i, v)}
                      start={start}
                      end={end}
                    />
                  ))}
            </section>
          ))}
        {!groups.size && <div className="empty">움직일 수 있는 관절이 없습니다.</div>}
      </div>
      <div className="footnote">
        <Diamond size={13} fill="currentColor" /> 관절 변경 시 키프레임 자동 저장
      </div>
    </aside>
  );
}

export function Timeline({
  clip,
  time,
  seek,
  playing,
  toggle,
  speed,
  rate,
  loop,
  repeat,
  edit,
  undo,
  redo,
  openFile,
}: {
  clip: Clip;
  time: number;
  seek: (t: number) => void;
  playing: boolean;
  toggle: () => void;
  speed: number;
  rate: (v: number) => void;
  loop: boolean;
  repeat: () => void;
  edit: (clip: Clip) => void;
  undo: (() => void) | null;
  redo: (() => void) | null;
  openFile: () => void;
}) {
  const { frames, duration } = clip;
  const rail = useRef<HTMLDivElement>(null);
  const [drag, setDrag] = useState<{ from: number; to: number } | null>(null);
  const scrubbing = useRef(false);
  const index = frames.findIndex((f) => f.time === time);
  const at = (x: number) => {
    const b = rail.current!.getBoundingClientRect();
    return clamp(Math.round((((x - b.left) / b.width) * duration) / 10) * 10, 0, duration);
  };
  function jump(step: number) {
    const t =
      step > 0
        ? frames.find((f) => f.time > time)?.time
        : [...frames].reverse().find((f) => f.time < time)?.time;
    seek(t ?? (step > 0 ? duration : 0));
  }
  function addFrame() {
    const q = sample(frames, time).slice();
    let t = time;
    if (index >= 0) {
      const next = frames[index + 1]?.time ?? duration;
      if (next - time > 1) t = Math.round((next + time) / 2);
      else if (duration <= 299000) t = duration + 1000;
      else return;
    }
    edit(put({ ...clip, duration: Math.max(duration, t) }, t, q));
    seek(t);
  }
  const ticks = Array.from({ length: 9 }, (_, i) => Math.round((i * duration) / 8));
  return (
    <footer className="timeline">
      <div className="transport">
        <div className="clipName">
          <button
            title="동작 이름 변경"
            onClick={() => {
              const name = window.prompt("동작 이름", clip.name)?.trim();
              if (name) edit({ ...clip, name: name.slice(0, 60) });
            }}
          >
            <b>{clip.name}</b>
            <Pencil size={13} />
          </button>
          <span className="separator" />
          <button className="icon" onClick={() => undo?.()} disabled={!undo} title="실행 취소 (Ctrl+Z)">
            <Undo2 />
          </button>
          <button className="icon" onClick={() => redo?.()} disabled={!redo} title="다시 실행">
            <Redo2 />
          </button>
        </div>
        <div className="playbar">
          <button className="icon" title="이전 키프레임" onClick={() => jump(-1)}>
            <SkipBack fill="currentColor" />
          </button>
          <button className="mainPlay" title={playing ? "일시 정지" : "재생 (Space)"} onClick={toggle}>
            {playing ? <Pause fill="currentColor" /> : <Play fill="currentColor" />}
          </button>
          <button className="icon" title="다음 키프레임" onClick={() => jump(1)}>
            <SkipForward fill="currentColor" />
          </button>
          <button
            className={"icon " + (loop ? "enabled" : "")}
            aria-pressed={loop}
            title="반복 재생"
            onClick={repeat}
          >
            <Repeat2 />
          </button>
          <select aria-label="재생 배속" value={speed} onChange={(e) => rate(Number(e.target.value))}>
            {[0.25, 0.5, 1, 1.5, 2].map((s) => (
              <option key={s} value={s}>
                {s}×
              </option>
            ))}
          </select>
          <span className="readout">
            <strong>{(time / 1000).toFixed(2)}</strong> / {(duration / 1000).toFixed(2)} s
          </span>
        </div>
        <div className="frameTools">
          <button className="icon" title="동작 JSON 불러오기" onClick={openFile}>
            <FolderInput />
          </button>
          <button
            className="icon"
            disabled={index < 0 || frames.length < 2}
            title="키프레임 삭제"
            onClick={() => edit({ ...clip, frames: frames.filter((_, i) => i !== index) })}
          >
            <Trash2 />
          </button>
          <button
            className="btn subtle"
            title="현재 시각에 추가하거나 현재 키를 다음 구간에 복제"
            onClick={addFrame}
          >
            <DiamondPlus size={16} />
            키프레임 추가
          </button>
        </div>
      </div>
      <div className="tracks">
        <div className="trackLabel">
          <GripVertical size={15} />
          <Diamond size={13} /> 자세 <span>{frames.length}</span>
        </div>
        <div
          className="rail"
          ref={rail}
          onPointerDown={(e) => {
            if (e.button !== 0) return;
            e.currentTarget.setPointerCapture(e.pointerId);
            scrubbing.current = true;
            seek(at(e.clientX));
          }}
          onPointerMove={(e) => {
            if (scrubbing.current) seek(at(e.clientX));
          }}
          onPointerUp={() => (scrubbing.current = false)}
          onPointerCancel={() => (scrubbing.current = false)}
        >
          {ticks.map((t, i) => (
            <span key={i} className="ruler" style={{ left: i * 12.5 + "%" }}>
              {+(t / 1000).toFixed(2)}s
            </span>
          ))}
          <div className="band" />
          {frames.map((f, i) => (
            <button
              key={f.time}
              title={(f.time / 1000).toFixed(3) + " s · 드래그하여 이동"}
              className={"key " + (index === i ? "current " : "") + (frames.length > 60 ? "dense" : "")}
              style={{ left: (100 * (drag?.from === f.time ? drag.to : f.time)) / duration + "%" }}
              onPointerDown={(e) => {
                e.stopPropagation();
                e.currentTarget.setPointerCapture(e.pointerId);
                seek(f.time);
                setDrag({ from: f.time, to: f.time });
              }}
              onPointerMove={(e) => {
                if (drag?.from === f.time) setDrag({ ...drag, to: at(e.clientX) });
              }}
              onPointerCancel={() => setDrag(null)}
              onPointerUp={(e) => {
                e.stopPropagation();
                if (drag && drag.to !== drag.from && !frames.some((k) => k.time === drag.to)) {
                  edit(
                    put({ ...clip, frames: frames.filter((k) => k.time !== drag.from) }, drag.to, f.q),
                  );
                  seek(drag.to);
                }
                setDrag(null);
              }}
              onClick={(e) => {
                if (!e.detail) seek(f.time);
              }}
            />
          ))}
          <div className="cursor" style={{ left: (100 * time) / duration + "%" }} />
        </div>
      </div>
    </footer>
  );
}
