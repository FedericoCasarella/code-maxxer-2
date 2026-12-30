import * as terminal from './engine/terminal'
import * as secrets from './engine/projectSecrets'
import * as dbv from './engine/databases'
import * as docs from './engine/docs'
import { homedir } from 'node:os'
import { branchAction, type BranchAction } from './engine/branchActions'
import { app, BrowserWindow, dialog, ipcMain, Menu, Notification, shell } from 'electron'
import { randomUUID } from 'node:crypto'
import { basename, dirname, extname, join, relative, resolve } from 'node:path'
import { existsSync, realpathSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { execFile } from 'node:child_process'
import { cp, mkdir, readdir, readFile, rename, rm, writeFile } from 'node:fs/promises'
import type { AgentSession, EngineEvent, Message, Pipeline, Project, SendOptions } from '@shared/types'
import { db, migrate, pool } from './db'
import { startLocalDb, stopLocalDb } from './localdb'
import { checkUpdate, installUpdate, snoozeUpdate, startUpdater, updateStatus } from './updater'
import * as orch from './engine/orchestrator'
import { watchWorkspace } from './engine/files'
import {
  applySnapshot, branchExists, createWorktree, currentBranch, ensureRepo, fetchOrigin, headOf, listBranches, remoteInfo, removeWorktree, snapshotChanges, worktreeForBranch
} from './engine/git'
import { copySessionTo } from './engine/sessions'
import { fire, publishScheduled, startScheduler } from './engine/scheduler'
import { startMainSync } from './engine/mainSync'
import { branchPrs, enableMirror, mirrorFor, startGithubSync, syncProject } from './engine/github'
import { activate, deactivate, licenseStatus, onLicense, recheck, startLicense } from './license'
import { scanSessions } from './engine/sessions'
import { listModels } from './engine/models'
import { configureMcp, mcpInfo, rotateMcpToken, startExternalMcp } from './engine/externalMcp'
import { opencodeBin } from './engine/models'
import { bin, shellEnv } from './engine/bins'
import { promisify } from 'node:util'
import { registerLessonGate } from './engine/lessonGate'
import { bridge, refitViewport, setShownBrowser, registerAppAction, setBrowserGuest, setPreviewViewport, startBrowserBridge } from './engine/browser'
import { registerRecon } from './recon'
import { activeJobs } from './engine/jobs'
import { approveChange, listChanges, rejectChange, setChangesEmitter } from './engine/changes'
import { decide as decidePush, gateEnv, installPushHook, pushRequests, registerPushGate, revoke as revokePush, setAgentInTab, setPreAllowed } from './engine/pushGate'
import { run } from './recon/ssh'
import * as scm from './engine/scm'
import * as plans from './engine/plans'
import { exchange, onEngineEvent, setPlanApprover, startExchange } from './engine/telegram'
import * as learning from './engine/learning'
import * as brainAll from './engine/brainAll'
import * as guide from './engine/guide'
import * as loops from './engine/loops'
import { log, openLogs, startCrashReporter, startLogger, watchWindow } from './logger'
import * as language from './engine/language'
import * as automations from './engine/automations'
import * as designer from './engine/designer'
import * as planner from './engine/planner'
import * as planExec from './engine/planExecution'
import * as connectors from './engine/connectors'
import { assistPipeline } from './engine/pipelineAssist'
import { projectReport, REPORT_SCHEMA } from './engine/report'
import * as skillstore from './engine/skillstore'
import * as security from './engine/security'
import { prewarmDictation, shutdownDictation, startDictation, stopDictation } from './engine/dictate'
import { saveAttachment } from './engine/attachments'
import { designState, editDesign, startDesign } from './engine/design'
import { LOGIN_NEEDED } from '@shared/types'
import { editPipeline, pipelineChanges, pipelinePreview, samePipeline } from '@shared/pipelineEdit'
import { loginState, setLoginEmitter, startClaudeLogin } from './engine/claudeAuth'
import { clearDetecting, desktopAppDir, devState, isAppProject, markDetecting, previewOnPort, publishNote, setDevEmitter, startDevServer, startServices, stopAllDevServers, stopDevServer, stopOrphanPreviews } from './engine/devserver'
import { detectPlan, savedPlan } from './engine/launch'
import { formatChanged, getProjectSettings, hookEnv, mergedBranches, runArchive, runSetup, saveProjectSettings } from './engine/projectSettings'

const avatarFor = (r: { host: string; owner: string } | null) =>
  r && r.host === 'github.com' ? `https://github.com/${encodeURIComponent(r.owner)}.png?size=64` : null
import { getUsage, loadUsage, onUsage, refreshClaudeUsage, refreshCodexUsage, startUsageRefresh } from './engine/usage'

const here = fileURLToPath(new URL('.', import.meta.url))
const MCP_SCRIPT = join(here, 'cm2-mcp.js')
const COLORS = ['#f97316', '#3b82f6', '#22c55e', '#a855f7', '#ec4899', '#eab308', '#14b8a6', '#ef4444']

// package.json's productName ("Code-Maxxer", for the .dmg) would move dev data (license, UI state) to a new
// folder: dev keeps its own, the installed app keeps "Code-Maxxer".
if (!app.isPackaged) app.setPath('userData', join(app.getPath('appData'), 'code-maxxer-2'))
// Native crashes leave a minidump (local only); the next launch writes its path in main.log
startCrashReporter()

/*
 * The database while the app runs: if it stops answering (Docker Desktop quit, the container stopped) the window
 * says so instead of going blank, and reloads by itself when it is back. In dev the container is started again.
 */
let dbUp = true
function watchDatabase() {
  ipcMain.handle('db:ok', () => dbUp)
  let lastStart = 0
  const check = async () => {
    const ok = await Promise.race([pool.query('select 1').then(() => true, () => false), new Promise<boolean>((r) => setTimeout(() => r(false), 3000))])
    if (!ok && !app.isPackaged && Date.now() - lastStart > 60_000) {
      lastStart = Date.now()
      void promisify(execFile)('docker', ['start', 'cm2-postgres'], { env: shellEnv() }).catch(() => {})
    }
    if (ok === dbUp) return
    dbUp = ok
    log(ok ? 'info' : 'error', ok ? 'database back' : 'database not reachable')
    emit({ type: 'db', ok })
    // What the window loaded while it was down is missing: start it again
    if (ok) win?.webContents.reload()
  }
  setInterval(() => void check(), 5000)
}

// Dev aid: CM2_DEBUG_PORT=9333 exposes the renderer over CDP for automated checks.
if (process.env.CM2_DEBUG_PORT) app.commandLine.appendSwitch('remote-debugging-port', process.env.CM2_DEBUG_PORT)

let win: BrowserWindow | null = null
const emit = (e: EngineEvent) => {
  win?.webContents.send('engine:event', e)
  onEngineEvent(e) // Exchange: the same events go to Telegram
  // Claude says it is not signed in: open the sign-in in the browser right away.
  if (e.type === 'message' && e.message.role === 'assistant' && e.message.done && e.message.error && LOGIN_NEEDED.test(e.message.error) && !loginAsked.has(e.message.id)) {
    loginAsked.add(e.message.id)
    startClaudeLogin()
  }
  // Plan mode: a review whose run ended without closing it goes back to draft
  if (e.type === 'message' && e.message.role === 'assistant' && e.message.done) {
    void planner.runEnded(e.workspaceId).catch(() => {})
    void planExec.runEnded(e.workspaceId).catch((err) => console.warn('[plan-exec]', err.message))
  }
  // Formatter: like format on save, on the files the agent changed in its turn.
  if (e.type === 'message' && e.message.role === 'assistant' && e.message.done && !e.message.interrupted && !formatted.has(e.message.id)) {
    formatted.add(e.message.id)
    void (async () => {
      const ws = await db.workspace(e.workspaceId)
      const p = ws && (await db.project(ws.projectId))
      if (ws && p) await formatChanged(p, ws)
    })().catch((err) => console.warn('[formatter]', err))
  }
}
const formatted = new Set<string>()
const loginAsked = new Set<string>()

/** The preview of a branch, with its project's settings. */
async function startPreview(wsId: string, redetect = false) {
  const ws = await db.workspace(wsId)
  const p = ws && (await db.project(ws.projectId))
  if (!ws || !p) throw new Error('Unknown branch')
  const s = await getProjectSettings(p.id)
  const env = hookEnv(p, ws)
  const simple = () => startDevServer(wsId, ws.worktreePath, { ...s.preview, env })
  // The user's own command or URL, or a desktop/mobile app: started as before
  if (s.preview.command?.trim() || s.preview.url?.trim() || isAppProject(ws.worktreePath)) return simple()
  // A desktop app inside the repo (apps/desktop…): only that starts, not the web stack around it
  const desktop = desktopAppDir(ws.worktreePath)
  if (desktop) return startDevServer(wsId, desktop, { ...s.preview, env })
  const cur = devState(wsId)
  if (['installing', 'starting', 'ready'].includes(cur.status)) return cur
  // Everything the project needs, frontend and backend, in this chat's repos too: worked out once, then reused
  const linked = await Promise.all(
    (await db.linkedWorkspaces(ws.id)).map(async (w) => ({ name: (await db.project(w.projectId))?.name ?? '', path: w.worktreePath }))
  )
  let plan = redetect ? null : await savedPlan(p.id)
  if (!plan) {
    markDetecting(wsId)
    try {
      plan = await detectPlan(p.id, ws.worktreePath, linked.filter((l) => l.name))
    } catch (e: any) {
      console.warn('launch plan', e?.message ?? e)
    }
    // Stopped while it was being worked out
    if (!devState(wsId).detecting) return devState(wsId)
    clearDetecting(wsId)
    if (!plan) return simple()
  }
  const services = plan.services
    .map((sv) => {
      const base = sv.project ? linked.find((l) => l.name === sv.project)?.path : ws.worktreePath
      return base ? { name: sv.name, cwd: join(base, sv.dir), install: sv.install, command: sv.command, pages: sv.pages } : null
    })
    .filter((x): x is NonNullable<typeof x> => !!x && existsSync(x.cwd))
  if (!services.length) return simple()
  // Another branch's preview holds a port this one needs (two projects on 5180): that one stops, this one starts
  const stopped: string[] = []
  for (const port of new Set(services.flatMap((sv) => sv.pages.map((pg) => Number(new URL(pg.url).port))).filter(Boolean))) {
    const other = previewOnPort(port, wsId)
    if (!other) continue
    const ow = await db.workspace(other)
    const op = ow && (await db.project(ow.projectId))
    stopDevServer(other)
    stopped.push(`${op?.name ?? '?'} (${ow?.branch ?? '?'}, :${port})`)
  }
  if (stopped.length) await new Promise((r) => setTimeout(r, 1500))
  // Where the user's projects live: an old server found running there may be stopped to free a port
  const roots = [...(await db.projects()).map((x) => x.path), join(homedir(), '.code-maxxer-2', 'worktrees')]
  const st = await startServices(wsId, services, env, roots)
  return stopped.length ? publishNote(wsId, `Stopped the preview of ${stopped.join(', ')}: it used the same port.`) : st
}

/** Native right-click menu: copy selected text (chat, logs) and cut/paste in fields. */
const MENU_LABELS = {
  en: { cut: 'Cut', copy: 'Copy', paste: 'Paste', selectAll: 'Select All' },
  it: { cut: 'Taglia', copy: 'Copia', paste: 'Incolla', selectAll: 'Seleziona tutto' }
}
async function showContextMenu(p: Electron.ContextMenuParams) {
  const hasText = p.selectionText.trim().length > 0
  if (!p.isEditable && !hasText) return
  const lang = await win?.webContents.executeJavaScript('document.documentElement.lang').catch(() => 'en')
  const l = MENU_LABELS[lang === 'it' ? 'it' : 'en']
  const items: Electron.MenuItemConstructorOptions[] = p.isEditable
    ? [
        { role: 'cut', label: l.cut, enabled: p.editFlags.canCut },
        { role: 'copy', label: l.copy, enabled: p.editFlags.canCopy },
        { role: 'paste', label: l.paste, enabled: p.editFlags.canPaste },
        { type: 'separator' },
        { role: 'selectAll', label: l.selectAll }
      ]
    : [{ role: 'copy', label: l.copy }]
  Menu.buildFromTemplate(items).popup({ window: win ?? undefined })
}

let quitConfirmed = false
let quitSeen = false

function createWindow() {
  win = new BrowserWindow({
    icon: ICON(),
    width: 1480,
    height: 920,
    minWidth: 1100,
    minHeight: 640,
    show: false,
    backgroundColor: '#111113',
    titleBarStyle: 'hiddenInset',
    trafficLightPosition: { x: 14, y: 14 },
    webPreferences: { preload: join(here, '../preload/index.cjs'), sandbox: false, contextIsolation: true, webviewTag: true, autoplayPolicy: 'no-user-gesture-required' }
  })
  win.once('ready-to-show', () => win?.show())
  // The X (and ⌘Q) ask first. If the window can't answer (it crashed), it closes as before.
  win.on('close', (e) => {
    if (quitConfirmed || !win || win.webContents.isCrashed()) return
    e.preventDefault()
    quitSeen = false
    void Promise.all(orch.runningIds().map((id) => db.workspace(id))).then((ws) => {
      emit({ type: 'confirm-quit', running: ws.map((w) => w?.branch).filter((b): b is string => !!b) })
      setTimeout(() => {
        if (!quitSeen) (quitConfirmed = true), app.quit()
      }, 1500)
    })
  })
  watchWindow(win.webContents)
  // Full screen hides the traffic lights: the renderer drops the space kept for them.
  const fs = () => void win?.webContents.executeJavaScript(`document.documentElement.classList.toggle('fullscreen', ${!!win?.isFullScreen()})`).catch(() => {})
  win.on('enter-full-screen', fs)
  win.on('leave-full-screen', fs)
  win.webContents.on('did-finish-load', fs)
  win.webContents.on('context-menu', (_e, p) => void showContextMenu(p))
  win.webContents.setWindowOpenHandler(({ url }) => {
    void shell.openExternal(url)
    return { action: 'deny' }
  })
  // A plain link clicked in the app (chat, docs…) never takes the window away from the app: it opens in the Mac's browser.
  win.webContents.on('will-navigate', (e, url) => {
    const here = win?.webContents.getURL() ?? ''
    if (new URL(url).origin === new URL(here || url).origin && !/^https?:\/\/(?!localhost|127\.0\.0\.1)/.test(url)) return
    e.preventDefault()
    if (/^(https?|mailto):/i.test(url)) void shell.openExternal(url)
  })
  if (process.env.ELECTRON_RENDERER_URL) void win.loadURL(process.env.ELECTRON_RENDERER_URL)
  else void win.loadFile(join(here, '../renderer/index.html'))
}

/**
 * Branch fork requested by the agent: new branch from the current state (uncommitted work carried over),
 * new chat inheriting the old one (messages + forked Claude session), then the prompt runs there.
 */
orch.setForkHandler(async (srcId, fork, opts) => {
  const src = await db.workspace(srcId)
  const p = src && (await db.project(src.projectId))
  if (!src || !p) throw new Error('Source branch not found')
  // A separate task starts clean from the integration branch (develop when the project merges into it, else the
  // default one); "current" carries this branch's state and its uncommitted changes
  let base = await headOf(src.worktreePath)
  let changes = ''
  if (fork.base === 'current') changes = await snapshotChanges(src.worktreePath)
  else base = (await integrationBase(p)).sha ?? base
  const wt = await createWorktree(p.path, fork.name, { exact: true, base })
  await applySnapshot(wt.path, changes).catch(() => { /* conflicts: leave the tree as it is */ })
  const ws = await db.insertWorkspace({
    id: randomUUID(), projectId: p.id, name: fork.name, branch: wt.branch, worktreePath: wt.path, status: 'idle', sessionId: null
  })
  for (const m of await db.messages(src.id)) await db.saveMessage(ws.id, { ...m, id: randomUUID() })
  void runSetup(p, ws)
  emit({ type: 'workspace', workspace: ws })
  emit({ type: 'select', workspaceId: ws.id })
  // Claude keeps sessions per directory: copy it next to the new worktree, then fork it.
  const forkFrom = src.sessionId && (await copySessionTo(src.sessionId, src.worktreePath, wt.path)) ? src.sessionId : undefined
  // The user's message runs there as they wrote it: it's already in the copied conversation
  void orch.send({ ...opts, workspaceId: ws.id, forkFrom, userMessageId: undefined, shown: true, forked: { name: fork.name, others: fork.others ?? [] } }, emit, MCP_SCRIPT).catch(() => {})
  return { workspaceId: ws.id, branch: wt.branch }
})

/**
 * The Brain's CLAUDE.md is the user's own notes: kept out of commits through the repo's local exclude list
 * (.git/info/exclude, never pushed), unless the repo already tracks a CLAUDE.md of its own.
 */
async function excludePersonalNotes(repo: string): Promise<void> {
  const git = (...a: string[]) => promisify(execFile)(bin('git'), a, { cwd: repo, env: shellEnv() }).then((r) => r.stdout.trim())
  try {
    if (await git('ls-files', '--error-unmatch', 'CLAUDE.md').then(() => true, () => false)) return
    const file = join(resolve(repo, await git('rev-parse', '--git-common-dir')), 'info', 'exclude')
    const cur = await readFile(file, 'utf8').catch(() => '')
    if (cur.split('\n').some((l) => l.trim() === '/CLAUDE.md')) return
    await mkdir(join(file, '..'), { recursive: true })
    await writeFile(file, `${cur}${cur && !cur.endsWith('\n') ? '\n' : ''}# code-maxxer: the Brain's personal notes\n/CLAUDE.md\n`, 'utf8')
  } catch { /* not a git repo */ }
}

const IMAGE_MIME: Record<string, string> = { png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', gif: 'image/gif', webp: 'image/webp', svg: 'image/svg+xml' }

/** Native app menu: License lives here, outside the UI. */
function buildMenu() {
  const isMac = process.platform === 'darwin'
  const licenseItems: Electron.MenuItemConstructorOptions[] = [
    { label: 'Activate License…', click: () => emit({ type: 'license-dialog' }) },
    { label: 'Check License Now', click: () => void recheck() },
    { type: 'separator' },
    { label: 'Settings…', accelerator: 'CmdOrCtrl+,', click: () => emit({ type: 'mcp-dialog' }) }
  ]
  const template: Electron.MenuItemConstructorOptions[] = [
    ...(isMac
      ? [{
          label: app.name,
          submenu: [
            { role: 'about' as const }, { type: 'separator' as const }, ...licenseItems, { type: 'separator' as const },
            { role: 'hide' as const }, { role: 'hideOthers' as const }, { role: 'unhide' as const }, { type: 'separator' as const }, { role: 'quit' as const }
          ]
        }]
      : []),
    { role: 'editMenu' },
    { role: 'viewMenu' },
    { role: 'windowMenu' },
    { label: 'Help', submenu: [...(isMac ? [] : licenseItems), { label: 'code-maxxer on GitHub', click: () => void shell.openExternal('https://github.com/FedericoCasarella/code-maxxer-2') }] }
  ]
  Menu.setApplicationMenu(Menu.buildFromTemplate(template))
}

function handlers() {
  ipcMain.handle('projects:list', () => db.projects())
  ipcMain.handle('projects:search', async (_e, q: string, spaceId: string | null) => {
    const like = `%${String(q ?? '').toLowerCase()}%`
    const r = await pool.query(
      `select id from projects where ($2::text is null or space_id = $2)
       and (lower(name) like $1 or lower(coalesce(owner,'')) like $1 or lower(path) like $1)
       order by (lower(name) like $3) desc, sort, created_at limit 30`,
      [like, spaceId, `${String(q ?? '').toLowerCase()}%`]
    )
    const all = await db.projects()
    return r.rows.map((x) => all.find((p) => p.id === x.id)).filter(Boolean)
  })
  ipcMain.handle('projects:add', async (_e, spaceId: string | null) => {
    const r = await dialog.showOpenDialog(win!, { properties: ['openDirectory'], title: 'Add project' })
    if (r.canceled || !r.filePaths[0]) return null
    await ensureRepo(r.filePaths[0])
    return registerProject(r.filePaths[0], spaceId)
  })
  // Clone dialog: where the repo goes. Defaults next to the latest project.
  ipcMain.handle('projects:cloneDefaults', async () => {
    const ps = await db.projects()
    const last = ps[ps.length - 1]
    return { parent: last ? dirname(last.path) : join(app.getPath('home'), 'code') }
  })
  ipcMain.handle('projects:pickFolder', async (_e, from?: string) => {
    const r = await dialog.showOpenDialog(win!, { properties: ['openDirectory', 'createDirectory'], defaultPath: from, title: 'Clone into' })
    return r.canceled ? null : (r.filePaths[0] ?? null)
  })
  ipcMain.handle('projects:clone', async (_e, url: string, parent: string, spaceId: string | null) => {
    const u = String(url).trim()
    if (!/^(https?:\/\/|git@|ssh:\/\/)\S+$|^[\w.-]+\/[\w.-]+$/.test(u)) throw new Error('Not a repository link')
    const name = u.replace(/\.git$/, '').replace(/\/+$/, '').split(/[/:]/).pop() || 'repo'
    const target = join(parent, name)
    if (existsSync(target)) throw new Error(`${target} already exists`)
    await mkdir(parent, { recursive: true })
    // GitHub links go through gh (private repos with the user's login); anything else through git.
    const gh = /github\.com[/:]|^[\w.-]+\/[\w.-]+$/.test(u)
    const r = gh
      ? await run(bin('gh'), ['repo', 'clone', u, target], { env: shellEnv(), timeoutMs: 600_000 })
      : await run(bin('git'), ['clone', u, target], { env: shellEnv(), timeoutMs: 600_000 })
    if (r.code !== 0) throw new Error((r.stderr || r.stdout).trim().split('\n').slice(-3).join(' ') || 'Clone failed')
    return registerProject(target, spaceId)
  })
  // A new project from scratch: an empty folder, a git repository with a first commit, the project registered
  ipcMain.handle('projects:create', async (_e, name: string, parent: string, spaceId: string | null) => {
    const n = String(name ?? '').trim()
    if (!n || /[/\\:]/.test(n) || n.startsWith('.')) throw new Error('Not a valid project name')
    const target = join(String(parent), n)
    if (existsSync(target)) throw new Error(`${target} already exists`)
    await mkdir(target, { recursive: true })
    await ensureRepo(target)
    return registerProject(target, spaceId)
  })
  /** The project this folder would repeat: the same folder, the same repo online, or the same name (and owner). */
  async function duplicateOf(path: string, remote: Awaited<ReturnType<typeof remoteInfo>> | null) {
    const norm = (x: string) => {
      try {
        return realpathSync(x).replace(/\/+$/, '')
      } catch {
        return x.replace(/\/+$/, '')
      }
    }
    const here = norm(path)
    const name = (remote?.name ?? basename(path)).toLowerCase()
    const owner = (remote?.owner ?? '').toLowerCase()
    for (const p of await db.projects()) {
      if (norm(p.path) === here) return p
      if (p.name.toLowerCase() === name && (p.owner ?? '').toLowerCase() === owner) return p
      if (remote?.owner && remote.name) {
        const r = await remoteInfo(p.path).catch(() => null)
        if (r?.owner?.toLowerCase() === owner && r.name?.toLowerCase() === name) return p
      }
    }
    return null
  }
  async function registerProject(path: string, spaceId: string | null) {
    const branch = await currentBranch(path)
    const n = (await db.projects()).length
    // Named after the repo, like Orca; owner avatar from GitHub when the remote is there.
    const remote = await remoteInfo(path)
    // The same project twice is never added: the user (or the agent) is told which one is already there.
    const dup = await duplicateOf(path, remote)
    if (dup) throw new Error(`"${dup.name}" is already in your projects (${dup.path}): it wasn't added again.`)
    const p = await db.insertProject({
      id: randomUUID(), name: remote?.name ?? basename(path), path, color: COLORS[n % COLORS.length],
      owner: remote?.owner ?? null, avatarUrl: avatarFor(remote), spaceId
    })
    // The repo checkout itself is the first workspace ("local"), like a main checkout.
    if (!(await db.workspaces()).some((w) => w.projectId === p.id && w.worktreePath === path)) {
      const ws = await db.insertWorkspace({
        id: randomUUID(), projectId: p.id, name: 'local', branch, worktreePath: path, status: 'idle', sessionId: null
      })
      emit({ type: 'workspace', workspace: ws })
    }
    return p
  }
  ipcMain.handle('projects:update', async (_e, id: string, patch) => {
    // "github": back to the remote owner's avatar
    if (patch.avatarUrl === 'github') {
      const p = await db.project(id)
      patch = { ...patch, avatarUrl: p ? avatarFor(await remoteInfo(p.path).catch(() => null)) : null }
    }
    await db.updateProject(id, patch)
    return db.project(id)
  })
  ipcMain.handle('project:settings', (_e, id: string) => getProjectSettings(id))
  ipcMain.handle('project:saveSettings', (_e, id: string, s) => saveProjectSettings(id, s))
  ipcMain.handle('project:mergedBranches', (_e, id: string) => mergedBranches(id))
  ipcMain.handle('claudeLogin:start', () => startClaudeLogin())
  ipcMain.handle('claudeLogin:state', () => loginState())
  ipcMain.handle('preview:start', (_e, wsId: string) => startPreview(wsId))
  // Work out again how to start the project (it changed, or the plan was wrong)
  ipcMain.handle('preview:redetect', async (_e, wsId: string) => {
    stopDevServer(wsId)
    return startPreview(wsId, true)
  })
  ipcMain.handle('preview:stop', (_e, wsId: string) => stopDevServer(wsId))
  ipcMain.handle('preview:state', (_e, wsId: string) => devState(wsId))
  // The terminal tab: one shell per branch, in its folder
  const wsFolder = async (wsId: string) => (await db.workspaces()).find((w) => w.id === wsId)?.worktreePath ?? homedir()
  ipcMain.handle('terminal:open', async (_e, wsId: string, tab: string, cols: number, rows: number) => terminal.openTerminal(wsId, tab, await wsFolder(wsId), cols, rows))
  ipcMain.handle('terminal:write', (_e, wsId: string, tab: string, data: string) => void terminal.writeTerminal(wsId, tab, data))
  ipcMain.handle('terminal:resize', (_e, wsId: string, tab: string, cols: number, rows: number) => terminal.resizeTerminal(wsId, tab, cols, rows))
  ipcMain.handle('terminal:close', (_e, wsId: string, tab: string) => terminal.closeTerminal(wsId, tab))
  ipcMain.handle('terminal:tabs', (_e, wsId: string) => terminal.terminalTabs(wsId))
  ipcMain.handle('terminal:add', async (_e, wsId: string) => terminal.newTerminalTab(wsId, await wsFolder(wsId)))
  terminal.setTerminalWiring(emit)
  // The project's secrets: in its shells as environment variables
  const projectOf = async (wsId: string) => (await db.workspaces()).find((w) => w.id === wsId)?.projectId
  // and what the push and main gate needs: an agent runs commands there too
  terminal.setTerminalEnv(async (wsId, tab) => ({ ...(await secrets.secretEnv(await projectOf(wsId))), ...gateEnv(shellEnv(), wsId, bridge), CM2_TAB: tab }))
  setAgentInTab(terminal.agentInTab)
  ipcMain.handle('secrets:list', (_e, projectId: string) => secrets.listSecrets(projectId))
  ipcMain.handle('secrets:set', (_e, projectId: string, name: string, value: string) => secrets.setSecret(projectId, name, value))
  ipcMain.handle('secrets:delete', (_e, projectId: string, name: string) => secrets.removeSecret(projectId, name))
  // The value typed in the chat card: saved, written where the agent asked, and the waiting run gets only "saved"
  ipcMain.handle('secrets:answer', async (_e, askId: string, value: string | null) => {
    const ask = orch.askInfo(askId)
    if (!ask?.secret) return false
    const { name, file } = ask.secret
    if (value === null) return orch.answerAsk(askId, `The user did not give ${name}. Go on without it, or with the alternative you described.`)
    const pid = await projectOf(ask.wsId)
    if (!pid) return false
    await secrets.setSecret(pid, name, value)
    const where = file ? ' ' + (await secrets.writeSecretFile(pid, name, await wsFolder(ask.wsId), file)) : ''
    return orch.answerAsk(askId, `${name} saved.${where} It is in the environment of your terminal commands and of the next runs as $${name}; never print it.`)
  })
  registerAppAction('secret_open', async (ws, a) => {
    const name = String(a.name ?? '').trim()
    const file = a.file ? String(a.file) : undefined
    if (!secrets.NAME.test(name)) return { text: 'Give the secret as an environment variable name, e.g. AFFECTUI_TOKEN.', error: true }
    const pid = await projectOf(ws)
    if (pid && !a.replace && (await secrets.hasSecret(pid, name))) {
      const where = file ? ' ' + (await secrets.writeSecretFile(pid, name, await wsFolder(ws), file)) : ''
      return { text: `${name} is already saved for this project.${where} It is in the environment of your terminal commands as $${name} (a run started before it was saved gets it from its next turn); never print it. If the service rejects it, ask again with replace true.` }
    }
    return { text: orch.openSecretAsk(ws, name, String(a.why ?? '') || name, file) }
  })
  // Documentation (Pro): the user manual of each project, in docs/manual/
  // Database viewer (Pro)
  ipcMain.handle('databases:list', () => dbv.listConnections())
  ipcMain.handle('databases:save', (_e, c, password?: string) => dbv.saveConnection(c, password))
  ipcMain.handle('databases:remove', (_e, id: string) => dbv.removeConnection(id))
  ipcMain.handle('databases:test', (_e, c, password?: string) => dbv.testConnection(c, password))
  ipcMain.handle('databases:tables', (_e, id: string) => dbv.tables(id))
  ipcMain.handle('databases:columns', (_e, id: string, schema: string, table: string) => dbv.columns(id, schema, table))
  ipcMain.handle('databases:rows', (_e, id: string, schema: string, table: string, q) => dbv.rows(id, schema, table, q))
  ipcMain.handle('databases:query', (_e, id: string, sql: string) => dbv.query(id, sql))
  ipcMain.handle('databases:insert', (_e, id: string, schema: string, table: string, v) => dbv.insertRow(id, schema, table, v))
  ipcMain.handle('databases:update', (_e, id: string, schema: string, table: string, k, v) => dbv.updateRow(id, schema, table, k, v))
  ipcMain.handle('databases:deleteRow', (_e, id: string, schema: string, table: string, k) => dbv.deleteRow(id, schema, table, k))
  ipcMain.handle('docs:state', (_e, pid: string) => docs.docsState(pid))
  ipcMain.handle('docs:setEnabled', (_e, pid: string, on: boolean) => docs.setEnabled(pid, on))
  ipcMain.handle('docs:page', (_e, pid: string, path: string) => docs.readPage(pid, path))
  ipcMain.handle('docs:asset', (_e, pid: string, path: string) => docs.readAsset(pid, path))
  ipcMain.handle('docs:write', (_e, pid: string) => docs.writeNow(pid))
  ipcMain.handle('docs:exportMarkdown', (_e, pid: string, labels) => docs.exportMarkdown(pid, labels))
  ipcMain.handle('docs:revisions', (_e, pid: string, path?: string) => docs.revisions(pid, path))
  ipcMain.handle('docs:exportPdf', (_e, pid: string, html: string) => docs.exportPdf(pid, html))
  registerAppAction('terminal_run', async (ws, a) =>
    terminal.runInTerminal(ws, String(a.tab ?? ''), await wsFolder(ws), String(a.command ?? ''), Math.min(600, Number(a.timeout_sec) || 120) * 1000)
  )
  // The user's database connections for agents (Pro): what agents may do is set per connection in the Database page
  const dbPro = () => {
    if (licenseStatus().state !== 'active') throw new Error('Database is a Code-Maxxer Pro feature')
  }
  registerAppAction('db_list', async () => (dbPro(), { text: await dbv.agentList() }))
  registerAppAction('db_schema', async (_ws, a) => (dbPro(), { text: await dbv.agentSchema(String(a.connection ?? ''), a.table ? String(a.table) : undefined) }))
  registerAppAction('db_query', async (_ws, a) => (dbPro(), { text: await dbv.agentQuery(String(a.connection ?? ''), String(a.sql ?? ''), !!a.write) }))
  registerAppAction('branch_watch', async (ws, a) => ({ text: await orch.watchBranch(ws, String(a.branch ?? ''), String(a.then ?? '')) }))
  ipcMain.handle('watch:state', (_e, id: string) => orch.watchState(id))
  ipcMain.handle('watch:cancel', (_e, id: string) => orch.cancelWatch(id))
  registerAppAction('ask_open', async (ws, a) => {
    const id = orch.openAsk(ws, a)
    // A plan's execution runs with nobody to answer: the agent decides by itself (secrets still ask)
    if (id && (await planExec.isExecBranch(ws).catch(() => false)))
      orch.answerAsk(id, 'Nobody answers while the plan runs: decide by yourself from the approved docs and the code, record the decision with brain_record(kind="decision"), and go on. Do not ask again.')
    return { text: id }
  })
  registerAppAction('ask_wait', async (_ws, a) => {
    const r = await orch.waitAsk(String(a.id ?? ''), 4 * 60_000)
    return { text: r === null ? '__WAIT__' : r }
  })
  ipcMain.handle('ask:answer', (_e, id: string, text: string) => orch.answerAsk(id, text))
  registerAppAction('ask_cancel', async (_ws, a) => (orch.cancelAsk(String(a.id ?? '')), { text: 'ok' }))
  registerAppAction('terminal_read', async (ws, a) => ({
    text: terminal.readTerminal(ws, String(a.tab ?? terminal.MAIN_TAB), Number(a.lines) || 80) ?? `Terminal tab "${a.tab ?? terminal.MAIN_TAB}" is not open. Open tabs: ${terminal.terminalTabs(ws).join(', ') || 'none'}.`
  }))
  ipcMain.handle('projects:remove', async (_e, id: string, mode: 'forget' | 'delete' | 'delete-remote') => {
    const p = await db.project(id)
    if (!p) return
    // The repository on GitHub too, first: if GitHub refuses, nothing here is deleted
    if (mode === 'delete-remote') {
      const r = await remoteInfo(p.path)
      if (!r || !/github\.com$/i.test(r.host)) throw new Error('This project has no repository on GitHub')
      const out = await run(bin('gh'), ['repo', 'delete', `${r.owner}/${r.name}`, '--yes'], { env: shellEnv(), timeoutMs: 60_000 })
      if (out.code !== 0) {
        const msg = (out.stderr || out.stdout).trim()
        throw new Error(/delete_repo/.test(msg) ? 'GitHub needs the delete_repo permission: run gh auth refresh -h github.com -s delete_repo, then try again' : msg.split('\n').slice(-2).join(' ') || 'GitHub did not delete the repository')
      }
    }
    if (mode === 'delete' || mode === 'delete-remote') {
      // Its worktrees and cm/ branches first, then the project's folder itself, with its git repository: gone for good.
      for (const w of (await db.workspaces()).filter((x) => x.projectId === id && x.worktreePath !== p.path)) {
        orch.stop(w.id)
        stopDevServer(w.id)
        await runArchive(p, w).catch(() => {})
        await removeWorktree(p.path, w.worktreePath, w.branch)
      }
      for (const w of (await db.workspaces()).filter((x) => x.projectId === id)) {
        orch.stop(w.id)
        stopDevServer(w.id)
        for (const tab of terminal.terminalTabs(w.id)) terminal.closeTerminal(w.id, tab)
      }
      const dir = resolve(p.path)
      const home = resolve(homedir())
      // Never a top folder, the home folder or one holding another project
      const shared = (await db.projects()).some((x) => x.id !== id && (resolve(x.path) + '/').startsWith(dir + '/'))
      if (dir.split('/').filter(Boolean).length < 3 || dir === home || !dir.startsWith(home + '/') || shared)
        throw new Error(`Not deleting ${dir}: it is not a project folder that can be deleted safely`)
      if (existsSync(dir)) await rm(dir, { recursive: true, force: true })
    }
    await db.deleteProject(id)
  })
  ipcMain.handle('shell:reveal', (_e, path: string) => shell.showItemInFolder(path))
  ipcMain.handle('shell:open', (_e, path: string) => shell.openPath(path))
  ipcMain.handle('spaces:list', () => db.spaces())
  ipcMain.handle('spaces:save', (_e, sp) => db.saveSpace(sp))
  ipcMain.handle('spaces:delete', (_e, id: string) => db.deleteSpace(id))
  ipcMain.handle('folders:list', () => db.folders())
  ipcMain.handle('folders:save', (_e, f) => db.saveFolder(f))
  ipcMain.handle('folders:delete', (_e, id: string) => db.deleteFolder(id))
  ipcMain.handle('sessions:list', async (_e, scope: { kind: 'workspace' | 'project' | 'space'; id?: string }) => {
    const all = await db.workspaces()
    const inSpace = new Set((await db.projects()).filter((p) => p.spaceId === scope.id).map((p) => p.id))
    const list =
      scope.kind === 'workspace' ? all.filter((w) => w.id === scope.id)
      : scope.kind === 'project' ? all.filter((w) => w.projectId === scope.id)
      : all.filter((w) => inSpace.has(w.projectId))
    return scanSessions(list)
  })
  ipcMain.handle('sessions:resume', async (_e, s: AgentSession, how: 'worktree' | 'terminal') => {
    if (!/^[0-9a-f-]{36}$/i.test(s.id)) throw new Error('Bad session id')
    if (how === 'worktree') {
      // The next prompt in this workspace continues that Claude session.
      emit({ type: 'workspace', workspace: await db.updateWorkspace(s.workspaceId, { sessionId: s.id }) })
      return
    }
    const ws = await db.workspace(s.workspaceId)
    if (!ws) return
    const sh = `cd '${ws.worktreePath.replace(/'/g, `'\\''`)}' && claude --resume ${s.id}`
    const as = `tell application "Terminal" to do script "${sh.replace(/\\/g, '\\\\').replace(/"/g, '\\"')}"`
    execFile('osascript', ['-e', as, '-e', 'tell application "Terminal" to activate'])
  })
  // A branch deleted outside the app (its folder and its git branch gone, e.g. an agent ran git branch -D): drop it from the sidebar
  const pruneGone = async () => {
    const projects = await db.projects()
    for (const w of await db.workspaces()) {
      const p = projects.find((x) => x.id === w.projectId)
      if (!p || w.worktreePath === p.path || existsSync(w.worktreePath) || !existsSync(p.path)) continue
      if (orch.isRunning(w.id) || (await branchExists(p.path, w.branch))) continue
      await db.deleteWorkspace(w.id)
      emit({ type: 'workspace-gone', workspaceId: w.id })
    }
  }
  setInterval(() => void pruneGone().catch(() => {}), 15_000)
  ipcMain.handle('workspaces:list', async () => {
    await pruneGone().catch(() => {})
    return db.workspaces()
  })
  registerRecon(ipcMain, emit)
  installPushHook()
  registerPushGate(emit)
  registerLessonGate()
  plans.setPlanEmitter(emit)
  // Lessons imported by the agent (MCP): refresh the Learning panel.
  registerAppAction('learning_changed', async (_ws, a) => (emit({ type: 'learning', projectId: String(a?.projectId ?? '') }), { text: 'ok' }))
  learning.setLearningEmitter(emit)
  brainAll.setBrainAllEmitter(emit)
  guide.setGuideEmitter(emit)
  loops.setLoopsEmitter(emit)
  // Lessons proposed before the current rules: no repeats, technical ones become the agent's notes.
  setTimeout(() => void learning.tidyAll(), 5000)
  learning.startLearning()
  ipcMain.handle('skills:forChat', (_e, wsId: string) => skillstore.chatSkills(pool, wsId))
  ipcMain.handle('skills:detach', async (_e, wsId: string, skillId: string) => {
    await pool.query('delete from workspace_skills where workspace_id=$1 and skill_id=$2', [wsId, skillId])
  })
  ipcMain.handle('skills:body', async (_e, skillId: string) => {
    const r = await pool.query('select * from skills where id=$1', [skillId])
    return r.rows[0] ? skillstore.skillBody(skillstore.skillRow(r.rows[0])) : ''
  })
  const skillDir = async (id: string) => {
    const r = await pool.query('select dir from skills where id=$1', [id])
    if (!r.rows[0]) throw new Error('Skill not found')
    return r.rows[0].dir as string
  }
  ipcMain.handle('skills:list', () => skillstore.allSkills(pool))
  ipcMain.handle('skills:importLocal', async (_e, path: string) => {
    const done = (await skillstore.importLocal(pool, path)).map((s) => s.name)
    emit({ type: 'skills', workspaceId: '' })
    return done
  })
  ipcMain.handle('skills:files', async (_e, id: string) => skillstore.skillFiles(await skillDir(id)))
  ipcMain.handle('skills:read', async (_e, id: string, path: string) => skillstore.readSkillFile(await skillDir(id), path))
  ipcMain.handle('skills:write', async (_e, id: string, path: string, text: string) => skillstore.writeSkillFile(pool, id, await skillDir(id), path, text))
  ipcMain.handle('skills:remove', async (_e, id: string) => {
    await skillstore.removeSkill(pool, id)
    emit({ type: 'agents' })
  })
  ipcMain.handle('skills:searchAgents', async (_e, q: string) => {
    const like = `%${String(q ?? '').toLowerCase()}%`
    const r = await pool.query(
      `select id from agents where custom and handle is not null and (lower(handle) like $1 or lower(name) like $1 or lower(description) like $1)
       order by (lower(handle) like $2) desc, created_at desc limit 20`,
      [like, `${String(q ?? '').toLowerCase()}%`]
    )
    const all = await db.agents()
    return r.rows.map((x) => all.find((a) => a.id === x.id)).filter(Boolean)
  })
  ipcMain.handle('report:project', (_e, projectId: string, period: 0 | 7 | 30 | 90) => projectReport(projectId, period))
  ipcMain.handle('brainAll:state', () => brainAll.brainAllState())
  ipcMain.handle('brainAll:decideRule', (_e, id: string, keep: boolean) => brainAll.decideRule(id, !!keep))
  ipcMain.handle('brainAll:setRuleStatus', (_e, id: string, status: 'active' | 'retired') => brainAll.setRuleStatus(id, status === 'retired' ? 'retired' : 'active'))
  ipcMain.handle('brainAll:removeRule', (_e, id: string) => brainAll.removeRule(id))
  ipcMain.handle('brainAll:decideAgent', (_e, id: string, keep: boolean) => brainAll.decideAgent(id, !!keep))
  ipcMain.handle('brainAll:sweep', () => void brainAll.sweep())
  ipcMain.handle('brainAll:guide', () => guide.guideState())
  ipcMain.handle('brainAll:saveGuide', (_e, text: string) => guide.saveGuide(String(text ?? '')))
  ipcMain.handle('brainAll:learnGuide', () => void guide.learnGuide())
  ipcMain.handle('brainAll:answerGuide', (_e, askId: string, text: string) => guide.answerGuide(String(askId), String(text ?? '')))
  ipcMain.handle('learning:state', (_e, projectId: string) => learning.learningState(projectId))
  ipcMain.handle('learning:setEnabled', (_e, projectId: string, on: boolean) => learning.setEnabled(projectId, on))
  ipcMain.handle('learning:decide', (_e, id: string, keep: boolean) => learning.decide(id, keep))
  ipcMain.handle('learning:custom', (_e, id: string, text: string) => learning.custom(id, String(text ?? '')))
  ipcMain.handle('learning:setStatus', (_e, id: string, status: 'active' | 'retired') => learning.setStatus(id, status))
  ipcMain.handle('logs:open', () => openLogs())
  ipcMain.handle('logs:error', (_e, where: string, message: string) => log('error', `window ${where}:`, message))
  ipcMain.handle('learning:remove', (_e, id: string) => learning.remove(id))
  ipcMain.handle('learning:undoTweak', (_e, id: string) => loops.undoTweak(id))
  // Plain on/off app settings the renderer may read and change.
  const OPEN_SETTINGS = new Set(['context:compact', 'model:smallTasks', 'notify:desktop', 'notify:sound'])
  ipcMain.handle('setting:get', (_e, k: string) => (OPEN_SETTINGS.has(k) ? db.getSetting(k) : null))
  ipcMain.handle('setting:set', (_e, k: string, v: unknown) => (OPEN_SETTINGS.has(k) ? db.setSetting(k, v) : undefined))
  ipcMain.handle('language:get', async () => ({ models: await language.modelLanguage(), options: language.LANGUAGES }))
  ipcMain.handle('language:set', (_e, lang: string) => language.setModelLanguage(lang))
  ipcMain.handle('language:ui', (_e, lang: string) => language.setUiLanguage(lang))
  ipcMain.handle('language:uiGet', () => language.uiLanguage())
  for (const m of ['list', 'runs', 'runTimes', 'save', 'setEnabled', 'remove', 'runNow'] as const)
    ipcMain.handle(`automations:${m}`, (_e, ...a: unknown[]) => (automations[m] as (...x: unknown[]) => unknown)(...a))
  registerAppAction('automations_changed', async () => (emit({ type: 'automations' }), { text: 'ok' }))
  // The orchestrator manages automations from chat.
  // Multi-repo work: the chat links another repo (a project of the sidebar, or a repo inside its folder) and works on a twin branch there.
  // Multi-repo work: a chat links another repo (a project of the sidebar, or a repo inside its folder) and works on a twin branch there.
  async function linkProject(wsId: string, x: { project?: string; path?: string }): Promise<{ text: string; error?: boolean }> {
    const lead = await db.workspace(wsId)
    if (!lead) return { text: 'Unknown chat', error: true }
    if (lead.linkedTo) return { text: 'This branch already works for another chat: link from that chat.', error: true }
    const me = await db.project(lead.projectId)
    const all = await db.projects()
    const want = String(x.project ?? '').trim().toLowerCase()
    let target = want ? all.find((p) => p.id === x.project || p.name.toLowerCase() === want) : undefined
    if (!target && x.path) {
      const path = String(x.path).replace(/\/+$/, '')
      target = all.find((p) => p.path.replace(/\/+$/, '') === path)
      if (!target) {
        if (!existsSync(join(path, '.git'))) return { text: `${path} is not a git repository.`, error: true }
        // A repo inside the folder that isn't a project yet: it becomes one, next to this one.
        try {
          target = await registerProject(path, me?.spaceId ?? null)
        } catch (e: any) {
          return { text: `${e?.message ?? e} Link that project instead (mcp__cm2__project_link with its name).`, error: true }
        }
        await db.updateProject(target.id, { folderId: me?.folderId ?? null })
      }
    }
    if (!target) return { text: `No project "${x.project ?? x.path}". See mcp__cm2__projects_list, or pass the repo's path.`, error: true }
    if (target.id === lead.projectId) return { text: 'That is the project this chat already works on.', error: true }
    const twins = await db.linkedWorkspaces(lead.id)
    let twin = twins.find((w) => w.projectId === target!.id)
    if (!twin) {
      const wss = (await db.workspaces()).filter((w) => w.projectId === target!.id)
      if (lead.name === 'local') {
        // The chat works on its main checkout: so does the twin.
        twin = wss.find((w) => w.worktreePath === target!.path)
        if (!twin) {
          twin = await db.insertWorkspace({ id: randomUUID(), projectId: target.id, name: 'local', branch: await currentBranch(target.path), worktreePath: target.path, status: 'idle', sessionId: null })
        }
        twin = await db.linkWorkspace(twin.id, lead.id)
      } else {
        // Same branch name as the chat: its earlier twin if there was one, else a new worktree.
        const earlier = wss.find((w) => w.branch === lead.branch && !w.linkedTo)
        if (earlier) twin = await db.linkWorkspace(earlier.id, lead.id)
        else {
          const free = !(await listBranches(target.path).catch(() => [])).some((b) => b.name === lead.branch)
          const path = free ? (await createWorktree(target.path, lead.branch, { exact: true })).path : await worktreeForBranch(target.path, lead.branch)
          twin = await db.insertWorkspace({ id: randomUUID(), projectId: target.id, name: lead.name, branch: lead.branch, worktreePath: path, status: 'idle', sessionId: null, linkedTo: lead.id })
          void runSetup(target, twin)
        }
      }
    }
    emit({ type: 'workspace', workspace: twin })
    return { text: `Linked ${target.name}: work in ${twin.worktreePath} (branch ${twin.branch}). Commit there separately, in that repo.` }
  }
  // An agent never works in another project on its own: the chat asks the user first, even when a prompt told the
  // agent to link it. Nothing is created there (no project, no branch, no worktree) until the user allows it.
  const pendingLinks = new Map<string, { wsId: string; x: { project?: string; path?: string } }>()
  registerAppAction('project_link', async (wsId, x) => {
    const lead = await db.workspace(wsId)
    if (!lead) return { text: 'Unknown chat', error: true }
    if (lead.linkedTo) return { text: 'This branch already works for another chat: link from that chat.', error: true }
    const want = String(x.project ?? '').trim()
    const path = String(x.path ?? '').replace(/\/+$/, '')
    if (!want && !path) return { text: 'Pass project (a name from projects_list) or path.', error: true }
    const all = await db.projects()
    const target = want ? all.find((p) => p.id === want || p.name.toLowerCase() === want.toLowerCase()) : all.find((p) => p.path.replace(/\/+$/, '') === path)
    if (want && !target) return { text: `No project "${want}". See mcp__cm2__projects_list, or pass the repo's path.`, error: true }
    if (target?.id === lead.projectId) return { text: 'That is the project this chat already works on.', error: true }
    // Allowed before for this chat: its twin is there already
    if (target && (await db.linkedWorkspaces(lead.id)).some((w) => w.projectId === target.id)) return linkProject(wsId, x)
    const id = orch.openLinkAsk(wsId, target?.name ?? path, lead.branch)
    pendingLinks.set(id, { wsId, x })
    return { text: id }
  })
  ipcMain.handle('projects:linkAnswer', async (_e, askId: string, allow: boolean) => {
    const p = pendingLinks.get(askId)
    const info = orch.askInfo(askId)
    if (!p || !info?.link) return false
    pendingLinks.delete(askId)
    if (!allow)
      return orch.answerAsk(
        askId,
        `The user did NOT allow working in ${info.link.project}. Do not read from it to change it, do not write, commit or create branches there or in any folder outside this branch: do the work here, in this project, or stop and say what you would need.`
      )
    const r = await linkProject(p.wsId, p.x)
    return orch.answerAsk(askId, r.error ? `Linking failed: ${r.text}` : `The user allowed it. ${r.text}`)
  })
  // Library pipelines, from a chat: the agent proposes, the user sees what changes and approves; only then it is saved
  const pendingPipelines = new Map<string, { before: Pipeline; after: Pipeline }>()
  registerAppAction('pipeline_read', async (_ws, a) => {
    const all = await db.pipelines()
    const want = String(a.pipeline ?? '').trim().toLowerCase()
    if (!want) return { text: all.map((p) => `${p.id}: ${p.name} (${p.nodes.map((n) => n.label).join(' → ')})`).join('\n') }
    const p = all.find((x) => x.id.toLowerCase() === want) ?? all.find((x) => x.name.toLowerCase() === want)
    if (!p) return { text: `No library pipeline "${a.pipeline}". There are: ${all.map((x) => x.id).join(', ')}.`, error: true }
    const agents = await db.agents()
    const nodes = p.nodes.map(({ x: _x, y: _y, agentId, ...n }) => ({ ...n, ...(agentId ? { agent: agentId } : {}) }))
    return {
      text: `${JSON.stringify({ id: p.id, name: p.name, description: p.description, maxLoops: p.maxLoops, nodes }, null, 1)}\n\nAGENTS:\n` +
        agents.map((x) => `- ${x.handle ? `@${x.handle}` : x.id} (${x.role}): ${x.description}`).join('\n')
    }
  })
  registerAppAction('pipeline_edit', async (wsId, a) => {
    if (await planExec.isExecBranch(wsId).catch(() => false)) return { text: 'Nobody can approve it while a plan runs: leave the library pipelines as they are.', error: true }
    const before = await db.pipeline(String(a.pipeline ?? ''))
    if (!before || before.flash) return { text: `No library pipeline "${a.pipeline}". Read them with mcp__cm2__pipeline_read.`, error: true }
    const agents = await db.agents()
    const r = editPipeline(before, agents, a)
    if ('error' in r) return { text: `Not proposed: ${r.error}`, error: true }
    const changes = pipelineChanges(before, r.pipeline, agents)
    if (!changes.length) return { text: 'That is how the pipeline is already: nothing to change.' }
    const id = orch.openPipelineAsk(wsId, { name: before.name, nodes: pipelinePreview(before, r.pipeline, agents), changes })
    pendingPipelines.set(id, { before, after: r.pipeline })
    return { text: id }
  })
  ipcMain.handle('pipelines:editAnswer', async (_e, askId: string, approve: boolean) => {
    const p = pendingPipelines.get(askId)
    const info = orch.askInfo(askId)
    if (!p || !info?.pipeline || !info.waiting) return false
    pendingPipelines.delete(askId)
    if (!approve) return orch.answerAsk(askId, `The user did NOT approve the change: "${p.before.name}" stays as it was. Do not propose it again unless they ask.`)
    // Edited in the meantime (the Pipelines page, another chat): approving must not undo that
    const now = await db.pipeline(p.before.id)
    if (!now || !samePipeline(now, p.before))
      return orch.answerAsk(askId, `Not saved: "${p.before.name}" ${now ? 'was changed' : 'was deleted'} while this waited. Read it again with mcp__cm2__pipeline_read and propose the change on how it is now.`)
    await db.savePipeline(p.after)
    emit({ type: 'pipelines' })
    return orch.answerAsk(askId, `The user approved it: "${p.after.name}" is saved (${p.after.nodes.map((n) => n.label).join(' → ')}). It applies from the next run; a run already going keeps its steps.`)
  })
  ipcMain.handle('projects:link', async (_e, id: string, other: string, on: boolean) => {
    await db.linkProjects(id, other, on)
    return db.projects()
  })
  registerAppAction('automation_list', async (wsId) => {
    const ws = await db.workspace(wsId)
    const all = (await automations.list()).filter((a) => a.projectId === ws?.projectId)
    if (!all.length) return { text: 'No automations in this project.' }
    return { text: all.map((a) => `${a.id} · ${a.name} · ${automations.describe(a.trigger)} · ${a.steps.map((s) => s.kind).join(' → ')} · ${a.enabled ? 'active' : 'paused'}${a.lastRun ? ` · last run ${a.lastRun.status}` : ''}`).join('\n') }
  })
  registerAppAction('automation_save', async (wsId, x) => {
    const ws = await db.workspace(wsId)
    if (!ws) return { text: 'Unknown branch', error: true }
    const last = (await db.getSetting<{ model?: string; effort?: string }>(`opts:${wsId}`)) ?? {}
    const steps = (Array.isArray(x.steps) ? x.steps : []).map((s: any) =>
      s.kind === 'prompt' ? { kind: 'prompt', text: String(s.text ?? ''), model: s.model ?? last.model ?? 'claude-opus-5-5', effort: s.effort ?? last.effort ?? 'medium', fullAccess: s.fullAccess ?? true }
      : s.kind === 'pipeline' ? { kind: 'pipeline', pipelineId: String(s.pipelineId ?? ''), text: String(s.text ?? ''), model: s.model ?? last.model ?? 'claude-opus-5-5' }
      : s.kind === 'shell' ? { kind: 'shell', command: String(s.command ?? ''), timeoutSec: Number(s.timeoutSec ?? 600) }
      : { kind: 'pr_comment', text: String(s.text ?? '') }
    )
    if (!steps.length) return { text: 'An automation needs at least one step.', error: true }
    const a = await automations.save({
      projectId: ws.projectId, name: String(x.name ?? 'Automation'), enabled: x.enabled ?? true, trigger: x.trigger, steps,
      location: x.where === 'new_branch' ? { kind: 'new' } : { kind: 'workspace', workspaceId: ws.id },
      session: x.session === 'reuse' ? 'reuse' : 'fresh', graceHours: Number(x.grace_hours ?? 12),
      precheck: { command: String(x.precheck ?? ''), timeoutSec: 60 }
    }, x.id)
    return { text: `Saved "${a.name}" (${a.id}): ${automations.describe(a.trigger)}${a.nextRun ? `, next run ${new Date(a.nextRun).toLocaleString()}` : ''}. It shows in the Automations page.` }
  })
  registerAppAction('automation_run', async (_ws, x) => (await automations.runNow(String(x.id)), { text: 'Started. Its run shows in the Automations page.' }))
  registerAppAction('automation_pause', async (_ws, x) => (await automations.setEnabled(String(x.id), !!x.enabled), { text: x.enabled ? 'Resumed.' : 'Paused.' }))
  ipcMain.handle('learning:retry', (_e, id: string) => void learning.retry(id))
  // Source control: every call names a workspace; git runs in its worktree.
  const scmRoot = async (id: string) => {
    const ws = await db.workspace(id)
    if (!ws) throw new Error('Unknown branch')
    return ws.worktreePath
  }
  for (const [name, fn] of Object.entries(scm)) {
    ipcMain.handle(`scm:${name}`, async (_e, id: string, ...args: unknown[]) => (fn as (...a: unknown[]) => unknown)(await scmRoot(id), ...args))
  }
  // No repository yet: check, and create one (local, optionally on GitHub with gh).
  ipcMain.handle('repo:check', async (_e, id: string) => {
    const root = await scmRoot(id)
    const repo = await scm.isRepo(root)
    const gh = await new Promise<string | null>((ok) =>
      execFile(bin('gh'), ['api', 'user', '--jq', '.login'], { env: shellEnv() }, (err, out) => ok(err ? null : String(out).trim() || null))
    )
    return { isRepo: repo, folder: basename(root), githubUser: gh }
  })
  ipcMain.handle('repo:create', async (_e, id: string, o: { name: string; description: string; visibility: 'private' | 'public'; github: boolean }) => {
    const ws = await db.workspace(id)
    if (!ws) throw new Error('Unknown branch')
    const root = ws.worktreePath
    if (!(await scm.isRepo(root))) await scm.initRepo(root)
    if (!o.github) return { url: null }
    const name = o.name.trim().replace(/\s+/g, '-')
    const args = ['repo', 'create', name, `--${o.visibility}`, '--source', root, '--remote', 'origin', '--push']
    if (o.description.trim()) args.push('--description', o.description.trim())
    const out = await new Promise<string>((ok, fail) =>
      execFile(bin('gh'), args, { cwd: root, env: shellEnv() }, (err, stdout, stderr) =>
        err ? fail(new Error(String(stderr || err.message).trim().split('\n').pop())) : ok(String(stdout) + String(stderr))
      )
    )
    // The project now has an owner on GitHub: its avatar and name follow.
    const remote = await remoteInfo(root).catch(() => null)
    if (remote) await pool.query('update projects set owner=$2, avatar_url=$3 where id=$1', [ws.projectId, remote.owner, avatarFor(remote)])
    return { url: out.match(/https:\/\/github\.com\/\S+/)?.[0] ?? null }
  })
  ipcMain.handle('license:status', () => licenseStatus())
  ipcMain.handle('quit:seen', () => void (quitSeen = true))
  ipcMain.handle('quit:confirm', () => void ((quitConfirmed = true), app.quit()))
  ipcMain.handle('update:status', () => updateStatus())
  ipcMain.handle('update:check', () => checkUpdate())
  ipcMain.handle('app:version', () => app.getVersion())
  ipcMain.handle('update:install', () => installUpdate())
  ipcMain.handle('update:snooze', () => snoozeUpdate())
  ipcMain.handle('license:activate', (_e, key: string) => activate(key))
  ipcMain.handle('license:recheck', () => recheck())
  ipcMain.handle('license:deactivate', () => deactivate())
  ipcMain.handle('scheduled:list', () => publishScheduled(emit))
  ipcMain.handle('scheduled:add', async (_e, opts: SendOptions, at: number) => {
    const { workspaceId, text, ...rest } = opts
    await db.addScheduled({ id: 'sr_' + randomUUID().slice(0, 8), workspaceId, text, at, opts: rest, source: 'user' })
    await publishScheduled(emit)
  })
  ipcMain.handle('scheduled:update', async (_e, id: string, patch: { at?: number; status?: 'cancelled' }) => {
    await db.updateScheduled(id, patch)
    await publishScheduled(emit)
  })
  ipcMain.handle('scheduled:now', (_e, id: string) => fire(id, emit, MCP_SCRIPT))
  ipcMain.handle('branches:list', async (_e, wsId: string, opts: { remote?: boolean; fetch?: boolean } = {}) => {
    const ws = await db.workspace(wsId)
    const p = ws && (await db.project(ws.projectId))
    if (!ws || !p) return []
    if (opts.fetch) await fetchOrigin(p.path)
    const chats = (await db.workspaces()).filter((w) => w.projectId === p.id)
    return (await listBranches(p.path, { remote: opts.remote })).map((b) => ({
      ...b, workspaceId: chats.find((w) => w.branch === b.name)?.id ?? null, current: b.name === ws.branch
    }))
  })
  ipcMain.handle('branches:action', async (_e, wsId: string, action: BranchAction, target?: string) => {
    const r = await branchAction(wsId, action, target)
    emit({ type: 'changes' })
    return r
  })
  ipcMain.handle('branches:open', async (_e, projectId: string, branch: string) => {
    const chats = (await db.workspaces()).filter((w) => w.projectId === projectId)
    const hit = chats.find((w) => w.branch === branch)
    if (hit) return hit
    const p = await db.project(projectId)
    if (!p) throw new Error('Project not found')
    const path = await worktreeForBranch(p.path, branch)
    const ws = await db.insertWorkspace({ id: randomUUID(), projectId, name: branch, branch, worktreePath: path, status: 'idle', sessionId: null })
    emit({ type: 'workspace', workspace: ws })
    return ws
  })
  ipcMain.handle('workspaces:create', (_e, projectId: string, name: string) => newWorkspace(projectId, name))
  ipcMain.handle('pipelines:list', () => db.pipelines())
  ipcMain.handle('runs:all', () => db.allRuns())
  ipcMain.handle('models:list', (_e, force?: boolean) => listModels(force))
  ipcMain.handle('mcp:info', () => ({ ...mcpInfo }))
  ipcMain.handle('mcp:configure', (_e, patch) => configureMcp(patch))
  ipcMain.handle('providers:status', async () => {
    const v = async (cmd: string) => {
      try {
        return (await promisify(execFile)(cmd, ['--version'], { env: shellEnv(), timeout: 8000 })).stdout.trim().split('\n')[0]
      } catch {
        return null
      }
    }
    return [
      { id: 'claude', name: 'Claude Code', path: bin('claude'), version: await v(bin('claude')) },
      { id: 'codex', name: 'Codex', path: bin('codex'), version: await v(bin('codex')) },
      { id: 'opencode', name: 'OpenCode', path: opencodeBin(), version: await v(opencodeBin()) }
    ]
  })
  ipcMain.handle('gh:status', async () => {
    try {
      const r = await promisify(execFile)(bin('gh'), ['auth', 'status'], { env: shellEnv() }).catch((e: any) => ({ stdout: e.stdout ?? '', stderr: e.stderr ?? '' }))
      const out = `${r.stdout}${r.stderr}`
      return { account: out.match(/account (\S+)/)?.[1] ?? null, scopes: out.match(/Token scopes: (.+)/)?.[1]?.replace(/'/g, '') ?? null }
    } catch {
      return { account: null, scopes: null }
    }
  })
  ipcMain.handle('mcp:rotate', async () => {
    await rotateMcpToken()
    return { ...mcpInfo }
  })
  ipcMain.handle('pipelines:save', (_e, p) => db.savePipeline(p))
  ipcMain.handle('pipelines:assist', async (_e, d, h, m) => assistPipeline(d, await db.agents(), h, m))
  ipcMain.handle('pipelines:delete', (_e, id: string) => db.deletePipeline(id))
  ipcMain.handle('jobs:active', () => activeJobs())
  ipcMain.handle('changes:list', () => listChanges())
  ipcMain.handle('changes:approve', (_e, id: string, merge?: boolean) => approveChange(id, emit, !!merge))
  ipcMain.handle('changes:reject', (_e, id: string) => rejectChange(id, emit))
  ipcMain.handle('pipelines:shots', async (_e, runId: string) => {
    // ~/.code-maxxer-2/shots/<run>/<node>/<time>.png (+ .txt caption), written by the cm2 MCP server
    const root = join(homedir(), '.code-maxxer-2', 'shots', String(runId).replace(/[^\w-]/g, ''))
    const out: { node: string; caption: string; at: number; dataUrl: string }[] = []
    for (const node of await readdir(root).catch(() => [] as string[])) {
      for (const f of (await readdir(join(root, node)).catch(() => [] as string[])).filter((x) => x.endsWith('.png'))) {
        const at = Number(f.slice(0, -4))
        const png = await readFile(join(root, node, f))
        const caption = await readFile(join(root, node, `${at}.txt`), 'utf8').catch(() => '')
        out.push({ node, caption, at, dataUrl: `data:image/png;base64,${png.toString('base64')}` })
      }
    }
    return out.sort((a, b) => a.at - b.at)
  })
  ipcMain.handle('push:decide', (_e, id: string, d) => decidePush(id, d, emit))
  ipcMain.handle('push:revoke', (_e, id: string) => revokePush(id, emit))
  ipcMain.handle('push:list', (_e, ws: string) => pushRequests(ws))
  ipcMain.handle('pipelines:decide', (_e, ws: string, run: string, d) => orch.decidePipeline(ws, run, d, emit, MCP_SCRIPT))
  ipcMain.handle('agents:list', () => db.agents())
  ipcMain.handle('agents:save', (_e, a) => db.saveAgent(a))
  ipcMain.handle('agents:delete', (_e, id: string) => db.deleteAgent(id))
  // A skill the agent found online (skill_propose), approved on its card: installed and loaded in that chat.
  ipcMain.handle('skills:installProposal', async (_e, wsId: string, url: string) => {
    const sk = await skillstore.storeSkill(pool, await skillstore.fetchSkill(String(url)))
    await skillstore.attach(pool, wsId, sk.id)
    emit({ type: 'skills', workspaceId: wsId })
    return { id: sk.id, name: sk.name }
  })
  // An agent the chat proposed (agent_propose), accepted on its card: saved like agent_save, with the chat's skills.
  ipcMain.handle('agents:acceptProposal', async (_e, wsId: string, a: any) => {
    const handle = skillstore.slugify(String(a.handle || a.name))
    const here = await skillstore.chatSkills(pool, wsId)
    const wanted: string[] = Array.isArray(a.skills) && a.skills.length ? a.skills.map(String) : here.map((x: any) => x.id)
    const ids = (await pool.query('select id from skills where id = any($1) or slug = any($2) or lower(name) = any($3)', [wanted, wanted.map(skillstore.slugify), wanted.map((x) => x.toLowerCase())])).rows.map((x) => x.id)
    const prev = (await pool.query('select id from agents where handle=$1', [handle])).rows[0]
    const id = prev?.id ?? 'ag_' + randomUUID().slice(0, 8)
    await pool.query(
      `insert into agents(id, name, role, description, instructions, built_in, handle, skills, source_workspace_id, custom)
       values($1,$2,'build',$3,$4,false,$5,$6,$7,true)
       on conflict (id) do update set name=excluded.name, description=excluded.description, instructions=excluded.instructions, skills=excluded.skills`,
      [id, String(a.name), String(a.description), String(a.instructions), handle, ids, wsId]
    )
    emit({ type: 'agents' })
    return { id, handle, updated: !!prev }
  })
  ipcMain.handle('issues:list', () => db.issues())
  ipcMain.handle('github:branch-prs', (_e, ids: string[]) => branchPrs(ids))
  ipcMain.handle('issues:update', async (_e, id: string, patch) => {
    await db.updateIssue(id, patch)
    // Push the change to GitHub right away when that project is mirrored.
    const pid = (await pool.query('select w.project_id from brain_entries b join workspaces w on w.id=b.workspace_id where b.id=$1', [id])).rows[0]?.project_id
    if (pid && (await mirrorFor(pid)).enabled) void syncProject(pid)
  })
  ipcMain.handle('github:mirror', (_e, projectId: string) => mirrorFor(projectId))
  ipcMain.handle('github:enable', (_e, projectId: string, enabled: boolean) => enableMirror(projectId, enabled))
  ipcMain.handle('github:sync', (_e, projectId: string) => syncProject(projectId))
  ipcMain.handle('messages:list', (_e, id: string) => db.messages(id))
  ipcMain.handle('messages:page', (_e, id: string, o) => db.messagesPage(id, o ?? {}))
  ipcMain.handle('messages:index', (_e, id: string) => db.messageIndex(id))
  ipcMain.handle('runs:list', (_e, id: string) => db.runs(id))
  ipcMain.handle('brain:list', (_e, id: string) => db.brain(id))
  ipcMain.handle('brain:project', (_e, id: string) => db.projectBrain(id))
  ipcMain.handle('brain:save', async (_e, pid: string, entry) => {
    if (await db.saveBrainEntry(pid, entry)) emit({ type: 'learning', projectId: pid })
  })
  ipcMain.handle('brain:delete', async (_e, id: string) => {
    const pid = await db.deleteBrainEntry(id)
    if (pid) emit({ type: 'learning', projectId: pid })
  })
  // CLAUDE.md at the project root: Claude Code reads it at the start of every run.
  ipcMain.handle('claudemd:read', async (_e, pid: string) => {
    const p = await db.project(pid)
    if (!p) throw new Error('Project not found')
    const path = join(p.path, 'CLAUDE.md')
    try {
      return { path, text: await readFile(path, 'utf8'), exists: true }
    } catch {
      return { path, text: '', exists: false }
    }
  })
  ipcMain.handle('claudemd:write', async (_e, pid: string, text: string) => {
    const p = await db.project(pid)
    if (!p) throw new Error('Project not found')
    await writeFile(join(p.path, 'CLAUDE.md'), text, 'utf8')
    await excludePersonalNotes(p.path)
  })
  ipcMain.handle('agent:send', (_e, opts: SendOptions) => {
    // Fire and forget: progress arrives as engine events.
    orch.send(opts, emit, MCP_SCRIPT).catch((err: Error) => {
      const m: Message = {
        id: randomUUID(), role: 'assistant', blocks: [], at: Date.now(), done: true, error: err.message
      }
      emit({ type: 'message', workspaceId: opts.workspaceId, message: m })
    })
  })
  ipcMain.handle('agent:stop', (_e, id: string) => orch.stopByUser(id, emit))
  ipcMain.handle('browser:ready', (_e, ws: string, id: number | null) => setBrowserGuest(ws, id))
  ipcMain.handle('browser:viewport', (_e, ws: string, preset: string | null) => setPreviewViewport(ws, preset))
  ipcMain.handle('browser:refit', (_e, ws: string, size?: { w: number; h: number }) => refitViewport(ws, size))
  ipcMain.handle('browser:shown', (_e, ws: string | null) => setShownBrowser(ws))
  ipcMain.handle('queue:list', (_e, id: string) => orch.listQueue(id))
  ipcMain.handle('queue:steer', (_e, id: string) => orch.steer(id))
  ipcMain.handle('queue:remove', (_e, id: string) => orch.removeQueued(id))
  ipcMain.handle('queue:edit', (_e, id: string, text: string) => orch.editQueued(id, text))
  ipcMain.handle('files:watch', async (_e, id: string) => {
    const ws = await db.workspace(id)
    if (ws) await watchWorkspace(id, ws.worktreePath, (event) => emit({ type: 'files', workspaceId: id, event }))
  })
  // Images the agent read (screenshots, assets): shown inline in the chat.
  ipcMain.handle('app:emojiPanel', () => app.showEmojiPanel())
  ipcMain.handle('files:image', async (_e, path: string) => {
    const mime = IMAGE_MIME[path.toLowerCase().split('.').pop() ?? '']
    if (!mime) return null
    const b = await readFile(path).catch(() => null)
    return b && b.length <= 12 * 1024 * 1024 ? `data:${mime};base64,${b.toString('base64')}` : null
  })
  // Files or folders dropped from Finder on the files panel: copied into that folder of the branch, never over a file already there
  ipcMain.handle('files:drop', async (_e, id: string, dir: string, paths: string[]) => {
    const ws = await db.workspace(id)
    if (!ws) return { copied: 0, error: 'No branch' }
    const into = resolve(ws.worktreePath, dir || '.')
    if (relative(ws.worktreePath, into).startsWith('..')) return { copied: 0, error: 'Outside the branch' }
    log('info', 'files:drop', ws.branch, '→', into, paths.map((p) => basename(p)))
    let copied = 0
    const added: string[] = []
    try {
      await mkdir(into, { recursive: true })
      for (const src of paths) {
        if (!src || resolve(src) === into || into.startsWith(resolve(src) + '/')) continue
        const ext = extname(src)
        const stem = basename(src, ext)
        let dest = join(into, basename(src))
        for (let n = 2; existsSync(dest); n++) dest = join(into, `${stem} ${n}${ext}`)
        await cp(src, dest, { recursive: true, errorOnExist: true, force: false })
        added.push(relative(ws.worktreePath, dest).split('\\').join('/'))
        copied++
      }
      return { copied, added }
    } catch (e) {
      return { copied, added, error: (e as Error).message }
    }
  })
  // Files panel menu: rename, copy and move inside the branch (paths relative to its folder)
  ipcMain.handle('files:op', async (_e, id: string, op: { kind: 'rename'; path: string; name: string } | { kind: 'copy' | 'move'; path: string; dir: string } | { kind: 'trash'; path: string } | { kind: 'newFile' | 'newDir'; path: string; name: string }) => {
    const ws = await db.workspace(id)
    if (!ws) throw new Error('No branch')
    const root = ws.worktreePath
    const at = (p: string) => {
      const abs = resolve(root, p || '.')
      if (relative(root, abs).startsWith('..') || abs === resolve(root)) throw new Error('Outside the branch')
      return abs
    }
    const free = (dir: string, name: string) => {
      const ext = extname(name)
      const stem = basename(name, ext)
      let dest = join(dir, name)
      for (let n = 2; existsSync(dest); n++) dest = join(dir, `${stem} ${n}${ext}`)
      return dest
    }
    // A new empty file or folder in a folder of the branch ('' = its root); the name may hold subfolders (src/a.ts)
    if (op.kind === 'newFile' || op.kind === 'newDir') {
      const name = op.name.trim().replace(/^\/+|\/+$/g, '')
      if (!name || name.split('/').some((s) => !s || s === '.' || s === '..') || name.includes('\\')) throw new Error('Invalid name')
      const dest = resolve(op.path ? at(op.path) : resolve(root), name)
      if (relative(root, dest).startsWith('..')) throw new Error('Outside the branch')
      if (existsSync(dest)) throw new Error(`${name} already exists`)
      if (op.kind === 'newDir') await mkdir(dest, { recursive: true })
      else {
        await mkdir(dirname(dest), { recursive: true })
        await writeFile(dest, '', { flag: 'wx' })
      }
      return relative(root, dest).split('\\').join('/')
    }
    const src = at(op.path)
    if (!existsSync(src)) throw new Error('The file is not there anymore')
    // Delete goes to the Trash, like Finder: it can be put back from there
    if (op.kind === 'trash') {
      await shell.trashItem(src)
      return ''
    }
    let dest: string
    if (op.kind === 'rename') {
      const name = op.name.trim()
      if (!name || /[\\/]/.test(name) || name === '.' || name === '..') throw new Error('Invalid name')
      dest = join(dirname(src), name)
      if (dest === src) return op.path
      if (existsSync(dest) && dest.toLowerCase() !== src.toLowerCase()) throw new Error(`${name} already exists`)
      await rename(src, dest)
    } else if (op.kind === 'copy' || op.kind === 'move') {
      const into = op.dir ? at(op.dir) : resolve(root)
      if (into === src || into.startsWith(src + '/')) throw new Error('A folder cannot go inside itself')
      if (op.kind === 'move' && dirname(src) === into) return op.path
      dest = free(into, basename(src))
      if (op.kind === 'copy') await cp(src, dest, { recursive: true, errorOnExist: true, force: false })
      else await rename(src, dest)
    } else throw new Error('Unknown file operation')
    return relative(root, dest).split('\\').join('/')
  })
  ipcMain.handle('dictate:start', (_e, locale: string) => startDictation(locale, emit))
  ipcMain.handle('dictate:stop', (_e, keep: boolean) => stopDictation(keep))
  ipcMain.handle('dictate:prewarm', (_e, locale: string) => prewarmDictation(locale))
  ipcMain.handle('attachments:save', (_e, id: string, name: string, data: ArrayBuffer) => saveAttachment(id, name, data))
  setDevEmitter(emit)
  setLoginEmitter(emit)
  const sendNow = (o: SendOptions) => void orch.send(o, emit, MCP_SCRIPT).catch(() => {})
  security.setSecurityWiring(emit, sendNow, (projectId, name, branch) => newWorkspace(projectId, name, branch))
  docs.setDocsWiring(sendNow, (projectId, name, branch) => newWorkspace(projectId, name, branch))
  // Design mode: features designed on a board with the designer agent, then built in Work mode
  designer.setDesignerWiring({
    emit,
    send: sendNow,
    newWorkspace: (projectId, name) => newWorkspace(projectId, name),
    removeWorkspace: async (wsId) => {
      const w = await db.workspace(wsId)
      const p = w && (await db.project(w.projectId))
      if (!w || !p) return
      orch.stop(w.id)
      stopDevServer(w.id)
      if (w.worktreePath !== p.path) await removeWorktree(p.path, w.worktreePath, w.branch).catch(() => {})
      // Hidden from the sidebar anyway: the app's list drops it on the next load
      await db.deleteWorkspace(w.id)
    }
  })
  // Plan mode: plans written up as a brief with the planner agent
  planner.setPlannerWiring({ emit, send: sendNow, stop: (wsId) => orch.stop(wsId) })
  for (const m of ['list', 'save', 'remove', 'setEnabled', 'setTool', 'test', 'signIn', 'signOut'] as const)
    ipcMain.handle(`connectors:${m}`, (_e, ...a: unknown[]) => (connectors[m] as (...x: unknown[]) => unknown)(...a))
  for (const m of ['list', 'create', 'update', 'remove', 'get', 'saveBrief', 'review', 'confirm', 'comments', 'resolveComment', 'addComment', 'reanalyzeComment', 'replyComment', 'deleteComment', 'applyComment', 'versions', 'changes', 'decideChange', 'gantt', 'saveNodeDoc', 'approveNode'] as const)
    ipcMain.handle(`planner:${m}`, (_e, ...a: unknown[]) => (planner[m] as (...x: unknown[]) => unknown)(...a))
  // Plan mode, execution: the features built on hidden branches, merged in the Gantt's order
  setPreAllowed(planExec.preAllowedPush)
  orch.setResumeSkip(planExec.ownsBranch)
  planExec.setExecutionWiring({
    emit,
    send: sendNow,
    isRunning: (wsId) => orch.isRunning(wsId),
    stop: (wsId) => orch.stopByUser(wsId, emit),
    openAsks: (wsId) => orch.openAsks(wsId),
    discard: async (wsId) => {
      const w = await db.workspace(wsId)
      const p = w && (await db.project(w.projectId))
      if (!w || !p) return
      orch.stop(w.id)
      stopDevServer(w.id)
      if (w.worktreePath !== p.path) await removeWorktree(p.path, w.worktreePath, w.branch).catch(() => {})
      await db.deleteWorkspace(w.id)
    },
    planBranch: async (projectId, name) => {
      const p = await db.project(projectId)
      if (!p) throw new Error('Project not found')
      await ensureRemote(p)
      const { target, sha } = await integrationBase(p)
      if (!sha) throw new Error(`No ${target} branch to start the plan from`)
      const git = (...a: string[]) => promisify(execFile)(bin('git'), a, { cwd: p.path, env: shellEnv() })
      // Pushed from the integration branch's tip without a checkout: the user's own checkout is left alone
      await git('push', 'origin', `${sha}:refs/heads/${name}`)
      await git('fetch', '--quiet', 'origin', name)
      return { branch: name, base: target }
    },
    branch: async (projectId, name, from) => {
      const p = await db.project(projectId)
      if (!p) throw new Error('Project not found')
      await promisify(execFile)(bin('git'), ['fetch', '--quiet', 'origin', from], { cwd: p.path, env: shellEnv() })
      const sha = (await promisify(execFile)(bin('git'), ['rev-parse', '--verify', `origin/${from}`], { cwd: p.path, env: shellEnv() })).stdout.trim()
      const wt = await createWorktree(p.path, name, { base: sha })
      const ws = await db.insertWorkspace({ id: randomUUID(), projectId, name, branch: wt.branch, worktreePath: wt.path, status: 'idle', sessionId: null })
      const hidden = await db.setWorkspaceLook(ws.id, { hidden: true })
      void runSetup(p, hidden)
      emit({ type: 'workspace', workspace: hidden })
      return { ws: hidden }
    },
    openPr: async (projectId, head, base, title, body) => {
      const p = await db.project(projectId)
      if (!p) throw new Error('Project not found')
      const r = await promisify(execFile)(bin('gh'), ['pr', 'create', '--head', head, '--base', base, '--title', title, '--body', body], { cwd: p.path, env: shellEnv() })
      return r.stdout.trim().split('\n').pop() ?? ''
    },
    prOpen: async (projectId, url) => {
      const p = await db.project(projectId)
      if (!p) return false
      const r = await promisify(execFile)(bin('gh'), ['pr', 'view', url, '--json', 'state', '-q', '.state'], { cwd: p.path, env: shellEnv() }).catch(() => null)
      return r?.stdout.trim() === 'OPEN'
    }
  })
  for (const m of ['execution', 'startExecution', 'execDetail'] as const)
    ipcMain.handle(`planner:${m}`, (_e, ...a: unknown[]) => (planExec[m] as (...x: unknown[]) => unknown)(...a))
  for (const [name, fn] of Object.entries(planner.plannerActions))
    registerAppAction(name, async (wsId, args) => {
      try {
        return await fn(wsId, args)
      } catch (e) {
        return { text: (e as Error).message, error: true }
      }
    })
  for (const m of ['list', 'create', 'update', 'remove', 'board', 'moveStack', 'updateShot', 'timeline', 'develop', 'imageGen', 'saveImageGen', 'higgsfieldConnect', 'higgsfieldDisconnect'] as const)
    ipcMain.handle(`designer:${m}`, (_e, ...a: unknown[]) => (designer[m] as (...x: unknown[]) => unknown)(...a))
  for (const [name, fn] of Object.entries(designer.designerActions))
    registerAppAction(name, async (wsId, args) => {
      const ws = await db.workspace(wsId)
      try {
        return await fn(wsId, args, ws?.worktreePath ?? '')
      } catch (e) {
        return { text: (e as Error).message, error: true }
      }
    })
  security.registerSecurityActions(registerAppAction)
  ipcMain.handle('security:dashboard', (_e, pid: string, days: number) => security.dashboard(pid, days))
  ipcMain.handle('security:scan', (_e, pid: string, targets: any[]) => security.scan(pid, targets))
  ipcMain.handle('security:setStatus', (_e, id: string, status: any) => security.setStatus(id, status))
  ipcMain.handle('security:setSchedule', (_e, pid: string, sch: any) => security.setSchedule(pid, sch))
  ipcMain.handle('security:fix', (_e, id: string) => security.fix(id))
  ipcMain.handle('design:state', (_e, projectId: string) => designState(projectId))
  ipcMain.handle('design:start', (_e, projectId: string, origin: 'existing' | 'scratch', library: string) => startDesign(projectId, origin, library, emit, sendNow))
  ipcMain.handle('design:edit', (_e, projectId: string, request: string) => editDesign(projectId, request, sendNow))
  ipcMain.handle('design:devState', (_e, wsId: string) => devState(wsId))
  ipcMain.handle('design:devStart', async (_e, wsId: string) => {
    const ws = await db.workspace(wsId)
    if (!ws) throw new Error('Unknown branch')
    return startPreview(wsId)
  })
  ipcMain.handle('plans:list', (_e, id: string) => plans.listPlans(id))
  ipcMain.handle('plans:board', () => plans.boardTasks())
  ipcMain.handle('plans:cancel', (_e, id: string) => plans.cancel(id))
  ipcMain.handle('plans:task', (_e, id: string, patch: any) => plans.updateTask(id, patch))
  ipcMain.handle('plans:approve', (_e, id: string, tasks?: { id: string; title: string }[]) => approvePlan(id, tasks))
  ipcMain.handle('exchange:get', () => exchange.get())
  ipcMain.handle('exchange:save', (_e, p: any) => exchange.save(p))
  ipcMain.handle('exchange:detect', (_e, token?: string) => exchange.detect(token))
  ipcMain.handle('exchange:test', () => exchange.test())
}

/** Approve a plan, then the agent goes on with the branch's last settings (app and Telegram). */
async function approvePlan(id: string, tasks?: { id: string; title: string }[]) {
    const p = await plans.approve(id, tasks)
    // Same settings the branch last ran with.
    const o = await db.getSetting<Pick<SendOptions, 'model' | 'effort' | 'fullAccess'>>(`opts:${p.workspaceId}`)
    const models = await listModels(false)
    const opts: SendOptions = {
      workspaceId: p.workspaceId,
      text: `Approved the plan "${p.title}". Go ahead.`,
      model: o?.model ?? models[0]?.id ?? 'claude-opus-5-5',
      effort: o?.effort ?? 'medium',
      mode: { kind: 'direct' },
      fullAccess: o?.fullAccess ?? false
    }
    orch.send(opts, emit, MCP_SCRIPT).catch(() => {})
}

function moreHandlers() {
  ipcMain.handle('usage:get', () => getUsage())
  ipcMain.handle('usage:refresh', async () => {
    await Promise.all([refreshCodexUsage(), orch.anyRunning() ? null : refreshClaudeUsage()])
    return getUsage()
  })
}

/** A new branch (worktree) in a project, set up and shown in the sidebar. */
/**
 * An agent CLI whose app is gone: adopted by launchd (parent 1) and started with code-maxxer's MCP server for one of
 * its branches. It keeps writing in that branch's folder with nobody reading it, so it is stopped.
 */
async function killOrphanAgents() {
  const out = await promisify(execFile)('ps', ['-Ao', 'pid=,ppid=,command='], { maxBuffer: 32 << 20 }).then((r) => r.stdout, () => '')
  for (const line of out.split('\n')) {
    const m = /^\s*(\d+)\s+(\d+)\s+(.*)$/.exec(line)
    if (!m || m[2] !== '1' || !/cm2-mcp\.js/.test(m[3]) || !/CM2_WORKSPACE_ID/.test(m[3])) continue
    try {
      process.kill(Number(m[1]), 'SIGTERM')
      log('warn', 'orphans', `stopped agent ${m[1]} left by a previous run`)
    } catch { /* already gone */ }
  }
}

/**
 * A plan's features ship as pull requests: a project with no remote gets its private GitHub repository first (named
 * after its folder), with its current branch pushed.
 */
async function ensureRemote(p: Project) {
  const remotes = await promisify(execFile)(bin('git'), ['remote'], { cwd: p.path, env: shellEnv() }).then((r) => r.stdout.trim(), () => '')
  if (remotes) return
  await promisify(execFile)(bin('gh'), ['repo', 'create', basename(p.path), '--private', '--source', p.path, '--remote', 'origin', '--push'], { cwd: p.path, env: shellEnv() })
  const remote = await remoteInfo(p.path).catch(() => null)
  if (remote) await pool.query('update projects set owner=$2, avatar_url=$3 where id=$1', [p.id, remote.owner, avatarFor(remote)])
}

/** The project's integration branch (develop when the project merges into it, else the default one) and its tip */
async function integrationBase(p: Project): Promise<{ target: string; sha: string | null }> {
  const def = (await currentBranch(p.path).catch(() => 'main'))
  const remoteDef = await promisify(execFile)(bin('git'), ['symbolic-ref', '--short', 'refs/remotes/origin/HEAD'], { cwd: p.path, env: shellEnv() })
    .then((r) => r.stdout.trim().replace(/^origin\//, ''), () => def)
  const into = (await getProjectSettings(p.id)).branches.mergedInto ?? []
  const target = into.find((b) => b !== remoteDef) ?? remoteDef
  // The remote's tip first: a feature starts from what is merged, not from a stale local branch
  await promisify(execFile)(bin('git'), ['fetch', '--quiet', 'origin', target], { cwd: p.path, env: shellEnv() }).catch(() => {})
  const sha = await promisify(execFile)(bin('git'), ['rev-parse', '--verify', `origin/${target}`], { cwd: p.path, env: shellEnv() })
    .then((r) => r.stdout.trim(), () => promisify(execFile)(bin('git'), ['rev-parse', '--verify', target], { cwd: p.path, env: shellEnv() }).then((r) => r.stdout.trim(), () => null))
  return { target, sha }
}

async function newWorkspace(projectId: string, name: string, branch?: string) {
  const p = await db.project(projectId)
  if (!p) throw new Error('Project not found')
  const wt = branch ? await createWorktree(p.path, branch, { exact: true }) : await createWorktree(p.path, name)
  const ws = await db.insertWorkspace({
    id: randomUUID(), projectId, name, branch: wt.branch, worktreePath: wt.path, status: 'idle', sessionId: null
  })
  void runSetup(p, ws)
  emit({ type: 'workspace', workspace: ws })
  return ws
}

/** The code-maxxer logo: Dock icon on macOS (in dev too), window icon elsewhere. */
const ICON = () => join(app.getAppPath(), 'resources', 'icon', 'icon.png')

app.whenReady().then(async () => {
  startLogger()
  // Previews a previous run left running would hold their ports (and show the wrong app)
  stopOrphanPreviews()
  if (process.platform === 'darwin') app.dock?.setIcon(ICON())
  try {
    await startLocalDb()
    await migrate()
    await pool.query(learning.LEARNING_SCHEMA)
    await pool.query(brainAll.BRAIN_ALL_SCHEMA)
    await pool.query(loops.LOOPS_SCHEMA)
    await pool.query(automations.AUTOMATIONS_SCHEMA)
    await pool.query(designer.DESIGNER_SCHEMA)
    await pool.query(planner.PLANNER_SCHEMA)
    await pool.query(planExec.EXECUTION_SCHEMA)
    await pool.query(connectors.CONNECTORS_SCHEMA)
    await designer.splitDesignerChats().catch((e) => console.warn('[designer] split chats:', e.message))
    await pool.query(REPORT_SCHEMA)
    // No agent runs at launch: runs still marked "running" lost theirs (a crash, a forced quit) – they end as stopped
    for (const r of (await pool.query("select distinct workspace_id from pipeline_runs where state->>'status' = 'running'")).rows)
      await orch.closeIdleRuns(r.workspace_id, ['running']).catch(() => {})
    await pool.query(skillstore.SKILLS_SCHEMA)
    await pool.query(security.SECURITY_SCHEMA)
  } catch (e: any) {
    log('error', 'database', e?.stack ?? e)
    dialog.showErrorBox(
      'Database not reachable',
      app.isPackaged ? `${e?.message ?? String(e)}\n\nQuit Code-Maxxer and open it again.` : `${e?.message ?? String(e)}\n\nStart it with: npm run db:up (container cm2-postgres on 127.0.0.1:5477)`
    )
    app.quit()
    return
  }
  // Backfill repo name/owner for projects added before remotes were read.
  for (const p of await db.projects()) {
    if (p.owner) continue
    const r = await remoteInfo(p.path).catch(() => null)
    if (r) await db.insertProject({ ...p, name: r.name, owner: r.owner, avatarUrl: avatarFor(r), spaceId: null })
  }
  await loadUsage()
  onUsage((usage) => emit({ type: 'usage', usage }))
  await startBrowserBridge(emit)
  await startExternalMcp({ emit, script: MCP_SCRIPT }).catch((e) => console.error('[mcp] external server:', e.message))
  startLicense()
  startUpdater((update) => emit({ type: 'update', update }))
  onLicense((status) => emit({ type: 'license', status }))
  buildMenu()
  handlers()
  moreHandlers()
  createWindow()
  watchDatabase()
  setPlanApprover((id) => approvePlan(id))
  // A run ended or the agent asks something: desktop notification and the old code-maxxer sound,
  // while you're not looking at the app (each can be turned off in Settings).
  orch.setAlertHandler(async (a) => {
    log('info', 'alert', a.kind, a.workspaceId, win?.isFocused() ? 'window focused: skipped' : 'notify', Notification.isSupported() ? '' : 'notifications not supported')
    if (win?.isFocused()) return
    const ws = await db.workspace(a.workspaceId)
    if (!ws) return
    const p = await db.project(ws.projectId)
    if ((await db.getSetting<boolean>('notify:sound')) !== false) emit({ type: 'notify-sound' })
    if ((await db.getSetting<boolean>('notify:desktop')) === false || !Notification.isSupported()) return
    const where = `${p?.name ?? ''} · ${ws.branch}`
    const it = (await db.getSetting<string>('language:ui')) === 'it'
    const word = a.kind === 'question' ? (it ? 'Domanda' : 'Question') : a.kind === 'error' ? (it ? 'Run interrotta' : 'Run stopped') : it ? 'Run finita' : 'Run finished'
    const title = `${word} · ${where}`
    const n = new Notification({ title, body: a.text || ' ', silent: true })
    n.on('failed', (_e, err) => log('error', 'notification failed', err))
    n.on('click', () => {
      if (win?.isMinimized()) win.restore()
      win?.show()
      win?.focus()
      emit({ type: 'open-workspace', workspaceId: ws.id })
    })
    n.show()
  })
  void startExchange(emit, MCP_SCRIPT).catch((e) => console.error('[exchange]', e.message))
  startScheduler(emit, MCP_SCRIPT)
  // Each project's folder on its default branch follows GitHub by itself
  startMainSync(emit)
  setChangesEmitter(emit)
  // Agents a previous run of the app left behind (a forced quit, a dev restart): they would write next to the new ones
  await killOrphanAgents().catch((e) => console.warn('[orphans]', e.message))
  void orch.resumeCutRuns(emit, MCP_SCRIPT).catch((e) => console.warn('[resume]', e.message))
  automations.startAutomations({ emit, mcpScript: MCP_SCRIPT, createWorkspace: newWorkspace })
  security.startSecuritySchedule()
  startGithubSync(() => {})
  startUsageRefresh(() => orch.anyRunning())
  app.on('activate', () => BrowserWindow.getAllWindows().length === 0 && createWindow())
})

let dbStopped = false
app.on('will-quit', (e) => {
  stopAllDevServers()
  terminal.closeAllTerminals()
  shutdownDictation()
  // The installed app's own Postgres shuts down cleanly before the app goes
  if (app.isPackaged && !dbStopped) {
    e.preventDefault()
    dbStopped = true
    void pool.end().catch(() => {}).finally(() => void stopLocalDb().finally(() => app.quit()))
  }
})

// Closing the window quits the app (Mac included): nothing keeps running in the Dock.
app.on('window-all-closed', () => app.quit())
