import { PLAN_MODE } from '@shared/features'
import { useSyncExternalStore } from 'react'
import runDoneSound from '@/assets/run-finita.mp3'
import { t } from '@/lib/i18n'
import type { LearningState } from '@shared/learning'
import type {
  Agent, EngineEvent, FileEntry, Message, Plan, Pipeline, PipelineRunState, LicenseStatus, ModelInfo, Project, PushRequest, QueueItem, ProjectFolder, ScheduledRun, Space, UsageSnapshot, Workspace
} from '@shared/types'

export type FilesState = {
  root: string
  entries: Map<string, FileEntry>
  active: Set<string>
  /** path → last change timestamp (for the "just edited" glow) */
  touched: Map<string, number>
  version: number
}

export type View = 'chat' | 'issues' | 'pipelines' | 'agents' | 'brain' | 'settings' | 'recon' | 'design' | 'security' | 'review' | 'automations' | 'docs' | 'database' | 'designer' | 'planner'
export type SettingsSection = 'general' | 'providers' | 'agents' | 'skills' | 'imagegen' | 'connectors' | 'mcp' | 'github' | 'exchange' | 'license' | 'about' | `project:${string}`
/** Tabs of the right drawer; more icons will join. */
export type RightTab = 'jobs' | 'changes' | 'files' | 'scm' | 'plans' | 'learning' | 'report' | 'schedule' | 'browser' | 'terminal'

/** A file open in the center, next to the chat: editable, or a diff between two refs. */
export type EditorTab = {
  id: string
  kind: 'file' | 'diff'
  path: string
  /** diff: the old side's path when the file was renamed */
  oldPath?: string
  /** diff: the old side and the new side ('worktree' is editable) */
  left?: string
  right?: string
  /** Shown after the name, e.g. "Working tree", "a1b2c3d" */
  detail?: string
  dirty?: boolean
}
export type Editors = { tabs: EditorTab[]; active: string | null }

type State = {
  /** An automation to open on the Automations page (set from a chat card), then cleared */
  automationOpen: string | null
  view: View
  /** Design mode: the feature open on its board (null: the list) */
  designFeature: string | null
  /** Plan mode: the plan open (null: the list) */
  planId: string | null
  agents: Agent[]
  folders: ProjectFolder[]
  spaces: Space[]
  space: string
  scheduled: ScheduledRun[]
  license: LicenseStatus | null
  queues: Record<string, QueueItem[]>
  /** Pushes the agents asked for, per chat (this session) */
  pushes: Record<string, PushRequest[]>
  models: ModelInfo[]
  /** Which slice of each chat is loaded (long chats load in pages). */
  pages: Record<string, { hasOlder: boolean; hasNewer: boolean; loading: boolean }>
  /** Every user prompt per chat, for the index rail. */
  chatIndex: Record<string, { id: string; seq: number; text: string; at: number }[]>
  /** Temporary screenshots of the agent's browser checks, per branch, while it runs. */
  shots: Record<string, { dataUrl: string; caption: string; at: number }[]>
  /** Each branch's agent cursor in its own browser page */
  cursors: Record<string, { workspaceId: string; x: number; y: number; click: boolean; label: string; at: number }>
  /** Branches whose agent asked for a browser page: kept open behind the one the user looks at */
  browserWs: string[]
  licenseDialog: boolean
  update: import('@shared/types').UpdateInfo | null
  /** The window is closing: branches still at work (empty: none) */
  quitAsk: string[] | null
  mcpDialog: boolean
  settingsSection: SettingsSection
  rightTab: RightTab
  /** Bumped to ask the layout to unfold the right drawer. */
  rightOpenTick: number
  /** The terminal tab to bring to front, set by "Open in terminal" */
  terminalTab: { workspaceId: string; tab: string } | null
  projects: Project[]
  workspaces: Workspace[]
  pipelines: Pipeline[]
  selectedProject: string | null
  selectedWs: string | null
  messages: Record<string, Message[]>
  runs: Record<string, PipelineRunState>
  files: Record<string, FilesState>
  /** Open files per branch; active null = the chat. */
  editors: Record<string, Editors>
  /** Plans per branch, newest first */
  plans: Record<string, Plan[]>
  /** The plan the Plans tab scrolls to and highlights (opened from a chat card). */
  focusPlan: { id: string; tick: number } | null
  /** Plan mode: a feature to show in the Gantt (a chat card asked for it) */
  focusFeature: { id: string; tick: number } | null
  /** The agent Settings → Agents opens on (from a mention's "Open agent"). */
  focusAgent: string | null
  /** Open Recon on its Environments tab (set by "Set up in Recon" links) */
  reconTab: 'environments' | 'cicd' | null
  /** Whether back / forward between screens have somewhere to go */
  nav: { back: boolean; forward: boolean }
  /** Bumped when skills change: Settings → Skills reloads. */
  skillsTick: number
  /** Auto-learning per project */
  learning: Record<string, LearningState>
  usage: UsageSnapshot
}

let state: State = {
  view: 'chat',
  designFeature: null,
  planId: null,
  automationOpen: null,
  agents: [],
  folders: [],
  spaces: [],
  scheduled: [],
  license: null,
  queues: {},
  pushes: {},
  models: [],
  pages: {},
  chatIndex: {},
  shots: {},
  cursors: {},
  browserWs: [],
  licenseDialog: false,
  update: null,
  quitAsk: null,
  mcpDialog: false,
  settingsSection: 'general',
  rightTab: (() => {
    try {
      return ((t) => (t && t !== 'agents' ? t : 'files'))(localStorage.getItem('cm2.rightTab')) as RightTab
    } catch {
      return 'files'
    }
  })(),
  rightOpenTick: 0,
  terminalTab: null,
  space: (() => {
    try {
      return localStorage.getItem('cm2.space') || 'personal'
    } catch {
      return 'personal'
    }
  })(),
  projects: [],
  workspaces: [],
  pipelines: [],
  selectedProject: null,
  selectedWs: null,
  messages: {},
  runs: {},
  files: {},
  editors: {},
  plans: {},
  focusPlan: null,
  focusFeature: null,
  skillsTick: 0,
  nav: { back: false, forward: false },
  reconTab: null,
  focusAgent: null,
  learning: {},
  usage: { claude: { windows: [], updatedAt: null }, codex: { windows: [], updatedAt: null } }
}
const loaded = new Set<string>()
const subs = new Set<() => void>()
// Back / forward between screens (view, branch chat, settings section), like a browser.
type Loc = Pick<State, 'view' | 'selectedWs' | 'settingsSection'>
const locOf = (st: State): Loc => ({ view: st.view, selectedWs: st.selectedWs, settingsSection: st.settingsSection })
const sameLoc = (a: Loc, b: Loc) => a.view === b.view && a.selectedWs === b.selectedWs && (a.view !== 'settings' || a.settingsSection === b.settingsSection)
const history: Loc[] = []
let at = -1
let navigating = false

const set = (patch: Partial<State>) => {
  state = { ...state, ...patch }
  if (!navigating && ('view' in patch || 'selectedWs' in patch || 'settingsSection' in patch)) {
    const here = locOf(state)
    if (at < 0 || !sameLoc(history[at], here)) {
      history.splice(at + 1)
      history.push(here)
      if (history.length > 100) history.shift()
      at = history.length - 1
      state = { ...state, nav: { back: at > 0, forward: false } }
    }
  }
  subs.forEach((f) => f())
}
const go = (to: number) => {
  if (to < 0 || to >= history.length) return
  at = to
  const l = history[to]
  navigating = true
  try {
    if (l.selectedWs && l.selectedWs !== state.selectedWs) void actions.selectWorkspace(l.selectedWs)
    set({ ...l, nav: { back: at > 0, forward: at < history.length - 1 } })
  } finally {
    navigating = false
  }
}
const subscribe = (f: () => void) => (subs.add(f), () => subs.delete(f))

export function useStore<T>(sel: (s: State) => T): T {
  return useSyncExternalStore(subscribe, () => sel(state))
}
export const getState = () => state

function upsert<T extends { id: string }>(list: T[], item: T): T[] {
  const i = list.findIndex((x) => x.id === item.id)
  if (i < 0) return [...list, item]
  const next = list.slice()
  next[i] = item
  return next
}

/*
 * The chat keeps a window of the conversation, never all of it: a long chat rendered whole slows the UI down.
 * Scrolling up loads the page before and drops the far end below (and the other way round); the dropped end
 * comes back from the database as a page when you scroll to it.
 */
const WINDOW = 120
/** Whether each branch's chat sits at its bottom, set by the chat as you scroll: live messages trim the top only then */
export const chatAtBottom = new Map<string, boolean>()
/** Older and newer pages joined to the list, one copy of each message (a live one may come back from the database) */
const join = (a: Message[], b: Message[]) => {
  const ids = new Set(b.map((m) => m.id))
  return [...a.filter((m) => !ids.has(m.id)), ...b]
}
/** The top cut down to the window, at a message the database knows (so the page before it can be loaded) */
const trimTop = (list: Message[]): Message[] | null => {
  if (list.length <= WINDOW) return null
  for (let i = list.length - WINDOW; i > 0; i--) if (list[i].seq !== undefined) return list.slice(i)
  return null
}

function emptyFiles(): FilesState {
  return { root: '', entries: new Map(), active: new Set(), touched: new Map(), version: 0 }
}

/** The old code-maxxer "run finished" sound. */
let sound: HTMLAudioElement | null = null
function playNotifySound() {
  try {
    sound ??= new Audio(runDoneSound)
    sound.currentTime = 0
    void sound.play().catch(() => {})
  } catch { /* no audio */ }
}

function onEvent(e: EngineEvent) {
  switch (e.type) {
    case 'message': {
      const list = state.messages[e.workspaceId] ?? []
      const exists = list.some((m) => m.id === e.message.id)
      // Viewing an older slice: new messages appear when you get back to the bottom.
      if (!exists && state.pages[e.workspaceId]?.hasNewer) break
      const keepSeq = list.find((m) => m.id === e.message.id)?.seq
      let next = upsert(list, keepSeq ? { ...e.message, seq: keepSeq } : e.message)
      // A new message while you read the bottom: the oldest go (a few at a time, not one per message)
      const cut = !exists && next.length > WINDOW + 20 && chatAtBottom.get(e.workspaceId) !== false ? trimTop(next) : null
      if (cut) next = cut
      set({
        messages: { ...state.messages, [e.workspaceId]: next },
        ...(cut ? { pages: { ...state.pages, [e.workspaceId]: { ...state.pages[e.workspaceId], hasOlder: true } } } : {})
      })
      if (!exists && e.message.role === 'user') {
        const idx = state.chatIndex[e.workspaceId] ?? []
        set({ chatIndex: { ...state.chatIndex, [e.workspaceId]: [...idx, { id: e.message.id, seq: Number.MAX_SAFE_INTEGER, text: e.message.text.slice(0, 140), at: e.message.at }] } })
      }
      break
    }
    case 'pipeline':
      set({ runs: { ...state.runs, [e.state.runId]: e.state } })
      break
    case 'workspace': {
      // Screenshots only live while the run does.
      const shots = e.workspace.status === 'running' ? state.shots : { ...state.shots, [e.workspace.id]: [] }
      // The agent's cursor leaves the browser with the run.
      const { [e.workspace.id]: gone, ...rest } = state.cursors
      const cursors = e.workspace.status !== 'running' && gone ? rest : state.cursors
      set({ workspaces: upsert(state.workspaces, e.workspace), shots, cursors })
      // A branch of a project the sidebar doesn't know yet (a repo the agent linked): load it.
      if (!state.projects.some((p) => p.id === e.workspace.projectId)) void window.cm.listProjects().then((projects) => set({ projects }))
      break
    }
    case 'workspace-gone':
      set({ workspaces: state.workspaces.filter((w) => w.id !== e.workspaceId) })
      break
    case 'browser-open':
      // The agent gets its own page; the panel comes forward only for the branch the user is on
      if (!state.browserWs.includes(e.workspaceId)) set({ browserWs: [...state.browserWs, e.workspaceId] })
      if (e.workspaceId === state.selectedWs) actions.showRight('browser')
      break
    case 'cursor':
      set({ cursors: { ...state.cursors, [e.workspaceId]: { workspaceId: e.workspaceId, x: e.x, y: e.y, click: e.click, label: e.label, at: Date.now() } } })
      break
    case 'shot':
      set({ shots: { ...state.shots, [e.workspaceId]: [...(state.shots[e.workspaceId] ?? []), { dataUrl: e.dataUrl, caption: e.caption, at: e.at }].slice(-8) } })
      break
    case 'push-request': {
      const r = e.request
      const list = state.pushes[r.workspaceId] ?? []
      const next = list.some((x) => x.id === r.id) ? list.map((x) => (x.id === r.id ? r : x)) : [...list, r]
      set({ pushes: { ...state.pushes, [r.workspaceId]: next } })
      break
    }
    case 'queue':
      set({ queues: { ...state.queues, [e.workspaceId]: e.items } })
      break
    case 'license':
      set({ license: e.status })
      break
    case 'update':
      set({ update: e.update })
      break
    case 'notify-sound':
      playNotifySound()
      break
    case 'open-workspace':
      void actions.selectWorkspace(e.workspaceId)
      break
    case 'confirm-quit':
      set({ quitAsk: e.running })
      break
    case 'license-dialog':
      set({ licenseDialog: true })
      break
    case 'mcp-dialog':
      set({ view: 'settings' })
      break
    case 'scheduled':
      set({ scheduled: e.runs })
      break
    case 'select':
      void actions.selectWorkspace(e.workspaceId)
      break
    case 'usage':
      set({ usage: e.usage })
      break
    case 'plan': {
      const list = state.plans[e.plan.workspaceId] ?? []
      const next = list.some((p) => p.id === e.plan.id) ? list.map((p) => (p.id === e.plan.id ? e.plan : p)) : [e.plan, ...list]
      // The plan shows in the chat: the drawer and the sidebar stay where you left them.
      set({ plans: { ...state.plans, [e.plan.workspaceId]: next } })
      break
    }
    case 'agents':
      void actions.reloadAgents()
      break
    case 'pipelines':
      void actions.reloadPipelines()
      break
    case 'skills':
      set({ skillsTick: state.skillsTick + 1 })
      break
    case 'learning':
      if (state.learning[e.projectId]) void actions.loadLearning(e.projectId)
      break
    case 'files': {
      const f = state.files[e.workspaceId] ?? emptyFiles()
      const ev = e.event
      if (ev.kind === 'snapshot') {
        f.root = ev.root
        f.entries = new Map(ev.entries.map((x) => [x.path, x]))
      } else if (ev.kind === 'active') {
        if (ev.active) f.active.add(ev.path)
        else f.active.delete(ev.path)
        f.touched.set(ev.path, Date.now())
      } else if (ev.kind === 'unlink') {
        f.entries.delete(ev.path)
      } else {
        // Only an agent's edits count as activity ("Active now", M), not files other programs write
        f.entries.set(ev.path, { path: ev.path, dir: ev.dir })
      }
      set({ files: { ...state.files, [e.workspaceId]: { ...f, version: f.version + 1 } } })
      break
    }
  }
}

const learnSeq = new Map<string, number>()
async function mutateLearning(projectId: string, patch: (l: LearningState) => LearningState, call: () => Promise<void>) {
  const before = state.learning[projectId]
  learnSeq.set(projectId, (learnSeq.get(projectId) ?? 0) + 1)
  if (before) set({ learning: { ...state.learning, [projectId]: patch(before) } })
  try {
    await call()
  } catch (e) {
    learnSeq.set(projectId, (learnSeq.get(projectId) ?? 0) + 1)
    if (before) set({ learning: { ...state.learning, [projectId]: before } })
    throw e
  }
  // The server's version (it also fires a 'learning' event).
  void actions.loadLearning(projectId)
}

/** The Work branch open before Design mode, to go back to */
let workWs: string | null = null

export const actions = {
  async init() {
    window.cm.onEvent(onEvent)
    const [projects, workspaces, pipelines, usage, agents, folders, spaces] = await Promise.all([
      window.cm.listProjects(), window.cm.listWorkspaces(), window.cm.listPipelines(), window.cm.getUsage(),
      window.cm.listAgents(), window.cm.listFolders(), window.cm.listSpaces()
    ])
    void window.cm.listScheduled().then((scheduled) => set({ scheduled }))
    void window.cm.licenseStatus().then((license) => set({ license }))
    void window.cm.updateStatus().then((update) => set({ update }))
    void actions.reloadModels()
    // Models released while the app is open join the pickers by themselves
    setInterval(() => void window.cm.listModels().then((models) => models.length && set({ models })).catch(() => {}), 3600_000)
    const space = spaces.some((x) => x.id === state.space) ? state.space : spaces[0]?.id ?? 'personal'
    set({ projects, workspaces, pipelines, usage, agents, folders, spaces, space, selectedProject: projects.find((p) => p.spaceId === space)?.id ?? null })
  },
  async reloadModels(force = false) {
    const models = await window.cm.listModels(force)
    set({ models })
    // The default model can't run here (e.g. Claude without Claude Code): the first one that can (Codex) takes its place.
    try {
      const p = JSON.parse(localStorage.getItem('cm2.composer') ?? '{}')
      if (models.length && !models.some((m) => m.id === (p?.model ?? 'claude-opus-5-5')))
        localStorage.setItem('cm2.composer', JSON.stringify({ ...p, model: models[0].id }))
    } catch { /* keep */ }
  },
  openAgent(id: string) {
    set({ focusAgent: id, view: 'settings', settingsSection: 'agents' })
  },
  openSettings(section?: SettingsSection) {
    set({ view: 'settings', ...(section ? { settingsSection: section } : {}) })
  },
  setSettingsSection(section: SettingsSection) {
    set({ settingsSection: section })
  },
  openMcpDialog(open: boolean) {
    set({ mcpDialog: open })
  },
  openLicenseDialog(open: boolean) {
    set({ licenseDialog: open })
  },
  setLicense(license: LicenseStatus) {
    set({ license })
  },
  showRight(tab: RightTab) {
    try {
      localStorage.setItem('cm2.rightTab', tab)
    } catch { /* ignore */ }
    set({ rightTab: tab, rightOpenTick: state.rightOpenTick + 1 })
  },
  /** A new shell tab in the branch's folder, shown in the Terminal panel. */
  async openInTerminal(wsId: string) {
    await actions.selectWorkspace(wsId)
    const tab = await window.cm.terminal.add(wsId)
    actions.showRight('terminal')
    set({ terminalTab: { workspaceId: wsId, tab } })
  },
  terminalTabShown() {
    set({ terminalTab: null })
  },
  /** Open the Plans tab on this plan. */
  closeQuitAsk() {
    set({ quitAsk: null })
  },
  focusFeature(featureId: string) {
    set({ focusFeature: { id: featureId, tick: (state.focusFeature?.tick ?? 0) + 1 } })
  },
  focusPlan(planId: string) {
    set({ focusPlan: { id: planId, tick: (state.focusPlan?.tick ?? 0) + 1 } })
    actions.showRight('plans')
  },
  async loadLearning(projectId: string) {
    const seq = learnSeq.get(projectId) ?? 0
    const l = await window.cm.learning.state(projectId)
    // A change made while this was loading wins: drop the stale answer.
    if ((learnSeq.get(projectId) ?? 0) !== seq) return
    set({ learning: { ...state.learning, [projectId]: l } })
  },
  /** Optimistic: the switch moves now; the server catches up, and a failure puts it back. */
  setLearningEnabled(projectId: string, enabled: boolean) {
    return mutateLearning(projectId, (l) => ({ ...l, enabled }), () => window.cm.learning.setEnabled(projectId, enabled))
  },
  setLessonStatus(projectId: string, id: string, status: 'active' | 'retired') {
    return mutateLearning(projectId, (l) => ({ ...l, lessons: l.lessons.map((x) => (x.id === id ? { ...x, status } : x)) }), () =>
      window.cm.learning.setStatus(id, status)
    )
  },
  decideLesson(projectId: string, id: string, keep: boolean) {
    const status = keep ? 'active' : 'rejected'
    return mutateLearning(
      projectId,
      (l) => {
        const cycles = l.cycles.map((c) => {
          const lessons = c.lessons.map((x) => (x.id === id ? { ...x, status: status as typeof x.status } : x))
          return { ...c, lessons, status: c.status === 'needs_you' && !lessons.some((x) => x.status === 'proposed') ? ('done' as const) : c.status }
        })
        const kept = keep ? cycles.flatMap((c) => c.lessons).filter((x) => x.id === id) : []
        return { ...l, cycles, lessons: [...kept, ...l.lessons] }
      },
      () => window.cm.learning.decide(id, keep)
    )
  },
  removeLesson(projectId: string, id: string) {
    return mutateLearning(projectId, (l) => ({ ...l, lessons: l.lessons.filter((x) => x.id !== id) }), () => window.cm.learning.remove(id))
  },
  customLesson(projectId: string, id: string, text: string) {
    return mutateLearning(projectId, (l) => l, () => window.cm.learning.custom(id, text))
  },
  undoTweak(projectId: string, id: string) {
    return mutateLearning(
      projectId,
      (l) => ({ ...l, loops: l.loops.map((r) => ({ ...r, tweaks: r.tweaks.map((x) => (x.id === id ? { ...x, status: 'undone' as const } : x)) })) }),
      () => window.cm.learning.undoTweak(id)
    )
  },
  async loadPlans(wsId: string) {
    set({ plans: { ...state.plans, [wsId]: await window.cm.listPlans(wsId) } })
  },
  openEditor(wsId: string, tab: Omit<EditorTab, 'id' | 'dirty'>) {
    const id = tab.kind === 'file' ? `file:${tab.path}` : `diff:${tab.left}:${tab.right}:${tab.path}`
    const ed = state.editors[wsId] ?? { tabs: [], active: null }
    const tabs = ed.tabs.some((t) => t.id === id) ? ed.tabs : [...ed.tabs, { ...tab, id }]
    set({ editors: { ...state.editors, [wsId]: { tabs, active: id } }, view: 'chat' })
  },
  /** A file or folder renamed or moved in the files panel: its open tabs follow it. */
  movedPath(wsId: string, from: string, to: string) {
    const ed = state.editors[wsId]
    if (!ed || from === to) return
    const swap = (p: string) => (p === from ? to : p.startsWith(from + '/') ? to + p.slice(from.length) : p)
    const ids = new Map<string, string>()
    const tabs = ed.tabs.map((tab) => {
      if (tab.kind !== 'file' || swap(tab.path) === tab.path) return tab
      const path = swap(tab.path)
      const id = `file:${path}`
      ids.set(tab.id, id)
      return { ...tab, path, id }
    })
    if (!ids.size) return
    set({ editors: { ...state.editors, [wsId]: { tabs, active: ed.active && (ids.get(ed.active) ?? ed.active) } } })
  },
  focusEditor(wsId: string, id: string | null) {
    const ed = state.editors[wsId] ?? { tabs: [], active: null }
    set({ editors: { ...state.editors, [wsId]: { ...ed, active: id } } })
  },
  closeEditor(wsId: string, id: string) {
    const ed = state.editors[wsId]
    if (!ed) return
    const i = ed.tabs.findIndex((t) => t.id === id)
    const tabs = ed.tabs.filter((t) => t.id !== id)
    const active = ed.active !== id ? ed.active : (tabs[Math.min(i, tabs.length - 1)]?.id ?? null)
    set({ editors: { ...state.editors, [wsId]: { tabs, active } } })
  },
  setEditorDirty(wsId: string, id: string, dirty: boolean) {
    const ed = state.editors[wsId]
    const t = ed?.tabs.find((x) => x.id === id)
    if (!ed || !t || !!t.dirty === dirty) return
    set({ editors: { ...state.editors, [wsId]: { ...ed, tabs: ed.tabs.map((x) => (x.id === id ? { ...x, dirty } : x)) } } })
  },
  setRightTab(tab: RightTab) {
    try {
      localStorage.setItem('cm2.rightTab', tab)
    } catch { /* ignore */ }
    set({ rightTab: tab })
  },
  /** Switch the top-level workspace: its projects fill the sidebar. */
  switchSpace(id: string) {
    try {
      localStorage.setItem('cm2.space', id)
    } catch { /* ignore */ }
    const first = state.projects.find((p) => p.spaceId === id)
    set({ space: id, selectedWs: null, view: 'chat', selectedProject: first?.id ?? null })
  },
  async saveSpace(sp: Space) {
    await window.cm.saveSpace(sp)
    set({ spaces: await window.cm.listSpaces() })
  },
  async newSpace(name: string) {
    const id = `s_${Math.random().toString(36).slice(2, 8)}`
    const colors = ['#d97757', '#3b82f6', '#22c55e', '#a855f7', '#ec4899', '#eab308']
    await actions.saveSpace({ id, name, color: colors[state.spaces.length % colors.length], sort: state.spaces.length })
    actions.switchSpace(id)
  },
  async deleteSpace(id: string) {
    await window.cm.deleteSpace(id)
    const spaces = await window.cm.listSpaces()
    set({ spaces })
    if (state.space === id && spaces[0]) actions.switchSpace(spaces[0].id)
  },
  async reloadProjects() {
    const [projects, workspaces, folders] = await Promise.all([window.cm.listProjects(), window.cm.listWorkspaces(), window.cm.listFolders()])
    const selectedWs = workspaces.some((w) => w.id === state.selectedWs) ? state.selectedWs : null
    set({ projects, workspaces, folders, selectedWs })
  },
  async newFolder(name: string) {
    await window.cm.saveFolder({ id: `f_${Math.random().toString(36).slice(2, 8)}`, name, sort: state.folders.length, collapsed: false, spaceId: state.space })
    await actions.reloadProjects()
  },
  async saveFolder(f: ProjectFolder) {
    set({ folders: state.folders.map((x) => (x.id === f.id ? f : x)) })
    await window.cm.saveFolder(f)
  },
  async deleteFolder(id: string) {
    await window.cm.deleteFolder(id)
    await actions.reloadProjects()
  },
  /** Two projects that work together (frontend and backend): optimistic, both ways. */
  async linkProjects(id: string, other: string, on: boolean) {
    const flip = (p: Project, x: string) => ({ ...p, linked: on ? [...new Set([...(p.linked ?? []), x])] : (p.linked ?? []).filter((y) => y !== x) })
    set({ projects: state.projects.map((p) => (p.id === id ? flip(p, other) : p.id === other ? flip(p, id) : p)) })
    set({ projects: await window.cm.linkProjects(id, other, on) })
  },
  async moveProject(id: string, folderId: string | null) {
    set({ projects: state.projects.map((p) => (p.id === id ? { ...p, folderId } : p)) })
    await window.cm.updateProject(id, { folderId })
  },
  /** Project settings: colour, icon (a PNG data URL, or 'github' for the remote owner's avatar). */
  async updateProject(id: string, patch: { color?: string; avatarUrl?: string | null }) {
    if (patch.avatarUrl !== 'github') set({ projects: state.projects.map((p) => (p.id === id ? { ...p, ...patch } : p)) })
    const saved = await window.cm.updateProject(id, patch)
    if (saved) set({ projects: state.projects.map((p) => (p.id === id ? saved : p)) })
  },
  async renameProject(id: string, name: string) {
    set({ projects: state.projects.map((p) => (p.id === id ? { ...p, name } : p)) })
    await window.cm.updateProject(id, { name })
  },
  async removeProject(id: string, mode: 'forget' | 'delete' | 'delete-remote') {
    await window.cm.removeProject(id, mode)
    if (state.selectedProject === id) set({ selectedProject: null })
    await actions.reloadProjects()
  },
  /** ⌘⇧↑/↓: step through workspaces in sidebar order. */
  stepWorkspace(dir: 1 | -1) {
    const order = state.projects.filter((p) => p.spaceId === state.space).flatMap((p) => state.workspaces.filter((w) => w.projectId === p.id))
    if (!order.length) return
    const i = order.findIndex((w) => w.id === state.selectedWs)
    const next = order[(i < 0 ? 0 : i + dir + order.length) % order.length]
    void actions.selectWorkspace(next.id)
  },
  /** folderId: added from a folder's menu, it lands in that folder. */
  async cloneProject(url: string, parent: string, folderId?: string) {
    const p = await window.cm.cloneProject(url, parent, state.space)
    if (folderId) await window.cm.updateProject(p.id, { folderId })
    await actions.openAddedProject(p)
  },
  async openAddedProject(p: Project) {
    const [projects, workspaces] = await Promise.all([window.cm.listProjects(), window.cm.listWorkspaces()])
    set({ projects, workspaces, selectedProject: p.id })
    const local = workspaces.find((w) => w.projectId === p.id)
    if (local) await actions.selectWorkspace(local.id)
  },
  async addProject(folderId?: string) {
    try {
      const p = await window.cm.addProject(state.space)
      if (!p) return
      if (folderId) await window.cm.updateProject(p.id, { folderId })
      const [projects, workspaces] = await Promise.all([window.cm.listProjects(), window.cm.listWorkspaces()])
      set({ projects, workspaces, selectedProject: p.id })
      const local = workspaces.find((w) => w.projectId === p.id)
      if (local) await actions.selectWorkspace(local.id)
    } catch (e: any) {
      alert(projectError(e))
    }
  },
  async createWorkspace(projectId: string, name: string) {
    const ws = await window.cm.createWorkspace(projectId, name)
    set({ workspaces: upsert(state.workspaces, ws) })
    await actions.selectWorkspace(ws.id)
    return ws
  },
  selectProject(id: string) {
    set({ selectedProject: id })
  },
  back() {
    go(at - 1)
  },
  forward() {
    go(at + 1)
  },
  goHome() {
    set({ selectedWs: null, view: 'chat' })
  },
  clearReconTab() {
    set({ reconTab: null })
  },
  openReconEnvironments() {
    set({ reconTab: 'environments', view: 'recon' })
  },
  openReconCicd() {
    set({ reconTab: 'cicd', view: 'recon' })
  },
  setView(view: View) {
    set({ view })
  },
  /** Design mode: the list of features (null) or one feature's board */
  openDesigner(featureId: string | null) {
    // The Work branch to come back to: the one open when Design mode was entered (inside it, the designer's chats get selected)
    if (state.view !== 'designer' && state.view !== 'planner') workWs = state.selectedWs
    set({ view: 'designer', designFeature: featureId })
  },
  /** Plan mode: the list of plans (null) or one plan's brief */
  openPlanner(planId: string | null) {
    // Not released yet: locked
    if (!PLAN_MODE) return
    if (state.view !== 'designer' && state.view !== 'planner') workWs = state.selectedWs
    set({ view: 'planner', planId })
  },
  /** Back to Work mode: the branch that was open before Design mode */
  backToWork() {
    const back = workWs && state.workspaces.some((w) => w.id === workWs) ? workWs : null
    if (back) void actions.selectWorkspace(back)
    else set({ view: 'chat', selectedWs: null })
    },
  /** The Automations page, open on this automation */
  openAutomation(id: string) {
    set({ view: 'automations', automationOpen: id })
  },
  automationOpened() {
    set({ automationOpen: null })
  },
  async reloadPipelines() {
    set({ pipelines: await window.cm.listPipelines() })
  },
  async reloadAgents() {
    set({ agents: await window.cm.listAgents() })
  },
  /** stay: load the branch's chat without leaving the page (Design mode's designer chat) */
  async selectWorkspace(id: string, stay?: boolean) {
    const ws = state.workspaces.find((w) => w.id === id)
    set({ selectedWs: id, ...(stay ? {} : { view: 'chat' as View }), selectedProject: ws?.projectId ?? state.selectedProject })
    if (!loaded.has(id)) {
      loaded.add(id)
      const [page, runs, index] = await Promise.all([
        window.cm.getMessagesPage(id, { limit: 40 }), window.cm.getPipelineRuns(id), window.cm.getMessageIndex(id)
      ])
      const r = { ...state.runs }
      for (const x of runs) if (!r[x.runId]) r[x.runId] = x
      // Live events that arrived meanwhile win over the stored copy.
      let merged = page.messages
      for (const live of state.messages[id] ?? []) merged = upsert(merged, live)
      set({
        messages: { ...state.messages, [id]: merged }, runs: r,
        pages: { ...state.pages, [id]: { hasOlder: page.hasOlder, hasNewer: false, loading: false } },
        chatIndex: { ...state.chatIndex, [id]: index }
      })
    }
    void window.cm.watchFiles(id)
    void window.cm.listQueue(id).then((items) => set({ queues: { ...state.queues, [id]: items } }))
    void window.cm.pushRequests?.(id)?.then((list) => set({ pushes: { ...state.pushes, [id]: list } }))
  },
  /** Scrolled near the top: prepend the previous page. */
  async loadOlder(id: string) {
    const pg = state.pages[id]
    const list = state.messages[id] ?? []
    const first = list.find((m) => m.seq !== undefined)?.seq
    if (!pg?.hasOlder || pg.loading || first === undefined) return
    set({ pages: { ...state.pages, [id]: { ...pg, loading: true } } })
    const page = await window.cm.getMessagesPage(id, { before: first, limit: 40 })
    const all = join(page.messages, state.messages[id] ?? [])
    // Past the window: the bottom goes, and comes back as you scroll down to it
    const cut = all.length > WINDOW
    set({
      messages: { ...state.messages, [id]: cut ? all.slice(0, WINDOW) : all },
      pages: { ...state.pages, [id]: { ...state.pages[id], hasOlder: page.hasOlder, hasNewer: state.pages[id]?.hasNewer || cut, loading: false } }
    })
  },
  /** Scrolled to the bottom of an older slice: append the next page. */
  async loadNewer(id: string) {
    const pg = state.pages[id]
    const list = state.messages[id] ?? []
    const last = [...list].reverse().find((m) => m.seq !== undefined)?.seq
    if (!pg?.hasNewer || pg.loading || last === undefined) return
    set({ pages: { ...state.pages, [id]: { ...pg, loading: true } } })
    const page = await window.cm.getMessagesPage(id, { after: last, limit: 60 })
    const all = join(state.messages[id] ?? [], page.messages)
    const cut = trimTop(all)
    set({
      messages: { ...state.messages, [id]: cut ?? all },
      pages: { ...state.pages, [id]: { ...state.pages[id], hasOlder: state.pages[id]?.hasOlder || !!cut, hasNewer: page.hasNewer, loading: false } }
    })
  },
  /** Index click on a prompt that isn't loaded: load the slice around it. */
  async loadAround(id: string, seq: number) {
    const page = await window.cm.getMessagesPage(id, { around: seq, limit: 60 })
    set({
      messages: { ...state.messages, [id]: page.messages },
      pages: { ...state.pages, [id]: { hasOlder: page.hasOlder, hasNewer: page.hasNewer, loading: false } }
    })
  },
  async loadLatest(id: string) {
    const page = await window.cm.getMessagesPage(id, { limit: 40 })
    set({
      messages: { ...state.messages, [id]: page.messages },
      pages: { ...state.pages, [id]: { hasOlder: page.hasOlder, hasNewer: false, loading: false } }
    })
  },
  async refreshUsage() {
    set({ usage: await window.cm.refreshUsage() })
  }
}

/** Why a project couldn't be added, in the UI language. */
export function projectError(e: any): string {
  const m = String(e?.message ?? e).replace(/^Error invoking remote method '[^']+': (Error: )?/, '')
  const dup = m.match(/^"(.+)" is already in your projects \((.+)\): it wasn't added again\.$/)
  return dup ? t('"{name}" is already in your projects ({path}): it wasn\'t added again.', { name: dup[1], path: dup[2] }) : m
}
