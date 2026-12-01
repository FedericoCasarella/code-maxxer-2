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
  at: number
}

export type PlannerApi = {
  list(projectId?: string | null): Promise<Plan[]>
  /** prompt: the kickoff, in the user's language (it shows in the planner's chat). Makes the plan and its planner chat; the planner drafts the brief (and names the plan) from the codebase, the docs and the runs */
  create(d: { projectId: string; prompt: string }): Promise<Plan>
  update(id: string, patch: Partial<Pick<Plan, 'name' | 'emoji'>>): Promise<Plan>
  remove(id: string): Promise<void>
  get(id: string): Promise<Plan>
  /** The user's edits to the brief (back to draft if it was confirmed) */
  saveBrief(id: string, content: string): Promise<Plan>
  /** Sends the brief to the reviewer agent; prompt: the request in the user's language */
  review(id: string, prompt: string): Promise<Plan>
  /** Closes the brief as a new version: refused while the reviewer's comments are open */
  confirm(id: string): Promise<Plan>
  comments(id: string): Promise<BriefComment[]>
  resolveComment(commentId: string, resolved: boolean): Promise<void>
  /** The user's comment on a passage they selected in the editor */
  addComment(id: string, quote: string, text: string): Promise<BriefComment[]>
  /** The planner looks at one comment again; prompt: the ask in the user's language */
  reanalyzeComment(commentId: string, prompt: string): Promise<void>
  /** Puts the passage as decided in the diff (default: the reviewer's suggestion) in the brief and resolves the comment */
  applyComment(commentId: string, text?: string): Promise<Plan>
  versions(id: string): Promise<BriefVersion[]>
}
