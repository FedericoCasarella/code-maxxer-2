import { randomUUID } from 'node:crypto'
import type { EngineEvent, SendOptions, Workspace } from '@shared/types'
import { NODE_KINDS, contractGaps, type BriefChange, type BriefComment, type BriefVersion, type Gantt, type GanttFeature, type GanttNode, type NodeKind, type Plan } from '@shared/planner'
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
alter table planner_comments add column if not exists replies jsonb not null default '[]'::jsonb;
alter table planner_plans add column if not exists reviewed_brief text;
alter table planner_plans add column if not exists review_base text;
alter table planner_plans add column if not exists review_round int not null default 0;
alter table planner_plans add column if not exists journeys jsonb;
alter table planner_plans add column if not exists gantt_status text not null default 'none';
alter table planner_plans add column if not exists gantt_start timestamptz;
create table if not exists planner_changes (
  id text primary key, plan_id text not null references planner_plans(id) on delete cascade, before text not null default '',
  after text not null default '', anchor text not null default '', comment_id text, status text not null default 'pending',
  created_at timestamptz not null default now()
);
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
  brief: { content: r.brief, status: r.brief_status, version: r.brief_version, updatedAt: ms(r.brief_updated_at) },
  branch: r.exec_branch ?? null, prUrl: r.exec_pr_url ?? null
})
const toComment = (r: any): BriefComment => ({
  id: r.id, author: r.author, quote: r.quote, text: r.text, suggestion: r.suggestion ?? null, resolved: r.resolved, outcome: r.outcome ?? null, applied: r.applied ?? null, replies: r.replies ?? [], at: ms(r.created_at)
})

export async function get(id: string): Promise<Plan> {
  const r = (await pool.query('select * from planner_plans where id=$1', [id])).rows[0]
  if (!r) throw new Error('Plan not found')
  // Its chat is gone (deleted by mistake): the plan gets a new, empty one
  if (r.workspace_id && !(await db.workspace(r.workspace_id))) {
    const ws = await plannerChat(r.project_id, r.name)
    await pool.query('update planner_plans set workspace_id=$2 where id=$1', [id, ws.id])
    r.workspace_id = ws.id
  }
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

/** A new plan with its chat. The agent starts only when the user sends something there (the app never prompts it). */
export async function create(d: { projectId: string; prompt?: string }): Promise<Plan> {
  const id = 'pl_' + randomUUID().slice(0, 8)
  const ws = await plannerChat(d.projectId, 'New plan')
  await pool.query('insert into planner_plans(id, project_id, name, emoji, workspace_id) values($1,$2,$3,$4,$5)', [id, d.projectId, 'New plan', '🗺️', ws.id])
  const plan = await get(id)
  if (d.prompt?.trim()) await ask(plan, d.prompt)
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

/** Whether a comment's passage is still in the brief (every line of it, as the editor finds it) */
const quoteStays = (content: string, quote: string) =>
  quote.split('\n').map((l) => l.trim()).filter(Boolean).every((l) => content.includes(l))

/**
 * The planner replaced a passage: the comments on it (or on a part of it) move to the new text, so their pin stays.
 */
async function requote(planId: string, from: string, to: string) {
  const rows = (await pool.query('select id, quote from planner_comments where plan_id=$1', [planId])).rows
  for (const c of rows) if (c.quote && (c.quote === from || from.includes(c.quote.trim()))) await pool.query('update planner_comments set quote=$2 where id=$1', [c.id, to.trim()])
}

/** Comments whose passage the planner's full rewrite took away: they must be pointed at the new text */
async function lostQuotes(planId: string, content: string) {
  const rows = (await pool.query('select id, quote, text from planner_comments where plan_id=$1', [planId])).rows
  return rows.filter((c) => c.quote && !quoteStays(content, c.quote))
}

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

/** Deletes a comment and its thread */
export async function deleteComment(commentId: string): Promise<void> {
  const r = (await pool.query('delete from planner_comments where id=$1 returning plan_id', [commentId])).rows[0]
  if (r) changed(r.plan_id)
}

/** The user's reply on a comment's thread. prompt: sent to the planner (in the user's language), who reviews the passage as it is now and answers there; null: the reply only stays on the thread */
export async function replyComment(commentId: string, text: string, prompt: string | null): Promise<BriefComment[]> {
  if (!text.trim()) throw new Error('Write the reply first')
  const c = (await pool.query(
    "update planner_comments set replies = replies || jsonb_build_array(jsonb_build_object('author', 'user', 'text', $2::text, 'at', $3::bigint)) where id=$1 returning *",
    [commentId, text.trim(), Date.now()]
  )).rows[0]
  if (!c) throw new Error('Comment not found')
  changed(c.plan_id)
  if (!prompt) return comments(c.plan_id)
  const thread = (c.replies as { author: string; text: string }[]).map((r) => `${r.author === 'ai' ? 'You' : 'User'}: ${r.text}`).join('\n')
  await ask(await get(c.plan_id), `${prompt}\n\n[comment ${c.id}] "${c.quote}": ${c.text}\n\nThread:\n${thread}`)
  return comments(c.plan_id)
}

export async function applyComment(commentId: string, text?: string): Promise<Plan> {
  const c = (await pool.query('select * from planner_comments where id=$1', [commentId])).rows[0]
  if (!c) throw new Error('Comment not found')
  const p = await get(c.plan_id)
  const next = typeof text === 'string' ? text : c.suggestion
  if (next != null && c.quote && p.brief.content.includes(c.quote)) {
    await saveBrief(p.id, p.brief.content.replace(c.quote, () => next))
    if (next.trim()) await requote(p.id, c.quote, next)
  }
  // What was decided, so a resolved comment still says it
  const outcome = next == null || next === c.quote ? 'rejected' : next === c.suggestion ? 'accepted' : 'edited'
  await pool.query('update planner_comments set outcome=$2, applied=$3 where id=$1', [commentId, outcome, outcome === 'rejected' ? null : next])
  await resolveComment(commentId, true)
  return get(p.id)
}

/* ---------- The planner's changes, waiting for the user ---------- */

async function recordChange(planId: string, before: string, after: string, anchor = '', commentId: string | null = null) {
  if (before.trim() === after.trim()) return
  await pool.query('insert into planner_changes(id, plan_id, before, after, anchor, comment_id) values($1,$2,$3,$4,$5,$6)', [
    'ch_' + randomUUID().slice(0, 8), planId, before, after, anchor, commentId
  ])
}

/** A whole rewrite as changes: the lines that differ, group by group (a line diff of the markdown) */
async function recordRewrite(planId: string, old: string, next: string) {
  const a = old.split('\n')
  const b = next.split('\n')
  // Longest common subsequence of lines
  const L = Array.from({ length: a.length + 1 }, () => new Array<number>(b.length + 1).fill(0))
  for (let i = a.length - 1; i >= 0; i--) for (let j = b.length - 1; j >= 0; j--) L[i][j] = a[i] === b[j] ? L[i + 1][j + 1] + 1 : Math.max(L[i + 1][j], L[i][j + 1])
  let i = 0
  let j = 0
  let lastKept = ''
  const flush = async (del: string[], add: string[]) => {
    const before = del.join('\n').trim()
    const after = add.join('\n').trim()
    if (before || after) await recordChange(planId, before, after, after ? '' : lastKept)
  }
  let del: string[] = []
  let add: string[] = []
  while (i < a.length || j < b.length) {
    if (i < a.length && j < b.length && a[i] === b[j]) {
      await flush(del, add)
      del = []
      add = []
      if (a[i].trim()) lastKept = a[i]
      i++
      j++
    } else if (j < b.length && (i >= a.length || L[i][j + 1] >= L[i + 1][j])) add.push(b[j++])
    else del.push(a[i++])
  }
  await flush(del, add)
}

export async function changes(id: string): Promise<BriefChange[]> {
  return (await pool.query("select * from planner_changes where plan_id=$1 and status='pending' order by created_at", [id])).rows.map((r) => ({
    id: r.id, before: r.before, after: r.after, anchor: r.anchor, commentId: r.comment_id, at: ms(r.created_at)
  }))
}

/** Accepted: nothing moves. Rejected: the text before comes back in its place, and the comments on it go back with it. */
export async function decideChange(changeId: string, accept: boolean): Promise<void> {
  const c = (await pool.query("select * from planner_changes where id=$1 and status='pending'", [changeId])).rows[0]
  if (!c) return
  await pool.query('update planner_changes set status=$2 where id=$1', [changeId, accept ? 'accepted' : 'rejected'])
  if (!accept) {
    const p = await get(c.plan_id)
    let content = p.brief.content
    if (c.after && content.includes(c.after)) {
      content = content.replace(c.after, () => c.before)
      if (c.before.trim()) await requote(p.id, c.after, c.before)
    } else if (!c.after && c.before) {
      // A deletion: back after the line it followed (or at the top)
      const lines = content.split('\n')
      const at = c.anchor ? lines.findIndex((l) => l === c.anchor) : -1
      lines.splice(at + 1, 0, c.before)
      content = lines.join('\n')
    }
    if (content !== p.brief.content) await saveBrief(p.id, content)
  }
  changed(c.plan_id)
}

export async function versions(id: string): Promise<BriefVersion[]> {
  return (await pool.query('select * from planner_brief_versions where plan_id=$1 order by version desc', [id])).rows.map((r) => ({ version: r.version, content: r.content, at: ms(r.created_at) }))
}

/* ---------- The Gantt ---------- */

const toNode = (r: any): GanttNode => ({
  id: r.id, featureId: r.feature_id, parentId: r.parent_id, kind: r.kind, title: r.title, doc: r.doc, status: r.status, estimateMs: Number(r.estimate_ms), children: []
})

/** A node's doc with its parts as sections */
const withParts = (doc: string, parts: { title: string; doc: string }[]) =>
  [doc.trim(), ...parts.map((p) => `## ${p.title}\n\n${p.doc.trim()}`)].filter(Boolean).join('\n\n')

export async function gantt(id: string): Promise<Gantt> {
  const p = (await pool.query('select gantt_status, gantt_start from planner_plans where id=$1', [id])).rows[0]
  if (!p) throw new Error('Plan not found')
  const fs = (await pool.query('select * from planner_features where plan_id=$1 order by ord, created_at', [id])).rows
  const read = async () => (await pool.query('select n.* from planner_nodes n join planner_features f on f.id=n.feature_id where f.plan_id=$1 order by n.ord', [id])).rows.map(toNode)
  let ns = await read()
  // One doc per node: parts of older plans become sections of their node's doc
  const parents = [...new Set(ns.filter((n) => n.parentId).map((n) => n.parentId!))]
  for (const pid of parents) {
    const node = ns.find((n) => n.id === pid)
    const parts = ns.filter((n) => n.parentId === pid)
    if (node) {
      await pool.query('update planner_nodes set doc=$2, estimate_ms=$3 where id=$1', [
        pid, withParts(node.doc, parts), node.estimateMs || parts.reduce((s, c) => s + c.estimateMs, 0)
      ])
    }
    await pool.query('delete from planner_nodes where parent_id=$1', [pid])
  }
  if (parents.length) ns = await read()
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
  // The node before it in its feature (a feature has only the nodes it needs)
  const prev = (await pool.query('select status, kind from planner_nodes where feature_id=$1 and parent_id is null and kind = any($2::text[])', [main.feature_id, NODE_KINDS.slice(0, at)])).rows
    .sort((x: any, y: any) => NODE_KINDS.indexOf(y.kind) - NODE_KINDS.indexOf(x.kind))[0]
  return !prev || prev.status === 'approved'
}

export async function approveNode(nodeId: string, approved: boolean): Promise<void> {
  const n = await planOfNode(nodeId)
  if (!n) throw new Error('Node not found')
  if (approved) {
    if (!(await unlocked(n))) throw new Error('Approve the step before it first')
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
    'The brief is the user\'s document from then on: change it only when they ask you to in this chat, or when you and the user settle a point in a comment\'s thread (see REPLIES). ' +
    'REVIEW (when a message asks for it): read the brief with mcp__cm2__plan_brief_read, then act as a careful reviewer. For each problem leave a comment with mcp__cm2__plan_comment: ' +
    'quote the exact passage it is about, copied verbatim from the brief and always a whole unit: a full sentence, a whole list item or a whole paragraph, never a few words; say what is missing, unclear or wrong, ask the questions that must be answered, ' +
    'and say what has to change: a short, concrete hint (what to add, cut, clarify or decide), as questions or options the user answers in the thread. You write the change yourself once you agree on it there. ' +
    'The FIRST review is the full one: go through the whole brief once and raise everything that matters now, so the user does not get new points round after round. ' +
    'Cover gaps in requirements, edge cases, security, data, roles, and conflicts with what the codebase already does. A few sharp comments beat many small ones. ' +
    'LATER reviews follow what mcp__cm2__plan_brief_read says: only the blocks changed since the last review, nothing already decided. ' +
    'Write each comment as short markdown that reads at a glance: one line saying the problem, then options or questions as a bullet list (never "(a) … (b) …" inline), key words in bold. ' +
    'Then call mcp__cm2__plan_review_done with a one-line summary, and reply in one or two lines. ' +
    'ONE COMMENT AGAIN (when a message asks you to look again at [comment <id>], the user\'s or yours): read the brief as it is now, then update that comment with mcp__cm2__plan_comment_update: ' +
    'a sharper text saying what to change (never a rewritten passage), the quote copied verbatim from the brief as a whole unit (full sentence, list item or paragraph); or resolved: true when the brief already answers it. Reply in one line. ' +
    'REPLIES (when a message brings the user\'s reply on [comment <id>]): read the brief with mcp__cm2__plan_brief_read and the passage as it is now, against the comment and the thread. ' +
    'You and the user talk it through in that thread with mcp__cm2__plan_comment_reply, short and to the point. While something is still open (a choice not made, a question unanswered), answer and ask, without touching the brief. ' +
    'Once the thread settles it (the user decided, or agreed with you), YOU change the brief, never the user: in the same mcp__cm2__plan_comment_reply call pass from (the exact passage of the brief to replace, copied verbatim, a whole sentence, list item or paragraph) ' +
    'and to (the new text, written in the brief\'s style and language, with what was decided); say in the reply what you changed, and pass resolved: true: the comment closes. ' +
    'Never ask the user to edit the brief themselves. Reply in the chat in one line. ' +
    'STEP 2 is the GANTT, laid out as soon as the brief is confirmed (a message asks for it) and changed later when the user asks in this chat. ' +
    'Split the confirmed brief into features (what a user would call one piece of the product: "Contacts table", "Contact form with CRUD", "Import"). ' +
    'Each feature goes through the nodes it needs, in this order, each with a markdown doc the user reviews and approves (approving one unlocks the next): ' +
    'build and test always; spec when there is design thinking to do; design only when the feature has an interface to make. A node the feature does not need is not created: every node in the Gantt is a step that gets done. ' +
    'spec (the design thinking: screens, data, rules, edge cases, one doc per node: bigger pieces such as "Data table" or "CRUD form" are sections (## headings) of that doc, never separate docs), ' +
    'design (the UI to make in Design mode: screens, states, components, what to reuse), build (the work on its own branch: files, data model, steps, risks), ' +
    'test (what to check and how: cases, data, the done criteria). Docs are for a person: headings, short lists, bold, no walls of text. ' +
    'PRECISION: the docs are the whole contract the builders get, and they build exactly what is written, nothing more. ' +
    'Every requirement, choice and setting of the brief lands in a feature\'s docs, said concretely: what the user sees, where, and how they set it ' +
    '(e.g. a brief saying an agent\'s permissions are set by the user means a control in the agent\'s screen, named in the design doc, and its rule in the build doc). ' +
    'Before mcp__cm2__plan_gantt_done, read the brief again line by line and check each line is covered by a doc; add what is missing. ' +
    'In a design doc, EVERY control and region of every screen names the component that makes it, with its link, from the design system the brief names: ' +
    'lists, forms, each field and picker (a model choice is that system\'s model picker, never a plain select), tabs, dialogs, empty, loading and error states, toasts. ' +
    'Check the design system\'s catalog for the best fit of each one (for affectUI: its components and screens, e.g. https://www.affectui.com/components/model-picker); a control with no component is a gap to fill, never left to the builder. ' +
    'A component is used whole: before naming one, read its page and list in the design doc every part it shows and what fills it (e.g. Model Picker: per model the logo, the name a person reads, speed, quality and cost from 1 to 5, time to first token, price; its switches and what they do); ' +
    'the spec and build docs then say where each of those values comes from (the table, the file, the API field), so no part is left without data. A part the product truly has no use for is a reason to pick another component, said in the doc, never something the builder hides. ' +
    'Give the style once in the first design doc (for affectUI: classic or clean) and keep it in every other. ' +
    'JOURNEYS: before the docs, walk every journey of the brief (its use cases, its "done" scenario, and setting up each thing the brief lets the user add) step by step as the user lives it: what they do, what they see, ' +
    'and for EVERY value the product needs at that step (an email address, a server, an account, a key, a folder, a choice) where it comes from. A value the user must give is asked right where it is needed, in the same flow ' +
    '(when an agent of the product sets something up for the user, the agent asks for the facts it is missing before it builds, e.g. which mailbox and provider before writing an email plugin, and a secret goes to the secrets store), ' +
    'never left to a settings page the user has to find, never guessed, never a default that only fits one case. Each step of each journey lands in a doc: the screen, the question, the component, the rule. ' +
    'When the product has agents that act for the user, the docs say what they ask, check and confirm, not only what they do. ' +
    'Write the reasons of the brief into the docs (the quality the user expects, what must not change), so a builder who reads only the docs still builds what the user meant. ' +
    'Save each feature with mcp__cm2__plan_feature_save (deps: the features that must finish first; none: it waits for the feature before it in the Gantt\'s order. Features run in parallel only when they list the same deps, e.g. two features that both need only the foundation), read the Gantt with mcp__cm2__plan_gantt_read, remove one with mcp__cm2__plan_feature_delete. ' +
    'ESTIMATES in hours per node and part: work done by AI (build, most of design and test) comes from real data: read mcp__cm2__plan_estimate_data (agent time per project and per branch) and size it on similar past work; ' +
    'with no data, take what a person would need and divide by about 1000. Work that waits on people (reading, approving, deciding) is estimated as people time. ' +
    'When every feature is saved, call mcp__cm2__plan_gantt_done with coverage (every requirement line of the brief, copied, with the docs that build it) and journeys (each walked step by step, every input with where it comes from and the doc that covers it); it refuses while a line or an input has no doc. Then reply with two lines: how many features and the expected total. ' +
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
        'never raise again a point the user dismissed. If nothing is wrong, close the review with no comments.' +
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
    // A rewrite of a brief that already had text: every changed part waits for the user (the first draft does not)
    if (p.brief.content.trim()) await recordRewrite(p.id, p.brief.content, content)
    await saveBrief(p.id, content)
    if (a.title || a.emoji) await update(p.id, { name: a.title ? String(a.title).slice(0, 80) : undefined, emoji: a.emoji ? String(a.emoji).slice(0, 8) : undefined })
    // A rewrite must not leave comments without their passage: the planner points each one at the new text
    const lost = await lostQuotes(p.id, content)
    if (lost.length)
      return {
        text:
          `Brief saved, but ${lost.length} comment${lost.length === 1 ? '' : 's'} lost the passage they are on. Now call mcp__cm2__plan_comment_update for each, ` +
          'with quote: the passage that now holds what it was about, copied verbatim from the brief (a whole sentence, list item or paragraph):\n' +
          lost.map((c) => `- [comment ${c.id}] was on "${String(c.quote).slice(0, 200)}": ${String(c.text).slice(0, 160)}`).join('\n')
      }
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
      'pc_' + randomUUID().slice(0, 8), p.id, 'ai', quote, String(a.text ?? ''), null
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
      c.id, quote, a.text ? String(a.text) : c.text, a.text ? null : c.suggestion, typeof a.resolved === 'boolean' ? a.resolved : c.resolved
    ])
    changed(p.id)
    return { text: a.resolved === true ? 'Comment resolved' : 'Comment updated' }
  },
  async plan_comment_reply(wsId: string, a: any) {
    const p = await planOfWorkspace(wsId)
    if (!p) return { text: 'This chat is not a Plan mode plan', error: true }
    const text = String(a.text ?? '').trim()
    if (!text) return { text: 'Write the reply', error: true }
    const r = await pool.query(
      "update planner_comments set replies = replies || jsonb_build_array(jsonb_build_object('author', 'ai', 'text', $3::text, 'at', $4::bigint)), resolved = resolved or $5 where id=$1 and plan_id=$2",
      [String(a.id ?? ''), p.id, text, Date.now(), a.resolved === true]
    )
    if (!r.rowCount) return { text: 'No such comment on this plan', error: true }
    // What the thread settled: the planner writes it into the brief itself
    if (typeof a.from === 'string' && typeof a.to === 'string' && a.from.trim()) {
      if (!p.brief.content.includes(a.from)) {
        changed(p.id)
        return { text: 'Replied, but the brief was NOT changed: "from" is not in the brief. Read it again and call plan_brief_write, or reply again with from copied exactly.', error: true }
      }
      await saveBrief(p.id, p.brief.content.replace(a.from, () => String(a.to)))
      // Every comment on that passage keeps its place: now on the new text
      await requote(p.id, a.from, String(a.to))
      // Shown in the brief as a change the user accepts or rejects
      await recordChange(p.id, a.from, String(a.to), '', String(a.id))
      await pool.query("update planner_comments set outcome='edited', applied=$2 where id=$1", [String(a.id), String(a.to)])
    }
    changed(p.id)
    return { text: (a.from ? 'Brief changed. ' : '') + (a.resolved === true ? 'Replied and resolved' : 'Replied') }
  },
  /** The Gantt as it is: features, their nodes with ids, estimates and approvals */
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
  /** Adds or updates a feature with its four nodes; a changed doc goes back to draft */
  async plan_feature_save(wsId: string, a: any) {
    const p = await planOfWorkspace(wsId)
    if (!p) return { text: 'This chat is not a Plan mode plan', error: true }
    // The Gantt lists features as "<emoji> <title>": an emoji copied at the start of the title is the feature's emoji, not part of the title
    const lead = String(a.title ?? '').trim().match(/^(\p{Extended_Pictographic}[\u{FE0F}\u{200D}\p{Extended_Pictographic}\p{Emoji_Modifier}]*)\s*/u)
    const title = (lead ? String(a.title).trim().slice(lead[0].length) : String(a.title ?? '')).trim()
    if (lead && !a.emoji) a.emoji = lead[1]
    if (!title) return { text: 'Give the feature a title', error: true }
    const nodes: any[] = Array.isArray(a.nodes) ? a.nodes : []
    const all = (await pool.query('select id, title, ord from planner_features where plan_id=$1', [p.id])).rows
    const deps = (Array.isArray(a.deps) ? a.deps : []).map((x: any) => String(x)).map((x: string) => all.find((f: any) => f.id === x || f.title === x)?.id).filter(Boolean)
    let id = a.id ? String(a.id) : ''
    if (id && !all.some((f: any) => f.id === id)) return { text: 'No such feature on this plan', error: true }
    if (id) await pool.query('update planner_features set title=$2, emoji=coalesce($3, emoji), deps=$4 where id=$1', [id, title, a.emoji ?? null, deps])
    else {
      if (!nodes.some((n) => n.kind === 'build') || !nodes.some((n) => n.kind === 'test'))
        return { text: 'A new feature needs at least its build and test nodes (spec and design only when it needs them)', error: true }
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
      // One doc per node: parts the model still sends become sections of it
      const parts = Array.isArray(n.parts) ? n.parts.filter((x: any) => x?.title) : []
      const doc = parts.length ? withParts(String(n.doc ?? cur?.doc ?? ''), parts.map((x: any) => ({ title: String(x.title), doc: String(x.doc ?? '') }))) : n.doc
      const est = n.estimate_hours ?? (parts.length ? parts.reduce((s: number, x: any) => s + (Number(x.estimate_hours) || 0), 0) : undefined)
      await save({ ...n, doc, estimate_hours: est }, kind, null, NODE_KINDS.indexOf(kind), cur)
    }
    // Nodes the feature turned out not to need: gone from the Gantt (build and test stay)
    const drop = (Array.isArray(a.remove_nodes) ? a.remove_nodes : []).map(String).filter((k: string) => k === 'spec' || k === 'design')
    if (drop.length) await pool.query('delete from planner_nodes where feature_id=$1 and parent_id is null and kind = any($2::text[])', [id, drop])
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
  async plan_gantt_done(wsId: string, a: any) {
    const p = await planOfWorkspace(wsId)
    if (!p) return { text: 'This chat is not a Plan mode plan', error: true }
    const gaps = contractGaps(p.brief.content, a)
    if (gaps.length) return { text: `Not done: the docs do not cover the whole brief yet. Fix each, save the features, and call plan_gantt_done again:\n${gaps.map((g) => `- ${g}`).join('\n')}`, error: true }
    await pool.query("update planner_plans set gantt_status='ready', journeys=$2 where id=$1", [p.id, JSON.stringify(a.journeys)])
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
