import { execFile } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import type { Block, EngineEvent, Message } from '@shared/types'
import type { UserGuide } from '@shared/learning'
import { db, pool } from '../db'
import { bin, shellEnv } from './bins'
import { reportLanguageRule } from './language'

/*
 * The user's guide: one text for every project, in every run's system prompt. Three parts: how the user works, how the
 * agent must work, general guidelines. IMPARA writes its base from the latest chats; then every few messages of a chat a
 * reviewer reads them and refines it: what the user said plainly goes in at once, a preference it only noticed
 * ("affectUI every time?") becomes a question in that chat, and the answer goes in.
 */

const TEXT = 'guide:text'
const AT = 'guide:at'
const ASKED = 'guide:asked'
/** A review every this many messages of the user in one chat */
const EVERY = 4

type Ask = Extract<Block, { kind: 'ask' }>
type Q = Ask['questions'][number]

let emit: ((e: EngineEvent) => void) | null = null
export const setGuideEmitter = (e: (e: EngineEvent) => void) => (emit = e)
const changed = () => emit?.({ type: 'user-guide' })
let learning = false
let lastError: string | null = null
const counts = new Map<string, number>()
const reviewing = new Set<string>()

export async function guideState(): Promise<UserGuide> {
  return { text: (await db.getSetting<string>(TEXT)) ?? '', learning, error: lastError, updatedAt: (await db.getSetting<number>(AT)) ?? null }
}

export async function saveGuide(text: string) {
  await db.setSetting(TEXT, String(text).slice(0, 40_000))
  await db.setSetting(AT, Date.now())
  changed()
}

/** For every run's system prompt, right after the user's-word-first rule. */
export async function guideRule(): Promise<string> {
  const text = ((await db.getSetting<string>(TEXT)) ?? '').trim()
  if (!text) return ''
  return `THE USER'S GUIDE (how they work, how you must work, their guidelines: it holds in every project and every run, follow all of it):\n${text.slice(0, 12_000)}`
}

/** A headless model call, no tools: text in, text out. */
function ask(prompt: string, model = 'opus', timeout = 600_000): Promise<string> {
  return new Promise((ok, fail) => {
    const child = execFile(
      bin('claude'),
      ['-p', '--model', model, '--output-format', 'text', '--tools', '', '--strict-mcp-config', '--setting-sources', 'project,local', '--disable-slash-commands', '--no-session-persistence'],
      { env: shellEnv(), maxBuffer: 8 * 1024 * 1024, timeout },
      (err, stdout, stderr) => (err ? fail(new Error(String(stderr || stdout || err.message).trim().split('\n').slice(-2).join(' ').slice(0, 220) || 'Stopped.')) : ok(String(stdout)))
    )
    child.stdin?.end(prompt)
  })
}
const json = (out: string): any => JSON.parse(out.slice(out.indexOf('{'), out.lastIndexOf('}') + 1))

/** One chat as text: the user's messages and the agent's replies (not its tool calls), newest last. */
function transcript(rows: { body: any }[], per = 1500): string {
  const lines: string[] = []
  for (const { body: m } of rows) {
    if (m.role === 'user') {
      if (m.text?.trim()) lines.push(`USER: ${String(m.text).trim().slice(0, per)}`)
    } else {
      const text = (m.blocks ?? []).filter((b: any) => b.kind === 'text').map((b: any) => b.text).join('\n').trim()
      const asks = (m.blocks ?? []).filter((b: any) => b.kind === 'ask' && b.answer).map((b: any) => b.answer).join('\n')
      if (text) lines.push(`AGENT: ${text.slice(0, per)}`)
      if (asks) lines.push(`USER (answers): ${asks.slice(0, per)}`)
      if (m.error) lines.push(`(run ended: ${String(m.error).slice(0, 120)})`)
    }
  }
  return lines.join('\n')
}

const SECTIONS =
  'The guide has exactly three sections, with these headings written in the user\'s language: ' +
  '"How the user works" (how they think, decide, talk, what they expect, what makes them angry), ' +
  '"How the agent must work" (the rules for the agent: what to do, what never to do, how to ask, how to reply), ' +
  '"Guidelines" (general technical and design choices: stack, design system, git and branches, testing, releases). ' +
  'Short imperative bullets, concrete and checkable, no file names, no project-specific details, nothing invented: every bullet comes from the material.'

/** IMPARA: the latest chats of every project, read once, become the guide's base. */
export async function learnGuide() {
  if (learning) return
  learning = true
  lastError = null
  changed()
  try {
    const wss = (
      await pool.query(
        `select w.id, p.name from workspaces w join projects p on p.id=w.project_id
          join (select workspace_id, max(seq) as last from messages group by workspace_id) m on m.workspace_id=w.id
          order by m.last desc limit 40`
      )
    ).rows
    const chats: string[] = []
    let size = 0
    let said = 0
    for (const w of wss) {
      const rows = (await pool.query(`select body from (select body, seq from messages where workspace_id=$1 order by seq desc limit 40) x order by seq`, [w.id])).rows
      said += rows.filter((r) => r.body.role === 'user' && r.body.text?.trim()).length
      const t = transcript(rows)
      if (!t || size > 160_000) continue
      size += t.length
      chats.push(`### ${w.name}\n${t}`)
    }
    if (said < 12) throw new Error('Not enough chats yet to learn from: talk to the agent a little more, then press it again.')
    const [rules, lessons] = await Promise.all([
      pool.query(`select title from global_rules where status='active'`),
      pool.query(
        `select l.title, l.kind from learning_lessons l where l.status='active' and not l.auto order by l.confirmations - l.violations desc, l.created_at desc limit 120`
      )
    ])
    const current = ((await db.getSetting<string>(TEXT)) ?? '').trim()
    const out = await ask(
      'You write the guide an AI coding agent follows in EVERY project of one user. Read their latest chats with the agent below: ' +
        'what they ask for, how they ask, what they correct, what they repeat, what made them angry, what they approved. ' +
        'Decide first whether there is enough context to write a useful guide (at least a few clear habits, preferences or corrections). ' +
        SECTIONS + ' ' +
        'Weigh corrections and anger the most: each one becomes a rule so it never happens again. ' +
        (current ? 'Keep every bullet of the current guide that still holds; merge, do not duplicate. ' : '') +
        `Write it for this user. ${await reportLanguageRule()}\n` +
        'Reply with JSON only, no code fences: {"enough": true|false, "missing": "what is missing, one sentence, in the user\'s language", "guide": "the whole guide, markdown"}\n\n' +
        (current ? `Current guide:\n${current}\n\n` : '') +
        `Rules the user kept for every project:\n${rules.rows.map((r) => `- ${r.title}`).join('\n') || '(none)'}\n\n` +
        `Lessons the user approved (all projects):\n${lessons.rows.map((l) => `- ${l.kind}: ${l.title}`).join('\n') || '(none)'}\n\n` +
        `Latest chats:\n${chats.join('\n\n')}`
    )
    const v = json(out)
    if (!v.enough || typeof v.guide !== 'string' || !v.guide.trim()) throw new Error(String(v.missing || 'Not enough context yet.').slice(0, 300))
    await saveGuide(v.guide.trim())
  } catch (e: any) {
    lastError = String(e?.message ?? e).slice(0, 300)
  } finally {
    learning = false
    changed()
  }
}

/** Every message the user sends in a chat: every few, a review of that chat refines the guide. */
export function guideTick(wsId: string, isRunning: (id: string) => boolean) {
  const n = (counts.get(wsId) ?? 0) + 1
  if (n < EVERY) return void counts.set(wsId, n)
  counts.set(wsId, 0)
  void reviewGuide(wsId, isRunning).catch(() => {})
}

async function reviewGuide(wsId: string, isRunning: (id: string) => boolean) {
  if (reviewing.has(wsId)) return
  reviewing.add(wsId)
  try {
    const current = ((await db.getSetting<string>(TEXT)) ?? '').trim()
    const rows = (await pool.query(`select body from (select body, seq from messages where workspace_id=$1 order by seq desc limit 16) x order by seq`, [wsId])).rows
    const chat = transcript(rows, 2500)
    if (!chat) return
    const asked = (await db.getSetting<string[]>(ASKED)) ?? []
    const out = await ask(
      'You keep the guide an AI coding agent follows in every project of one user, and refine it from their latest messages in one chat (below). ' +
        'Two kinds of findings: ' +
        '1) PLAIN: the user said it outright (a correction, a rule, "never X", "always Y", anger at something the agent did): write it into the guide now. ' +
        '2) NOTICED: a preference you only infer from what they do or choose ("they pick affectUI every time", "they prefer short answers"): ' +
        'do not write it, ask the user, as a choice they answer with one click: "Do you want me to always use affectUI for the UI?" with two short answers. ' +
        'At most 2 questions; none if nothing new; never one already asked (list below) or already in the guide. ' +
        SECTIONS + ' ' +
        `Write for this user. ${await reportLanguageRule()}\n` +
        'Reply with JSON only, no code fences: {"guide": "the whole updated guide, markdown, or empty string when nothing plain changed", ' +
        '"questions": [{"title": "the question", "detail": "what you noticed, one short sentence", "primary": "short yes answer", "secondary": "short other answer"}]}\n\n' +
        `Current guide:\n${current || '(empty)'}\n\n` +
        `Questions already asked:\n${asked.map((a) => `- ${a}`).join('\n') || '(none)'}\n\n` +
        `Latest messages of the chat:\n${chat}`,
      'sonnet',
      300_000
    )
    const v = json(out)
    if (typeof v.guide === 'string' && v.guide.trim() && v.guide.trim() !== current) await saveGuide(v.guide.trim())
    const qs: Q[] = (Array.isArray(v.questions) ? v.questions : [])
      .filter((q: any) => q && typeof q.title === 'string' && q.title.trim() && typeof q.primary === 'string' && typeof q.secondary === 'string')
      .slice(0, 2)
      .map((q: any) => ({ id: randomUUID(), title: q.title.trim().slice(0, 200), detail: String(q.detail ?? '').slice(0, 300) || undefined, primary: q.primary.slice(0, 60), secondary: q.secondary.slice(0, 60) }))
    if (!qs.length) return
    await db.setSetting(ASKED, [...asked, ...qs.map((q) => q.title)].slice(-80))
    // Never in the middle of a turn: the question shows when the agent has finished
    for (let i = 0; i < 360 && isRunning(wsId); i++) await new Promise((r) => setTimeout(r, 10_000))
    const m: Message = { id: randomUUID(), role: 'assistant', blocks: [{ kind: 'ask', id: randomUUID(), questions: qs, guide: true }], at: Date.now(), done: true }
    await db.saveMessage(wsId, m)
    emit?.({ type: 'message', workspaceId: wsId, message: m })
  } catch (e: any) {
    lastError = String(e?.message ?? e).slice(0, 300)
    changed()
  } finally {
    reviewing.delete(wsId)
  }
}

/** The user answered a question of the review: the answer goes into the guide, and stays on the card. */
export async function answerGuide(askId: string, text: string): Promise<boolean> {
  const row = (await pool.query(`select workspace_id, body from messages where body->'blocks' @> $1::jsonb limit 1`, [JSON.stringify([{ id: askId }])])).rows[0]
  if (!row) return false
  const m = row.body as Extract<Message, { role: 'assistant' }>
  const b = m.blocks.find((x): x is Ask => x.kind === 'ask' && x.id === askId)
  if (!b || b.answer !== undefined) return false
  b.answer = text
  await db.saveMessage(row.workspace_id, m)
  emit?.({ type: 'message', workspaceId: row.workspace_id, message: m })
  void (async () => {
    try {
      const current = ((await db.getSetting<string>(TEXT)) ?? '').trim()
      const out = await ask(
        'You keep the guide an AI coding agent follows in every project of one user. The user just answered questions about their preferences. ' +
          'Put what the answers say into the guide (a yes becomes a rule, a no or a different answer becomes the rule they gave, or nothing when they declined). ' +
          SECTIONS + ' ' +
          `Write for this user. ${await reportLanguageRule()}\n` +
          'Reply with JSON only, no code fences: {"guide": "the whole updated guide, markdown"}\n\n' +
          `Current guide:\n${current || '(empty)'}\n\n` +
          `Questions and answers:\n${b.questions.map((q) => `- ${q.title}${q.detail ? ` (${q.detail})` : ''}`).join('\n')}\n${text}`,
        'sonnet',
        300_000
      )
      const v = json(out)
      if (typeof v.guide === 'string' && v.guide.trim()) await saveGuide(v.guide.trim())
    } catch (e: any) {
      lastError = String(e?.message ?? e).slice(0, 300)
      changed()
    }
  })()
  return true
}
