import { execFile } from 'node:child_process'
import { createHash } from 'node:crypto'
import { existsSync, readFileSync, statSync } from 'node:fs'
import { join } from 'node:path'
import { promisify } from 'node:util'
import { bin, shellEnv } from './bins'
import type { Block, EngineEvent, Message, SendOptions, Workspace } from '@shared/types'
import { featureDeps, type ExecCostStep, type ExecDetail, type ExecEdit, type Execution, type FeatureRun, type FeatureRunStatus, type GanttFeature, type NodeKind } from '@shared/planner'
import { db, pool } from '../db'
import { prNow } from './github'
import { listModels } from './models'
import { gantt, get } from './planner'

/*
 * Plan mode, step 3: execution. Once every doc of the Gantt is approved and the user presses start, the orchestrator
 * builds the features on hidden branches of their own, in the Gantt's order: a feature starts when the features it
 * depends on are merged, at most MAX at once (the load on the machine). Each runs the execution pipeline (Spec → Design → Build →
 * QA → Security → Verify against the docs → Ship); in Ship the agent pushes, opens the pull request and merges it (the user allowed those pushes
 * by starting). A feature is done once its PR is merged. When one merges, the features whose merge was held up are
 * told to bring the new base in and try again.
 */

export const EXECUTION_SCHEMA = `
alter table planner_plans add column if not exists exec_status text not null default 'none';
alter table planner_plans add column if not exists exec_started_at timestamptz;
alter table planner_plans add column if not exists exec_branch text;
alter table planner_plans add column if not exists exec_base text;
alter table planner_plans add column if not exists exec_pr_url text;
alter table planner_plans add column if not exists exec_style text;
alter table planner_plans add column if not exists exec_accept_ws text;
alter table planner_plans add column if not exists exec_accept_status text;
alter table planner_exec add column if not exists docs_hash text;
alter table planner_exec add column if not exists mode text not null default 'build';
create table if not exists planner_exec (
  feature_id text primary key references planner_features(id) on delete cascade,
  plan_id text not null references planner_plans(id) on delete cascade,
  workspace_id text, branch text, base text, status text not null default 'queued',
  started_at timestamptz, ended_at timestamptz, pr_url text, note text, tries int not null default 0
);
`

/** At most this many features are worked on at once, across all plans */
export const MAX = 3
/** How many times a held-up merge is tried again before the feature waits for the user */
const TRIES = 3
const PIPELINE = 'plan-exec'

type Wiring = {
  emit: (e: EngineEvent) => void
  send: (o: SendOptions) => void
  isRunning: (wsId: string) => boolean
  stop: (wsId: string) => void
  /** The questions a branch's run is waiting on */
  openAsks: (wsId: string) => Extract<Block, { kind: 'ask' }>[]
  /** A branch taken back: its chat, its worktree and its local branch go */
  discard: (wsId: string) => Promise<void>
  /** The plan's own branch, made from the project's integration branch and pushed; base: the branch it goes into at the end */
  planBranch: (projectId: string, name: string) => Promise<{ branch: string; base: string }>
  /** A hidden branch for the feature, from the tip of the plan's branch (its PR goes into it) */
  branch: (projectId: string, name: string, from: string) => Promise<{ ws: Workspace }>
  /** The plan's pull request into the integration branch, for the user to review and merge; its URL */
  openPr: (projectId: string, head: string, base: string, title: string, body: string) => Promise<string>
  /** Whether that pull request is still open (not merged, not closed) */
  prOpen: (projectId: string, url: string) => Promise<boolean>
}
let wiring: Wiring | null = null
export function setExecutionWiring(w: Wiring) {
  wiring = w
  // Features whose PR was waiting on checks, and features waiting for a slot: looked at again now and then
  setInterval(() => void poll().catch((e) => console.warn('[plan-exec]', e.message)), 60_000)
  // The pipeline as this version defines it, before any feature starts
  void ensurePipeline().then(restartCut).then(enforceOrder).then(tick).catch((e) => console.warn('[plan-exec]', e.message))
}
const changed = (planId: string) => wiring?.emit({ type: 'planner', planId })
const ms = (d: Date | string | null) => (d ? new Date(d).getTime() : null)

/** A branch the plan's execution is working on (nobody answers its questions) */
export const isExecBranch = async (wsId: string) =>
  !!(await pool.query("select 1 from planner_exec where workspace_id=$1 and status='running'", [wsId])).rows[0] || (await isAcceptance(wsId, ['running']))

/** The branch where the whole plan is tested end to end before its PR */
const isAcceptance = async (wsId: string, states: string[]) =>
  !!(await pool.query('select 1 from planner_plans where exec_accept_ws=$1 and exec_accept_status = any($2::text[])', [wsId, states])).rows[0]

/** The pushes of the execution's branches go without asking: the user allowed them by starting it */
export const preAllowedPush = async (wsId: string) =>
  !!(await pool.query("select 1 from planner_exec where workspace_id=$1 and status in ('running','merging')", [wsId])).rows[0] || (await isAcceptance(wsId, ['running']))

/** The pipeline's steps, grouped as the Gantt's four nodes: QA, Security and Ship are the Testing node */
const NODE_OF: Record<string, NodeKind> = { spec: 'spec', design: 'design', build: 'build', qa: 'test', security: 'test', verify: 'test', ship: 'test', /* the first version's step */ plan: 'spec' }

const PIPELINE_NODES = [
  { id: 'spec', role: 'plan', agentId: 'planner', label: 'Spec', instructions: 'Read the feature\'s approved docs in the task and the code they touch. Plan the change and its acceptance criteria from the Spec doc. Check brain_search for related decisions. No code yet.' },
  { id: 'design', role: 'build', agentId: 'builder', label: 'Design', instructions: 'Build every screen, state and component the Design doc describes, exactly as it says (UI only, wired to stubs where the logic is not there yet). Install each component the doc names from its source and use it where the doc says; never build a look-alike by hand. A feature with no UI passes this step with a note saying so.' },
  { id: 'build', role: 'build', agentId: 'builder', label: 'Development', instructions: 'Implement the logic as the Development doc describes it and wire the screens to it, unit tests included. Fix open issues first.' },
  {
    id: 'qa', role: 'qa', agentId: 'qa', label: 'QA', onFail: 'build',
    instructions: 'Run the unit tests and the repo\'s own checks (typecheck, lint, build). Then test the feature in practice as a user would, following the Testing doc of the task: start the app or call the API, use the browser tools for UI. Record every failure as an issue; verdict failed if any.'
  },
  { id: 'security', role: 'security', agentId: 'security', label: 'Security', onFail: 'build', instructions: 'Check the diff for injection, secrets, unsafe input handling, auth gaps. Record issues and fail if found.' },
  {
    id: 'verify', role: 'review', agentId: 'reviewer', label: 'Verify', onFail: 'build',
    instructions: [
      'Check that what was built is what the user approved. Do not fix anything here: you are the user\'s eyes.',
      '- Go through the brief\'s lines this feature covers and every point of the feature\'s docs (Spec, Design, Development, Testing) one by one, and find each in the code and in the running app.',
      '- Design: every component the doc names is installed and used where it says (check the imports), no control is a hand-made look-alike or a plain HTML element where the design system has a component, and every control uses its dedicated component by the affectui skill\'s Decision rules (the model choice is Model Picker, even inside a composer); look at each screen and state in the browser.',
      '- Each component is whole: open its page (the link in the doc) and compare it with the screen, part by part. Every part the page shows is there and filled with real data (Model Picker: the speed, quality and cost bars, the time and price row, a logo per model); a part hidden, emptied or re-arranged with outside CSS, a raw id where a name belongs, an initial where a logo belongs is a gap.',
      '- The whole app, not only this feature: list components/ui and every import of it. One style only (the one the task names): an item installed or imported in the other style, an item in both styles, or a component file edited by hand (diff it against the registry) is a gap.',
      '- A gap in the docs, the design system or the style is blocking, never minor.',
      '- Use the feature as the user would, through its main journeys end to end with real data (a real CLI session, a real reply, a real save), not stubs: it must work and make sense to a person, and match the quality the brief asks for.',
      '- Record every gap as an issue (the doc line and what is there instead) and fail; passed only when every point is there and works.'
    ].join('\n')
  },
  {
    id: 'ship', role: 'ship', agentId: 'shipper', label: 'Ship',
    instructions: [
      'Commit the work with a clear message. Push the branch (git push -u origin HEAD) and open a pull request into the base branch named in the task with gh pr create (title: the feature; body: what it does and how it was tested).',
      'Then merge it with gh pr merge (squash if the repo allows it, else merge; never --admin, never force-push).',
      'If the merge does not go, find out why before anything else:',
      '- the base moved or conflicts: git fetch origin, merge origin/<base> into this branch, resolve the conflicts keeping what both sides meant, run the tests and checks again, push, merge;',
      '- required checks still running: wait for them (gh pr checks --watch), fix what fails, then merge;',
      '- a rule you cannot meet (a required review, a protected branch): record it as an issue and fail with that reason, do not work around it.',
      'Passed only once gh pr view says MERGED.'
    ].join('\n')
  }
]

const ACCEPT = 'plan-accept'
const ACCEPT_NODES = [
  {
    id: 'fix', role: 'build', agentId: 'builder', label: 'Fix',
    instructions: 'Fix every open issue of this run (brain_search the issues recorded by Acceptance), each the way the docs and the journeys say, tests included. On the first pass there is none yet: pass right away with already_done set to the sha of HEAD (git rev-parse HEAD) and the note "nothing to fix yet".'
  },
  {
    id: 'accept', role: 'review', agentId: 'reviewer', label: 'Acceptance', onFail: 'fix',
    instructions: [
      'Every feature of the plan is merged: test the WHOLE product as the user will, before it reaches them. Do not fix anything here: you are the user\'s eyes.',
      '- Start the app as the brief says (one command if it says so) and walk every journey of the task step by step in the browser and with real data: a real CLI session, a real reply, a real save, the done scenario of the brief to its last step. Where a real account or secret is needed, check that the product asks for every value at the step the journey says (an address and a server, not only a password).',
      '- At each step: is every value the product needs asked right there, in the flow? Would a person know what to do? Does the product\'s agent ask for the facts it misses before it acts?',
      '- Where the brief has the product\'s own agents build something for the user (a plugin, a tool), ask them for it in the running app as the user would, in the user\'s own words (the brief\'s example request), and judge the whole conversation: it asks what it is missing (e.g. which mailbox, provider and server), builds it, installs it with the confirmation, asks the secret, and the result works. A dumb or half answer is a blocking gap, even if the code looks right.',
      '- Go through the brief line by line and every doc of every feature: each point is there and works.',
      '- Design across the whole app: every control uses its dedicated component by the affectui skill\'s Decision rules (the model choice is Model Picker, even inside a composer), the components the docs name are installed and used, one style only (the one the task names: no item in the other style, none in both), no component file edited by hand; each component whole as its page shows it (every part filled with real data, none hidden or re-arranged with outside CSS, product names and logos, never raw ids or initials); look at each screen and state.',
      '- Record every gap as a blocking issue (the brief or doc line, the journey step, and what is there instead) and fail. Passed only when every journey works end to end and every point is there.'
    ].join('\n')
  },
  {
    id: 'ship', role: 'ship', agentId: 'shipper', label: 'Ship',
    instructions: 'If nothing changed on this branch, pass with the note "no changes". Otherwise commit, push (git push -u origin HEAD), open a pull request into the base branch named in the task with gh pr create, and merge it with gh pr merge (never --admin, never force-push); the base moved: merge origin/<base> in and test again. Passed only once gh pr view says MERGED, or with no changes.'
  }
]

/** The pipeline for a feature with these nodes: a node the feature does not have is not a step (its id names what it lacks) */
async function ensurePipeline(kinds: NodeKind[] = ['spec', 'design', 'build', 'test']): Promise<string> {
  const missing = (['spec', 'design'] as const).filter((k) => !kinds.includes(k))
  const id = missing.length ? `${PIPELINE}-no-${missing.join('-')}` : PIPELINE
  const nodes = PIPELINE_NODES.filter((n) => !missing.includes(NODE_OF[n.id] as 'spec' | 'design'))
  await pool.query(
    `insert into pipelines(id,name,description,nodes,max_loops,flash) values($1,$2,$3,$4,$5,true)
     on conflict (id) do update set nodes=excluded.nodes, max_loops=excluded.max_loops, created_at=now()`,
    [id, 'Plan execution', nodes.map((n) => n.label).join(' → ') + ' (PR merged)', JSON.stringify(nodes), 5]
  )
  return id
}

async function ensureAcceptPipeline(): Promise<string> {
  await pool.query(
    `insert into pipelines(id,name,description,nodes,max_loops,flash) values($1,$2,$3,$4,$5,true)
     on conflict (id) do update set nodes=excluded.nodes, max_loops=excluded.max_loops, created_at=now()`,
    [ACCEPT, 'Plan acceptance', ACCEPT_NODES.map((n) => n.label).join(' → '), JSON.stringify(ACCEPT_NODES), 6]
  )
  return ACCEPT
}

const REVISE = 'plan-revise'
const REVISE_NODES = [
  {
    id: 'check', role: 'review', agentId: 'reviewer', label: 'Check', onFail: 'fix',
    instructions: [
      'The feature is already built and merged into the base branch, but its docs were revised since. Find what the code does not do as the docs, the journeys and the contract now say. Do not fix anything here.',
      '- Go through every point of the feature\'s docs (Spec, Design, Development, Testing) and every journey step it covers, and find each in the code and in the running app.',
      '- Record each difference as a blocking issue (the doc line, and what is there instead) and fail: the Fix step takes them. Nothing differs: pass with the note "already as the docs say".'
    ].join('\n')
  },
  {
    id: 'fix', role: 'build', agentId: 'builder', label: 'Fix',
    instructions: 'Bring the code in line with the docs: fix every open issue, each the way the docs and the journeys say, tests included. Change only what differs; keep what is already right and what other features rely on. No open issue: pass right away with already_done set to the sha of HEAD (git rev-parse HEAD) and the note "nothing to change".'
  },
  ...PIPELINE_NODES.filter((n) => n.id !== 'spec' && n.id !== 'design' && n.id !== 'build' && n.id !== 'ship').map((n) => ('onFail' in n ? { ...n, onFail: 'fix' } : n)),
  {
    ...PIPELINE_NODES.find((n) => n.id === 'ship')!,
    instructions: 'Nothing changed on this branch (git diff and git log against the base show nothing): pass with the note "no changes". Otherwise:\n' + PIPELINE_NODES.find((n) => n.id === 'ship')!.instructions
  }
]

async function ensureRevisePipeline(): Promise<string> {
  await pool.query(
    `insert into pipelines(id,name,description,nodes,max_loops,flash) values($1,$2,$3,$4,$5,true)
     on conflict (id) do update set nodes=excluded.nodes, max_loops=excluded.max_loops, created_at=now()`,
    [REVISE, 'Plan revision', REVISE_NODES.map((n) => n.label).join(' → ') + ' (PR merged)', JSON.stringify(REVISE_NODES), 5]
  )
  return REVISE
}

/** A feature's docs as they are, in one fingerprint: a feature built from other docs is revised when the plan runs again */
export const docsHash = (f: GanttFeature) =>
  createHash('sha1').update(['spec', 'design', 'build', 'test'].map((k) => f.nodes.find((n) => n.kind === k)?.doc ?? '').join('\u0000')).digest('hex')

/** The features to build again: built from docs that changed since, or added after the plan ran */
async function staleFeatures(planId: string, fs: GanttFeature[]): Promise<string[]> {
  const rows = new Map<string, any>((await pool.query('select feature_id, status, docs_hash from planner_exec where plan_id=$1', [planId])).rows.map((r: any) => [r.feature_id, r]))
  return fs.filter((f) => {
    const r = rows.get(f.id)
    return !r || (r.status === 'merged' && r.docs_hash !== docsHash(f))
  }).map((f) => f.id)
}

/* ---------- State ---------- */

const allApproved = (fs: GanttFeature[]) => fs.length > 0 && fs.every((f) => f.nodes.length > 0 && f.nodes.every((n) => n.status === 'approved'))

/** The last thing the agent did: its pipeline step and its last tool, or its last line */
function activityOf(msgs: Message[], step: string | null): string | null {
  const last = [...msgs].reverse().find((m) => m.role === 'assistant') as Extract<Message, { role: 'assistant' }> | undefined
  if (!last) return step
  const b = [...last.blocks].reverse().find((x) => x.kind === 'tool' || (x.kind === 'text' && x.text.trim()))
  let what = ''
  if (b?.kind === 'tool') what = b.file ? `${b.name} ${b.file.path.split('/').pop()}` : (summary(b) ?? b.name)
  else if (b?.kind === 'text') what = b.text.trim().split('\n')[0].slice(0, 120)
  return [step, what].filter(Boolean).join(' · ') || null
}
function summary(b: Extract<Block, { kind: 'tool' }>): string | null {
  const i = (b.input ?? {}) as Record<string, unknown>
  const v = i.command ?? i.description ?? i.pattern ?? i.url ?? i.file_path
  return typeof v === 'string' ? `${b.name} ${v.split('\n')[0].slice(0, 80)}` : null
}

export async function execution(planId: string): Promise<Execution> {
  const p = (await pool.query('select exec_status, exec_started_at, exec_branch, exec_pr_url from planner_plans where id=$1', [planId])).rows[0]
  if (!p) throw new Error('Plan not found')
  const stale = p.exec_status === 'done' ? await staleFeatures(planId, (await gantt(planId)).features) : []
  const rows = (await pool.query('select * from planner_exec where plan_id=$1', [planId])).rows
  const runs: FeatureRun[] = await Promise.all(
    rows.map(async (r: any) => {
      let activity: string | null = null
      let cost = 0
      let phases: FeatureRun['phases'] = {}
      if (r.workspace_id) {
        const msgs = await db.messages(r.workspace_id)
        phases = phasesOf(segmentsOf(msgs))
        // A run on the first version's pipeline had no Design step: the design was built in its Build step, so that
        // node takes Build's time
        const steps = new Set(((await db.runs(r.workspace_id)).at(-1)?.nodes ?? []).map((n) => NODE_OF[n.id]))
        if (steps.size && !steps.has('design') && phases.build) phases.design = phases.build
        cost = msgs.reduce((s, m) => s + (m.role === 'assistant' ? (m.cost ?? 0) : 0), 0)
        if (r.status === 'running') {
          const run = (await db.runs(r.workspace_id)).at(-1)
          const node = run?.current ? run.nodes.find((n) => n.id === run.current)?.label ?? null : null
          activity = activityOf(msgs, node)
        }
      }
      // Waiting for a secret: the feature waits for the user, the question is in its chat
      const secret = r.status === 'running' && r.workspace_id ? wiring?.openAsks(r.workspace_id).find((a) => a.secret)?.secret : undefined
      return {
        featureId: r.feature_id, workspaceId: r.workspace_id, branch: r.branch, status: secret ? 'blocked' : r.status, startedAt: ms(r.started_at), endedAt: ms(r.ended_at),
        asking: !!secret,
        prUrl: r.pr_url, note: secret ? `Needs the secret ${secret.name}` : r.note, activity, cost, phases
      }
    })
  )
  return { status: p.exec_status, startedAt: ms(p.exec_started_at), max: MAX, runs, branch: p.exec_branch ?? null, prUrl: p.exec_pr_url ?? null, stale }
}

export async function startExecution(planId: string): Promise<Execution> {
  const g = await gantt(planId)
  if (!allApproved(g.features)) throw new Error('Approve every doc of the Gantt first')
  await ensurePipeline()
  const cur = (await pool.query('select exec_branch, exec_status from planner_plans where id=$1', [planId])).rows[0]
  // Started again after it ran: nothing is built from scratch. On the plan's own branch, the features whose docs changed
  // since are revised (checked against their docs and fixed), new ones are built, then the whole plan is tested again
  if (cur?.exec_status === 'done' && cur.exec_branch) {
    const stale = await staleFeatures(planId, g.features)
    await pool.query(
      "update planner_exec set status='queued', mode='revise', workspace_id=null, branch=null, base=null, started_at=null, ended_at=null, pr_url=null, note=null, tries=0 where plan_id=$1 and feature_id = any($2::text[])",
      [planId, stale]
    )
    for (const f of g.features) await pool.query('insert into planner_exec(feature_id, plan_id) values($1,$2) on conflict (feature_id) do nothing', [f.id, planId])
    await pool.query("update planner_plans set exec_status='running', exec_accept_ws=null, exec_accept_status=null where id=$1", [planId])
    changed(planId)
    if (stale.length) await tick()
    else await accept(planId)
    return execution(planId)
  }
  // The plan works on a branch of its own: the features merge into it, never into the integration branch itself
  if (!cur?.exec_branch) {
    const plan = await get(planId)
    const { branch, base } = await wiring!.planBranch(plan.projectId, `plan/${slug(plan.name)}-${planId.replace(/^pl_/, '').slice(0, 6)}-${Date.now().toString(36).slice(-4)}`)
    await pool.query('update planner_plans set exec_branch=$2, exec_base=$3 where id=$1', [planId, branch, base])
  }
  // One design-system style for the whole app, fixed once for every feature: the docs' (classic only when they say so), else clean
  const docs = [(await get(planId)).brief.content, ...g.features.flatMap((f) => f.nodes.map((n) => n.doc))].join('\n')
  const style = /\bclassic(o|a)?\b(?![^\n]*\bclean\b)/i.test(docs) && /\b(stile|style)\s+classic|classic\s+style/i.test(docs) ? 'classic' : 'clean'
  await pool.query('update planner_plans set exec_style=coalesce(exec_style, $2) where id=$1', [planId, style])
  await pool.query("update planner_plans set step='execution', exec_status='running', exec_started_at=coalesce(exec_started_at, now()) where id=$1", [planId])
  for (const f of g.features)
    await pool.query('insert into planner_exec(feature_id, plan_id) values($1,$2) on conflict (feature_id) do nothing', [f.id, planId])
  changed(planId)
  await tick()
  return execution(planId)
}

/* ---------- The orchestrator ---------- */

let ticking = false
/** Starts the features that can go: deps merged, a slot free, in the Gantt's order (plans by when they started) */
async function tick(): Promise<void> {
  if (ticking || !wiring) return
  ticking = true
  try {
    for (;;) {
      const busy = Number((await pool.query("select count(*) from planner_exec where status='running'")).rows[0].count)
      if (busy >= MAX) return
      const next = await nextFeature()
      if (!next) return
      await launch(next.planId, next.feature)
    }
  } finally {
    ticking = false
  }
}

async function nextFeature(): Promise<{ planId: string; feature: GanttFeature } | null> {
  const plans = (await pool.query("select id from planner_plans where exec_status='running' order by exec_started_at")).rows
  for (const { id } of plans) {
    const g = await gantt(id)
    const st = new Map<string, FeatureRunStatus>(
      (await pool.query('select feature_id, status from planner_exec where plan_id=$1', [id])).rows.map((r: any) => [r.feature_id, r.status])
    )
    const f = g.features.find((x, i) => st.get(x.id) === 'queued' && featureDeps(g.features, i).every((d) => !st.has(d) || st.get(d) === 'merged'))
    if (f) return { planId: id, feature: f }
  }
  return null
}

/** A feature's emoji and title, the emoji once even when the title already starts with it */
const label = (f: { emoji: string; title: string }) => (f.emoji && !f.title.startsWith(f.emoji) ? `${f.emoji} ${f.title}` : f.title)

const slug = (s: string) =>
  s.normalize('NFKD').replace(/[\u0300-\u036f]/g, '').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 40) || 'piano'

/** What every agent of the execution keeps to: the approved docs are requirements, the design system is used as it is */
const contract = (style: string) => {
  const variant = style === 'clean' ? '<slug>-clean' : '<slug>'
  return [
    'THE CONTRACT. The user wrote the brief and approved every doc below one by one: each line of them is a requirement, not a suggestion.',
    '- Build every point of the docs, in the place and the way they say. Nothing left out, nothing swapped for something easier.',
    '- Every component a doc names is installed from its own source (for affectUI: the affectui skill and `npx shadcn@latest add https://www.affectui.com/r/<slug>.json`, screens included) and used where the doc says. Never a look-alike built by hand.',
    '- A control the docs name no component for: take the same design system\'s component for it, following the affectui skill\'s Decision rules. Never a plain HTML element styled by hand.',
    '- A component named for a whole area (a screen, Chat Composer) does not replace the dedicated component of a control inside it: the model choice is Model Picker even inside Chat Composer (put it in the composer\'s toolbar), a date range is Date Range Picker, a choice to search is Combobox, and so on by the Decision rules.',
    `- One affectUI style for the whole app: ${style}. Install only \`${variant}\`, never the other style of an item; if the repo already has an item in the other style, replace it with this one.`,
    '- Never edit an installed component\'s file (components/ui/*): change content and props only. If an item lacks something, build around it, or take the item that has it.',
    '- A component is used whole, as its page shows it: every part it has is fed with real data through its props (Model Picker: speed, quality and cost of each model, its time to first token and price, its logo). A part with no data yet means the data is missing: add it (the catalog, the API, the table), never hide the part. Never style, hide or re-arrange a component\'s inner parts from outside (no CSS on its .ui-* classes).',
    '- What a person reads is written for a person: a model, a provider or a tool shows its product name and its logo, never a raw id (ollama/qwen2.5:7b-instruct) or an initial in place of the logo.',
    '- code-maxxer checks the design in the files when you report Design, Verify or Acceptance passed (each component the docs name installed and imported, no outside CSS on a component\'s parts) and refuses the step otherwise.',
    '- The brief says what the user expects of the whole product and why; the result must be at least as good as the best the user could build by hand. The main user journeys of the brief must work end to end for real, not only pass tests.',
    '- Every value the product needs from the user (an address, a server, an account, a choice) is asked right where the journeys below say, in the flow: never left only to a settings page the user must find, never a guessed default. The product\'s own agents ask for the facts they miss before they act.',
    '- Before you finish a step, read the docs and the journeys again and check each point against what you built.'
  ]
}

/** The journeys the planner walked: each step with what the user does and sees, and where every value comes from */
const journeysOf = (js: any): string[] => {
  if (!Array.isArray(js) || !js.length) return []
  const out = ['', '# The user journeys (each must work end to end, as written)', '']
  for (const j of js) {
    out.push(`## ${j?.name ?? ''}`)
    for (const [i, st] of (Array.isArray(j?.steps) ? j.steps : []).entries()) {
      out.push(`${i + 1}. ${st?.user ?? ''} → ${st?.sees ?? ''} (${st?.doc ?? ''})`)
      for (const inp of Array.isArray(st?.inputs) ? st.inputs : []) out.push(`   - ${inp?.value}: ${inp?.from}`)
    }
    out.push('')
  }
  return out
}

const KIND_TITLE = { spec: 'Spec', design: 'Design', build: 'Development', test: 'Testing' } as const

async function launch(planId: string, f: GanttFeature) {
  const plan = await get(planId)
  // Taken before the branch is made, so a second tick can't start it again
  const took = await pool.query("update planner_exec set status='running', started_at=now(), note=null where feature_id=$1 and status='queued' returning 1", [f.id])
  if (!took.rowCount) return
  try {
    const pr = (await pool.query('select exec_branch, exec_style, journeys from planner_plans where id=$1', [planId])).rows[0]
    const base: string | undefined = pr?.exec_branch
    if (!base) throw new Error('The plan has no branch of its own')
    const style: string = pr.exec_style ?? 'clean'
    const { ws } = await wiring!.branch(plan.projectId, `plan ${f.title.replace(/[^\p{L}\p{N}\s-]/gu, ' ')}`, base)
    await pool.query('update planner_exec set workspace_id=$2, branch=$3, base=$4, docs_hash=$5 where feature_id=$1', [f.id, ws.id, ws.branch, base, docsHash(f)])
    const revise = (await pool.query('select mode from planner_exec where feature_id=$1', [f.id])).rows[0]?.mode === 'revise'
    const all = (await gantt(planId)).features
    const deps = featureDeps(all, all.findIndex((x) => x.id === f.id))
    const done = all.filter((x) => deps.includes(x.id)).map(label)
    const docsOf = (x: GanttFeature, h: string) => x.nodes.map((n) => `${h} ${KIND_TITLE[n.kind]}\n\n${n.doc.trim()}`).join('\n\n')
    const others = all.filter((x) => x.id !== f.id).map((x) => `## ${label(x)}\n\n${docsOf(x, '###')}`).join('\n\n')
    const task = [
      revise
        ? `Revise the feature "${f.title}" of the plan "${plan.name}": it is already built and merged into ${base}, but its docs were revised since. Bring it in line with them, without rebuilding what is already right.`
        : `Build the feature "${f.title}" of the plan "${plan.name}".`,
      `You work on the branch ${ws.branch}; its pull request goes into ${base}.`,
      ...(done.length ? [`Already merged into ${base} before you: ${done.join(', ')}.`] : []),
      'Other features of the plan may be built at the same time on their own branches: keep to this feature\'s files where you can.',
      'Nobody answers questions while the plan runs: never ask the user. Decide by yourself from the brief, the approved docs and the code, and record each decision with brain_record(kind="decision"). The only exception is a secret you cannot work without: ask for it with secret_request.',
      '',
      ...contract(style),
      '',
      '# The brief',
      '',
      plan.brief.content.trim(),
      '',
      `# This feature: ${label(f)}`,
      '',
      docsOf(f, '##'),
      ...journeysOf(pr.journeys),
      ...(others ? ['', '# The rest of the plan (built by other features: for context, do not build it here)', '', others] : [])
    ].join('\n')
    changed(planId)
    await send(ws.id, task, label(f), { kind: 'pipeline', pipelineId: revise ? await ensureRevisePipeline() : await ensurePipeline(f.nodes.map((n) => n.kind)) })
  } catch (e: any) {
    await pool.query("update planner_exec set status='failed', ended_at=now(), note=$2 where feature_id=$1", [f.id, e?.message ?? String(e)])
    changed(planId)
  }
}

async function send(wsId: string, text: string, notice: string, mode: SendOptions['mode']) {
  const o = (await db.getSetting<any>('opts:last')) ?? {}
  wiring!.send({
    workspaceId: wsId, text, notice,
    model: o.model ?? (await listModels(false))[0]?.id ?? 'claude-opus-5-5',
    effort: o.effort ?? 'medium',
    // Nobody is there to allow each command: the run goes on its own once the user started it
    fullAccess: true,
    mode
  })
}

/** A turn ended on a feature's branch: merged → done and the next ones start; else why it stopped */
export async function runEnded(wsId: string): Promise<void> {
  if (await acceptEnded(wsId)) return
  const r = (await pool.query("select * from planner_exec where workspace_id=$1 and status in ('running','merging')", [wsId])).rows[0]
  if (!r || !wiring) return
  // A pipeline handing over to another model goes on in a new turn
  await new Promise((ok) => setTimeout(ok, 3000))
  if (wiring.isRunning(wsId)) return
  const pr = await prNow(wsId).catch(() => null)
  const msgs = await db.messages(wsId)
  const last = [...msgs].reverse().find((m) => m.role === 'assistant') as Extract<Message, { role: 'assistant' }> | undefined
  const run = (await db.runs(wsId)).at(-1)
  const reply = last?.blocks.filter((b) => b.kind === 'text').map((b) => (b as { text: string }).text).join('\n').trim().slice(-600) ?? ''
  let status: FeatureRunStatus
  let note: string | null = null
  if (pr?.state === 'merged') status = 'merged'
  // A revision that found the feature already as its docs say: nothing to merge
  else if (!pr && r.mode === 'revise' && run?.nodes.find((n) => n.id === 'ship')?.status === 'passed') status = 'merged'
  else if (last?.interrupted || /stopped by the user/i.test(last?.error ?? '') || run?.status === 'stopped') status = 'stopped'
  else if (pr && (pr.state === 'merging' || pr.state === 'open')) {
    // Merged on GitHub but not on the base yet, or held up: looked at again, and tried again when another feature merges
    status = 'merging'
    note = reply || null
  } else if (run?.status === 'waiting') {
    status = 'blocked'
    note = run.wait?.kind === 'budget' ? 'Out of QA loops: decide in the branch chat' : 'Waiting for you in the branch chat'
  } else {
    status = last?.error || run?.status === 'failed' ? 'failed' : 'blocked'
    note = last?.error || reply || 'Ended without a merged pull request'
  }
  await pool.query(
    'update planner_exec set status=$2, note=$3, pr_url=coalesce($4, pr_url), ended_at=case when $2 in (\'merged\',\'failed\',\'stopped\') then now() else ended_at end where feature_id=$1',
    [r.feature_id, status, note, pr?.url ?? null]
  )
  changed(r.plan_id)
  if (status === 'merged') await merged(r.plan_id)
  await tick()
}

/** A feature merged: the base moved, so the features held at the merge bring it in and try again; the plan may be done */
async function merged(planId: string) {
  const held = (await pool.query("select * from planner_exec where plan_id=$1 and status='merging' and tries < $2", [planId, TRIES])).rows
  for (const h of held) {
    if (!h.workspace_id || wiring?.isRunning(h.workspace_id)) continue
    await pool.query("update planner_exec set status='running', tries=tries+1, note=null where feature_id=$1", [h.feature_id])
    await send(
      h.workspace_id,
      `Another feature was just merged into ${h.base}. Your pull request is not merged yet: fetch origin, merge origin/${h.base} into this branch, resolve any conflicts keeping what both sides meant, run the tests and checks again, push, then merge the PR with gh pr merge (never --admin, never force-push). If it still can't merge, say exactly why.`,
      'Base updated: merge again',
      { kind: 'direct' }
    )
  }
  const left = Number((await pool.query("select count(*) from planner_exec where plan_id=$1 and status <> 'merged'", [planId])).rows[0].count)
  if (!left) await accept(planId)
  changed(planId)
}

/**
 * Every feature merged into the plan's branch: before the plan goes to the user, the whole product is tested end to
 * end on a branch of the plan's own (its journeys, the brief, every doc, the design across the app), fixed there until
 * it passes, and merged into the plan's branch. Then the plan's PR.
 */
async function accept(planId: string) {
  const p = (await pool.query('select exec_branch, exec_style, exec_accept_ws, exec_accept_status, journeys from planner_plans where id=$1', [planId])).rows[0]
  if (!p?.exec_branch || !wiring) return
  if (p.exec_accept_status === 'merged') return finish(planId)
  if (p.exec_accept_ws && p.exec_accept_status === 'running') return
  const plan = await get(planId)
  try {
    const { ws } = await wiring.branch(plan.projectId, 'plan acceptance', p.exec_branch)
    await pool.query("update planner_plans set exec_accept_ws=$2, exec_accept_status='running' where id=$1", [planId, ws.id])
    const g = await gantt(planId)
    const docs = g.features.map((f) => `## ${label(f)}\n\n${f.nodes.map((n) => `### ${KIND_TITLE[n.kind]}\n\n${n.doc.trim()}`).join('\n\n')}`).join('\n\n')
    const task = [
      `Test the whole plan "${plan.name}" before it reaches the user, and fix it until it passes.`,
      `Every feature is merged into ${p.exec_branch}. You work on the branch ${ws.branch}; its pull request goes into ${p.exec_branch}.`,
      'Nobody answers questions while the plan runs: never ask the user. Decide from the brief, the approved docs and the journeys, and record each decision with brain_record(kind="decision"). The only exception is a secret you cannot work without: ask for it with secret_request.',
      '',
      ...contract(p.exec_style ?? 'clean'),
      '',
      '# The brief',
      '',
      plan.brief.content.trim(),
      ...journeysOf(p.journeys),
      '',
      '# Every feature\'s docs',
      '',
      docs
    ].join('\n')
    changed(planId)
    await send(ws.id, task, 'Collaudo del piano', { kind: 'pipeline', pipelineId: await ensureAcceptPipeline() })
  } catch (e: any) {
    await pool.query("update planner_plans set exec_accept_status='failed' where id=$1", [planId])
    console.warn('[plan-exec] acceptance', e?.message ?? e)
    changed(planId)
  }
}

/** The acceptance run ended: merged (or nothing to change) → the plan's PR; else it waits for the user in its chat */
async function acceptEnded(wsId: string): Promise<boolean> {
  const p = (await pool.query("select id from planner_plans where exec_accept_ws=$1 and exec_accept_status='running'", [wsId])).rows[0]
  if (!p || !wiring) return !!p
  await new Promise((ok) => setTimeout(ok, 3000))
  if (wiring.isRunning(wsId)) return true
  const run = (await db.runs(wsId)).at(-1)
  const pr = await prNow(wsId).catch(() => null)
  const shipped = run?.nodes.find((n) => n.id === 'ship')?.status === 'passed' && run?.nodes.find((n) => n.id === 'accept')?.status === 'passed'
  const status = pr?.state === 'merged' || (shipped && !pr) ? 'merged' : run?.status === 'stopped' ? 'stopped' : 'blocked'
  await pool.query('update planner_plans set exec_accept_status=$2 where id=$1', [p.id, status])
  changed(p.id)
  if (status === 'merged') await finish(p.id)
  return true
}

/** Every feature merged into the plan's branch: the plan goes to the integration branch as one pull request, which the
 *  user reviews and merges (never merged here) */
async function finish(planId: string) {
  const p = (await pool.query('select exec_branch, exec_base, exec_pr_url from planner_plans where id=$1', [planId])).rows[0]
  // A revision's commits go into the PR still open from the plan's branch; one merged or closed meanwhile: a new PR
  const open = p?.exec_pr_url ? await wiring!.prOpen((await get(planId)).projectId, p.exec_pr_url).catch(() => false) : false
  if (p?.exec_branch && p.exec_base && !open) {
    const plan = await get(planId)
    const g = await gantt(planId)
    const body = ['Il piano costruito feature per feature, ognuna con la sua PR in questo branch:', '', ...g.features.map((f) => `- ${label(f)}`)].join('\n')
    try {
      const url = await wiring!.openPr(plan.projectId, p.exec_branch, p.exec_base, plan.emoji ? `${plan.emoji} ${plan.name}` : plan.name, body)
      await pool.query('update planner_plans set exec_pr_url=$2 where id=$1', [planId, url])
    } catch (e: any) {
      console.warn('[plan-exec] plan PR', e?.message ?? e)
    }
  }
  await pool.query("update planner_plans set exec_status='done' where id=$1", [planId])
}

/** PRs waiting on checks merge later: noticed here; and a slot freed by hand (a stopped run) is filled */
/** A feature's branch whose run the app picks up itself: not resumed by the orchestrator */
export const ownsBranch = async (wsId: string) =>
  !!(await pool.query("select 1 from planner_exec where workspace_id=$1 and status in ('running','stopped')", [wsId])).rows[0] || (await isAcceptance(wsId, ['running']))

/** Back to the queue, its branch dropped: it starts again from scratch */
async function requeue(r: { feature_id: string; workspace_id: string | null }) {
  await pool.query("update planner_exec set status='queued', workspace_id=null, branch=null, base=null, started_at=null, ended_at=null, pr_url=null, note=null, tries=0 where feature_id=$1", [r.feature_id])
  if (r.workspace_id) {
    wiring?.stop(r.workspace_id)
    await wiring?.discard(r.workspace_id).catch((e) => console.warn('[plan-exec] discard:', e.message))
  }
}

/**
 * At launch: a feature whose run the app's quit cut (a crash, a restart) keeps everything – its branch, its worktree,
 * its agent's session – and goes on where it was: the steps already passed are only marked again, the rest is played.
 * One the user stopped stays stopped.
 */
async function restartCut() {
  const rows = (await pool.query("select e.* from planner_exec e join planner_plans p on p.id=e.plan_id where p.exec_status='running' and e.status in ('running','stopped') and e.workspace_id is not null")).rows
  for (const r of rows) {
    if (wiring?.isRunning(r.workspace_id)) continue
    const msgs = await db.messages(r.workspace_id)
    const last = [...msgs].reverse().find((m) => m.role === 'assistant') as Extract<Message, { role: 'assistant' }> | undefined
    if (r.status === 'stopped' && /stopped by the user/i.test(last?.error ?? '')) continue
    // The turn the quit cut ends where it was
    if (last && !last.done) {
      for (const b of last.blocks) {
        if (b.kind === 'thinking' && !b.done) b.done = true
        if (b.kind === 'tool' && b.status === 'running') b.status = 'error'
      }
      Object.assign(last, { done: true, cutOff: true, endedAt: Date.now() })
      await db.saveMessage(r.workspace_id, last)
      wiring?.emit({ type: 'message', workspaceId: r.workspace_id, message: last })
    }
    const run = (await db.runs(r.workspace_id)).at(-1)
    const passed = (run?.nodes ?? []).filter((n) => n.status === 'passed').map((n) => n.id)
    const at = run?.current ?? run?.nodes.find((n) => n.status !== 'passed' && n.status !== 'skipped')?.id
    await pool.query("update planner_exec set status='running', note=null, ended_at=null where feature_id=$1", [r.feature_id])
    changed(r.plan_id)
    await send(
      r.workspace_id,
      [
        'code-maxxer restarted while you were building this feature. Everything you did is still here: the branch, its commits, the uncommitted changes, and your context.',
        passed.length
          ? `Steps already passed: ${passed.join(', ')}. For each of them call pipeline_step running and then passed right away with the note "done before the restart", without redoing the work.`
          : '',
        at ? `Then go on from [${at}]: check what is already done there (git status, git log) and finish it, then the steps after it.` : 'Go on from where you were.',
        '',
        run?.task ?? ''
      ].filter((l, i) => l || i === 3).join('\n'),
      'Resume after the restart',
      { kind: 'pipeline', pipelineId: run?.pipelineId ?? (await ensurePipeline()) }
    )
  }
}

/**
 * The ladder holds: a feature at work before the features it waits for are merged (a plan started before its order
 * was enforced) is stopped, its branch dropped, and it goes back in the queue.
 */
async function enforceOrder() {
  const plans = (await pool.query("select id from planner_plans where exec_status='running'")).rows
  for (const { id } of plans) {
    const g = await gantt(id)
    const rows = new Map<string, any>((await pool.query('select * from planner_exec where plan_id=$1', [id])).rows.map((r: any) => [r.feature_id, r]))
    for (const [i, f] of g.features.entries()) {
      const r = rows.get(f.id)
      if (!r || r.status === 'queued' || r.status === 'merged') continue
      if (featureDeps(g.features, i).every((d) => !rows.has(d) || rows.get(d).status === 'merged')) continue
      await requeue(r)
      changed(id)
    }
  }
}

async function poll() {
  await enforceOrder()
  const waiting = (await pool.query("select * from planner_exec where status='merging'")).rows
  for (const w of waiting) {
    if (!w.workspace_id || wiring?.isRunning(w.workspace_id)) continue
    const pr = await prNow(w.workspace_id).catch(() => null)
    if (pr?.state !== 'merged') {
      // Out of tries and nothing moves: the user looks at it
      if (w.tries >= TRIES && pr?.state !== 'merging') {
        await pool.query("update planner_exec set status='blocked' where feature_id=$1", [w.feature_id])
        changed(w.plan_id)
      }
      continue
    }
    await pool.query("update planner_exec set status='merged', ended_at=now(), pr_url=$2 where feature_id=$1", [w.feature_id, pr.url])
    await merged(w.plan_id)
  }
  // Ship failed (no remote yet, a merge refused, checks red): the agent looks at it again, a few times, before it stays failed
  for (const f of (await pool.query("select * from planner_exec where status='failed' and tries < $1 and workspace_id is not null", [TRIES])).rows) {
    if (wiring?.isRunning(f.workspace_id)) continue
    const run = (await db.runs(f.workspace_id)).at(-1)
    if (run?.nodes.find((n) => n.id === 'ship')?.status !== 'failed') continue
    await pool.query("update planner_exec set status='running', tries=tries+1, note=null, ended_at=null where feature_id=$1", [f.feature_id])
    changed(f.plan_id)
    await send(
      f.workspace_id,
      `The Ship step failed. Things may have changed since (a remote created, the base moved, checks finished): find out why again now and finish it. Commit what is left, push the branch, open the pull request into ${f.base} with gh pr create if there is none, and merge it with gh pr merge (never --admin, never force-push). If the base moved, merge origin/${f.base} in, resolve conflicts keeping what both sides meant, run the tests again first. If it truly cannot merge, say exactly why.`,
      'Ship again',
      { kind: 'direct' }
    )
  }
  // An acceptance run that ended while the app was closed
  for (const a of (await pool.query("select exec_accept_ws from planner_plans where exec_accept_status='running' and exec_accept_ws is not null")).rows)
    if (!wiring?.isRunning(a.exec_accept_ws) && !(await db.runs(a.exec_accept_ws)).some((x) => x.status === 'running')) await runEnded(a.exec_accept_ws)
  // Runs that ended while the app was closed
  for (const r of (await pool.query("select workspace_id from planner_exec where status='running' and workspace_id is not null")).rows)
    if (!wiring?.isRunning(r.workspace_id) && !(await db.runs(r.workspace_id)).some((x) => x.status === 'running')) await runEnded(r.workspace_id)
  await tick()
}

/* ---------- One feature's work, for the charts ---------- */

type Tool = Extract<Block, { kind: 'tool' }>
type Segment = { node: string; start: number; end: number | null }

/** When the agent was on each pipeline step: from its pipeline_step calls (a step played twice, after a QA loop, has two) */
function segmentsOf(msgs: Message[]): Segment[] {
  const out: Segment[] = []
  let open: Segment | null = null
  let lastEnd = 0
  for (const m of msgs) {
    if (m.role !== 'assistant') continue
    for (const b of m.blocks) {
      if (b.kind !== 'tool' || !/pipeline_step$/.test(b.name)) continue
      const i = (b.input ?? {}) as { node?: string; status?: string }
      if (!i.node) continue
      if (open) open.end = b.startedAt
      open = null
      if (i.status === 'running') out.push((open = { node: i.node, start: b.startedAt, end: null }))
    }
    lastEnd = m.done ? (m.endedAt ?? m.at) : 0
  }
  // The run ended inside a step (stopped, failed): it ends with the run
  if (open && lastEnd) open.end = lastEnd
  return out
}

/** The four nodes' real times, from the steps that make them up */
function phasesOf(segs: Segment[]): FeatureRun['phases'] {
  const out: FeatureRun['phases'] = {}
  for (const g of segs) {
    const k = NODE_OF[g.node]
    if (!k) continue
    const p = out[k]
    if (!p) out[k] = { start: g.start, end: g.end }
    else out[k] = { start: Math.min(p.start, g.start), end: p.end === null || g.end === null ? null : Math.max(p.end, g.end) }
  }
  return out
}

const toolName = (n: string) => n.replace(/^mcp__cm2__/, '')

const gitOut = (cwd: string, args: string[]) =>
  promisify(execFile)(bin('git'), args, { cwd, env: shellEnv(), maxBuffer: 64 << 20 }).then((x) => x.stdout, () => '')

/**
 * What the feature changed, read from git so every way of writing counts (the agent's edits, its terminal commands,
 * copies, generators): each commit at the time it was made, file by file, then what is not committed yet, now.
 */
async function gitEdits(cwd: string, since: number): Promise<{ at: number; file: string; added: number; removed: number }[]> {
  if (!existsSync(cwd)) return []
  const out: { at: number; file: string; added: number; removed: number }[] = []
  const num = (v: string) => (v === '-' ? 0 : Number(v) || 0)
  // The branch's own commits since the feature started: first parent only, so the base brought in by a merge (other
  // features) is not counted – and they stay readable after the merge, when they are part of the base too
  let at = 0
  for (const line of (await gitOut(cwd, ['log', '--reverse', '--first-parent', '--no-merges', `--since=@${Math.floor(since / 1000)}`, '--format=@%ct', '--numstat', 'HEAD'])).split('\n')) {
    if (line.startsWith('@')) at = Number(line.slice(1)) * 1000
    else {
      const [a, d, f] = line.split('\t')
      if (f) out.push({ at, file: f, added: num(a), removed: num(d) })
    }
  }
  const now = Date.now()
  for (const line of (await gitOut(cwd, ['diff', '--numstat', 'HEAD'])).split('\n')) {
    const [a, d, f] = line.split('\t')
    if (f) out.push({ at: now, file: f, added: num(a), removed: num(d) })
  }
  // New files not added yet: their lines, read from disk (big or binary ones count as changed, without lines)
  for (const f of (await gitOut(cwd, ['ls-files', '--others', '--exclude-standard'])).split('\n').filter(Boolean).slice(0, 2000)) {
    let added = 0
    try {
      const path = join(cwd, f)
      if (statSync(path).size < 2 << 20) {
        const text = readFileSync(path, 'utf8')
        if (!text.includes('\u0000')) added = text.split('\n').length
      }
    } catch { /* gone meanwhile */ }
    out.push({ at: now, file: f, added, removed: 0 })
  }
  return out
}

/** One feature's work, or (kind) one of its four nodes' */
export async function execDetail(featureId: string, kind?: NodeKind | null): Promise<ExecDetail> {
  const r = (await pool.query('select * from planner_exec where feature_id=$1', [featureId])).rows[0]
  if (!r?.workspace_id) return { edits: [], steps: [], elapsed: 0, live: false }
  const ws = await db.workspace(r.workspace_id)
  const msgs = await db.messages(r.workspace_id)
  const run = (await db.runs(r.workspace_id)).at(-1)
  const segs = segmentsOf(msgs).filter((g) => !kind || NODE_OF[g.node] === kind)
  const inside = (at: number) => !kind || segs.some((g) => at >= g.start && (g.end === null || at <= g.end))
  const t0 = kind ? (segs[0]?.start ?? Date.now()) : (ms(r.started_at) ?? msgs[0]?.at ?? Date.now())
  const live = r.status === 'running' && (!kind || segs.some((g) => g.end === null))
  const tools = msgs.flatMap((m) => (m.role === 'assistant' ? m.blocks.filter((b): b is Tool => b.kind === 'tool') : []))
  const edits: ExecEdit[] = (ws ? await gitEdits(ws.worktreePath, ms(r.started_at) ?? 0) : [])
    .filter((e) => e.at >= t0 && inside(e.at))
    .map((e) => ({ ...e, at: (e.at - t0) / 1000 }))
  const steps: ExecCostStep[] = []
  if (!kind) {
    // The whole feature: one step per turn of the agent, with what it cost
    let turn = 0
    for (const m of msgs) {
      if (m.role !== 'assistant') continue
      turn++
      const text = m.blocks.find((b) => b.kind === 'text' && b.text.trim()) as { text: string } | undefined
      const end = m.endedAt ?? (m.done ? m.at : Date.now())
      steps.push({
        id: m.id,
        name: text?.text.trim().split('\n')[0].replace(/^#+\s*/, '').slice(0, 60) || `Turn ${turn}`,
        kind: 'llm', status: m.error ? 'failed' : m.done ? 'done' : 'running', model: run?.model,
        tokensIn: m.tokens ? m.tokens.input + m.tokens.cacheRead : undefined, tokensOut: m.tokens?.output, cost: m.cost,
        duration: Math.max(0, end - m.at), output: text?.text.slice(0, 400), error: m.error
      })
    }
  } else {
    // One node: a step per pass on each of its pipeline steps, with the tools it ran. Cost is known per turn only, so
    // none is split onto them; a step played once carries its output tokens
    const visits = new Map<string, number>()
    for (const g of segs) visits.set(g.node, (visits.get(g.node) ?? 0) + 1)
    for (const [i, g] of segs.entries()) {
      const node = run?.nodes.find((n) => n.id === g.node)
      steps.push({
        id: `${g.node}-${i}`, name: node?.label ?? g.node, kind: 'llm', status: g.end === null ? (r.status === 'running' ? 'running' : 'failed') : node?.status === 'failed' && i === segs.length - 1 ? 'failed' : 'done',
        model: run?.model, tokensOut: visits.get(g.node) === 1 ? node?.tokens : undefined,
        duration: (g.end ?? Date.now()) - g.start
      })
    }
  }
  const lastSeg = segs.at(-1)
  const end = kind ? (lastSeg?.end ?? Date.now()) : (ms(r.ended_at) ?? Date.now())
  return { edits, steps, elapsed: Math.max(0, (end - t0) / 1000), live }
}
