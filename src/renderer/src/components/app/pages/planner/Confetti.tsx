import { useEffect, useState } from 'react'
import { createPortal } from 'react-dom'

const COLORS = ['var(--aui-green, #5fc88a)', 'var(--aui-purple, #a651f0)', 'var(--aui-orange, #f28a2e)', 'rgba(0, 96, 226, 0.9)', '#f5c542']

/**
 * A small burst of confetti from the middle of an element, once; it removes itself when done.
 * Nothing is drawn when the system asks for reduced motion.
 */
export function Confetti({ at, onDone }: { at: () => HTMLElement | null | undefined; onDone: () => void }) {
  const [rect, setRect] = useState<DOMRect | null>(null)
  useEffect(() => {
    if (window.matchMedia('(prefers-reduced-motion: reduce)').matches) return void onDone()
    // Two frames: the layout settles first (a closing drawer widens the chart)
    let raf = requestAnimationFrame(() => (raf = requestAnimationFrame(() => setRect(at()?.getBoundingClientRect() ?? null))))
    const end = setTimeout(onDone, 1400)
    return () => {
      cancelAnimationFrame(raf)
      clearTimeout(end)
    }
  }, []) // eslint-disable-line react-hooks/exhaustive-deps
  const [bits] = useState(() =>
    Array.from({ length: 28 }, (_, i) => {
      const a = Math.random() * Math.PI * 2
      const d = 40 + Math.random() * 70
      return {
        dx: Math.cos(a) * d * 1.6,
        dy: Math.sin(a) * d - 30,
        r: Math.round(Math.random() * 540 - 270),
        c: COLORS[i % COLORS.length],
        w: 4 + Math.random() * 4,
        delay: Math.random() * 80
      }
    })
  )
  if (!rect) return null
  return createPortal(
    <div aria-hidden="true" className="cm-confetti" style={{ left: rect.left + Math.min(rect.width / 2, 200), top: rect.top + rect.height / 2 }}>
      {bits.map((b, i) => (
        <span
          key={i}
          style={{ '--dx': `${b.dx}px`, '--dy': `${b.dy}px`, '--r': `${b.r}deg`, background: b.c, width: b.w, height: b.w * 0.6, animationDelay: `${b.delay}ms` } as React.CSSProperties}
        />
      ))}
    </div>,
    document.body
  )
}
