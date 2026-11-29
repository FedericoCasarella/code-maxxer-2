"use client";

import type { CSSProperties, ReactNode } from "react";

/*
 * Run Transit – an agent carrying a job from one place to another, like a flight on its way, in a single
 * self-contained file.
 *   · a soft gray tray with the title and an Open button; a white card on it with where the job comes from on the left,
 *     where it goes on the right and a pill between them with the time left
 *   · a thick bar under them fills in blue as the job travels; the agent's pixel mark rides at its head in white,
 *     twinkling while it works, a light sweeps over the fill and its leading edge glows
 *   · paused, the light rests; done, the bar is full and the pill says how long it took; failed, it turns pink
 * Pass the progress (0–1) and the time left – it draws what it gets. The styles are injected below.
 */

export type TransitEnd = {
  /** Its short name, large – e.g. "Postgres" */
  code: string;
  /** A muted line under it – e.g. "prod-eu-1" */
  label?: string;
};

export type RunTransitProps = {
  /** Where the job comes from */
  from: TransitEnd;
  /** Where it goes */
  to: TransitEnd;
  /** How far it is, 0 to 1 */
  progress: number;
  /** Time left in ms – shown while it runs */
  eta?: number;
  /** How long it took in ms – shown once it's done */
  took?: number;
  status?: "running" | "paused" | "done" | "failed";
  /** The agent doing it – its id picks its pixel mark */
  agent?: { id: string; name: string };
  title?: string;
  /** A small mark before the title – defaults to a route */
  icon?: ReactNode;
  /** The button on the top right – it shows when onAction is given */
  actionLabel?: string;
  onAction?: () => void;
  className?: string;
};

/* ---------- Helpers ---------- */

const clamp = (n: number) => (Number.isFinite(n) ? Math.min(1, Math.max(0, n)) : 0);
/** 7m 01s, 1h 04m, 42s */
const span = (ms: number | undefined) => {
  if (ms === undefined || !Number.isFinite(ms)) return "–";
  const s = Math.max(0, Math.round(ms / 1000));
  if (s < 60) return `${s}s`;
  const m = Math.floor(s / 60);
  if (m < 60) return `${m}m ${String(s % 60).padStart(2, "0")}s`;
  const h = Math.floor(m / 60);
  return h < 24 ? `${h}h ${String(m % 60).padStart(2, "0")}m` : `${Math.floor(h / 24)}d ${h % 24}h`;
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

/** The agent's mark: its pixel pattern – it twinkles while the agent works */
function Mark({ id, busy }: { id: string; busy?: boolean }) {
  return (
    <span className="ui-rtr__mark" data-busy={busy ? "" : undefined} aria-hidden="true">
      {pattern(id).map((on, i) => (
        <i key={i} data-on={on ? "" : undefined} style={{ animationDelay: `${WAVE[i]}ms` }} />
      ))}
    </span>
  );
}

/* ---------- Icons ---------- */

/* A route: two stops and the way between them (drawn for affectUI) */
const RouteIcon = () => (
  <svg width="16" height="16" viewBox="0 0 16 16" fill="none" aria-hidden="true">
    <circle cx="3.5" cy="12.5" r="2" fill="currentColor" />
    <circle cx="12.5" cy="3.5" r="2" fill="currentColor" />
    <path d="M5.5 12.5H10a2.25 2.25 0 0 0 0-4.5H6a2.25 2.25 0 0 1 0-4.5h4.5" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" opacity="0.55" />
  </svg>
);
/* Arrow: Hugeicons Free (MIT, © Hugeicons, hugeicons.com) */
const ArrowIcon = () => (
  <svg width="14" height="14" viewBox="0 0 24 24" fill="none" aria-hidden="true">
    <path d="M20 12L4 12M20 12L15 17M20 12L15 7" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" />
  </svg>
);

export function RunTransit({ from, to, progress, eta, took, status = "running", agent, title = "Run Transit", icon, actionLabel = "Open", onAction, className }: RunTransitProps) {
  const p = status === "done" ? 1 : clamp(progress);
  const pct = Math.round(p * 100);
  const pill =
    status === "done"
      ? { label: "Done", value: span(took) }
      : status === "failed"
        ? { label: "Failed", value: `${pct}%` }
        : status === "paused"
          ? { label: "Paused", value: `${pct}%` }
          : { label: "ETA", value: span(eta) };
  const said = `${agent ? `${agent.name}: ` : ""}${from.code} to ${to.code}, ${status === "running" ? `${pct}%, ${span(eta)} left` : status === "done" ? `done in ${span(took)}` : `${status} at ${pct}%`}`;

  return (
    <div className={["ui-rtr", className].filter(Boolean).join(" ")} data-status={status} style={{ "--p": p } as CSSProperties}>
      <style href="ui-run-transit" precedence="default">
        {css}
      </style>

      <header className="ui-rtr__head">
        <span className="ui-rtr__icon">{icon ?? <RouteIcon />}</span>
        <span className="ui-rtr__title" title={title}>
          {title}
        </span>
        {onAction && (
          <button type="button" className="ui-rtr__btn" onClick={onAction}>
            {actionLabel}
            <ArrowIcon />
          </button>
        )}
      </header>

      <div className="ui-rtr__panel">
        <div className="ui-rtr__ends">
          <span className="ui-rtr__end">
            <span className="ui-rtr__code" dir="auto" title={from.code}>
              {from.code}
            </span>
            {from.label && (
              <span className="ui-rtr__label" dir="auto" title={from.label}>
                {from.label}
              </span>
            )}
          </span>
          {/* The way between them, and the time left on it */}
          <span className="ui-rtr__way" aria-hidden="true">
            <span className="ui-rtr__pill" key={status}>
              {pill.label}
              <span className="ui-rtr__sep">·</span>
              <b>{pill.value}</b>
            </span>
          </span>
          <span className="ui-rtr__end" data-to="">
            <span className="ui-rtr__code" dir="auto" title={to.code}>
              {to.code}
            </span>
            {to.label && (
              <span className="ui-rtr__label" dir="auto" title={to.label}>
                {to.label}
              </span>
            )}
          </span>
        </div>

        <div className="ui-rtr__bar" role="progressbar" aria-label={said} aria-valuemin={0} aria-valuemax={100} aria-valuenow={pct}>
          <span className="ui-rtr__fill">
            <span className="ui-rtr__head-mark">
              <Mark id={agent?.id ?? "agent"} busy={status === "running"} />
            </span>
          </span>
        </div>
      </div>
    </div>
  );
}

const css = /* css */ `
/* Colors, sizes and motion as variables – override them on .ui-rtr – the classic style: a gray tray, a white card */
.ui-rtr {
  --ui-rtr-frame: var(--aui-subtle, #f0f0f0);
  --ui-rtr-card: #ffffff;
  --ui-rtr-strong: var(--aui-ink, #171717);
  --ui-rtr-ink: var(--aui-ink, #171717);
  --ui-rtr-text: var(--aui-muted, #6b6b6b);
  --ui-rtr-muted: var(--aui-muted, #8a8a8a);
  --ui-rtr-faint: var(--aui-placeholder, #b8b8b8);
  --ui-rtr-line: var(--aui-border, #ececec);
  --ui-rtr-track: rgba(0, 0, 0, 0.035);
  --ui-rtr-focus: var(--aui-focus, rgba(0, 96, 226, 0.7));
  /* The library's loud accents: pink for what matters now, blue for the way the job went */
  --ui-rtr-pink: #ee3e9e;
  /* This card's accent for its icon – every agent chart card has one of its own */
  --ui-rtr-icon: #14b3f0;
  --ui-rtr-from: #14b3f0;
  --ui-rtr-to: #0190fe;
  --ui-rtr-end: #a651f0;
  --ui-rtr-failed-from: #f7a6d3;
  --ui-rtr-failed-to: #ee3e9e;
  --ui-rtr-done-ink: #007d2ee0;
  /* Strokes are shadows: a 0.5px hairline plus a soft lift */
  --ui-rtr-shadow: var(--aui-shadow-card, 0 0 0 1px #ececec, 0 1px 2px rgba(0, 0, 0, 0.04));
  --ui-rtr-bar: 22px;
  /* Every agent chart card has the same white card height, so they line up in a grid */
  --ui-rtr-panel: 150px;
  --ui-rtr-glide: 900ms;
  --ui-rtr-ease: cubic-bezier(0.32, 0.72, 0.24, 1);
  position: relative;
  box-sizing: border-box;
  display: grid;
  width: 100%;
  min-width: 0;
  padding: 4px;
  border-radius: var(--aui-radius-lg, 16px);
  background: var(--ui-rtr-frame);
  container: ui-rtr / inline-size;
  font-family: var(--aui-font, "Inter", "InterVariable", ui-sans-serif, system-ui, -apple-system, "Segoe UI", Roboto, sans-serif);
  font-size: 14px;
  font-weight: 400;
  line-height: 20px;
  letter-spacing: -0.006em;
  color: var(--ui-rtr-text);
  text-align: left;
  -webkit-font-smoothing: antialiased;
}
.ui-rtr *, .ui-rtr *::before, .ui-rtr *::after { box-sizing: border-box; }
:where(.ui-rtr) button { margin: 0; padding: 0; border: 0; background: none; font: inherit; color: inherit; cursor: pointer; -webkit-tap-highlight-color: transparent; }
.ui-rtr button:focus-visible { outline: 2px solid var(--ui-rtr-focus); outline-offset: 2px; }
.ui-rtr svg { display: block; flex: none; }

/* ----- On the frame: a small mark, the title and Open ----- */
.ui-rtr__head { display: flex; align-items: center; gap: 10px; min-width: 0; height: 48px; padding: 0 10px 0 12px; }
.ui-rtr__icon { display: grid; flex: none; place-items: center; width: 28px; height: 28px; border-radius: 8px; background: var(--aui-surface, var(--ui-rtr-card)); box-shadow: var(--ui-rtr-shadow); color: var(--ui-rtr-icon); }
.ui-rtr__title { min-width: 0; overflow: hidden; font-size: 14px; font-weight: 600; color: var(--ui-rtr-strong); white-space: nowrap; text-overflow: ellipsis; }
.ui-rtr__btn { display: inline-flex; flex: none; align-items: center; gap: 6px; height: 28px; margin-left: auto; padding: 0 8px 0 10px; border-radius: 999px; background: var(--aui-surface, var(--ui-rtr-card)); box-shadow: var(--ui-rtr-shadow); font-size: 13px; font-weight: 500; color: var(--ui-rtr-strong); transition: background-color 160ms ease; }
.ui-rtr__btn svg { color: var(--ui-rtr-muted); transition: transform 200ms var(--ui-rtr-ease); }
.ui-rtr__btn:hover { background: color-mix(in srgb, var(--aui-surface, var(--ui-rtr-card)) 96%, var(--ui-rtr-strong)); }
.ui-rtr__btn:hover svg { transform: translateX(2px); }
.ui-rtr__btn:active { transform: scale(0.97); }

/* ----- The white card: where from, where to, the time left between them, and the bar ----- */
.ui-rtr__panel { display: grid; align-content: center; gap: 18px; min-width: 0; height: var(--ui-rtr-panel); padding: 0 18px; border-radius: calc(var(--aui-radius-lg, 16px) - 4px); background: var(--aui-surface, var(--ui-rtr-card)); box-shadow: var(--ui-rtr-shadow); }
/* The pill in the middle never gives way – long names end in an ellipsis instead */
.ui-rtr__ends { display: grid; grid-template-columns: minmax(0, auto) minmax(max-content, 1fr) minmax(0, auto); align-items: center; gap: 14px; min-width: 0; }
.ui-rtr__end { display: grid; min-width: 0; }
.ui-rtr__end[data-to] { text-align: right; }
.ui-rtr__code { min-width: 0; overflow: hidden; font-size: 18px; font-weight: 600; line-height: 24px; letter-spacing: -0.2px; color: var(--ui-rtr-strong); white-space: nowrap; text-overflow: ellipsis; }
.ui-rtr__label { min-width: 0; overflow: hidden; font-size: 12px; line-height: 16px; color: var(--ui-rtr-muted); white-space: nowrap; text-overflow: ellipsis; }
/* A hairline between the two ends, fading out at both of its ends, the pill on it */
.ui-rtr__way { position: relative; display: grid; place-items: center; min-width: 0; height: 24px; padding: 0 14px; }
.ui-rtr__way::before { content: ""; position: absolute; inset: 50% 0 auto; height: 0.5px; background: linear-gradient(90deg, transparent, var(--ui-rtr-faint) 30%, var(--ui-rtr-faint) 70%, transparent); }
.ui-rtr__pill { position: relative; display: inline-flex; align-items: center; gap: 4px; height: 22px; padding: 0 8px; overflow: hidden; border-radius: 999px; background: var(--aui-surface, var(--ui-rtr-card)); box-shadow: var(--ui-rtr-shadow); font-size: 10px; font-weight: 500; line-height: 16px; letter-spacing: 0.5px; text-transform: uppercase; color: var(--ui-rtr-ink); white-space: nowrap; animation: ui-rtr-in 260ms var(--ui-rtr-ease) both; }
.ui-rtr__pill b { font-weight: 500; color: var(--ui-rtr-pink); font-variant-numeric: tabular-nums; }
.ui-rtr__sep { color: var(--ui-rtr-faint); }
.ui-rtr[data-status="done"] .ui-rtr__pill b { color: var(--ui-rtr-done-ink); }
.ui-rtr[data-status="paused"] .ui-rtr__pill b { color: var(--ui-rtr-muted); }

/* ----- The bar: a quiet track, the blue fill grows to the progress; the agent rides at its head ----- */
.ui-rtr__bar { position: relative; height: var(--ui-rtr-bar); border-radius: 999px; background: var(--ui-rtr-track); box-shadow: inset 0 0 0 0.5px var(--ui-rtr-line); }
.ui-rtr__fill {
  position: absolute;
  inset: 0 auto 0 0;
  /* Never thinner than the round head with the agent in it */
  width: max(var(--ui-rtr-bar), calc(var(--p) * 100%));
  overflow: hidden;
  border-radius: inherit;
  /* Cyan through blue to purple, over the whole way – the fill shows as much of it as it has come */
  background: linear-gradient(90deg, var(--ui-rtr-from), var(--ui-rtr-to) 55%, var(--ui-rtr-end)) 0 0 / calc(100% / max(var(--p), 0.05)) 100% no-repeat;
  box-shadow: inset 0 0 0 0.5px rgba(0, 0, 0, 0.06), 0 0 12px -2px color-mix(in srgb, var(--ui-rtr-to) 55%, transparent);
  transition: width var(--ui-rtr-glide) var(--ui-rtr-ease);
}
.ui-rtr[data-status="failed"] .ui-rtr__fill { background: linear-gradient(90deg, var(--ui-rtr-failed-from), var(--ui-rtr-failed-to)); box-shadow: inset 0 0 0 0.5px rgba(0, 0, 0, 0.06), 0 0 12px -2px color-mix(in srgb, var(--ui-rtr-failed-to) 55%, transparent); }
.ui-rtr[data-status="paused"] .ui-rtr__fill { filter: saturate(0.55); }
/* A light sweeps over the fill while the agent works */
.ui-rtr__fill::before { content: ""; position: absolute; inset: 0; background: linear-gradient(100deg, transparent 30%, rgba(255, 255, 255, 0.45) 50%, transparent 70%) 0 0 / 220% 100%; animation: ui-rtr-sweep 2200ms linear infinite; }
.ui-rtr:not([data-status="running"]) .ui-rtr__fill::before { display: none; }
/* The head: the agent's mark in white, and a glow right at the leading edge */
.ui-rtr__head-mark { position: absolute; top: 0; right: 0; display: grid; place-items: center; width: var(--ui-rtr-bar); height: var(--ui-rtr-bar); color: #ffffff; }
.ui-rtr__head-mark::before { content: ""; position: absolute; inset: 3px; border-radius: 50%; background: rgba(255, 255, 255, 0.22); }
.ui-rtr[data-status="running"] .ui-rtr__head-mark::before { animation: ui-rtr-glow 1600ms ease-in-out infinite; }

/* The pixel mark – a 3×3 pattern of the agent's own */
.ui-rtr__mark { position: relative; display: grid; grid-template-columns: repeat(3, 2.5px); grid-auto-rows: 2.5px; gap: 1px; place-content: center; width: 12px; height: 12px; }
.ui-rtr__mark i { border-radius: 0.6px; background: currentColor; opacity: 0; }
.ui-rtr__mark i[data-on] { opacity: 1; }
.ui-rtr__mark[data-busy] i[data-on] { animation: ui-rtr-pixel 1.2s ease-in-out infinite both; }

/* ----- Narrow: smaller ends ----- */
@container ui-rtr (max-width: 360px) {
  .ui-rtr__panel { padding: 0 14px; gap: 16px; }
  .ui-rtr__code { font-size: 16px; line-height: 22px; }
  .ui-rtr__ends { gap: 10px; }
}

@keyframes ui-rtr-sweep { from { background-position: 120% 0; } to { background-position: -120% 0; } }
@keyframes ui-rtr-glow { 0%, 100% { opacity: 0.4; transform: scale(0.85); } 50% { opacity: 1; transform: scale(1.1); } }
@keyframes ui-rtr-pixel { 0%, 100% { opacity: 1; } 50% { opacity: 0.25; } }
@keyframes ui-rtr-in { from { opacity: 0; transform: translateY(2px); } }

@media (prefers-reduced-motion: reduce) {
  .ui-rtr *, .ui-rtr *::before, .ui-rtr *::after { animation: none !important; transition: none !important; }
}

/* Dark mode: follows a .dark class or data-theme="dark" on any ancestor, e.g. <html> */
:where(.dark, [data-theme="dark"]) .ui-rtr {
  --ui-rtr-frame: var(--aui-subtle, #1a1a1c);
  --ui-rtr-card: #232326;
  --ui-rtr-strong: var(--aui-ink, #f5f5f5);
  --ui-rtr-ink: var(--aui-ink, #f0f0f0);
  --ui-rtr-text: var(--aui-muted, #a1a1a1);
  --ui-rtr-muted: var(--aui-muted, #8a8a8a);
  --ui-rtr-faint: var(--aui-placeholder, #5c5c5c);
  --ui-rtr-line: var(--aui-border, #2e2e31);
  --ui-rtr-track: rgba(255, 255, 255, 0.05);
  --ui-rtr-focus: var(--aui-focus, rgba(77, 141, 255, 0.8));
  --ui-rtr-pink: #f45cae;
  --ui-rtr-icon: #3cc2f4;
  --ui-rtr-from: #2a9fd0;
  --ui-rtr-to: #2f9bff;
  --ui-rtr-end: #b77cf5;
  --ui-rtr-failed-from: #8a2d60;
  --ui-rtr-failed-to: #f45cae;
  --ui-rtr-done-ink: var(--aui-green, #5fc88a);
  --ui-rtr-shadow: var(--aui-shadow-card, 0 0 0 1px #2e2e31, 0 1px 2px rgba(0, 0, 0, 0.3));
}
`;
