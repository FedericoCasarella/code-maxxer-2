"use client";

import { isValidElement, useEffect, useLayoutEffect, useMemo, useRef, useState, type CSSProperties, type KeyboardEvent, type ReactNode } from "react";

/*
 * Handoff Relay – one task passed from agent to agent like a baton, played back live, in a single self-contained file.
 * A soft gray tray with the title, the run's time and cost and the controls; a white card on it with the agents and the log.
 *   · every agent sits on one line, a small white tile with its own pixel mark in its color and its model's logo in
 *     the corner: the one holding the baton twinkles and its name shimmers, the ones still waiting step back
 *   · the line between two agents fills in light blue once the baton passed – at every handoff a spark runs along
 *     it, a line on the line, full at its head and fading to nothing at its tail; later sparks run now and then
 *   · the log underneath fills in as the run goes, every line with the logo of the tool it used (or its agent's
 *     mark) and the time on the right; the result lands as a small badge
 *   · the last line says who works on what right now, with Pause / Resume / Replay and Restart beside it
 *   · click an agent (or the arrow keys on the agents, then Enter) for a small card: its status, role and model, the
 *     tools it used, who it got the task from and passed it to, how long it held it, its steps and what it cost –
 *     and a button that jumps to the moment it got the baton
 * Plays on its own clock – or pass `time` and drive it from your own run. The styles are injected below.
 */

export type RelayAgent = {
  id: string;
  name: string;
  /** A short role under the name, e.g. "Router" */
  role?: string;
  /** What it does while it holds the baton – shown on the last line, e.g. "pulling 6 sources" */
  doing?: string;
  /** Its mark's color – defaults to the next one of the palette (one agent alone is blue) */
  color?: string;
  /** The model it runs on, e.g. "Opus 5.5" – read out and shown when you point at the tile */
  model?: string;
};

export type RelayEvent = {
  /** When it happened, in ms from the start of the run */
  at: number;
  /** Who logged it – for a handoff, who passed the baton on */
  agent: string;
  /** What happened, a few words – for a handoff, why or what went along */
  text: string;
  /** A handoff: the agent that gets the baton */
  to?: string;
  /** The run ends here – "approved" shows as a green badge, "failed" as a red one */
  end?: "approved" | "failed";
  /** A muted note after the text */
  note?: string;
  /** What this step cost, e.g. 0.0042 – added up into the run's cost on the top right */
  cost?: number;
  /** The logo of the tool this step used, e.g. Notion – without it the line shows its agent's mark */
  logo?: ReactNode;
  /** The logo is a full square of its own (e.g. Intercom's blue tile) – it fills the whole tile, edge to edge */
  logoFill?: boolean;
};

export type HandoffRelayProps = {
  agents: RelayAgent[];
  events: RelayEvent[];
  /** What the run is about, next to the title – e.g. "Summarize churn drivers from Q2 tickets" */
  task?: string;
  title?: string;
  /** Drive it from your own run: the elapsed time in ms – the clock and the controls step aside */
  time?: number;
  /** Starts playing on mount (default true) */
  autoPlay?: boolean;
  /** Playback speed (default 1) */
  speed?: number;
  /** A handoff just happened during playback */
  onHandoff?: (from: RelayAgent, to: RelayAgent) => void;
  /** The run reached its end during playback */
  onFinish?: () => void;
  /** Formats the cost – defaults to dollars, e.g. "$0.42" */
  formatCost?: (amount: number) => string;
  /** code-maxxer: buttons on the tray next to the status, when the run is driven by `time` */
  actions?: { label: string; onClick: () => void }[];
  className?: string;
};

/* ---------- Helpers ---------- */

/** The marks' colors, in order – kept as variables, so dark mode can lighten them */
const PALETTE = [0, 1, 2, 3, 4, 5, 6, 7].map((i) => `var(--ui-hr-c${i})`);
/** A broken value (NaN, Infinity, negative) counts as the start */
const ms = (n: number) => (Number.isFinite(n) ? Math.max(0, n) : 0);
const dollars = (n: number) => (n === 0 ? "$0.00" : n < 0.01 ? "<$0.01" : n < 1000 ? `$${n.toFixed(2)}` : `$${Math.round(n).toLocaleString("en-US")}`);
const secs = (t: number) => {
  const s = ms(t) / 1000;
  if (s < 60) return `${s.toFixed(1)}s`;
  const m = Math.floor(s / 60);
  if (m < 60) return `${m}m ${String(Math.floor(s % 60)).padStart(2, "0")}s`;
  return `${Math.floor(m / 60)}h ${String(m % 60).padStart(2, "0")}m`;
};

/** Twinkle order – a diagonal wave, as in Collaboration Stream */
const WAVE = [0, 120, 240, 120, 240, 360, 240, 360, 480];
/** An agent's own 3×3 pattern, mirrored left to right, from its id – never fewer than five squares */
const pattern = (id: string) => {
  let h = 0;
  for (const c of id) h = (h * 31 + c.charCodeAt(0)) >>> 0;
  for (let k = 0; k < 64; k++) {
    const bits = (h >> (k % 26)) & 63;
    const cells = [0, 1, 2].flatMap((r) => {
      const a = (bits >> (r * 2)) & 1;
      const b = (bits >> (r * 2 + 1)) & 1;
      return [a, b, a];
    });
    if (cells.filter(Boolean).length >= 5) return cells;
    h = (h * 1103515245 + 12345) >>> 0;
  }
  return [1, 0, 1, 0, 1, 0, 1, 0, 1];
};

/** An agent's mark: its pixel pattern in its color – it twinkles while the agent works */
function Mark({ id, busy, small }: { id: string; busy?: boolean; small?: boolean }) {
  return (
    <span className="ui-hr__mark" data-busy={busy ? "" : undefined} data-small={small ? "" : undefined} aria-hidden="true">
      {pattern(id).map((on, i) => (
        <i key={i} data-on={on ? "" : undefined} style={{ animationDelay: `${WAVE[i]}ms` }} />
      ))}
    </span>
  );
}

/* ---------- Icons: Hugeicons Free (MIT, © Hugeicons, hugeicons.com) ---------- */

const PauseIcon = () => (
  <svg width="16" height="16" viewBox="0 0 24 24" fill="none" aria-hidden="true">
    <path d="M4 7C4 5.58579 4 4.87868 4.43934 4.43934C4.87868 4 5.58579 4 7 4C8.41421 4 9.12132 4 9.56066 4.43934C10 4.87868 10 5.58579 10 7V17C10 18.4142 10 19.1213 9.56066 19.5607C9.12132 20 8.41421 20 7 20C5.58579 20 4.87868 20 4.43934 19.5607C4 19.1213 4 18.4142 4 17V7Z" fill="currentColor" />
    <path d="M14 7C14 5.58579 14 4.87868 14.4393 4.43934C14.8787 4 15.5858 4 17 4C18.4142 4 19.1213 4 19.5607 4.43934C20 4.87868 20 5.58579 20 7V17C20 18.4142 20 19.1213 19.5607 19.5607C19.1213 20 18.4142 20 17 20C15.5858 20 14.8787 20 14.4393 19.5607C14 19.1213 14 18.4142 14 17V7Z" fill="currentColor" />
  </svg>
);
const PlayIcon = () => (
  <svg width="16" height="16" viewBox="0 0 24 24" fill="none" aria-hidden="true">
    <path d="M18.8906 12.846C18.5371 14.189 16.8667 15.138 13.5257 17.0361C10.296 18.8709 8.6812 19.7884 7.37983 19.4196C6.8418 19.2671 6.35159 18.9776 5.95624 18.5787C5 17.6139 5 15.7426 5 12C5 8.2574 5 6.3861 5.95624 5.42132C6.35159 5.02245 6.8418 4.73288 7.37983 4.58042C8.6812 4.21165 10.296 5.12907 13.5257 6.96393C16.8667 8.86197 18.5371 9.811 18.8906 11.154C19.0365 11.7084 19.0365 12.2916 18.8906 12.846Z" fill="currentColor" />
  </svg>
);
const RestartIcon = () => (
  <svg width="16" height="16" viewBox="0 0 24 24" fill="none" aria-hidden="true">
    <path d="M3.99984 2V5.13219C3.99984 5.42605 4.36724 5.55908 4.55534 5.33333C6.38644 3.2875 9.04734 2 12.0091 2C17.532 2 22.0091 6.47715 22.0091 12C22.0091 17.5228 17.532 22 12.0091 22C6.48624 22 2.00909 17.5228 2.00909 12" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" />
  </svg>
);

const CloseIcon = () => (
  <svg width="14" height="14" viewBox="0 0 24 24" fill="none" aria-hidden="true">
    <path d="M18 6L6 18M6 6L18 18" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" />
  </svg>
);
const ArrowIcon = () => (
  <svg width="12" height="12" viewBox="0 0 24 24" fill="none" aria-hidden="true">
    <path d="M20 12L4 12M20 12L15 17M20 12L15 7" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" />
  </svg>
);

/* ---------- The card: in the top layer, so no edge cuts it – as in Agent Loop ---------- */

function Card({ anchor, label, focusIn, onClose, children }: { anchor: HTMLElement; label: string; focusIn?: boolean; onClose: (back?: boolean) => void; children: ReactNode }) {
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (focusIn) ref.current?.querySelector<HTMLElement>(".ui-hr__card-close")?.focus();
  }, [focusIn]);
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    try {
      el.showPopover?.();
    } catch {
      /* already open */
    }
    // Under its agent, centered on the tile; above it when there's no room below
    const put = () => {
      const tile = anchor.querySelector(".ui-hr__tile") ?? anchor;
      const a = tile.getBoundingClientRect();
      const w = el.offsetWidth;
      const h = el.offsetHeight;
      const left = Math.min(Math.max(a.left + a.width / 2 - w / 2, 8), Math.max(8, window.innerWidth - 8 - w));
      const below = anchor.getBoundingClientRect().bottom + 6;
      let top = below;
      let side = "below";
      if (top + h > window.innerHeight - 8 && a.top - 8 - h > 8) {
        top = a.top - 8 - h;
        side = "above";
      }
      el.style.left = `${Math.round(left)}px`;
      el.style.top = `${Math.round(top)}px`;
      el.dataset.side = side;
    };
    put();
    const ro = new ResizeObserver(put);
    ro.observe(el);
    window.addEventListener("scroll", put, true);
    window.addEventListener("resize", put);
    return () => {
      ro.disconnect();
      window.removeEventListener("scroll", put, true);
      window.removeEventListener("resize", put);
      try {
        el.hidePopover?.();
      } catch {
        /* already closed */
      }
    };
  }, [anchor]);
  // A click anywhere else closes it – another agent opens its own; Esc closes it and goes back to the agent
  useEffect(() => {
    const down = (e: PointerEvent) => {
      const t = e.target as Element;
      if (ref.current?.contains(t) || t.closest?.(".ui-hr__agent")) return;
      onClose();
    };
    const key = (e: globalThis.KeyboardEvent) => {
      if (e.key === "Escape") onClose(true);
    };
    // Tab past its last button closes it – the focus goes on to the log, as it reads
    const focus = (e: FocusEvent) => {
      const t = e.target as Element;
      if (ref.current?.contains(t) || t.closest?.(".ui-hr__agent")) return;
      onClose();
    };
    document.addEventListener("pointerdown", down);
    document.addEventListener("keydown", key);
    document.addEventListener("focusin", focus);
    return () => {
      document.removeEventListener("pointerdown", down);
      document.removeEventListener("keydown", key);
      document.removeEventListener("focusin", focus);
    };
  }, [onClose]);
  return (
    <div ref={ref} popover="manual" role="dialog" aria-label={label} className="ui-hr__card">
      {children}
    </div>
  );
}

export function HandoffRelay({
  agents,
  events: rawEvents,
  task,
  title = "Handoff Relay",
  time,
  autoPlay = true,
  speed = 1,
  onHandoff,
  onFinish,
  formatCost = dollars,
  actions,
  className,
}: HandoffRelayProps) {
  const controlled = time !== undefined;

  /* ---------- The run, in order ---------- */

  const events = useMemo(() => [...rawEvents].map((e) => ({ ...e, at: ms(e.at) })).sort((a, b) => a.at - b.at), [rawEvents]);
  const index = useMemo(() => new Map(agents.map((a, i) => [a.id, i])), [agents]);
  const color = (i: number) => agents[i]?.color ?? PALETTE[i % PALETTE.length];
  const endAt = events.length ? events[events.length - 1].at : 0;

  /* ---------- The clock: plays on its own unless `time` is given ---------- */

  const [clock, setClock] = useState(0);
  const [playing, setPlaying] = useState(autoPlay && !controlled);
  const clockRef = useRef(0);
  clockRef.current = clock;
  useEffect(() => {
    if (!playing || controlled) return;
    let raf = 0;
    let last = performance.now();
    let t = clockRef.current;
    const tick = (now: number) => {
      t += (now - last) * (Number.isFinite(speed) && speed > 0 ? speed : 1);
      last = now;
      if (t >= endAt) {
        setClock(endAt);
        setPlaying(false);
        return;
      }
      // A tenth of a second is all the clock shows – no need to render on every frame
      if (Math.floor(t / 100) !== Math.floor(clockRef.current / 100)) setClock(t);
      raf = requestAnimationFrame(tick);
    };
    raf = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(raf);
  }, [playing, controlled, speed, endAt]);
  const now = controlled ? ms(time!) : clock;

  /* ---------- Where the run stands at `now` ---------- */

  const seen = events.filter((e) => e.at <= now);
  const ended = seen.find((e) => e.end);
  // Who holds the baton: the first agent, then whoever the last handoff went to. Every agent that ever held it is
  // remembered – a hand-back to an earlier agent never undoes the ones that already worked – and so is how long each
  // one held it in all. A handoff to itself doesn't count
  let holder = agents.length ? 0 : -1;
  let handoffs = 0;
  let lastHandoff: (typeof events)[number] | undefined;
  const held = new Map<number, number>();
  const been = new Set<number>(agents.length ? [0] : []);
  let since = 0;
  for (const e of seen) {
    if (e.end) break;
    if (e.to === undefined || !index.has(e.to) || index.get(e.to) === holder) continue;
    held.set(holder, (held.get(holder) ?? 0) + e.at - since);
    holder = index.get(e.to)!;
    since = e.at;
    been.add(holder);
    handoffs++;
    lastHandoff = e;
  }
  if (holder >= 0) held.set(holder, (held.get(holder) ?? 0) + Math.max(0, (ended?.at ?? now) - since));
  // The furthest agent the baton reached – the lines up to it stay lit
  const furthest = Math.max(-1, ...been);
  const finished = !!ended;
  // What the run cost so far – a broken value counts as nothing
  const hasCost = events.some((e) => e.cost !== undefined);
  const spent = seen.reduce((sum, e) => sum + (Number.isFinite(e.cost) ? Math.max(0, e.cost!) : 0), 0);
  const failed = ended?.end === "failed";
  const state: "idle" | "running" | "paused" | "done" = finished ? "done" : controlled ? (now > 0 ? "running" : "idle") : playing ? "running" : now > 0 ? "paused" : "idle";
  const latestStep = [...seen].reverse().find((e) => e.agent === agents[holder]?.id && !e.to && !e.end);
  const stateOf = (i: number): "active" | "done" | "failed" | "waiting" =>
    i === holder ? (failed ? "failed" : finished ? "done" : state !== "idle" ? "active" : "waiting") : been.has(i) && state !== "idle" ? "done" : "waiting";
  /** An agent's name – one without a name is "Agent" everywhere, as on its tile */
  const nameOf = (i: number | undefined, fallback = "Agent") => (i === undefined || i < 0 || !agents[i] ? fallback : agents[i].name?.trim() || "Agent");

  /* ---------- Telling the outside about handoffs and the end – only for what happens while it plays ---------- */

  const prev = useRef({ handoffs, finished });
  useEffect(() => {
    const was = prev.current;
    prev.current = { handoffs, finished };
    if (state !== "running" && !finished) return;
    if (handoffs === was.handoffs + 1 && lastHandoff) {
      const from = agents[index.get(lastHandoff.agent) ?? -1];
      const to = agents[holder];
      if (from && to) onHandoff?.(from, to);
    }
    if (finished && !was.finished) onFinish?.();
  });

  /* ---------- The log keeps to its newest line, unless you scrolled up to read ---------- */

  const logRef = useRef<HTMLOListElement>(null);
  const stick = useRef(true);
  const shownCount = seen.length;
  const lastCount = useRef(shownCount);
  const glide = useRef(0);
  useLayoutEffect(() => {
    const el = logRef.current;
    if (!el) return;
    const grew = shownCount > lastCount.current;
    lastCount.current = shownCount;
    if (!stick.current && grew) return;
    cancelAnimationFrame(glide.current);
    const to = el.scrollHeight - el.clientHeight;
    const from = el.scrollTop;
    const still = typeof matchMedia === "function" && matchMedia("(prefers-reduced-motion: reduce)").matches;
    if (!grew || still || to <= from) {
      el.scrollTop = to;
      return;
    }
    // Its own short glide, in step with the new line rising in – the browser's smooth scroll lags behind
    const start = performance.now();
    const step = (t: number) => {
      const p = Math.min(1, (t - start) / 320);
      el.scrollTop = from + (to - from) * (1 - Math.pow(1 - p, 3));
      if (p < 1) glide.current = requestAnimationFrame(step);
    };
    glide.current = requestAnimationFrame(step);
    // A background tab barely runs frames – land on the newest line anyway
    const land = setTimeout(() => {
      if (stick.current) el.scrollTop = el.scrollHeight - el.clientHeight;
    }, 380);
    return () => clearTimeout(land);
  }, [shownCount]);
  useEffect(() => () => cancelAnimationFrame(glide.current), []);
  // Only a person scrolling lets go of the newest line – the log's own glide never does
  const touched = useRef(0);
  const byHand = () => {
    touched.current = performance.now();
    cancelAnimationFrame(glide.current);
  };
  const onScroll = () => {
    const el = logRef.current;
    if (!el) return;
    const atEnd = el.scrollHeight - el.scrollTop - el.clientHeight < 12;
    if (atEnd) stick.current = true;
    else if (performance.now() - touched.current < 400) stick.current = false;
  };

  /* ---------- Controls ---------- */

  const seek = (t: number) => {
    stick.current = true;
    setClock(Math.min(ms(t), endAt));
  };
  const restart = () => {
    seek(0);
    setPlaying(true);
  };
  const toggle = () => (finished ? restart() : setPlaying((p) => !p));
  // When each agent got the baton: the first at the start, the others at their first handoff
  const gotAt = (i: number) => (i === 0 ? 0 : events.find((e) => e.to === agents[i]?.id)?.at);

  /* An agent's card: opened by a click or Enter on its tile – Esc or Close goes back to the tile */
  const [open, setOpen] = useState<{ i: number; kb: boolean } | null>(null);
  const closeRef = useRef((back?: boolean) => {
    void back;
  });
  closeRef.current = (back?: boolean) => {
    const i = open?.i;
    setOpen(null);
    if (back && i !== undefined) tiles.current[i]?.focus();
  };
  const [onClose] = useState(() => (back?: boolean) => closeRef.current(back));

  /* Agents: one tab stop, arrows walk them, Enter jumps */
  const tiles = useRef<(HTMLButtonElement | null)[]>([]);
  const laneRef = useRef<HTMLDivElement>(null);
  const [edges, setEdges] = useState({ l: false, r: false });
  const measure = () => {
    const lane = laneRef.current;
    const row = lane?.firstElementChild as HTMLElement | null;
    if (!lane || !row) return;
    const a = lane.getBoundingClientRect();
    const b = row.getBoundingClientRect();
    const l = b.left < a.left - 1;
    const r = b.right > a.right + 1;
    setEdges((e) => (e.l === l && e.r === r ? e : { l, r }));
  };
  useEffect(() => {
    measure();
    const lane = laneRef.current;
    if (!lane) return;
    const ro = new ResizeObserver(measure);
    ro.observe(lane);
    return () => ro.disconnect();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [agents.length]);
  // When the baton moves to an agent out of sight, the row glides over to it
  useEffect(() => {
    const lane = laneRef.current;
    const tile = tiles.current[holder];
    if (!lane || !tile || lane.scrollWidth <= lane.clientWidth) return;
    const a = lane.getBoundingClientRect();
    const t = tile.getBoundingClientRect();
    if (t.left >= a.left + 8 && t.right <= a.right - 8) return;
    const still = typeof matchMedia === "function" && matchMedia("(prefers-reduced-motion: reduce)").matches;
    lane.scrollBy({ left: t.left + t.width / 2 - (a.left + a.width / 2), behavior: still ? "auto" : "smooth" });
  }, [holder]);
  const [focusAt, setFocusAt] = useState(0);
  const onAgentKey = (e: KeyboardEvent<HTMLButtonElement>, i: number) => {
    const n = agents.length;
    const to = { ArrowRight: i + 1, ArrowLeft: i - 1, Home: 0, End: n - 1 }[e.key];
    if (to === undefined) return;
    e.preventDefault();
    const next = Math.max(0, Math.min(n - 1, to));
    setFocusAt(next);
    tiles.current[next]?.focus();
  };

  /* ---------- What a screen reader hears ---------- */

  const said = finished
    ? `${ended!.text} after ${secs(ended!.at)}${handoffs ? `, ${handoffs} ${handoffs === 1 ? "handoff" : "handoffs"}` : ""}.`
    : holder >= 0 && state !== "idle"
      ? `${nameOf(holder)} has the task.`
      : "";

  /* ---------- The line: filled up to whoever holds the baton ---------- */

  const n = agents.length;
  // The line between agent i and i + 1 is lit once the baton passed it; the newest one gets a spark right away
  const lit = (i: number) => i < furthest && state !== "idle";
  // The line the last handoff ran along – only between neighbours; a jump back or ahead has no line of its own
  const sender = lastHandoff ? (index.get(lastHandoff.agent) ?? -1) : -1;
  const fresh = lastHandoff && state === "running" && now - lastHandoff.at < 1200 && Math.abs(sender - holder) === 1 ? Math.min(sender, holder) : -1;
  const label = state === "running" ? "Pause" : state === "done" ? "Replay" : now > 0 ? "Resume" : "Start";

  return (
    <div className={["ui-hr", className].filter(Boolean).join(" ")} data-state={state} style={{ "--ui-hr-n": Math.max(1, n) } as CSSProperties}>
      <style href="ui-handoff-relay" precedence="default">
        {css}
      </style>

      <header className="ui-hr__head">
        {/* The title, and what the run is about under it */}
        <span className="ui-hr__titles">
          <span className="ui-hr__title" title={title}>
            {title}
          </span>
          {task && (
            <span className="ui-hr__task" title={task}>
              <span className="ui-hr__task-text" dir="auto">
                {task}
              </span>
            </span>
          )}
        </span>
        <span className="ui-hr__sum">
          {/* The run's time and cost – counting up while it plays, the totals once it's through */}
          <span>{secs(finished ? ended!.at : now)}</span>
          {hasCost && <span>{formatCost(spent)}</span>}
        </span>
      </header>

      {/* The white card on the tray: the agents and the log */}
      <div className="ui-hr__panel">
      {n === 0 ? (
        <p className="ui-hr__empty">No agents in this run yet</p>
      ) : (
        <div ref={laneRef} className="ui-hr__lane" data-l={edges.l ? "" : undefined} data-r={edges.r ? "" : undefined} onScroll={measure}>
          <div className="ui-hr__agents" role="group" aria-label="Agents – Enter opens an agent's card">
            {agents.slice(1).map((_, i) => (
              <span key={i} className="ui-hr__seg" data-lit={lit(i) ? "" : undefined} style={{ "--i": i } as CSSProperties} aria-hidden="true">
                <span className="ui-hr__fill" />
                {lit(i) && <span className="ui-hr__spark" />}
                {i === fresh && <span key={handoffs} className="ui-hr__spark" data-burst="" />}
              </span>
            ))}
            {agents.map((a, i) => {
              const st = stateOf(i);
              return (
                <button
                  key={a.id}
                  ref={(el) => {
                    tiles.current[i] = el;
                  }}
                  type="button"
                  className="ui-hr__agent"
                  data-state={st}
                  tabIndex={i === focusAt ? 0 : -1}
                  aria-haspopup="dialog"
                  aria-expanded={open?.i === i}
                  data-open={open?.i === i ? "" : undefined}
                  style={{ "--c": color(i) } as CSSProperties}
                  onFocus={() => setFocusAt(i)}
                  onKeyDown={(e) => onAgentKey(e, i)}
                  onClick={(e) => setOpen((o) => (o?.i === i ? null : { i, kb: e.detail === 0 }))}
                  aria-label={`${nameOf(i)}${a.role ? `, ${a.role}` : ""}${a.model ? `, ${a.model}` : ""} – ${st === "active" ? "working" : st === "waiting" ? "waiting" : st}`}
                >
                  <span className="ui-hr__tile">
                    <Mark id={a.id} busy={st === "active" && state === "running"} />
                  </span>
                  <span className="ui-hr__name" dir="auto" title={a.name}>
                    {nameOf(i)}
                  </span>
                  <span className="ui-hr__role" dir="auto">
                    {st === "failed" ? "Failed" : (a.role ?? " ")}
                  </span>
                </button>
              );
            })}
          </div>
        </div>
      )}

      {open && agents[open.i] && tiles.current[open.i] && (() => {
        const i = open.i;
        const a = agents[i];
        const st = stateOf(i);
        const got = gotAt(i);
        const reached = got !== undefined && got <= now && st !== "waiting";
        const mine = seen.filter((e) => e.agent === a.id);
        const steps = mine.filter((e) => !e.to && !e.end).length;
        const cost = mine.reduce((sum, e) => sum + (Number.isFinite(e.cost) ? Math.max(0, e.cost!) : 0), 0);
        const from = i > 0 ? seen.find((e) => e.to === a.id && e.agent !== a.id) : undefined;
        const out = seen.find((e) => e.agent === a.id && e.to !== undefined && e.to !== a.id && index.has(e.to));
        // The tools it used, each logo once
        const tools: ReactNode[] = [];
        const kinds = new Set<unknown>();
        for (const e of mine) {
          if (!e.logo) continue;
          const kind = isValidElement(e.logo) ? e.logo.type : e.logo;
          if (kinds.has(kind)) continue;
          kinds.add(kind);
          tools.push(
            <span key={tools.length} className="ui-hr__icon" data-fill={e.logoFill ? "" : undefined}>
              {e.logo}
            </span>,
          );
        }
        const STATUS = { active: "Working", done: "Done", failed: "Failed", waiting: "Waiting" } as const;
        return (
          <Card anchor={tiles.current[i]!} label={nameOf(i)} focusIn={open.kb} onClose={onClose}>
            <div className="ui-hr__card-top">
              <span className="ui-hr__chip" data-status={st}>
                {STATUS[st]}
              </span>
              <span className="ui-hr__card-muted">
                Agent {i + 1} of {n}
              </span>
              <button type="button" className="ui-hr__card-close" aria-label="Close" onClick={() => onClose(true)}>
                <CloseIcon />
              </button>
            </div>
            <div className="ui-hr__card-who" style={{ "--c": color(i) } as CSSProperties}>
              <span className="ui-hr__card-mark">
                <Mark id={a.id} busy={st === "active" && state === "running"} />
              </span>
              <span className="ui-hr__card-name">
                <span className="ui-hr__card-title" dir="auto">
                  {nameOf(i)}
                </span>
                {(a.role || a.model) && (
                  <span className="ui-hr__card-muted" dir="auto">
                    {[a.role, a.model].filter(Boolean).join(" · ")}
                  </span>
                )}
              </span>
              {tools.length > 0 && <span className="ui-hr__card-tools">{tools}</span>}
            </div>
            {(from || out) && (
              <ul className="ui-hr__card-list" aria-label="Handoffs">
                {from && (
                  <li>
                    <span className="ui-hr__card-muted">From</span>
                    <span className="ui-hr__ink">{nameOf(index.get(from.agent), from.agent)}</span>
                    <span className="ui-hr__card-note" dir="auto">
                      {from.text}
                    </span>
                  </li>
                )}
                {out && (
                  <li>
                    <span className="ui-hr__card-muted">To</span>
                    <span className="ui-hr__ink">{nameOf(index.get(out.to!), out.to)}</span>
                    <span className="ui-hr__card-note" dir="auto">
                      {out.text}
                    </span>
                  </li>
                )}
              </ul>
            )}
            <dl className="ui-hr__card-stats">
              <div>
                <dt>Held it</dt>
                <dd>{reached ? secs(held.get(i) ?? 0) : "–"}</dd>
              </div>
              <div>
                <dt>Steps</dt>
                <dd>{reached ? steps : "–"}</dd>
              </div>
              <div>
                <dt>Cost</dt>
                <dd>{reached && hasCost ? formatCost(cost) : "–"}</dd>
              </div>
            </dl>
            {!controlled && got !== undefined && (
              <button
                type="button"
                className="ui-hr__card-jump"
                onClick={() => {
                  seek(got);
                  onClose(true);
                }}
              >
                <ArrowIcon />
                Jump to {secs(got)}
              </button>
            )}
          </Card>
        );
      })()}

      <ol ref={logRef} className="ui-hr__log" tabIndex={0} aria-label="Handoff log" onScroll={onScroll} onWheel={byHand} onTouchMove={byHand} onKeyDown={byHand} onPointerDown={byHand}>
        {seen.length === 0 && <li className="ui-hr__quiet">{events.length ? "Waiting for the first step" : "Nothing logged yet"}</li>}
        {seen.map((e, i) => {
          const who = index.get(e.agent);
          const to = e.to !== undefined ? index.get(e.to) : undefined;
          const kind = e.end ? e.end : to !== undefined ? "handoff" : "step";
          return (
            <li key={i} className="ui-hr__row" data-kind={kind}>
              {/* The tool's logo on a small white tile – or, for a handoff and a step without a tool, the agent's mark */}
              <span className="ui-hr__icon" data-fill={e.logo && e.logoFill && kind === "step" ? "" : undefined} style={{ "--c": color(to ?? who ?? 0) } as CSSProperties}>
                {e.logo && kind === "step" ? e.logo : <Mark id={agents[to ?? who ?? -1]?.id ?? e.agent} small />}
              </span>
              <span className="ui-hr__line" dir="auto">
                {kind === "handoff" ? (
                  <>
                    <span className="ui-hr__ink">{nameOf(who, e.agent)}</span>
                    <span className="ui-hr__arrow" aria-label="to">
                      →
                    </span>
                    <span className="ui-hr__ink">{nameOf(to)}</span> <span className="ui-hr__note">{e.text}</span>
                  </>
                ) : e.end ? (
                  <>
                    <span className="ui-hr__badge" data-kind={e.end} title={e.text}>
                      {e.text}
                    </span>{" "}
                    {e.note && <span className="ui-hr__note">{e.note}</span>}
                  </>
                ) : (
                  <>
                    {e.text} {e.note && <span className="ui-hr__note">{e.note}</span>}
                  </>
                )}
              </span>
              <span className="ui-hr__at">{secs(e.at)}</span>
            </li>
          );
        })}
      </ol>
      </div>

      <footer className="ui-hr__foot">
        {/* One line that swaps in place – the card never changes its height */}
        <span className="ui-hr__status" key={`${state}-${holder}`}>
          {state === "done" ? (
            <>
              <span className="ui-hr__badge" data-kind={ended!.end} title={ended!.text}>
                {ended!.text}
              </span>{" "}
              in <span className="ui-hr__num">{secs(ended!.at)}</span>
              {handoffs > 0 && (
                <>
                  <span className="ui-hr__sep"> · </span>
                  {handoffs} {handoffs === 1 ? "handoff" : "handoffs"}
                </>
              )}
            </>
          ) : state === "paused" ? (
            <>
              Paused at <span className="ui-hr__num">{secs(now)}</span>
            </>
          ) : state === "idle" || holder < 0 ? (
            <>Ready to start</>
          ) : (
            <>
              <span className="ui-hr__now" style={{ "--c": color(holder) } as CSSProperties}>
                <Mark id={agents[holder].id} busy={state === "running"} small />
              </span>
              <span className="ui-hr__ink">{nameOf(holder)}</span>
              <span className="ui-hr__sep"> · </span>
              <span dir="auto">{agents[holder].doing ?? latestStep?.text ?? "working"}</span>
            </>
          )}
        </span>
        {!controlled && events.length > 0 && (
          <span className="ui-hr__controls">
            {/* Replay already starts over once it's through – Restart is for the middle of a run */}
            {state !== "done" && (
              <button type="button" className="ui-hr__icon-btn" onClick={restart} disabled={state === "idle"} aria-label="Restart" title="Restart">
                <RestartIcon />
              </button>
            )}
            <button type="button" className="ui-hr__btn" onClick={toggle}>
              {state === "running" ? <PauseIcon /> : state === "done" ? <RestartIcon /> : <PlayIcon />}
              {label}
            </button>
          </span>
        )}
        {controlled && actions && actions.length > 0 && (
          <span className="ui-hr__controls">
            {actions.map((a) => (
              <button key={a.label} type="button" className="ui-hr__btn ui-hr__btn--text" onClick={a.onClick}>
                {a.label}
              </button>
            ))}
          </span>
        )}
      </footer>


      <div className="ui-hr__sr" aria-live="polite" aria-atomic="true">
        {said}
      </div>
    </div>
  );
}

const css = /* css */ `
/* Colors, sizes and motion as variables – override them on .ui-hr */
.ui-hr {
  --ui-hr-tray: var(--aui-subtle, #f0f0f0);
  --ui-hr-card: #ffffff;
  --ui-hr-strong: var(--aui-ink, #171717);
  --ui-hr-ink: var(--aui-ink, #171717);
  --ui-hr-text: var(--aui-muted, #6b6b6b);
  --ui-hr-muted: var(--aui-muted, #8a8a8a);
  --ui-hr-faint: var(--aui-placeholder, #b8b8b8);
  --ui-hr-line: var(--aui-border, #ececec);
  --ui-hr-hover: rgba(0, 0, 0, 0.05);
  --ui-hr-chip: #f5f5f5;
  --ui-hr-focus: var(--aui-focus, rgba(0, 96, 226, 0.7));
  /* The line: the way the baton went in light blue; sparks run on it – as in Agent Loop */
  --ui-hr-rail: #e3e3e3;
  --ui-hr-link: #a9d9ff;
  --ui-hr-spark: var(--aui-blue, #0190fe);
  --ui-hr-run-bg: #e3f3ff;
  --ui-hr-run-ink: #0070d6;
  /* The agents' marks, in order – the first is the library's agent blue */
  --ui-hr-c0: rgba(0, 96, 226, 0.78);
  --ui-hr-c1: #a651f0;
  --ui-hr-c2: #f28a2e;
  --ui-hr-c3: #5fc88a;
  --ui-hr-c4: #ee3e9e;
  --ui-hr-c5: #14b3f0;
  --ui-hr-c6: #13b3a0;
  --ui-hr-c7: #e8b000;
  /* The result badge */
  --ui-hr-approved-bg: #ddf2e6;
  --ui-hr-approved-ink: var(--aui-success, #1e8a4f);
  --ui-hr-failed-bg: #fde3df;
  --ui-hr-failed-ink: var(--aui-danger, #c4320a);
  /* How far a waiting agent steps back */
  --ui-hr-dim: 0.45;
  --ui-hr-edge: 0 0 0 1px var(--ui-hr-line), 0 1px 2px rgba(0, 0, 0, 0.04);
  --ui-hr-pop: 0 0 0 1px var(--ui-hr-line), 0 16px 36px -12px rgba(0, 0, 0, 0.22);
  --ui-hr-row: 34px;
  --ui-hr-rows: 5;
  --ui-hr-tile: 40px;
  /* Room between a tile and the line that leaves it */
  --ui-hr-gap: 14px;
  --ui-hr-tail: 20px;
  --ui-hr-glide: 700ms;
  --ui-hr-ease: var(--aui-ease, cubic-bezier(0.22, 1, 0.36, 1));
  position: relative;
  box-sizing: border-box;
  display: grid;
  width: 100%;
  min-width: 0;
  padding: 4px;
  border-radius: var(--aui-radius-lg, 16px);
  background: var(--ui-hr-tray);
  container: ui-hr / inline-size;
  font-family: var(--aui-font, "Inter", ui-sans-serif, system-ui, -apple-system, "Segoe UI", Roboto, sans-serif);
  font-size: 14px;
  font-weight: 400;
  line-height: 20px;
  letter-spacing: -0.006em;
  color: var(--ui-hr-text);
  text-align: left;
  -webkit-font-smoothing: antialiased;
}
.ui-hr *, .ui-hr *::before, .ui-hr *::after { box-sizing: border-box; }
:where(.ui-hr) button { margin: 0; padding: 0; border: 0; background: none; font: inherit; color: inherit; letter-spacing: inherit; text-align: inherit; cursor: pointer; -webkit-tap-highlight-color: transparent; }
.ui-hr button:focus-visible { outline: 2px solid var(--ui-hr-focus); outline-offset: 2px; }
.ui-hr button:disabled { cursor: default; }
.ui-hr svg { display: block; flex: none; }
.ui-hr__sr { position: absolute; width: 1px; height: 1px; overflow: hidden; clip-path: inset(50%); white-space: nowrap; }
.ui-hr__num { font-variant-numeric: tabular-nums; }
.ui-hr__ink { color: var(--ui-hr-ink); }
.ui-hr__note { color: var(--ui-hr-muted); }
.ui-hr__sep { color: var(--ui-hr-faint); }

/* ----- On the tray: the title, what the run is about under it, the run's time and cost ----- */
.ui-hr__head { display: flex; align-items: flex-start; gap: 12px; min-width: 0; padding: 8px 10px 12px; }
.ui-hr__titles { display: grid; flex: 1 1 0; gap: 1px; min-width: 0; }
.ui-hr__title { min-width: 0; overflow: hidden; font-weight: 600; color: var(--ui-hr-strong); white-space: nowrap; text-overflow: ellipsis; }
.ui-hr__task { display: flex; align-items: center; gap: 6px; min-width: 0; font-size: 12.5px; line-height: 18px; color: var(--ui-hr-muted); }
.ui-hr__task-text { min-width: 0; overflow: hidden; white-space: nowrap; text-overflow: ellipsis; }
.ui-hr__icon > svg { width: 100%; height: 100%; }
.ui-hr__sum { display: flex; flex: none; gap: 12px; margin-left: auto; padding-top: 1px; font-size: 12.5px; line-height: 18px; color: var(--ui-hr-muted); font-variant-numeric: tabular-nums; white-space: nowrap; }
.ui-hr__sum > span:first-child { font-weight: 600; color: var(--ui-hr-ink); }

/* ----- The white card on the tray: the agents and the log ----- */
.ui-hr__panel { display: grid; min-width: 0; border-radius: calc(var(--aui-radius-lg, 16px) - 4px); background: var(--aui-surface, var(--ui-hr-card)); box-shadow: var(--aui-shadow-card, var(--ui-hr-edge)); }
.ui-hr__empty { margin: 0; padding: 28px 16px; font-size: 12.5px; text-align: center; color: var(--ui-hr-muted); }

/* ----- The agents, on one line ----- */
/* The line over the log sits under the agents – the log itself shows exactly its rows, no half row at the top */
.ui-hr__lane { box-shadow: inset 0 -1px 0 var(--ui-hr-line); min-width: 0; padding: 28px 8px 24px; overflow-x: auto; scrollbar-width: none; }
.ui-hr__lane::-webkit-scrollbar { display: none; }
/* Agents running on out of sight: the row fades out at that edge */
.ui-hr__lane[data-r] { -webkit-mask-image: linear-gradient(to right, #000 calc(100% - 40px), transparent); mask-image: linear-gradient(to right, #000 calc(100% - 40px), transparent); }
.ui-hr__lane[data-l] { -webkit-mask-image: linear-gradient(to left, #000 calc(100% - 40px), transparent); mask-image: linear-gradient(to left, #000 calc(100% - 40px), transparent); }
.ui-hr__lane[data-l][data-r] { -webkit-mask-image: linear-gradient(to right, transparent, #000 40px, #000 calc(100% - 40px), transparent); mask-image: linear-gradient(to right, transparent, #000 40px, #000 calc(100% - 40px), transparent); }
.ui-hr__agents { position: relative; display: grid; grid-template-columns: repeat(var(--ui-hr-n), minmax(74px, 1fr)); min-width: calc(var(--ui-hr-n) * 74px); isolation: isolate; }
.ui-hr__agent { display: grid; justify-items: center; min-width: 0; padding: 0 4px; border-radius: calc(var(--aui-radius-sm, 7px) + 1px); transition: opacity 320ms ease; }
.ui-hr__agent[data-state="waiting"] { opacity: var(--ui-hr-dim); }
.ui-hr__agent:hover, .ui-hr__agent[data-open] { opacity: 1; }
/* The agent whose card is open: its tile lifts a little */
.ui-hr__agent[data-open] .ui-hr__tile { box-shadow: var(--ui-hr-edge), 0 6px 14px -6px rgba(0, 0, 0, 0.2); }
/* A small white tile with the agent's mark */
.ui-hr__tile { position: relative; display: grid; place-items: center; width: var(--ui-hr-tile); height: var(--ui-hr-tile); margin-bottom: 10px; border-radius: 12px; background: var(--aui-surface, var(--ui-hr-card)); box-shadow: var(--ui-hr-edge); color: var(--c); transition: transform 420ms var(--ui-hr-ease), box-shadow 200ms ease; }
.ui-hr__agent[data-state="waiting"] .ui-hr__tile { color: var(--ui-hr-faint); }
.ui-hr__agent[data-state="active"] .ui-hr__tile { animation: ui-hr-take 520ms var(--ui-hr-ease); }
.ui-hr__agent[data-state="failed"] .ui-hr__tile { color: var(--ui-hr-failed-ink); }
.ui-hr__name { max-width: 100%; overflow: hidden; font-weight: 500; color: var(--ui-hr-ink); white-space: nowrap; text-overflow: ellipsis; }
.ui-hr__role { max-width: 100%; overflow: hidden; font-size: 12.5px; line-height: 18px; color: var(--ui-hr-muted); white-space: nowrap; text-overflow: ellipsis; }
.ui-hr__agent[data-state="failed"] .ui-hr__role { color: var(--ui-hr-failed-ink); }
/* While it holds the baton, a light shimmer runs over its name */
.ui-hr[data-state="running"] .ui-hr__agent[data-state="active"] .ui-hr__name {
  background: linear-gradient(90deg, var(--ui-hr-ink) 0 40%, var(--ui-hr-faint) 50%, var(--ui-hr-ink) 60% 100%) 0 0 / 250% 100%;
  -webkit-background-clip: text;
  background-clip: text;
  color: transparent;
  animation: ui-hr-shine 1100ms linear infinite;
}

/* The pixel mark – a 3×3 pattern of the agent's own */
.ui-hr__mark { display: grid; grid-template-columns: repeat(3, 3px); grid-auto-rows: 3px; gap: 1.5px; place-content: center; width: 16px; height: 16px; }
.ui-hr__mark i { border-radius: 0.75px; background: currentColor; opacity: 0; transition: opacity 240ms ease; }
.ui-hr__mark i[data-on] { opacity: 1; }
.ui-hr__mark[data-small] { grid-template-columns: repeat(3, 2.5px); grid-auto-rows: 2.5px; gap: 1px; width: 12px; height: 12px; }
.ui-hr__mark[data-busy] i[data-on] { animation: ui-hr-pixel 1.2s ease-in-out infinite both; }

/* The line between two agents, at the tiles' middle height – it keeps the same room to both tiles */
.ui-hr__seg { position: absolute; top: calc(var(--ui-hr-tile) / 2 - 1px); inset-inline-start: calc((var(--i) + 0.5) * 100% / var(--ui-hr-n) + var(--ui-hr-tile) / 2 + var(--ui-hr-gap)); width: calc(100% / var(--ui-hr-n) - var(--ui-hr-tile) - var(--ui-hr-gap) * 2); height: 2px; overflow: hidden; border-radius: 2px; background: var(--ui-hr-rail); }
/* Once the baton passed, the line fills in light blue from where it came */
.ui-hr__fill { position: absolute; inset: 0; background: var(--ui-hr-link); transform: scaleX(0); transform-origin: left; transition: transform var(--ui-hr-glide) var(--ui-hr-ease); }
.ui-hr__seg[data-lit] .ui-hr__fill { transform: scaleX(1); }
/* A spark – a line on the line, full at its head and fading to nothing at its tail. One runs at the handoff,
   later ones now and then, each line a little out of step with the next */
.ui-hr__spark { position: absolute; top: 0; left: 0; width: var(--ui-hr-tail); height: 2px; border-radius: 2px; background: linear-gradient(90deg, transparent, var(--ui-hr-spark)); opacity: 0; animation: ui-hr-spark 3400ms linear calc(var(--i) * 1300ms + 900ms) infinite; }
.ui-hr__spark[data-burst] { animation: ui-hr-burst var(--ui-hr-glide) var(--ui-hr-ease) both; }
.ui-hr:not([data-state="running"]) .ui-hr__spark:not([data-burst]) { animation-play-state: paused; }
.ui-hr[data-state="idle"] .ui-hr__spark { display: none; }
.ui-hr:dir(rtl) .ui-hr__seg, .ui-hr:dir(rtl) .ui-hr__card-jump svg, .ui-hr__line:dir(rtl) .ui-hr__arrow { scale: -1 1; }
.ui-hr__arrow { display: inline-block; }

/* ----- The log: steps quiet, handoffs in ink, the time on the right ----- */
.ui-hr__log { display: grid; align-content: start; height: calc(var(--ui-hr-rows) * var(--ui-hr-row)); margin: 8px 0; padding: 0; overflow-y: auto; overscroll-behavior: contain; list-style: none; scrollbar-width: none; }
.ui-hr__log::-webkit-scrollbar { display: none; }
.ui-hr__log:focus-visible { outline: 2px solid var(--ui-hr-focus); outline-offset: -2px; }
.ui-hr__row { display: flex; align-items: center; gap: 10px; min-width: 0; height: var(--ui-hr-row); padding: 0 16px; animation: ui-hr-rise 220ms var(--ui-hr-ease) both; }
/* The tool's logo – or the agent's mark – on a small white tile, as in Agent Checkpoints */
.ui-hr__icon { display: grid; flex: none; place-items: center; width: 22px; height: 22px; padding: 4px; overflow: hidden; border-radius: 7px; background: var(--aui-surface, var(--ui-hr-card)); box-shadow: var(--ui-hr-edge); color: var(--c); }
/* A logo that is a square of its own fills the tile edge to edge */
.ui-hr__icon[data-fill] { padding: 0; }
.ui-hr__row[data-kind="step"] .ui-hr__icon:has(.ui-hr__mark) { color: var(--ui-hr-faint); }
.ui-hr__line { flex: 1 1 0; min-width: 0; overflow: hidden; white-space: nowrap; text-overflow: ellipsis; }
.ui-hr__row[data-kind="handoff"] .ui-hr__ink { font-weight: 500; }
.ui-hr__arrow { margin: 0 5px; color: var(--ui-hr-faint); }
.ui-hr__at { flex: none; min-width: 36px; font-size: 12.5px; line-height: 18px; color: var(--ui-hr-muted); text-align: right; font-variant-numeric: tabular-nums; }
.ui-hr__badge { display: inline-block; height: 20px; padding: 0 8px; border-radius: 999px; background: var(--ui-hr-approved-bg); font-size: 11.5px; font-weight: 500; line-height: 20px; color: var(--ui-hr-approved-ink); vertical-align: 1px; animation: ui-hr-pop 260ms var(--ui-hr-ease) both; }
.ui-hr__badge { max-width: 100%; overflow: hidden; white-space: nowrap; text-overflow: ellipsis; vertical-align: middle; }
.ui-hr__status .ui-hr__badge { max-width: 60%; }
.ui-hr__badge[data-kind="failed"] { background: var(--ui-hr-failed-bg); color: var(--ui-hr-failed-ink); }
.ui-hr__quiet { display: grid; place-items: center; height: calc(var(--ui-hr-rows) * var(--ui-hr-row)); font-size: 12.5px; color: var(--ui-hr-faint); }

/* ----- On the tray under the card: what happens now, and the controls ----- */
.ui-hr__foot { display: flex; align-items: center; gap: 8px; min-width: 0; height: 46px; padding: 4px 4px 0 10px; }
.ui-hr__now { display: inline-grid; place-items: center; width: 12px; height: 20px; margin-right: 8px; color: var(--c); vertical-align: top; }
.ui-hr__status { min-width: 0; overflow: hidden; font-size: 13px; white-space: nowrap; text-overflow: ellipsis; animation: ui-hr-rise 220ms var(--ui-hr-ease) both; }
.ui-hr__status .ui-hr__ink { font-weight: 500; }
.ui-hr__controls { display: flex; flex: none; align-items: center; gap: 4px; margin-left: auto; }
.ui-hr__icon-btn { display: grid; place-items: center; width: 32px; height: 32px; border-radius: 999px; color: var(--ui-hr-muted); transition: background-color 160ms ease, color 160ms ease, opacity 160ms ease; }
.ui-hr__icon-btn:not(:disabled):hover { background: var(--ui-hr-hover); color: var(--ui-hr-ink); }
.ui-hr__icon-btn:disabled { opacity: 0.4; }
.ui-hr__btn { display: inline-flex; align-items: center; gap: 6px; height: 32px; padding: 0 14px 0 10px; border-radius: 999px; background: var(--aui-surface, var(--ui-hr-card)); box-shadow: var(--ui-hr-edge); font-size: 13px; font-weight: 500; color: var(--ui-hr-strong); transition: box-shadow 160ms ease; }
.ui-hr__btn svg { color: var(--ui-hr-muted); }
.ui-hr__btn--text { padding: 0 14px; }
.ui-hr__btn:hover { box-shadow: var(--ui-hr-pop); }
.ui-hr__btn:active, .ui-hr__icon-btn:active { transform: scale(0.97); }

/* ----- Narrow: smaller names ----- */
@container ui-hr (max-width: 420px) {
  .ui-hr__agents { --ui-hr-gap: 6px; }
  .ui-hr__agent { padding: 0 2px; }
  .ui-hr__name { font-size: 13px; line-height: 18px; }
  .ui-hr__role { font-size: 12px; line-height: 16px; }
}

/* ----- An agent's card ----- */
.ui-hr__card { position: fixed; inset: auto; margin: 0; border: 0; overflow: visible; display: grid; gap: 10px; width: min(276px, calc(100vw - 24px)); padding: 12px; border-radius: 14px; background: var(--aui-overlay, var(--ui-hr-card)); box-shadow: var(--aui-shadow-popover, var(--ui-hr-pop)); color: var(--ui-hr-text); font-family: var(--aui-font, "Inter", ui-sans-serif, system-ui, -apple-system, "Segoe UI", Roboto, sans-serif); font-size: 12.5px; line-height: 18px; letter-spacing: -0.006em; text-align: left; -webkit-font-smoothing: antialiased; animation: ui-hr-card 180ms var(--ui-hr-ease) both; }
.ui-hr__card:not(:popover-open) { display: none; }
.ui-hr__card[data-side="above"] { animation-name: ui-hr-card-up; }
.ui-hr__card-top { display: flex; align-items: center; gap: 6px; min-width: 0; min-height: 22px; }
.ui-hr__chip { flex: none; height: 20px; padding: 0 8px; border-radius: 999px; background: var(--ui-hr-chip); font-size: 11.5px; font-weight: 500; line-height: 20px; color: var(--ui-hr-text); }
.ui-hr__chip[data-status="active"] { background: var(--ui-hr-run-bg); color: var(--ui-hr-run-ink); }
.ui-hr__chip[data-status="done"] { background: var(--ui-hr-approved-bg); color: var(--ui-hr-approved-ink); }
.ui-hr__chip[data-status="failed"] { background: var(--ui-hr-failed-bg); color: var(--ui-hr-failed-ink); }
.ui-hr__card-muted { min-width: 0; overflow: hidden; color: var(--ui-hr-muted); white-space: nowrap; text-overflow: ellipsis; }
.ui-hr__card-close { display: grid; place-items: center; flex: none; width: 24px; height: 24px; margin: -2px -4px -2px auto; border-radius: 999px; color: var(--ui-hr-muted); }
.ui-hr__card-close:hover { background: var(--ui-hr-hover); color: var(--ui-hr-ink); }
.ui-hr__card-who { display: flex; align-items: center; gap: 10px; min-width: 0; }
.ui-hr__card-mark { display: grid; flex: none; place-items: center; width: 34px; height: 34px; border-radius: 10px; background: var(--aui-surface, var(--ui-hr-card)); box-shadow: var(--ui-hr-edge); color: var(--c); }
.ui-hr__card-name { display: grid; flex: 1 1 0; min-width: 0; }
.ui-hr__card-title { min-width: 0; overflow: hidden; font-size: 14px; line-height: 20px; font-weight: 600; color: var(--ui-hr-strong); white-space: nowrap; text-overflow: ellipsis; }
/* The tools it used, as small overlapping tiles */
.ui-hr__card-tools { display: flex; flex: none; }
.ui-hr__card-tools .ui-hr__icon { box-shadow: var(--ui-hr-edge), 0 0 0 2px var(--aui-overlay, var(--ui-hr-card)); }
.ui-hr__card-tools .ui-hr__icon + .ui-hr__icon { margin-left: -4px; }
.ui-hr__card-list { display: grid; gap: 4px; margin: 0; padding: 10px 0 0; border-top: 1px solid var(--ui-hr-line); list-style: none; }
.ui-hr__card-list > li { display: flex; align-items: baseline; gap: 6px; min-width: 0; }
.ui-hr__card-list > li > .ui-hr__card-muted { flex: none; width: 32px; }
.ui-hr__card-list > li > .ui-hr__ink { flex: none; font-weight: 500; }
.ui-hr__card-note { min-width: 0; overflow: hidden; color: var(--ui-hr-muted); white-space: nowrap; text-overflow: ellipsis; }
.ui-hr__card-stats { display: grid; grid-template-columns: repeat(3, minmax(0, 1fr)); gap: 6px; margin: 0; padding-top: 10px; border-top: 1px solid var(--ui-hr-line); }
.ui-hr__card-stats div { min-width: 0; }
.ui-hr__card-stats dt { color: var(--ui-hr-muted); font-size: 11.5px; line-height: 16px; }
.ui-hr__card-stats dd { margin: 0; overflow: hidden; color: var(--ui-hr-ink); font-weight: 600; font-variant-numeric: tabular-nums; white-space: nowrap; text-overflow: ellipsis; }
.ui-hr__card-jump { display: inline-flex; align-items: center; justify-content: center; gap: 6px; height: 32px; border-radius: 999px; background: var(--ui-hr-chip); font-size: 13px; font-weight: 500; color: var(--ui-hr-strong); transition: background-color 160ms ease; }
.ui-hr__card-jump svg { color: var(--ui-hr-muted); }
.ui-hr__card-jump:hover { background: var(--ui-hr-hover); }
.ui-hr__card-jump:active { transform: scale(0.98); }

@keyframes ui-hr-pixel { 0%, 100% { opacity: 1; } 50% { opacity: 0.2; } }
@keyframes ui-hr-shine { from { background-position: 100% 0; } to { background-position: 0 0; } }
@keyframes ui-hr-take { 0% { transform: scale(1); } 45% { transform: scale(1.12); } 100% { transform: scale(1); } }
@keyframes ui-hr-spark { 0% { left: calc(var(--ui-hr-tail) * -1); opacity: 0; } 4%, 24% { opacity: 1; } 30%, 100% { left: 100%; opacity: 0; } }
@keyframes ui-hr-burst { 0% { left: calc(var(--ui-hr-tail) * -1); opacity: 0; } 12%, 80% { opacity: 1; } 100% { left: 100%; opacity: 0; } }
@keyframes ui-hr-card { from { opacity: 0; transform: translateY(-4px) scale(0.98); } }
@keyframes ui-hr-card-up { from { opacity: 0; transform: translateY(4px) scale(0.98); } }
@keyframes ui-hr-pop { from { opacity: 0; transform: scale(0.8); } }
@keyframes ui-hr-rise { from { opacity: 0; transform: translateY(4px); } }

@media (prefers-reduced-motion: reduce) {
  .ui-hr *, .ui-hr *::before, .ui-hr *::after { animation: none !important; transition: none !important; }
  .ui-hr .ui-hr__agent .ui-hr__name { background: none; color: var(--ui-hr-ink); }
}

/* Dark mode: follows a .dark class or data-theme="dark" on any ancestor, e.g. <html> */
:where(.dark, [data-theme="dark"]) .ui-hr {
  --ui-hr-tray: var(--aui-subtle, #1a1a1c);
  --ui-hr-card: #232326;
  --ui-hr-strong: var(--aui-ink, #f5f5f5);
  --ui-hr-ink: var(--aui-ink, #f0f0f0);
  --ui-hr-text: var(--aui-muted, #a1a1a1);
  --ui-hr-muted: var(--aui-muted, #8a8a8a);
  --ui-hr-faint: var(--aui-placeholder, #5c5c5c);
  --ui-hr-line: var(--aui-border, #2e2e31);
  --ui-hr-hover: rgba(255, 255, 255, 0.07);
  --ui-hr-chip: #2b2b2f;
  --ui-hr-focus: var(--aui-focus, rgba(77, 141, 255, 0.8));
  --ui-hr-rail: #36363b;
  --ui-hr-link: #2a6aa6;
  --ui-hr-spark: #4d8dff;
  --ui-hr-run-bg: #1d364d;
  --ui-hr-run-ink: #8bcbfe;
  --ui-hr-c0: rgba(77, 141, 255, 0.85);
  --ui-hr-c1: #b77cf5;
  --ui-hr-approved-bg: #193827;
  --ui-hr-approved-ink: var(--aui-success, #5fc88a);
  --ui-hr-failed-bg: #3d1f1b;
  --ui-hr-failed-ink: var(--aui-danger, #ff8a7a);
  --ui-hr-edge: 0 0 0 1px var(--ui-hr-line), 0 1px 2px rgba(0, 0, 0, 0.3);
  --ui-hr-pop: 0 0 0 1px var(--ui-hr-line), 0 16px 36px -12px rgba(0, 0, 0, 0.6);
}
`;
