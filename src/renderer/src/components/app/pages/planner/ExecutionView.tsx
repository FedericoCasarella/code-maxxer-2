import { useEffect, useMemo, useRef, useState } from 'react'
import type { ExecDetail, Execution, FeatureRun, FeatureRunStatus, Gantt, NodeKind } from '@shared/planner'
import { t } from '@/lib/i18n'
import { DiffTimeline } from '../../../affect/diff-timeline'
import { CostWaterfall } from '../../../affect/cost-waterfall'
import { GanttView, KIND_LABEL, type GanttScale } from './GanttView'

const LABEL: Record<FeatureRunStatus, string> = {
  queued: 'Queued', running: 'Working', merging: 'Merging', merged: 'Merged', blocked: 'Waiting for you', failed: 'Failed', stopped: 'Stopped'
}

/** The feature's title without the emoji it may start with (the emoji is shown on its own) */
const name = (f: { title: string; emoji: string }) => (f.emoji && f.title.startsWith(f.emoji) ? f.title.slice(f.emoji.length).trim() : f.title)

/** The reason a feature waits, in the user's language */
const noteText = (note: string) => {
  const secret = /^Needs the secret (.+)$/.exec(note)
  return secret ? t('Needs the secret {name}', { name: secret[1] }) : t(note)
}

/**
 * Step 3: the features built on their own branches, in the Gantt's order. On top the plan against what really
 * happens; below, the feature picked: what its agent is on, its edits (Diff Timeline) and its spend (Cost Waterfall).
 */
export function ExecutionView({ planId, gantt, exec, scale, onChat }: { planId: string; gantt: Gantt; exec: Execution; scale: GanttScale; onChat: (wsId: string | null) => void }) {
  // The feature picked, and one of its four nodes (none: the whole feature)
  const [picked, setPicked] = useState<{ featureId: string; kind: NodeKind | null } | null>(null)
  const [now, setNow] = useState(Date.now())
  const [live, setLive] = useState<Execution>(exec)
  const [detail, setDetail] = useState<ExecDetail | null>(null)
  useEffect(() => setLive(exec), [exec])
  const runs = useMemo(() => new Map(live.runs.map((r) => [r.featureId, r])), [live])
  const running = live.runs.some((r) => r.status === 'running')
  // A feature waiting for the user (a secret) comes first: its question shows in the chat on the right
  const sel = picked?.featureId ?? live.runs.find((r) => r.asking)?.featureId ?? live.runs.find((r) => r.status === 'running')?.featureId ?? gantt.features[0]?.id ?? null
  const selRun = sel ? runs.get(sel) : undefined
  const kind = picked && picked.featureId === sel ? picked.kind : null
  const chatWs = selRun?.asking ? selRun.workspaceId : null
  useEffect(() => onChat(chatWs), [chatWs, onChat])
  useEffect(() => () => onChat(null), [onChat])

  // The clock moves while agents work
  useEffect(() => {
    if (!running) return
    const id = setInterval(() => setNow(Date.now()), 1000)
    return () => clearInterval(id)
  }, [running])

  // What the agents do, as they do it: the branches' own events refresh the view (at most once a second)
  const wsIds = useRef(new Set<string>())
  wsIds.current = new Set(live.runs.map((r) => r.workspaceId).filter(Boolean) as string[])
  useEffect(() => {
    let live0 = true
    setDetail(null)
    let timer: ReturnType<typeof setTimeout> | null = null
    const load = () => {
      timer = null
      const fid = sel
      void window.cm.planner.execution(planId).then((e) => live0 && setLive(e)).catch(() => {})
      if (fid) void window.cm.planner.execDetail(fid, kind).then((d) => live0 && setDetail(d)).catch(() => {})
    }
    load()
    const off = window.cm.onEvent((e) => {
      const ws = (e as { workspaceId?: string }).workspaceId
      if (ws && wsIds.current.has(ws) && !timer) timer = setTimeout(load, 1000)
    })
    return () => {
      live0 = false
      if (timer) clearTimeout(timer)
      off()
    }
  }, [sel, kind, planId])

  const feature = gantt.features.find((f) => f.id === sel)
  const run: FeatureRun | undefined = sel ? runs.get(sel) : undefined

  return (
    <div className="min-h-0 flex-1 overflow-auto">
      <div className="flex flex-col gap-4 p-4">
        <GanttView
          planId={planId}
          gantt={gantt}
          scale={scale}
          live={{
            exec: live,
            now,
            selected: sel ? (kind ? feature?.nodes.find((n) => n.kind === kind)?.id ?? sel : sel) : null,
            onSelect: (featureId, k) => setPicked({ featureId, kind: k })
          }}
        />
        {/* The feature picked: its edits and its spend, live (empty until its agent starts) */}
        {feature && (
          <div className="cm-exec grid items-start gap-4 [grid-template-columns:repeat(auto-fit,minmax(480px,1fr))]">
            <DiffTimeline
              key={`d-${feature.id}-${kind ?? ''}`}
              agent={{ id: feature.id, name: kind ? `${name(feature)} · ${t(KIND_LABEL[kind])}` : name(feature) }}
              context={[t(LABEL[run?.status ?? 'queued']), run?.branch, run?.status === 'blocked' || run?.status === 'failed' ? run.note && noteText(run.note) : null].filter(Boolean).join(' · ')}
              edits={detail?.edits ?? []}
              elapsed={detail?.elapsed}
              live={!!detail?.live}
            />
            <CostWaterfall
              key={`c-${feature.id}-${kind ?? ''}-${detail ? 1 : 0}`}
              steps={detail?.steps ?? []}
              task={kind ? `${name(feature)} · ${t(KIND_LABEL[kind])}` : name(feature)}
              status={run?.status === 'running' ? 'running' : run?.status === 'failed' ? 'failed' : run?.status === 'merged' ? 'done' : undefined}
            />
          </div>
        )}
      </div>
    </div>
  )
}
