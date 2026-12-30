import { bypassOf, bypassText, guardedFile } from '@shared/mainGuard'
import { db, pool } from '../db'
import { registerAppAction } from './browser'
import { freshRules, isEnabled, KIND_WORD, NOT_YET } from './learning'
import { changedFiles, judge, treeOf, type Base, type Finding } from './lessonJudge'
import { log } from '../logger'

/*
 * The lessons are not advice: an agent reads them before it changes anything and answers for each one before it ends.
 *  - before: its first change in a run is refused once, with the lessons as the answer (a subagent gets its own refusal:
 *    it never saw the prompt they are in);
 *  - during: every few minutes of changes it gets them again, so a long job ends as it started;
 *  - after: lessons_check, one verdict per lesson, then a second model that did none of the work holds every piece that
 *    changed against them (lessonJudge.ts). What it finds goes back to the agent; the turn doesn't end on a broken lesson.
 * Claude Code goes through this with hooks. The other CLIs have none: their work is checked when they end (checkAtEnd).
 */

type Row = { id: string; title: string; situation: string; body: string; kind: 'always' | 'never' | 'know'; auto: boolean; violations: number }
type Run = { request: string; /** Agents (the main one is '') that got the lessons, and when */ told: Map<string, number>; edited: boolean; checked: boolean; stops: number; /** Changes since an agent last got the lessons */ since: Map<string, number>; base: Promise<Base | null>; judged?: { tree: string; broken: Finding[] }; rounds: number }
const runs = new Map<string, Run>()
/** again: the same work, sent back to fix what the check found (its start and its rounds stay) */
export function beginLessons(wsId: string, request: string, cwd = '', again = false) {
  const at = Date.now()
  const old = again ? runs.get(wsId) : undefined
  const base = old?.base ?? (cwd ? treeOf(cwd).then((tree) => ({ tree, at }), () => null) : Promise.resolve(null))
  runs.set(wsId, { request, told: new Map(), edited: false, checked: false, stops: 0, since: new Map(), base, judged: old?.judged, rounds: old?.rounds ?? 0 })
  return base
}
const runOf = (wsId: string) => runs.get(wsId) ?? (void beginLessons(wsId, ''), runs.get(wsId)!)

async function lessonsOf(wsId: string): Promise<{ kept: Row[]; notes: Row[]; fresh: string }> {
  const ws = await db.workspace(wsId)
  if (!ws) return { kept: [], notes: [], fresh: '' }
  const r = await pool.query<Row>(
    `select id, title, situation, body, kind, auto, violations from learning_lessons where project_id=$1 and status='active' order by violations desc, confirmations desc, created_at`,
    [ws.projectId]
  )
  // Auto-learning off: the ones the user wrote or kept still hold, the agent's own notes don't
  return { kept: r.rows.filter((x) => !x.auto), notes: (await isEnabled(ws.projectId)) ? r.rows.filter((x) => x.auto) : [], fresh: await freshRules(ws.projectId) }
}

const words = (s: string) => new Set(s.toLowerCase().split(/[^\p{L}\d]+/u).filter((w) => w.length > 3))
/** The technical notes that share the most words with the work at hand */
function relevant(notes: Row[], about: string): Row[] {
  const w = words(about)
  return notes
    .map((x) => ({ x, n: [...words(`${x.title} ${x.situation} ${x.body}`)].filter((k) => w.has(k)).length }))
    .filter((y) => y.n > 1)
    .sort((a, b) => b.n - a.n)
    .slice(0, 8)
    .map((y) => y.x)
}
const line = (x: Row, i: number) => `${i + 1}. ${KIND_WORD[x.kind] ?? ''}${x.title}${x.situation ? ` (when ${x.situation})` : ''}${x.violations ? ` [BROKEN ${x.violations} TIMES BEFORE: not again]` : ''}`

const EDITS = new Set(['Edit', 'Write', 'MultiEdit', 'NotebookEdit'])
/** A command that writes files or history, as far as its text tells */
const WRITES = /\bgit\b[^;&|\n]*\b(commit|merge|push|rebase|cherry-pick|revert|reset|apply|am)\b|\bsed\s+-i|\btee\s|(^|[^0-9&>])>{1,2}\s*[^&\s/]|\b(npm|pnpm|yarn|bun)\s+(i|install|add|remove)\b/

/** An agent gets the lessons again after this long, or this many changes */
const REMIND_MS = 10 * 60_000
const REMIND_CHANGES = 25

/** Before a tool runs: null lets it go, a text refuses it and tells the agent why, a reminder lets it go with the lessons again. */
export async function guardTool(wsId: string, h: { agent_id?: string; tool_name?: string; tool_input?: any }): Promise<string | { remind: string } | null> {
  const tool = String(h.tool_name ?? '')
  const command = String(h.tool_input?.command ?? '')
  const file = String(h.tool_input?.file_path ?? h.tool_input?.notebook_path ?? '')
  if (tool.startsWith('mcp__') && !tool.startsWith('mcp__cm2__')) return bypassText('a connector can\'t merge or write on GitHub branches, use git and gh pr merge')
  const why = command ? bypassOf(command) : null
  if (why) return bypassText(why)
  if (EDITS.has(tool) && guardedFile(file)) return bypassText('git\'s own files and the app\'s checks are never edited')
  if (!EDITS.has(tool) && !WRITES.test(command)) return null

  const run = runOf(wsId)
  const who = String(h.agent_id ?? '')
  const at = run.told.get(who)
  // Calls sent together with the refused one are refused too: none of them had read the lessons
  if (at !== undefined && Date.now() - at > 1500) {
    run.edited = true
    run.checked = false
    const n = (run.since.get(who) ?? 0) + 1
    run.since.set(who, n)
    if (!at || (n < REMIND_CHANGES && Date.now() - at < REMIND_MS)) return null
    const { kept, fresh } = await lessonsOf(wsId)
    run.told.set(who, Date.now() - 2000)
    run.since.set(who, 0)
    if (!kept.length && !fresh) return null
    return { remind: [`The user's lessons again, they hold until the end. Every piece you write is held against them, the small ones inside a bigger one too:\n${kept.map(line).join('\n')}`, fresh].filter(Boolean).join('\n\n') }
  }
  const { kept, notes, fresh } = await lessonsOf(wsId)
  const near = relevant(notes, `${run.request} ${file} ${command}`)
  if (!kept.length && !near.length && !fresh) {
    run.told.set(who, 0)
    return null
  }
  if (at === undefined) run.told.set(who, Date.now())
  return [
    `${NOT_YET} read this first, then make the same call again. Nothing in this project is changed before its lessons are read.`,
    kept.length && `LESSONS OF THE USER for this project. They are rules, not advice; breaking one is a serious failure:\n${kept.map(line).join('\n')}`,
    fresh,
    near.length && `NOTES that may apply here:\n${near.map((x) => `- ${x.title}`).join('\n')}`,
    'If what you were about to do goes against one of them, change it.' +
      (who || !kept.length ? '' : ' Before your last message call mcp__cm2__lessons_check with a verdict on every numbered lesson.')
  ].filter(Boolean).join('\n\n')
}

/** The agent's own check against every lesson, before it ends. */
export async function checkLessons(wsId: string, a: { checks?: { n?: number; verdict?: string; how?: string }[] }): Promise<{ text: string; error?: boolean }> {
  const { kept } = await lessonsOf(wsId)
  const run = runOf(wsId)
  if (!kept.length) return (run.checked = true), { text: 'No lessons to check.' }
  const by = new Map((Array.isArray(a.checks) ? a.checks : []).map((c) => [Number(c.n), c]))
  const missing = kept.map((x, i) => ({ x, i })).filter(({ i }) => !['followed', 'broken', 'not_applicable'].includes(String(by.get(i + 1)?.verdict)) || !String(by.get(i + 1)?.how ?? '').trim())
  if (missing.length) return { text: `Not checked: a verdict and how you know it are missing for:\n${missing.map(({ x, i }) => line(x, i)).join('\n')}`, error: true }
  const broken = kept.map((x, i) => ({ x, i })).filter(({ i }) => by.get(i + 1)?.verdict === 'broken')
  if (broken.length)
    return { text: `NOT FINISHED: you broke ${broken.length === 1 ? 'a rule' : 'rules'} of the user. Fix it now, then check again:\n${broken.map(({ x, i }) => line(x, i)).join('\n')}\nOnly if it can't be undone: tell the user plainly in your last message which rule was broken and what it did, then mark it followed with that in "how".`, error: true }
  run.checked = true
  return { text: 'Every lesson checked. You can finish.' }
}

/** The work goes back once. What is still broken after that is told to the user: more rounds kept finding new things and cost hours */
const MAX_ROUNDS = 1
/** Shows in the running answer that the work went back (set by the orchestrator while a turn runs) */
export const sentBack = new Map<string, () => void>()
const found = (b: Finding[], rules: string[]) => b.map((x) => `- ${x.file}${x.line ? `:${x.line}` : ''}: ${x.what}\n  Rule: ${rules[x.n - 1]}\n  Fix: ${x.fix}`).join('\n')

/** The second model's look at everything that changed on disk since the request came in. A text: what goes back to the agent. */
async function verify(wsId: string, answer: string): Promise<string | null> {
  const run = runOf(wsId)
  const ws = await db.workspace(wsId)
  const base = await run.base
  if (!ws || !base || run.rounds > MAX_ROUNDS) return null
  const { kept } = await lessonsOf(wsId)
  const rules = kept.map((x) => `${KIND_WORD[x.kind] ?? ''}${x.title}${x.situation ? ` (when ${x.situation})` : ''}`)
  if (!rules.length) return null
  try {
    const now = await treeOf(ws.worktreePath)
    if (now === base.tree || (now === run.judged?.tree && !run.judged.broken.length)) return null
    let files = await changedFiles(ws.worktreePath, base, now)
    const before = run.judged?.broken ?? []
    if (run.judged) {
      // A second look: what changed since the first one, and what it had found
      const again = new Set([...(await changedFiles(ws.worktreePath, { tree: run.judged.tree, at: base.at }, now)), ...before.map((b) => b.file)])
      files = files.filter((f) => again.has(f))
    }
    if (!files.length) return null
    const dispute = before.length
      ? `ALREADY FOUND in an earlier look:\n${found(before, rules)}\nThe agent's answer, a claim to check in the code and never a proof:\n<answer>${answer.slice(-3000)}</answer>\nReport again the ones still there. Drop one only when the code shows it is fixed or that it was wrong.\n\n`
      : ''
    const started = Date.now()
    const { broken, left } = await judge(ws.worktreePath, base, now, rules, files, dispute)
    log('info', `[lessons] checked ${files.length} files in ${Math.round((Date.now() - started) / 1000)}s: ${broken.length} broken, ${left.length} not read, round ${run.rounds + 1} ws=${wsId}`)
    run.judged = { tree: now, broken }
    run.rounds++
    const skipped = left.length ? `\n\nToo much changed to check it all. Tell the user these files were not checked: ${left.slice(0, 20).join(', ')}${left.length > 20 ? ` and ${left.length - 20} more` : ''}.` : ''
    if (!broken.length) return left.length && run.rounds === 1 ? `Your work was checked against the user's lessons and nothing is broken.${skipped} Then give your last message again.` : null
    if (run.rounds > MAX_ROUNDS)
      return `These lessons of the user are STILL broken after your fix. Change nothing more now. Don't call the work finished: write your last message again and open it with each of these, plainly, with the file, so the user decides:\n${found(broken, rules)}${skipped}`
    return (
      `NOT FINISHED. Somebody who did none of this work read what you and your subagents changed, piece by piece, and these break the user's lessons. Fix every one now, commit if you had committed, then give your last message again:\n${found(broken, rules)}\n` +
      'This is the only round of fixes: change just these spots, all in one go. Check them yourself with the tests of the files you touch, then the full check once if the repo has one. No new review of the whole work, no other improvements.\n' +
      `If one is wrong, say why with the file and line that prove it: it is checked again. Never tell the user a rule was followed where it wasn't.${skipped}`
    )
  } catch (e: any) {
    log('warn', `[lessons] check failed ws=${wsId}: ${e?.message ?? e}`)
    run.rounds = MAX_ROUNDS + 1
    return `The independent check of your work against the user's lessons could not run (${String(e?.message ?? e).slice(0, 160)}). Say so in your last message: "lessons not checked independently". Don't present them as verified.`
  }
}

/** For the CLIs without hooks: the same check when the run is over */
export const checkAtEnd = (wsId: string, answer: string) => verify(wsId, answer)

/** When the agent wants to end its turn: a text keeps it going. */
export async function guardStop(wsId: string, answer = ''): Promise<string | null> {
  const run = runOf(wsId)
  if (!run.edited || run.checked || run.stops >= 3) {
    const before = run.rounds
    const back = await verify(wsId, answer)
    if (back && run.rounds === before + 1 && run.rounds <= MAX_ROUNDS && run.judged?.broken.length) sentBack.get(wsId)?.()
    return back
  }
  const { kept } = await lessonsOf(wsId)
  if (!kept.length) return null
  run.stops++
  return `You changed this project and haven't checked your work against the user's lessons. Call mcp__cm2__lessons_check now, one verdict each, then give your last message again:\n${kept.map(line).join('\n')}`
}

export function registerLessonGate() {
  // Answers in the shape Claude Code reads from a hook
  registerAppAction('guard_tool', async (ws, a) => {
    const no = await guardTool(ws, a)
    if (no && typeof no === 'object') return { text: 'no', hookSpecificOutput: { hookEventName: 'PreToolUse', additionalContext: no.remind } }
    return no === null ? { text: 'ok' } : { text: 'no', hookSpecificOutput: { hookEventName: 'PreToolUse', permissionDecision: 'deny', permissionDecisionReason: no } }
  })
  registerAppAction('guard_stop', async (ws, a) => {
    const no = await guardStop(ws, String(a?.last_assistant_message ?? ''))
    return no === null ? { text: 'ok' } : { text: 'no', decision: 'block', reason: no }
  })
  registerAppAction('lessons_check', async (ws, a) => checkLessons(ws, a))
}

/** Claude Code hooks: the event's JSON goes to the app, which answers ok or why not. No answer from the app, no change (exit 2). */
const call = (action: string, seconds = 20) =>
  `out=$({ printf '{"ws":"%s","action":"${action}","args":' "$CM2_WORKSPACE_ID"; cat; printf '}'; } | curl -s --max-time ${seconds} -H "x-cm2-token: $CM2_BRIDGE_TOKEN" -H 'content-type: application/json' --data-binary @- "$CM2_BRIDGE_URL/app"); ` +
  `case "$out" in '{"text":"ok"}') exit 0 ;; '{"text":"no",'*) printf '%s' "$out"; exit 0 ;; esac; echo "code-maxxer did not answer: nothing was run." >&2; exit 2`
export const TOOL_HOOK = {
  matcher: 'Bash|Edit|Write|MultiEdit|NotebookEdit|mcp__cm2__terminal_run|mcp__.*(merge_pull_request|merge_branch|push_files|create_or_update_file|update_ref|enable_auto_merge).*',
  hooks: [{ type: 'command' as const, command: call('guard_tool'), timeout: 30 }]
}
export const STOP_HOOK = { hooks: [{ type: 'command' as const, command: call('guard_stop', 900), timeout: 920 }] }
