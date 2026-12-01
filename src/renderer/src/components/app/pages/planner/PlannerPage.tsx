import { useEffect, useRef, useState } from 'react'
import { ArrowLeft, CalendarDays, Check, CircleDot, History, ListChecks, MessageSquareText, MoreHorizontal, Plus, Send, Shapes, Sparkles, Trash2 } from 'lucide-react'
import type { BriefComment, BriefVersion, Plan } from '@shared/planner'
import { actions } from '@/lib/store'
import { t } from '@/lib/i18n'
import { Badge } from '../../../affect/badge'
import { Button } from '../../../affect/button'
import { AlertDialog, Dialog } from '../../../affect/dialog'
import { DropdownMenu } from '../../../affect/dropdown-menu'
import { EmptyState } from '../../../affect/empty-state'
import { GradientFloor } from '../../../affect/gradient-floor'
import { InlineDiff } from '../../../affect/inline-diff'
import { ListTable, period } from '../../../affect/list-table'
import { TextArea } from '../../../affect/text-area'
import { TextField } from '../../../affect/text-field'
import { Tooltip } from '../../../affect/tooltip'
import { PageHeader } from '../../PageHeader'
import { ProjectPicker, usePickedProject } from '../../ProjectPicker'
import { Marquee } from '../../Marquee'
import { FeatureIcon, FeatureIconPicker } from '../designer/FeatureIcon'
import { BriefEditor, type BriefEditorHandle } from './BriefEditor'
import { Chat } from '../../Center'

const clean = (e: unknown) => String((e as Error).message).replace(/^Error invoking remote method '[^']+': (Error: )?/, '')
const STATUS = {
  draft: { label: 'Draft', tone: 'neutral' },
  review: { label: 'In review', tone: 'info' },
  confirmed: { label: 'Confirmed', tone: 'success' }
} as const

/** Plan mode's center: the list of plans, or one plan's Project Brief. A glowing floor says this is another mode. */
export function PlannerPage({ planId, leftCollapsed, onExpandLeft }: { planId: string | null; leftCollapsed: boolean; onExpandLeft: () => void }) {
  return (
    <div className="relative isolate flex min-h-0 flex-1 flex-col">
      <div className="pointer-events-none absolute inset-x-0 bottom-0 -z-10 h-[40%]">
        <GradientFloor className="cm-floor h-full" />
      </div>
      {planId ? <PlanBrief id={planId} leftCollapsed={leftCollapsed} onExpandLeft={onExpandLeft} /> : <PlanList leftCollapsed={leftCollapsed} onExpandLeft={onExpandLeft} />}
    </div>
  )
}

function PlanList({ leftCollapsed, onExpandLeft }: { leftCollapsed: boolean; onExpandLeft: () => void }) {
  const [projectId, setProjectId] = usePickedProject()
  const [items, setItems] = useState<Plan[] | null>(null)
  const [creating, setCreating] = useState(false)
  const [toDelete, setToDelete] = useState<Plan | null>(null)
  useEffect(() => {
    if (!projectId) return
    let live = true
    const load = () => void window.cm.planner.list(projectId).then((x) => live && setItems(x), () => live && setItems([]))
    load()
    const off = window.cm.onEvent((e) => e.type === 'planner' && load())
    return () => {
      live = false
      off()
    }
  }, [projectId])

  return (
    <>
      <PageHeader leftCollapsed={leftCollapsed} onExpandLeft={onExpandLeft}>
        <ListChecks size={14} className="text-accent" />
        <span className="font-medium text-ink">{t('Plan')}</span>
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
            <EmptyState
              icon={<Sparkles size={18} />}
              title={t('No plans yet')}
              text={t('Describe what you want to build: the planner writes the brief, then schedules the features and hands them to Work mode.')}
              action={
                <Button size="sm" iconRight={<Plus size={13} />} onClick={() => setCreating(true)} disabled={!projectId}>
                  {t('New')}
                </Button>
              }
            />
          ) : (
            <ListTable<Plan>
              rows={items ?? []}
              rowKey={(p) => p.id}
              onRowClick={(p) => actions.openPlanner(p.id)}
              rowClassName="plan-row"
              columns={[
                {
                  id: 'name', label: t('Name'), icon: <Shapes />, width: '50%', filter: 'text', value: (p) => p.name,
                  render: (p) => (
                    <div className="flex items-center gap-2.5 py-1">
                      <span className="grid size-7 shrink-0 place-items-center rounded-lg border border-line bg-panel text-ink"><FeatureIcon value={p.emoji} size={15} /></span>
                      <Marquee className="min-w-0 font-medium text-ink" delay={300} hoverTarget=".plan-row">{p.name}</Marquee>
                    </div>
                  )
                },
                {
                  id: 'brief', label: t('Brief'), icon: <CircleDot />, filter: 'options', value: (p) => t(STATUS[p.brief.status].label),
                  render: (p) => <Badge tone={STATUS[p.brief.status].tone}>{t(STATUS[p.brief.status].label)}</Badge>
                },
                {
                  id: 'version', label: t('Version'), icon: <History />, value: (p) => p.brief.version,
                  render: (p) => <span className="text-dim">{p.brief.version ? `v${p.brief.version}` : '—'}</span>
                },
                {
                  id: 'created', label: t('Created'), icon: <CalendarDays />, filter: 'options', value: (p) => p.createdAt, filterValue: (p) => period(p.createdAt),
                  render: (p) => <span className="text-dim">{new Date(p.createdAt).toLocaleDateString()}</span>
                },
                {
                  id: 'actions', label: '', width: 52, stopRowClick: true,
                  render: (p) => (
                    <DropdownMenu
                      align="end"
                      width={180}
                      items={[{ label: t('Delete'), icon: <Trash2 size={14} />, danger: true, onSelect: () => setToDelete(p) }]}
                      trigger={({ triggerProps }) => (
                        <button
                          {...triggerProps}
                          aria-label={t('Plan actions')}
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
      {creating && projectId && <NewPlanDialog projectId={projectId} onClose={() => setCreating(false)} />}
      {toDelete && (
        <AlertDialog
          open
          onOpenChange={(o) => !o && setToDelete(null)}
          title={t('Delete "{name}"?', { name: toDelete.name })}
          description={t('The brief, its versions and the planner chat are deleted.')}
          confirmLabel={t('Delete')}
          danger
          onConfirm={async () => {
            await window.cm.planner.remove(toDelete.id)
            setItems((x) => x?.filter((y) => y.id !== toDelete.id) ?? null)
            setToDelete(null)
          }}
        />
      )}
    </>
  )
}

function NewPlanDialog({ projectId, onClose }: { projectId: string; onClose: () => void }) {
  const [emoji, setEmoji] = useState('🗺️')
  const [name, setName] = useState('')
  const [idea, setIdea] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const nameRef = useRef<HTMLInputElement>(null)
  const create = async () => {
    if (!name.trim()) return
    setBusy(true)
    setError(null)
    try {
      const p = await window.cm.planner.create({ projectId, name, emoji: emoji.trim(), idea })
      onClose()
      actions.openPlanner(p.id)
    } catch (e) {
      setError(clean(e))
      setBusy(false)
    }
  }
  return (
    <Dialog
      open
      onOpenChange={(o) => !o && onClose()}
      size="md"
      title={t('New plan')}
      initialFocus={nameRef}
      footer={
        <>
          <Button variant="secondary" size="sm" onClick={onClose}>
            {t('Cancel')}
          </Button>
          <Button size="sm" loading={busy} disabled={!name.trim()} onClick={() => void create()}>
            {t('Create')}
          </Button>
        </>
      }
    >
      <div className="flex flex-col gap-3">
        <div className="flex gap-2">
          <FeatureIconPicker value={emoji} onChange={setEmoji} />
          <TextField ref={nameRef} className="flex-1" label={t('Name')} value={name} onChange={(e) => setName(e.target.value)} placeholder={t('e.g. CRM')} />
        </div>
        <TextArea label={t('What you have in mind')} value={idea} onChange={(e) => setIdea(e.target.value)} minRows={4} maxRows={10} />
        {error && <div className="rounded-lg bg-bad/10 px-3 py-2 text-[12px] text-bad">{error}</div>}
      </div>
    </Dialog>
  )
}

/** Step 1: the Project Brief, written with the planner, reviewed, confirmed as a version. */
function PlanBrief({ id, leftCollapsed, onExpandLeft }: { id: string; leftCollapsed: boolean; onExpandLeft: () => void }) {
  const [plan, setPlan] = useState<Plan | null>(null)
  const [comments, setComments] = useState<BriefComment[]>([])
  const [versions, setVersions] = useState<BriefVersion[]>([])
  const [shown, setShown] = useState<BriefVersion | null>(null)
  const [busy, setBusy] = useState<'review' | 'confirm' | null>(null)
  const [error, setError] = useState<string | null>(null)
  const editor = useRef<BriefEditorHandle>(null)

  useEffect(() => {
    let live = true
    const load = () => {
      void window.cm.planner.get(id).then((p) => live && setPlan(p), () => live && actions.openPlanner(null))
      void window.cm.planner.comments(id).then((c) => live && setComments(c))
      void window.cm.planner.versions(id).then((v) => live && setVersions(v))
    }
    load()
    const off = window.cm.onEvent((e) => e.type === 'planner' && e.planId === id && load())
    return () => {
      live = false
      off()
    }
  }, [id])
  // The planner's chat, on the right
  useEffect(() => {
    if (plan?.workspaceId) void actions.selectWorkspace(plan.workspaceId, true)
  }, [plan?.workspaceId])

  if (!plan) return null
  const open = comments.filter((c) => !c.resolved && c.author === 'ai')
  const reviewing = plan.brief.status === 'review'
  const empty = !plan.brief.content.trim()
  const why = empty ? t('The brief is empty') : reviewing ? t('The review is still running') : open.length ? t('Resolve the reviewer\'s comments first') : null
  const run = async (k: 'review' | 'confirm') => {
    setBusy(k)
    setError(null)
    try {
      setPlan(await (k === 'review' ? window.cm.planner.review(id) : window.cm.planner.confirm(id)))
    } catch (e) {
      setError(t(clean(e)))
    } finally {
      setBusy(null)
    }
  }

  return (
    <>
      <PageHeader leftCollapsed={leftCollapsed} onExpandLeft={onExpandLeft}>
        <button onClick={() => actions.openPlanner(null)} aria-label={t('All plans')} className="grid size-6 place-items-center rounded-md text-mute hover:bg-white/[.06] hover:text-ink">
          <ArrowLeft size={14} />
        </button>
        <span className="grid size-6 shrink-0 place-items-center rounded-md border border-line bg-panel text-ink"><FeatureIcon value={plan.emoji} size={13} /></span>
        <Marquee className="min-w-0 font-medium text-ink" delay={300}>{plan.name}</Marquee>
        <span className="text-mute">·</span>
        <span className="shrink-0 text-dim">{t('Project Brief')}</span>
        <Badge tone={STATUS[plan.brief.status].tone}>{t(STATUS[plan.brief.status].label)}</Badge>
        <div className="flex-1" />
        {versions.length > 0 && (
          <DropdownMenu
            align="end"
            width={200}
            items={versions.map((v) => ({ label: `v${v.version} · ${new Date(v.at).toLocaleString()}`, icon: <History size={14} />, onSelect: () => setShown(v) }))}
            trigger={({ triggerProps }) => (
              <Button {...triggerProps} size="sm" variant="ghost" iconRight={<History size={13} />}>
                {`v${plan.brief.version}`}
              </Button>
            )}
          />
        )}
        <Button size="sm" variant="secondary" iconRight={<Send size={13} />} loading={busy === 'review' || reviewing} disabled={empty || reviewing} onClick={() => void run('review')}>
          {reviewing ? t('In review') : t('Send for review')}
        </Button>
        <Tooltip content={why ?? t('Close the brief as a new version')}>
          <span>
            <Button size="sm" iconRight={<Check size={13} />} loading={busy === 'confirm'} disabled={!!why || plan.brief.status === 'confirmed'} onClick={() => void run('confirm')}>
              {t('Confirm brief')}
            </Button>
          </span>
        </Tooltip>
      </PageHeader>
      {error && <div className="mx-6 mt-3 rounded-lg bg-bad/10 px-3 py-2 text-[12px] text-bad">{error}</div>}
      <div className="flex min-h-0 flex-1 gap-4 overflow-hidden px-6 py-4">
        <div className="selectable min-w-0 flex-1 overflow-y-auto">
          {empty && !reviewing ? (
            <div className="mb-3 text-[12.5px] text-dim">{t('The planner is writing the first draft: it shows here as soon as it is ready.')}</div>
          ) : null}
          <BriefEditor
            ref={editor}
            content={plan.brief.content}
            editable={!reviewing}
            onChange={(md) => void window.cm.planner.saveBrief(id, md).then(setPlan)}
          />
        </div>
        {comments.length > 0 && (
          <aside className="flex w-[320px] shrink-0 flex-col gap-3 overflow-y-auto pb-4">
            <div className="flex items-center gap-1.5 text-[12px] text-dim">
              <MessageSquareText size={13} />
              {open.length ? t('{n} comments to resolve', { n: open.length }) : t('All comments resolved')}
            </div>
            {comments.filter((c) => !c.resolved).map((c) => (
              <CommentCard key={c.id} c={c} onFocus={() => editor.current?.focusQuote(c.quote)} />
            ))}
          </aside>
        )}
      </div>
      {shown && (
        <Dialog open onOpenChange={(o) => !o && setShown(null)} title={t('Brief · version {n}', { n: shown.version })} size="lg">
          <div className="selectable max-h-[70vh] overflow-y-auto">
            <BriefEditor content={shown.content} editable={false} onChange={() => {}} />
          </div>
        </Dialog>
      )}
    </>
  )
}

/** One reviewer comment: the passage, what to fix, and the rewrite as a diff to accept or reject. */
function CommentCard({ c, onFocus }: { c: BriefComment; onFocus: () => void }) {
  return (
    <div className="flex flex-col gap-2 rounded-xl border border-line bg-panel p-3">
      {c.quote && (
        <button onClick={onFocus} className="line-clamp-3 border-l-2 border-line-strong pl-2 text-left text-[12px] text-dim hover:text-ink">
          {c.quote}
        </button>
      )}
      <div className="selectable whitespace-pre-wrap text-[13px] leading-relaxed text-ink">{c.text}</div>
      {c.suggestion != null && c.quote ? (
        <InlineDiff label={t('Suggested by the reviewer')} original={c.quote} suggested={c.suggestion} onDone={(text) => void window.cm.planner.applyComment(c.id, text)} />
      ) : null}
      <div className="flex justify-end">
        <Button size="sm" variant="secondary" iconRight={<Check size={13} />} onClick={() => void window.cm.planner.resolveComment(c.id, true)}>
          {t('Resolve')}
        </Button>
      </div>
    </div>
  )
}

/** The right side in Plan mode: the planner's chat (the brief, its review, questions). */
export function PlannerChat({ planId }: { planId: string }) {
  const [wsId, setWsId] = useState<string | null>(null)
  useEffect(() => void window.cm.planner.get(planId).then((p) => setWsId(p.workspaceId), () => setWsId(null)), [planId])
  if (!wsId) return null
  return (
    <div className="flex min-h-0 w-full flex-1 flex-col border-l border-line bg-panel">
      <Chat wsId={wsId} designer={{ heading: t('Talk to the planner'), controls: null, mode: 'plan' }} />
    </div>
  )
}
