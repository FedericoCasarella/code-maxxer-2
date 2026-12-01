import { randomUUID } from 'node:crypto'
import type { EngineEvent, SendOptions, Workspace } from '@shared/types'
import type { BriefComment, BriefVersion, Plan } from '@shared/planner'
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
  id: r.id, author: r.author, quote: r.quote, text: r.text, suggestion: r.suggestion ?? null, resolved: r.resolved, at: ms(r.created_at)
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

export async function review(id: string, prompt: string): Promise<Plan> {
  const p = await get(id)
  if (!p.brief.content.trim()) throw new Error('The brief is empty')
  await pool.query("update planner_plans set brief_status='review' where id=$1", [id])
  changed(id)
  await ask(p, prompt)
  return get(id)
}

export async function confirm(id: string): Promise<Plan> {
  const p = await get(id)
  if (!p.brief.content.trim()) throw new Error('The brief is empty')
  if (p.brief.status === 'review') throw new Error('The review is still running')
  if (await openAiComments(id)) throw new Error('Resolve the reviewer\'s comments first')
  const version = p.brief.version + 1
  await pool.query('insert into planner_brief_versions(plan_id, version, content) values($1,$2,$3)', [id, version, p.brief.content])
  await pool.query("update planner_plans set brief_status='confirmed', brief_version=$2 where id=$1", [id, version])
  changed(id)
  return get(id)
}

export async function resolveComment(commentId: string, resolved: boolean): Promise<void> {
  const r = (await pool.query('update planner_comments set resolved=$2 where id=$1 returning plan_id', [commentId, resolved])).rows[0]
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
  await resolveComment(commentId, true)
  return get(p.id)
}

export async function versions(id: string): Promise<BriefVersion[]> {
  return (await pool.query('select * from planner_brief_versions where plan_id=$1 order by version desc', [id])).rows.map((r) => ({ version: r.version, content: r.content, at: ms(r.created_at) }))
}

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
    'quote the exact passage it is about (copied verbatim from the brief, a sentence or a list item), say what is missing, unclear or wrong, ask the questions that must be answered, ' +
    'and when you can, give a rewrite of that passage as suggestion (it replaces the quote if the user accepts it: same markdown, only that passage). ' +
    'Cover gaps in requirements, edge cases, security, data, roles, and conflicts with what the codebase already does. A few sharp comments beat many small ones. ' +
    'Write each comment as short markdown that reads at a glance: one line saying the problem, then options or questions as a bullet list (never "(a) … (b) …" inline), key words in bold. ' +
    'Then call mcp__cm2__plan_review_done with a one-line summary, and reply in one or two lines. ' +
    'ONE COMMENT AGAIN (when a message asks you to look again at [comment <id>], the user\'s or yours): read the brief as it is now, then update that comment with mcp__cm2__plan_comment_update: ' +
    'a sharper text, the quote copied verbatim from the brief, a rewrite as suggestion; or resolved: true when the brief already answers it. Reply in one line. ' +
    'Write the brief, the comments and your answers in the language of the user\'s messages; answers short.'
  )
}

/** The planner's tools on the cm2 MCP server (registered as app actions in index.ts). */
export const plannerActions = {
  async plan_brief_read(wsId: string) {
    const p = await planOfWorkspace(wsId)
    if (!p) return { text: 'This chat is not a Plan mode plan', error: true }
    const open = (await comments(p.id)).filter((c) => !c.resolved)
    return {
      text:
        `Brief (${p.brief.status}, version ${p.brief.version}):\n\n${p.brief.content || '(empty)'}` +
        (open.length ? `\n\nOpen comments:\n${open.map((c) => `- [comment ${c.id}, by ${c.author}] "${c.quote}": ${c.text}`).join('\n')}` : '')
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
  if (!p || p.brief.status !== 'review') return
  // Stopped or failed: back to draft, never confirmed on its own
  await pool.query("update planner_plans set brief_status='draft' where id=$1 and brief_status='review'", [p.id])
  changed(p.id)
}
