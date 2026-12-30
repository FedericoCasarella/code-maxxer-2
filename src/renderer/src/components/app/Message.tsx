import { memo, useEffect, useLayoutEffect, useRef, useState } from 'react'
import Markdown, { defaultUrlTransform } from 'react-markdown'
import { AnswersCard, parseAnswers } from './AnswersCard'
import remarkGfm from 'remark-gfm'
import { ArrowRight, CircleAlert, BadgeCheck, Signpost, ExternalLink, KeyRound, RotateCw, BookOpen, Brain, Clock, CornerDownRight, GitCommitHorizontal, GitFork, Repeat2, ChevronDown, ChevronRight, Lightbulb, PenLine, FileCode2, FilePlus2, FileText, GanttChart, Globe, Image as ImageIcon, ListChecks, Search, SquareTerminal, TriangleAlert, Zap } from 'lucide-react'
import { Tooltip } from '../affect/tooltip'
import { linkSkills, SkillChip, useLibrarySkills } from './SkillSlash'
import { LOGIN_NEEDED, type Attachment, type Block, type ClaudeLoginState, type Message, type PushRequest, type WatchStatus } from '@shared/types'
import { PushBlock } from './PushBlock'
import { actions, getState, useStore } from '@/lib/store'
import { cn } from '@/lib/utils'
import { Working } from './Working'
import { AskBlock } from './AskBlock'
import { Timeline } from './Timeline'
import { DeployTracker } from './DeployTracker'
import { AgentProposal } from './AgentProposal'
import { SkillProposals } from './SkillProposal'
import { ToolCallCard, ToolCallGroup } from '../affect/tool-call-card'
import { MessageActions } from '../affect/message-actions'
import { Spinner } from '../affect/spinner'
import { PipelineHandoff } from './PipelineHandoff'
import { PipelineGate } from './PipelineGate'
import { AgentPlan } from './AgentPlan'
import { AgentChip, linkMentions } from './AgentMention'
import { ProviderLogo } from './Logos'
import { modelLabel, providerOf } from './ModelSelect'
import { Marquee } from './Marquee'
import { chatMarkdown } from './CopyButton'
import { loadPrefs } from './Composer'
import { Shot, ShotGallery } from './Shot'
import { Button } from '../affect/button'
import { NoteTray } from '../affect/decision-inbox'
import { Accordion } from '../affect/smart-recommendation'
import { locale, t } from '@/lib/i18n'

/** What the user attached: images as thumbnails that open large (with the others a step away), files as chips. */
export function SentAttachments({ list, className }: { list: Attachment[]; className?: string }) {
  const imgs = list.filter((a) => a.kind === 'image')
  const [src, setSrc] = useState<Record<string, string>>({})
  const [big, setBig] = useState<number | null>(null)
  useEffect(() => {
    let live = true
    for (const a of imgs) void window.cm.imageData(a.path).then((d) => live && d && setSrc((s) => ({ ...s, [a.path]: d })))
    return () => {
      live = false
    }
  }, [imgs.map((a) => a.path).join('|')])
  const gallery = imgs.filter((a) => src[a.path]).map((a) => ({ src: src[a.path], title: a.name }))
  return (
    <div className={className ?? 'flex max-w-[80%] flex-wrap justify-end gap-1.5'}>
      {imgs.map((a) => (
        <Shot key={a.path} src={src[a.path] ?? null} caption={a.name} onOpen={() => setBig(gallery.findIndex((g) => g.src === src[a.path]))} />
      ))}
      {list
        .filter((a) => a.kind !== 'image')
        .map((a) => (
          <button
            key={a.path}
            title={a.path}
            onClick={() => void window.cm.openFile(a.path)}
            className="msg-att-chip flex h-8 max-w-[220px] items-center gap-1.5 rounded-lg border border-line bg-raised px-2 text-[12px] text-dim hover:text-ink"
          >
            <FileText size={13} />
            <Marquee className="min-w-0" delay={300} hoverTarget=".msg-att-chip">{a.name}</Marquee>
          </button>
        ))}
      {big !== null && big >= 0 && <ShotGallery images={gallery} start={big} onClose={() => setBig(null)} />}
    </div>
  )
}

/** Links to a Design mode feature (cm2://design/<id>) survive Markdown's URL filter; App opens them. */
const keepDesignLinks = (u: string) => (u.startsWith('cm2://design/') ? u : defaultUrlTransform(u))

export const MessageView = memo(function MessageView({ m, pushes = NO_PUSHES }: { m: Message; /** Pushes the agent asked for during this turn: placed when they happened */ pushes?: PushRequest[] }) {
  const models = useStore((s) => s.models)
  const answers = m.role === 'user' ? parseAnswers(m.text) : null
  // Manual updates sent before notices existed: recognized by the prompt's first words
  const notice =
    m.role === 'user'
      ? m.notice ?? (m.text.startsWith('Update the user manual for what this branch changed') ? 'Updating the user manual for the changes of this branch' : m.text.startsWith('Write the user manual of this app') ? 'Writing the user manual' : undefined)
      : undefined
  if (m.role === 'user' && notice)
    // Sent by the app on its own (the manual update): one line, not a bubble with the whole prompt
    return (
      <div className="cm-in flex items-start gap-1.5 text-[12px] leading-[1.45] text-mute">
        <BookOpen size={13} className="mt-px shrink-0" />
        <span>{t(notice)}</span>
      </div>
    )
  if (m.role === 'user' && m.rewrittenBy)
    // The orchestrator handed the request to a pipeline with its own, fuller wording: not the user's message.
    return (
      <div className="max-w-[592px]">
        <ClampedTray icon={<PenLine size={16} />} label={t('Rewritten by {model}', { model: modelLabel(m.rewrittenBy, models) })} color="#c4b5fd">
          <div className="prose-chat text-[13px] [&_p]:my-1">
            <Markdown components={chatMarkdown} remarkPlugins={[remarkGfm]} urlTransform={keepDesignLinks}>{m.text}</Markdown>
          </div>
        </ClampedTray>
      </div>
    )
  if (m.role === 'user')
    return (
      <div className="cm-in flex flex-col items-end gap-1.5">
        {m.attachments && m.attachments.length > 0 && <SentAttachments list={m.attachments} />}
        {answers ? <AnswersCard answers={answers} /> : <div className="prose-chat max-w-[80%] rounded-2xl rounded-br-md bg-raised px-4 py-2.5 [&_p]:whitespace-pre-wrap [overflow-wrap:anywhere]">
          {/* lists typed in the composer render as lists */}
          <UserText text={m.text} />
        </div>}
        {!!m.skills?.length && <SkillsBadge skills={m.skills} />}
      </div>
    )

  // Group consecutive tool calls; pipeline_step calls are shown by the diagram, not as cards.
  // A question whose call failed (Claude Code aborts a call after 30 minutes without progress) and never got an answer:
  // nobody waits for it any more, and the agent asks again – it would stay open in the chat forever
  const orphan = (i: number) => {
    const b = m.blocks[i]
    if (b.kind !== 'ask' || b.answer !== undefined) return false
    const call = m.blocks.slice(0, i).reverse().find((x) => x.kind === 'tool' && /^mcp__cm2__(ask_user|secret_request|project_link|pipeline_edit)$/.test(x.name))
    return call?.kind === 'tool' && call.status === 'error'
  }
  const visible = m.blocks.filter((b, i) => !orphan(i) && !(b.kind === 'tool' && (b.name === 'mcp__cm2__pipeline_step' || b.name === 'mcp__cm2__ask_user' || b.name === 'mcp__cm2__secret_request' || b.name === 'mcp__cm2__pipeline_edit' || b.name === 'mcp__cm2__route_explain' || b.name.startsWith('mcp__cm2__plan_'))))
  // Why it went this way, in one line: sentient's choice, or a small task sent to the cheapest model.
  const routeTool = m.blocks.find((b): b is Extract<Block, { kind: 'tool' }> => b.kind === 'tool' && b.name === 'mcp__cm2__route_explain')
  const routeWhy = (routeTool?.input as any)?.reason as string | undefined
  // The work (thinking, tool calls, the notes in between) goes on one timeline; what comes after the last step is the answer.
  const isWork = (b: Block) => b.kind === 'thinking' || b.kind === 'tool'
  let lastWork = -1
  visible.forEach((b, i) => isWork(b) && (lastWork = i))
  // Top-down, in the order things happened: the work splits where a question, a push or another card came up in
  // between, so what the agent does after it shows under it (the latest step is always at the bottom).
  type Seg = { kind: 'work'; blocks: Block[] } | { kind: 'block'; b: Block } | { kind: 'push'; r: PushRequest }
  const segs: Seg[] = []
  const toPlace = [...pushes].sort((a, b) => a.at - b.at)
  const addWork = (b: Block) => {
    const last = segs[segs.length - 1]
    if (last?.kind === 'work') last.blocks.push(b)
    else segs.push({ kind: 'work', blocks: [b] })
  }
  // The answer: the finished message's last text after its last tool call. Only thoughts or a question may follow it,
  // and it stays in view (else it folds into the work and only the question shows)
  let lastTool = -1
  visible.forEach((b, i) => b.kind === 'tool' && (lastTool = i))
  let answer = -1
  if (m.done) visible.forEach((b, i) => i > lastTool && i <= lastWork && b.kind === 'text' && b.text.trim() && (answer = i))
  visible.slice(0, lastWork + 1).forEach((b, i) => {
    // A push asked for before this step started goes in before it
    const startedAt = b.kind === 'tool' || b.kind === 'thinking' ? b.startedAt : null
    while (startedAt !== null && toPlace.length && toPlace[0].at < startedAt) segs.push({ kind: 'push', r: toPlace.shift()! })
    if (i === answer) segs.push({ kind: 'block', b })
    else if (isWork(b) || b.kind === 'text') addWork(b)
    else segs.push({ kind: 'block', b })
  })
  toPlace.forEach((r) => segs.push({ kind: 'push', r }))
  const other = visible.slice(lastWork + 1)
  const lastWorkSeg = segs.map((s) => s.kind).lastIndexOf('work')
  // What the reader sees as text (the notes for the next agent live in the handoff card)
  const text = m.blocks.filter((b) => b.kind === 'text').map((b) => withoutHandoff((b as any).text)).filter(Boolean).join('\n\n')
  // Deploys started from the chat: a live progress tracker each, outside the (foldable) timeline.
  // An agent the chat proposes to consolidate (or update): a card to accept
  const proposals = m.blocks.filter((b): b is Extract<Block, { kind: 'tool' }> => b.kind === 'tool' && b.name === 'mcp__cm2__agent_propose' && b.status === 'success')
  const selectedWs = useStore((s) => s.selectedWs)
  // A skill the agent found online: installed only if the user approves its card
  const skillAsks = m.blocks.filter((b): b is Extract<Block, { kind: 'tool' }> => b.kind === 'tool' && b.name === 'mcp__cm2__skill_propose' && b.status === 'success')
  // Lessons the agent saved during the run: an attention card each, inline
  const lessons = m.blocks.filter((b): b is Extract<Block, { kind: 'tool' }> => b.kind === 'tool' && b.name === 'mcp__cm2__brain_record' && b.status === 'success' && (b.input as any)?.kind === 'lesson')
  // Features the planner added to the Gantt: a card each, to show it there
  const features = m.blocks.filter((b): b is Extract<Block, { kind: 'tool' }> => b.kind === 'tool' && b.name === 'mcp__cm2__plan_feature_save' && b.status === 'success' && !(b.input as any)?.id)
  // Automations the agent created or changed: a card each, a click opens it
  const automationsSaved = m.blocks.flatMap((b) => {
    if (b.kind !== 'tool' || b.name !== 'mcp__cm2__automation_save' || b.status !== 'success') return []
    const r = (typeof b.result === 'string' ? b.result : JSON.stringify(b.result ?? '')).match(/Saved "(.+?)" \((au_[\w-]+)\)/)
    return r ? [{ key: b.id, name: r[1], id: r[2], updated: !!(b.input as any)?.id }] : []
  })
  const deployIds = m.blocks.flatMap((b) => (b.kind === 'tool' && (b.name === 'mcp__cm2__deploy_start' || b.name === 'mcp__cm2__env_upload' || (b.name === 'mcp__cm2__deploy_progress' && (b.input as any)?.action === 'start')) ? [(typeof b.result === 'string' ? b.result : JSON.stringify(b.result ?? '')).match(/deploy_id: ([\w-]+)/)?.[1]] : [])).filter((x): x is string => !!x)

  return (
    <div className="group/msg flex flex-col gap-3">
      {(routeWhy || m.route) && (
        <div className="cm-in flex items-start gap-1.5 text-[12px] leading-[1.45] text-mute">
          <Signpost size={13} className="mt-px shrink-0" />
          <span>{routeWhy ?? t('Small task: it ran on {model} to save tokens.', { model: modelLabel(m.route!.model, models) })}</span>
        </div>
      )}
      {segs.map((s, k) =>
        s.kind === 'work' ? (
          // Each stretch of work folds on its own; only the last one can still be running
          <Timeline
            key={`w${k}`}
            m={k === lastWorkSeg ? m : { ...m, id: `${m.id}:${k}`, done: true, at: k ? firstAt(s.blocks, m.at) : m.at }}
            blocks={s.blocks}
          />
        ) : s.kind === 'push' ? (
          <PushBlock key={s.r.id} r={s.r} />
        ) : (
          <BlockView key={s.b.id} b={s.b} />
        )
      )}
      {lastWorkSeg < 0 && !m.done && <Timeline m={m} blocks={[]} />}
      {lessons.map((b) => (
        <LessonAlert key={b.id} input={b.input as any} />
      ))}
      {features.map((b) => (
        <FeatureAlert key={b.id} input={b.input as any} result={b.result} />
      ))}
      {deployIds.map((id) => (
        <DeployTracker key={id} id={id} />
      ))}
      {automationsSaved.map((x) => (
        <AutomationAlert key={x.key} id={x.id} name={x.name} updated={x.updated} />
      ))}
      {selectedWs &&
        proposals.map((b) => (
          <AgentProposal key={b.id} id={b.id} wsId={selectedWs} p={b.input as any} update={String(b.result ?? '').startsWith('Proposed an update')} />
        ))}
      {selectedWs && skillAsks.length > 0 && <SkillProposals blocks={skillAsks} wsId={selectedWs} messageId={m.id} done={!!m.done} />}
      {other.map((b) => (
        <BlockView key={b.id} b={b} />
      ))}
      {!m.done && <LiveShots />}
      {m.error && LOGIN_NEEDED.test(m.error) ? (
        <LoginCallout wsId={selectedWs} messageId={m.id} />
      ) : m.error && (
        <div className="selectable flex items-start gap-2 rounded-xl border border-bad/30 bg-bad/[.07] px-3.5 py-2.5 text-[12.5px] text-bad">
          <CircleAlert size={14} className="mt-px shrink-0" />
          <span className={cn('min-w-0 whitespace-pre-wrap', !runError(m.error).plain && 'font-mono text-[12px]')}>{runError(m.error).text}</span>
        </div>
      )}
      {m.cutOff && (
        <div className="flex items-center gap-1.5 text-[12px] text-mute">
          <RotateCw size={12} /> {t('Cut off when code-maxxer restarted · the agent continues below')}
        </div>
      )}
      {m.interrupted && (
        <div className="flex items-center gap-1.5 text-[12px] text-mute">
          <CornerDownRight size={12} /> {t('Interrupted to steer with your next message')}
        </div>
      )}
      {/* Copy and token counts: folded away (no room taken) until you point at the message, then they unfold */}
      {m.done && !m.error && !m.cutOff && (
        <div className="-mt-3 grid grid-rows-[0fr] opacity-0 transition-[grid-template-rows,margin,opacity] duration-200 ease-out focus-within:mt-0 focus-within:grid-rows-[1fr] focus-within:opacity-100 group-hover/msg:mt-0 group-hover/msg:grid-rows-[1fr] group-hover/msg:opacity-100 motion-reduce:transition-none">
          <div className="-ml-1.5 flex min-h-0 min-w-0 items-center justify-between gap-3 overflow-hidden text-[11.5px] text-mute">
            <MessageActions text={text} actions={['copy']} quiet />
          <span className="shrink-0 whitespace-nowrap tabular-nums">
            {m.tokens && t('{in} in · {out} out', { in: fmt(m.tokens.input + m.tokens.cacheRead), out: fmt(m.tokens.output) })}
            {m.tokens && m.tokens.cacheRead > 0 && ` · ${t('{n}% cached', { n: Math.round((m.tokens.cacheRead / Math.max(1, m.tokens.input + m.tokens.cacheRead)) * 100) })}`}
            {m.tokens && ' · '}
            {new Date(m.at).toLocaleString(locale(), { day: 'numeric', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit' })}
          </span>
          </div>
        </div>
      )}
    </div>
  )
})

const NO_PUSHES: PushRequest[] = []
/** When a stretch of work began: its first timed step */
const firstAt = (blocks: Block[], fallback: number) => {
  for (const b of blocks) if (b.kind === 'tool' || b.kind === 'thinking') return b.startedAt
  return fallback
}

/** A run's error in words: stopped by the user (Stop button), closed by a signal from elsewhere, else the error as it came. */
function runError(e: string): { text: string; plain: boolean } {
  if (e === 'Run stopped by the user') return { text: t('Run stopped by the user'), plain: true }
  // Not the Stop button (that one says so above): something else ended the agent, often a kill in one of its own commands
  const signal = e.match(/^Agent exited with code (143|130|null)$/)
  if (signal) return { text: t('The agent was closed by a signal (code {code}), not by you: often a kill or pkill in one of its own commands.', { code: signal[1] }), plain: true }
  const hook = 'A prompt hook (Primitive) blocked this message, so the agent never started.'
  if (e.startsWith(hook)) return { text: t(hook) + e.slice(hook.length), plain: true }
  const silent = 'Claude Code started but has not answered for a minute. You can stop it and send again; what it wrote follows, if anything.'
  if (e.startsWith(silent)) return { text: t(silent) + e.slice(silent.length), plain: true }
  const code = e.match(/^Agent exited with code (\d+)$/)
  if (code) return { text: t('The agent stopped with an error (code {code}).', { code: code[1] }), plain: true }
  return { text: e, plain: false }
}

const fmt = (n: number) => (n >= 1000 ? (n / 1000).toFixed(n >= 10000 ? 0 : 1) + 'k' : String(n))

function BlockView({ b }: { b: Block }) {
  switch (b.kind) {
    case 'thinking':
      return <ThinkingBlock b={b} />
    case 'text': {
      // The notes one agent writes for the next (another model) live in the handoff card, not in the chat.
      const text = withoutHandoff(b.text)
      if (!text) return null
      return (
        <div className="prose-chat cm-in">
          <Markdown components={chatMarkdown} remarkPlugins={[remarkGfm]} urlTransform={keepDesignLinks}>{text}</Markdown>
        </div>
      )
    }
    case 'tool':
      // Plan bookkeeping shows in the plan card, not as tool rows.
      if (b.name.startsWith('mcp__cm2__plan_')) return null
      return commitOf(b) ? <CommitCard b={b} /> : <FileEdit b={b} />
    case 'pipeline':
      return <PipelineBlock runId={b.runId} blockId={b.id} />
    case 'plan':
      return <PlanBlock planId={b.planId} />
    case 'ask':
      return <AskBlock b={b} />
    case 'fork':
      return <ForkAlert b={b} />
    case 'watch':
      return <WatchAlert b={b} />
    case 'handoff':
      return <HandoffNote b={b} />
    case 'notice':
      return (
        <div className="cm-in flex items-start gap-1.5 text-[12px] leading-[1.45] text-mute">
          <RotateCw size={13} className="mt-px shrink-0" />
          <span>{t(b.text)}</span>
        </div>
      )
  }
}

/** The agent's browser checks, in order, only while it runs (they vanish with the run). */
function LiveShots() {
  const ws = useStore((s) => s.selectedWs)
  const shots = useStore((s) => (ws ? s.shots[ws] : undefined))
  const [big, setBig] = useState<number | null>(null)
  if (!shots?.length) return null
  return (
    <>
      {/* Small cards, about six to a row; more scroll sideways. */}
      <div className="-mx-1 flex gap-2 overflow-x-auto px-1 pb-1 [scrollbar-width:thin]">
        {shots.map((sh, k) => (
          <Shot key={sh.at} src={sh.dataUrl} caption={sh.caption} onOpen={() => setBig(k)} />
        ))}
      </div>
      {big !== null && <ShotGallery images={shots.map((sh) => ({ src: sh.dataUrl, title: sh.caption || t('Browser check') }))} start={big} onClose={() => setBig(null)} />}
    </>
  )
}

/** Text from a "HANDOFF" heading on: the notes for the next agent, shown in the handoff card instead. */
const withoutHandoff = (text: string) => {
  const at = text.search(/(^|\n)[ \t>#*_]*HANDOFF\b/i)
  return (at < 0 ? text : text.slice(0, at)).trim()
}

/**
 * A new agent (another model) takes over the pipeline: an alert that says the run goes on, and the previous agent's
 * notes folded in a card (affectUI Smart Recommendation's tray, without actions).
 */
function HandoffNote({ b }: { b: Extract<Block, { kind: 'handoff' }> }) {
  const models = useStore((s) => s.models)
  return (
    <Accordion
      className="cm-in"
      icon={<Repeat2 size={15} className="shrink-0 text-[#8ab4ff]" />}
      title={
        <span className="flex min-w-0 items-center gap-2">
          <span className="shrink-0">{t('Model change')}</span>
          <ArrowRight size={13} className="shrink-0 text-mute" />
          <ProviderLogo provider={providerOf(b.model)} size={14} />
          <span className="shrink-0">{modelLabel(b.model, models)}</span>
          <span className="min-w-0 truncate font-normal text-dim">{t('takes over from {node}', { node: b.toNode })}</span>
        </span>
      }
    >
      {b.text ? (
        <div className="selectable prose-chat text-[12.5px] leading-relaxed text-dim">
          <Markdown components={chatMarkdown} remarkPlugins={[remarkGfm]}>{b.text.replace(/^[ \t>#*_]*HANDOFF[^\n]*\n?/i, '')}</Markdown>
        </div>
      ) : (
        <p className="text-[12.5px] text-dim">{t('No handoff text.')}</p>
      )}
    </Accordion>
  )
}

/** The run failed because Claude isn't signed in: the sign-in opens in the browser on its own. */
/** A card like the lesson review's: a colored heading, the text cut at three lines with "Show more" when there is more. */
function ClampedTray({ icon, label, color, title, children }: { icon: React.ReactNode; label: string; color: string; title?: string; children: React.ReactNode }) {
  const [more, setMore] = useState(false)
  const [long, setLong] = useState(false)
  const el = useRef<HTMLDivElement>(null)
  useLayoutEffect(() => {
    const p = el.current
    if (p && !more) setLong(p.scrollHeight > p.clientHeight + 1)
  }, [children, more])
  return (
    <NoteTray
      className="cm-in selectable"
      icon={icon}
      label={label}
      color={color}
      footer={
        long ? (
          <Button size="sm" variant="ghost" iconRight={<ChevronDown size={13} className={cn('transition-transform', more && 'rotate-180')} />} onClick={() => setMore(!more)}>
            {more ? t('Show less') : t('Show more')}
          </Button>
        ) : undefined
      }
    >
      {title && <span className="block font-medium text-ink">{title}</span>}
      <div ref={el} className={cn('mt-1 overflow-hidden text-dim', !more && 'max-h-[60px]')}>
        {children}
      </div>
    </NoteTray>
  )
}

/** A lesson the agent learned, mid-run. */
function LessonAlert({ input }: { input: { title?: string; body?: string } }) {
  const body = (input.body ?? '').trim()
  return (
    <ClampedTray icon={<Lightbulb size={16} />} label={t('Lesson learned')} color="#60a5fa" title={(input.title ?? '').trim()}>
      {body && <p className="m-0 whitespace-pre-line">{body}</p>}
    </ClampedTray>
  )
}

/** A feature the planner added to the Gantt: a button shows it there. */
function FeatureAlert({ input, result }: { input: { title?: string; emoji?: string }; result: unknown }) {
  const id = (typeof result === 'string' ? result : JSON.stringify(result ?? '')).match(/Feature (pf_[\w-]+) saved/)?.[1]
  return (
    <NoteTray
      className="cm-in"
      icon={<GanttChart size={16} />}
      label={t('Feature planned')}
      color="#34d399"
      tray={
        id ? (
          <Button size="sm" variant="ghost" iconRight={<ArrowRight size={13} />} onClick={() => actions.focusFeature(id)}>
            {t('Show in the Gantt')}
          </Button>
        ) : undefined
      }
    >
      <span className="block font-medium text-ink">{`${input.emoji ? input.emoji + ' ' : ''}${(input.title ?? '').trim()}`}</span>
    </NoteTray>
  )
}

/** Turns already sent again after a sign-in: one resend per failed turn, even with the callout shown twice. */
const resent = new Set<string>()

function LoginCallout({ wsId, messageId }: { wsId: string | null; messageId: string }) {
  const [st, setSt] = useState<ClaudeLoginState>({ status: 'idle' })
  const [again, setAgain] = useState(resent.has(messageId))
  useEffect(() => {
    void window.cm.claudeLogin.state().then(setSt)
    return window.cm.onEvent((e) => {
      if (e.type !== 'claudeLogin') return
      setSt(e.state)
      // Signed in while this failed turn is the last one of the chat: the app sends its prompt again
      if (e.state.status !== 'ok' || !wsId || resent.has(messageId)) return
      const ms = getState().messages[wsId] ?? []
      if (ms[ms.length - 1]?.id !== messageId) return
      const i = ms.findIndex((x) => x.id === messageId)
      const ask = ms.slice(0, i).reverse().find((x) => x.role === 'user')
      if (!ask || ask.role !== 'user') return
      resent.add(messageId)
      setAgain(true)
      void window.cm.send({ ...loadPrefs(), workspaceId: wsId, text: ask.text, ...(ask.attachments?.length ? { attachments: ask.attachments } : {}), ...(ask.notice ? { notice: ask.notice } : {}) })
    })
  }, [wsId, messageId])
  const box = st.status === 'error' ? 'border-bad/30 bg-bad/[.06]' : st.status === 'ok' ? 'border-ok/30 bg-ok/[.06]' : 'border-accent/30 bg-accent/[.06]'
  const title = { idle: t('Not signed in to Claude'), pending: t('Signing in to Claude'), ok: t('Signed in to Claude'), error: t('Sign-in failed') }[st.status]
  const text = {
    idle: t('Sign in to run the agent.'),
    pending: t('Finish in the browser window that just opened.'),
    ok: again ? t('Your message was sent again.') : t('Send your message again.'),
    error: st.message ?? t('The sign-in did not finish.')
  }[st.status]
  return (
    <div className={cn('login-callout cm-in flex items-center gap-2.5 rounded-xl border px-3 py-2.5 text-[12.5px]', box)}>
      {st.status === 'pending' ? <Spinner size={14} /> : st.status === 'ok' ? <BadgeCheck size={15} className="text-ok" /> : <KeyRound size={15} className={st.status === 'error' ? 'text-bad' : 'text-accent'} />}
      <span className="shrink-0 font-medium text-ink">{title}</span>
      <Marquee className="min-w-0 flex-1 text-dim" delay={300} hoverTarget=".login-callout">{text}</Marquee>
      {st.status === 'pending' && st.url && (
        <Button size="sm" variant="ghost" iconRight={<ExternalLink size={13} />} onClick={() => window.open(st.url, '_blank')}>
          {t('Open link')}
        </Button>
      )}
      {(st.status === 'idle' || st.status === 'error') && (
        <Button size="sm" variant="secondary" iconRight={st.status === 'error' ? <RotateCw size={13} /> : <KeyRound size={13} />} onClick={() => void window.cm.claudeLogin.start().then(setSt)}>
          {st.status === 'error' ? t('Try again') : t('Sign in')}
        </Button>
      )}
    </div>
  )
}

/** "Waiting for branch → then": a spinner until that branch's run ends, then this chat goes on by itself. */
function WatchAlert({ b }: { b: Extract<Block, { kind: 'watch' }> }) {
  const [status, setStatus] = useState<WatchStatus | null>(null)
  useEffect(() => {
    void window.cm.watchState(b.id).then(setStatus)
    return window.cm.onEvent((e) => e.type === 'watch' && e.id === b.id && setStatus(e.status))
  }, [b.id])
  const target = useStore((s) => s.workspaces.find((w) => w.branch === b.branch))
  const waiting = status === 'waiting'
  return (
    <div className={cn('watch-alert cm-in flex items-center gap-2.5 rounded-xl border px-3 py-2.5 text-[12.5px]', waiting ? 'border-accent/30 bg-accent/[.06]' : 'border-line bg-white/[.02]')}>
      {waiting ? <Spinner size={14} className="text-accent" /> : status === 'done' ? <BadgeCheck size={15} className="text-ok" /> : <Clock size={15} className="text-mute" />}
      <span className="shrink-0 font-medium">{waiting ? t('Waiting for') : status === 'done' ? t('Finished') : t('No longer waiting for')}</span>
      <button
        disabled={!target}
        onClick={() => target && void actions.selectWorkspace(target.id)}
        className="shrink-0 font-mono text-[12px] text-ink hover:underline disabled:no-underline"
      >
        {b.branch}
      </button>
      <ArrowRight size={13} className="shrink-0 text-mute" />
      <Marquee className="min-w-0 flex-1 text-dim" delay={300} hoverTarget=".watch-alert">{b.then}</Marquee>
      {waiting && (
        <Button size="sm" variant="ghost" onClick={() => void window.cm.cancelWatch(b.id)}>
          {t('Cancel')}
        </Button>
      )}
    </div>
  )
}

/** "Automation created → name": the same card as the model change; a click opens it on the Automations page. */
function AutomationAlert({ id, name, updated }: { id: string; name: string; updated: boolean }) {
  return (
    <Accordion
      className="cm-in"
      open={false}
      onOpenChange={() => actions.openAutomation(id)}
      icon={<Zap size={15} className="shrink-0 text-[#8ab4ff]" />}
      title={
        <span className="flex min-w-0 items-center gap-2">
          <span className="shrink-0">{updated ? t('Automation updated') : t('Automation created')}</span>
          <ArrowRight size={13} className="shrink-0 text-mute" />
          <Marquee className="min-w-0 font-normal text-dim" delay={300}>{name}</Marquee>
        </span>
      }
    >
      {null}
    </Accordion>
  )
}

/** "Branch forked → name · prompt": opens the new branch's chat. */
function ForkAlert({ b }: { b: Extract<Block, { kind: 'fork' }> }) {
  const exists = useStore((s) => !!b.workspaceId && s.workspaces.some((w) => w.id === b.workspaceId))
  return (
    <button
      disabled={!exists}
      onClick={() => b.workspaceId && void actions.selectWorkspace(b.workspaceId)}
      className={cn(
        'fork-alert-btn cm-in flex w-full items-center gap-2.5 rounded-xl border px-3 py-2.5 text-left text-[12.5px] transition-colors',
        b.error ? 'border-bad/30 bg-bad/[.06]' : 'border-[#8ab4ff]/25 bg-[#8ab4ff]/[.06] hover:bg-[#8ab4ff]/[.1]'
      )}
    >
      <GitFork size={15} className={b.error ? 'text-bad' : 'text-[#8ab4ff]'} />
      <span className="shrink-0 font-medium">{b.error ? t('Branch fork failed') : t('Branch forked')}</span>
      <ArrowRight size={13} className="shrink-0 text-mute" />
      <span className="shrink-0 font-mono text-[12px] text-ink">{b.branch}</span>
      <Marquee className="min-w-0 flex-1 text-dim" delay={300} hoverTarget=".fork-alert-btn">{b.error ?? b.prompt}</Marquee>
      {exists && <span className="shrink-0 text-[11.5px] text-[#8ab4ff]">{t('Open')}</span>}
    </button>
  )
}

function PipelineBlock({ runId, blockId }: { runId: string; blockId: string }) {
  const run = useStore((s) => s.runs[runId])
  const wsId = useStore((s) => s.selectedWs)
  // A run resumed after a decision shows again lower down: its approval card goes with the last one.
  const last = useStore((s) => {
    const ms = (wsId && s.messages[wsId]) || []
    for (let i = ms.length - 1; i >= 0; i--) {
      const m = ms[i]
      if (m.role !== 'assistant') continue
      const b = [...m.blocks].reverse().find((x) => x.kind === 'pipeline' && x.runId === runId)
      if (b) return b.id
    }
    return null
  })
  if (!run) return null
  return (
    <>
      <PipelineHandoff run={run} />
      {run.status === 'waiting' && wsId && last === blockId && <PipelineGate key={run.wait?.at} run={run} workspaceId={wsId} />}
    </>
  )
}

/** Claude-style reasoning: live loader while streaming, expandable to the raw thought. */
function ThinkingBlock({ b }: { b: Extract<Block, { kind: 'thinking' }> }) {
  const [open, setOpen] = useState(false)
  const secs = Math.max(1, Math.round(((b.endedAt ?? Date.now()) - b.startedAt) / 1000))
  return (
    <div className="cm-in">
      {/* Opus 5.x through the CLI streams thinking without its text: then there is nothing to open. */}
      <button
        onClick={() => b.text && setOpen((o) => !o)}
        disabled={b.done && !b.text}
        className="group flex items-center gap-1.5 text-[13px] text-dim enabled:hover:text-ink disabled:cursor-default"
      >
        {b.done ? (
          <>
            <Brain size={14} className="text-mute" />
            <span>{t('Thought for {t}', { t: `${secs}s` })}</span>
          </>
        ) : (
          <Working phases={[t('Thinking')]} />
        )}
        {!!b.text && <ChevronRight size={13} className={cn('text-mute transition-transform', open && 'rotate-90')} />}
      </button>
      {open && b.text && (
        <div className="selectable mt-2 max-h-80 overflow-y-auto border-l-2 border-line pl-3.5 text-[13px] leading-6 whitespace-pre-wrap text-dim">
          {b.text}
          {!b.done && <span className="ml-0.5 inline-block h-3.5 w-1.5 translate-y-0.5 bg-dim" style={{ animation: 'cm-pulse 1s infinite' }} />}
        </div>
      )}
    </div>
  )
}

/** v0-style file edit row: icon, path, +/− and a live state. */
function FileEdit({ b }: { b: Extract<Block, { kind: 'tool' }> }) {
  if (!b.file) return <ToolGroup tools={[b]} />
  const created = b.name === 'Write'
  const parts = b.file.path.split('/')
  const name = parts.pop()
  return (
    <div
      className={cn(
        'file-edit-card cm-in flex h-10 items-center gap-2.5 rounded-xl border px-3 text-[12.5px]',
        b.status === 'running' ? 'cm-file-active border-accent/30' : 'border-line bg-white/[.015]',
        b.status === 'error' && 'border-bad/30'
      )}
    >
      {b.status === 'running' ? (
        <Spinner size={13} className="text-accent" />
      ) : created ? (
        <FilePlus2 size={14} className="text-ok" />
      ) : (
        <FileCode2 size={14} className="text-dim" />
      )}
      <span className="text-mute">{b.status === 'running' ? (created ? t('Creating') : t('Editing')) : created ? t('Created') : t('Edited')}</span>
      <Marquee className="min-w-0 flex-1 font-mono text-[12px]" delay={300} hoverTarget=".file-edit-card">
        <span className="text-mute">{parts.length ? parts.join('/') + '/' : ''}</span>
        <span className="text-ink">{name}</span>
      </Marquee>
      {b.file.added > 0 && <span className="font-mono text-[11.5px] text-ok">+{b.file.added}</span>}
      {b.file.removed > 0 && <span className="font-mono text-[11.5px] text-bad">−{b.file.removed}</span>}
    </div>
  )
}

const TOOL_META: Record<string, { label: string; icon: React.ReactNode; summary: (i: any) => string }> = {
  Bash: { label: 'Run', icon: <SquareTerminal size={14} />, summary: (i) => i?.command ?? '' },
  Read: { label: 'Read', icon: <FileText size={14} />, summary: (i) => i?.file_path?.split('/').slice(-2).join('/') ?? '' },
  Grep: { label: 'Search', icon: <Search size={14} />, summary: (i) => i?.pattern ?? '' },
  Glob: { label: 'Find files', icon: <Search size={14} />, summary: (i) => i?.pattern ?? '' },
  WebFetch: { label: 'Fetch', icon: <Globe size={14} />, summary: (i) => i?.url ?? '' },
  WebSearch: { label: 'Web search', icon: <Globe size={14} />, summary: (i) => i?.query ?? '' },
  TodoWrite: { label: 'Todos', icon: <ListChecks size={14} />, summary: (i) => t('{n} items', { n: i?.todos?.length ?? 0 }) },
  mcp__cm2__brain_record: { label: 'Brain · record', icon: <Brain size={14} />, summary: (i) => `${i?.kind}: ${i?.title ?? ''}` },
  mcp__cm2__brain_search: { label: 'Brain · search', icon: <BookOpen size={14} />, summary: (i) => i?.query ?? i?.kind ?? '' },
  mcp__cm2__brain_read: { label: 'Brain · read', icon: <BookOpen size={14} />, summary: (i) => i?.id ?? '' },
  mcp__cm2__fork_branch: { label: 'Fork to branch', icon: <GitFork size={14} />, summary: (i) => i?.name ?? '' },
  mcp__cm2__schedule_run: { label: 'Schedule run', icon: <Clock size={14} />, summary: (i) => (i?.at ? new Date(i.at).toLocaleString() : '') },
  mcp__cm2__browser_navigate: { label: 'Browser · open', icon: <Globe size={14} />, summary: (i) => i?.url ?? '' },
  mcp__cm2__browser_read: { label: 'Browser · read', icon: <Globe size={14} />, summary: () => t('page') },
  mcp__cm2__browser_click: { label: 'Browser · click', icon: <Globe size={14} />, summary: (i) => (i?.index !== undefined ? `#${i.index}` : i?.selector ?? `${i?.x},${i?.y}`) },
  mcp__cm2__browser_type: { label: 'Browser · type', icon: <Globe size={14} />, summary: (i) => i?.text ?? '' },
  mcp__cm2__browser_key: { label: 'Browser · key', icon: <Globe size={14} />, summary: (i) => i?.key ?? '' },
  mcp__cm2__browser_scroll: { label: 'Browser · scroll', icon: <Globe size={14} />, summary: (i) => String(i?.dy ?? '') },
  mcp__cm2__browser_screenshot: { label: 'Browser · screenshot', icon: <Globe size={14} />, summary: (i) => i?.caption ?? '' },
  mcp__cm2__brain_resolve: { label: 'Brain · resolve', icon: <Brain size={14} />, summary: (i) => i?.id ?? '' }
}

/** A Bash call that ran `git commit`: parse "[branch abc1234] message" and the shortstat. */
function commitOf(b: Block): { branch: string; hash: string; message: string; files?: number; plus?: number; minus?: number } | null {
  if (b.kind !== 'tool' || b.name !== 'Bash') return null
  const cmd = String((b.input as any)?.command ?? '')
  if (!/\bgit\b[^|;&]*\bcommit\b/.test(cmd)) return null
  const out = String(b.result ?? '')
  const m = out.match(/\[([^\]\s]+)(?: \(root-commit\))? ([0-9a-f]{7,})\] (.+)/)
  if (!m) return b.status === 'running' ? { branch: '', hash: '', message: (cmd.match(/-m\s+["']([^"']+)/)?.[1] ?? t('Committing…')) } : null
  const st = out.match(/(\d+) files? changed(?:, (\d+) insertions?\(\+\))?(?:, (\d+) deletions?\(-\))?/)
  return { branch: m[1], hash: m[2], message: m[3], files: st ? +st[1] : undefined, plus: st?.[2] ? +st[2] : 0, minus: st?.[3] ? +st[3] : 0 }
}

function CommitCard({ b }: { b: Extract<Block, { kind: 'tool' }> }) {
  const c = commitOf(b)!
  return (
    <div className="commit-card cm-in flex items-center gap-2.5 rounded-xl border border-ok/25 bg-ok/[.05] px-3 py-2.5 text-[12.5px]">
      {b.status === 'running' ? <Spinner size={13} className="text-ok" /> : <GitCommitHorizontal size={15} className="text-ok" />}
      <span className="shrink-0 font-medium text-ok">{b.status === 'running' ? t('Committing') : t('Committed')}</span>
      <Marquee className="min-w-0 flex-1 text-ink" delay={300} hoverTarget=".commit-card">{c.message}</Marquee>
      {c.hash && <span className="shrink-0 font-mono text-[11.5px] text-mute">{c.hash.slice(0, 7)}</span>}
      {c.files !== undefined && (
        <span className="shrink-0 font-mono text-[11px] text-mute">
          {c.files === 1 ? t('1 file') : t('{n} files', { n: c.files })} <span className="text-ok">+{c.plus}</span> <span className="text-bad">−{c.minus}</span>
        </span>
      )}
    </div>
  )
}

function ToolGroup({ tools }: { tools: Extract<Block, { kind: 'tool' }>[] }) {
  const cards = tools.map((tc) => {
    const meta = TOOL_META[tc.name]
    return (
      <ToolCallCard
        key={tc.id}
        name={meta ? t(meta.label) : tc.name.replace(/^mcp__/, '').replace(/__/g, ' · ')}
        icon={meta?.icon}
        summary={meta?.summary(tc.input)}
        status={tc.status}
        args={tc.input}
        result={tc.status === 'error' ? undefined : tc.result}
        error={tc.status === 'error' ? String(tc.result ?? t('Failed')) : undefined}
        startedAt={tc.startedAt}
        duration={tc.duration}
        openOnError={false}
      />
    )
  })
  // Every call stays visible, one line each (open one to see arguments and result).
  return <div className="cm-in flex flex-col gap-1.5">{cards}</div>
}

/** The plan proposed in this turn, live (approve right from the chat). */
function PlanBlock({ planId }: { planId: string }) {
  const plan = useStore((s) => Object.values(s.plans).flat().find((p) => p.id === planId))
  const wsId = useStore((s) => s.selectedWs)
  useEffect(() => {
    if (!plan && wsId) void actions.loadPlans(wsId)
  }, [plan, wsId])
  return plan ? <AgentPlan plan={plan} /> : null
}

/** Under a sent prompt: the skills attached with /slug, as one shiny badge; their names on hover. */
function SkillsBadge({ skills }: { skills: { slug: string; name: string }[] }) {
  return (
    <Tooltip content={skills.map((s) => s.name).join(', ')}>
      <span className="cm-skill-badge" tabIndex={0}>
        <Zap size={12} />
        {t('Skills attached')}
        {skills.length > 1 && <span className="cm-skill-badge__n">{skills.length}</span>}
      </span>
    </Tooltip>
  )
}

/** The user's own words: markdown, with @agents and /skills as chips that open their card on hover. */
function UserText({ text }: { text: string }) {
  const skills = useLibrarySkills()
  return (
    <Markdown
      remarkPlugins={[remarkGfm]}
      urlTransform={(u) => u}
      components={{
        ...chatMarkdown,
        a: ({ href, children }) =>
          href?.startsWith('cm-agent:') ? <AgentChip handle={href.slice(9)} /> : href?.startsWith('cm-skill:') ? <SkillChip slug={href.slice(9)} /> : <a href={href}>{children}</a>
      }}
    >
      {linkSkills(linkMentions(text), skills)}
    </Markdown>
  )
}
