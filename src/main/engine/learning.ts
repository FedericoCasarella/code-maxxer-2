import { notesArgs } from './projectNotes'
import { execFile } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { LOGIN_NEEDED, type Block, type EngineEvent, type Message, type Workspace } from '@shared/types'
import { statesRule, type CycleStatus, type LearningCycle, type LearningState, type Lesson, type LessonKind, type LessonStatus, type RunSignals } from '@shared/learning'
import { db, pool } from '../db'
import { bin, shellEnv } from './bins'
import { reportLanguageRule } from './language'
import { loopReviews } from './loops'

/*
 * The self-improving loop, in three parts:
 *  1. signals: measured from the finished run (errors, failed commands, commits, cost, interruptions);
 *  2. reflection: a small model reads the run, the user's next words and the active lessons, and
 *     proposes at most a few lessons, plus which active ones were confirmed or broken;
 *  3. consolidation: the user keeps or discards proposed lessons; kept ones go into every run's
 *     system prompt and only the user retires them; the agent's technical notes retire on their own
 *     when they are broken more often than confirmed.
 */

export const LEARNING_SCHEMA = `
create table if not exists learning_cycles (
  id text primary key, project_id text not null references projects(id) on delete cascade,
  workspace_id text not null references workspaces(id) on delete cascade, message_id text not null,
  status text not null default 'running', outcome text, title text not null, conclusion text not null default '',
  signals jsonb not null default '{}', confirmed text[] not null default '{}', violated text[] not null default '{}',
  created_at timestamptz not null default now()
);
alter table learning_cycles add column if not exists model text;
create index if not exists learning_cycles_project on learning_cycles(project_id, created_at desc);
create table if not exists learning_lessons (
  id text primary key, project_id text not null references projects(id) on delete cascade, cycle_id text,
  title text not null, body text not null default '', status text not null default 'proposed',
  confirmations int not null default 0, violations int not null default 0,
  created_at timestamptz not null default now()
);
create index if not exists learning_lessons_project on learning_lessons(project_id, status);
alter table learning_cycles add column if not exists problem text not null default '';
alter table learning_cycles add column if not exists fix text not null default '';
alter table learning_lessons add column if not exists kind text not null default 'know';
alter table learning_lessons add column if not exists situation text not null default '';
alter table learning_lessons add column if not exists auto boolean not null default false;
alter table learning_lessons add column if not exists agent_handle text;
create table if not exists learning_inbox (
  id text primary key, project_id text not null references projects(id) on delete cascade,
  said text not null, context text not null default '', at timestamptz not null default now(),
  tries int not null default 0, done_at timestamptz
);
update learning_lessons set kind = case when title ~* '^(never|don''t|do not|avoid|stop|non |mai )' then 'never' else 'always' end
  where kind='know' and situation='' and created_at < '2026-11-19 12:00' and not auto;
update learning_lessons set kind='know' where auto and kind <> 'know';
`

const key = (projectId: string) => `learn:project:${projectId}`
/** Runs that must confirm a proposed lesson before it's used without the user's ok. */
const AUTO_KEEP = 2

let emit: ((e: EngineEvent) => void) | null = null
export const setLearningEmitter = (e: (e: EngineEvent) => void) => (emit = e)
const changed = (projectId: string) => emit?.({ type: 'learning', projectId })

/** On in every project, unless the user switched it off there */
export const isEnabled = async (projectId: string) => (await db.getSetting<boolean>(key(projectId))) !== false
export async function setEnabled(projectId: string, enabled: boolean) {
  await db.setSetting(key(projectId), enabled)
  changed(projectId)
}

const lessonRow = (x: any): Lesson => ({
  id: x.id, projectId: x.project_id, cycleId: x.cycle_id, title: x.title, body: x.body, status: x.status,
  kind: x.kind ?? 'know', situation: x.situation ?? '', auto: !!x.auto,
  confirmations: x.confirmations, violations: x.violations, at: x.created_at.getTime(),
  origin: x.c_ws ? { workspaceId: x.c_ws, branch: x.c_branch, messageId: x.c_msg, model: x.c_model, run: x.c_title } : null
})
const LESSONS = `select l.*, c.workspace_id as c_ws, c.message_id as c_msg, c.model as c_model, c.title as c_title, w.branch as c_branch
  from learning_lessons l left join learning_cycles c on c.id=l.cycle_id left join workspaces w on w.id=c.workspace_id`

export async function learningState(projectId: string): Promise<LearningState> {
  const [c, l] = await Promise.all([
    pool.query(
      `select c.*, w.branch from learning_cycles c join workspaces w on w.id=c.workspace_id
       where c.project_id=$1 order by c.created_at desc limit 60`,
      [projectId]
    ),
    pool.query(`${LESSONS} where l.project_id=$1 and l.status <> 'rejected' order by l.created_at desc limit 300`, [projectId])
  ])
  const lessons = l.rows.map(lessonRow)
  const cycles: LearningCycle[] = c.rows.map((x) => ({
    id: x.id, projectId: x.project_id, workspaceId: x.workspace_id, branch: x.branch, messageId: x.message_id,
    model: x.model, status: x.status, outcome: x.outcome, title: x.title, conclusion: x.conclusion, signals: x.signals,
    problem: x.problem ?? '', fix: x.fix ?? '',
    confirmed: x.confirmed, violated: x.violated, at: x.created_at.getTime(),
    lessons: lessons.filter((s) => s.cycleId === x.id)
  }))
  // Discarded lessons still show on their cycle, greyed out.
  const rejected = await pool.query(`${LESSONS} where l.project_id=$1 and l.status='rejected' and l.cycle_id = any($2)`, [
    projectId, cycles.map((x) => x.id)
  ])
  for (const r of rejected.rows.map(lessonRow)) cycles.find((x) => x.id === r.cycleId)?.lessons.push(r)
  return { projectId, enabled: await isEnabled(projectId), cycles, lessons: lessons.filter((s) => s.status === 'active' || s.status === 'retired'), loops: await loopReviews(projectId) }
}

/**
 * For the system prompt of every run in the project, pipelines included: every lesson the user kept, the ones broken before first.
 * The agent's own technical notes are many: they stay out of the context, behind the search tool.
 */
export async function lessonsRule(projectId: string): Promise<string> {
  const on = await isEnabled(projectId)
  const r = await pool.query(
    `select title, kind, situation, auto, violations from learning_lessons where project_id=$1 and status='active'
     order by violations desc, confirmations desc, created_at`,
    [projectId]
  )
  const kept = r.rows.filter((x) => !x.auto)
  // Auto-learning off: what the user wrote or kept still holds, the agent's own notes don't
  const notes = on ? r.rows.length - kept.length : 0
  return [
    kept.length &&
      'LESSONS OF THE USER in this project. They are rules, not advice: breaking one is a serious failure. They hold for the whole work: follow every one that applies, ' +
        'after changing anything call mcp__cm2__lessons_check before your last message, and put the ones that apply in the brief of each subagent (it does not see this list):\n' +
        kept.map((x) => `- ${KIND_WORD[x.kind as LessonKind] ?? ''}${x.title}${x.situation ? ` (when ${x.situation})` : ''}${x.violations ? ` [BROKEN ${x.violations} TIMES BEFORE: not again]` : ''}`).join('\n'),
    (await freshRules(projectId)),
    notes &&
      `TECHNICAL NOTES from earlier runs: ${notes} stored. Before starting a task, call mcp__cm2__lessons_search with a few words about what you are about to do ` +
        '(area, file, kind of change) and follow the ones that apply.'
  ]
    .filter(Boolean)
    .join('\n\n')
}

/**
 * What a custom agent learned while it was at work, in any project: it follows the agent wherever it's called.
 * Only the lessons the user approved (not the technical notes, which belong to their project).
 */
export async function agentLessons(handle: string): Promise<string> {
  const r = await pool.query(
    `select l.title, l.kind, l.situation, p.name as project from learning_lessons l join projects p on p.id=l.project_id
      where l.agent_handle=$1 and l.status='active' and not l.auto order by l.confirmations - l.violations desc, l.created_at limit 12`,
    [handle]
  )
  if (!r.rows.length) return ''
  return `What @${handle} learned on earlier work (approved by the user; follow it):\n` +
    r.rows.map((x) => `- ${KIND_WORD[x.kind as LessonKind] ?? ''}${x.title}${x.situation ? ` (when ${x.situation})` : ''} [${x.project}]`).join('\n')
}

/** Start of the refusal that hands an agent the lessons (lessonGate.ts): not an error of the run */
export const NOT_YET = 'NOT DONE YET:'
export const KIND_WORD: Record<LessonKind, string> = { always: 'ALWAYS: ', never: 'NEVER: ', know: '' }

/*
 * What the user says once holds for good. Every message and every answer of theirs that may lay down a rule is written to
 * disk as it arrives (learning_inbox), whatever happens to the run; a small model then turns it into a lesson, in use at
 * once. Until it has, the agents get the user's own words. A failure is tried again: a rule leaves the inbox only as a
 * lesson, or as "no rule in here".
 */
export async function hearUser(ws: Workspace, id: string, said: string, context = '') {
  try {
    if (!statesRule(said) || !(await isEnabled(ws.projectId))) return
    await pool.query('insert into learning_inbox(id, project_id, said, context) values($1,$2,$3,$4) on conflict (id) do nothing', [
      id, ws.projectId, said.slice(0, 4000), context.slice(0, 1000)
    ])
    void drainRules()
  } catch (e) {
    console.warn('[learning] inbox', e)
  }
}
/** The answers to the agent's questions ("- question → answer"): only the user's side can hold a rule. */
export const hearAnswer = (ws: Workspace, id: string, text: string) =>
  statesRule(text.split('\n').map((l) => l.slice(l.lastIndexOf(' → ') + 1)).join('\n')) ? hearUser(ws, id, text) : Promise.resolve()

/** Said in the last day and not a lesson yet: in the user's words */
export async function freshRules(projectId: string): Promise<string> {
  const r = await pool.query(`select said from learning_inbox where project_id=$1 and done_at is null and at > now() - interval '1 day' order by at desc limit 8`, [projectId])
  if (!r.rows.length) return ''
  return 'JUST SAID BY THE USER, any standing rule in it holds from now on:\n' + r.rows.map((x) => `- "${String(x.said).replace(/\s+/g, ' ').slice(0, 500)}"`).join('\n')
}

let draining: Promise<void> | null = null
let again = false
export function drainRules(): Promise<void> {
  if (draining) return (again = true), draining
  draining = (async () => {
    do {
      again = false
      const failed: string[] = []
      for (;;) {
        const next = await pool.query(`select project_id from learning_inbox where done_at is null and tries < 8 and not (project_id = any($1)) order by at desc limit 1`, [failed])
        if (!next.rows[0]) break
        const p = next.rows[0].project_id as string
        const items = (await pool.query(`select id, said, context, at from learning_inbox where project_id=$1 and done_at is null and tries < 8 order by at limit 8`, [p])).rows
        const ids = items.map((x) => x.id)
        try {
          // An answer that can't be read is asked for once more
          await learnRules(p, items).catch(() => learnRules(p, items))
          await pool.query('update learning_inbox set done_at=now() where id = any($1)', [ids])
        } catch (e) {
          // Tried again with the next message, at the next launch and every ten minutes
          await pool.query('update learning_inbox set tries=tries+1 where id = any($1)', [ids])
          console.warn('[learning] rules', e)
          failed.push(p)
          continue
        }
        changed(p)
      }
    } while (again)
  })()
    .catch((e) => console.warn('[learning] rules', e))
    .finally(() => (draining = null))
  return draining
}

async function learnRules(projectId: string, items: { said: string; context: string; at: Date }[]) {
  const known = (await pool.query(`select id, title, status from learning_lessons where project_id=$1 and not auto order by created_at`, [projectId])).rows
  const prompt =
    'Below is what a user told their coding agent in one project, oldest first. Find the STANDING RULES in it: what the agent must always do, never do or keep in mind from now on, in every later task. ' +
    'The user may be angry or swear: read through it, the rule underneath counts. "I told you never to X" is the rule "never X". ' +
    'NOT rules: an instruction for the task at hand only (what to build, fix or change now), a question, a complaint with no lasting instruction, how the product must look or behave in one place ("this button must always stay visible", "never show X on that page"): that is the work itself, even with "always" or "never" in it, ' +
    'limits an instruction sets for that one piece of work. Most texts hold no rule: then return none. Never invent or widen one. ' +
    'In lines like "- question → answer" only what follows the arrow is the user\'s; text they pasted (logs, a plan, the agent\'s own words) is not theirs either.\n' +
    'Write each rule as one full sentence, faithful and exactly as strict as they said it, in the language they used, without insults, with no reference to "this chat" or the task. Rules that say the same thing are ONE rule: return it once, in its strictest wording. ' +
    'When a later text changes an earlier one, only the later holds.\n' +
    'Known lessons are listed. The rule is already there, whatever its status: give its id in "same_as" (and in "title" the wording that is stricter or clearer). ' +
    'The user takes a known one back: put its id in "withdrawn".\n' +
    'Reply with JSON only, no code fences: {"rules":[{"n": number of the text, "kind":"always|never|know","title":"…","situation":"when it applies, a few words, or empty if always","why":"what the user said, one short sentence","same_as":null}],"withdrawn":[]}\n\n' +
    `Known lessons:\n${known.map((l) => `${l.id} [${l.status}]: ${l.title}`).join('\n') || '(none)'}\n\n` +
    items.map((x, i) => `--- ${i + 1}\n${x.context ? `(the agent had said: ${x.context})\n` : ''}${x.said}`).join('\n\n')
  const out = await haiku(prompt)
  const v: any = JSON.parse(out.slice(out.indexOf('{'), out.lastIndexOf('}') + 1))
  if (!Array.isArray(v.rules)) throw new Error('no rules in the answer')
  const by = new Map(known.map((l) => [l.id as string, l]))
  const back: string[] = (Array.isArray(v.withdrawn) ? v.withdrawn : []).map(String).filter((x: string) => by.has(x))
  for (const r of v.rules) {
    // Taken back: it goes out as it was written, and saying so isn't breaking it
    if (back.includes(String(r?.same_as ?? ''))) continue
    const title = String(r?.title ?? '').trim().slice(0, 300)
    if (!title) continue
    const kind: LessonKind = ['always', 'never', 'know'].includes(r.kind) ? r.kind : 'always'
    const said = items[Number(r.n) - 1]
    const old = by.get(String(r.same_as ?? '')) ?? known.find((l) => l.title.trim().toLowerCase() === title.toLowerCase())
    const live = !!said && Date.now() - said.at.getTime() < 86_400_000
    // Switched off by the user: an old message doesn't bring it back, only saying it again does
    if (old?.status === 'retired' && !live) continue
    if (old) {
      // Said again: back in use if it wasn't, and if it was, the user had to repeat it – it had been broken
      const repeated = old.status === 'active' && live
      await pool.query(`update learning_lessons set status='active', title=$2, kind=$3, violations=violations+$4 where id=$1`, [old.id, title, kind, repeated ? 1 : 0])
    } else {
      const id = randomUUID()
      await pool.query(`insert into learning_lessons(id, project_id, title, body, kind, situation, status) values($1,$2,$3,$4,$5,$6,'active')`, [
        id, projectId, title, String(r.why ?? '').slice(0, 400), kind, String(r.situation ?? '').slice(0, 200)
      ])
      known.push({ id, title, status: 'active' })
    }
  }
  if (back.length) await pool.query(`update learning_lessons set status='retired' where id = any($1)`, [back])
}

/** On launch: what the user said before this existed (once), rules still waiting, reviews that failed in the last week. */
export async function resumeLearning() {
  try {
    if (!(await db.getSetting<boolean>('learn:history1'))) {
      const msgs = await pool.query(
        `select m.id, m.body->>'text' as said, w.project_id, to_timestamp((m.body->>'at')::float8/1000) as at from messages m join workspaces w on w.id=m.workspace_id
          where m.body->>'role'='user' and m.body->>'rewrittenBy' is null and m.body->>'notice' is null and length(m.body->>'text') < 2500`
      )
      const asks = await pool.query(
        `select b->>'id' as id, b->>'answer' as said, w.project_id, to_timestamp((m.body->>'at')::float8/1000) as at from messages m join workspaces w on w.id=m.workspace_id,
          jsonb_array_elements(case when jsonb_typeof(m.body->'blocks')='array' then m.body->'blocks' else '[]' end) b
          where m.body->>'role'='assistant' and b->>'kind'='ask' and b->>'answer' is not null`
      )
      const seen = new Set<string>()
      for (const x of [...msgs.rows, ...asks.rows]) {
        const own = String(x.said ?? '').split('\n').map((l) => (l.startsWith('- ') ? l.slice(l.lastIndexOf(' → ') + 1) : l)).join('\n')
        // A forked chat holds copies of the messages before it
        const k = `${x.project_id} ${x.said}`
        if (!statesRule(own) || seen.has(k) || !(await isEnabled(x.project_id))) continue
        seen.add(k)
        await pool.query('insert into learning_inbox(id, project_id, said, at) values($1,$2,$3,$4) on conflict (id) do nothing', [x.id, x.project_id, x.said, x.at])
      }
      await db.setSetting('learn:history1', true)
    }
    await pool.query('update learning_inbox set tries=0 where done_at is null')
    await drainRules()
    const failed = await pool.query(`select id from learning_cycles where status in ('failed','running') and created_at > now() - interval '7 days' and created_at < now() - interval '5 minutes' order by created_at limit 10`)
    for (const c of failed.rows) await retry(c.id)
  } catch (e) {
    console.warn('[learning] resume', e)
  }
}
export const startLearning = () => {
  setTimeout(() => void resumeLearning(), 8000)
  setInterval(() => void drainRules(), 10 * 60_000)
}

/** A short question to the small model: no tools, no session. */
const haiku = (prompt: string, cwd?: string) =>
  new Promise<string>((ok, fail) => {
    const child = execFile(
      bin('claude'),
      ['-p', '--model', 'haiku', '--output-format', 'text', '--tools', '', '--strict-mcp-config', '--setting-sources', 'project,local', '--disable-slash-commands', '--no-session-persistence', ...notesArgs(cwd)],
      { ...(cwd ? { cwd } : {}), env: shellEnv(), maxBuffer: 4 * 1024 * 1024, timeout: 120_000 },
      (err, stdout, stderr) => (err ? fail(new Error(reviewError(err, String(stderr || stdout || '')))) : ok(String(stdout)))
    )
    child.stdin?.end(prompt)
  })

/** Run a failed review again. */
export async function retry(cycleId: string) {
  const r = await pool.query(`select workspace_id, message_id, model as cmodel from learning_cycles where id=$1`, [cycleId])
  const row = r.rows[0]
  if (!row) return
  const ws = await db.workspace(row.workspace_id)
  const msg = ws && (await db.messages(ws.id)).find((m) => m.id === row.message_id)
  if (!ws || !msg || msg.role !== 'assistant') return
  await pool.query('delete from learning_cycles where id=$1', [cycleId])
  changed(ws.projectId)
  await afterRun(ws, msg, row.cmodel ?? '')
}

export async function decide(lessonId: string, keep: boolean) {
  const r = await pool.query(`update learning_lessons set status=$2 where id=$1 and status='proposed' returning project_id, cycle_id`, [
    lessonId, keep ? 'active' : 'rejected'
  ])
  const row = r.rows[0]
  if (!row) return
  if (row.cycle_id)
    await pool.query(
      `update learning_cycles set status='done' where id=$1 and status='needs_you'
       and not exists (select 1 from learning_lessons where cycle_id=$1 and status='proposed')`,
      [row.cycle_id]
    )
  changed(row.project_id)
}

/** The user writes their own lesson instead of the proposed one: it replaces it and is in use right away. */
export async function custom(lessonId: string, text: string) {
  const r = await pool.query(
    `update learning_lessons set title=$2, body='', kind='always', situation='', status='active' where id=$1 and status='proposed' returning project_id, cycle_id`,
    [lessonId, text.trim().slice(0, 300)]
  )
  const row = r.rows[0]
  if (!row) return
  if (row.cycle_id)
    await pool.query(
      `update learning_cycles set status='done' where id=$1 and status='needs_you'
       and not exists (select 1 from learning_lessons where cycle_id=$1 and status='proposed')`,
      [row.cycle_id]
    )
  changed(row.project_id)
}

/** A project's lessons, the discarded ones only when asked for. */
export async function listLessons(projectId: string, status?: LessonStatus): Promise<Lesson[]> {
  const r = await pool.query(`${LESSONS} where l.project_id=$1 and ${status ? 'l.status=$2' : "l.status <> 'rejected'"} order by l.created_at desc`, [projectId, ...(status ? [status] : [])])
  return r.rows.map(lessonRow)
}

export async function lesson(id: string): Promise<Lesson | null> {
  const r = await pool.query(`${LESSONS} where l.id=$1`, [id])
  return r.rows[0] ? lessonRow(r.rows[0]) : null
}

/** Yes or no to a lesson, whatever it is now: a proposed one is kept or discarded, one already decided goes in or out of use. */
export async function approve(id: string, yes: boolean): Promise<Lesson | null> {
  const l = await lesson(id)
  if (!l) return null
  if (l.status === 'proposed') await decide(id, yes)
  else if (l.status !== 'rejected') await setStatus(id, yes ? 'active' : 'retired')
  else if (yes) {
    await pool.query(`update learning_lessons set status='active' where id=$1 and status='rejected'`, [id])
    changed(l.projectId)
  }
  return lesson(id)
}

/** A lesson written by the user, in use right away. One with the same words is put back in use instead of doubled. */
export async function create(projectId: string, x: { title: string; kind: LessonKind; situation: string; body: string }): Promise<{ lesson: Lesson; existed: boolean }> {
  const title = x.title.trim().slice(0, 300)
  const old = (await pool.query(`select id from learning_lessons where project_id=$1 and not auto and lower(trim(title))=lower($2) limit 1`, [projectId, title])).rows[0]
  if (old) return { lesson: (await approve(old.id, true))!, existed: true }
  const id = randomUUID()
  await pool.query(`insert into learning_lessons(id, project_id, title, body, kind, situation, status) values($1,$2,$3,$4,$5,$6,'active')`, [
    id, projectId, title, x.body.trim().slice(0, 400), x.kind, x.situation.trim().slice(0, 200)
  ])
  changed(projectId)
  return { lesson: (await lesson(id))!, existed: false }
}

export async function setStatus(lessonId: string, status: 'active' | 'retired') {
  const r = await pool.query(`update learning_lessons set status=$2 where id=$1 and status in ('active','retired') returning project_id`, [lessonId, status])
  if (r.rows[0]) changed(r.rows[0].project_id)
}

export async function remove(lessonId: string) {
  // Still waiting for an answer: its review must not go on waiting for it
  await decide(lessonId, false)
  const r = await pool.query(`delete from learning_lessons where id=$1 returning project_id`, [lessonId])
  if (r.rows[0]) changed(r.rows[0].project_id)
}

function signalsOf(msg: Extract<Message, { role: 'assistant' }>): RunSignals {
  const tools = msg.blocks.filter((b): b is Extract<Block, { kind: 'tool' }> => b.kind === 'tool')
  const failed = tools.filter((t) => t.status === 'error' && !String(t.result ?? '').includes(NOT_YET))
  const cmd = (t: Extract<Block, { kind: 'tool' }>) => String((t.input as any)?.command ?? '')
  const t = msg.tokens
  return {
    tools: tools.length,
    toolErrors: failed.length,
    failedCommands: failed.filter((x) => x.name === 'Bash').map((x) => cmd(x).split('\n')[0].slice(0, 160)).slice(0, 6),
    filesEdited: new Set(tools.map((x) => x.file?.path).filter(Boolean)).size,
    commits: tools.filter((x) => x.name === 'Bash' && x.status === 'success' && /\bgit\s+commit\b/.test(cmd(x))).length,
    ms: Date.now() - msg.at,
    tokens: t ? t.input + t.output + t.cacheRead : 0,
    cost: msg.cost ?? null,
    error: msg.error ?? null,
    interrupted: !!msg.interrupted,
    asked: msg.blocks.some((b) => b.kind === 'ask')
  }
}

const textOf = (m: Message) => (m.role === 'user' ? m.text : m.blocks.filter((b) => b.kind === 'text').map((b: any) => b.text).join('\n'))

/** A short trace of what the agent did: enough for the reviewer, far less than the transcript. */
function trace(msg: Extract<Message, { role: 'assistant' }>): string {
  const out: string[] = []
  for (const b of msg.blocks) {
    if (b.kind !== 'tool' || (b.status === 'error' && String(b.result ?? '').includes(NOT_YET))) continue
    const i: any = b.input ?? {}
    const what = b.file?.path ?? i.command?.split('\n')[0] ?? i.pattern ?? i.query ?? i.url ?? i.title ?? ''
    const res = b.status === 'error' ? ` → ERROR: ${String(b.result ?? '').slice(0, 200).replace(/\s+/g, ' ')}` : ''
    out.push(`${b.name}${what ? ` ${String(what).slice(0, 140)}` : ''}${res}`)
  }
  return out.slice(-60).join('\n')
}

const running = new Map<string, Promise<void>>()

/**
 * Called when a run ends. Skips runs that did nothing (plain answers) and projects with learning off.
 * Runs in the background: never delays or breaks the chat.
 */
export async function afterRun(ws: Workspace, msg: Extract<Message, { role: 'assistant' }>, model: string) {
  if (!(await isEnabled(ws.projectId))) return
  const signals = signalsOf(msg)
  if (signals.tools === 0 && !signals.error) return
  // Not signed in: nothing ran, and the sign-in starts on its own.
  if (signals.error && LOGIN_NEEDED.test(signals.error)) return
  // One review at a time per chat; the next ones wait, none is skipped
  while (running.has(ws.id)) await running.get(ws.id)
  let over = () => {}
  running.set(ws.id, new Promise<void>((ok) => (over = ok)))
  const id = randomUUID()
  try {
    const history = await db.messages(ws.id)
    const at = history.findIndex((m) => m.id === msg.id)
    const before = history.slice(0, at < 0 ? history.length : at)
    const prompt = [...before].reverse().find((m) => m.role === 'user')
    // What the user said in this run: the request and what they answered to the agent's questions
    const answers = msg.blocks.flatMap((b) => (b.kind === 'ask' && b.answer ? [b.answer] : [])).join('\n')
    const prev = [...before].reverse().find((m) => m.role === 'assistant' && m.id !== msg.id)
    const title = (prompt ? textOf(prompt) : 'Run').replace(/\s+/g, ' ').slice(0, 90)
    // The custom agent at work in this run (called with @handle): what is learned here becomes its own too
    const mentioned = [...(prompt ? textOf(prompt) : '').matchAll(/(?:^|[\s(])@([a-z0-9_]{2,40})\b/gi)].map((m) => m[1].toLowerCase())
    const agentHandle = mentioned.length
      ? ((await pool.query('select handle from agents where custom and lower(handle) = any($1) limit 1', [mentioned])).rows[0]?.handle ?? null)
      : null
    await pool.query(
      `insert into learning_cycles(id, project_id, workspace_id, message_id, title, signals, model) values($1,$2,$3,$4,$5,$6,$7)`,
      [id, ws.projectId, ws.id, msg.id, title, JSON.stringify(signals), model]
    )
    changed(ws.projectId)

    const active = await pool.query(`select id, title, body, status from learning_lessons where project_id=$1 and status in ('active','proposed')`, [ws.projectId])
    const ids = new Set(active.rows.map((x) => x.id))
    const review = await reflect({
      request: prompt ? textOf(prompt) : '',
      answers,
      previous: prev ? textOf(prev).slice(-1200) : '',
      reply: textOf(msg).slice(-2500),
      trace: trace(msg),
      signals,
      lessons: active.rows
    }, ws.worktreePath)

    // Discarded ones count too: what the user said no to doesn't come back.
    const known = (await pool.query(`select title from learning_lessons where project_id=$1`, [ws.projectId])).rows.map((a) => a.title as string)
    const fresh: Review['lessons'] = []
    for (const l of review.lessons) {
      if (!l.title || fresh.length >= 3) continue
      // Same lesson in other words, already proposed or kept in an earlier cycle: not again.
      if ([...known, ...fresh.map((f) => f.title)].some((k) => similar(k, l.title))) continue
      fresh.push(l)
    }
    for (const l of fresh)
      await pool.query(`insert into learning_lessons(id, project_id, cycle_id, title, body, kind, situation, agent_handle) values($1,$2,$3,$4,$5,$6,$7,$8)`, [
        randomUUID(), ws.projectId, id, l.title.slice(0, 160), (l.body ?? '').slice(0, 400), l.kind, (l.situation ?? '').slice(0, 200), agentHandle
      ])
    // Technical notes: for the agent, kept without asking (they retire on their own if proved wrong).
    for (const n of review.notes.filter((n) => !known.some((k) => similar(k, n.title))))
      await pool.query(`insert into learning_lessons(id, project_id, cycle_id, title, body, kind, status, auto) values($1,$2,$3,$4,$5,'know','active',true)`, [
        randomUUID(), ws.projectId, id, n.title.slice(0, 160), (n.body ?? '').slice(0, 400)
      ])
    const confirmed = review.confirmed.filter((x) => ids.has(x))
    const violated = review.violated.filter((x) => ids.has(x) && !confirmed.includes(x))
    if (confirmed.length) {
      await pool.query('update learning_lessons set confirmations=confirmations+1 where id = any($1)', [confirmed])
      // A proposed lesson two later runs showed the need for again: in use on its own, the user can still take it out.
      const kept = await pool.query(
        `update learning_lessons set status='active' where id = any($1) and status='proposed' and confirmations >= $2 returning cycle_id`,
        [confirmed, AUTO_KEEP]
      )
      for (const c of new Set(kept.rows.map((x) => x.cycle_id).filter(Boolean)))
        await pool.query(
          `update learning_cycles set status='done' where id=$1 and status='needs_you'
           and not exists (select 1 from learning_lessons where cycle_id=$1 and status='proposed')`,
          [c]
        )
    }
    if (violated.length) {
      await pool.query('update learning_lessons set violations=violations+1 where id = any($1)', [violated])
      // Proved wrong more often than right: out of the prompt.
      await pool.query(`update learning_lessons set status='retired' where id = any($1) and status='active' and auto and violations >= 2 and violations > confirmations`, [violated])
    }
    // Nothing waits for ever, and nothing learned is lost: a proposed lesson that two later runs have gone by goes in use.
    // Only the user discards one.
    const settled = await pool.query(
      `update learning_lessons l set status = 'active'
        where l.project_id=$1 and l.status='proposed' and not l.auto
          and (select count(*) from learning_cycles c where c.project_id=l.project_id and c.created_at > l.created_at and c.id <> l.cycle_id) >= $2
        returning l.cycle_id`,
      [ws.projectId, AUTO_KEEP]
    )
    for (const c of new Set(settled.rows.map((x) => x.cycle_id).filter(Boolean)))
      await pool.query(
        `update learning_cycles set status='done' where id=$1 and status='needs_you'
         and not exists (select 1 from learning_lessons where cycle_id=$1 and status='proposed')`,
        [c]
      )
    const status: CycleStatus = fresh.length ? 'needs_you' : 'done'
    await pool.query(
      `update learning_cycles set status=$2, outcome=$3, title=$4, conclusion=$5, confirmed=$6, violated=$7, problem=$8, fix=$9 where id=$1`,
      [id, status, review.outcome, (review.title || title).slice(0, 120), review.conclusion.slice(0, 500), confirmed, violated, review.problem.slice(0, 400), fresh.length ? review.fix.slice(0, 400) : '']
    )
  } catch (e: any) {
    await pool.query(`update learning_cycles set status='failed', conclusion=$2 where id=$1`, [id, String(e?.message ?? e).slice(0, 300)]).catch(() => {})
  } finally {
    running.delete(ws.id)
    over()
    changed(ws.projectId)
  }
}

type Review = {
  title: string
  outcome: 'success' | 'partial' | 'failed'
  conclusion: string
  problem: string
  fix: string
  lessons: { title: string; body?: string; kind: LessonKind; situation?: string }[]
  notes: { title: string; body?: string }[]
  confirmed: string[]
  violated: string[]
}

async function reflect(
  r: { request: string; answers: string; previous: string; reply: string; trace: string; signals: RunSignals; lessons: { id: string; title: string; body: string; status: string }[] },
  cwd: string
): Promise<Review> {
  const lang = await reportLanguageRule()
  const prompt =
    'You review one run of a coding agent so it gets better at this project over time. Two outputs:\n\n' +
    'LESSONS go to the user, who decides to keep or discard each one. The user does not read the code: a lesson must be something ' +
    'they can judge from their own experience of working with the agent. Only three sorts:\n' +
    '1. interaction: how this user wants to work with the agent: what they corrected, repeated, rejected or praised; when to ask them and when not; ' +
    'how they like answers, reports and choices (e.g. "Ask before changing the site menu or removing a page", "Show the result in the browser before saying it is done").\n' +
    '2. context: what the project is, who it is for, what matters to the user in it, decisions they made ' +
    '(e.g. "The portal is for elderly readers: text stays large and simple").\n' +
    '3. operating: a change in HOW the agent works that saves retries, time or money, described by its effect ' +
    '(e.g. "Check the pages on a phone width before closing a layout task", "Sync with the remote main before merging").\n' +
    'Good lessons, in the user\'s own words: "Test every interface at several widths: phone, tablet, laptop, wide screen"; ' +
    '"Stay faithful to the design system when building"; "Before creating a page, reuse the layout of the existing ones". ' +
    'A bad lesson: "That code must move to package.json or it performs badly" (technical: the user can\'t judge it, it is a note). ' +
    'Never a lesson about how a library, a config file, a build tool or the code works: the user cannot judge it. ' +
    'No file names, settings or code in a lesson. Write each as what the agent will do differently, in words the user would use. ' +
    'Zero lessons is the normal, good answer: almost every run ends with none. A run that fixed a bug, investigated a problem, ' +
    'took a few tries or asked the user before a risky step is ordinary work, NOT a lesson. ' +
    'Propose one only when (a) the user corrected the agent, repeated a request or showed they were unhappy with how it worked, ' +
    'or (b) the same mistake already happened in earlier runs (see the existing lessons), and only if it changes how the agent works with this user from now on. ' +
    'Never a lesson that restates a rule the agent already follows (asking before production, merges or deploys). At most 3, only for separate things. ' +
    'A standing rule the user said in their own words ("never …", "always …", "from now on …") is saved on its own elsewhere: don\'t propose it here. ' +
    'Handing a change to a loop (a pipeline with checks) is how the user wants every change done: never propose doing changes directly or skipping loops. ' +
    'Never propose a lesson that says the same thing as an existing one below, even in other words or more precisely: ' +
    'if the run shows it again, list that lesson as confirmed instead.\n\n' +
    'NOTES are for the agent only and are saved without asking: technical facts about this project it had to discover the hard way ' +
    '(commands, paths, config quirks, how a tool behaves here). At most 2, only when they would save real time next run.\n\n' +
    'Also say which of the existing lessons this run confirmed (followed and it helped) or violated (ignored, or proved wrong). ' +
    'A lesson marked [proposed] is still waiting for the user: it counts as confirmed when this run shows the same need again ' +
    '(the same correction, the same mistake, or following it would have saved time).\n\n' +
    'Everything except NOTES is read by the user, who did not watch the run: plain words, no jargon, no ids, no tool names. ' +
    `${lang}\n` +
    'Reply with JSON only, no code fences:\n' +
    '{"title": "what the user asked for, as a short plain phrase (under 10 words)", "outcome": "success|partial|failed", ' +
    '"problem": "what went wrong or cost time in this run, from the user\'s point of view (the first mistake, the wrong assumption, the correction the user had to make). Empty string if nothing went wrong.", ' +
    '"fix": "what will be different in the next runs if the user keeps the lessons below, in one sentence. Empty string if no lessons.", ' +
    '"conclusion": "one plain sentence: how the run went", ' +
    '"lessons": [{"kind": "always|never|know", "title": "the lesson, one full sentence about what the agent will do (always/never) or must keep in mind (know)", ' +
    '"situation": "when it applies, a few words", "body": "why: what happened in this run that shows it, one sentence the user recognizes"}], ' +
    '"notes": [{"title": "the technical fact, one sentence", "body": "where it showed up"}], ' +
    '"confirmed": ["lesson id"], "violated": ["lesson id"]}\n\n' +
    `Existing lessons:\n${r.lessons.map((l) => `${l.id}: ${l.status === 'proposed' ? '[proposed] ' : ''}${l.title}${l.body ? ` (${l.body})` : ''}`).join('\n') || '(none)'}\n\n` +
    (r.previous ? `Agent's previous reply (before this request):\n${r.previous}\n\n` : '') +
    `User request:\n${r.request.slice(0, 3000)}\n\n` +
    (r.answers ? `What the user answered to the agent's questions during the run:\n${r.answers.slice(0, 2000)}\n\n` : '') +
    `Signals: ${JSON.stringify(r.signals)}\n\n` +
    `What the agent did (tool calls):\n${r.trace || '(nothing)'}\n\n` +
    `Agent's final reply:\n${r.reply}`
  const out = await new Promise<string>((ok, fail) => {
    const child = execFile(
      bin('claude'),
      ['-p', '--model', 'haiku', '--output-format', 'text', '--tools', '', '--strict-mcp-config', '--setting-sources', 'project,local', '--disable-slash-commands', '--no-session-persistence', ...notesArgs(cwd)],
      { cwd, env: shellEnv(), maxBuffer: 4 * 1024 * 1024, timeout: 120_000 },
      (err, stdout, stderr) => (err ? fail(new Error(reviewError(err, String(stderr || stdout || '')))) : ok(String(stdout)))
    )
    child.stdin?.end(prompt)
  })
  const json = out.slice(out.indexOf('{'), out.lastIndexOf('}') + 1)
  const v: any = JSON.parse(json)
  const arr = (x: unknown) => (Array.isArray(x) ? x.map(String) : [])
  return {
    title: String(v.title ?? ''),
    outcome: ['success', 'partial', 'failed'].includes(v.outcome) ? v.outcome : 'partial',
    conclusion: String(v.conclusion ?? ''),
    problem: String(v.problem ?? ''),
    fix: String(v.fix ?? ''),
    lessons: Array.isArray(v.lessons)
      ? v.lessons
          .filter((l: any) => l && typeof l.title === 'string')
          .map((l: any) => ({ title: l.title, body: l.body, situation: l.situation, kind: ['always', 'never', 'know'].includes(l.kind) ? l.kind : 'know' }))
      : [],
    notes: Array.isArray(v.notes) ? v.notes.filter((n: any) => n && typeof n.title === 'string' && n.title.trim()).slice(0, 2) : [],
    confirmed: arr(v.confirmed),
    violated: arr(v.violated)
  }
}

/** The reviewer's failure, in words the user can act on. */
function reviewError(err: any, out: string): string {
  if (err?.killed || err?.signal === 'SIGTERM') return 'The review took more than 2 minutes and was stopped.'
  if (LOGIN_NEEDED.test(out)) return "Claude isn't signed in, so the review couldn't run."
  if (err?.code === 'ENOENT') return "The Claude CLI wasn't found."
  const last = out.trim().split('\n').filter(Boolean).slice(-2).join(' ')
  return last ? `The reviewer stopped: ${last.slice(0, 220)}` : `The reviewer stopped with no message (exit code ${err?.code ?? '?'}).`
}

const STOP = new Set('the a an and or of to in on for with is are be it its this that when before after not non il lo la le gli i un una e o di da in su per con che del della dei delle al alla prima dopo sempre mai'.split(' '))
const words = (s: string) => new Set(s.toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '').split(/[^a-z0-9]+/).filter((w) => w.length > 2 && !STOP.has(w)))
/** Two lessons saying the same thing: most of the meaningful words in common. */
export function similar(a: string, b: string): boolean {
  if (a.trim().toLowerCase() === b.trim().toLowerCase()) return true
  const x = words(a), y = words(b)
  if (!x.size || !y.size) return false
  let common = 0
  for (const w of x) if (y.has(w)) common++
  return common / Math.min(x.size, y.size) >= 0.6
}

/**
 * Once per project, for lessons proposed before the rules above: drop the ones that repeat another lesson,
 * and turn the technical ones (that the user can't judge) into the agent's own notes.
 */
export async function tidyAll() {
  const r = await pool.query(`select distinct project_id from learning_lessons where status='proposed'`)
  for (const { project_id } of r.rows) {
    const flag = `learn:tidy1:${project_id}`
    if (await db.getSetting<boolean>(flag)) continue
    try {
      await tidy(project_id)
      await db.setSetting(flag, true)
    } catch { /* tried again next launch */ }
  }
}

async function tidy(projectId: string) {
  const all = (await pool.query(`select id, title, body, status from learning_lessons where project_id=$1 order by created_at`, [projectId])).rows
  const seen: string[] = all.filter((l) => l.status !== 'proposed').map((l) => l.title)
  const keep: { id: string; title: string; body: string }[] = []
  for (const l of all.filter((x) => x.status === 'proposed')) {
    if (seen.some((s) => similar(s, l.title))) await pool.query('delete from learning_lessons where id=$1', [l.id])
    else (seen.push(l.title), keep.push(l))
  }
  if (keep.length) {
    const prompt =
      'These lessons were proposed to a user who does not read the code. Which ones are technical: about how a library, a config file, ' +
      'a build tool, specific files or the code work, so the user cannot judge them? Lessons about how to work with the user, the project context, ' +
      'or the agent\'s way of working are NOT technical.\n' +
      'Reply with JSON only: {"technical": ["id", ...]}\n\n' +
      keep.map((l) => `${l.id}: ${l.title}${l.body ? ` (${l.body})` : ''}`).join('\n')
    const out = await new Promise<string>((ok, fail) => {
      const child = execFile(
        bin('claude'),
        ['-p', '--model', 'haiku', '--output-format', 'text', '--tools', '', '--strict-mcp-config', '--setting-sources', 'project,local', '--disable-slash-commands', '--no-session-persistence'],
        { env: shellEnv(), maxBuffer: 1024 * 1024, timeout: 120_000 },
        (err, stdout, stderr) => (err ? fail(new Error(reviewError(err, String(stderr || stdout || '')))) : ok(String(stdout)))
      )
      child.stdin?.end(prompt)
    })
    const ids: string[] = (JSON.parse(out.slice(out.indexOf('{'), out.lastIndexOf('}') + 1)).technical ?? []).map(String)
    const tech = keep.filter((l) => ids.includes(l.id)).map((l) => l.id)
    if (tech.length) await pool.query(`update learning_lessons set status='active', kind='know', auto=true where id = any($1) and status='proposed'`, [tech])
  }
  // Cycles left with nothing to decide are done.
  await pool.query(
    `update learning_cycles c set status='done' where c.project_id=$1 and c.status='needs_you'
     and not exists (select 1 from learning_lessons l where l.cycle_id=c.id and l.status='proposed')`,
    [projectId]
  )
  changed(projectId)
}

/*
 * The brain fills itself: after every run that did something, a short review picks what is worth keeping for the next
 * runs of this project – the problems met and how they were solved, the decisions taken, the facts about the code that
 * cost time to find – and saves them as brain entries (deduplicated). It runs whether Auto-learning is on or off:
 * lessons about the user are Auto-learning's; the brain is the project's memory.
 */
const capturing = new Set<string>()
export async function captureBrain(ws: Workspace, msg: Extract<Message, { role: 'assistant' }>) {
  const signals = signalsOf(msg)
  // Only runs that worked on something (read, ran, edited): a plain answer leaves nothing to remember
  if (signals.tools < 2 || signals.interrupted || (signals.error && LOGIN_NEEDED.test(signals.error))) return
  if (capturing.has(ws.id)) return
  capturing.add(ws.id)
  try {
    const history = await db.messages(ws.id)
    const at = history.findIndex((m) => m.id === msg.id)
    const prompt = [...history.slice(0, at < 0 ? history.length : at)].reverse().find((m) => m.role === 'user')
    const known = (
      await pool.query(
        `select b.title from brain_entries b join workspaces w on w.id=b.workspace_id where w.project_id=$1 order by b.created_at desc limit 200`,
        [ws.projectId]
      )
    ).rows.map((r) => r.title as string)
    const text =
      'You keep the memory ("brain") of a software project that AI agents work on. From the run below, write the entries the NEXT agents of this project need, so they don\'t redo the same investigation or repeat the same mistake. ' +
      'Kinds: "issue" – a problem met (a bug, a failing check, a wrong assumption, something broken) with its cause and, if solved, how (resolved true/false); ' +
      '"decision" – a choice made for this project and why (an approach, a library, a convention, a trade-off the user approved); ' +
      '"lesson" – a fact about this codebase or its tools that cost time to find (where something lives, how a command must be run, a gotcha). ' +
      'Each entry: a title that says the thing itself in one sentence (searchable), and a body with the specifics (files, commands, the cause, the fix). ' +
      'Write what is specific to this project, not general programming advice; skip what is already known (list below). 0 to 4 entries; most runs that fixed or decided something have at least one. ' +
      'Write in the language of the user request. Reply with JSON only, no code fences: {"entries":[{"kind":"issue|decision|lesson","title":"…","body":"…","resolved":true}]}\n\n' +
      `Already in the brain:\n${known.slice(0, 80).map((k) => `- ${k}`).join('\n') || '(nothing)'}\n\n` +
      `User request:\n${(prompt ? textOf(prompt) : '').slice(0, 3000)}\n\n` +
      `What the agent did (tool calls):\n${trace(msg) || '(nothing)'}\n\n` +
      `Agent's final reply:\n${textOf(msg).slice(-3000)}`
    const out = await new Promise<string>((ok, fail) => {
      const child = execFile(
        bin('claude'),
        ['-p', '--model', 'haiku', '--output-format', 'text', '--tools', '', '--strict-mcp-config', '--setting-sources', 'project,local', '--disable-slash-commands', '--no-session-persistence', ...notesArgs(ws.worktreePath)],
        { cwd: ws.worktreePath, env: shellEnv(), maxBuffer: 4 * 1024 * 1024, timeout: 120_000 },
        (err, stdout, stderr) => (err ? fail(new Error(String(stderr || err.message))) : ok(String(stdout)))
      )
      child.stdin?.end(text)
    })
    const v: any = JSON.parse(out.slice(out.indexOf('{'), out.lastIndexOf('}') + 1))
    const fresh: { kind: string; title: string; body: string; resolved: boolean }[] = []
    for (const e of Array.isArray(v.entries) ? v.entries : []) {
      const title = String(e?.title ?? '').trim()
      if (!title || !['issue', 'decision', 'lesson'].includes(e.kind) || fresh.length >= 4) continue
      if ([...known, ...fresh.map((f) => f.title)].some((k) => similar(k, title))) continue
      fresh.push({ kind: e.kind, title: title.slice(0, 200), body: String(e.body ?? '').slice(0, 2000), resolved: e.kind === 'issue' ? !!e.resolved : true })
    }
    for (const e of fresh)
      await pool.query(
        `insert into brain_entries(id, workspace_id, kind, title, body, resolved, severity) values($1,$2,$3,$4,$5,$6,'minor')`,
        ['b_' + randomUUID().slice(0, 8), ws.id, e.kind, e.title, e.body, e.resolved]
      )
  } catch {
    /* the brain review is best effort: a run never fails because of it */
  } finally {
    capturing.delete(ws.id)
  }
}
