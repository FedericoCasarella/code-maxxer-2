import { useEffect, useMemo, useRef, useState, type CSSProperties, type PointerEvent as RPointerEvent } from 'react'
import { ChevronDown, Layers, Minus, Plus, Scan } from 'lucide-react'
import type { DesignBoard, DesignShot, DesignStack } from '@shared/designer'
import { cn } from '@/lib/utils'
import { t } from '@/lib/i18n'
import { ShotGallery } from '../../Shot'
import { Marquee } from '../../Marquee'

/* Card and pile geometry, in board units */
const CARD_W = 280
const CARD_H = 175
const HEAD = 34
const GAP = 14
const PILE_W = CARD_W + 24
const PILE_H = HEAD + CARD_H + 22
/** The board's handwriting (macOS has these hands; the others are fallbacks) */
const HAND = '"Bradley Hand", "Noteworthy", "Segoe Print", "Comic Sans MS", cursive'

/** A line through these points as if drawn by hand: each segment bends a little, the same way for the same seed. */
function handDrawn(pts: [number, number][], seed: string): string {
  let h = 0
  for (const c of seed) h = (h * 31 + c.charCodeAt(0)) >>> 0
  const rnd = () => ((h = (h * 1103515245 + 12345) >>> 0) / 0xffffffff) - 0.5
  let d = `M${pts[0][0]} ${pts[0][1]}`
  for (let i = 1; i < pts.length; i++) {
    const [ax, ay] = pts[i - 1]
    const [bx, by] = pts[i]
    const len = Math.hypot(bx - ax, by - ay) || 1
    // A bend across the segment, up to ~1.5% of its length (at most 6px)
    const off = Math.min(6, len * 0.015) * (rnd() * 2)
    const nx = -(by - ay) / len
    const ny = (bx - ax) / len
    const c1 = [ax + (bx - ax) * 0.33 + nx * off, ay + (by - ay) * 0.33 + ny * off]
    const c2 = [ax + (bx - ax) * 0.66 - nx * off * 0.6, ay + (by - ay) * 0.66 - ny * off * 0.6]
    d += ` C${c1[0]} ${c1[1]}, ${c2[0]} ${c2[1]}, ${bx + rnd() * 1.5} ${by + rnd() * 1.5}`
  }
  return d
}

/* Gaps between piles laid out by the board: room for the notes under them and the arrows between them */
const COL_GAP = 220
const ROW_STEP = PILE_H + 300

/** Images on disk as data URLs, read once each. */
const cache = new Map<string, string | null>()
function useImage(path: string) {
  const [src, setSrc] = useState<string | null>(cache.get(path) ?? null)
  useEffect(() => {
    if (cache.has(path)) return setSrc(cache.get(path) ?? null)
    let on = true
    void window.cm.imageData(path).then((d) => {
      cache.set(path, d)
      if (on) setSrc(d)
    })
    return () => {
      on = false
    }
  }, [path])
  return src
}

/**
 * The feature's board: a dotted canvas you drag and zoom (Figma style). Screenshots sit in piles, like a stack of cards;
 * a click spreads a pile out in a row, where each shot shows its title and description. Arrows join the piles that
 * follow from one another.
 */
export function Board({ board, onMove }: { board: DesignBoard; onMove: (stackId: string, x: number, y: number) => void }) {
  const box = useRef<HTMLDivElement>(null)
  const [view, setView] = useState({ x: 0, y: 0, z: 1 })
  const [open, setOpen] = useState<Set<string>>(new Set())
  const [pos, setPos] = useState<Record<string, { x: number; y: number }>>({})
  const [big, setBig] = useState<{ shots: DesignShot[]; i: number } | null>(null)
  const pan = useRef<{ x: number; y: number; vx: number; vy: number } | null>(null)

  const shotsOf = (id: string) => board.shots.filter((x) => x.stackId === id)
  const sizeOf = (s: DesignStack) => {
    const n = shotsOf(s.id).length
    return open.has(s.id) && n > 1 ? { w: n * (CARD_W + GAP) - GAP, h: HEAD + CARD_H + 70 } : { w: PILE_W, h: PILE_H }
  }
  // Where each pile goes when the user hasn't placed it: piles joined by arrows side by side in a row, in the order the
  // arrows go; the others together on a row of their own. Wide gaps, so titles, notes and arrows read.
  const auto = useMemo(() => {
    const out: Record<string, { x: number; y: number }> = {}
    const next = new Map<string, string[]>()
    const incoming = new Set(board.links.map((l) => l.to))
    for (const l of board.links) next.set(l.from, [...(next.get(l.from) ?? []), l.to])
    const linked = new Set(board.links.flatMap((l) => [l.from, l.to]))
    const rows: string[][] = []
    const seen = new Set<string>()
    for (const s of board.stacks) {
      if (!linked.has(s.id) || incoming.has(s.id) || seen.has(s.id)) continue
      const row: string[] = []
      const queue = [s.id]
      while (queue.length) {
        const id = queue.shift()!
        if (seen.has(id)) continue
        seen.add(id)
        row.push(id)
        queue.push(...(next.get(id) ?? []))
      }
      rows.push(row)
    }
    const loose = board.stacks.filter((s) => !seen.has(s.id)).map((s) => s.id)
    if (loose.length) rows.unshift(loose)
    rows.forEach((row, r) => {
      let x = 0
      for (const id of row) {
        out[id] = { x, y: r * ROW_STEP }
        const st = board.stacks.find((s) => s.id === id)
        x += (st ? sizeOf(st).w : PILE_W) + COL_GAP
      }
    })
    return out
  }, [board.stacks, board.links, board.shots, open])
  // The user's own placing wins, then the drag in progress
  const stacks = useMemo(() => board.stacks.map((s) => ({ ...s, ...(s.moved ? {} : auto[s.id]), ...pos[s.id] })), [board.stacks, auto, pos])

  // Wheel: pans; with ⌘/Ctrl (or a pinch) it zooms around the pointer
  useEffect(() => {
    const el = box.current
    if (!el) return
    const on = (e: WheelEvent) => {
      e.preventDefault()
      if (e.ctrlKey || e.metaKey) {
        const r = el.getBoundingClientRect()
        const px = e.clientX - r.left
        const py = e.clientY - r.top
        setView((v) => {
          const z = Math.min(2.5, Math.max(0.25, v.z * Math.exp(-e.deltaY * 0.01)))
          return { z, x: px - ((px - v.x) * z) / v.z, y: py - ((py - v.y) * z) / v.z }
        })
      } else setView((v) => ({ ...v, x: v.x - e.deltaX, y: v.y - e.deltaY }))
    }
    el.addEventListener('wheel', on, { passive: false })
    return () => el.removeEventListener('wheel', on)
  }, [])

  const zoomBy = (k: number) => {
    const el = box.current
    if (!el) return
    const px = el.clientWidth / 2
    const py = el.clientHeight / 2
    setView((v) => {
      const z = Math.min(2.5, Math.max(0.25, v.z * k))
      return { z, x: px - ((px - v.x) * z) / v.z, y: py - ((py - v.y) * z) / v.z }
    })
  }
  // Everything in sight
  const fit = () => {
    const el = box.current
    if (!el || !stacks.length) return setView({ x: 0, y: 0, z: 1 })
    const x0 = Math.min(...stacks.map((s) => s.x))
    const y0 = Math.min(...stacks.map((s) => s.y))
    const x1 = Math.max(...stacks.map((s) => s.x + sizeOf(s).w))
    const y1 = Math.max(...stacks.map((s) => s.y + sizeOf(s).h))
    const z = Math.min(1.2, Math.max(0.25, Math.min((el.clientWidth - 80) / (x1 - x0), (el.clientHeight - 80) / (y1 - y0))))
    setView({ z, x: (el.clientWidth - (x1 - x0) * z) / 2 - x0 * z, y: (el.clientHeight - (y1 - y0) * z) / 2 - y0 * z })
  }
  const fitted = useRef(false)
  useEffect(() => {
    if (!fitted.current && stacks.length) {
      fitted.current = true
      fit()
    }
  }, [stacks.length])

  const startPan = (e: RPointerEvent) => {
    // Only the board itself pans: not a pile, nor anything open over it (the photo viewer, a dialog)
    if (!box.current?.contains(e.target as Node) || (e.target as HTMLElement).closest('[data-stack], [role="dialog"], dialog')) return
    pan.current = { x: e.clientX, y: e.clientY, vx: view.x, vy: view.y }
    ;(e.currentTarget as HTMLElement).setPointerCapture(e.pointerId)
  }
  const movePan = (e: RPointerEvent) => {
    const p = pan.current
    if (p) setView((v) => ({ ...v, x: p.vx + e.clientX - p.x, y: p.vy + e.clientY - p.y }))
  }

  return (
    <>
    <div
      ref={box}
      className="relative h-full min-h-0 flex-1 cursor-grab overflow-hidden bg-bg active:cursor-grabbing"
      style={{
        backgroundImage: 'radial-gradient(circle, rgba(255,255,255,.13) 1px, transparent 1.2px)',
        backgroundSize: `${22 * view.z}px ${22 * view.z}px`,
        backgroundPosition: `${view.x}px ${view.y}px`
      }}
      onPointerDown={startPan}
      onPointerMove={movePan}
      onPointerUp={() => (pan.current = null)}
    >
      <div className="absolute left-0 top-0 origin-top-left" style={{ transform: `translate(${view.x}px, ${view.y}px) scale(${view.z})` }}>
        {/* Arrows between piles: from the right side of one to the left side of the next */}
        <svg className="pointer-events-none absolute left-0 top-0 overflow-visible" width={1} height={1}>
          <defs>
            <marker id="cm-board-head" viewBox="0 0 10 10" refX="8" refY="5" markerWidth="7" markerHeight="7" orient="auto-start-reverse">
              <path d="M0 0L10 5L0 10z" fill="rgba(255,255,255,.45)" />
            </marker>
          </defs>
          {board.links.map((l) => {
            const a = stacks.find((s) => s.id === l.from)
            const b = stacks.find((s) => s.id === l.to)
            if (!a || !b) return null
            // From the middle of one pile's cards to the middle of the next one's: straight on a row, one elbow otherwise
            const x1 = a.x + sizeOf(a).w + 8
            const y1 = a.y + HEAD + CARD_H / 2
            const x2 = b.x - 8
            const y2 = b.y + HEAD + CARD_H / 2
            const mid = (x1 + x2) / 2
            const k = Math.max(1, 1 / view.z)
            // Drawn by hand, like the notes: the line wobbles a little (the same way every time, from the link's id), the head is two strokes
            const pts: [number, number][] = Math.abs(y1 - y2) < 2 ? [[x1, y1], [x2, y2]] : [[x1, y1], [mid, y1], [mid, y2], [x2, y2]]
            const d = handDrawn(pts, l.id)
            const head = `M${x2 - 11} ${y2 - 6} L${x2} ${y2} L${x2 - 10} ${y2 + 7}`
            return (
              <g key={l.id} stroke="rgba(255,255,255,.75)" fill="none" strokeLinecap="round" strokeLinejoin="round" strokeWidth={1.8 * k}>
                <path d={d} />
                <path d={head} />
                {l.label && (
                  <text
                    x={mid}
                    y={Math.min(y1, y2) - 10 * k}
                    textAnchor="middle"
                    fontSize={16 * k}
                    fill="#fff"
                    stroke="none"
                    transform={`rotate(-2 ${mid} ${Math.min(y1, y2)})`}
                    style={{ fontFamily: HAND }}
                  >
                    {l.label}
                  </text>
                )}
              </g>
            )
          })}
        </svg>
        {stacks.map((s) => (
          <Pile
            key={s.id}
            stack={s}
            shots={shotsOf(s.id)}
            open={open.has(s.id)}
            zoom={view.z}
            onToggle={() => setOpen((o) => (o.has(s.id) ? new Set([...o].filter((x) => x !== s.id)) : new Set([...o, s.id])))}
            onDrag={(x, y) => setPos((p) => ({ ...p, [s.id]: { x, y } }))}
            onDrop={(x, y) => onMove(s.id, x, y)}
            onOpenShot={(i) => setBig({ shots: shotsOf(s.id), i })}
          />
        ))}
      </div>

      {!board.stacks.length && (
        <div className="pointer-events-none absolute inset-0 grid place-items-center">
          <div className="flex flex-col items-center gap-2 text-center text-[13px] text-mute">
            <Layers size={18} />
            {t('References and previews from the designer show up here.')}
          </div>
        </div>
      )}

      <div className="absolute bottom-3 left-3 flex items-center gap-1 rounded-lg border border-line bg-raised p-1 text-dim shadow-lg" onPointerDown={(e) => e.stopPropagation()}>
        <button aria-label={t('Zoom out')} className="grid size-7 place-items-center rounded-md hover:bg-white/[.06] hover:text-ink" onClick={() => zoomBy(1 / 1.2)}>
          <Minus size={14} />
        </button>
        <span className="w-11 text-center text-[11.5px] tabular-nums">{Math.round(view.z * 100)}%</span>
        <button aria-label={t('Zoom in')} className="grid size-7 place-items-center rounded-md hover:bg-white/[.06] hover:text-ink" onClick={() => zoomBy(1.2)}>
          <Plus size={14} />
        </button>
        <button aria-label={t('Fit to screen')} title={t('Fit to screen')} className="grid size-7 place-items-center rounded-md hover:bg-white/[.06] hover:text-ink" onClick={fit}>
          <Scan size={14} />
        </button>
      </div>

    </div>
    {big && <ShotGallery images={big.shots.map((x) => ({ src: cache.get(x.path) ?? '', title: x.title }))} start={big.i} onClose={() => setBig(null)} />}
    </>
  )
}

/** One pile: its title (drag it to move the pile), the cards stacked, or spread out in a row when open. */
function Pile({
  stack, shots, open, zoom, onToggle, onDrag, onDrop, onOpenShot
}: {
  stack: DesignStack
  shots: DesignShot[]
  open: boolean
  zoom: number
  onToggle: () => void
  onDrag: (x: number, y: number) => void
  onDrop: (x: number, y: number) => void
  onOpenShot: (i: number) => void
}) {
  const drag = useRef<{ x: number; y: number; sx: number; sy: number; moved: boolean } | null>(null)
  const [fan, setFan] = useState(false)
  const spread = open && shots.length > 1
  // The whole pile drags (title or cards); a press that doesn't move stays a click
  const dragged = useRef(false)
  const down = (e: RPointerEvent) => {
    e.stopPropagation()
    if (e.button !== 0) return
    dragged.current = false
    drag.current = { x: e.clientX, y: e.clientY, sx: stack.x, sy: stack.y, moved: false }
  }
  const move = (e: RPointerEvent) => {
    const d = drag.current
    if (!d) return
    const dx = (e.clientX - d.x) / zoom
    const dy = (e.clientY - d.y) / zoom
    if (!d.moved && Math.abs(dx) + Math.abs(dy) > 3) {
      d.moved = true
      ;(e.currentTarget as HTMLElement).setPointerCapture(e.pointerId)
    }
    if (d.moved) onDrag(d.sx + dx, d.sy + dy)
  }
  const up = (e: RPointerEvent) => {
    const d = drag.current
    drag.current = null
    if (!d?.moved) return
    dragged.current = true
    onDrop(d.sx + (e.clientX - d.x) / zoom, d.sy + (e.clientY - d.y) / zoom)
  }
  return (
    <div
      data-stack
      className="absolute select-none"
      style={{ left: stack.x, top: stack.y }}
      onPointerDown={down}
      onPointerMove={move}
      onPointerUp={up}
      onPointerCancel={() => (drag.current = null)}
      // The click that ends a drag opens nothing
      onClickCapture={(e) => {
        if (dragged.current) {
          dragged.current = false
          e.stopPropagation()
          e.preventDefault()
        }
      }}
    >
      {/* Title: zoomed out it keeps its size on screen, growing upward from the pile */}
      <div className="mb-2 w-max" style={{ transform: `scale(${Math.max(1, 1 / zoom)})`, transformOrigin: '0 100%' }}>
      <div
        className="flex h-[26px] w-max cursor-grab items-center gap-2 px-1 text-[13px] active:cursor-grabbing"
        onClick={onToggle}
      >
        <span className="font-medium text-ink">{stack.title}</span>
        <span className="rounded-full bg-white/[.08] px-1.5 text-[11px] tabular-nums text-mute">{shots.length}</span>
        {/* The chevron opens the pile into a row and folds it back */}
        {shots.length > 1 && (
          <button
            type="button"
            aria-label={spread ? t('Close') : t('Open')}
            aria-expanded={spread}
            onPointerDown={(e) => e.stopPropagation()}
            onClick={(e) => (e.stopPropagation(), onToggle())}
            className="grid size-5 place-items-center rounded-md text-mute hover:bg-white/[.08] hover:text-ink"
          >
            <ChevronDown size={14} className={cn('transition-transform duration-300', !spread && '-rotate-90')} />
          </button>
        )}
      </div>
      </div>
      {/* One set of cards for both states, so opening and closing glide each card between the pile and its place in the row:
          closed – stacked, newest on top (a fan with a soft glow on hover); open – side by side, with titles */}
      <div
        className="relative cursor-pointer transition-[width,height] duration-500 ease-[cubic-bezier(0.22,1,0.36,1)]"
        style={spread ? { width: shots.length * (CARD_W + GAP) - GAP, height: CARD_H + 76 } : { width: PILE_W, height: CARD_H + 16 }}
        onPointerEnter={() => setFan(true)}
        onPointerLeave={() => setFan(false)}
        onClick={spread ? undefined : shots.length > 1 ? onToggle : () => onOpenShot(0)}
      >
        {shots.map((x, i) => {
          const k = shots.length - 1 - i // depth from the top of the pile
          const d = Math.min(k, 2)
          // Open: the cover stays where it is, the others come out from behind it into a row to its right
          const transform = spread
            ? `translate(${k * (CARD_W + GAP)}px, 0) rotate(0deg)`
            : fan && shots.length > 1
              ? `translate(${d * 26}px, ${-d * 6}px) rotate(${d * 7}deg)`
              : `translate(${d * 8}px, ${d * 8}px) rotate(${d ? (d % 2 ? 1.5 : -1.5) : 0}deg)`
          return (
            <div
              key={x.id}
              className="absolute left-0 top-0 rounded-xl transition-[transform,opacity,box-shadow] duration-500 ease-[cubic-bezier(0.22,1,0.36,1)]"
              style={{
                transform,
                transformOrigin: '20% 100%',
                opacity: spread || k <= 2 ? 1 : 0,
                boxShadow: fan && !spread ? '0 0 28px rgba(217, 119, 87, 0.28)' : undefined,
                zIndex: shots.length - k,
                // A little stagger, so the row unfolds from behind the cover
                transitionDelay: `${k * 25}ms`
              }}
            >
              <ShotCard shot={x} onOpen={spread ? () => onOpenShot(i) : undefined} withText={spread} />
            </div>
          )
        })}
        {!shots.length && <div className="grid h-full place-items-center rounded-xl border border-dashed border-line-strong text-[12px] text-mute">{t('Empty')}</div>}
      </div>
      {/* The designer's note, handwritten under the pile like on a real board; zoomed out it keeps its size on screen */}
      {stack.note && (
        <p
          className="mt-3 max-w-[300px] px-1 text-[17px] leading-[1.25] text-white"
          style={{
            fontFamily: HAND,
            transform: `scale(${Math.max(1, 1 / zoom)}) rotate(-2deg)`,
            transformOrigin: '0 0'
          }}
        >
          {stack.note}
        </p>
      )}
    </div>
  )
}

/** A screenshot as a card; spread out, with its title and description (editable). */
function ShotCard({ shot, onOpen, withText }: { shot: DesignShot; onOpen?: () => void; withText?: boolean }) {
  const src = useImage(shot.path)
  const [title, setTitle] = useState(shot.title)
  const [desc, setDesc] = useState(shot.description)
  useEffect(() => (setTitle(shot.title), setDesc(shot.description)), [shot.title, shot.description])
  const save = () => {
    if (title !== shot.title || desc !== shot.description) void window.cm.designer.updateShot(shot.id, { title, description: desc })
  }
  return (
    <div style={{ width: CARD_W }}>
      <button
        type="button"
        onClick={onOpen}
        className={cn('block cursor-pointer overflow-hidden rounded-xl border border-line-strong bg-raised shadow-[0_8px_24px_rgba(0,0,0,.35)]', onOpen && 'hover:border-white/25')}
        style={{ width: CARD_W, height: CARD_H }}
      >
        {src ? <img src={src} alt={shot.title} className="size-full object-cover object-top" draggable={false} /> : <div className="size-full animate-pulse bg-white/[.04]" />}
      </button>
      {withText && (
        <div className="cm-in mt-2 flex flex-col gap-0.5" onPointerDown={(e) => e.stopPropagation()}>
          <input
            value={title}
            onChange={(e) => setTitle(e.target.value)}
            onBlur={save}
            aria-label={t('Title')}
            className="w-full rounded bg-transparent px-1 text-[13px] font-medium text-ink outline-none focus:bg-white/[.05]"
          />
          <textarea
            value={desc}
            onChange={(e) => setDesc(e.target.value)}
            onBlur={save}
            rows={1}
            aria-label={t('Description')}
            placeholder={t('Description')}
            // Grows with its text: the whole description shows, no scrollbar
            style={{ fieldSizing: 'content' } as CSSProperties}
            className="w-full resize-none overflow-hidden rounded bg-transparent px-1 text-[12px] leading-[1.45] text-dim outline-none focus:bg-white/[.05]"
          />
          {shot.url && (
            <a href={shot.url} target="_blank" rel="noreferrer" className="shot-link block px-1 text-[11px] text-mute hover:text-ink">
              <Marquee delay={300} hoverTarget=".shot-link">{shot.url}</Marquee>
            </a>
          )}
        </div>
      )}
    </div>
  )
}
