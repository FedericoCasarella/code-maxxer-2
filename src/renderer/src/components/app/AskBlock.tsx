import { useRef, useState } from 'react'
import { Check, FolderGit2, KeyRound, X } from 'lucide-react'
import type { Block } from '@shared/types'
import { getState, useStore } from '@/lib/store'
import { ApprovalGates, type ApprovalGate } from '../affect/approval-gates'
import { Card, CardContent, CardFooter, CardHeader } from '../affect/card'
import { TextField } from '../affect/text-field'
import { Button } from '../affect/button'
import { loadPrefs } from './Composer'
import { t } from '@/lib/i18n'

type Ask = Extract<Block, { kind: 'ask' }>
type Answer = { status: 'approved' | 'rejected' | 'edited'; text: string }

/**
 * The agent's questions as affectUI Approval Gates: one card per question, its two answers as the buttons and a free
 * reply under Edit. When every question has an answer they go back as one message ("- question → answer" lines).
 */
export function AskBlock({ b, workspaceId }: { b: Ask; /** The branch that asked (the active jobs panel); in the chat, the open one */ workspaceId?: string }) {
  if (b.secret) return <SecretAsk b={b} secret={b.secret} workspaceId={workspaceId} />
  if (b.link) return <LinkAsk b={b} link={b.link} />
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
  const answers = useRef<Record<string, Answer>>({})
  const [sent, setSent] = useState(false)

  const send = async () => {
    if (!wsId || sent) return
    const lines = b.questions.map((q) => `- ${q.title} → ${answers.current[q.id].text.replace(/\s*\n\s*/g, ' ')}`)
    setSent(true)
    // A question of the guide's review: the answer refines the user's guide, it never goes to the agent
    if (b.guide) return void (await window.cm.brainAll.answerGuide(b.id, lines.join('\n')).catch(() => false))
    // The run is still waiting on these questions: it gets the answers and goes on. Otherwise they go as a message.
    if (await window.cm.answerAsk(b.id, lines.join('\n')).catch(() => false)) return
    void window.cm.send({ ...loadPrefs(), workspaceId: wsId, text: lines.join('\n') })
    window.dispatchEvent(new CustomEvent('cm-sent', { detail: wsId }))
  }

  // Already answered (also after a reload): each question with the answer it got, or the reply in the user's words.
  const fromReply = (q: Ask['questions'][number]): Answer | undefined => {
    const said = b.answer ?? (b.guide ? null : reply)
    if (said === null) return undefined
    const pick = said.split('\n').find((l) => l.startsWith(`- ${q.title} → `))?.slice(q.title.length + 5).trim()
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

  // Every question answered: only the list of questions with their answers stays (no empty card, no counters)
  const answered = gates.every((g) => g.status !== 'open')
  return (
    <div className={answered ? 'cm-in cm-ask cm-ask-done' : 'cm-in cm-ask'}>
      <ApprovalGates
        title={b.questions.length === 1 ? t('A question for you') : t('{n} questions for you', { n: b.questions.length })}
        gates={gates}
        stopOnReject={false}
        onDecide={(id, decision, value) => {
          const q = b.questions.find((x) => x.id === id)
          if (!q) return
          answers.current[id] = { status: decision, text: decision === 'approved' ? q.primary : decision === 'rejected' ? q.secondary : (value ?? '').trim() }
          // Every question answered: send once the last card has dropped into the list.
          if (b.questions.every((x) => answers.current[x.id])) setTimeout(() => void send(), 500)
        }}
      />
    </div>
  )
}
