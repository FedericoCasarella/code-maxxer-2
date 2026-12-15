import { useEffect, useMemo, useRef, useState } from 'react'
import { useStore } from '@/lib/store'
import { Check, X, ChevronRight, Circle, CircleCheck, CircleDot, GitMerge, Lock, TriangleAlert } from 'lucide-react'
import { NODE_KINDS, featureDeps, type Execution, type Gantt, type GanttFeature, type GanttNode, type NodeKind } from '@shared/planner'
import { t } from '@/lib/i18n'
import { Badge } from '../../../affect/badge'
import { Button } from '../../../affect/button'
import { PlanVsActual, type PlanStep } from '../../../affect/plan-vs-actual'
import { ResizableHandle, ResizablePanel, ResizablePanelGroup } from '../../../affect/resizable'
import { Tooltip } from '../../../affect/tooltip'
import { IconButton } from '../../../affect/icon-button'
import { BriefEditor } from './BriefEditor'
import { Skeleton } from '../../../affect/shimmer-loader'
import { Confetti } from './Confetti'
import { BlurCrossfade } from '../../../affect/blur-crossfade'

export type GanttScale = 'hours' | 'days' | 'weeks' | 'months'
const HOUR = 3_600_000
const UNIT: Record<GanttScale, number> = { hours: HOUR, days: 24 * HOUR, weeks: 7 * 24 * HOUR, months: 30 * 24 * HOUR }
const SHORT: Record<GanttScale, string> = { hours: '{n}h', days: '{n}d', weeks: '{n}w', months: '{n}mo' }


export const KIND_LABEL: Record<NodeKind, string> = { spec: 'Spec', design: 'Design', build: 'Build', test: 'Test' }

/** Durations in the scale the user picked: 12h, 3d, 2w, 1.5mo */
export const formatIn = (scale: GanttScale) => (ms: number) => {
  const n = ms / UNIT[scale]
  const v = n >= 10 ? Math.round(n) : Math.round(n * 10) / 10
  return t(SHORT[scale], { n: v.toLocaleString() })
}

/** A node can be approved once the node before it in its feature is */
const isOpen = (f: GanttFeature, n: GanttNode) => {
  // The node before it in the feature (a feature has only the nodes it needs)
  const prev = f.nodes[f.nodes.findIndex((x) => x.id === n.id) - 1]
  return !prev || prev.status === 'approved'
}
const nodeTime = (n: GanttNode) => n.estimateMs

/** Step 2: one Gantt for the plan – a row per feature, opening into its four nodes; a node opens its doc beside it */
/** Step 3 shows the same Gantt with what really happened: the features' and nodes' real times, picked to see their work */
export type GanttLive = {
  exec: Execution
  /** Where the execution is now, in ms */
  now: number
  /** The feature or node picked */
  selected: string | null
  onSelect: (featureId: string, kind: NodeKind | null) => void
}

export function GanttView({ planId, gantt, scale, live }: { planId: string; gantt: Gantt; scale: GanttScale; live?: GanttLive }) {
  const [open, setOpen] = useState<Set<string>>(() => new Set())
  const [picked, setPicked] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [burst, setBurst] = useState<{ id: string; key: number } | null>(null)
  // Features folding up right now: their steps slide away before they leave the list
  const [closing, setClosing] = useState<Set<string>>(() => new Set())
  const closingRef = useRef(closing)
  closingRef.current = closing
  const withId = (set: Set<string>, id: string, on: boolean) => {
    const n = new Set(set)
    if (on) n.add(id)
    else n.delete(id)
    return n
  }
  const unfold = (id: string) => {
    setClosing((c) => withId(c, id, false))
    setOpen((o) => withId(o, id, true))
  }
  const fold = (id: string) => {
    setClosing((c) => withId(c, id, true))
    setTimeout(() => {
      // Opened again meanwhile: it stays open
      if (!closingRef.current.has(id)) return
      setOpen((o) => withId(o, id, false))
      setClosing((c) => withId(c, id, false))
    }, 220)
  }
  const chart = useRef<HTMLDivElement>(null)
  // A chat card asked to show a feature: its row is selected and scrolled into view
  const focus = useStore((s) => s.focusFeature)
  const focusId = focus && gantt.features.some((f) => f.id === focus.id) ? focus.id : null
  useEffect(() => {
    if (!focusId) return
    setPicked(focusId)
    requestAnimationFrame(() => chart.current?.querySelector('[data-selected]')?.scrollIntoView({ block: 'center', behavior: 'smooth' }))
  }, [focus?.tick, focusId])

  // Pinch on the trackpad stretches only the time axis (1× to 10×), around the point under the fingers; the card and the names stay
  const hasRows = gantt.features.length > 0
  useEffect(() => {
    const el = chart.current
    const box = el?.querySelector<HTMLElement>('.ui-pvac__scroll')
    if (!el || !box) return
    // Kept across a reload of this view: the zoom already set on the element
    let zoom = parseFloat(el.style.getPropertyValue('--cm-zoom')) || 1
    const onWheel = (e: WheelEvent) => {
      // A pinch arrives as a wheel event with ctrlKey set
      if (!e.ctrlKey) return
      e.preventDefault()
      const next = Math.min(10, Math.max(1, zoom * Math.exp(-e.deltaY * 0.01)))
      if (next === zoom) return
      const track = box.querySelector<HTMLElement>('.ui-pvac__track')
      const before = track?.getBoundingClientRect()
      const at = before && before.width ? (e.clientX - before.left) / before.width : 0
      zoom = next
      el.style.setProperty('--cm-zoom', String(zoom))
      const after = track?.getBoundingClientRect()
      if (before && after) box.scrollLeft += after.left + at * after.width - e.clientX
    }
    // Scrolled sideways: the lines on the time axis are cut where the names start, so none passes over them
    const onScroll = () => el.style.setProperty('--cm-scroll', `${box.scrollLeft}px`)
    onScroll()
    el.addEventListener('wheel', onWheel, { passive: false })
    box.addEventListener('scroll', onScroll, { passive: true })
    return () => {
      el.removeEventListener('wheel', onWheel)
      box.removeEventListener('scroll', onScroll)
    }
  }, [hasRows])

  const nodes = useMemo(() => {
    const m = new Map<string, { node: GanttNode; feature: GanttFeature }>()
    for (const f of gantt.features) for (const n of f.nodes) {
      m.set(n.id, { node: n, feature: f })
    }
    return m
  }, [gantt])

  // A feature is one bar; open, its four nodes follow it, one after the other
  const runs = useMemo(() => new Map((live?.exec.runs ?? []).map((r) => [r.featureId, r])), [live?.exec])
  const t0 = live?.exec.startedAt ?? 0
  const steps = useMemo(() => {
    const last = (fid: string) => (open.has(fid) ? gantt.features.find((f) => f.id === fid)?.nodes.at(-1)?.id ?? fid : fid)
    const out: PlanStep[] = []
    for (const [fi, f] of gantt.features.entries()) {
      const deps = featureDeps(gantt.features, fi).map(last)
      const isOpenRow = open.has(f.id)
      // Folding up: its steps stay a moment longer, sliding away
      const leaving = closing.has(f.id)
      const approved = f.nodes.length > 0 && f.nodes.every((n) => n.status === 'approved')
      out.push({
        id: f.id,
        // A title saved with its emoji already in front keeps just that one
        title: f.emoji && !f.title.startsWith(f.emoji) ? `${f.emoji} ${f.title}` : f.title,
        plan: f.nodes.reduce((s, n) => s + nodeTime(n), 0),
        deps,
        // One arrow that turns as the feature opens and folds
        icon: <ChevronRight size={13} className={`transition-transform duration-200 ease-[cubic-bezier(0.2,0,0,1)] motion-reduce:transition-none ${isOpenRow && !leaving ? 'rotate-90' : ''}`} />,
        ...(isOpenRow && f.nodes.length ? { tree: 'parent' as const } : {}),
        ...(live
          ? (() => {
              // Running: when its agent started, and when its PR was merged
              const r = runs.get(f.id)
              return {
                ...(r?.startedAt ? { start: r.startedAt - t0 } : {}),
                ...(r?.status === 'merged' && r.endedAt ? { end: r.endedAt - t0, tone: 'success' as const } : {}),
                ...(r?.cost ? { cost: r.cost } : {})
              }
            })()
          : approved ? { tone: 'success' as const } : {})
      })
      if (isOpenRow)
        f.nodes.forEach((n, i) =>
          out.push({
            id: n.id,
            title: `${t(KIND_LABEL[n.kind])} · ${n.title}`,
            plan: nodeTime(n),
            deps: i ? [f.nodes[i - 1].id] : deps,
            tree: i === f.nodes.length - 1 ? ('last' as const) : ('child' as const),
            ...(leaving ? { leaving: true } : {}),
            ...(live
              ? (() => {
                  // The node's real time: when the agent was on its pipeline steps
                  const p = runs.get(f.id)?.phases[n.kind]
                  return {
                    icon: p?.end ? <CircleCheck size={13} /> : p ? <CircleDot size={13} /> : <Circle size={13} />,
                    ...(p ? { start: p.start - t0 } : {}),
                    ...(p?.end ? { end: p.end - t0, tone: 'success' as const } : {})
                  }
                })()
              : {
                  icon: n.status === 'approved' ? <CircleCheck size={13} /> : isOpen(f, n) ? <Circle size={13} /> : <Lock size={13} />,
                  ...(n.status === 'approved' ? { tone: 'success' as const } : {})
                })
          })
        )
    }
    return out
  }, [gantt, open, closing, scale, live ? runs : null, t0])

  // The pill on the right: how many docs are approved, out of all of them
  const all = gantt.features.flatMap((f) => f.nodes)
  const done = all.filter((n) => n.status === 'approved').length
  const merged = live ? live.exec.runs.filter((r) => r.status === 'merged').length : 0
  const total = gantt.features.length
  const verdict = live
    ? { state: merged === total ? ('early' as const) : ('on' as const), content: <>{merged === total ? <CircleCheck size={13} /> : <GitMerge size={13} />}{t('Merged {done}/{total}', { done: merged, total })}</> }
    : done === all.length
      ? { state: 'early' as const, content: <><CircleCheck size={13} />{t('Approved {done}/{total}', { done, total: all.length })}</> }
      : { state: 'late' as const, content: <><TriangleAlert size={13} />{t('To approve {done}/{total}', { done, total: all.length })}</> }

  if (!gantt.features.length)
    return (
      <div className="min-w-0 flex-1 overflow-hidden p-4">
        <div className="flex flex-col gap-4 rounded-2xl border border-line p-4">
          <Skeleton width={160} height={14} />
          {[[0, 34], [18, 28], [30, 40], [52, 22], [60, 30], [74, 20]].map(([at, w], i) => (
            <div key={i} className="flex items-center gap-4">
              <Skeleton width={180} height={12} />
              <div className="relative h-6 flex-1">
                <Skeleton height={24} radius={6} style={{ position: 'absolute', left: `${at}%`, width: `${w}%` }} />
              </div>
            </div>
          ))}
        </div>
      </div>
    )

  const sel = picked && !live ? nodes.get(picked) : undefined
  const select = (id: string) => {
    const node = nodes.get(id)
    if (node) return live ? live.onSelect(node.feature.id, node.node.kind) : setPicked(id)
    if (open.has(id) && !closing.has(id)) fold(id)
    else unfold(id)
    live?.onSelect(id, null)
  }
  const approve = async (id: string, yes: boolean) => {
    setError(null)
    try {
      await window.cm.planner.approveNode(id, yes)
      // The feature's last doc approved: the drawer closes, the feature folds up (green) and a little confetti goes off on it
      const f = nodes.get(id)?.feature
      // Approved and more docs follow in the feature: the next one opens
      const next = f && yes ? f.nodes[f.nodes.findIndex((n) => n.id === id) + 1] : undefined
      if (next) setPicked(next.id)
      if (yes && f && f.nodes.every((n) => n.id === id || n.status === 'approved')) {
        setPicked(null)
        fold(f.id)
        setBurst({ id: f.id, key: Date.now() })
      }
    } catch (e) {
      setError(t(String((e as Error).message).replace(/^Error invoking remote method '[^']+': (Error: )?/, '')))
    }
  }

  // Execution: the chart alone, its features' work shown below it by the page
  if (live)
    return (
      <div ref={chart} className="cm-gantt min-w-0">
        <PlanVsActual
          title={t('Execution')}
          task={live.exec.startedAt ? t('from {date}', { date: new Date(live.exec.startedAt).toLocaleDateString() }) : undefined}
          steps={steps}
          now={live.exec.startedAt ? live.now - t0 : 0}
          formatTime={formatIn(scale)}
          onSelect={select}
          selected={live.selected}
          verdict={verdict}
          successLabel={t('Merged')}
        />
      </div>
    )

  return (
    <ResizablePanelGroup direction="horizontal" className="min-h-0 flex-1">
      <ResizablePanel id="gantt-chart" defaultSize={sel ? 58 : 100} minSize={35} className="flex">
        <div ref={chart} className="cm-gantt min-w-0 flex-1 overflow-auto p-4">
          <PlanVsActual
            title={t('Gantt')}
            task={gantt.start ? t('from {date}', { date: new Date(gantt.start).toLocaleDateString() }) : undefined}
            steps={steps}
            now={0}
            formatTime={formatIn(scale)}
            onSelect={select}
            selected={picked}
            verdict={verdict}
            successLabel={t('Approved')}
          />
          {burst && (
            <Confetti
              key={burst.key}
              at={() => chart.current?.querySelector<HTMLElement>(`.ui-pvac__row[data-id="${CSS.escape(burst.id)}"] .ui-pvac__name`)}
              onDone={() => setBurst(null)}
            />
          )}
        </div>
      </ResizablePanel>
      {sel && (
        <>
          <ResizableHandle withHandle />
          <ResizablePanel id="gantt-doc" defaultSize={42} minSize={25} maxSize={65} className="flex">
            {/* Moving to another doc (the next one after an approval): the old one blurs out as the new one sharpens in */}
            <BlurCrossfade id={sel.node.id} morph="none" className="cm-fill h-full min-w-0 flex-1">
              <NodeDoc
                key={sel.node.id}
                planId={planId}
                node={sel.node}
                feature={sel.feature}
                scale={scale}
                error={error}
                onApprove={approve}
                onClose={() => setPicked(null)}
              />
            </BlurCrossfade>
          </ResizablePanel>
        </>
      )}
    </ResizablePanelGroup>
  )
}

/** A node's doc: read, edit, approve */
function NodeDoc({
  node, feature, scale, error, onApprove, onClose
}: {
  planId: string
  node: GanttNode
  feature: GanttFeature
  scale: GanttScale
  error: string | null
  onApprove: (id: string, yes: boolean) => void
  onClose: () => void
}) {
  const why = isOpen(feature, node) ? null : t('Approve the step before it first')
  return (
    <div className="flex h-full min-w-0 flex-1 flex-col">
      <div className="flex shrink-0 flex-wrap items-center gap-2 border-b border-line px-4 py-2.5 text-[12.5px]">
        <span className="font-medium text-ink">{node.title}</span>
        <Badge tone="neutral">{t(KIND_LABEL[node.kind])}</Badge>
        <Badge tone={node.status === 'approved' ? 'success' : 'neutral'}>{node.status === 'approved' ? t('Approved') : t('To approve')}</Badge>
        <span className="text-dim">{formatIn(scale)(nodeTime(node))}</span>
        <span className="flex-1" />
        <IconButton size="sm" variant="ghost" label={t('Close')} icon={<X size={15} />} onClick={onClose} />
      </div>
      {error && <div className="mx-4 mt-3 rounded-lg bg-bad/10 px-3 py-2 text-[12px] text-bad">{error}</div>}
      <div className="selectable min-h-0 flex-1 overflow-y-auto">
        <BriefEditor content={node.doc} editable onChange={(md) => void window.cm.planner.saveNodeDoc(node.id, md)} />
      </div>
      <div className="flex shrink-0 justify-end gap-2 border-t border-line px-4 py-2.5">
        {node.status === 'approved' ? (
          <Button size="sm" variant="secondary" onClick={() => onApprove(node.id, false)}>
            {t('Take back approval')}
          </Button>
        ) : (
          <Tooltip content={why ?? t('Approving unlocks the next step of this feature')}>
            <span>
              <Button size="sm" iconRight={<Check size={13} />} disabled={!!why} onClick={() => onApprove(node.id, true)}>
                {t('Approve')}
              </Button>
            </span>
          </Tooltip>
        )}
      </div>
    </div>
  )
}
