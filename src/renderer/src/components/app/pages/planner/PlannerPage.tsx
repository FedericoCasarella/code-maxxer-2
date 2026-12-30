import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from 'react'
import { createPortal } from 'react-dom'
import Markdown from 'react-markdown'
import remarkGfm from 'remark-gfm'
import { Play, Rocket, ArrowLeft, ArrowUp, LocateFixed, Mic, CalendarDays, CircleCheck, ChevronDown, RotateCcw, FileCheck, GanttChart, LoaderCircle, Check, CircleDot, History, FileText, GitBranch, ListChecks, MessageSquareText, MoreHorizontal, Plus, Shapes, Sparkles, Trash2, X } from 'lucide-react'
import type { BriefChange, BriefComment, BriefVersion, Execution, Gantt, Plan } from '@shared/planner'
import { ExecutionView } from './ExecutionView'
import { GanttView, type GanttScale } from './GanttView'
import { SegmentedControl } from '../../../affect/segmented-control'

const trailLabels = () => ({ done: t('Confirmed'), pending: t('Draft'), running: t('In review'), empty: t('No versions yet') })
import { actions, useStore } from '@/lib/store'
import { t } from '@/lib/i18n'
import { Badge } from '../../../affect/badge'
import { Button } from '../../../affect/button'
import { AlertDialog } from '../../../affect/dialog'
import { DropdownMenu } from '../../../affect/dropdown-menu'
import { EmptyState } from '../../../affect/empty-state'
import { AgentTrail, type TrailStep } from '../../../affect/agent-trail'
import { TextArea } from '../../../affect/text-area'
import { Checkbox } from '../../../affect/checkbox'
import { ResizableHandle, ResizablePanel, ResizablePanelGroup } from '../../../affect/resizable'
import { Card, CardContent, CardFooter } from '../../../affect/card'
import { ListTable, period } from '../../../affect/list-table'
import { Tooltip } from '../../../affect/tooltip'
import { IconButton } from '../../../affect/icon-button'
import { Kbd } from '../../../affect/kbd'
import { PageHeader } from '../../PageHeader'
import { PaneToggle } from '../../PaneToggle'
import { ProjectPicker, usePickedProject } from '../../ProjectPicker'
import { Marquee } from '../../Marquee'
import { FeatureIcon } from '../designer/FeatureIcon'
import { BriefEditor, type BriefEditorHandle } from './BriefEditor'
import { ReplyEditor } from './ReplyEditor'
import { Chat } from '../../Center'
import { DictationBar, DictationText, useDictation } from '../../Dictation'

/** Is a comment's passage still in the brief (as markdown or as the plain text it shows) */
const plain = (x: string) => x.replace(/[*_`]/g, '').replace(/\s+/g, ' ')
const quoteIn = (md: string, quote: string) => md.includes(quote) || plain(md).includes(plain(quote).trim())
/** Where a comment's passage sits in the brief (its plain text), or after the end when it is gone */
const quoteAt = (md: string, quote: string) => {
  const i = plain(md).indexOf(plain(quote).trim())
  return i < 0 ? Number.MAX_SAFE_INTEGER : i
}
const clean = (e: unknown) => String((e as Error).message).replace(/^Error invoking remote method '[^']+': (Error: )?/, '')
const STATUS = {
  draft: { label: 'Draft', tone: 'neutral' },
  review: { label: 'In review', tone: 'info' },
  confirmed: { label: 'Confirmed', tone: 'success' }
} as const

const SPLIT_KEY = 'cm2.planner.split'
const readSplit = () => {
  try {
    const v = Number(localStorage.getItem(SPLIT_KEY))
    return v >= 18 && v <= 55 ? v : 28
  } catch {
    return 28
  }
}
const COMMENTS_KEY = 'cm2.planner.comments'
const readCommentsSplit = () => {
  try {
    const v = Number(localStorage.getItem(COMMENTS_KEY))
    return v >= 18 && v <= 55 ? v : 30
  } catch {
    return 30
  }
}
const saveCommentsSplit = (v: number) => {
  try {
    localStorage.setItem(COMMENTS_KEY, String(Math.round(v)))
  } catch { /* ignore */ }
}
const saveSplit = (v: number | undefined) => {
  try {
    if (v) localStorage.setItem(SPLIT_KEY, String(Math.round(v)))
  } catch { /* ignore */ }
}

/** Plan mode's center: the list of plans, or one plan's Project Brief with the planner's chat beside it (its own split, as in Design mode). */
export function PlannerPage({ planId, leftCollapsed, onExpandLeft }: { planId: string | null; leftCollapsed: boolean; onExpandLeft: () => void }) {
  const [split] = useState(readSplit)
  // A feature's agent waiting for the user (a secret): its branch chat takes the right side while it asks
  const [execChat, setExecChat] = useState<string | null>(null)
  // The planner's chat beside the brief: folded and unfolded from the plan's header, remembered
  const [chatOpen, setChatOpen] = useState(() => localStorage.getItem('cm2.planner.chat') !== '0')
  const toggleChat = () =>
    setChatOpen((o) => {
      try {
        localStorage.setItem('cm2.planner.chat', o ? '0' : '1')
      } catch { /* ignore */ }
      return !o
    })
  if (!planId)
    return (
      <div className="relative isolate flex min-h-0 flex-1 flex-col">
        <PlanList leftCollapsed={leftCollapsed} onExpandLeft={onExpandLeft} />
      </div>
    )
  return (
    <ResizablePanelGroup direction="horizontal" className="min-h-0 flex-1" onLayout={(sz) => sz[1] && saveSplit(sz[1])}>
      <ResizablePanel id="plan" defaultSize={chatOpen ? 100 - split : 100} minSize={45} className="flex">
        <div className="flex min-h-0 min-w-0 flex-1 flex-col">
          <PlanBrief id={planId} leftCollapsed={leftCollapsed} onExpandLeft={onExpandLeft} chatOpen={chatOpen} onToggleChat={toggleChat} onExecChat={setExecChat} />
        </div>
      </ResizablePanel>
      {chatOpen && (
        <>
          <ResizableHandle withHandle />
          <ResizablePanel id="chat" defaultSize={split} minSize={18} maxSize={55} className="flex">
            <PlannerChat planId={planId} branch={execChat} />
          </ResizablePanel>
        </>
      )}
    </ResizablePanelGroup>
  )
}

function PlanList({ leftCollapsed, onExpandLeft }: { leftCollapsed: boolean; onExpandLeft: () => void }) {
  const [projectId, setProjectId] = usePickedProject()
  const [items, setItems] = useState<Plan[] | null>(null)
  const [creating, setCreating] = useState(false)
  const [error, setError] = useState<string | null>(null)
  // A new plan opens empty: the agent starts only when the user writes in its chat
  const create = async () => {
    if (!projectId) return
    setCreating(true)
    setError(null)
    try {
      actions.openPlanner((await window.cm.planner.create({ projectId })).id)
    } catch (e) {
      setError(t(clean(e)))
      setCreating(false)
    }
  }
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
              <Button size="sm" iconRight={<Plus size={13} />} loading={creating} onClick={() => void create()} disabled={!projectId}>
                {t('New')}
              </Button>
            )}
          </div>
          {error && <div className="mb-3 rounded-lg bg-bad/10 px-3 py-2 text-[12px] text-bad">{error}</div>}
          {items && items.length === 0 ? (
            <EmptyState
              icon={<Sparkles size={18} />}
              title={t('No plans yet')}
              text={t('Describe what you want to build: the planner writes the brief, then schedules the features and hands them to Work mode.')}
              action={
                <Button size="sm" iconRight={<Plus size={13} />} loading={creating} onClick={() => void create()} disabled={!projectId}>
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
                      <Marquee className="min-w-0 font-medium text-ink" delay={300} hoverTarget=".plan-row">{t(p.name)}</Marquee>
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
                  id: 'branch', label: t('Branch'), icon: <GitBranch />, value: (p) => p.branch ?? '', stopRowClick: true,
                  render: (p) =>
                    !p.branch ? <span className="text-dim">—</span>
                    : p.prUrl ? <a href={p.prUrl} target="_blank" rel="noreferrer" className="block min-w-0 font-mono text-[12px] text-dim hover:text-ink"><Marquee delay={300} hoverTarget=".plan-row">{p.branch}</Marquee></a>
                    : <Marquee className="min-w-0 font-mono text-[12px] text-dim" delay={300} hoverTarget=".plan-row">{p.branch}</Marquee>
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

/** Step 1: the Project Brief, written with the planner, reviewed, confirmed as a version. */
function PlanBrief({ id, leftCollapsed, onExpandLeft, chatOpen, onToggleChat, onExecChat }: { id: string; leftCollapsed: boolean; onExpandLeft: () => void; chatOpen: boolean; onToggleChat: () => void; onExecChat: (wsId: string | null) => void }) {
  const [plan, setPlan] = useState<Plan | null>(null)
  const [comments, setComments] = useState<BriefComment[]>([])
  const [versions, setVersions] = useState<BriefVersion[]>([])
  // The comments show only when asked for, in a floating panel; a passage selected to comment on opens it with a draft,
  // a highlighted passage clicked opens it on its comment. The panel can also show the history of the reviews
  const [side, setSide] = useState<'comments' | 'history' | null>(null)
  const showComments = side === 'comments'
  const toggleComments = () => setSide((cur) => (cur === 'comments' ? null : 'comments'))
  const openComments = () => setSide('comments')
  // A comment's dot clicked in the brief: its thread opens beside it
  const [pop, setPop] = useState<{ id: string; rect: DOMRect } | null>(null)
  // The open pin gets the blue ring
  useEffect(() => {
    document.querySelectorAll('.cm-comment-pin.is-open').forEach((x) => x.classList.remove('is-open'))
    if (pop) document.querySelector(`[data-comment-dot="${pop.id}"]`)?.classList.add('is-open')
  }, [pop])
  const [commentsSplit] = useState(readCommentsSplit)
  const [draft, setDraft] = useState<{ quote: string; text: string } | null>(null)
  const [picked, setPicked] = useState<string | null>(null)
  const [pulse, setPulse] = useState<string | null>(null)
  useEffect(() => {
    if (!pulse) return
    const tm = setTimeout(() => setPulse(null), 2000)
    return () => clearTimeout(tm)
  }, [pulse])
  const [busy, setBusy] = useState(false)
  const [ask, setAsk] = useState(false)
  const [removing, setRemoving] = useState(false)
  // Step 2: the Gantt, once the brief is confirmed
  const [gantt, setGantt] = useState<Gantt | null>(null)
  const [tab, setTab] = useState<'brief' | 'gantt' | 'execution' | null>(null)
  // Step 3: the features built on their branches, once every doc is approved
  const [exec, setExec] = useState<Execution | null>(null)
  const [starting, setStarting] = useState(false)
  const [scale, setScale] = useState<GanttScale>('days')
  const [error, setError] = useState<string | null>(null)
  const editor = useRef<BriefEditorHandle>(null)
  // The planner's changes to the brief, in the text until the user accepts or rejects each
  const [changes, setChanges] = useState<BriefChange[]>([])

  useEffect(() => {
    let live = true
    const load = () => {
      void window.cm.planner.get(id).then((p) => live && setPlan(p), () => live && actions.openPlanner(null))
      void window.cm.planner.comments(id).then((c) => live && setComments(c))
      void window.cm.planner.versions(id).then((v) => live && setVersions(v))
      void window.cm.planner.changes(id).then((c) => live && setChanges(c), () => live && setChanges([]))
      void window.cm.planner.gantt(id).then((g) => live && setGantt(g))
      void window.cm.planner.execution(id).then((x) => live && setExec(x), () => {})
    }
    load()
    const off = window.cm.onEvent((e) => e.type === 'planner' && e.planId === id && load())
    return () => {
      live = false
      off()
    }
  }, [id])
  // Opens on the Gantt once there is one; goes there by itself when the planner starts laying it out
  const ganttStatus = gantt?.status
  useEffect(() => {
    if (!ganttStatus) return
    setTab((t0) => (t0 === null ? (ganttStatus === 'none' ? 'brief' : plan?.step === 'execution' ? 'execution' : 'gantt') : ganttStatus === 'building' ? 'gantt' : t0))
  }, [ganttStatus])
  // A chat card asked to show a feature: over to the Gantt
  const focusFeature = useStore((s) => s.focusFeature)
  useEffect(() => {
    if (focusFeature) setTab('gantt')
  }, [focusFeature])
  // The planner's chat, on the right
  useEffect(() => {
    if (plan?.workspaceId) void actions.selectWorkspace(plan.workspaceId, true)
  }, [plan?.workspaceId])

  if (!plan) return null
  const view = tab ?? 'brief'
  const ganttApproved = !!gantt?.features.length && gantt.features.every((f) => f.nodes.length > 0 && f.nodes.every((n) => n.status === 'approved'))
  const reviewing = plan.brief.status === 'review'
  const open = comments.filter((c) => !c.resolved && c.author === 'ai')
  // In the order of the passages they are on: the whole brief first, passages gone from it last
  const where = (c: BriefComment) => (c.quote ? quoteAt(plan.brief.content, c.quote) : -1)
  const unresolved = comments.filter((c) => !c.resolved).sort((a, b) => where(a) - where(b))
  const sorted = [...comments].sort((a, b) => where(a) - where(b))
  const addComment = async () => {
    if (!draft?.text.trim()) return
    setComments(await window.cm.planner.addComment(id, draft.quote, draft.text))
    setDraft(null)
  }
  // The versions as a trail: the confirmed ones, then the one being written; under each, the comments made on it
  const asc = [...versions].reverse()
  const notes = (from: number, to: number) =>
    comments
      .filter((c) => c.at > from && c.at <= to)
      .map((c) => ({ id: c.id, title: c.text.split('\n')[0], state: c.resolved ? ('done' as const) : ('pending' as const), detail: c.author === 'ai' ? t('Reviewer') : t('You') }))
  const trail: TrailStep[] = [
    ...asc.map((v, i) => ({
      id: `v${v.version}`, title: t('Version {n}', { n: v.version }), state: 'done' as const,
      duration: new Date(v.at).toLocaleDateString(), substeps: notes(i ? asc[i - 1].at : 0, v.at)
    })),
    ...(plan.brief.status === 'confirmed'
      ? []
      : [{
          id: 'next', title: t('Version {n}', { n: plan.brief.version + 1 }),
          substeps: notes(asc.length ? asc[asc.length - 1].at : 0, Infinity),
          ...(reviewing ? { state: 'running' as const, status: t('In review') } : { state: 'pending' as const })
        }])
  ]
  const empty = !plan.brief.content.trim()
  const why = empty ? t('The brief is empty') : reviewing ? t('The review is still running') : open.length ? t('Resolve the reviewer\'s comments first') : null
  // Confirming goes through the reviewer: it closes the version itself when there is nothing to fix
  const run = async () => {
    setBusy(true)
    setError(null)
    try {
      setPlan(
        await window.cm.planner.review(
          id,
          t('Review the Project Brief as it is now (I have edited it): leave your comments, then close the review.'),
          t('The brief is confirmed: lay out the plan\'s Gantt now.')
        )
      )
    } catch (e) {
      setError(t(clean(e)))
    } finally {
      setBusy(false)
    }
  }

  return (
    <>
      <PageHeader leftCollapsed={leftCollapsed} onExpandLeft={onExpandLeft}>
        <button onClick={() => actions.openPlanner(null)} aria-label={t('All plans')} className="no-drag grid size-6 place-items-center rounded-md text-mute hover:bg-white/[.06] hover:text-ink">
          <ArrowLeft size={14} />
        </button>
        <span className="grid size-6 shrink-0 place-items-center rounded-md border border-line bg-panel text-ink"><FeatureIcon value={plan.emoji} size={13} /></span>
        <Marquee className="min-w-0 font-medium text-ink" delay={300}>{t(plan.name)}</Marquee>
        <Badge tone={STATUS[plan.brief.status].tone}>{t(STATUS[plan.brief.status].label)}</Badge>
        <div className="flex-1" />
        {/* The plan's actions, in one menu */}
        <DropdownMenu
          align="end"
          width={200}
          items={[{ label: t('Delete plan'), icon: <Trash2 size={14} />, danger: true, onSelect: () => setRemoving(true) }]}
          trigger={({ triggerProps }) => (
            <button {...triggerProps} aria-label={t('Plan actions')} className="no-drag grid size-7 place-items-center rounded-md text-mute hover:bg-white/[.06] hover:text-ink aria-expanded:bg-white/[.06]">
              <MoreHorizontal size={15} />
            </button>
          )}
        />
        <PaneToggle side="right" onClick={onToggleChat} label={chatOpen ? t('Hide panel') : t('Show panel')} />
      </PageHeader>
      {/* The plan's steps, on their own line; the Gantt's time scale beside them */}
      <div className="flex h-11 shrink-0 items-center gap-3 border-b border-line px-4">
        <SegmentedControl
          size="sm"
          kind="tabs"
          value={view}
          onChange={setTab}
          options={[
            { value: 'brief', label: t('Project Brief'), icon: <FileText size={13} /> },
            { value: 'gantt', label: t('Gantt'), icon: <GanttChart size={13} />, disabled: !gantt || (gantt.status === 'none' && plan.brief.status !== 'confirmed') },
            { value: 'execution', label: t('Execution'), icon: <Rocket size={13} />, disabled: !(exec && exec.status !== 'none') && !ganttApproved }
          ]}
        />
        <div className="flex-1" />
        {/* Not started yet; or run, and some features' docs changed since: starting again revises only those */}
        {view === 'execution' && (exec?.status === 'none' || (exec?.status === 'done' && exec.stale.length > 0 && ganttApproved)) && (
          <Button
            size="sm"
            loading={starting}
            iconRight={<Play size={14} />}
            onClick={async () => {
              setStarting(true)
              setError(null)
              try {
                setExec(await window.cm.planner.startExecution(id))
              } catch (e) {
                setError(t(String((e as Error).message).replace(/^Error invoking remote method '[^']+': (Error: )?/, '')))
              } finally {
                setStarting(false)
              }
            }}
          >
            {t('Start execution')}
          </Button>
        )}
        {(view === 'gantt' || view === 'execution') && (
          <SegmentedControl
            size="sm"
            value={scale}
            onChange={setScale}
            aria-label={t('Time scale')}
            options={[
              { value: 'hours', label: t('Hours') },
              { value: 'days', label: t('Days') },
              { value: 'weeks', label: t('Weeks') },
              { value: 'months', label: t('Months') }
            ]}
          />
        )}
      </div>
      {removing && (
        <AlertDialog
          open
          onOpenChange={(o) => !o && setRemoving(false)}
          title={t('Delete "{name}"?', { name: t(plan.name) })}
          description={t('The brief, its versions and the planner chat are deleted.')}
          confirmLabel={t('Delete')}
          danger
          onConfirm={async () => {
            await window.cm.planner.remove(id)
            actions.openPlanner(null)
          }}
        />
      )}
      {ask && (
        <AlertDialog
          open
          onOpenChange={(o) => !o && setAsk(false)}
          title={t('Review the brief?')}
          description={t('The reviewer reads the brief as it is now and checks it against the codebase. If it finds something missing, unclear or wrong, it leaves comments with suggested rewrites: you resolve them, then send it for review again. If there is nothing to fix, the brief is confirmed as version {n}.', { n: plan.brief.version + 1 })}
          confirmLabel={t('Review brief')}
          onConfirm={async () => {
            setAsk(false)
            await run()
          }}
        />
      )}
      {view === 'execution' && gantt && exec ? (
        <>
          {error && <div className="mx-6 mt-3 rounded-lg bg-bad/10 px-3 py-2 text-[12px] text-bad">{error}</div>}
          <ExecutionView planId={id} gantt={gantt} exec={exec} scale={scale} onChat={onExecChat} />
        </>
      ) : view === 'gantt' && gantt ? (
        <GanttView planId={id} gantt={gantt} scale={scale} />
      ) : (
      <>
      {error && <div className="mx-6 mt-3 rounded-lg bg-bad/10 px-3 py-2 text-[12px] text-bad">{error}</div>}
      <div className={`relative flex min-h-0 flex-1 ${side === 'history' ? 'cm-brief--side' : ''}`}>
        {/* The brief, and beside it the comments as a docked sidenav the user resizes (its width is remembered) */}
        <ResizablePanelGroup direction="horizontal" className="min-h-0 flex-1" onLayout={(sz) => sz[1] && saveCommentsSplit(sz[1])}>
        <ResizablePanel id="brief" defaultSize={showComments ? 100 - commentsSplit : 100} minSize={40} className="flex min-w-0">
        <div className="selectable flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden">
          <BriefEditor
            ref={editor}
            fill
            float
            content={plan.brief.content}
            editable
            placeholder={empty && plan.brief.version === 0 ? t('The planner is writing the first draft: it shows here as soon as it is ready.') : undefined}
            onChange={(md) => void window.cm.planner.saveBrief(id, md).then(setPlan)}
            onComment={(quote) => {
              setDraft({ quote, text: '' })
              openComments()
            }}
            actions={
              <>
                <Tooltip content={t('Reviews')}>
                  <span>
                    <IconButton
                      size="sm"
                      variant="ghost"
                      title=""
                      pressed={side === 'history'}
                      label={t('Reviews')}
                      icon={<History size={15} />}
                      onClick={() => setSide((cur) => (cur === 'history' ? null : 'history'))}
                    />
                  </span>
                </Tooltip>
                <Tooltip content={open.length ? t('Comments ({n})', { n: open.length }) : t('Comments')}>
                  <span>
                    <IconButton
                      size="sm"
                      variant="ghost"
                      title=""
                      pressed={showComments}
                      label={open.length ? t('Comments ({n})', { n: open.length }) : t('Comments')}
                      icon={<MessageSquareText size={15} />}
                      onClick={toggleComments}
                    />
                  </span>
                </Tooltip>
                <Tooltip content={reviewing ? t('In review') : why ?? t('Review brief')}>
                  <span>
                    <IconButton
                      size="sm"
                      variant="primary"
                      title=""
                      label={t('Review brief')}
                      icon={busy || reviewing ? <LoaderCircle size={15} className="animate-spin" /> : <FileCheck size={15} />}
                      disabled={busy || reviewing || !!why || plan.brief.status === 'confirmed'}
                      onClick={() => setAsk(true)}
                    />
                  </span>
                </Tooltip>
              </>
            }
            anchors={unresolved.filter((c) => c.quote).map((c) => ({ id: c.id, quote: c.quote }))}
            changes={changes}
            onDecideChange={(cid, accept) => {
              setChanges((l) => l.filter((c) => c.id !== cid))
              void window.cm.planner.decideChange(cid, accept)
            }}
            onDot={(cid, rect) => setPop((cur) => (cur?.id === cid ? null : { id: cid, rect }))}
            onAnchor={(cid) => {
              openComments()
              setPicked(cid)
              setPulse(null)
              // At the top of the column, then its background pulses for 2s so it is found at once
              requestAnimationFrame(() => {
                document.getElementById(`comment-${cid}`)?.scrollIntoView({ block: 'start', behavior: 'smooth' })
                setPulse(cid)
              })
            }}
          />
        </div>
        </ResizablePanel>
        {showComments && <ResizableHandle withHandle />}
        {showComments && (
          <ResizablePanel id="comments" defaultSize={commentsSplit} minSize={18} maxSize={55} className="flex min-w-0">
            <aside className="flex min-w-0 flex-1 flex-col bg-panel">
              <div className="flex h-12 shrink-0 items-center gap-2 pl-4 pr-2">
                <span className="flex-1 text-[13.5px] font-medium text-ink">{t('All comments')}</span>
                <IconButton size="sm" variant="ghost" label={t('Close')} icon={<X size={15} />} onClick={() => setSide(null)} />
              </div>
              <div className="flex min-h-0 flex-1 flex-col gap-3 overflow-y-auto px-3 pb-3">
              {draft && (
                <div className="flex flex-col gap-2 rounded-xl border border-line bg-panel p-3">
                  {draft.quote && <div className="line-clamp-3 border-l-2 border-line-strong pl-2 text-[12px] text-dim">{draft.quote}</div>}
                  <TextArea
                    autoFocus
                    minRows={2}
                    maxRows={8}
                    value={draft.text}
                    onChange={(e) => setDraft({ ...draft, text: e.target.value })}
                    onSubmitShortcut={() => void addComment()}
                  />
                  <div className="flex justify-end gap-2">
                    <Button size="sm" variant="ghost" onClick={() => setDraft(null)}>{t('Cancel')}</Button>
                    <Button size="sm" iconRight={<Check size={13} />} disabled={!draft.text.trim()} onClick={() => void addComment()}>{t('Comment')}</Button>
                  </div>
                </div>
              )}
              {/* Every comment in the order of its passage: the open ones to decide, the closed ones folded where they were */}
              {sorted.length
                ? sorted.map((c) => {
                    const anchored = !c.quote || quoteIn(plan.brief.content, c.quote)
                    return (
                      <Collapse key={c.id}>
                        {c.resolved ? (
                          <ResolvedCard c={c} anchored={anchored} onFocus={() => editor.current?.focusQuote(c.quote)} onLocate={c.quote && anchored ? () => editor.current?.locateQuote(c.quote) : undefined} />
                        ) : (
                          <CommentCard
                            c={c}
                            picked={picked === c.id}
                            pulse={pulse === c.id}
                            anchored={anchored}
                            onFocus={() => {
                              setPicked(c.id)
                              editor.current?.focusQuote(c.quote)
                            }}
                            onLocate={c.quote && anchored ? () => editor.current?.locateQuote(c.quote) : undefined}
                          />
                        )}
                      </Collapse>
                    )
                  })
                : !draft && <div className="text-[12.5px] text-dim">{t('No comments to resolve')}</div>}
              {/* Room under the last comment, so any of them can scroll to the top of the column */}
              {comments.length > 0 && <div aria-hidden className="h-[40vh] shrink-0" />}
              </div>
            </aside>
          </ResizablePanel>
        )}
        </ResizablePanelGroup>
        {side === 'history' && (
        // Over the brief, not docked: the reviews and versions it went through
        <aside className="absolute right-4 top-4 z-30 flex max-h-[calc(100%-96px)] w-[360px] flex-col overflow-hidden rounded-2xl border border-line-strong bg-raised shadow-2xl">
          <div className="flex h-12 shrink-0 items-center gap-2 pl-4 pr-2">
            <span className="flex-1 text-[13.5px] font-medium text-ink">{t('Reviews')}</span>
            <IconButton size="sm" variant="ghost" label={t('Close')} icon={<X size={15} />} onClick={() => setSide(null)} />
          </div>
          <div className="flex min-h-0 flex-1 flex-col gap-3 overflow-y-auto px-3 pb-3">
            <AgentTrail title={t('Reviews')} steps={trail} labels={trailLabels()} />
          </div>
        </aside>
        )}
        {/* A dot's thread, beside the dot */}
        {pop && comments.find((c) => c.id === pop.id) && (
          <DotThread rect={pop.rect} onClose={() => setPop(null)}>
            <CommentCard
              c={comments.find((c) => c.id === pop.id)!}
              picked={false}
              pulse={false}
              anchored
              onFocus={() => editor.current?.focusQuote(comments.find((c) => c.id === pop.id)!.quote)}
            />
          </DotThread>
        )}
      </div>
      </>
      )}
    </>
  )
}

/** Animates its height when what is inside changes (a comment closing folds down, reopening grows back) */
function Collapse({ children }: { children: ReactNode }) {
  const outer = useRef<HTMLDivElement>(null)
  const inner = useRef<HTMLDivElement>(null)
  const last = useRef<number | null>(null)
  useLayoutEffect(() => {
    const o = outer.current
    const i = inner.current
    if (!o || !i) return
    const next = i.offsetHeight
    const prev = last.current
    last.current = next
    if (prev == null || prev === next || matchMedia('(prefers-reduced-motion: reduce)').matches) return
    o.style.height = `${prev}px`
    o.style.overflow = 'hidden'
    void o.offsetHeight
    o.style.transition = 'height 260ms cubic-bezier(0.2, 0, 0, 1)'
    o.style.height = `${next}px`
    const done = () => {
      o.style.height = ''
      o.style.overflow = ''
      o.style.transition = ''
      o.removeEventListener('transitionend', done)
    }
    o.addEventListener('transitionend', done)
  })
  return (
    <div ref={outer} className="shrink-0">
      <div ref={inner}>{children}</div>
    </div>
  )
}

/** What every comment card shows: where it is, the passage and the comment (what to change, never a rewrite) */
function CommentBody({ c, anchored, onFocus }: { c: BriefComment; anchored: boolean; onFocus: () => void }) {
  return (
    <CardContent className="flex flex-col gap-2">
      {c.quote && (
        <button onClick={onFocus} disabled={!anchored} className="line-clamp-3 border-l-2 border-line-strong pl-2 text-left text-[12px] text-dim enabled:hover:text-ink">
          {c.quote}
        </button>
      )}
      <div className="selectable prose-chat text-[13px] leading-relaxed text-ink">
        <Markdown remarkPlugins={[remarkGfm]}>{c.text}</Markdown>
      </div>
    </CardContent>
  )
}

/** A closed comment: folded to its passage with a green check; open, the same card as an open comment, read only */
function ResolvedCard({ c, anchored, onFocus, onLocate }: { c: BriefComment; anchored: boolean; onFocus: () => void; onLocate?: () => void }) {
  const [open, setOpen] = useState(false)
  return (
    <Card className="shrink-0">
      {open ? (
        <CommentBody c={c} anchored={anchored} onFocus={onFocus} />
      ) : (
        <CardContent>
          <button onClick={() => setOpen(true)} aria-expanded={false} className="line-clamp-2 text-left text-[13.5px] font-medium leading-snug text-ink">
            {c.quote || t('On the whole brief')}
          </button>
        </CardContent>
      )}
      <CardFooter className="flex items-center gap-2">
        <CircleCheck size={15} className="shrink-0 text-ok" aria-label={t('Resolved')} />
        {onLocate && (
          <Button size="sm" variant="ghost" iconRight={<LocateFixed size={13} />} onClick={onLocate}>
            {t('Go to passage')}
          </Button>
        )}
        <span className="flex-1" />
        {open && (
          <Button size="sm" variant="ghost" iconRight={<RotateCcw size={13} />} onClick={() => void window.cm.planner.resolveComment(c.id, false)}>
            {t('Reopen')}
          </Button>
        )}
        <IconButton
          size="sm"
          variant="ghost"
          label={open ? t('Show less') : t('Show more')}
          icon={<ChevronDown size={14} className={`transition-transform ${open ? 'rotate-180' : ''}`} />}
          onClick={() => setOpen((v) => !v)}
        />
      </CardFooter>
    </Card>
  )
}

/** One comment (the reviewer's or the user's): the passage, what to change and its thread. A reply stays on the thread, or goes to the planner, who reviews the passage as it is now and answers there. */
function CommentCard({ c, picked, pulse, anchored, onFocus, onLocate }: { c: BriefComment; picked: boolean; pulse: boolean; anchored: boolean; onFocus: () => void; /** In the sidenav: scroll the brief to the passage and highlight it */ onLocate?: () => void }) {
  const [reply, setReply] = useState('')
  const [toPlanner, setToPlanner] = useState(true)
  const [sending, setSending] = useState(false)
  const send = async () => {
    if (!reply.trim() || sending) return
    setSending(true)
    try {
      await window.cm.planner.replyComment(c.id, reply, toPlanner ? t('Answer my reply on this comment.') : null)
      setReply('')
    } finally {
      setSending(false)
    }
  }
  return (
    <Card id={`comment-${c.id}`} selected={picked} className={`shrink-0 scroll-mt-4 ${pulse ? 'cm-comment-flash' : ''}`}>
      <CommentBody c={c} anchored={anchored} onFocus={onFocus} />
      <CardContent className="flex flex-col gap-3 pt-0">
        {/* The thread as chat balloons: the user's on the right in the accent, the reviewer's on the left in gray */}
        {c.replies.map((r, i) => (
          <div key={i} className={`flex flex-col gap-1 ${r.author === 'ai' ? 'items-start' : 'items-end'}`}>
            <span className="px-1 text-[11.5px] text-mute">{r.author === 'ai' ? t('Reviewer') : t('You')}</span>
            <div
              className={`selectable prose-chat max-w-[88%] rounded-2xl px-3.5 py-2 text-[13px] leading-relaxed text-ink [&_p]:my-1 ${
                r.author === 'ai' ? 'rounded-bl-md bg-white/[.06]' : 'rounded-br-md bg-accent/20'
              }`}
            >
              <Markdown remarkPlugins={[remarkGfm]}>{r.text}</Markdown>
            </div>
          </div>
        ))}
        <ReplyBox
          value={reply}
          onChange={setReply}
          toPlanner={toPlanner}
          onToPlanner={setToPlanner}
          sending={sending}
          onSend={() => void send()}
        />
      </CardContent>
      {/* The comment's actions, on the card's tray */}
      <CardFooter className="flex items-center justify-end gap-2">
        {onLocate && (
          <Button size="sm" variant="ghost" iconRight={<LocateFixed size={13} />} onClick={onLocate}>
            {t('Go to passage')}
          </Button>
        )}
        {/* Go to passage on the left, the comment's own actions on the right */}
        <span className="flex-1" />
        <Button size="sm" variant="destructive" iconRight={<Trash2 size={13} />} onClick={() => void window.cm.planner.deleteComment(c.id)}>
          {t('Delete')}
        </Button>
        <Button size="sm" variant="secondary" iconRight={<Check size={13} />} onClick={() => void window.cm.planner.resolveComment(c.id, true)}>
          {t('Close')}
        </Button>
      </CardFooter>
    </Card>
  )
}

/** A comment's reply box, like the composer: the text on top; under it Send to Claude, dictation and send */
function ReplyBox({ value, onChange, toPlanner, onToPlanner, sending, onSend }: {
  value: string
  onChange: (v: string) => void
  toPlanner: boolean
  onToPlanner: (v: boolean) => void
  sending: boolean
  onSend: () => void
}) {
  // Only the field until it is clicked; open while it has the focus, some text or a dictation
  const [focus, setFocus] = useState(false)
  const box = useRef<HTMLDivElement>(null)
  const dict = useDictation((words) => onChange(value && !/\s$/.test(value) ? `${value} ${words}` : value + words))
  const open = focus || !!value.trim() || dict.active
  return (
    <div
      ref={box}
      onFocus={() => setFocus(true)}
      onBlur={(e) => !box.current?.contains(e.relatedTarget as Node) && setFocus(false)}
      className="rounded-xl border border-transparent bg-input transition-colors focus-within:border-ring"
    >
      {dict.active ? (
        <DictationText text={value} partial={dict.partial} phase={dict.phase as never} status={dict.status} />
      ) : (
        // Rich text: "- " and "1. " start lists; up to six lines, then it scrolls
        <div className={`max-h-[148px] overflow-y-auto px-3.5 text-[13.5px] leading-[22px] text-ink transition-[padding] duration-200 ease-[cubic-bezier(0.2,0,0,1)] motion-reduce:transition-none ${open ? 'pt-3 pb-1' : 'py-2.5'}`}>
          <ReplyEditor value={value} onChange={onChange} onSend={onSend} placeholder={t('What do you want to change?')} />
        </div>
      )}
      {/* The controls unfold under the text when it opens, and fold back when it closes */}
      <div
        inert={!open}
        className={`grid transition-[grid-template-rows,opacity] duration-200 ease-[cubic-bezier(0.2,0,0,1)] motion-reduce:transition-none ${open ? 'grid-rows-[1fr] opacity-100' : 'grid-rows-[0fr] opacity-0'}`}
      >
      <div className="overflow-hidden">
      <div className="flex items-center gap-1 px-2.5 pb-2.5 pt-1.5">
        <Checkbox label={t('Send to Claude')} checked={toPlanner} onChange={(e) => onToPlanner(e.target.checked)} />
        <span className="flex-1" />
        {dict.active ? (
          <DictationBar levels={dict.levels} onCancel={dict.cancel} onCommit={dict.commit} />
        ) : (
          <>
            <IconButton size="sm" variant="ghost" label={t('Dictate')} icon={<Mic size={15} />} onClick={dict.start} />
            <Button
              size="sm"
              variant="secondary"
              loading={sending}
              disabled={!value.trim() || sending}
              onClick={onSend}
            >
              {t('Send')}
              <Kbd keys={['mod', 'enter']} style={{ marginLeft: 6 }} />
            </Button>
          </>
        )}
      </div>
      </div>
      </div>
    </div>
  )
}

/** The right side in Plan mode: the planner's chat (the brief, its review, questions). */
function PlannerChat({ planId, branch }: { planId: string; branch: string | null }) {
  const [wsId, setWsId] = useState<string | null>(null)
  useEffect(() => void window.cm.planner.get(planId).then((p) => setWsId(p.workspaceId), () => setWsId(null)), [planId])
  const id = branch ?? wsId
  // The chat shown is the selected one: its messages load, its questions can be answered
  useEffect(() => {
    if (id) void actions.selectWorkspace(id, true)
  }, [id])
  if (!id) return null
  return (
    <div className="flex min-h-0 w-full min-w-0 flex-1 flex-col bg-panel">
      <Chat key={id} wsId={id} designer={{ heading: t('Talk to the planner'), controls: null, mode: 'plan' }} />
    </div>
  )
}

/** A comment's thread opened from its dot: a card beside the dot, closed with Escape or a click outside */
function DotThread({ rect, onClose, children }: { rect: DOMRect; onClose: () => void; children: ReactNode }) {
  const box = useRef<HTMLDivElement>(null)
  useEffect(() => {
    const out = (e: MouseEvent) => !box.current?.contains(e.target as Node) && !(e.target as HTMLElement)?.closest?.('[data-comment-dot]') && onClose()
    const esc = (e: KeyboardEvent) => e.key === 'Escape' && onClose()
    document.addEventListener('mousedown', out)
    document.addEventListener('keydown', esc)
    return () => {
      document.removeEventListener('mousedown', out)
      document.removeEventListener('keydown', esc)
    }
  }, [onClose])
  const W = 380
  const left = Math.max(12, Math.min(rect.right + 12, window.innerWidth - W - 12))
  // Beside the pin, moved up when the card would go past the bottom of the window
  const [top, setTop] = useState(Math.max(12, rect.top - 12))
  useLayoutEffect(() => {
    const h = box.current?.offsetHeight ?? 0
    setTop(Math.max(12, Math.min(rect.top - 12, window.innerHeight - h - 12)))
  })
  return createPortal(
    <div ref={box} className="cm-in fixed z-50 flex max-h-[min(560px,calc(100vh-24px))] flex-col overflow-y-auto rounded-2xl bg-raised shadow-2xl" style={{ left, top, width: W }}>
      {children}
    </div>,
    document.body
  )
}
