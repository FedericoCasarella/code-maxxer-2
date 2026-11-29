"use client";

import { useState, type CSSProperties, type ReactNode } from "react";

/*
 * Agent Time Split – where an agent's time went: working, waiting on you, idle – in a single self-contained file.
 *   · a soft gray tray with the title and an Open button; a white card on it with the total large and a small legend,
 *     a strip of thin ticks coloured in the share of every part, and the parts with their time and share under it
 *   · the ticks grow in as a wave; while the agent is at work, the last working tick shimmers
 *   · point at a part (or tab to it) and its ticks stay, the rest steps back
 * Pass the parts with their time; it draws what it gets. The styles are injected below.
 */

export type TimeSlice = {
  id: string;
  /** e.g. "Working" */
  label: string;
  /** Its time, in ms */
  ms: number;
  /** Its color – defaults to blue, purple, pink, amber, then gray */
  color?: string;
};

export type AgentTimeSplitProps = {
  /** In the order they read – the first is the agent at work */
  slices: TimeSlice[];
  /** The agent is at work right now – the last tick of the first part shimmers */
  live?: boolean;
  /** How many ticks the strip has (default 60) */
  ticks?: number;
  title?: string;
  /** A small mark before the title – defaults to a stopwatch */
  icon?: ReactNode;
  /** The button on the top right – it shows when onAction is given */
  actionLabel?: string;
  onAction?: () => void;
  /** Formats a time – defaults to "38h 48m" */
  formatDuration?: (ms: number) => string;
  className?: string;
};

/* ---------- Helpers ---------- */

/** The library's loud accents: blue, purple, pink, amber – then a quiet gray for whatever comes after */
const PALETTE = [0, 1, 2, 3, 4].map((i) => `var(--ui-ats-c${i})`);
const ok = (n: number) => (Number.isFinite(n) && n > 0 ? n : 0);
/** 38h 48m, 12m 05s, 42s – and 428d 12h past 99 hours */
const hours = (ms: number) => {
  const s = Math.round(ok(ms) / 1000);
  if (s < 60) return `${s}s`;
  const m = Math.floor(s / 60);
  if (m < 60) return `${m}m ${String(s % 60).padStart(2, "0")}s`;
  const h = Math.floor(m / 60);
  // Up to 99 hours in hours and minutes; past that in days and hours, so it stays short
  if (h < 100) return `${h}h ${String(m % 60).padStart(2, "0")}m`;
  return `${Math.floor(h / 24).toLocaleString("en-US")}d ${String(h % 24).padStart(2, "0")}h`;
};
/** Ticks per part, by the largest remainder – they always add up to the strip, and a part with time gets one at least */
const share = (values: number[], total: number, n: number) => {
  if (!total) return values.map(() => 0);
  const raw = values.map((v) => (v / total) * n);
  const out = raw.map((r, i) => (values[i] > 0 ? Math.max(1, Math.floor(r)) : 0));
  let left = n - out.reduce((a, b) => a + b, 0);
  const order = raw.map((r, i) => [r - Math.floor(r), i] as const).sort((a, b) => b[0] - a[0]);
  for (let k = 0; left > 0 && k < order.length * 2; k++) {
    const i = order[k % order.length][1];
    if (values[i] > 0) {
      out[i]++;
      left--;
    }
  }
  // Too many after the "one at least" rule: take them from the largest part
  while (left < 0) {
    const big = out.indexOf(Math.max(...out));
    out[big]--;
    left++;
  }
  return out;
};

/* ---------- Icons ---------- */

/* A stopwatch (drawn for affectUI) */
const WatchIcon = () => (
  <svg width="16" height="16" viewBox="0 0 16 16" fill="none" aria-hidden="true">
    <circle cx="8" cy="9" r="5.25" stroke="currentColor" strokeWidth="1.5" />
    <path d="M8 6.5V9l1.6 1.2M6.5 1.75h3M12.2 4.3l.9-.9" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" />
  </svg>
);
/* Arrow: Hugeicons Free (MIT, © Hugeicons, hugeicons.com) */
const ArrowIcon = () => (
  <svg width="14" height="14" viewBox="0 0 24 24" fill="none" aria-hidden="true">
    <path d="M20 12L4 12M20 12L15 17M20 12L15 7" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" />
  </svg>
);

export function AgentTimeSplit({ slices: all, live, ticks = 60, title = "Agent Time Split", icon, actionLabel = "Open", onAction, formatDuration = hours, className }: AgentTimeSplitProps) {
  const [focus, setFocus] = useState<number | null>(null);
  const n = Math.max(12, Math.min(160, Math.round(Number.isFinite(ticks) ? ticks : 60)));
  // Up to four parts, each on its own; more than that – the first three, and the rest together as "Other", in gray
  const slices: TimeSlice[] =
    all.length > 4 ? [...all.slice(0, 3), { id: "__other", label: `Other (${all.length - 3})`, ms: all.slice(3).reduce((sum, x) => sum + ok(x.ms), 0), color: "var(--ui-ats-c4)" }] : all;
  // Long names don't fit the legend – then it steps aside and every part says its name, as on a phone
  const crowded = slices.reduce((sum, x) => sum + x.label.length, 0) > 44;
  const values = slices.map((s) => ok(s.ms));
  const total = values.reduce((a, b) => a + b, 0);
  const counts = share(values, total, n);
  const color = (i: number) => slices[i]?.color ?? PALETTE[Math.min(i, PALETTE.length - 1)];
  // Every tick knows its part
  const owner: number[] = [];
  counts.forEach((c, i) => {
    for (let k = 0; k < c; k++) owner.push(i);
  });
  const lastWork = live && counts[0] ? counts[0] - 1 : -1;
  /** A share: "<1" for a part that has time but less than one percent */
  const pct = (i: number) => (!total ? "0" : values[i] > 0 && values[i] / total < 0.01 ? "<1" : String(Math.round((values[i] / total) * 100)));

  return (
    <div className={["ui-ats", className].filter(Boolean).join(" ")} data-crowded={crowded ? "" : undefined} style={{ "--n": n } as CSSProperties}>
      <style href="ui-agent-time-split" precedence="default">
        {css}
      </style>

      <header className="ui-ats__head">
        <span className="ui-ats__icon">{icon ?? <WatchIcon />}</span>
        <span className="ui-ats__title" title={title}>
          {title}
        </span>
        {onAction && (
          <button type="button" className="ui-ats__btn" onClick={onAction}>
            {actionLabel}
            <ArrowIcon />
          </button>
        )}
      </header>

      <div className="ui-ats__panel" data-picking={focus !== null ? "" : undefined}>
        <div className="ui-ats__top">
          <span className="ui-ats__value">{total ? formatDuration(total) : "No time yet"}</span>
          <span className="ui-ats__legend" aria-hidden="true">
            {slices.map((s, i) => (
              <span key={s.id} data-on={focus === i ? "" : undefined} style={{ "--c": color(i) } as CSSProperties}>
                <i />
                {s.label}
              </span>
            ))}
          </span>
        </div>

        {/* The strip: thin ticks, coloured in every part's share */}
        <div className="ui-ats__strip" aria-hidden="true">
          {(owner.length ? owner : Array<number>(n).fill(-1)).map((o, k) => (
            <span
              key={k}
              className="ui-ats__tick"
              data-off={o < 0 ? "" : undefined}
              data-on={focus === o ? "" : undefined}
              data-live={k === lastWork ? "" : undefined}
              style={{ "--c": o >= 0 ? color(o) : undefined, "--d": `${k * 9}ms` } as CSSProperties}
            />
          ))}
        </div>

        {/* The parts: time and share – pointing at one keeps its ticks, the rest steps back */}
        <ul className="ui-ats__parts" aria-label={`${title}: ${total ? formatDuration(total) : "no time yet"}`}>
          {slices.map((s, i) => (
            <li
              key={s.id}
              tabIndex={0}
              style={{ "--c": color(i) } as CSSProperties}
              data-on={focus === i ? "" : undefined}
              onMouseEnter={() => setFocus(i)}
              onMouseLeave={() => setFocus(null)}
              onFocus={() => setFocus(i)}
              onBlur={() => setFocus(null)}
              aria-label={`${s.label}: ${formatDuration(values[i])}, ${pct(i)}%`}
            >
              <span className="ui-ats__time">{formatDuration(values[i])}</span>
              <span className="ui-ats__pct">
                {pct(i)}%<span className="ui-ats__name" dir="auto"> · {s.label}</span>
              </span>
            </li>
          ))}
        </ul>
      </div>
    </div>
  );
}

const css = /* css */ `
/* Colors, sizes and motion as variables – override them on .ui-ats – the classic style: a gray tray, a white card */
.ui-ats {
  --ui-ats-frame: var(--aui-subtle, #f0f0f0);
  --ui-ats-card: #ffffff;
  --ui-ats-strong: var(--aui-ink, #171717);
  --ui-ats-ink: var(--aui-ink, #171717);
  --ui-ats-text: var(--aui-muted, #6b6b6b);
  --ui-ats-muted: var(--aui-muted, #8a8a8a);
  --ui-ats-faint: var(--aui-placeholder, #b8b8b8);
  --ui-ats-line: var(--aui-border, #ececec);
  --ui-ats-focus: var(--aui-focus, rgba(0, 96, 226, 0.7));
  --ui-ats-pink: #ee3e9e;
  /* This card's accent for its icon – every agent chart card has one of its own */
  --ui-ats-icon: #a651f0;
  /* The parts' colors, in order: blue, purple, pink, amber, then gray */
  --ui-ats-c0: #0190fe;
  --ui-ats-c1: #a651f0;
  --ui-ats-c2: #ee3e9e;
  --ui-ats-c3: #e8b000;
  --ui-ats-c4: rgba(0, 0, 0, 0.14);
  --ui-ats-off: rgba(0, 0, 0, 0.06);
  --ui-ats-shadow: var(--aui-shadow-card, 0 0 0 1px #ececec, 0 1px 2px rgba(0, 0, 0, 0.04));
  /* Every agent chart card has the same white card height, so they line up in a grid */
  --ui-ats-panel: 150px;
  --ui-ats-ease: cubic-bezier(0.32, 0.72, 0.24, 1);
  position: relative;
  box-sizing: border-box;
  display: grid;
  width: 100%;
  min-width: 0;
  padding: 4px;
  border-radius: var(--aui-radius-lg, 16px);
  background: var(--ui-ats-frame);
  container: ui-ats / inline-size;
  font-family: var(--aui-font, "Inter", "InterVariable", ui-sans-serif, system-ui, -apple-system, "Segoe UI", Roboto, sans-serif);
  font-size: 14px;
  font-weight: 400;
  line-height: 20px;
  letter-spacing: -0.006em;
  color: var(--ui-ats-text);
  text-align: left;
  -webkit-font-smoothing: antialiased;
}
.ui-ats *, .ui-ats *::before, .ui-ats *::after { box-sizing: border-box; }
:where(.ui-ats) button { margin: 0; padding: 0; border: 0; background: none; font: inherit; color: inherit; cursor: pointer; -webkit-tap-highlight-color: transparent; }
.ui-ats button:focus-visible { outline: 2px solid var(--ui-ats-focus); outline-offset: 2px; }
.ui-ats svg { display: block; flex: none; }

/* ----- On the frame: a small mark, the title and Open – as in Run Transit ----- */
.ui-ats__head { display: flex; align-items: center; gap: 10px; min-width: 0; height: 48px; padding: 0 10px 0 12px; }
.ui-ats__icon { display: grid; flex: none; place-items: center; width: 28px; height: 28px; border-radius: 8px; background: var(--aui-surface, var(--ui-ats-card)); box-shadow: var(--ui-ats-shadow); color: var(--ui-ats-icon); }
.ui-ats__title { min-width: 0; overflow: hidden; font-size: 14px; font-weight: 600; color: var(--ui-ats-strong); white-space: nowrap; text-overflow: ellipsis; }
.ui-ats__btn { display: inline-flex; flex: none; align-items: center; gap: 6px; height: 28px; margin-left: auto; padding: 0 8px 0 10px; border-radius: 999px; background: var(--aui-surface, var(--ui-ats-card)); box-shadow: var(--ui-ats-shadow); font-size: 13px; font-weight: 500; color: var(--ui-ats-strong); transition: background-color 160ms ease; }
.ui-ats__btn svg { color: var(--ui-ats-muted); transition: transform 200ms var(--ui-ats-ease); }
.ui-ats__btn:hover { background: color-mix(in srgb, var(--aui-surface, var(--ui-ats-card)) 96%, var(--ui-ats-strong)); }
.ui-ats__btn:hover svg { transform: translateX(2px); }
.ui-ats__btn:active { transform: scale(0.97); }

/* ----- The white card: the total and the legend, the strip, the parts ----- */
.ui-ats__panel { display: grid; align-content: center; gap: 12px; min-width: 0; height: var(--ui-ats-panel); padding: 0 18px; border-radius: calc(var(--aui-radius-lg, 16px) - 4px); background: var(--aui-surface, var(--ui-ats-card)); box-shadow: var(--ui-ats-shadow); }
.ui-ats__top { display: flex; align-items: center; gap: 12px; min-width: 0; }
.ui-ats__value { min-width: 0; overflow: hidden; font-size: 18px; font-weight: 600; line-height: 24px; letter-spacing: -0.2px; color: var(--ui-ats-strong); font-variant-numeric: tabular-nums; white-space: nowrap; text-overflow: ellipsis; }
.ui-ats__legend { display: flex; flex: none; gap: 14px; margin-left: auto; }
.ui-ats__legend > span { display: inline-flex; align-items: center; gap: 6px; font-size: 12px; line-height: 16px; color: var(--ui-ats-muted); white-space: nowrap; transition: color 160ms ease, opacity 200ms ease; }
.ui-ats__legend > span[data-on] { color: var(--ui-ats-ink); }
.ui-ats__panel[data-picking] .ui-ats__legend > span:not([data-on]) { opacity: 0.4; }
.ui-ats__legend i { flex: none; width: 8px; height: 8px; border-radius: 2px; background: var(--c); }

/* The strip: every tick a thin rounded bar in its part's color */
.ui-ats__strip { display: grid; grid-template-columns: repeat(var(--n), minmax(0, 1fr)); gap: 2px; height: 20px; }
.ui-ats__tick { position: relative; overflow: hidden; border-radius: 1.5px; background: var(--c); transform-origin: bottom; transition: opacity 200ms ease; animation: ui-ats-grow 420ms var(--ui-ats-ease) var(--d) both; }
.ui-ats__tick[data-off] { background: var(--ui-ats-off); }
.ui-ats__panel[data-picking] .ui-ats__tick:not([data-on]) { opacity: 0.22; }
/* The agent at work: its last tick shimmers */
.ui-ats__tick[data-live]::after { content: ""; position: absolute; inset: 0; background: linear-gradient(to top, transparent, rgba(255, 255, 255, 0.85), transparent) 0 0 / 100% 300%; animation: ui-ats-shine 1300ms linear infinite; }

/* The parts: a colored line on the left, the time, the share */
.ui-ats__parts { display: grid; grid-auto-flow: column; grid-auto-columns: minmax(0, 1fr); gap: 12px; margin: 0; padding: 0; list-style: none; }
.ui-ats__parts > li { position: relative; display: grid; min-width: 0; padding-left: 10px; border-radius: 4px; outline: none; cursor: default; transition: opacity 200ms ease; }
.ui-ats__parts > li::before { content: ""; position: absolute; top: 2px; bottom: 2px; left: 0; width: 1.5px; border-radius: 1px; background: var(--c); }
.ui-ats__parts > li:focus-visible { outline: 2px solid var(--ui-ats-focus); outline-offset: 2px; }
.ui-ats__panel[data-picking] .ui-ats__parts > li:not([data-on]) { opacity: 0.4; }
.ui-ats__time { overflow: hidden; font-weight: 500; color: var(--ui-ats-ink); font-variant-numeric: tabular-nums; white-space: nowrap; text-overflow: ellipsis; }
.ui-ats__pct { overflow: hidden; font-size: 11px; line-height: 14px; color: var(--ui-ats-muted); font-variant-numeric: tabular-nums; white-space: nowrap; text-overflow: ellipsis; }
/* The name sits in the legend – it shows here only when the legend steps aside */
.ui-ats__name { display: none; }

/* ----- Narrow: the legend steps aside, every part says its name ----- */
/* Too many words for the legend: it steps aside and every part says its name */
.ui-ats[data-crowded] .ui-ats__legend { display: none; }
.ui-ats[data-crowded] .ui-ats__name { display: inline; }

@container ui-ats (max-width: 420px) {
  .ui-ats__panel { padding: 0 14px; }
  .ui-ats__legend { display: none; }
  .ui-ats__name { display: inline; }
  .ui-ats__value { font-size: 16px; line-height: 22px; }
  .ui-ats__parts { gap: 6px; }
  .ui-ats__parts > li { padding-left: 8px; }
  .ui-ats__time { font-size: 12px; }
}

@keyframes ui-ats-grow { from { opacity: 0; transform: scaleY(0.2); } }
@keyframes ui-ats-shine { from { background-position: 0 100%; } to { background-position: 0 -100%; } }

@media (prefers-reduced-motion: reduce) {
  .ui-ats *, .ui-ats *::before, .ui-ats *::after { animation: none !important; transition: none !important; }
}

/* Dark mode: follows a .dark class or data-theme="dark" on any ancestor, e.g. <html> */
:where(.dark, [data-theme="dark"]) .ui-ats {
  --ui-ats-frame: var(--aui-subtle, #1a1a1c);
  --ui-ats-card: #232326;
  --ui-ats-strong: var(--aui-ink, #f5f5f5);
  --ui-ats-ink: var(--aui-ink, #f0f0f0);
  --ui-ats-text: var(--aui-muted, #a1a1a1);
  --ui-ats-muted: var(--aui-muted, #8a8a8a);
  --ui-ats-faint: var(--aui-placeholder, #5c5c5c);
  --ui-ats-line: var(--aui-border, #2e2e31);
  --ui-ats-focus: var(--aui-focus, rgba(77, 141, 255, 0.8));
  --ui-ats-pink: #f45cae;
  --ui-ats-icon: #b77cf5;
  --ui-ats-c0: #2f9bff;
  --ui-ats-c1: #b77cf5;
  --ui-ats-c2: #f45cae;
  --ui-ats-c3: #f0c23a;
  --ui-ats-c4: rgba(255, 255, 255, 0.2);
  --ui-ats-off: rgba(255, 255, 255, 0.08);
  --ui-ats-shadow: var(--aui-shadow-card, 0 0 0 1px #2e2e31, 0 1px 2px rgba(0, 0, 0, 0.3));
}
`;
