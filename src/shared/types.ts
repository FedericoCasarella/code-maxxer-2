// Shared contracts between main (engine) and renderer (UI).

export type Project = {
  id: string
  name: string
  path: string
  color: string
  createdAt: string
  /** Owner of the git remote (e.g. GitHub user/org), when there is one. */
  owner: string | null
  /** Owner avatar (GitHub), shown before the name. */
  avatarUrl: string | null
  folderId: string | null
  spaceId: string | null
  sort: number
  /** Projects this one works together with (e.g. its backend): chats here can work on them too. */
  linked?: string[]
}

export type ProjectFolder = { id: string; name: string; sort: number; collapsed: boolean; spaceId: string | null }

/** User-facing "Workspace": the top-level set of projects you work on (e.g. Personal, Agency). */
export type Space = { id: string; name: string; color: string; sort: number }

/** A Claude Code session found on disk for a workspace's directory. */
export type AgentSession = {
  id: string
  workspaceId: string
  projectId: string
  title: string
  provider: 'claude'
  model: string | null
  messages: number
  updatedAt: number
  firstPrompt: string
  latest: { role: 'user' | 'agent'; text: string }[]
  file: string
  cwd: string
}

export type Workspace = {
  id: string
  projectId: string
  name: string
  branch: string
  worktreePath: string
  status: 'idle' | 'running' | 'done' | 'error'
  sessionId: string | null
  updatedAt: string
  /** A twin branch in another project, worked on by the chat with this id (multi-repo features). */
  linkedTo?: string | null
  /** Its color in the sidebar (a feature built from Design mode is fuchsia) */
  color?: string | null
  /** Kept out of the sidebar: the designer agent's own chats */
  hidden?: boolean
}

/** Node roles a pipeline can contain. The single agent plays each role in turn; `script` runs a command (no AI) and `gate` waits for the user's approval. */
export type NodeRole = 'plan' | 'spec' | 'build' | 'qa' | 'review' | 'security' | 'ship' | 'script' | 'gate'
/** Roles an agent can play (the other two are run by code-maxxer and by the user). */
export type AgentRole = Exclude<NodeRole, 'script' | 'gate'>

/** A persona the orchestrator plays while running a node: who it is and how it works. */
export type Agent = {
  id: string
  name: string
  role: AgentRole
  description: string
  /** Standing instructions merged into every node this agent plays. */
  instructions: string
  builtIn: boolean
  /** Custom agents refined in a chat: called with @handle, they bring their skills */
  custom?: boolean
  handle?: string | null
  skills?: string[]
  skillNames?: string[]
  sourceWorkspaceId?: string | null
  /** Model it was trained with (its icon in the UI) */
  model?: string | null
  createdAt?: number
}

/** A file the user attached to a prompt, saved where the agent can read it. */
export type Attachment = { path: string; name: string; kind: 'image' | 'file'; size: number }

export type IssueStatus = 'open' | 'in_progress' | 'resolved' | 'wontfix'

/** A plan the agent proposes for a big request: ordered tasks it then works through, one commit each. */
export type PlanStatus = 'proposed' | 'running' | 'done' | 'cancelled'
export type PlanTaskStatus = 'todo' | 'in_progress' | 'done' | 'skipped' | 'failed'
/** One thing the agent did while on a task (edit, command, commit…): the task's checkpoints. */
export type PlanStep = {
  id: string
  title: string
  kind: NodeTask['kind']
  status: 'running' | 'done' | 'error'
  startedAt: number
  ms?: number
  count?: number
  file?: string
}
export type PlanTask = {
  id: string
  planId: string
  position: number
  title: string
  detail: string
  files: string[]
  status: PlanTaskStatus
  startedAt: number | null
  finishedAt: number | null
  note: string | null
  steps: PlanStep[]
  commits: { sha: string; subject: string }[]
}
export type Plan = {
  id: string
  workspaceId: string
  title: string
  summary: string
  status: PlanStatus
  /** The assistant message that proposed it (link back to the chat) */
  messageId: string | null
  createdAt: number
  tasks: PlanTask[]
}
/** A plan task on the project board, with where it lives. */
export type BoardTask = PlanTask & { planTitle: string; workspaceId: string; branch: string; projectId: string; projectName: string }

export type Issue = {
  id: string
  workspaceId: string
  workspaceName: string
  branch: string
  projectId: string
  projectName: string
  title: string
  body: string
  nodeId: string | null
  status: IssueStatus
  createdAt: string
  githubUrl: string | null
}

/**
 * The pull request of a branch, as the board shows it. "merged" only once its commit is really on the base branch
 * (fetched from origin); GitHub calling it merged before that is "merging".
 */
export type BranchPr = { number: number; url: string; state: 'open' | 'draft' | 'closed' | 'merging' | 'merged'; base: string }

/** Per-project mirror of issues to GitHub Issues + a GitHub Project board. */
export type GithubMirror = {
  enabled: boolean
  repo: string | null
  boardUrl: string | null
  boardNumber: number | null
  lastSync: number | null
  error: string | null
  /** gh is logged in without the "project" scope: issues sync, the board doesn't. */
  needsScope: boolean
}

export type PipelineNode = {
  id: string
  role: NodeRole
  /** Agent persona playing this node (falls back to the role's built-in agent). */
  agentId?: string
  label: string
  /** What the agent must do while playing this node. */
  instructions: string
  /** On a failed verdict, jump back to this node id (the loop). */
  onFail?: string
  /** Script nodes: the shell command code-maxxer runs in the branch folder (exit 0 = passed). */
  command?: string
  /** Model for this node only; nodes with another model than the pipeline's run as a separate agent with a handoff. */
  model?: string
  /** Position on the editor canvas. */
  x?: number
  y?: number
  /** Set for this run only: the node is skipped, and why (no Pro for tests, or the strategist dropped it). */
  skip?: string
}

export type Pipeline = {
  /** Model the whole pipeline runs with in one session (default: the composer's). */
  model?: string
  builtIn?: boolean
  /** Put together by the orchestrator for one task: not in the library */
  flash?: boolean
  id: string
  name: string
  description: string
  nodes: PipelineNode[]
  maxLoops: number
}

export type NodeStatus = 'pending' | 'running' | 'passed' | 'failed' | 'skipped' | 'waiting'

export type PipelineRunState = {
  runId: string
  pipelineId: string
  name: string
  nodes: (PipelineNode & {
    status: NodeStatus
    note?: string
    visits: number
    /** Time spent running (closed passes) and the start of the open one. */
    ms?: number
    since?: number
    /** Output tokens written while playing this node (Claude only). */
    tokens?: number
    /** Tokens in the context window while playing this node (last turn). */
    context?: number
    /** What the agent did while it was this node: edits, commands, browser, issues. */
    tasks?: NodeTask[]
  })[]
  current: string | null
  loops: number
  maxLoops: number
  issues: { id: string; title: string; nodeId: string; resolved: boolean; minor?: boolean }[]
  status: 'running' | 'completed' | 'failed' | 'stopped' | 'waiting'
  /** The run waits for the user: at an approval node, or because the loop budget ran out. */
  wait?: { kind: 'approval' | 'budget'; node: string; at: number }
  /** The user's request, shown as the task travelling down the relay. */
  task?: string
  /** Tokens in the lead agent's context window (last turn). */
  context?: number
  model?: string
  /** What each node passed on to the next (UI mirror, built in main). */
  handoffs?: Handoff[]
}

export type NodeTask = {
  id: string
  title: string
  kind: 'edit' | 'create' | 'run' | 'commit' | 'browse' | 'issue' | 'agent' | 'web'
  status: 'running' | 'done' | 'error'
  startedAt: number
  ms?: number
  /** Same edit repeated on one file: shown once with a count. */
  count?: number
  /** kind 'agent': the subagent working in parallel for this node. */
  agent?: { prompt: string; steps: number; last: string; model?: string; context?: number; report?: string }
}

export type HandoffItem = {
  id: string
  label: string
  kind: 'file' | 'issue' | 'note'
  /** Didn't make it: e.g. an issue still open when the work moved on. */
  lost?: boolean
  why?: string
}

export type Handoff = {
  id: string
  from: string
  to: string
  /** Loop-back after a failed node. */
  back: boolean
  title: string
  items: HandoffItem[]
  status: 'working' | 'done' | 'warning'
  at: number
}

export type ExecMode = { kind: 'direct' } | { kind: 'pipeline'; pipelineId: string } | { kind: 'sentient' }

export type AgentId = 'claude' | 'codex'
export type Provider = 'claude' | 'codex' | 'opencode'
export type McpInfo = { url: string; token: string; enabled: boolean; auth: boolean; running: boolean }
export type ModelInfo = {
  id: string
  label: string
  provider: Provider
  description: string
  /** Dollars per million tokens, from the public models.dev catalog (missing when it doesn't list the model) */
  price?: { input: number; output: number }
}

export type SendOptions = {
  workspaceId: string
  text: string
  /** Sent by the app on its own (e.g. the manual update): the chat shows this line instead of the prompt */
  notice?: string
  /** Internal: the user's message was sent on to this new branch, made for it (others: the other branches it went to) */
  forked?: { name: string; others: string[] }
  model: string
  effort: 'low' | 'medium' | 'high'
  mode: ExecMode
  fullAccess: boolean
  attachments?: Attachment[]
  /** Internal: start by forking this Claude session (branch fork). */
  forkFrom?: string
  /** Internal: continue a pipeline run with the next segment (different model), after a handoff. */
  segment?: { runId: string; handoff: string }
  /** Internal: the same work again, to fix what the check against the lessons found */
  lessonsBack?: boolean
  /** Internal: continue a pipeline run that waited for the user (their decision is the message). */
  resumeRun?: string
  /** Internal: continue a turn an app restart cut off (no new user message). */
  resumeCut?: boolean
  /** Internal: the id the user message gets (a scheduled run uses its own id, so the panel can link to it). */
  userMessageId?: string
  /** Internal: queued prompts sent together. Each stays its own message in the chat; text is all of them joined. */
  batch?: { text: string; attachments?: Attachment[] }[]
  /** Plan mode: the agent proposes a plan and waits for approval before changing files */
  planFirst?: boolean
  /** While the agent works: it reads this after its next step, without stopping the turn */
  aside?: boolean
  /** Internal: the user message is already in the chat (an aside the agent never read) */
  shown?: boolean
  /** Autonomo: the agent's questions (ask_user) take its recommended answers right away, the run never waits on them */
  autonomous?: boolean
}

export type ScheduledRun = {
  id: string
  workspaceId: string
  text: string
  at: number
  status: 'pending' | 'sent' | 'failed' | 'cancelled'
  /** Who scheduled it: you from the composer, or the orchestrator through its tool. */
  source: 'user' | 'agent'
  error?: string | null
  sentAt?: number | null
}

/** One pipeline run, for the Runs table. */
export type RunRow = {
  runId: string
  pipelineId: string
  pipelineName: string
  task: string | null
  status: PipelineRunState['status']
  loops: number
  workspaceId: string
  branch: string
  projectName: string
  createdAt: number
  /** Waiting runs: why (approval node or loop budget) and at which node. */
  wait?: { kind: 'approval' | 'budget'; label: string; at: number }
}

export type LicenseStatus = {
  /** free: no license (the app works); active: Pro unlocked */
  state: 'free' | 'active' | 'expired' | 'invalid'
  license: { id: string; name: string; email: string; plan: string; expiresAt: number | null; daysLeft: number | null } | null
  device: string
  server: string
  lastCheck: number | null
  detail: string | null
}

/** A prompt sent while the agent was busy: it runs when the current turn ends (or now, with Steer). */
export type QueueItem = { id: string; workspaceId: string; text: string; at: number; attachments?: Attachment[] }

/** remote: only on origin so far (opening it makes the local branch). */
export type BranchInfo = { name: string; updatedAt: number; workspaceId: string | null; current: boolean; remote?: boolean }

/** Blocks of one assistant turn, in arrival order (Claude-style transcript). */
export type Block =
  | { kind: 'thinking'; id: string; text: string; done: boolean; startedAt: number; endedAt?: number }
  /** A pipeline segment taken over by another model, with what the previous agent handed on. */
  | { kind: 'handoff'; id: string; model: string; toNode: string; text: string }
  /** The conversation continued in a new branch (shown as an alert in the old chat). */
  | { kind: 'fork'; id: string; branch: string; prompt: string; workspaceId: string | null; error?: string }
  /** "When that branch's run ends, do this": the chat goes on by itself then */
  | { kind: 'watch'; id: string; branch: string; then: string }
  | { kind: 'text'; id: string; text: string }
  /** One line from the app itself, in the middle of the agent's work (translated in the chat) */
  | { kind: 'notice'; id: string; text: string }
  | {
      kind: 'tool'
      id: string
      name: string
      input: unknown
      status: 'running' | 'success' | 'error'
      result?: unknown
      startedAt: number
      duration?: number
      file?: { path: string; added: number; removed: number }
      /** A subagent's work (Agent tool): how many steps it took and what it's doing now */
      sub?: { steps: number; last: string }
    }
  | { kind: 'pipeline'; id: string; runId: string }
  /** Questions for the user (Decision Inbox: two answers each, plus a free reply). */
  | {
      kind: 'ask'; id: string; questions: { id: string; title: string; detail?: string; primary: string; secondary: string }[]; /** Answered while the run waited (the "- question → answer" lines) */ answer?: string
      /** A secret the agent asks for (secret_request): one question, answered with a hidden field; the value never goes in the chat */
      secret?: { name: string; file?: string }
      /** The agent asks to work in another project of the sidebar: nothing is created there until the user allows it */
      link?: { project: string; branch: string }
      /** The agent proposes a change to a library pipeline (pipeline_edit): nothing is saved until the user approves it */
      pipeline?: { name: string; nodes?: import('./pipelineEdit').PreviewNode[]; changes: import('./pipelineEdit').PipelineChange[] }
      /** Asked by the guide's review (how the agent can do better): the answer refines the user's guide, no run waits */
      guide?: boolean
    }
  /** A plan proposed in this turn (card with approve). */
  | { kind: 'plan'; id: string; planId: string }

export type Message =
  | { id: string; role: 'user'; text: string; at: number; seq?: number; attachments?: Attachment[]; /** Old chats only: the orchestrator used to reword the request for a pipeline */ rewrittenBy?: string; /** Sent by the app, not typed: the chat shows this one line instead of the prompt */ notice?: string; /** Skills the user attached with /slug */ skills?: { id: string; slug: string; name: string }[] }
  | {
      id: string
      role: 'assistant'
      blocks: Block[]
      at: number
      done: boolean
      /** Stopped on purpose to steer with a newer prompt. */
      interrupted?: boolean
      /** Cut off because code-maxxer quit mid-turn; the next message continues it. */
      cutOff?: boolean
      seq?: number
      error?: string
      /** A small task sent to the cheapest model instead of the chosen one */
      route?: { kind: 'small'; model: string }
      cost?: number
      tokens?: { input: number; output: number; cacheRead: number }
      /** When the turn ended (for reports) */
      endedAt?: number
    }

/** Engine → renderer events, scoped to a workspace. */
/** What the Claude CLI says when it has no valid sign-in. */
export const LOGIN_NEEDED = /not logged in|please run \/login|invalid api key|oauth token (has )?expired|authentication_error/i

export type ClaudeLoginState = { status: 'idle' | 'pending' | 'ok' | 'error'; url?: string; message?: string }

export type EngineEvent =
  | import('./recon').ReconEvent
  | { type: 'message'; workspaceId: string; message: Message }
  | { type: 'pipeline'; workspaceId: string; state: PipelineRunState }
  | { type: 'workspace'; workspace: Workspace }
  /** A branch whose folder and git branch were deleted outside the app (by hand or by an agent) */
  | { type: 'workspace-gone'; workspaceId: string }
  | { type: 'files'; workspaceId: string; event: FileEvent }
  | { type: 'plan'; plan: Plan }
  | { type: 'learning'; projectId: string }
  | { type: 'global-brain' }
  | { type: 'user-guide' }
  /** Custom agents or a chat's skills changed (installed, saved, loaded by a mention). */
  | { type: 'agents' }
  /** A library pipeline changed from a chat */
  | { type: 'pipelines' }
  | { type: 'security'; projectId: string }
  | { type: 'skills'; workspaceId: string }
  | { type: 'push-request'; request: PushRequest }
  | { type: 'changes' }
  /** What an approved change request is doing right now: pushing, opening the PR, merging it */
  | { type: 'change-progress'; id: string; step: 'push' | 'pr' | 'merge' }
  | { type: 'devserver'; state: import('./design').DevServerState }
  /** Claude CLI sign-in, started on its own when a run says it is not logged in. */
  | { type: 'claudeLogin'; state: ClaudeLoginState }
  | { type: 'automations' }
  /** A Design mode feature changed (board, artifact, timeline) */
  | { type: 'designer'; featureId: string }
  | { type: 'planner'; planId: string }
  | { type: 'dictation'; event: 'ready' | 'status' | 'partial' | 'final' | 'level' | 'error' | 'end'; text?: string; message?: string; level?: number }
  | { type: 'usage'; usage: UsageSnapshot }
  /** Ask the UI to switch to a branch chat (e.g. after a fork). */
  | { type: 'select'; workspaceId: string }
  | { type: 'scheduled'; runs: ScheduledRun[] }
  | { type: 'license'; status: LicenseStatus }
  | { type: 'queue'; workspaceId: string; items: QueueItem[] }
  /** Built-in browser: show the tab, move the agent's cursor, a temporary screenshot for the chat. */
  | { type: 'browser-open'; workspaceId: string }
  /** The viewport the agent tests at (null: the panel's own size). */
  | { type: 'browser-viewport'; workspaceId: string; label: string | null; preset?: string | null; /** The emulated size in CSS px (none at the panel size) */ width?: number; height?: number; /** CSS px → panel px */ scale?: number }
  | { type: 'cursor'; workspaceId: string; x: number; y: number; click: boolean; label: string }
  /** The agent tests a size the panel can't show in a hidden browser (label), or is back in the panel (null) */
  | { type: 'browser-headless'; workspaceId: string; label: string | null }
  /** The terminal tab: what the branch's shell printed, and its end. */
  | { type: 'terminal-data'; workspaceId: string; tab: string; data: string }
  | { type: 'terminal-exit'; workspaceId: string; tab: string }
  | { type: 'terminal-tabs'; workspaceId: string; tabs: string[] }
  | { type: 'watch'; id: string; status: WatchStatus }
  /** The database stopped or came back (the app can't work without it) */
  | { type: 'db'; ok: boolean }
  | { type: 'shot'; workspaceId: string; dataUrl: string; caption: string; at: number }
  /** From the app menu: open the activation dialog. */
  | { type: 'license-dialog' }
  | { type: 'update'; update: UpdateInfo | null }
  /** The window is closing: ask before quitting, naming the branches still at work. */
  | { type: 'confirm-quit'; running: string[] }
  /** Play the notification sound / open the branch a notification was about */
  | { type: 'notify-sound' }
  | { type: 'open-workspace'; workspaceId: string }
  | { type: 'mcp-dialog' }

/** A newer release than this build (popup in the corner). */
export type UpdateInfo = { version: string; state: 'available' | 'downloading'; progress?: number }

export type FileEntry = { path: string; dir: boolean }
export type FileEvent =
  | { kind: 'snapshot'; root: string; entries: FileEntry[] }
  | { kind: 'add' | 'change' | 'unlink'; path: string; dir: boolean }
  | { kind: 'active'; path: string; active: boolean }

export type UsageWindow = { label: string; usedPercent: number; resetsAt: number | null }
export type UsageSnapshot = {
  claude: { windows: UsageWindow[]; updatedAt: number | null }
  codex: { windows: UsageWindow[]; updatedAt: number | null }
}

export type BrainEntry = {
  id: string
  workspaceId: string
  kind: 'issue' | 'lesson' | 'decision'
  title: string
  body: string
  nodeId: string | null
  resolved: boolean
  createdAt: string
  /** A lesson in use (the Learning panel's): it guides every run of the project */
  learned?: boolean
}

export type Api = {
  recon: import('./recon').ReconApi
  scm: import('./scm').ScmApi
  design: import('./design').DesignApi
  learning: import('./learning').LearningApi
  brainAll: import('./learning').GlobalBrainApi
  automations: import('./automations').AutomationsApi
  designer: import('./designer').DesignerApi
  planner: import('./planner').PlannerApi
  connectors: import('./connectors').ConnectorsApi
  report: import('./report').ReportApi
  skills: import('./skills').SkillsApi
  security: import('./security').SecurityApi
  exchange: import('./exchange').ExchangeApi
  project: { settings(id: string): Promise<import('./project').ProjectSettings>; save(id: string, s: import('./project').ProjectSettings): Promise<import('./project').ProjectSettings>; merged(id: string): Promise<string[]> }
  docs: import('./docs').DocsApi
  databases: import('./databases').DbApi
  /** The terminal tab: one shell per branch, in its folder; open returns what it printed so far */
  terminal: {
    open(wsId: string, tab: string, cols: number, rows: number): Promise<string>
    write(wsId: string, tab: string, data: string): Promise<void>
    resize(wsId: string, tab: string, cols: number, rows: number): Promise<void>
    close(wsId: string, tab: string): Promise<void>
    /** The branch's open tabs ("main" first when open) */
    tabs(wsId: string): Promise<string[]>
    /** A new tab, named with the next free number */
    add(wsId: string): Promise<string>
  }
  /** A branch's preview (its dev server), started with the project's preview settings */
  preview: {
    start(wsId: string): Promise<import('./design').DevServerState>
    stop(wsId: string): Promise<void>
    state(wsId: string): Promise<import('./design').DevServerState>
    /** Work out again how to start the project, then start it */
    redetect(wsId: string): Promise<import('./design').DevServerState>
  }
  /** `claude auth login` in the browser */
  claudeLogin: { start(): Promise<ClaudeLoginState>; state(): Promise<ClaudeLoginState> }
  /** Show the log file in Finder. */
  openLogs(): Promise<void>
  /** Write a window error to the log file. */
  logError(where: string, message: string): Promise<void>
  listProjects(): Promise<Project[]>
  /** Projects whose name, owner or path match (server side), in a space or all */
  searchProjects(query: string, spaceId: string | null): Promise<Project[]>
  addProject(spaceId: string | null): Promise<Project | null>
  cloneDefaults(): Promise<{ parent: string }>
  pickFolder(from?: string): Promise<string | null>
  cloneProject(url: string, parent: string, spaceId: string | null): Promise<Project>
  /** A new, empty project: the folder parent/name with a git repository and a first commit */
  createProject(name: string, parent: string, spaceId: string | null): Promise<Project>
  /** Link (or unlink) two projects that work together; returns the projects. */
  linkProjects(id: string, other: string, on: boolean): Promise<Project[]>
  /** Install the skill a chat proposed (skill_propose), from its approval card. */
  installSkillProposal(wsId: string, url: string): Promise<{ id: string; name: string }>
  /** Create (or update) the agent a chat proposed, from its card. */
  acceptAgentProposal(wsId: string, proposal: Record<string, unknown>): Promise<{ id: string; handle: string; updated: boolean }>
  listSpaces(): Promise<Space[]>
  saveSpace(s: Space): Promise<void>
  deleteSpace(id: string): Promise<void>
  updateProject(id: string, patch: { name?: string; folderId?: string | null; sort?: number; color?: string; avatarUrl?: string | null }): Promise<Project | null>
  removeProject(id: string, mode: 'forget' | 'delete' | 'delete-remote'): Promise<void>
  revealPath(path: string): Promise<void>
  listFolders(): Promise<ProjectFolder[]>
  saveFolder(f: ProjectFolder): Promise<void>
  deleteFolder(id: string): Promise<void>
  listSessions(scope: { kind: 'workspace' | 'project' | 'space'; id?: string }): Promise<{ sessions: AgentSession[]; scanned: number }>
  resumeSession(s: AgentSession, how: 'worktree' | 'terminal'): Promise<void>
  openFile(path: string): Promise<void>
  listWorkspaces(): Promise<Workspace[]>
  /** remote: origin's branches too; fetch: git fetch first. */
  listBranches(workspaceId: string, opts?: { remote?: boolean; fetch?: boolean }): Promise<BranchInfo[]>
  listScheduled(): Promise<ScheduledRun[]>
  licenseStatus(): Promise<LicenseStatus>
  /** Answer to confirm-quit: seen (the dialog is up), then quit or stay. */
  quitSeen(): Promise<void>
  quitApp(): Promise<void>
  updateStatus(): Promise<UpdateInfo | null>
  /** Look for a newer release now (the popup shows it). */
  checkUpdate(): Promise<UpdateInfo | null>
  /** This build's version, e.g. 0.1.3 */
  appVersion(): Promise<string>
  installUpdate(): Promise<void>
  snoozeUpdate(): Promise<void>
  activateLicense(key: string): Promise<LicenseStatus>
  recheckLicense(): Promise<LicenseStatus>
  deactivateLicense(): Promise<LicenseStatus>
  schedule(opts: SendOptions, at: number): Promise<void>
  updateScheduled(id: string, patch: { at?: number; status?: 'cancelled' }): Promise<void>
  runScheduledNow(id: string): Promise<void>
  openBranch(projectId: string, branch: string): Promise<Workspace>
  /** Sidebar branch menu: merge into target (local), push, open/create PR, update from the default branch, open on GitHub */
  branchAction(workspaceId: string, action: 'merge' | 'mergeFrom' | 'push' | 'pr' | 'update' | 'github', target?: string): Promise<string>
  createWorkspace(projectId: string, name: string): Promise<Workspace>
  listPipelines(): Promise<Pipeline[]>
  listModels(force?: boolean): Promise<ModelInfo[]>
  mcpInfo(): Promise<McpInfo>
  rotateMcpToken(): Promise<McpInfo>
  configureMcp(patch: { enabled?: boolean; auth?: boolean }): Promise<McpInfo>
  providersStatus(): Promise<{ id: Provider; name: string; path: string; version: string | null }[]>
  ghStatus(): Promise<{ account: string | null; scopes: string | null }>
  listRuns(): Promise<RunRow[]>
  savePipeline(p: Pipeline): Promise<Pipeline>
  /** AI Support in the editor: a small model edits the draft from a request (nothing saved). */
  assistPipeline(draft: Pipeline, history: { role: 'user' | 'assistant'; text: string }[], message: string): Promise<{ reply: string; pipeline: Pipeline | null }>
  deletePipeline(id: string): Promise<void>
  /** The user's decision on a run that waits for them: approve and go on, send back to a node, or stop. */
  decidePush(id: string, d: PushDecision): Promise<void>
  /** Answers questions a run is waiting on; false when no run waits (send them as a message then) */
  answerAsk(id: string, text: string): Promise<boolean>
  /** The project's secrets: names only come back, values stay in the main process */
  secrets: {
    list(projectId: string): Promise<{ name: string; at: number }[]>
    set(projectId: string, name: string, value: string): Promise<void>
    delete(projectId: string, name: string): Promise<void>
    /** The value typed in a secret_request card (null: the user skips it); false when no run waits */
    answer(askId: string, value: string | null): Promise<boolean>
  }
  /** The user's answer to an agent asking to work in another project (project_link): false when no run waits */
  answerLink(askId: string, allow: boolean): Promise<boolean>
  /** The user's answer to a pipeline change an agent proposed (pipeline_edit): saved only on a yes; false when no run waits */
  answerPipelineEdit(askId: string, approve: boolean): Promise<boolean>
  /** A wait on another branch's run: where it stands, or cancel it */
  /** Whether the database answers right now */
  dbOk(): Promise<boolean>
  watchState(id: string): Promise<WatchStatus | null>
  cancelWatch(id: string): Promise<void>
  /** The browser screenshots a pipeline run took, per node (kept after the run) */
  activeJobs(): Promise<ActiveJob[]>
  listChanges(): Promise<ChangeRequest[]>
  approveChange(id: string, merge?: boolean): Promise<ChangeRequest>
  rejectChange(id: string): Promise<void>
  runShots(runId: string): Promise<{ node: string; caption: string; at: number; dataUrl: string }[]>
  revokePush(id: string): Promise<void>
  pushRequests(workspaceId: string): Promise<PushRequest[]>
  decidePipeline(workspaceId: string, runId: string, d: { decision: 'approve' | 'back' | 'stop'; target?: string; note?: string; text: string }): Promise<void>
  listAgents(): Promise<Agent[]>
  saveAgent(a: Agent): Promise<Agent>
  deleteAgent(id: string): Promise<void>
  listIssues(): Promise<Issue[]>
  /** Each branch's pull request (null when it has none), by workspace id. */
  branchPrs(workspaceIds: string[]): Promise<Record<string, BranchPr | null>>
  githubMirror(projectId: string): Promise<GithubMirror>
  setGithubMirror(projectId: string, enabled: boolean): Promise<GithubMirror>
  syncGithub(projectId: string): Promise<GithubMirror>
  updateIssue(id: string, patch: { status?: IssueStatus; title?: string; body?: string }): Promise<void>
  getMessages(workspaceId: string): Promise<Message[]>
  getMessagesPage(workspaceId: string, o: { before?: number; around?: number; after?: number; limit?: number }): Promise<{ messages: Message[]; hasOlder: boolean; hasNewer: boolean }>
  getMessageIndex(workspaceId: string): Promise<{ id: string; seq: number; text: string; at: number }[]>
  getPipelineRuns(workspaceId: string): Promise<PipelineRunState[]>
  send(opts: SendOptions): Promise<void>
  stop(workspaceId: string): Promise<void>
  browserReady(workspaceId: string, webContentsId: number | null): Promise<void>
  /** The preview's viewport: a preset (iphone, ipad, mac, desktop…) or null to fit the panel */
  browserViewport(workspaceId: string, preset: string | null): Promise<void>
  /** The preview panel changed size: fit the emulated viewport again */
  browserRefit(workspaceId: string, size?: { w: number; h: number }): Promise<void>
  /** The branch whose page the browser panel shows now (null: none on screen) */
  browserShown(workspaceId: string | null): Promise<void>
  listQueue(workspaceId: string): Promise<QueueItem[]>
  steer(id: string): Promise<void>
  removeQueued(id: string): Promise<void>
  editQueued(id: string, text: string): Promise<void>
  watchFiles(workspaceId: string): Promise<void>
  /** A local image as a data URL (null when it isn't an image or is too big). */
  imageData(path: string): Promise<string | null>
  /** The system emoji picker, typing into the focused field */
  emojiPanel(): Promise<void>
  /** Where a file dropped from Finder lives on disk ('' when it isn't a file on disk). */
  pathForFile(file: File): string
  /** Copies files or folders dropped from Finder into a folder of the branch ('' = its root). */
  dropFiles(workspaceId: string, dir: string, paths: string[]): Promise<{ copied: number; added?: string[]; error?: string }>
  /** Files panel menu: rename, copy or move a file or folder of the branch; returns its new path. */
  fileOp(workspaceId: string, op: { kind: 'rename'; path: string; name: string } | { kind: 'copy' | 'move'; path: string; dir: string } | { kind: 'trash'; path: string } | { kind: 'newFile' | 'newDir'; path: string; name: string }): Promise<string>
  /** On/off app settings (context:compact, model:smallTasks). */
  setting: { get(key: string): Promise<unknown>; set(key: string, value: unknown): Promise<void> }
  /** A branch folder with no git repository yet: check it, and create one (locally, optionally on GitHub). */
  repo: {
    check(workspaceId: string): Promise<{ isRepo: boolean; folder: string; githubUser: string | null }>
    create(workspaceId: string, o: { name: string; description: string; visibility: 'private' | 'public'; github: boolean }): Promise<{ url: string | null }>
  }
  /** The language the models write to the user in ('auto': the user's own). */
  language: { get(): Promise<{ models: string; options: Record<string, string> }>; set(lang: string): Promise<void>; ui(lang: string): Promise<void>; uiGet(): Promise<string | null> }
  listPlans(workspaceId: string): Promise<Plan[]>
  /** Live dictation (Apple on-device): events arrive as { type: 'dictation' }. */
  startDictation(locale: string): Promise<void>
  stopDictation(keep: boolean): Promise<void>
  /** Keeps a dictation helper ready, so the microphone opens at once */
  prewarmDictation(locale: string): Promise<void>
  /** Save a file the user attached; returns where the agent can read it. */
  saveAttachment(workspaceId: string, name: string, data: ArrayBuffer): Promise<Attachment>
  boardTasks(): Promise<BoardTask[]>
  /** Approve (optionally with the list edited: order, titles, removed tasks) and start it. */
  approvePlan(planId: string, tasks?: { id: string; title: string }[]): Promise<void>
  cancelPlan(planId: string): Promise<void>
  updatePlanTask(id: string, patch: { status?: PlanTaskStatus; title?: string }): Promise<void>
  getUsage(): Promise<UsageSnapshot>
  refreshUsage(): Promise<UsageSnapshot>
  listBrain(workspaceId: string): Promise<BrainEntry[]>
  projectBrain(projectId: string): Promise<(BrainEntry & { branch: string })[]>
  saveBrainEntry(projectId: string, e: { id?: string; kind: BrainEntry['kind']; title: string; body: string }): Promise<void>
  deleteBrainEntry(id: string): Promise<void>
  readClaudeMd(projectId: string): Promise<{ path: string; text: string; exists: boolean }>
  writeClaudeMd(projectId: string, text: string): Promise<void>
  onEvent(cb: (e: EngineEvent) => void): () => void
}

/** A git push an agent wants to make: it waits for the user in the chat (see main/engine/pushGate). */
export type PushDecision = { allow: boolean; scope: 'once' | 'timed' | 'always'; at?: number; until?: number }
export type PushRequest = {
  id: string
  workspaceId: string
  remote: string
  url: string
  branch: string
  /** merge: main (or the default branch) is about to move, locally or with a pull request; a push without it */
  kind?: 'push' | 'merge'
  /** The branch that comes in, with a merge */
  from?: string
  /** It touches main: allowed once at a time, only with a click on the card */
  main?: boolean
  /** It deletes a branch on the remote */
  deletes: boolean
  commits: { sha: string; subject: string }[]
  /** git diff --shortstat of what goes out */
  stat: string
  at: number
  status: 'pending' | 'allowed' | 'denied' | 'revoked'
  decision?: PushDecision
}

/** Something working right now, for the active jobs list: an agent or a pipeline in a chat, a deploy, a scan … */
export type ActiveJob = {
  id: string
  kind: 'agent' | 'pipeline' | 'deploy' | 'security' | 'recon' | 'automation'
  /** What it is, e.g. the pipeline's name and node, "Deploy #3 on Staging" */
  title: string
  projectId: string
  project: string
  branch?: string
  /** The chat it runs in: a click opens it */
  workspaceId?: string
  model?: string
  since: number
  /** Questions the agent asked and waits on: answered from the panel too, with the same cards as in the chat */
  asks?: Extract<Block, { kind: 'ask' }>[]
}

/** The commits of one request of the user, waiting for the OK to be pushed as a pull request. */
export type WatchStatus = 'waiting' | 'done' | 'cancelled'

export type ChangeRequest = {
  id: string
  workspaceId: string
  /** The user's message it answers: the chat link */
  messageId: string | null
  /** The user's own words: they stay in the app */
  title: string
  /** Written from the commits by a small model: what the card and the GitHub PR show */
  publicTitle?: string
  baseSha: string
  headSha: string
  commits: { sha: string; subject: string }[]
  /** git diff --shortstat of the request */
  stat: string
  status: 'pending' | 'approved' | 'rejected' | 'merged' | 'closed'
  prNumber?: number
  prUrl?: string
  /** Why the last approve failed (push or PR) */
  error?: string
  createdAt: number
  decidedAt?: number
  project: string
  branch: string
}
