import { useEffect, useRef, useState } from 'react'
import { CalendarDays, CircleDot, GitBranch, MoreHorizontal, Palette, Pencil, Plus, Shapes, Sparkles, Trash2 } from 'lucide-react'
import type { DesignFeature, DesignKind, DesignStatus } from '@shared/designer'
import { actions, useStore } from '@/lib/store'
import { t } from '@/lib/i18n'
import { Badge } from '../../../affect/badge'
import { Button } from '../../../affect/button'
import { Dialog } from '../../../affect/dialog'
import { DropdownMenu } from '../../../affect/dropdown-menu'
import { EmptyState } from '../../../affect/empty-state'
import { ListTable, period } from '../../../affect/list-table'
import { Select } from '../../../affect/select'
import { TextField } from '../../../affect/text-field'
import { PageHeader } from '../../PageHeader'
import { ProjectPicker, usePickedProject } from '../../ProjectPicker'
import { Marquee } from '../../Marquee'
import { FeatureIcon, FeatureIconPicker } from './FeatureIcon'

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
  const workspaces = useStore((s) => s.workspaces)
  // The branch it is built on, else the designer chat's own (the same ones the delete dialog lists)
  const branchOf = (f: DesignFeature) => workspaces.find((w) => w.id === f.devWorkspaceId) ?? workspaces.find((w) => w.id === f.branchWorkspaceId)
  const [editing, setEditing] = useState<DesignFeature | null>(null)
  const [toDelete, setToDelete] = useState<DesignFeature | null>(null)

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
      </PageHeader>
      <div className="min-h-0 flex-1 overflow-y-auto">
        <div className="px-6 py-5">
          <div className="mb-3 flex items-center gap-2">
            <ProjectPicker value={projectId} onChange={(id) => id && setProjectId(id)} />
            <div className="flex-1" />
            {!!items?.length && (
              <Button size="sm" iconRight={<Plus size={13} />} onClick={() => setCreating(true)} disabled={!projectId}>
                {t('New')}
              </Button>
            )}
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
                      <span className="grid size-7 shrink-0 place-items-center rounded-lg border border-line bg-panel text-ink"><FeatureIcon value={f.emoji} size={15} /></span>
                      <Marquee className="min-w-0 font-medium text-ink" delay={300} hoverTarget=".design-row">{f.name}</Marquee>
                    </div>
                  )
                },
                {
                  // Its branch: fuchsia once it's being built, like in the sidebar
                  id: 'branch', label: t('Branch'), icon: <GitBranch />, filter: 'options', value: (f) => f.branch ?? '',
                  render: (f) => {
                    const w = branchOf(f)
                    return f.branch ? (
                      <span className="flex min-w-0 items-center gap-1.5">
                        <GitBranch size={12} className="shrink-0" style={{ color: w?.color ?? undefined }} />
                        <Marquee className="min-w-0 font-mono text-[12px] text-dim" delay={300} hoverTarget=".design-row">{f.branch}</Marquee>
                      </span>
                    ) : (
                      <span className="text-mute">—</span>
                    )
                  }
                },
                { id: 'kind', label: t('Type'), icon: <CircleDot />, filter: 'options', value: (f) => kindLabel(f.kind), render: (f) => <span className="text-dim">{kindLabel(f.kind)}</span> },
                {
                  id: 'created', label: t('Created'), icon: <CalendarDays />, filter: 'options', value: (f) => f.createdAt, filterValue: (f) => period(f.createdAt),
                  render: (f) => <span className="text-dim">{new Date(f.createdAt).toLocaleDateString()}</span>
                },
                {
                  id: 'status', label: t('Status'), icon: <CircleDot />, filter: 'options', value: (f) => t(statusOf(f.status).label),
                  render: (f) => <Badge tone={statusOf(f.status).tone}>{t(statusOf(f.status).label)}</Badge>
                },
                {
                  id: 'actions', label: '', width: 52, stopRowClick: true,
                  render: (f) => (
                    <DropdownMenu
                      align="end"
                      width={180}
                      items={[
                        { label: t('Edit'), icon: <Pencil size={14} />, onSelect: () => setEditing(f) },
                        { label: t('Delete'), icon: <Trash2 size={14} />, danger: true, divider: true, onSelect: () => setToDelete(f) }
                      ]}
                      trigger={({ triggerProps }) => (
                        <button
                          {...triggerProps}
                          aria-label={t('Feature actions')}
                          className="grid size-7 place-items-center rounded-md text-mute hover:bg-white/[.06] hover:text-ink aria-expanded:bg-white/[.06]"
                        >
                          <MoreHorizontal size={14} />
                        </button>
                      )}
                    />
                  )
                }
              ]}
            />
          )}
        </div>
      </div>
      {creating && projectId && <NewFeatureDialog projectId={projectId} onClose={() => setCreating(false)} />}
      {editing && <NewFeatureDialog projectId={editing.projectId} feature={editing} onClose={() => setEditing(null)} />}
      {toDelete && <DeleteFeature f={toDelete} onClose={() => setToDelete(null)} onDeleted={() => setItems((x) => x?.filter((y) => y.id !== toDelete.id) ?? null)} />}
    </>
  )
}

/** "+ New": the same fields as the list – emoji, name, type, status – then the feature's board opens. */
export function NewFeatureDialog({ projectId, onClose, feature }: { projectId: string; onClose: () => void; feature?: DesignFeature }) {
  // With a feature: its details, edited in place
  const [emoji, setEmoji] = useState(feature?.emoji || '✨')
  const [name, setName] = useState(feature?.name ?? '')
  const [kind, setKind] = useState<DesignKind>(feature?.kind ?? 'feature')
  const [status, setStatus] = useState<DesignStatus>(feature?.status ?? 'dev')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const nameRef = useRef<HTMLInputElement>(null)
  const save = async () => {
    if (!name.trim()) return
    setBusy(true)
    setError(null)
    try {
      if (feature) {
        await window.cm.designer.update(feature.id, { name: name.trim(), emoji: emoji.trim(), kind, status })
        return onClose()
      }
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
      title={feature ? t('Edit feature') : t('New feature')}
      initialFocus={nameRef}
      footer={
        <>
          <Button variant="secondary" size="sm" onClick={onClose}>
            {t('Cancel')}
          </Button>
          <Button size="sm" loading={busy} disabled={!name.trim()} onClick={() => void save()}>
            {feature ? t('Save') : t('Create')}
          </Button>
        </>
      }
    >
      <div className="flex flex-col gap-3">
        <div className="flex gap-2">
          <FeatureIconPicker value={emoji} onChange={setEmoji} />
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

/** Deleting a feature: two answers, the feature alone or with its branches (they stay unless the user picks that). */
function DeleteFeature({ f, onClose, onDeleted }: { f: DesignFeature; onClose: () => void; onDeleted: () => void }) {
  const [busy, setBusy] = useState<'only' | 'all' | null>(null)
  const workspaces = useStore((s) => s.workspaces)
  const branches = [f.devWorkspaceId, f.branchWorkspaceId].map((id) => workspaces.find((w) => w.id === id)).filter((w) => !!w)
  const [error, setError] = useState<string | null>(null)
  const go = async (all: boolean) => {
    setBusy(all ? 'all' : 'only')
    setError(null)
    try {
      await window.cm.designer.remove(f.id, { designerBranch: all, devBranch: all })
      onDeleted()
      onClose()
    } catch (e) {
      setError(String((e as Error).message).replace(/^Error invoking remote method '[^']+': (Error: )?/, ''))
      setBusy(null)
    }
  }
  return (
    <Dialog
      open
      onOpenChange={(o) => !o && onClose()}
      size="sm"
      title={t('Delete feature "{name}"?', { name: f.name })}
      footer={
        <>
          <Button size="sm" variant="secondary" onClick={onClose}>
            {t('Cancel')}
          </Button>
          <Button size="sm" variant="secondary" loading={busy === 'only'} disabled={!!busy} onClick={() => void go(false)}>
            {t('Feature only')}
          </Button>
          <Button size="sm" variant="destructive" loading={busy === 'all'} disabled={!!busy} onClick={() => void go(true)}>
            {t('Feature and branches')}
          </Button>
        </>
      }
    >
      {/* The branches "Feature and branches" deletes */}
      {branches.length > 0 && (
        <div className="flex flex-wrap gap-1.5">
          {branches.map((w) => (
            <Badge key={w.id} icon={<GitBranch size={12} style={{ color: w.color ?? undefined }} />}>
              <span className="font-mono">{w.branch}</span>
            </Badge>
          ))}
        </div>
      )}
      {error && <div className="selectable mt-2 rounded-lg bg-bad/10 px-3 py-2 text-[12px] text-bad">{error}</div>}
    </Dialog>
  )
}
