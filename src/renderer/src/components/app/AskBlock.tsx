import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { Check, ChevronDown, FolderGit2, KeyRound, Plus, Workflow, X } from 'lucide-react'
import type { Attachment, Block } from '@shared/types'
import type { PipelineChange } from '@shared/pipelineEdit'
import { getState, useStore } from '@/lib/store'
import { ApprovalGates, type ApprovalGate } from '../affect/approval-gates'
import { Card, CardContent, CardFooter, CardHeader } from '../affect/card'
import { TextField } from '../affect/text-field'
import { Button } from '../affect/button'
import { IconButton } from '../affect/icon-button'
import { AttachmentChips, useAttachments } from './Attachments'
import { loadPrefs } from './Composer'
import { ROLE_LABEL } from './pages/roles'
import { ROLE_COLOR } from './pages/RoleGlyph'
import { AgentLoop } from '../affect/agent-loop'
import { cn } from '@/lib/utils'
import { t } from '@/lib/i18n'

type Ask = Extract<Block, { kind: 'ask' }>
type Answer = { status: 'approved' | 'rejected' | 'edited'; text: string; files?: Attachment[] }

/**
 * What the user did on a question card before sending: the answers given, the replies typed, the files attached and
 * the reply field left open. Kept by the question's id (in memory and on disk) so a switch to another branch, or a
 * restart, finds it as it was; gone once the answers are sent.
 */
type Kept = { answers: Record<string, Answer>; drafts: Record<string, string>; files: Record<string, Attachment[]>; editing: string | null; sent?: boolean }
const keptKey = (id: string) => `cm2.ask.${id}`
const kept = new Map<string, Kept>()
function readKept(id: string): Kept {
  const k = kept.get(id)
  if (k) return k
  let v: Kept = { answers: {}, drafts: {}, files: {}, editing: null }
  try {
    const d = JSON.parse(localStorage.getItem(keptKey(id)) ?? 'null')
    if (d && typeof d === 'object') v = { answers: d.answers ?? {}, drafts: d.drafts ?? {}, files: d.files ?? {}, editing: d.editing ?? null, sent: !!d.sent }
  } catch { /* ignore */ }
  kept.set(id, v)
  return v
}
function saveKept(id: string, k: Kept) {
  kept.set(id, k)
  try {
    if (k.sent) localStorage.removeItem(keptKey(id))
    else localStorage.setItem(keptKey(id), JSON.stringify(k))
  } catch { /* ignore */ }
}
/** The files of an answer, in the words the agent reads them by */
const filesText = (files: Attachment[] | undefined) =>
  files?.length ? ` (${t('attached')}: ${files.map((f) => `${f.path}${f.kind === 'image' ? ' (image)' : ''}`).join(', ')})` : ''

/**
 * The agent's questions as affectUI Approval Gates: one card per question, its two answers as the buttons and a free
 * reply under Edit. When every question has an answer they go back as one message ("- question → answer" lines).
 */
export function AskBlock({ b, workspaceId }: { b: Ask; /** The branch that asked (the active jobs panel); in the chat, the open one */ workspaceId?: string }) {
  if (b.secret) return <SecretAsk b={b} secret={b.secret} workspaceId={workspaceId} />
  if (b.link) return <LinkAsk b={b} link={b.link} />
  if (b.pipeline) return <PipelineAsk b={b} pipeline={b.pipeline} />
  return <Questions b={b} workspaceId={workspaceId} />
}

/**
 * The agent asks to work in another project (project_link): nothing is created there until the user allows it here.
 */
function LinkAsk({ b, link }: { b: Ask; link: NonNullable<Ask['link']> }) {
  const [done, setDone] = useState<'allowed' | 'refused' | 'gone' | null>(null)
  const state = done ?? (b.answer === undefined ? null : /did NOT allow|ended before/.test(b.answer) ? 'refused' : 'allowed')
  const answer = async (allow: boolean) => {
    const ok = await window.cm.answerLink(b.id, allow).catch(() => false)
    setDone(ok ? (allow ? 'allowed' : 'refused') : 'gone')
  }
  return (
    <div className="cm-in my-2 max-w-[640px]">
      <Card>
        <CardHeader
          icon={state === 'allowed' ? <Check size={16} /> : state === 'refused' ? <X size={16} /> : <FolderGit2 size={16} />}
          title={t('Work in {project}?', { project: link.project })}
          description={
            state === 'allowed' ? t('Allowed') : state === 'refused' ? t('Not allowed') : state === 'gone' ? t('The run is over: nothing was linked')
            : t('The agent asks to create the branch {branch} in {project} and to change it.', { branch: link.branch, project: link.project })
          }
        />
        {!state && (
          <CardFooter style={{ justifyContent: 'flex-end', gap: 8 }}>
            <Button size="sm" variant="secondary" onClick={() => void answer(false)}>
              {t('Do not allow')}
            </Button>
            <Button size="sm" onClick={() => void answer(true)}>
              {t('Allow')}
            </Button>
          </CardFooter>
        )}
      </Card>
    </div>
  )
}

/** What a change does besides its text, in short lines: read from the two versions, never from the agent's own words */
function changeLines(c: PipelineChange): string[] {
  if (c.kind === 'removed' || c.kind === 'moved') return []
  // A new step shows its agent and its way back in the drawing: only a command is worth reading here
  if (c.kind === 'added') return c.command ? [t('Command: {command}', { command: c.command })] : []
  return [
    ...(c.name !== undefined ? [t('New name: {name}', { name: c.name })] : []),
    ...(c.description !== undefined ? [t('New description: {text}', { text: c.description || '–' })] : []),
    ...(c.maxLoops !== undefined ? [`${t('Max loops')}: ${c.maxLoops}`] : []),
    ...(c.role ? [[t(ROLE_LABEL[c.role]), c.agent].filter(Boolean).join(' · ')] : c.agent ? [t('Agent: {name}', { name: c.agent })] : []),
    ...(c.command !== undefined ? [t('Command: {command}', { command: c.command || '–' })] : []),
    ...(c.onFail !== undefined ? [c.onFail ? t('If it fails, back to {node}', { node: c.onFail }) : t('If it fails, it no longer goes back')] : [])
  ]
}
/** The same colors as the steps in the drawing */
const CHANGE_COLOR: Record<PipelineChange['kind'], string> = { added: 'text-ok', removed: 'text-bad', changed: 'text-warn', moved: 'text-warn', pipeline: 'text-ink' }
const CHANGE_TITLE: Record<PipelineChange['kind'], string> = {
  added: 'New step: {node}', removed: 'Step removed: {node}', changed: 'Step changed: {node}', moved: 'Step moved: {node}', pipeline: 'Pipeline {node}'
}

/** A step's instructions, cut at two lines with "Show more" when there is more */
function ClampedText({ text }: { text: string }) {
  const [more, setMore] = useState(false)
  const [long, setLong] = useState(false)
  const el = useRef<HTMLDivElement>(null)
  useLayoutEffect(() => {
    const p = el.current
    if (!p || more) return
    const measure = () => setLong(p.scrollHeight > p.clientHeight + 1)
    measure()
    const ro = new ResizeObserver(measure)
    ro.observe(p)
    return () => ro.disconnect()
  }, [text, more])
  return (
    <>
      <div ref={el} className={cn('selectable whitespace-pre-wrap break-words text-dim', !more && 'line-clamp-2')}>{text}</div>
      {long && (
        <Button size="sm" variant="ghost" style={{ marginLeft: -13, marginTop: 4 }} aria-expanded={more} iconRight={<ChevronDown size={13} className={cn('transition-transform', more && 'rotate-180')} />} onClick={() => setMore(!more)}>
          {more ? t('Show less') : t('Show more')}
        </Button>
      )}
    </>
  )
}

/**
 * The agent proposes a change to a library pipeline (pipeline_edit): every future run uses it, so it is saved only
 * when the user approves what is listed here.
 */
function PipelineAsk({ b, pipeline }: { b: Ask; pipeline: NonNullable<Ask['pipeline']> }) {
  const [done, setDone] = useState<'answered' | 'gone' | null>(null)
  const [busy, setBusy] = useState(false)
  // The answer says how it went: approved can still end unsaved (the pipeline was changed while this waited)
  const a = b.answer
  const state = a === undefined ? (done === 'gone' ? 'gone' : null) : /did NOT approve/.test(a) ? 'refused' : /^The user approved/.test(a) ? 'saved' : 'unsaved'
  const answer = async (approve: boolean) => {
    setBusy(true)
    const ok = await window.cm.answerPipelineEdit(b.id, approve).catch(() => false)
    setDone(ok ? 'answered' : 'gone')
    setBusy(false)
  }
  return (
    <div className="cm-in my-2">
      <Card>
        <CardHeader
          icon={state === 'saved' ? <Check size={16} /> : state && state !== 'gone' ? <X size={16} /> : <Workflow size={16} />}
          title={t('Change the pipeline {name}?', { name: pipeline.name })}
          description={
            state === 'saved' ? t('Saved: it applies from the next run')
            : state === 'refused' ? t('Not approved')
            : state === 'unsaved' ? t('Not saved: the pipeline was changed in the meantime')
            : state === 'gone' ? t('The run is over: the pipeline was not changed')
            : undefined
          }
        />
        <CardContent>
          {/* The same drawing as a run's, with the steps the change touches in color */}
          {pipeline.nodes && (
            <AgentLoop
              className="cm-loop mb-4"
              preview
              title={pipeline.name}
              steps={pipeline.nodes.map((n) => ({
                id: n.id, label: n.label, status: 'queued' as const, mark: n.mark, summary: n.text || undefined,
                agent: { id: n.id, name: n.agent ?? (n.role === 'script' ? t('No AI') : n.role === 'gate' ? t('You approve') : undefined), color: ROLE_COLOR[n.role] }
              }))}
              loops={pipeline.nodes.filter((n) => n.onFail).map((n) => ({ from: n.id, to: n.onFail!, count: 0, label: t('If it fails') }))}
              moreLabel={t('Show more')}
              lessLabel={t('Show less')}
            />
          )}
          <ul className="flex flex-col gap-3">
            {pipeline.changes.map((c, i) => (
              <li key={i} className="text-[13px]">
                <div className={cn('font-medium', CHANGE_COLOR[c.kind])}>{t(CHANGE_TITLE[c.kind], { node: c.label })}</div>
                {changeLines(c).map((l, j) => (
                  <div key={j} className="whitespace-pre-wrap break-words text-dim">{l}</div>
                ))}
                {c.kind !== 'removed' && c.instructions !== undefined && <ClampedText text={c.instructions || '–'} />}
              </li>
            ))}
          </ul>
        </CardContent>
        {!state && (
          <CardFooter style={{ justifyContent: 'flex-end', gap: 8 }}>
            <Button size="sm" variant="secondary" disabled={busy || !!done} onClick={() => void answer(false)}>
              {t('Do not change')}
            </Button>
            <Button size="sm" disabled={busy || !!done} onClick={() => void answer(true)}>
              {t('Approve')}
            </Button>
          </CardFooter>
        )}
      </Card>
    </div>
  )
}

/**
 * A secret the agent asked for (secret_request): a hidden field. The value goes to the main process only, saved
 * encrypted in the project's settings; the chat and the agent get "saved".
 */
function SecretAsk({ b, secret, workspaceId }: { b: Ask; secret: NonNullable<Ask['secret']>; workspaceId?: string }) {
  const selected = useStore((s) => s.selectedWs)
  const wsId = workspaceId ?? selected
  const [value, setValue] = useState('')
  const [done, setDone] = useState<'saved' | 'skipped' | null>(null)
  const [error, setError] = useState<string | null>(null)
  const state = done ?? (b.answer === undefined ? null : /did not give/.test(b.answer) ? 'skipped' : 'saved')

  const answer = async (v: string | null) => {
    setError(null)
    try {
      // No run waits any more (the app restarted): saved in the project all the same
      if (!(await window.cm.secrets.answer(b.id, v)) && v !== null) {
        const pid = getState().workspaces.find((w) => w.id === wsId)?.projectId
        if (!pid) throw new Error(t('The branch is gone'))
        await window.cm.secrets.set(pid, secret.name, v)
      }
      setValue('')
      setDone(v === null ? 'skipped' : 'saved')
    } catch (e) {
      setError(String((e as Error).message ?? e).replace(/^Error invoking remote method '[^']+': (Error: )?/, ''))
    }
  }

  return (
    <div className="cm-in my-2 max-w-[640px]">
      <Card>
        <CardHeader
          icon={state === 'saved' ? <Check size={16} /> : <KeyRound size={16} />}
          title={<span className="font-mono">{secret.name}</span>}
          description={state === 'saved' ? t('Saved in the project settings') : state === 'skipped' ? t('Skipped') : b.questions[0]?.title}
        />
        {!state && (
          <>
            <CardContent>
              <TextField
                type="password"
                autoFocus
                autoComplete="off"
                spellCheck={false}
                aria-label={secret.name}
                placeholder={secret.name}
                value={value}
                error={error ?? undefined}
                onChange={(e) => setValue(e.target.value)}
                onKeyDown={(e) => e.key === 'Enter' && value.trim() && void answer(value.trim())}
              />
            </CardContent>
            <CardFooter style={{ justifyContent: 'flex-end', gap: 8 }}>
              <Button size="sm" variant="secondary" onClick={() => void answer(null)}>
                {t('Skip')}
              </Button>
              <Button size="sm" disabled={!value.trim()} onClick={() => void answer(value.trim())}>
                {t('Save')}
              </Button>
            </CardFooter>
          </>
        )}
      </Card>
    </div>
  )
}

function Questions({ b, workspaceId }: { b: Ask; workspaceId?: string }) {
  const selected = useStore((s) => s.selectedWs)
  const wsId = workspaceId ?? selected
  // The reply that answered them (the next user message), to show what was answered.
  const reply = useStore((s) => {
    const list = wsId ? s.messages[wsId] ?? [] : []
    const at = list.findIndex((m) => m.role === 'assistant' && m.blocks.some((x) => x.id === b.id))
    const next = at >= 0 ? list.slice(at + 1).find((m) => m.role === 'user') : undefined
    return next && next.role === 'user' ? next.text : null
  })
  // Kept outside the component: switching branch and back finds the answers, the replies and the files as they were
  const k = useRef<Kept>(readKept(b.id))
  const answers = { current: k.current.answers }
  const [sent, setSentState] = useState(!!k.current.sent)
  const keep = (patch: Partial<Kept>) => {
    k.current = { ...k.current, ...patch }
    saveKept(b.id, k.current)
  }
  const setSent = (v: boolean) => (setSentState(v), keep({ sent: v }))
  const [, redraw] = useState(0)

  const send = async () => {
    if (!wsId || k.current.sent) return
    const all = k.current.answers
    const lines = b.questions.map((q) => `- ${q.title} → ${all[q.id].text.replace(/\s*\n\s*/g, ' ')}${filesText(all[q.id].files)}`)
    const files = b.questions.flatMap((q) => all[q.id].files ?? [])
    setSent(true)
    // A question of the guide's review: the answer refines the user's guide, it never goes to the agent
    if (b.guide) return void (await window.cm.brainAll.answerGuide(b.id, lines.join('\n')).catch(() => false))
    // The run is still waiting on these questions: it gets the answers and goes on. Otherwise they go as a message.
    if (await window.cm.answerAsk(b.id, lines.join('\n')).catch(() => false)) return
    void window.cm.send({ ...loadPrefs(), workspaceId: wsId, text: lines.join('\n'), ...(files.length ? { attachments: files } : {}) })
    window.dispatchEvent(new CustomEvent('cm-sent', { detail: wsId }))
  }

  // Already answered (also after a reload): each question with the answer it got, or the reply in the user's words.
  const fromReply = (q: Ask['questions'][number]): Answer | undefined => {
    const said = b.answer ?? (b.guide ? null : reply)
    if (said === null) return undefined
    const pick = said.split('\n').find((l) => l.startsWith(`- ${q.title} → `))?.slice(q.title.length + 5).replace(/ \([^()]*: \/[^]*\)$/, '').trim()
    if (!pick) return { status: 'edited', text: said.trim() }
    return { status: pick === q.primary ? 'approved' : pick === q.secondary ? 'rejected' : 'edited', text: pick }
  }

  const gates: ApprovalGate[] = b.questions.map((q) => {
    const a = fromReply(q) ?? answers.current[q.id]
    return {
      id: q.id,
      agent: t('Agent'),
      kind: 'message',
      action: q.title,
      reason: q.detail ?? '',
      status: a ? a.status : sent ? 'approved' : 'open',
      note: a?.status === 'edited' ? a.text : undefined,
      labels: { approve: q.primary, reject: q.secondary, edit: t('In your own words'), editField: t('Your answer'), send: t('Send reply') }
    }
  })

  // The reply field's files: the field's own picker, paste and drop all land in the open reply's list
  const adders = useRef<Record<string, (files: File[]) => void>>({})
  const fileInput = useRef<HTMLInputElement>(null)
  const pickingFor = useRef<string | null>(null)
  const pickFiles = (id: string) => {
    pickingFor.current = id
    fileInput.current?.click()
  }

  // Every question answered: only the list of questions with their answers stays (no empty card, no counters)
  const answered = gates.every((g) => g.status !== 'open')
  return (
    <div className={answered ? 'cm-in cm-ask cm-ask-done' : 'cm-in cm-ask'}>
      <input
        ref={fileInput}
        type="file"
        multiple
        hidden
        onChange={(e) => {
          const id = pickingFor.current
          if (id) adders.current[id]?.([...(e.target.files ?? [])])
          e.target.value = ''
        }}
      />
      <ApprovalGates
        title={b.questions.length === 1 ? t('A question for you') : t('{n} questions for you', { n: b.questions.length })}
        gates={gates}
        stopOnReject={false}
        drafts={k.current.drafts}
        editingId={k.current.editing}
        onDraft={(id, text) => keep({ drafts: { ...k.current.drafts, [id]: text } })}
        onEditing={(id) => keep({ editing: id })}
        editFiles={{
          below: (id) => <ReplyFiles key={id} wsId={wsId} initial={k.current.files[id] ?? []} onChange={(files) => (keep({ files: { ...k.current.files, [id]: files } }), redraw((n) => n + 1))} add={adders} id={id} />,
          tool: (id) => <IconButton label={t('Attach files')} size="sm" icon={<Plus size={16} />} disabled={!wsId} onClick={() => pickFiles(id)} />,
          onFiles: (id, files) => adders.current[id]?.(files),
          canSend: (id, draft) => !!draft.trim() || (k.current.files[id]?.length ?? 0) > 0
        }}
        onDecide={(id, decision, value) => {
          const q = b.questions.find((x) => x.id === id)
          if (!q) return
          const files = decision === 'edited' ? k.current.files[id] : undefined
          const text = decision === 'approved' ? q.primary : decision === 'rejected' ? q.secondary : (value ?? '').trim() || t('See the attached files.')
          keep({ answers: { ...k.current.answers, [id]: { status: decision, text, ...(files?.length ? { files } : {}) } } })
          // Every question answered: send once the last card has dropped into the list.
          if (b.questions.every((x) => k.current.answers[x.id])) setTimeout(() => void send(), 500)
        }}
      />
    </div>
  )
}

/** The files of one free reply: saved as they are added, listed under the field; the list goes back to the card. */
function ReplyFiles({ id, wsId, initial, onChange, add }: { id: string; wsId: string | null; initial: Attachment[]; onChange: (files: Attachment[]) => void; add: { current: Record<string, (files: File[]) => void> } }) {
  const att = useAttachments(wsId, initial)
  add.current[id] = att.add
  const key = att.attachments.map((a) => a.path).join('|')
  const first = useRef(true)
  useEffect(() => {
    if (first.current) return void (first.current = false)
    onChange(att.attachments)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key])
  return <AttachmentChips files={att.files} notice={att.notice} onRemove={att.remove} />
}
