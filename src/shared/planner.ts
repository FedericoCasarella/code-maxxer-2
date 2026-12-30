/** Plan mode: a plan (e.g. "CRM") is written up as a brief with the planner agent, then scheduled on a Gantt and built in Work mode. */

export type PlanStep = 'brief' | 'gantt' | 'execution'
/** draft: being written · review: the reviewer agent is on it · confirmed: closed, versioned */
export type BriefStatus = 'draft' | 'review' | 'confirmed'

export type Plan = {
  id: string
  projectId: string
  name: string
  emoji: string
  step: PlanStep
  createdAt: number
  /** The planner agent's chat (a hidden branch row on the project's main checkout) */
  workspaceId: string | null
  brief: PlanBrief
  /** The branch the plan's execution works on (null: never started) */
  branch: string | null
  /** The PR from that branch into the base, opened when every feature is merged */
  prUrl: string | null
}

export type PlanBrief = {
  /** Markdown */
  content: string
  status: BriefStatus
  /** The last confirmed version (0: never confirmed) */
  version: number
  updatedAt: number
}

export type BriefVersion = { version: number; content: string; at: number }

/** A comment on the brief: the reviewer's (to resolve before confirming) or the user's. Anchored to a passage it quotes. */
export type BriefComment = {
  id: string
  author: 'ai' | 'user'
  /** The passage of the brief it is about (empty: the whole brief) */
  quote: string
  text: string
  /** The reviewer's rewrite of the quoted passage, shown as a diff to accept or reject */
  suggestion: string | null
  resolved: boolean
  /** How it was closed: the suggestion accepted, rejected, accepted with changes, or resolved without one */
  outcome: 'accepted' | 'rejected' | 'edited' | 'resolved' | null
  /** The text that went into the brief in place of the quote (accepted or edited) */
  applied: string | null
  /** The thread under the comment: the user's replies and the planner's answers */
  replies: { author: 'ai' | 'user'; text: string; at: number }[]
  at: number
}

/**
 * A change the planner made to the brief, shown in the text until the user accepts or rejects it: before (taken out,
 * red and struck through), after (put in, green). A deletion has no after: anchor is the line it sits after.
 */
export type BriefChange = { id: string; before: string; after: string; anchor: string; commentId: string | null; at: number }

/** The four steps every feature goes through, in this order */
export type NodeKind = 'spec' | 'design' | 'build' | 'test'
export const NODE_KINDS: NodeKind[] = ['spec', 'design', 'build', 'test']
/** draft: to read and approve · approved: the next node of the feature is unlocked */
export type NodeStatus = 'draft' | 'approved'

/** A node of a feature (or a sub-node of one): a markdown doc to review and approve, and how long it should take */
export type GanttNode = {
  id: string
  featureId: string
  parentId: string | null
  kind: NodeKind
  title: string
  /** Markdown: headings, lists, screenshots */
  doc: string
  status: NodeStatus
  estimateMs: number
  children: GanttNode[]
}

/** One feature of the plan: a row of the Gantt, made of its four nodes */
export type GanttFeature = {
  id: string
  title: string
  emoji: string
  /** Features that have to finish first (none: it can run in parallel from the start) */
  deps: string[]
  nodes: GanttNode[]
}

/**
 * What a feature waits for: its deps, or – none given – the feature before it in the Gantt's order. The plan is a
 * ladder: features run side by side only when they wait for the same features.
 */
export const featureDeps = (features: GanttFeature[], i: number): string[] =>
  features[i].deps.length ? features[i].deps : i > 0 ? [features[i - 1].id] : []

/** none: not built yet · building: the planner is laying it out · ready */
export type GanttStatus = 'none' | 'building' | 'ready'
export type Gantt = { status: GanttStatus; /** Real start date of the plan */ start: number | null; features: GanttFeature[] }

/**
 * Execution: once every doc is approved, the orchestrator builds the features on hidden branches, in Gantt order (a
 * feature starts when the ones it depends on are merged), a few at a time. Each runs Plan → Build → QA → Security →
 * Ship; the agent pushes, opens the PR and merges it.
 * queued: waits for its deps or a free slot · running: the agent works · merging: the PR is open, not merged yet ·
 * blocked: it needs the user (the reason in note) · failed · stopped: by the user · merged: done
 */
export type FeatureRunStatus = 'queued' | 'running' | 'merging' | 'blocked' | 'failed' | 'stopped' | 'merged'
export type FeatureRun = {
  featureId: string
  workspaceId: string | null
  branch: string | null
  status: FeatureRunStatus
  startedAt: number | null
  endedAt: number | null
  prUrl: string | null
  note: string | null
  /** What the agent is on now: the pipeline step and its last action */
  activity: string | null
  /** What its runs have cost so far */
  cost: number
  /** Its agent waits for a secret: the question is in the branch's chat */
  asking: boolean
  /** When the agent worked on each of the four nodes (end null: still on it) */
  phases: Partial<Record<NodeKind, { start: number; end: number | null }>>
}
/** none: not started · running · done: every feature merged */
export type Execution = {
  status: 'none' | 'running' | 'done'
  startedAt: number | null
  max: number
  runs: FeatureRun[]
  /** The plan's own branch: the features merge into it */
  branch: string | null
  /** The plan's pull request into the integration branch, opened once every feature is merged (the user merges it) */
  prUrl: string | null
  /** Features already built whose docs changed since (and features added since): starting again revises only these, on the plan's branch */
  stale: string[]
}
/** One feature's work, for the Diff Timeline (edits in seconds from its start) and the Cost Waterfall (one step per turn) */
export type ExecEdit = { at: number; file: string; added: number; removed: number; diff?: { kind: 'add' | 'del' | 'ctx'; text: string }[] }
export type ExecCostStep = {
  id: string; name: string; kind: 'agent' | 'llm' | 'tool'; status: 'running' | 'done' | 'failed'; model?: string; detail?: string
  tokensIn?: number; tokensOut?: number; cost?: number; duration?: number; input?: string; output?: string; error?: string; children?: ExecCostStep[]
}
export type ExecDetail = { edits: ExecEdit[]; steps: ExecCostStep[]; elapsed: number; live: boolean }

export type PlannerApi = {
  list(projectId?: string | null): Promise<Plan[]>
  /** prompt: the kickoff, in the user's language (it shows in the planner's chat). Makes the plan and its planner chat; the planner drafts the brief (and names the plan) from the codebase, the docs and the runs */
  create(d: { projectId: string; prompt?: string }): Promise<Plan>
  update(id: string, patch: Partial<Pick<Plan, 'name' | 'emoji'>>): Promise<Plan>
  remove(id: string): Promise<void>
  get(id: string): Promise<Plan>
  /** The user's edits to the brief (back to draft if it was confirmed) */
  saveBrief(id: string, content: string): Promise<Plan>
  /** Sends the brief to the reviewer agent; prompt: the request in the user's language; ganttPrompt: the ask to lay out the Gantt once it is confirmed */
  review(id: string, prompt: string, ganttPrompt?: string): Promise<Plan>
  /** Closes the brief as a new version: refused while the reviewer's comments are open */
  confirm(id: string): Promise<Plan>
  comments(id: string): Promise<BriefComment[]>
  resolveComment(commentId: string, resolved: boolean): Promise<void>
  /** The user's comment on a passage they selected in the editor */
  addComment(id: string, quote: string, text: string): Promise<BriefComment[]>
  /** The planner looks at one comment again; prompt: the ask in the user's language */
  reanalyzeComment(commentId: string, prompt: string): Promise<void>
  replyComment(commentId: string, text: string, prompt: string | null): Promise<BriefComment[]>
  deleteComment(commentId: string): Promise<void>
  /** Puts the passage as decided in the diff (default: the reviewer's suggestion) in the brief and resolves the comment */
  applyComment(commentId: string, text?: string): Promise<Plan>
  versions(id: string): Promise<BriefVersion[]>
  /** The planner's changes to the brief still waiting for the user */
  changes(id: string): Promise<BriefChange[]>
  /** Accepted: it stays as it is. Rejected: the text before comes back */
  decideChange(changeId: string, accept: boolean): Promise<void>
  gantt(id: string): Promise<Gantt>
  /** The user's edits to a node's doc (back to draft) */
  saveNodeDoc(nodeId: string, doc: string): Promise<void>
  /** Approving unlocks the feature's next node; refused while the node before it is not approved */
  approveNode(nodeId: string, approved: boolean): Promise<void>
  execution(id: string): Promise<Execution>
  /** The user's go: refused until every doc is approved. From then on the orchestrator starts each feature by itself */
  startExecution(id: string): Promise<Execution>
  /** kind: one of the feature's four nodes only */
  execDetail(featureId: string, kind?: NodeKind | null): Promise<ExecDetail>
}

/** The brief's requirement lines: its list items, without their markdown */
export const briefLines = (brief: string) =>
  brief.split('\n').map((l) => l.match(/^\s*(?:[-*+]|\d+[.)])\s+(.*)$/)?.[1]?.trim() ?? '').filter((l) => l.length > 3)

const plain = (s: string) => s.toLowerCase().replace(/[*_`#>\[\]()]/g, '').replace(/\s+/g, ' ').trim()

/**
 * What the planner's proof of coverage leaves out: a brief line no doc builds, a journey step with an input that comes
 * from nowhere or that no doc covers. Empty: every line and every input lands in a doc.
 */
export function contractGaps(brief: string, a: any): string[] {
  const gaps: string[] = []
  const cov: any[] = Array.isArray(a?.coverage) ? a.coverage : []
  const covered = cov.filter((c) => String(c?.docs ?? '').trim()).map((c) => plain(String(c?.brief_line ?? '')))
  for (const line of briefLines(brief)) {
    const key = plain(line).slice(0, 50)
    if (!covered.some((c) => c && (c.includes(key) || key.includes(c.slice(0, 50))))) gaps.push(`brief line with no doc: "${line.slice(0, 160)}"`)
  }
  const journeys: any[] = Array.isArray(a?.journeys) ? a.journeys : []
  if (!journeys.length) gaps.push('no journeys: walk every journey of the brief (use cases, the done scenario, setting up each thing the user adds)')
  for (const j of journeys) {
    const steps: any[] = Array.isArray(j?.steps) ? j.steps : []
    if (!steps.length) gaps.push(`journey "${j?.name ?? '?'}" has no steps`)
    for (const [i, st] of steps.entries()) {
      if (!String(st?.doc ?? '').trim()) gaps.push(`journey "${j?.name}", step ${i + 1} ("${String(st?.user ?? '').slice(0, 80)}"): no doc covers it`)
      for (const inp of Array.isArray(st?.inputs) ? st.inputs : [])
        if (!String(inp?.from ?? '').trim() || !String(inp?.doc ?? '').trim())
          gaps.push(`journey "${j?.name}", step ${i + 1}: the input "${inp?.value ?? '?'}" needs where it comes from (asked where, or given by what) and the doc that covers it`)
    }
  }
  return gaps
}
