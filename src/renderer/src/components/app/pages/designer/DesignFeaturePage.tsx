import { useEffect, useMemo, useState } from 'react'
import { ArrowLeft, MoreHorizontal, Pencil, ChevronDown, FileText, GitBranch, History, Image as ImageIcon, LogIn, MessageSquare, Rocket } from 'lucide-react'
import type { DesignBoard, DesignEvent, DesignFeature, DesignStatus, ImageGenState, ImageProvider } from '@shared/designer'
import { actions, useStore } from '@/lib/store'
import { cn } from '@/lib/utils'
import { t } from '@/lib/i18n'
import { Badge } from '../../../affect/badge'
import { Button } from '../../../affect/button'
import { DropdownMenu } from '../../../affect/dropdown-menu'
import { ModelPicker } from '../../../affect/model-picker'
import { EmptyState } from '../../../affect/empty-state'
import { AgentTrail, type TrailStep } from '../../../affect/agent-trail'
import { Chat } from '../../Center'
import { Marquee } from '../../Marquee'
import { HiggsfieldSquare, OpenAIGlyph } from '../../Logos'
import { Board } from './Board'
import { GradientFloor } from '../../../affect/gradient-floor'
import { ResizableHandle, ResizablePanel, ResizablePanelGroup } from '../../../affect/resizable'
import { FeatureIcon } from './FeatureIcon'
import { NewFeatureDialog, STATUSES } from './DesignerPage'

type Tab = 'chat' | 'artifact' | 'timeline'
const PROVIDERS: { id: ImageProvider; label: string }[] = [
  { id: 'higgsfield', label: 'Higgsfield' },
  { id: 'gpt', label: 'GPT' }
]

/**
 * One feature in Design mode, full window (no app sidebar): the board in the middle, and on the right the designer's
 * chat, the artifact Work mode builds from, and – once it is being built – the timeline with the branch.
 */
const SPLIT_KEY = 'cm2.designer.split'
const readSplit = () => {
  try {
    const v = Number(localStorage.getItem(SPLIT_KEY))
    return v >= 28 && v <= 65 ? v : 40
  } catch {
    return 40
  }
}
const saveSplit = (v: number | undefined) => {
  try {
    if (v) localStorage.setItem(SPLIT_KEY, String(Math.round(v)))
  } catch { /* ignore */ }
}

export function DesignFeaturePage({ id }: { id: string }) {
  const [split] = useState(readSplit)
  const [f, setF] = useState<DesignFeature | null>(null)
  const [board, setBoard] = useState<DesignBoard>({ stacks: [], shots: [], links: [] })
  const [events, setEvents] = useState<DesignEvent[]>([])
  const [gen, setGen] = useState<ImageGenState | null>(null)
  const [tab, setTab] = useState<Tab>('chat')
  const [editing, setEditing] = useState(false)
  const empty = useStore((s) => !!f?.workspaceId && !(s.messages[f.workspaceId] ?? []).length)
  const answered = useStore((s) => !!f?.workspaceId && (s.messages[f.workspaceId] ?? []).some((m) => m.role === 'assistant' && m.done))

  useEffect(() => {
    let live = true
    const load = () => {
      void window.cm.designer.list().then((all) => live && setF(all.find((x) => x.id === id) ?? null))
      void window.cm.designer.board(id).then((b) => live && setBoard(b))
      void window.cm.designer.timeline(id).then((e) => live && setEvents(e))
    }
    load()
    void window.cm.designer.imageGen().then((g) => live && setGen(g))
    const off = window.cm.onEvent((e) => e.type === 'designer' && e.featureId === id && load())
    return () => {
      live = false
      off()
    }
  }, [id])
  // The designer's chat: its messages load without leaving this page
  useEffect(() => {
    if (f?.workspaceId) void actions.selectWorkspace(f.workspaceId, true)
  }, [f?.workspaceId])

  if (!f)
    return (
      <div className="grid h-full place-items-center">
        <EmptyState bare title={t('Feature not found')} action={<Button size="sm" variant="secondary" onClick={() => actions.openDesigner(null)}>{t('Back')}</Button>} />
      </div>
    )
  const status = STATUSES.find((s) => s.value === f.status) ?? STATUSES[0]
  const tabs: { id: Tab; label: string; icon: typeof MessageSquare }[] = [
    { id: 'chat', label: t('Chat'), icon: MessageSquare },
    // The artifact once the designer answered at least once
    ...(answered || f.artifact ? [{ id: 'artifact' as const, label: t('Artifact'), icon: FileText }] : []),
    ...(f.devWorkspaceId ? [{ id: 'timeline' as const, label: t('Timeline'), icon: History }] : [])
  ]
  const shown = tabs.some((x) => x.id === tab) ? tab : 'chat'

  return (
    <div className="flex h-full min-h-0 flex-col bg-bg">
      <header className="drag flex h-11 shrink-0 items-center gap-2 border-b border-line pl-20 pr-3 text-[13px]">
        <button onClick={() => actions.openDesigner(null)} className="no-drag flex items-center gap-1.5 rounded-md px-1.5 py-1 text-dim hover:bg-white/[.06] hover:text-ink">
          <ArrowLeft size={14} /> {t('Design')}
        </button>
        <span className="text-mute">/</span>
        <span className="grid place-items-center text-ink"><FeatureIcon value={f.emoji} size={15} /></span>
        <Marquee className="min-w-0 max-w-[40%] font-medium text-ink" delay={300}>{f.name}</Marquee>
        <DropdownMenu
          width={180}
          items={STATUSES.map((s) => ({ label: t(s.label), type: 'radio' as const, checked: s.value === f.status, onSelect: () => void window.cm.designer.update(f.id, { status: s.value as DesignStatus }) }))}
          trigger={({ triggerProps }) => (
            <button {...triggerProps} className="no-drag flex items-center gap-1">
              <Badge tone={status.tone}>{t(status.label)}</Badge>
              <ChevronDown size={12} className="text-mute" />
            </button>
          )}
        />
        <div className="flex-1" />
        {/* The feature's actions, in one menu */}
        <DropdownMenu
          align="end"
          width={180}
          items={[{ label: t('Edit'), icon: <Pencil size={14} />, onSelect: () => setEditing(true) }]}
          trigger={({ triggerProps }) => (
            <button {...triggerProps} aria-label={t('Feature actions')} className="no-drag grid size-7 place-items-center rounded-md text-mute hover:bg-white/[.06] hover:text-ink aria-expanded:bg-white/[.06]">
              <MoreHorizontal size={15} />
            </button>
          )}
        />
      </header>
      {/* The board and the designer's sidebar, resizable like the app's panes (the sidebar wide enough for the prompt) */}
      <ResizablePanelGroup direction="horizontal" className="min-h-0 flex-1" onLayout={(sz) => saveSplit(sz[1])}>
        <ResizablePanel defaultSize={100 - split} minSize={30} className="flex">
          <Board board={board} onMove={(sid, x, y) => void window.cm.designer.moveStack(sid, x, y)} />
        </ResizablePanel>
        <ResizableHandle withHandle />
        <ResizablePanel defaultSize={split} minSize={28} maxSize={65} className="flex">
        <aside className="flex min-w-0 flex-1 flex-col bg-bg">
          {/* The same icon tabs as the app's right drawer */}
          <div className="flex h-11 shrink-0 items-center gap-0.5 border-b border-line px-2">
            {tabs.map(({ id: tid, label, icon: Icon }) => (
              <button
                key={tid}
                onClick={() => setTab(tid)}
                aria-pressed={shown === tid}
                className={cn(
                  'relative flex h-8 shrink-0 items-center gap-1.5 rounded-md px-2.5 text-[12.5px] transition-colors',
                  shown === tid ? 'text-ink' : 'text-mute hover:bg-white/[.05] hover:text-dim'
                )}
              >
                <Icon size={15} />
                {label}
                {shown === tid && <span className="absolute -bottom-[7px] left-1.5 right-1.5 h-[2px] rounded-full bg-ink" />}
              </button>
            ))}
          </div>
          {shown === 'chat' ? (
            f.workspaceId ? (
              <div className="relative isolate flex min-h-0 flex-1 flex-col">
                {/* Until the first message: a glowing floor behind the prompt, a third of the column high */}
                {empty && (
                  <div className="pointer-events-none absolute inset-x-0 bottom-0 -z-10 h-[40%]">
                    <GradientFloor className="cm-floor h-full" />
                  </div>
                )}
                <Chat
                  wsId={f.workspaceId}
                  designer={{
                    heading: t('What do you want to build?'),
                    controls: <ProviderPick f={f} />,
                    // The picked provider can't generate: say so in the chat, with the one action that fixes it
                    blocked:
                      !gen || gen[f.provider].ready
                        ? null
                        : f.provider === 'higgsfield'
                          ? {
                              title: t('Higgsfield is not connected'),
                              text: t('Its sign-in expired or was never done: sign in to generate the previews with Higgsfield.'),
                              action: {
                                label: t('Sign in'),
                                icon: <LogIn size={13} />,
                                onClick: () => void window.cm.designer.higgsfieldConnect().then(setGen)
                              }
                            }
                          : {
                              title: t('GPT is not connected'),
                              text: t('Connect it in Settings → Image generation to generate the previews.'),
                              action: { label: t('Open settings'), onClick: () => actions.openSettings('imagegen') }
                            }
                  }}
                />
              </div>
            ) : (
              <div className="p-4 text-[12.5px] text-mute">{t('This feature has no designer chat.')}</div>
            )
          ) : shown === 'artifact' ? (
            <Artifact f={f} board={board} />
          ) : (
            <Timeline f={f} events={events} />
          )}
        </aside>
        </ResizablePanel>
      </ResizablePanelGroup>
      {editing && <NewFeatureDialog projectId={f.projectId} feature={f} onClose={() => setEditing(false)} />}
    </div>
  )
}

/** The image provider of this feature, in the same affectUI Model Picker as the model next to it. */
function ProviderPick({ f }: { f: DesignFeature }) {
  return (
    <ModelPicker
      models={PROVIDERS.map((p) => ({
        id: p.id,
        name: p.label,
        description: t(p.id === 'gpt' ? 'OpenAI image generation' : 'Through its MCP server'),
        icon: p.id === 'gpt' ? <OpenAIGlyph size={14} /> : <HiggsfieldSquare size={16} />
      }))}
      value={f.provider}
      onChange={(id) => void window.cm.designer.update(f.id, { provider: id as ImageProvider })}
      side="top"
      align="end"
      settings={false}
      className="cm-providers"
    />
  )
}

/** What the designer wrote for Work mode, with its screenshots; "Develop feature" always at the bottom. */
function Artifact({ f, board }: { f: DesignFeature; board: DesignBoard }) {
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const shots = useMemo(() => (f.artifact?.shots ?? []).map((id) => board.shots.find((s) => s.id === id)).filter((s) => !!s), [f.artifact, board.shots])
  const develop = async () => {
    setBusy(true)
    setError(null)
    try {
      const first = !f.devWorkspaceId
      const wsId = await window.cm.designer.develop(f.id)
      await actions.reloadProjects()
      await actions.selectWorkspace(wsId)
      // The first time, the preview opens on the right
      if (first) {
        actions.showRight('browser')
        void window.cm.preview.start(wsId)
      }
    } catch (e) {
      setError(String((e as Error).message).replace(/^Error invoking remote method '[^']+': (Error: )?/, ''))
    } finally {
      setBusy(false)
    }
  }
  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <div className="min-h-0 flex-1 overflow-y-auto p-4">
        {!f.artifact ? (
          <EmptyState bare icon={<FileText size={16} />} title={t('No artifact yet')} text={t('The designer writes it once it knows enough and the previews are ready.')} />
        ) : (
          <div className="selectable flex flex-col gap-4 text-[13px] leading-[1.6]">
            <p className="text-ink">{f.artifact.summary}</p>
            {shots.length > 0 && (
              <div className="grid grid-cols-2 gap-2">
                {shots.map((s) => (
                  <ArtifactShot key={s!.id} path={s!.path} title={s!.title} />
                ))}
              </div>
            )}
            {f.artifact.sections.map((s, i) => (
              <section key={i}>
                <h3 className="mb-1 text-[12.5px] font-semibold text-ink">{s.title}</h3>
                <p className="whitespace-pre-wrap text-dim">{s.text}</p>
              </section>
            ))}
          </div>
        )}
      </div>
      <div className="shrink-0 p-3">
        {error && <div className="mb-2 rounded-lg bg-bad/10 px-3 py-2 text-[12px] text-bad">{error}</div>}
        <div className="flex justify-end">
          <Button iconRight={<Rocket size={14} />} loading={busy} disabled={!f.artifact} onClick={() => void develop()}>
            {t('Develop feature')}
          </Button>
        </div>
      </div>
    </div>
  )
}

function ArtifactShot({ path, title }: { path: string; title: string }) {
  const [src, setSrc] = useState<string | null>(null)
  useEffect(() => void window.cm.imageData(path).then(setSrc), [path])
  return (
    <figure className="overflow-hidden rounded-lg border border-line bg-raised">
      {src ? <img src={src} alt={title} className="aspect-[16/10] w-full object-cover object-top" /> : <div className="aspect-[16/10] w-full bg-white/[.04]" />}
      <figcaption className="px-2 py-1 text-[11.5px] text-mute">
        <Marquee delay={300}>{title}</Marquee>
      </figcaption>
    </figure>
  )
}

/** Once it's being built: the branch (a click goes to Work mode) and what happened, as an affectUI Agent Trail. */
function Timeline({ f, events }: { f: DesignFeature; events: DesignEvent[] }) {
  const ws = useStore((s) => s.workspaces.find((w) => w.id === f.devWorkspaceId))
  const steps: TrailStep[] = events.map((e, i) => ({
    id: e.id,
    title: t(e.title),
    // Moving to Work mode is running while its branch works
    state: e.kind === 'work' && i === events.length - 1 && ws?.status === 'running' ? 'running' : 'done',
    startedAt: e.kind === 'work' && ws?.status === 'running' ? e.at : undefined,
    status: e.kind === 'work' && ws?.status === 'running' ? t('Developing') : undefined
  }))
  return (
    <div className="flex min-h-0 flex-1 flex-col gap-3 overflow-y-auto p-3">
      {ws && (
        <button
          onClick={() => void actions.selectWorkspace(ws.id)}
          className="flex items-center gap-2.5 rounded-xl border border-line bg-raised px-3 py-2.5 text-left hover:border-white/20"
        >
          <GitBranch size={15} style={{ color: ws.color ?? undefined }} />
          <span className="min-w-0 flex-1">
            <span className="block text-[12.5px] font-medium text-ink">{t('Open in Work mode')}</span>
            <Marquee className="font-mono text-[11.5px] text-mute" delay={300}>{ws.branch}</Marquee>
          </span>
          {ws.status === 'running' && <Badge tone="info" dot live>{t('Running')}</Badge>}
        </button>
      )}
      <AgentTrail
        title={f.name}
        steps={steps}
        labels={{
          title: t('Progress'), running: t('Working'), approval: t('Approval'), waiting: t('Needs you'), failed: t('Failed'), declined: t('Declined'), done: t('Done'),
          pending: t('Up next'), empty: t('No steps yet'), untitled: t('Untitled step'), earlier: t('earlier'), more: t('more'), fewer: t('Show fewer'), approve: t('Approve'), decline: t('Decline')
        }}
      />
    </div>
  )
}
