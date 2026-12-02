import { randomUUID } from 'node:crypto'
import type { EngineEvent, SendOptions, Workspace } from '@shared/types'
import { NODE_KINDS, type BriefComment, type BriefVersion, type Gantt, type GanttFeature, type GanttNode, type NodeKind, type Plan } from '@shared/planner'
import { db, pool } from '../db'
import { currentBranch } from './git'
import { listModels } from './models'

/*
 * Plan mode: a plan (e.g. "CRM") is first written up as a Project Brief. The planner agent drafts it from the codebase,
 * the docs and past runs; the user completes it; a reviewer pass leaves comments to resolve; confirming closes it as a
 * new version. Nothing goes on to the Gantt until the brief is confirmed. The planner talks in a hidden chat of its own.
 */

export const PLANNER_SCHEMA = `
create table if not exists planner_plans (
  id text primary key, project_id text not null references projects(id) on delete cascade,
  name text not null, emoji text not null default '', step text not null default 'brief',
  workspace_id text, created_at timestamptz not null default now(),
  brief text not null default '', brief_status text not null default 'draft', brief_version int not null default 0,
  brief_updated_at timestamptz not null default now()
);
create table if not exists planner_brief_versions (
  plan_id text not null references planner_plans(id) on delete cascade, version int not null, content text not null,
  created_at timestamptz not null default now(), primary key (plan_id, version)
);
create table if not exists planner_comments (
  id text primary key, plan_id text not null references planner_plans(id) on delete cascade,
  author text not null default 'ai', quote text not null default '', text text not null, suggestion text,
  resolved boolean not null default false, created_at timestamptz not null default now()
);
alter table planner_comments add column if not exists outcome text;
alter table planner_comments add column if not exists applied text;
alter table planner_plans add column if not exists reviewed_brief text;
alter table planner_plans add column if not exists review_base text;
alter table planner_plans add column if not exists review_round int not null default 0;
alter table planner_plans add column if not exists gantt_status text not null default 'none';
alter table planner_plans add column if not exists gantt_start timestamptz;
create table if not exists planner_features (
  id text primary key, plan_id text not null references planner_plans(id) on delete cascade,
  title text not null, emoji text not null default '', ord int not null default 0, deps text[] not null default '{}',
  created_at timestamptz not null default now()
);
create table if not exists planner_nodes (
  id text primary key, feature_id text not null references planner_features(id) on delete cascade,
  parent_id text references planner_nodes(id) on delete cascade, kind text not null, title text not null,
  doc text not null default '', status text not null default 'draft', estimate_ms bigint not null default 0, ord int not null default 0
);
`

type Wiring = { emit: (e: EngineEvent) => void; send: (o: SendOptions) => void; stop: (wsId: string) => void }
let wiring: Wiring | null = null
export const setPlannerWiring = (w: Wiring) => void (wiring = w)
const changed = (planId: string) => wiring?.emit({ type: 'planner', planId })
const ms = (d: Date | string) => new Date(d).getTime()

const toPlan = (r: any): Plan => ({
  id: r.id, projectId: r.project_id, name: r.name, emoji: r.emoji, step: r.step, createdAt: ms(r.created_at), workspaceId: r.workspace_id,
  brief: { content: r.brief, status: r.brief_status, version: r.brief_version, updatedAt: ms(r.brief_updated_at) }
})
const toComment = (r: any): BriefComment => ({
  id: r.id, author: r.author, quote: r.quote, text: r.text, suggestion: r.suggestion ?? null, resolved: r.resolved, outcome: r.outcome ?? null, applied: r.applied ?? null, at: ms(r.created_at)
})

export async function get(id: string): Promise<Plan> {
  const r = (await pool.query('select * from planner_plans where id=$1', [id])).rows[0]
  if (!r) throw new Error('Plan not found')
  return toPlan(r)
}
const planOfWorkspace = async (wsId: string) => {
  const r = (await pool.query('select * from planner_plans where workspace_id=$1', [wsId])).rows[0]
  return r ? toPlan(r) : null
}

/** The planner's chat: its own row on the project's main checkout, out of the sidebar. It reads, it never edits. */
async function plannerChat(projectId: string, name: string): Promise<Workspace> {
  const p = await db.project(projectId)
  if (!p) throw new Error('Project not found')
  const ws = await db.insertWorkspace({
    id: randomUUID(), projectId, name: `Planner · ${name}`, branch: (await currentBranch(p.path).catch(() => '')) || 'main', worktreePath: p.path, status: 'idle', sessionId: null
  })
  const hidden = await db.setWorkspaceLook(ws.id, { hidden: true })
  wiring?.emit({ type: 'workspace', workspace: hidden })
  return hidden
}

/** A turn for the planner, with the user's last model settings */
async function ask(plan: Plan, text: string) {
  if (!wiring || !plan.workspaceId) return
  const o = (await db.getSetting<any>('opts:last')) ?? {}
  wiring.send({
    workspaceId: plan.workspaceId,
    text,
    model: o.model ?? (await listModels(false))[0]?.id ?? 'claude-opus-5-5',
    effort: o.effort ?? 'medium',
    fullAccess: o.fullAccess ?? true,
    mode: { kind: 'direct' }
  })
}

/* ---------- Plans ---------- */

export async function list(projectId?: string | null): Promise<Plan[]> {
  const r = await pool.query('select * from planner_plans where ($1::text is null or project_id=$1) order by created_at desc', [projectId ?? null])
  return r.rows.map(toPlan)
}

export async function create(d: { projectId: string; prompt: string }): Promise<Plan> {
  const id = 'pl_' + randomUUID().slice(0, 8)
  const ws = await plannerChat(d.projectId, 'New plan')
  await pool.query('insert into planner_plans(id, project_id, name, emoji, workspace_id) values($1,$2,$3,$4,$5)', [id, d.projectId, 'New plan', '🗺️', ws.id])
  const plan = await get(id)
  await ask(plan, d.prompt)
  return plan
}

export async function update(id: string, patch: { name?: string; emoji?: string }): Promise<Plan> {
  await pool.query('update planner_plans set name=coalesce($2, name), emoji=coalesce($3, emoji) where id=$1', [id, patch.name?.trim() || null, patch.emoji ?? null])
  changed(id)
  return get(id)
}

export async function remove(id: string): Promise<void> {
  const p = await get(id)
  if (p.workspaceId) {
    wiring?.stop(p.workspaceId)
    await db.deleteWorkspace(p.workspaceId)
  }
  await pool.query('delete from planner_plans where id=$1', [id])
  changed(id)
}

/* ---------- The brief ---------- */

export async function saveBrief(id: string, content: string): Promise<Plan> {
  // Edited after confirming: a draft again, the next confirmation makes a new version
  await pool.query(
    "update planner_plans set brief=$2, brief_updated_at=now(), brief_status=case when brief_status='confirmed' and brief<>$2 then 'draft' else brief_status end where id=$1",
    [id, content]
  )
  changed(id)
  return get(id)
}

export async function comments(id: string): Promise<BriefComment[]> {
  return (await pool.query('select * from planner_comments where plan_id=$1 order by created_at', [id])).rows.map(toComment)
}

const openAiComments = async (id: string) =>
  Number((await pool.query("select count(*) from planner_comments where plan_id=$1 and author='ai' and not resolved", [id])).rows[0].count)

export async function review(id: string, prompt: string, ganttPrompt?: string): Promise<Plan> {
  if (ganttPrompt) ganttAsk.set(id, ganttPrompt)
  const p = await get(id)
  if (!p.brief.content.trim()) throw new Error('The brief is empty')
  // The brief the last review saw becomes this review's base: later rounds look only at what changed since
  await pool.query(
    "update planner_plans set brief_status='review', review_base=reviewed_brief, reviewed_brief=brief, review_round=review_round+1 where id=$1",
    [id]
  )
  changed(id)
  await ask(p, prompt)
  return get(id)
}

/** The brief's blocks (paragraphs, list items, headings) as plain lines, to tell what changed between two reviews */
const blocks = (md: string) =>
  md.split('\n').map((l) => l.trim()).filter(Boolean)

/** The ask to lay out the Gantt, in the user's language, handed over with the review that may confirm the brief */
const ganttAsk = new Map<string, string>()

export async function confirm(id: string): Promise<Plan> {
  const p = await get(id)
  if (!p.brief.content.trim()) throw new Error('The brief is empty')
  if (p.brief.status === 'review') throw new Error('The review is still running')
  if (await openAiComments(id)) throw new Error('Resolve the reviewer\'s comments first')
  const version = p.brief.version + 1
  await pool.query('insert into planner_brief_versions(plan_id, version, content) values($1,$2,$3)', [id, version, p.brief.content])
  await pool.query("update planner_plans set brief_status='confirmed', brief_version=$2 where id=$1", [id, version])
  changed(id)
  // The first confirmed brief: the planner lays out the Gantt on its own
  const g = (await pool.query('select gantt_status from planner_plans where id=$1', [id])).rows[0]
  if (g?.gantt_status === 'none') {
    await pool.query("update planner_plans set gantt_status='building', gantt_start=coalesce(gantt_start, now()) where id=$1", [id])
    changed(id)
    await ask(await get(id), ganttAsk.get(id) ?? 'The brief is confirmed: lay out the plan\'s Gantt now.')
  }
  return get(id)
}

export async function resolveComment(commentId: string, resolved: boolean): Promise<void> {
  const r = (await pool.query("update planner_comments set resolved=$2, outcome=case when $2 then coalesce(outcome, 'resolved') else null end where id=$1 returning plan_id", [commentId, resolved])).rows[0]
  if (r) changed(r.plan_id)
}

/** The user's own comment on a passage they selected */
export async function addComment(id: string, quote: string, text: string): Promise<BriefComment[]> {
  if (!text.trim()) throw new Error('Write the comment first')
  await pool.query('insert into planner_comments(id, plan_id, author, quote, text) values($1,$2,$3,$4,$5)', ['pc_' + randomUUID().slice(0, 8), id, 'user', quote.trim(), text.trim()])
  changed(id)
  return comments(id)
}

/** Asks the planner to look at one comment again, against the brief as it is now; prompt: the ask in the user's language */
export async function reanalyzeComment(commentId: string, prompt: string): Promise<void> {
  const c = (await pool.query('select * from planner_comments where id=$1', [commentId])).rows[0]
  if (!c) throw new Error('Comment not found')
  await ask(await get(c.plan_id), `${prompt}\n\n[comment ${c.id}] "${c.quote}": ${c.text}`)
}

export async function applyComment(commentId: string, text?: string): Promise<Plan> {
  const c = (await pool.query('select * from planner_comments where id=$1', [commentId])).rows[0]
  if (!c) throw new Error('Comment not found')
  const p = await get(c.plan_id)
  const next = typeof text === 'string' ? text : c.suggestion
  if (next != null && c.quote && p.brief.content.includes(c.quote)) await saveBrief(p.id, p.brief.content.replace(c.quote, () => next))
  // What was decided, so a resolved comment still says it
  const outcome = next == null || next === c.quote ? 'rejected' : next === c.suggestion ? 'accepted' : 'edited'
  await pool.query('update planner_comments set outcome=$2, applied=$3 where id=$1', [commentId, outcome, outcome === 'rejected' ? null : next])
  await resolveComment(commentId, true)
  return get(p.id)
}

export async function versions(id: string): Promise<BriefVersion[]> {
  return (await pool.query('select * from planner_brief_versions where plan_id=$1 order by version desc', [id])).rows.map((r) => ({ version: r.version, content: r.content, at: ms(r.created_at) }))
}

/* ---------- The Gantt ---------- */

const toNode = (r: any): GanttNode => ({
  id: r.id, featureId: r.feature_id, parentId: r.parent_id, kind: r.kind, title: r.title, doc: r.doc, status: r.status, estimateMs: Number(r.estimate_ms), children: []
})

export async function gantt(id: string): Promise<Gantt> {
  const p = (await pool.query('select gantt_status, gantt_start from planner_plans where id=$1', [id])).rows[0]
  if (!p) throw new Error('Plan not found')
  const fs = (await pool.query('select * from planner_features where plan_id=$1 order by ord, created_at', [id])).rows
  const ns = (await pool.query('select n.* from planner_nodes n join planner_features f on f.id=n.feature_id where f.plan_id=$1 order by n.ord', [id])).rows.map(toNode)
  const byId = new Map(ns.map((n) => [n.id, n]))
  for (const n of ns) if (n.parentId) byId.get(n.parentId)?.children.push(n)
  const features: GanttFeature[] = fs.map((f: any) => ({
    id: f.id, title: f.title, emoji: f.emoji, deps: f.deps ?? [],
    nodes: ns.filter((n) => n.featureId === f.id && !n.parentId).sort((a, b) => NODE_KINDS.indexOf(a.kind) - NODE_KINDS.indexOf(b.kind))
  }))
  return { status: p.gantt_status, start: p.gantt_start ? ms(p.gantt_start) : null, features }
}

const planOfNode = async (nodeId: string) =>
  (await pool.query('select f.plan_id, n.* from planner_nodes n join planner_features f on f.id=n.feature_id where n.id=$1', [nodeId])).rows[0]

export async function saveNodeDoc(nodeId: string, doc: string): Promise<void> {
  const n = await planOfNode(nodeId)
  if (!n) throw new Error('Node not found')
  if (n.doc === doc) return
  await pool.query("update planner_nodes set doc=$2, status='draft' where id=$1", [nodeId, doc])
  changed(n.plan_id)
}

/** A node is open to approval once the node before it in its feature is approved (a sub-node: once its node is open) */
async function unlocked(n: any): Promise<boolean> {
  const main = n.parent_id ? await planOfNode(n.parent_id) : n
  const at = NODE_KINDS.indexOf(main.kind as NodeKind)
  if (at <= 0) return true
  const prev = (await pool.query('select status from planner_nodes where feature_id=$1 and parent_id is null and kind=$2', [main.feature_id, NODE_KINDS[at - 1]])).rows[0]
  return !prev || prev.status === 'approved'
}

export async function approveNode(nodeId: string, approved: boolean): Promise<void> {
  const n = await planOfNode(nodeId)
  if (!n) throw new Error('Node not found')
  if (approved) {
    if (!(await unlocked(n))) throw new Error('Approve the step before it first')
    if (!n.parent_id) {
      const open = (await pool.query("select count(*) from planner_nodes where parent_id=$1 and status<>'approved'", [nodeId])).rows[0]
      if (Number(open.count)) throw new Error('Approve its parts first')
    }
    await pool.query("update planner_nodes set status='approved' where id=$1", [nodeId])
  } else {
    // Taken back: the steps after it in the feature are locked again
    await pool.query("update planner_nodes set status='draft' where id=$1", [nodeId])
    if (!n.parent_id) {
      const later = NODE_KINDS.slice(NODE_KINDS.indexOf(n.kind as NodeKind) + 1)
      await pool.query(
        "update planner_nodes set status='draft' where feature_id=$1 and (kind = any($2::text[]) or parent_id in (select id from planner_nodes where feature_id=$1 and kind = any($2::text[])))",
        [n.feature_id, later]
      )
    } else await pool.query("update planner_nodes set status='draft' where id=$1", [n.parent_id])
  }
  changed(n.plan_id)
}

const HOUR = 3_600_000

/* ---------- The planner agent ---------- */

/** The planner's role: only in a plan's own chat. */
export async function plannerProtocol(wsId: string): Promise<string> {
  const p = await planOfWorkspace(wsId)
  if (!p) return ''
  return (
    `PLAN MODE — you are the planner agent of the plan "${p.name}". You plan, you do NOT write the app's code: never edit files of the repo. ` +
    'STEP 1 is the PROJECT BRIEF, a markdown document the user completes and confirms before anything is scheduled. ' +
    'FIRST DRAFT: nobody tells you what to write: you work it out yourself, without asking. Read (1) the codebase: structure, main modules, what is built and what is half done; ' +
    '(2) the docs: README and every markdown doc in the repo, the user manual under docs/manual if there is one; ' +
    '(3) the runs: mcp__cm2__plan_runs lists what was asked and done on every branch of the project, and mcp__cm2__brain_search the issues, lessons and decisions recorded. ' +
    'From that, work out where the project is going and what should be built next, then write a short, simple brief with mcp__cm2__plan_brief_write, with a title (a few words) and an emoji for the plan. ' +
    'It gives the structure, nothing more: "## Intro", "## Requirements" (a bullet list), "## Vision", "## Synergies with other features", "## Pain it solves". Use headings, lists and bold; no tables. ' +
    'The brief is the user\'s document from then on: never rewrite it unless they ask you to in this chat. ' +
    'REVIEW (when a message asks for it): read the brief with mcp__cm2__plan_brief_read, then act as a careful reviewer. For each problem leave a comment with mcp__cm2__plan_comment: ' +
    'quote the exact passage it is about, copied verbatim from the brief and always a whole unit: a full sentence, a whole list item or a whole paragraph, never a few words; say what is missing, unclear or wrong, ask the questions that must be answered, ' +
    'and when you can, give a rewrite of that whole passage as suggestion (it replaces the quote as one block if the user accepts it: same markdown, the full sentence, item or paragraph rewritten). ' +
    'The FIRST review is the full one: go through the whole brief once and raise everything that matters now, so the user does not get new points round after round. ' +
    'Cover gaps in requirements, edge cases, security, data, roles, and conflicts with what the codebase already does. A few sharp comments beat many small ones. ' +
    'LATER reviews follow what mcp__cm2__plan_brief_read says: only the blocks changed since the last review, nothing already decided. ' +
    'Write each comment as short markdown that reads at a glance: one line saying the problem, then options or questions as a bullet list (never "(a) … (b) …" inline), key words in bold. ' +
    'Then call mcp__cm2__plan_review_done with a one-line summary, and reply in one or two lines. ' +
    'ONE COMMENT AGAIN (when a message asks you to look again at [comment <id>], the user\'s or yours): read the brief as it is now, then update that comment with mcp__cm2__plan_comment_update: ' +
    'a sharper text, the quote copied verbatim from the brief as a whole unit (full sentence, list item or paragraph), that whole passage rewritten as suggestion; or resolved: true when the brief already answers it. Reply in one line. ' +
    'STEP 2 is the GANTT, laid out as soon as the brief is confirmed (a message asks for it) and changed later when the user asks in this chat. ' +
    'Split the confirmed brief into features (what a user would call one piece of the product: "Contacts table", "Contact form with CRUD", "Import"). ' +
    'Each feature goes through four nodes, each with a markdown doc the user reviews and approves (approving one unlocks the next): ' +
    'spec (the design thinking: screens, data, rules, edge cases, split into parts such as "Data table" or "CRUD form", each part with its own doc), ' +
    'design (the UI to make in Design mode: screens, states, components, what to reuse), build (the work on its own branch: files, data model, steps, risks), ' +
    'test (what to check and how: cases, data, the done criteria). Docs are for a person: headings, short lists, bold, no walls of text. ' +
    'Save each feature with mcp__cm2__plan_feature_save (deps: the features that must finish first; none: it can run in parallel), read the Gantt with mcp__cm2__plan_gantt_read, remove one with mcp__cm2__plan_feature_delete. ' +
    'ESTIMATES in hours per node and part: work done by AI (build, most of design and test) comes from real data: read mcp__cm2__plan_estimate_data (agent time per project and per branch) and size it on similar past work; ' +
    'with no data, take what a person would need and divide by about 1000. Work that waits on people (reading, approving, deciding) is estimated as people time. ' +
    'When every feature is saved, call mcp__cm2__plan_gantt_done and reply with two lines: how many features and the expected total. ' +
    'Write the brief, the comments, the docs and your answers in the language of the user\'s messages; answers short.'
  )
}

/** The planner's tools on the cm2 MCP server (registered as app actions in index.ts). */
export const plannerActions = {
  async plan_brief_read(wsId: string) {
    const p = await planOfWorkspace(wsId)
    if (!p) return { text: 'This chat is not a Plan mode plan', error: true }
    const all = await comments(p.id)
    const open = all.filter((c) => !c.resolved)
    const r = (await pool.query('select review_base, review_round from planner_plans where id=$1', [p.id])).rows[0]
    let rounds = ''
    // A later review: only what changed since the last one is open to new comments; what was decided stays decided
    const closed = all.filter((c) => c.resolved)
    if (p.brief.status === 'review' && (r?.review_round > 1 || closed.length)) {
      // No snapshot from before (a plan reviewed before rounds were kept): the blocks the decided comments rewrote
      const touched = closed.map((c) => c.applied).filter((x): x is string => !!x)
      const changedNow =
        r.review_base != null
          ? blocks(p.brief.content).filter((b) => !new Set(blocks(r.review_base)).has(b))
          : blocks(p.brief.content).filter((b) => touched.some((x) => b.includes(x.trim().slice(0, 40))))
      rounds =
        `\n\nREVIEW ROUND ${Math.max(2, r.review_round)}. You already reviewed this brief; everything outside the changed blocks below was checked then and is not open again. ` +
        'Comment only on a changed block that is still wrong, missing something or now contradicts the rest. Never raise again what a closed comment covered, ' +
        'never propose again a rewrite the user rejected. If nothing is wrong, close the review with no comments.' +
        `\n\nChanged since the last review (${changedNow.length}):\n${changedNow.map((b) => `- ${b}`).join('\n') || '- nothing'}` +
        (closed.length ? `\n\nAlready decided (do not raise again):\n${closed.map((c) => `- [${c.outcome ?? 'resolved'}] "${c.quote}": ${c.text.split('\n')[0]}`).join('\n')}` : '')
    }
    return {
      text:
        `Brief (${p.brief.status}, version ${p.brief.version}):\n\n${p.brief.content || '(empty)'}` +
        (open.length ? `\n\nOpen comments:\n${open.map((c) => `- [comment ${c.id}, by ${c.author}] "${c.quote}": ${c.text}`).join('\n')}` : '') +
        rounds
    }
  },
  async plan_brief_write(wsId: string, a: any) {
    const p = await planOfWorkspace(wsId)
    if (!p) return { text: 'This chat is not a Plan mode plan', error: true }
    const content = String(a.content ?? '').trim()
    if (!content) return { text: 'Pass the brief as content (markdown)', error: true }
    await saveBrief(p.id, content)
    if (a.title || a.emoji) await update(p.id, { name: a.title ? String(a.title).slice(0, 80) : undefined, emoji: a.emoji ? String(a.emoji).slice(0, 8) : undefined })
    return { text: 'Brief saved: the user sees it in the editor' }
  },
  /** What was asked and done on the project's branches, newest first: the requests and how each turn ended */
  async plan_runs(wsId: string, a: any) {
    const p = await planOfWorkspace(wsId)
    if (!p) return { text: 'This chat is not a Plan mode plan', error: true }
    const limit = Math.min(200, Math.max(10, Number(a?.limit) || 80))
    const r = await pool.query(
      `select w.name as branch, m.body->>'role' as role, m.body->>'text' as text, m.body->'blocks' as blocks, (m.body->>'at')::bigint as at
       from messages m join workspaces w on w.id = m.workspace_id
       where w.project_id = $1 and not coalesce(w.hidden, false) and m.body->>'role' in ('user', 'assistant')
       order by m.seq desc limit $2`,
      [p.projectId, limit * 2]
    )
    const lines = r.rows.map((x: any) => {
      const date = x.at ? new Date(Number(x.at)).toISOString().slice(0, 10) : ''
      if (x.role === 'user') return `[${date}] ${x.branch} — asked: ${String(x.text ?? '').replace(/\s+/g, ' ').slice(0, 400)}`
      const last = (Array.isArray(x.blocks) ? x.blocks : []).filter((b: any) => b.kind === 'text').pop()?.text ?? ''
      return last ? `   replied: ${String(last).replace(/\s+/g, ' ').slice(0, 300)}` : ''
    }).filter(Boolean)
    const pipes = await pool.query(
      `select w.name as branch, r.state->>'name' as name, r.state->>'status' as status, r.created_at from pipeline_runs r join workspaces w on w.id = r.workspace_id
       where w.project_id = $1 order by r.created_at desc limit 40`,
      [p.projectId]
    )
    return {
      text:
        (lines.length ? `Chat turns (newest first):\n${lines.reverse().join('\n')}` : 'No chat turns yet.') +
        (pipes.rowCount ? `\n\nPipeline runs:\n${pipes.rows.map((x: any) => `- ${new Date(x.created_at).toISOString().slice(0, 10)} ${x.branch}: ${x.name ?? 'pipeline'} (${x.status ?? '?'})`).join('\n')}` : '')
    }
  },
  async plan_comment(wsId: string, a: any) {
    const p = await planOfWorkspace(wsId)
    if (!p) return { text: 'This chat is not a Plan mode plan', error: true }
    const quote = String(a.quote ?? '').trim()
    if (quote && !p.brief.content.includes(quote)) return { text: 'The quote is not in the brief: copy the passage exactly as it is written', error: true }
    await pool.query('insert into planner_comments(id, plan_id, author, quote, text, suggestion) values($1,$2,$3,$4,$5,$6)', [
      'pc_' + randomUUID().slice(0, 8), p.id, 'ai', quote, String(a.text ?? ''), a.suggestion == null || a.suggestion === '' ? null : String(a.suggestion)
    ])
    changed(p.id)
    return { text: 'Comment added' }
  },
  async plan_comment_update(wsId: string, a: any) {
    const p = await planOfWorkspace(wsId)
    if (!p) return { text: 'This chat is not a Plan mode plan', error: true }
    const c = (await pool.query('select * from planner_comments where id=$1 and plan_id=$2', [String(a.id ?? ''), p.id])).rows[0]
    if (!c) return { text: 'No such comment on this plan', error: true }
    const quote = a.quote == null ? c.quote : String(a.quote).trim()
    if (quote && !p.brief.content.includes(quote)) return { text: 'The quote is not in the brief: copy the passage exactly as it is written', error: true }
    await pool.query('update planner_comments set quote=$2, text=$3, suggestion=$4, resolved=$5 where id=$1', [
      c.id, quote, a.text ? String(a.text) : c.text, a.suggestion === undefined ? c.suggestion : a.suggestion === '' ? null : String(a.suggestion), a.resolved === true
    ])
    changed(p.id)
    return { text: a.resolved === true ? 'Comment resolved' : 'Comment updated' }
  },
  /** The Gantt as it is: features, their nodes and parts with ids, estimates and approvals */
  async plan_gantt_read(wsId: string) {
    const p = await planOfWorkspace(wsId)
    if (!p) return { text: 'This chat is not a Plan mode plan', error: true }
    const g = await gantt(p.id)
    if (!g.features.length) return { text: `No features yet (Gantt ${g.status}).` }
    const h = (x: number) => `${Math.round((x / HOUR) * 10) / 10}h`
    const line = (n: GanttNode, pad: string): string =>
      `${pad}- [${n.kind} ${n.id}] ${n.title} · ${h(n.estimateMs)} · ${n.status} · doc ${n.doc.length} chars` + n.children.map((c) => '\n' + line(c, pad + '  ')).join('')
    return {
      text: g.features
        .map((f) => `## [feature ${f.id}] ${f.emoji} ${f.title}${f.deps.length ? ` (after ${f.deps.join(', ')})` : ''}\n${f.nodes.map((n) => line(n, '')).join('\n')}`)
        .join('\n\n')
    }
  },
  /** How long AI work really took, from the runs: per project, and per branch of this one */
  async plan_estimate_data(wsId: string) {
    const p = await planOfWorkspace(wsId)
    if (!p) return { text: 'This chat is not a Plan mode plan', error: true }
    const turns = `select w.project_id, w.name as branch, (m.body->>'at')::bigint as at, (m.body->>'endedAt')::bigint as ended
      from messages m join workspaces w on w.id=m.workspace_id
      where m.body->>'role'='assistant' and m.body ? 'endedAt' and not coalesce(w.hidden, false)`
    const projects = await pool.query(
      `select pr.name, count(*) as turns, sum(t.ended - t.at) as ms, percentile_cont(0.5) within group (order by t.ended - t.at) as median
       from (${turns}) t join projects pr on pr.id=t.project_id where t.ended > t.at group by pr.name order by ms desc limit 15`
    )
    const branches = await pool.query(
      `select t.branch, count(*) as turns, sum(t.ended - t.at) as ms, min(t.at) as first, max(t.ended) as last
       from (${turns}) t where t.project_id=$1 and t.ended > t.at group by t.branch order by last desc limit 25`,
      [p.projectId]
    )
    const m = (x: any) => `${Math.round(Number(x) / 60000)} min`
    const d = (x: any) => new Date(Number(x)).toISOString().slice(0, 10)
    return {
      text:
        'Agent time spent (AI working, not waiting for people):\n' +
        (projects.rows.map((r: any) => `- project ${r.name}: ${r.turns} turns, ${m(r.ms)} in all, median turn ${m(r.median)}`).join('\n') || '- no data yet') +
        '\n\nThis project, per branch (a branch is usually one feature):\n' +
        (branches.rows.map((r: any) => `- ${r.branch}: ${r.turns} turns, ${m(r.ms)} of agent time, from ${d(r.first)} to ${d(r.last)}`).join('\n') || '- no data yet')
    }
  },
  /** Adds or updates a feature with its four nodes (and their parts); a changed doc goes back to draft */
  async plan_feature_save(wsId: string, a: any) {
    const p = await planOfWorkspace(wsId)
    if (!p) return { text: 'This chat is not a Plan mode plan', error: true }
    const title = String(a.title ?? '').trim()
    if (!title) return { text: 'Give the feature a title', error: true }
    const nodes: any[] = Array.isArray(a.nodes) ? a.nodes : []
    const all = (await pool.query('select id, title, ord from planner_features where plan_id=$1', [p.id])).rows
    const deps = (Array.isArray(a.deps) ? a.deps : []).map((x: any) => String(x)).map((x: string) => all.find((f: any) => f.id === x || f.title === x)?.id).filter(Boolean)
    let id = a.id ? String(a.id) : ''
    if (id && !all.some((f: any) => f.id === id)) return { text: 'No such feature on this plan', error: true }
    if (id) await pool.query('update planner_features set title=$2, emoji=coalesce($3, emoji), deps=$4 where id=$1', [id, title, a.emoji ?? null, deps])
    else {
      if (nodes.length !== 4 || NODE_KINDS.some((k) => !nodes.some((n) => n.kind === k)))
        return { text: `A new feature needs its four nodes: ${NODE_KINDS.join(', ')}`, error: true }
      id = 'pf_' + randomUUID().slice(0, 8)
      await pool.query('insert into planner_features(id, plan_id, title, emoji, ord, deps) values($1,$2,$3,$4,$5,$6)', [
        id, p.id, title, String(a.emoji ?? ''), all.reduce((x: number, f: any) => Math.max(x, f.ord + 1), 0), deps
      ])
    }
    const save = async (n: any, kind: NodeKind, parent: string | null, ord: number, existing: any) => {
      const est = Math.round(Math.max(0, Number(n.estimate_hours) || 0) * HOUR)
      if (existing) {
        await pool.query(
          "update planner_nodes set title=$2, estimate_ms=case when $3::bigint > 0 then $3::bigint else estimate_ms end, doc=coalesce($4, doc), status=case when $4::text is not null and $4::text<>doc then 'draft' else status end, ord=$5 where id=$1",
          [existing.id, String(n.title ?? existing.title), est, n.doc == null ? null : String(n.doc), ord]
        )
        return existing.id as string
      }
      const nid = 'pn_' + randomUUID().slice(0, 8)
      await pool.query('insert into planner_nodes(id, feature_id, parent_id, kind, title, doc, estimate_ms, ord) values($1,$2,$3,$4,$5,$6,$7,$8)', [
        nid, id, parent, kind, String(n.title ?? kind), String(n.doc ?? ''), est, ord
      ])
      return nid
    }
    for (const n of nodes) {
      const kind = n.kind as NodeKind
      if (!NODE_KINDS.includes(kind)) return { text: `Unknown node kind ${n.kind}: use ${NODE_KINDS.join(', ')}`, error: true }
      const cur = (await pool.query('select * from planner_nodes where feature_id=$1 and parent_id is null and kind=$2', [id, kind])).rows[0]
      const nid = await save(n, kind, null, NODE_KINDS.indexOf(kind), cur)
      if (Array.isArray(n.parts)) {
        const had = (await pool.query('select * from planner_nodes where parent_id=$1', [nid])).rows
        const keep: string[] = []
        for (const [i, part] of n.parts.entries()) keep.push(await save(part, kind, nid, i, had.find((h: any) => h.title === String(part.title ?? ''))))
        const gone = had.filter((h: any) => !keep.includes(h.id)).map((h: any) => h.id)
        if (gone.length) await pool.query('delete from planner_nodes where id = any($1::text[])', [gone])
      }
    }
    changed(p.id)
    return { text: `Feature ${id} saved` }
  },
  async plan_feature_delete(wsId: string, a: any) {
    const p = await planOfWorkspace(wsId)
    if (!p) return { text: 'This chat is not a Plan mode plan', error: true }
    const r = await pool.query('delete from planner_features where id=$1 and plan_id=$2', [String(a.id ?? ''), p.id])
    if (!r.rowCount) return { text: 'No such feature on this plan', error: true }
    await pool.query('update planner_features set deps=array_remove(deps, $2) where plan_id=$1', [p.id, String(a.id)])
    changed(p.id)
    return { text: 'Feature deleted' }
  },
  async plan_gantt_done(wsId: string) {
    const p = await planOfWorkspace(wsId)
    if (!p) return { text: 'This chat is not a Plan mode plan', error: true }
    await pool.query("update planner_plans set gantt_status='ready' where id=$1", [p.id])
    changed(p.id)
    return { text: 'Gantt ready: the user reviews and approves each node' }
  },
  async plan_review_done(wsId: string) {
    const p = await planOfWorkspace(wsId)
    if (!p) return { text: 'This chat is not a Plan mode plan', error: true }
    await pool.query("update planner_plans set brief_status='draft' where id=$1 and brief_status='review'", [p.id])
    // Nothing to fix: the brief is confirmed as a new version right away
    if (!(await openAiComments(p.id))) {
      await confirm(p.id)
      return { text: 'Review closed with no comments: the brief is confirmed as a new version' }
    }
    changed(p.id)
    return { text: 'Review closed: the user resolves your comments, then confirms the brief again' }
  }
}

/** A review whose run ended without closing it (stopped, failed): the brief goes back to draft. */
export async function runEnded(wsId: string): Promise<void> {
  const p = await planOfWorkspace(wsId)
  if (p) {
    // A Gantt the run left half done: ready with what it has, or not built at all
    const g = (await pool.query("select gantt_status, (select count(*) from planner_features where plan_id=$1) as n from planner_plans where id=$1", [p.id])).rows[0]
    if (g?.gantt_status === 'building') {
      await pool.query('update planner_plans set gantt_status=$2 where id=$1', [p.id, Number(g.n) ? 'ready' : 'none'])
      changed(p.id)
    }
  }
  if (!p || p.brief.status !== 'review') return
  // Stopped or failed: back to draft, never confirmed on its own
  await pool.query("update planner_plans set brief_status='draft' where id=$1 and brief_status='review'", [p.id])
  changed(p.id)
}
