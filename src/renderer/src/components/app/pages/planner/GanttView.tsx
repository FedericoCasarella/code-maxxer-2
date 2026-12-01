import { useMemo, useState } from 'react'
import { Check, ChevronDown, ChevronRight, Circle, CircleCheck, Lock } from 'lucide-react'
import { NODE_KINDS, type Gantt, type GanttFeature, type GanttNode, type NodeKind } from '@shared/planner'
import { t } from '@/lib/i18n'
import { Badge } from '../../../affect/badge'
import { Button } from '../../../affect/button'
import { EmptyState } from '../../../affect/empty-state'
import { PlanVsActual, type PlanStep } from '../../../affect/plan-vs-actual'
import { ResizableHandle, ResizablePanel, ResizablePanelGroup } from '../../../affect/resizable'
import { Tooltip } from '../../../affect/tooltip'
import { BriefEditor } from './BriefEditor'
import { Marquee } from '../../Marquee'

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
  const at = NODE_KINDS.indexOf(n.kind)
  const prev = at > 0 ? f.nodes.find((x) => x.kind === NODE_KINDS[at - 1]) : null
  return !prev || prev.status === 'approved'
}
const nodeTime = (n: GanttNode) => n.estimateMs || n.children.reduce((s, c) => s + c.estimateMs, 0)

/** Step 2: one Gantt for the plan – a row per feature, opening into its four nodes; a node opens its doc beside it */
export function GanttView({ planId, gantt, scale }: { planId: string; gantt: Gantt; scale: GanttScale }) {
  const [open, setOpen] = useState<Set<string>>(() => new Set())
  const [picked, setPicked] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)

  const nodes = useMemo(() => {
    const m = new Map<string, { node: GanttNode; feature: GanttFeature }>()
    for (const f of gantt.features) for (const n of f.nodes) {
      m.set(n.id, { node: n, feature: f })
      for (const c of n.children) m.set(c.id, { node: c, feature: f })
    }
    return m
  }, [gantt])

  // A feature is one bar; open, its four nodes follow it, one after the other
  const steps = useMemo(() => {
    const last = (fid: string) => (open.has(fid) ? gantt.features.find((f) => f.id === fid)?.nodes.at(-1)?.id ?? fid : fid)
    const out: PlanStep[] = []
    for (const f of gantt.features) {
      const deps = f.deps.map(last)
      const isOpenRow = open.has(f.id)
      out.push({
        id: f.id,
        title: `${f.emoji ? f.emoji + ' ' : ''}${f.title}`,
        plan: f.nodes.reduce((s, n) => s + nodeTime(n), 0),
        deps,
        icon: isOpenRow ? <ChevronDown size={13} /> : <ChevronRight size={13} />
      })
      if (isOpenRow)
        f.nodes.forEach((n, i) =>
          out.push({
            id: n.id,
            title: `${t(KIND_LABEL[n.kind])} · ${n.title}`,
            plan: nodeTime(n),
            deps: i ? [f.nodes[i - 1].id] : deps,
            icon: n.status === 'approved' ? <CircleCheck size={13} /> : isOpen(f, n) ? <Circle size={13} /> : <Lock size={13} />
          })
        )
    }
    return out
  }, [gantt, open, scale])

  if (!gantt.features.length)
    return (
      <div className="flex flex-1 items-center justify-center p-6">
        <EmptyState
          title={gantt.status === 'building' ? t('The planner is laying out the Gantt') : t('No Gantt yet')}
          text={gantt.status === 'building' ? t('It splits the brief into features, writes the docs of their nodes and estimates them: they show here as they are saved.') : t('It is laid out as soon as the brief is confirmed.')}
        />
      </div>
    )

  const sel = picked ? nodes.get(picked) : undefined
  const select = (id: string) => {
    if (nodes.has(id)) return setPicked(id)
    setOpen((o) => {
      const n = new Set(o)
      if (n.has(id)) n.delete(id)
      else n.add(id)
      return n
    })
  }
  const approve = async (id: string, yes: boolean) => {
    setError(null)
    try {
      await window.cm.planner.approveNode(id, yes)
    } catch (e) {
      setError(t(String((e as Error).message).replace(/^Error invoking remote method '[^']+': (Error: )?/, '')))
    }
  }

  return (
    <ResizablePanelGroup direction="horizontal" className="min-h-0 flex-1">
      <ResizablePanel id="gantt-chart" defaultSize={sel ? 58 : 100} minSize={35} className="flex">
        <div className="min-w-0 flex-1 overflow-auto p-4">
          <PlanVsActual
            title={t('Gantt')}
            task={gantt.start ? t('from {date}', { date: new Date(gantt.start).toLocaleDateString() }) : undefined}
            steps={steps}
            now={0}
            formatTime={formatIn(scale)}
            onSelect={select}
            selected={picked}
          />
        </div>
      </ResizablePanel>
      {sel && (
        <>
          <ResizableHandle withHandle />
          <ResizablePanel id="gantt-doc" defaultSize={42} minSize={25} maxSize={65} className="flex">
            <NodeDoc
              key={sel.node.id}
              planId={planId}
              node={sel.node}
              feature={sel.feature}
              scale={scale}
              error={error}
              onPick={setPicked}
              onApprove={approve}
            />
          </ResizablePanel>
        </>
      )}
    </ResizablePanelGroup>
  )
}

/** A node's (or part's) doc: read, edit, approve; its parts below, each opening its own doc */
function NodeDoc({
  node, feature, scale, error, onPick, onApprove
}: {
  planId: string
  node: GanttNode
  feature: GanttFeature
  scale: GanttScale
  error: string | null
  onPick: (id: string) => void
  onApprove: (id: string, yes: boolean) => void
}) {
  const main = node.parentId ? feature.nodes.find((n) => n.id === node.parentId) ?? node : node
  const open = isOpen(feature, main)
  const partsLeft = !node.parentId && node.children.some((c) => c.status !== 'approved')
  const why = !open ? t('Approve the step before it first') : partsLeft ? t('Approve its parts first') : null
  return (
    <div className="flex min-w-0 flex-1 flex-col">
      <div className="flex shrink-0 flex-wrap items-center gap-2 border-b border-line px-4 py-2.5 text-[12.5px]">
        {node.parentId && (
          <button onClick={() => onPick(main.id)} className="text-dim hover:text-ink">
            {main.title} ›
          </button>
        )}
        <span className="font-medium text-ink">{node.title}</span>
        <Badge tone="neutral">{t(KIND_LABEL[node.kind])}</Badge>
        <Badge tone={node.status === 'approved' ? 'success' : 'neutral'}>{node.status === 'approved' ? t('Approved') : t('To approve')}</Badge>
        <span className="text-dim">{formatIn(scale)(nodeTime(node))}</span>
      </div>
      {error && <div className="mx-4 mt-3 rounded-lg bg-bad/10 px-3 py-2 text-[12px] text-bad">{error}</div>}
      <div className="selectable min-h-0 flex-1 overflow-y-auto">
        <BriefEditor content={node.doc} editable onChange={(md) => void window.cm.planner.saveNodeDoc(node.id, md)} />
        {node.children.length > 0 && (
          <div className="flex flex-col gap-1 border-t border-line px-4 py-3">
            <div className="mb-1 text-[12px] text-dim">{t('Parts')}</div>
            {node.children.map((c) => (
              <button key={c.id} onClick={() => onPick(c.id)} className="flex items-center gap-2 rounded-lg px-2.5 py-2 text-left text-[12.5px] hover:bg-white/[.04]">
                {c.status === 'approved' ? <CircleCheck size={13} className="text-ok" /> : <Circle size={13} className="text-dim" />}
                <Marquee className="min-w-0 flex-1 text-ink" delay={300}>{c.title}</Marquee>
                <span className="text-dim">{formatIn(scale)(c.estimateMs)}</span>
              </button>
            ))}
          </div>
        )}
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
