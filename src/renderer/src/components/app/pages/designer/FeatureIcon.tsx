import { useRef, useState } from 'react'
import {
  Sparkles, Rocket, ShoppingCart, CreditCard, Lock, Bell, MessageCircle, ChartColumn, Calendar, Folder, Search, Settings, Puzzle, Palette, Compass, FileText, Package, Tag, User, Users, Heart, Star, Zap, Flame, Bug, Wrench, FlaskConical, Smartphone, Laptop, Globe, TrendingUp, Target, Layers, LayoutDashboard, Mail, Map,
  ImageUp, Shapes, Smile, type LucideIcon
} from 'lucide-react'
import { t } from '@/lib/i18n'
import { Button } from '../../../affect/button'
import { Popover } from '../../../affect/popover'
import { SegmentedControl } from '../../../affect/segmented-control'

/*
 * A feature's icon is one string: an emoji ("🛒"), an icon of the set ("icon:ShoppingCart") or a custom image the user
 * uploaded, shrunk to 96px ("img:data:image/png;base64,…").
 */

const EMOJIS = ['✨', '🚀', '🛒', '💳', '🔐', '🔔', '💬', '📊', '📅', '📁', '🔍', '⚙️', '🧩', '🎨', '🧭', '📝', '📦', '🏷️', '👤', '👥', '❤️', '⭐', '⚡', '🔥', '🐞', '🛠️', '🧪', '📱', '💻', '🌐', '📈', '🎯']
/** The icon set (explicit imports keep the bundle small) */
const ICONS: Record<string, LucideIcon> = { Sparkles, Rocket, ShoppingCart, CreditCard, Lock, Bell, MessageCircle, ChartColumn, Calendar, Folder, Search, Settings, Puzzle, Palette, Compass, FileText, Package, Tag, User, Users, Heart, Star, Zap, Flame, Bug, Wrench, FlaskConical, Smartphone, Laptop, Globe, TrendingUp, Target, Layers, LayoutDashboard, Mail, Map }
const iconOf = (name: string): LucideIcon | undefined => ICONS[name]

/** Draws a feature's icon at the given size. */
export function FeatureIcon({ value, size = 16 }: { value: string; size?: number }) {
  if (value.startsWith('img:')) return <img src={value.slice(4)} alt="" className="rounded-[4px] object-cover" style={{ width: size, height: size }} />
  if (value.startsWith('icon:')) {
    const I = iconOf(value.slice(5))
    return I ? <I size={size} /> : <Shapes size={size} />
  }
  return <span style={{ fontSize: size, lineHeight: 1 }}>{value || '✨'}</span>
}

/** Shrinks an uploaded image to a 96px square icon. */
function toIcon(file: File): Promise<string> {
  return new Promise((done, fail) => {
    const img = new Image()
    img.onload = () => {
      const c = document.createElement('canvas')
      c.width = c.height = 96
      const s = Math.min(img.width, img.height)
      c.getContext('2d')!.drawImage(img, (img.width - s) / 2, (img.height - s) / 2, s, s, 0, 0, 96, 96)
      URL.revokeObjectURL(img.src)
      done(c.toDataURL('image/png'))
    }
    img.onerror = fail
    img.src = URL.createObjectURL(file)
  })
}

/** The icon field of the new-feature form: emoji, an icon of the set, or a custom image. */
export function FeatureIconPicker({ value, onChange }: { value: string; onChange: (v: string) => void }) {
  const anchor = useRef<HTMLButtonElement>(null)
  const typed = useRef<HTMLInputElement>(null)
  const file = useRef<HTMLInputElement>(null)
  const [open, setOpen] = useState(false)
  const [tab, setTab] = useState<'emoji' | 'icon' | 'image'>(value.startsWith('icon:') ? 'icon' : value.startsWith('img:') ? 'image' : 'emoji')
  const pick = (v: string) => {
    onChange(v)
    setOpen(false)
  }
  const cell = 'grid size-9 place-items-center rounded-lg hover:bg-white/[.08]'
  return (
    <div className="flex flex-col gap-1.5">
      <span className="text-[12.5px] font-medium text-ink">{t('Icon')}</span>
      <button
        ref={anchor}
        type="button"
        onClick={() => setOpen((o) => !o)}
        aria-label={t('Choose an icon')}
        aria-expanded={open}
        className="grid size-9 place-items-center rounded-lg border border-line-strong bg-raised text-ink hover:border-white/25"
      >
        <FeatureIcon value={value} size={18} />
      </button>
      <Popover open={open} onClose={() => setOpen(false)} anchor={anchor} side="bottom" align="start" width={340}>
        <div className="flex flex-col gap-3">
          <SegmentedControl
            size="sm"
            fullWidth
            value={tab}
            onChange={(v) => setTab(v as typeof tab)}
            aria-label={t('Icon')}
            options={[
              { value: 'emoji', label: t('Emoji') },
              { value: 'icon', label: t('Icon') },
              { value: 'image', label: t('Upload') }
            ]}
          />
          {tab === 'emoji' ? (
            <>
              <div className="grid grid-cols-8 gap-0.5">
                {EMOJIS.map((e) => (
                  <button key={e} type="button" className={`${cell} text-[18px]`} onClick={() => pick(e)} aria-label={e}>
                    {e}
                  </button>
                ))}
              </div>
              {/* Every other emoji: the system picker, typing into a field out of sight */}
              <div className="relative">
                <Button
                  size="sm"
                  variant="secondary"
                  className="w-full"
                  iconRight={<Smile size={13} />}
                  onClick={() => {
                    const el = typed.current
                    if (!el) return
                    el.value = ''
                    el.focus()
                    void window.cm.emojiPanel()
                  }}
                >
                  {t('All emoji')}
                </Button>
                <input
                  ref={typed}
                  tabIndex={-1}
                  aria-hidden="true"
                  className="pointer-events-none absolute inset-0 opacity-0"
                  onChange={(e) => {
                    const g = [...new Intl.Segmenter(undefined, { granularity: 'grapheme' }).segment(e.target.value)].map((x) => x.segment).pop()
                    if (g) pick(g)
                  }}
                />
              </div>
            </>
          ) : tab === 'icon' ? (
            <div className="grid grid-cols-8 gap-0.5 text-dim">
              {Object.keys(ICONS).map((n) => {
                const I = iconOf(n)
                return I ? (
                  <button key={n} type="button" className={`${cell} hover:text-ink`} onClick={() => pick(`icon:${n}`)} aria-label={n} title={n}>
                    <I size={17} />
                  </button>
                ) : null
              })}
            </div>
          ) : (
            <div className="flex flex-col items-center gap-2 py-3 text-center">
              <p className="text-[12px] text-mute">{t('A square image works best; it is shrunk to 96px.')}</p>
              <Button size="sm" variant="secondary" iconRight={<ImageUp size={13} />} onClick={() => file.current?.click()}>
                {t('Choose an image')}
              </Button>
              <input
                ref={file}
                type="file"
                accept="image/png,image/jpeg,image/webp,image/svg+xml,image/gif"
                className="hidden"
                onChange={(e) => {
                  const f = e.target.files?.[0]
                  if (f) void toIcon(f).then((d) => pick(`img:${d}`))
                  e.target.value = ''
                }}
              />
            </div>
          )}
        </div>
      </Popover>
    </div>
  )
}
