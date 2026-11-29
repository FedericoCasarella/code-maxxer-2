"use client";

import { useId, useState, type CSSProperties, type KeyboardEvent, type ReactNode } from "react";

/*
 * Tool Activity – which tools an agent used, day by day, as a field of dots, in a single self-contained file.
 *   · a soft gray tray with the title and an Open button; a white card on it with today's calls in a pill, the calls
 *     of the whole stretch large, and the days as columns of dots on the right – one row per tool
 *   · a dot lights up in its tool's color once the tool was used that day – the more calls, the stronger; unused
 *     ones stay a quiet gray, and a dot that lights up for the first time pops once
 *   · point at a dot (or move with the arrow keys, all four ways) for its day, tool and calls – the rest steps back
 * Pass the tools and the days; it draws what it gets. The styles are injected below.
 */

export type ActivityTool = {
  id: string;
  name: string;
  /** Its dots' color – defaults to the next one of the palette, blue and pink first */
  color?: string;
};

export type ActivityDay = {
  /** Its label under the column, one of its own – e.g. "14" */
  label: string;
  /** Calls per tool id that day */
  counts: Record<string, number>;
};

export type ToolActivityProps = {
  /** One row each, top to bottom */
  tools: ActivityTool[];
  /** Oldest first – the last one is today */
  days: ActivityDay[];
  /** What a count is – "calls" by default */
  unit?: string;
  title?: string;
  /** A small mark before the title – defaults to a bolt */
  icon?: ReactNode;
  /** The button on the top right – it shows when onAction is given */
  actionLabel?: string;
  onAction?: () => void;
  className?: string;
};

/* ---------- Helpers ---------- */

/** The library's loud accents, blue and pink first – kept as variables, so dark mode can lighten them */
const PALETTE = [0, 1, 2, 3, 4, 5, 6, 7].map((i) => `var(--ui-aac-c${i})`);
const count = (n: number | undefined) => (n !== undefined && Number.isFinite(n) && n > 0 ? Math.round(n) : 0);
const fmt = (n: number) => n.toLocaleString("en-US");
/** The large total: exact up to 99,999, then short – 1.29M – so a number is never cut off */
const big = (n: number) => (n < 100_000 ? fmt(n) : n < 1_000_000 ? `${Math.round(n / 1000)}k` : `${(n / 1_000_000).toFixed(n < 10_000_000 ? 2 : 1)}M`);

/* ---------- Icons ---------- */

/* A bolt (drawn for affectUI) */
const BoltIcon = () => (
  <svg width="16" height="16" viewBox="0 0 16 16" fill="none" aria-hidden="true">
    <path d="M9.2 1.6 3.4 9h4.1l-.9 5.4L12.6 7H8.4l.8-5.4Z" fill="currentColor" />
  </svg>
);
/* Arrow: Hugeicons Free (MIT, © Hugeicons, hugeicons.com) */
const ArrowIcon = () => (
  <svg width="14" height="14" viewBox="0 0 24 24" fill="none" aria-hidden="true">
    <path d="M20 12L4 12M20 12L15 17M20 12L15 7" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" />
  </svg>
);

export function ToolActivity({ tools, days, unit = "calls", title = "Tool Activity", icon, actionLabel = "Open", onAction, className }: ToolActivityProps) {
  const tipId = `${useId()}-tip`;
  const [hover, setHover] = useState<{ d: number; t: number } | null>(null);
  const [active, setActive] = useState<{ d: number; t: number } | null>(null);

  const D = days.length;
  const T = tools.length;
  const color = (t: number) => tools[t]?.color ?? PALETTE[t % PALETTE.length];
  // Every tool against its own busiest day, so a quiet tool still reads
  // Labels: as many as fit the narrowest chart (a phone), counted from today
  const longest = days.reduce((m, day) => Math.max(m, day.label.length), 0);
  const every = Math.max(2, Math.ceil((D * (longest * 6 + 12)) / 100));
  const most = tools.map((tool) => Math.max(1, ...days.map((day) => count(day.counts[tool.id]))));
  const today = D ? tools.reduce((sum, tool) => sum + count(days[D - 1].counts[tool.id]), 0) : 0;
  const total = days.reduce((sum, day) => sum + tools.reduce((s, tool) => s + count(day.counts[tool.id]), 0), 0);
  const shown = hover ?? active;
  const pick = shown && shown.d < D && shown.t < T ? { day: days[shown.d], tool: tools[shown.t], n: count(days[shown.d].counts[tools[shown.t].id]) } : undefined;

  const onKeyDown = (e: KeyboardEvent<HTMLDivElement>) => {
    if (!D || !T) return;
    const at = active ?? { d: D - 1, t: 0 };
    const moves: Record<string, [number, number]> = { ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1] };
    if (e.key in moves) {
      e.preventDefault();
      const [dd, dt] = active ? moves[e.key] : [0, 0];
      setActive({ d: Math.max(0, Math.min(D - 1, at.d + dd)), t: Math.max(0, Math.min(T - 1, at.t + dt)) });
    } else if (e.key === "Home" || e.key === "End") {
      e.preventDefault();
      setActive({ d: e.key === "Home" ? 0 : D - 1, t: at.t });
    } else if (e.key === "Escape") setActive(null);
  };

  return (
    <div className={["ui-aac", className].filter(Boolean).join(" ")} style={{ "--D": Math.max(1, D), "--T": Math.max(1, T) } as CSSProperties}>
      <style href="ui-tool-activity" precedence="default">
        {css}
      </style>

      <header className="ui-aac__head">
        <span className="ui-aac__icon">{icon ?? <BoltIcon />}</span>
        <span className="ui-aac__title" title={title}>
          {title}
        </span>
        {onAction && (
          <button type="button" className="ui-aac__btn" onClick={onAction}>
            {actionLabel}
            <ArrowIcon />
          </button>
        )}
      </header>

      <div className="ui-aac__panel">
        {/* Today in the pill, the whole stretch large */}
        <div className="ui-aac__now">
          <span className="ui-aac__pill">
            Today<span className="ui-aac__sep">·</span>
            <b>{fmt(today)}</b>
          </span>
          <span className="ui-aac__value">
            {big(total)} <span className="ui-aac__unit">{unit}</span>
          </span>
          <span className="ui-aac__state">
            {D} {D === 1 ? "day" : "days"} · {T} {T === 1 ? "tool" : "tools"}
          </span>
        </div>

        {/* The days as columns of dots, one row per tool – arrow keys walk them */}
        <div
          className="ui-aac__chart"
          role="group"
          tabIndex={D && T ? 0 : -1}
          aria-label={`${title}: ${fmt(total)} ${unit} over ${D} days – arrow keys show each day and tool`}
          aria-describedby={pick ? tipId : undefined}
          onKeyDown={onKeyDown}
          onBlur={() => setActive(null)}
          onMouseLeave={() => setHover(null)}
          data-picking={pick ? "" : undefined}
        >
          <div className="ui-aac__plot">
          <div className="ui-aac__grid">
            {days.map((day, d) =>
              tools.map((tool, t) => {
                const n = count(day.counts[tool.id]);
                const on = shown?.d === d && shown?.t === t;
                return (
                  <span
                    // The dot remounts the moment its tool is first used that day – so it pops once
                    key={`${day.label}:${tool.id}:${n > 0 ? 1 : 0}`}
                    className="ui-aac__dot"
                    data-used={n > 0 ? "" : undefined}
                    data-on={on ? "" : undefined}
                    data-lit={shown && (shown.d === d || shown.t === t) ? "" : undefined}
                    style={{ gridColumn: d + 1, gridRow: t + 1, "--c": color(t), "--a": n > 0 ? 0.35 + 0.65 * (n / most[t]) : 1, "--w": `${(d + t) * 14}ms` } as CSSProperties}
                    onMouseEnter={() => setHover({ d, t })}
                  />
                );
              }),
            )}
          </div>
            {pick && shown && (
              <span
                id={tipId}
                role="tooltip"
                className="ui-aac__tip"
                data-side={shown.d > D / 2 ? "left" : "right"}
                style={{ "--x": `${((shown.d + 0.5) / D) * 100}%`, "--y": `${((shown.t + 0.5) / T) * 100}%`, "--c": color(shown.t) } as CSSProperties}
                key={`${shown.d}:${shown.t}`}
              >
                <span className="ui-aac__tip-head">
                  <i aria-hidden="true" />
                  <span dir="auto">{pick.tool.name}</span>
                </span>
                <span className="ui-aac__tip-row">
                  <span>Day {pick.day.label}</span>
                  <b>
                    {fmt(pick.n)} {unit}
                  </b>
                </span>
              </span>
            )}
          </div>
          {T > 0 && (
          <div className="ui-aac__labels" aria-hidden="true">
            {days.map((day, d) => (
              <span key={day.label} data-on={shown?.d === d ? "" : undefined} data-show={(D - 1 - d) % every === 0 ? "" : undefined} style={{ gridColumn: d + 1 }}>
                {day.label}
              </span>
            ))}
          </div>
          )}
          {!(D && T) && <span className="ui-aac__empty">No activity yet</span>}
        </div>
      </div>
    </div>
  );
}

const css = /* css */ `
/* Colors, sizes and motion as variables – override them on .ui-aac – the classic style: a gray tray, a white card */
.ui-aac {
  --ui-aac-frame: var(--aui-subtle, #f0f0f0);
  --ui-aac-card: #ffffff;
  --ui-aac-strong: var(--aui-ink, #171717);
  --ui-aac-ink: var(--aui-ink, #171717);
  --ui-aac-text: var(--aui-muted, #6b6b6b);
  --ui-aac-muted: var(--aui-muted, #8a8a8a);
  --ui-aac-faint: var(--aui-placeholder, #b8b8b8);
  --ui-aac-line: var(--aui-border, #ececec);
  --ui-aac-focus: var(--aui-focus, rgba(0, 96, 226, 0.7));
  --ui-aac-pink: #ee3e9e;
  /* This card's accent for its icon – every agent chart card has one of its own */
  --ui-aac-icon: #f28a2e;
  /* The tools' colors, in order – the library's loud accents, blue and pink first */
  --ui-aac-c0: #0190fe;
  --ui-aac-c1: #ee3e9e;
  --ui-aac-c2: #a651f0;
  --ui-aac-c3: #14b3f0;
  --ui-aac-c4: #f28a2e;
  --ui-aac-c5: #5fc88a;
  --ui-aac-c6: #13b3a0;
  --ui-aac-c7: #e8b000;
  --ui-aac-off: rgba(0, 0, 0, 0.08);
  --ui-aac-shadow: var(--aui-shadow-card, 0 0 0 1px #ececec, 0 1px 2px rgba(0, 0, 0, 0.04));
  --ui-aac-pop: var(--aui-shadow-popover, 0 0 0 0.5px rgba(0, 0, 0, 0.08), 0 12px 28px -10px rgba(0, 0, 0, 0.18), 0 1px 2px rgba(0, 0, 0, 0.05));
  /* Every agent chart card has the same white card height, so they line up in a grid */
  --ui-aac-panel: 150px;
  --ui-aac-dot: 7px;
  --ui-aac-ease: cubic-bezier(0.32, 0.72, 0.24, 1);
  position: relative;
  box-sizing: border-box;
  display: grid;
  width: 100%;
  min-width: 0;
  padding: 4px;
  border-radius: var(--aui-radius-lg, 16px);
  background: var(--ui-aac-frame);
  container: ui-aac / inline-size;
  font-family: var(--aui-font, "Inter", "InterVariable", ui-sans-serif, system-ui, -apple-system, "Segoe UI", Roboto, sans-serif);
  font-size: 14px;
  font-weight: 400;
  line-height: 20px;
  letter-spacing: -0.006em;
  color: var(--ui-aac-text);
  text-align: left;
  -webkit-font-smoothing: antialiased;
}
.ui-aac *, .ui-aac *::before, .ui-aac *::after { box-sizing: border-box; }
:where(.ui-aac) button { margin: 0; padding: 0; border: 0; background: none; font: inherit; color: inherit; cursor: pointer; -webkit-tap-highlight-color: transparent; }
.ui-aac button:focus-visible { outline: 2px solid var(--ui-aac-focus); outline-offset: 2px; }
.ui-aac svg { display: block; flex: none; }

/* ----- On the frame: a small mark, the title and Open – as in Run Transit ----- */
.ui-aac__head { display: flex; align-items: center; gap: 10px; min-width: 0; height: 48px; padding: 0 10px 0 12px; }
.ui-aac__icon { display: grid; flex: none; place-items: center; width: 28px; height: 28px; border-radius: 8px; background: var(--aui-surface, var(--ui-aac-card)); box-shadow: var(--ui-aac-shadow); color: var(--ui-aac-icon); }
.ui-aac__title { min-width: 0; overflow: hidden; font-size: 14px; font-weight: 600; color: var(--ui-aac-strong); white-space: nowrap; text-overflow: ellipsis; }
.ui-aac__btn { display: inline-flex; flex: none; align-items: center; gap: 6px; height: 28px; margin-left: auto; padding: 0 8px 0 10px; border-radius: 999px; background: var(--aui-surface, var(--ui-aac-card)); box-shadow: var(--ui-aac-shadow); font-size: 13px; font-weight: 500; color: var(--ui-aac-strong); transition: background-color 160ms ease; }
.ui-aac__btn svg { color: var(--ui-aac-muted); transition: transform 200ms var(--ui-aac-ease); }
.ui-aac__btn:hover { background: color-mix(in srgb, var(--aui-surface, var(--ui-aac-card)) 96%, var(--ui-aac-strong)); }
.ui-aac__btn:hover svg { transform: translateX(2px); }
.ui-aac__btn:active { transform: scale(0.97); }

/* ----- The white card: today and the total on the left, the dots on the right ----- */
.ui-aac__panel { display: grid; grid-template-columns: minmax(0, 40%) minmax(0, 1fr); min-width: 0; height: var(--ui-aac-panel); border-radius: calc(var(--aui-radius-lg, 16px) - 4px); background: var(--aui-surface, var(--ui-aac-card)); box-shadow: var(--ui-aac-shadow); }
.ui-aac__now { display: grid; align-content: center; justify-items: start; gap: 2px; min-width: 0; padding: 18px; box-shadow: inset -0.5px 0 0 var(--ui-aac-line); }
.ui-aac__pill { display: inline-flex; align-items: center; gap: 4px; height: 22px; margin-bottom: 10px; padding: 0 8px; border-radius: 999px; background: var(--aui-surface, var(--ui-aac-card)); box-shadow: var(--ui-aac-shadow); font-size: 10px; font-weight: 500; line-height: 16px; letter-spacing: 0.5px; text-transform: uppercase; color: var(--ui-aac-ink); white-space: nowrap; }
.ui-aac__pill b { font-weight: 500; color: var(--ui-aac-pink); font-variant-numeric: tabular-nums; }
.ui-aac__sep { color: var(--ui-aac-faint); }
.ui-aac__value { max-width: 100%; overflow: hidden; font-size: 18px; font-weight: 600; line-height: 24px; letter-spacing: -0.2px; color: var(--ui-aac-strong); font-variant-numeric: tabular-nums; white-space: nowrap; text-overflow: ellipsis; }
.ui-aac__unit { font-weight: 400; color: var(--ui-aac-muted); }
.ui-aac__state { max-width: 100%; overflow: hidden; font-size: 12px; line-height: 16px; color: var(--ui-aac-muted); white-space: nowrap; text-overflow: ellipsis; }

/* ----- The dots: one column per day, one row per tool ----- */
.ui-aac__chart { position: relative; display: grid; align-content: center; gap: 10px; min-width: 0; padding: 0 14px; border-radius: 0 10px 10px 0; outline: none; }
.ui-aac__chart:focus-visible { outline: 2px solid var(--ui-aac-focus); outline-offset: -2px; }
/* The oldest days fade out at the left edge */
.ui-aac__grid, .ui-aac__labels { display: grid; grid-template-columns: repeat(var(--D), minmax(0, 1fr)); -webkit-mask-image: linear-gradient(90deg, transparent, #000 22px); mask-image: linear-gradient(90deg, transparent, #000 22px); }
/* The dots and the window over them – the window sits beside the faded dots, so the fade never cuts it */
.ui-aac__plot { position: relative; }
.ui-aac__grid { grid-template-rows: repeat(var(--T), minmax(0, 1fr)); height: 82px; }
.ui-aac__dot { place-self: center; width: var(--ui-aac-dot); height: var(--ui-aac-dot); border-radius: 50%; background: var(--ui-aac-off); cursor: pointer; transition: opacity 200ms ease, transform 200ms var(--ui-aac-ease); animation: ui-aac-in 360ms var(--ui-aac-ease) var(--w) both; }
.ui-aac__dot[data-used] { background: color-mix(in srgb, var(--c) calc(var(--a) * 100%), transparent); animation-name: ui-aac-pop; }
/* A wider, invisible target for the pointer */
.ui-aac__dot { position: relative; }
.ui-aac__dot::before { content: ""; position: absolute; inset: -5px; }
.ui-aac__dot[data-on] { transform: scale(1.5); }
/* Picking one: everything off its day and its tool steps back */
.ui-aac__chart[data-picking] .ui-aac__dot:not([data-lit]) { opacity: 0.3; }
.ui-aac__labels { height: 14px; font-size: 10px; line-height: 14px; color: var(--ui-aac-faint); font-variant-numeric: tabular-nums; }
.ui-aac__labels > span { grid-row: 1; justify-self: center; transition: color 160ms ease; }
/* Every other label, counted from today, so they never touch */
.ui-aac__labels > span:not([data-show]):not([data-on]) { visibility: hidden; }
.ui-aac__labels > span[data-on] { color: var(--ui-aac-ink); }
/* While a dot is picked only its day is labelled – the neighbours never crowd it */
.ui-aac__chart[data-picking] .ui-aac__labels > span:not([data-on]) { visibility: hidden; }
.ui-aac__empty { position: absolute; inset: 0; display: grid; place-items: center; font-size: 12px; color: var(--ui-aac-faint); }

/* The small window over a dot */
.ui-aac__tip { position: absolute; z-index: 2; top: var(--y); left: var(--x); display: grid; gap: 2px; min-width: 128px; padding: 8px 10px; border-radius: 8px; background: var(--aui-overlay, var(--ui-aac-card)); box-shadow: var(--ui-aac-pop); font-size: 12px; line-height: 16px; pointer-events: none; transform: translate(12px, -50%); animation: ui-aac-tip 160ms var(--ui-aac-ease) both; }
.ui-aac__tip[data-side="left"] { transform: translate(calc(-100% - 12px), -50%); }
.ui-aac__tip-head { display: flex; align-items: center; gap: 6px; min-width: 0; font-weight: 500; color: var(--ui-aac-ink); white-space: nowrap; }
.ui-aac__tip-head > span { min-width: 0; overflow: hidden; text-overflow: ellipsis; }
.ui-aac__tip-head > i { flex: none; width: 7px; height: 7px; border-radius: 50%; background: var(--c); }
.ui-aac__tip-row { display: flex; justify-content: space-between; gap: 12px; color: var(--ui-aac-muted); white-space: nowrap; }
.ui-aac__tip-row b { font-weight: 500; color: var(--ui-aac-ink); font-variant-numeric: tabular-nums; }

/* ----- Narrow: the same two columns, a little tighter – the card keeps its height ----- */
@container ui-aac (max-width: 400px) {
  .ui-aac__now { padding: 0 12px 0 14px; }
  .ui-aac__value { font-size: 16px; line-height: 22px; }
  .ui-aac__chart { padding: 0 10px; }
  .ui-aac { --ui-aac-dot: 6px; }
}

@keyframes ui-aac-in { from { opacity: 0; transform: scale(0.3); } }
@keyframes ui-aac-pop { 0% { opacity: 0; transform: scale(0.3); } 60% { opacity: 1; transform: scale(1.6); } 100% { transform: scale(1); } }
@keyframes ui-aac-tip { from { opacity: 0; } }

@media (prefers-reduced-motion: reduce) {
  .ui-aac *, .ui-aac *::before, .ui-aac *::after { animation: none !important; transition: none !important; }
}

/* Dark mode: follows a .dark class or data-theme="dark" on any ancestor, e.g. <html> */
:where(.dark, [data-theme="dark"]) .ui-aac {
  --ui-aac-frame: var(--aui-subtle, #1a1a1c);
  --ui-aac-card: #232326;
  --ui-aac-strong: var(--aui-ink, #f5f5f5);
  --ui-aac-ink: var(--aui-ink, #f0f0f0);
  --ui-aac-text: var(--aui-muted, #a1a1a1);
  --ui-aac-muted: var(--aui-muted, #8a8a8a);
  --ui-aac-faint: var(--aui-placeholder, #5c5c5c);
  --ui-aac-line: var(--aui-border, #2e2e31);
  --ui-aac-focus: var(--aui-focus, rgba(77, 141, 255, 0.8));
  --ui-aac-pink: #f45cae;
  --ui-aac-icon: #f5a15c;
  --ui-aac-c0: #2f9bff;
  --ui-aac-c1: #f45cae;
  --ui-aac-c2: #b77cf5;
  --ui-aac-off: rgba(255, 255, 255, 0.1);
  --ui-aac-shadow: var(--aui-shadow-card, 0 0 0 1px #2e2e31, 0 1px 2px rgba(0, 0, 0, 0.3));
  --ui-aac-pop: var(--aui-shadow-popover, 0 0 0 0.5px rgba(255, 255, 255, 0.12), 0 12px 28px -10px rgba(0, 0, 0, 0.6));
}
`;
