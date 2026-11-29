import { useEffect, useRef, useState, type RefObject } from "react";

/**
 * Voice Capture – a dictation panel while someone speaks: a quiet well with the voice in it as rounded bars that rise
 * and fall with the loudness (pauses stay dots), a recording dot with the time, and the keys to finish or cancel. A soft
 * blurred glow of blue, purple and pink lies under the panel, showing only below it; the panel runs on past its right
 * end into the page.
 *
 * Decoration, so hidden from screen readers.
 */

export type VoiceCaptureProps = {
  /** Runs the voice, the glow and the time – false holds a still frame */
  playing?: boolean;
  /** The time it starts from, in seconds */
  start?: number;
  className?: string;
};

/** A spoken sentence as bar heights in px: words of a few tall bars, pauses of dots */
const VOICE = [
  3, 6, 2, 10, 5, 13, 2, 2, 2, 5, 8, 11, 6, 16, 10, 5, 2, 2, 3, 2, 8, 14, 19, 13, 8, 18, 11, 5, 2, 2, 2, 6, 10, 6, 13, 8,
  3, 2, 2, 2, 2, 5, 11, 16, 21, 14, 10, 6, 11, 8, 3, 2, 2, 5, 8, 5, 2, 2, 6, 13, 10, 16, 11, 6, 3, 2, 2, 2,
];
/** Bar width, the step from bar to bar and the first bar's offset, in px */
const BAR = 2;
const STEP = 5;
const LEFT = 20;

/** How loud bar i is at time t (0.3–1.1 of its height) – each at its own pace, neighbours a little out of step */
const level = (t: number, i: number) => {
  const p = ((t + i * 70) % (640 + ((i * 53) % 5) * 110)) / (640 + ((i * 53) % 5) * 110);
  return Math.min(1.1, Math.max(0.3, 0.66 + 0.36 * Math.sin(2 * Math.PI * p) + 0.12 * Math.sin(4 * Math.PI * p + 1)));
};

const clock = (s: number) => `${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}`;

/** Whether the illustration sits in dark mode – an ancestor with .dark or data-theme="dark" (the still voice redraws in the new color) */
function useDark(ref: RefObject<HTMLElement | null>) {
  const [dark, setDark] = useState(false);
  useEffect(() => {
    const check = () => setDark(!!ref.current?.closest('.dark, [data-theme="dark"]'));
    check();
    const mo = new MutationObserver(check);
    mo.observe(document.documentElement, { attributes: true, subtree: true, attributeFilter: ["class", "data-theme"] });
    return () => mo.disconnect();
  }, [ref]);
  return dark;
}

/**
 * The voice, drawn on a canvas snapped to whole device pixels – so every bar is exactly as thick as the next, at any
 * zoom (as DOM bars, some land on half pixels and look thicker than their neighbours)
 */
function Voice({ moving, dark }: { moving: boolean; dark: boolean }) {
  const ref = useRef<HTMLCanvasElement>(null);
  useEffect(() => {
    const c = ref.current;
    const ctx = c?.getContext("2d");
    if (!c || !ctx) return;
    let raf = 0;
    const draw = (t: number) => {
      const r = c.getBoundingClientRect();
      const dpr = window.devicePixelRatio || 1;
      const W = Math.round(r.width * dpr);
      const H = Math.round(r.height * dpr);
      if (c.width !== W || c.height !== H) {
        c.width = W;
        c.height = H;
      }
      // Device pixels per layout pixel – the page zoom and the screen's density together
      const px = c.clientWidth ? W / c.clientWidth : dpr;
      const w = Math.max(1, Math.round(BAR * px));
      ctx.clearRect(0, 0, W, H);
      ctx.fillStyle = getComputedStyle(c).color;
      VOICE.forEach((h, i) => {
        const tall = h > 3 ? Math.round(h * 1.6 * level(t, i) * px) : w;
        // Same parity as the width, so the bar sits exactly on the middle line
        const bh = Math.max(w, tall + ((tall - w) % 2));
        const x = Math.round((LEFT + i * STEP) * px);
        const y = Math.round((H - bh) / 2);
        ctx.beginPath();
        ctx.roundRect(x, y, w, bh, w / 2);
        ctx.fill();
      });
      if (moving) raf = requestAnimationFrame(draw);
    };
    raf = requestAnimationFrame(draw);
    const ro = new ResizeObserver(() => !moving && requestAnimationFrame(() => draw(0)));
    ro.observe(c);
    return () => {
      cancelAnimationFrame(raf);
      ro.disconnect();
    };
  }, [moving, dark]);
  return <canvas ref={ref} className="ui-vcp__voice" />;
}

export function VoiceCapture({ playing = true, start = 7, className }: VoiceCaptureProps) {
  const root = useRef<HTMLDivElement>(null);
  const dark = useDark(root);
  const [time, setTime] = useState(start);
  const [still, setStill] = useState(!playing);

  useEffect(() => {
    setTime(start);
    const reduced = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    setStill(!playing || reduced);
    if (!playing || reduced) return;
    const t = window.setInterval(() => setTime((s) => s + 1), 1000);
    return () => window.clearInterval(t);
  }, [playing, start]);

  return (
    <div ref={root} className={["ui-vcp", className].filter(Boolean).join(" ")} data-still={still ? "" : undefined} aria-hidden="true">
      <style href="ui-voice-capture" precedence="default">
        {css}
      </style>
      <div className="ui-vcp__stack">
        <span className="ui-vcp__under">
          <span className="ui-vcp__glow" />
        </span>
        <div className="ui-vcp__panel">
          <div className="ui-vcp__well">
            <Voice moving={!still} dark={dark} />
          </div>
          <div className="ui-vcp__foot">
            <span className="ui-vcp__rec">
              <span className="ui-vcp__dot" />
              {clock(time)}
            </span>
            <span className="ui-vcp__sep" />
            <span className="ui-vcp__act">
              Done <kbd>⌥</kbd>
              <kbd>Space</kbd>
            </span>
            <span className="ui-vcp__act ui-vcp__act--quiet">
              Cancel <kbd>Esc</kbd>
            </span>
          </div>
        </div>
      </div>
    </div>
  );
}

const css = /* css */ `
/* Colors and motion as variables – override them on .ui-vcp */
.ui-vcp {
  --ui-vcp-panel: #ffffff;
  --ui-vcp-well: rgba(0, 0, 0, 0.03);
  --ui-vcp-ink: rgba(0, 0, 0, 0.82);
  --ui-vcp-muted: rgba(0, 0, 0, 0.4);
  --ui-vcp-bar: rgba(0, 0, 0, 0.72);
  --ui-vcp-key: rgba(0, 0, 0, 0.045);
  --ui-vcp-line: rgba(0, 0, 0, 0.08);
  --ui-vcp-rec: #e5484d;
  --ui-vcp-blue: #0190fe;
  --ui-vcp-purple: #a651f0;
  --ui-vcp-pink: #ee3e9e;
  --ui-vcp-shadow: 0 0 0 0.5px rgba(0, 0, 0, 0.08), 0 1px 2px rgba(0, 0, 0, 0.04), 0 12px 32px -14px rgba(0, 0, 0, 0.12);
  position: relative;
  box-sizing: border-box;
  display: inline-block;
  width: 420px;
  overflow: hidden;
  /* Room for the shadow and the glow below; on the right the panel runs on past the fade */
  padding: 32px 0 76px 32px;
  font-family: "Inter", "InterVariable", ui-sans-serif, system-ui, -apple-system, "Segoe UI", Roboto, sans-serif;
  font-size: 12px;
  line-height: 16px;
  text-align: left;
  color: var(--ui-vcp-ink);
  -webkit-font-smoothing: antialiased;
  /* Fades out to the right */
  -webkit-mask-image: linear-gradient(90deg, #000 calc(100% - 110px), transparent 100%);
  mask-image: linear-gradient(90deg, #000 calc(100% - 110px), transparent 100%);
}
.ui-vcp *, .ui-vcp *::before, .ui-vcp *::after { box-sizing: border-box; }

/* The glow: the blurred blue, purple and pink from Onboarding / Website, under the panel – it starts behind the
   panel's lower half and fades in from the top, so it only shows below the panel, never above it */
.ui-vcp__stack { position: relative; width: fit-content; }
.ui-vcp__under { position: absolute; z-index: 0; top: 55%; right: -24px; bottom: -68px; left: -24px; pointer-events: none; -webkit-mask-image: linear-gradient(180deg, transparent, #000 35%); mask-image: linear-gradient(180deg, transparent, #000 35%); }
.ui-vcp__glow {
  position: absolute;
  /* Well inside its box, so the blur fades out before the box's edges and is never cut */
  inset: 16px 36px 44px;
  border-radius: 40px;
  filter: blur(28px);
  opacity: 0.5;
  background:
    radial-gradient(40% 70% at 18% 50%, var(--ui-vcp-blue), transparent 70%),
    radial-gradient(40% 70% at 52% 45%, var(--ui-vcp-purple), transparent 70%),
    radial-gradient(40% 70% at 86% 40%, var(--ui-vcp-pink), transparent 70%);
  animation: ui-vcp-drift 9s ease-in-out infinite alternate;
}

/* The panel: longer than what shows */
.ui-vcp__panel { position: relative; z-index: 1; display: grid; gap: 2px; width: 480px; padding: 6px 6px 2px; border-radius: 20px; background: var(--ui-vcp-panel); box-shadow: var(--ui-vcp-shadow); }

/* The well: a quiet tint, the voice standing in it */
.ui-vcp__well { position: relative; height: 80px; overflow: hidden; border-radius: 14px; background: var(--ui-vcp-well); }
/* The voice: a canvas over the whole well, its bars in --ui-vcp-bar */
.ui-vcp__voice { position: absolute; inset: 0; display: block; width: 100%; height: 100%; color: var(--ui-vcp-bar); }

/* The foot: the recording dot and time, the keys to finish or cancel */
.ui-vcp__foot { display: flex; align-items: center; gap: 12px; height: 36px; padding: 0 10px; white-space: nowrap; }
.ui-vcp__rec { display: inline-flex; align-items: center; gap: 6px; min-width: 40px; font-weight: 500; color: var(--ui-vcp-ink); font-variant-numeric: tabular-nums; }
.ui-vcp__dot { width: 6px; height: 6px; border-radius: 50%; background: var(--ui-vcp-rec); animation: ui-vcp-blink 1.6s ease-in-out infinite; }
.ui-vcp__sep { width: 1px; height: 12px; background: var(--ui-vcp-line); }
.ui-vcp__act { display: inline-flex; align-items: center; gap: 4px; font-weight: 450; color: var(--ui-vcp-ink); }
.ui-vcp__act--quiet { color: var(--ui-vcp-muted); }
.ui-vcp__act kbd { display: inline-grid; place-items: center; min-width: 16px; height: 16px; padding: 0 4px; border-radius: 4px; background: var(--ui-vcp-key); font: inherit; font-size: 10.5px; color: var(--ui-vcp-muted); }
.ui-vcp__act kbd:first-of-type { margin-left: 2px; }

/* Still: a frame of all of it */
.ui-vcp[data-still] .ui-vcp__dot, .ui-vcp[data-still] .ui-vcp__glow { animation: none; }

@keyframes ui-vcp-blink { 50% { opacity: 0.35; } }
@keyframes ui-vcp-drift { to { transform: translateX(12px) scale(1.04); } }
@media (prefers-reduced-motion: reduce) {
  .ui-vcp *, .ui-vcp *::before, .ui-vcp *::after { animation: none !important; transition: none !important; }
}

/* Dark */
:where(.dark, [data-theme="dark"]) .ui-vcp__glow { opacity: 0.36; }
:where(.dark, [data-theme="dark"]) .ui-vcp {
  --ui-vcp-panel: #161618;
  --ui-vcp-well: rgba(255, 255, 255, 0.035);
  --ui-vcp-ink: rgba(255, 255, 255, 0.86);
  --ui-vcp-muted: rgba(255, 255, 255, 0.4);
  --ui-vcp-bar: rgba(255, 255, 255, 0.8);
  --ui-vcp-key: rgba(255, 255, 255, 0.06);
  --ui-vcp-line: rgba(255, 255, 255, 0.1);
  --ui-vcp-blue: #4fb0fe;
  --ui-vcp-purple: #b98af0;
  --ui-vcp-pink: #f06db5;
  --ui-vcp-shadow: 0 0 0 0.5px rgba(255, 255, 255, 0.1), 0 1px 2px rgba(0, 0, 0, 0.4), 0 12px 32px -14px rgba(0, 0, 0, 0.5);
}
`;
