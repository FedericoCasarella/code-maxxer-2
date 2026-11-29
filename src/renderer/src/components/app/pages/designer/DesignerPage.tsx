import { useEffect, useRef, useState } from 'react'
import { CalendarDays, CircleDot, Palette, Plus, Shapes, Sparkles } from 'lucide-react'
import type { DesignFeature, DesignKind, DesignStatus } from '@shared/designer'
import { actions } from '@/lib/store'
import { t } from '@/lib/i18n'
import { Badge } from '../../../affect/badge'
import { Button } from '../../../affect/button'
import { Dialog } from '../../../affect/dialog'
import { EmptyState } from '../../../affect/empty-state'
import { ListTable, period } from '../../../affect/list-table'
import { Select } from '../../../affect/select'
import { TextField } from '../../../affect/text-field'
import { PageHeader } from '../../PageHeader'
import { ProjectPicker, usePickedProject } from '../../ProjectPicker'
import { Marquee } from '../../Marquee'

export const KINDS: { value: DesignKind; label: string }[] = [
  { value: 'feature', label: 'Feature' },
  { value: 'fix', label: 'Fix' },
  { value: 'implementation', label: 'Implementation' },
  { value: 'other', label: 'Other' }
]
export const STATUSES: { value: DesignStatus; label: string; tone: 'success' | 'info' | 'warning' | 'neutral' }[] = [
  { value: 'dev', label: 'Dev', tone: 'neutral' },
  { value: 'beta', label: 'Beta', tone: 'warning' },
  { value: 'testing', label: 'Testing', tone: 'info' },
  { value: 'shipped', label: 'Shipped', tone: 'success' }
]
const kindLabel = (k: DesignKind) => t(KINDS.find((x) => x.value === k)?.label ?? k)
const statusOf = (s: DesignStatus) => STATUSES.find((x) => x.value === s) ?? STATUSES[0]

/** Design mode: the project's features, designed with the designer agent. A click opens a feature's board. */
export function DesignerPage({ leftCollapsed, onExpandLeft }: { leftCollapsed: boolean; onExpandLeft: () => void }) {
  const [projectId, setProjectId] = usePickedProject()
  const [items, setItems] = useState<DesignFeature[] | null>(null)
  const [creating, setCreating] = useState(false)

  useEffect(() => {
    if (!projectId) return
    let live = true
    const load = () => void window.cm.designer.list(projectId).then((x) => live && setItems(x), () => live && setItems([]))
    load()
    const off = window.cm.onEvent((e) => e.type === 'designer' && load())
    return () => {
      live = false
      off()
    }
  }, [projectId])

  return (
    <>
      <PageHeader leftCollapsed={leftCollapsed} onExpandLeft={onExpandLeft}>
        <Palette size={14} className="text-accent" />
        <span className="font-medium text-ink">{t('Design')}</span>
        <div className="flex-1" />
        <Button className="no-drag" size="sm" iconRight={<Plus size={13} />} onClick={() => setCreating(true)} disabled={!projectId}>
          {t('New')}
        </Button>
      </PageHeader>
      <div className="min-h-0 flex-1 overflow-y-auto">
        <div className="px-6 py-5">
          <div className="mb-3 flex items-center gap-2">
            <ProjectPicker value={projectId} onChange={(id) => id && setProjectId(id)} />
          </div>
          {items && items.length === 0 ? (
            <div>
              <EmptyState
                icon={<Sparkles size={18} />}
                title={t('Nothing designed yet')}
                text={t('Describe a feature to the designer agent: it gathers references, generates previews and hands it to Work mode.')}
                action={
                  <Button size="sm" iconRight={<Plus size={13} />} onClick={() => setCreating(true)}>
                    {t('New')}
                  </Button>
                }
              />
            </div>
          ) : (
            <ListTable<DesignFeature>
              rows={items ?? []}
              rowKey={(f) => f.id}
              onRowClick={(f) => actions.openDesigner(f.id)}
              rowClassName="design-row"
              columns={[
                {
                  id: 'name', label: t('Name'), icon: <Shapes />, width: '46%', filter: 'text', value: (f) => f.name,
                  render: (f) => (
                    <div className="flex items-center gap-2.5 py-1">
                      <span className="grid size-7 shrink-0 place-items-center rounded-lg border border-line bg-panel text-[15px]">{f.emoji || '✦'}</span>
                      <Marquee className="min-w-0 font-medium text-ink" delay={300} hoverTarget=".design-row">{f.name}</Marquee>
                    </div>
                  )
                },
                { id: 'kind', label: t('Type'), icon: <CircleDot />, filter: 'options', value: (f) => kindLabel(f.kind), render: (f) => <span className="text-dim">{kindLabel(f.kind)}</span> },
                {
                  id: 'created', label: t('Created'), icon: <CalendarDays />, filter: 'options', value: (f) => f.createdAt, filterValue: (f) => period(f.createdAt),
                  render: (f) => <span className="text-dim">{new Date(f.createdAt).toLocaleDateString()}</span>
                },
                {
                  id: 'status', label: t('Status'), icon: <CircleDot />, filter: 'options', value: (f) => t(statusOf(f.status).label),
                  render: (f) => <Badge tone={statusOf(f.status).tone}>{t(statusOf(f.status).label)}</Badge>
                }
              ]}
            />
          )}
        </div>
      </div>
      {creating && projectId && <NewFeatureDialog projectId={projectId} onClose={() => setCreating(false)} />}
    </>
  )
}

/** "+ New": the same fields as the list – emoji, name, type, status – then the feature's board opens. */
export function NewFeatureDialog({ projectId, onClose }: { projectId: string; onClose: () => void }) {
  const [emoji, setEmoji] = useState('✨')
  const [name, setName] = useState('')
  const [kind, setKind] = useState<DesignKind>('feature')
  const [status, setStatus] = useState<DesignStatus>('dev')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const nameRef = useRef<HTMLInputElement>(null)
  const save = async () => {
    if (!name.trim()) return
    setBusy(true)
    setError(null)
    try {
      const f = await window.cm.designer.create({ projectId, name, emoji: emoji.trim(), kind, status })
      onClose()
      actions.openDesigner(f.id)
    } catch (e) {
      setError(String((e as Error).message).replace(/^Error invoking remote method '[^']+': (Error: )?/, ''))
      setBusy(false)
    }
  }
  return (
    <Dialog
      open
      onOpenChange={(o) => !o && onClose()}
      size="md"
      title={t('New feature')}
      initialFocus={nameRef}
      footer={
        <>
          <Button variant="secondary" size="sm" onClick={onClose}>
            {t('Cancel')}
          </Button>
          <Button size="sm" loading={busy} disabled={!name.trim()} onClick={() => void save()}>
            {t('Create')}
          </Button>
        </>
      }
    >
      <div className="flex flex-col gap-3">
        <div className="flex gap-2">
          <EmojiPick value={emoji} onChange={setEmoji} />
          <TextField
            ref={nameRef}
            className="flex-1"
            label={t('Name')}
            value={name}
            onChange={(e) => setName(e.target.value)}
            onKeyDown={(e) => e.key === 'Enter' && void save()}
            placeholder={t('e.g. Checkout with coupons')}
          />
        </div>
        <div className="grid grid-cols-2 gap-2">
          <Select label={t('Type')} value={kind} onChange={(v) => setKind(v as DesignKind)} options={KINDS.map((k) => ({ value: k.value, label: t(k.label) }))} />
          <Select label={t('Status')} value={status} onChange={(v) => setStatus(v as DesignStatus)} options={STATUSES.map((s) => ({ value: s.value, label: t(s.label) }))} />
        </div>
        {error && <div className="rounded-lg bg-bad/10 px-3 py-2 text-[12px] text-bad">{error}</div>}
      </div>
    </Dialog>
  )
}

/** The feature's icon: a click opens the system emoji picker, the chosen emoji takes its place. */
function EmojiPick({ value, onChange }: { value: string; onChange: (v: string) => void }) {
  const input = useRef<HTMLInputElement>(null)
  const open = () => {
    const el = input.current
    if (!el) return
    el.value = ''
    el.focus()
    void window.cm.emojiPanel()
  }
  return (
    <div className="flex flex-col gap-1.5">
      <span className="text-[12.5px] font-medium text-ink">{t('Icon')}</span>
      <button
        type="button"
        onClick={open}
        aria-label={t('Choose an emoji')}
        title={t('Choose an emoji')}
        className="relative grid size-9 place-items-center rounded-lg border border-line-strong bg-raised text-[18px] hover:border-white/25"
      >
        {value || '✨'}
        {/* What the picker types lands here, out of sight */}
        <input
          ref={input}
          tabIndex={-1}
          aria-hidden="true"
          className="pointer-events-none absolute inset-0 opacity-0"
          onChange={(e) => {
            const picked = [...new Intl.Segmenter(undefined, { granularity: 'grapheme' }).segment(e.target.value)].map((x) => x.segment).pop()
            if (picked) onChange(picked)
            e.target.blur()
          }}
        />
      </button>
    </div>
  )
}
