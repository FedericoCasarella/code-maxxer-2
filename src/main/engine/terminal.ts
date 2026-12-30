/**
 * The terminal tabs: shells per branch (tab "main" first, more opened by the user or by an agent for a server that keeps
 * running), in its folder, shared by the user and the agents.
 * zsh gets a small integration (its own ZDOTDIR that loads the user's files first) that marks each command's start and
 * end with invisible escape sequences: the agent's command runs only when the shell is idle, and it gets back exactly
 * that command's output and exit code. The user sees everything the agent types and prints.
 */
import { mkdirSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { app } from 'electron'
import type { IPty } from 'node-pty'
import type { EngineEvent } from '@shared/types'
import { bypassOf, bypassText } from '@shared/mainGuard'
import { shellEnv } from './bins'

type Emit = (e: EngineEvent) => void
type Session = { /** The command running now was typed by an agent */ agent?: boolean; pty: IPty; out: string; total: number; busy: boolean; cwd: string; waiters: ((code: number) => void)[]; wsId: string; tab: string }

export const MAIN_TAB = 'main'
const sessions = new Map<string, Session>()
const keyOf = (wsId: string, tab: string) => `${wsId}\u0000${tab || MAIN_TAB}`
/** The branch's tabs, in the order they were opened */
export const terminalTabs = (wsId: string) => [...sessions.values()].filter((s) => s.wsId === wsId).map((s) => s.tab)
const tabsChanged = (wsId: string) => emit?.({ type: 'terminal-tabs', workspaceId: wsId, tabs: terminalTabs(wsId) })
const KEEP = 200_000
// OSC 6973 (unknown to terminals, so not drawn): "start" before a command runs, "done;<exit code>" when the prompt is back
const MARK = /\x1b\]6973;(start|done;(-?\d+))\x07/g
let emit: Emit | null = null
export const setTerminalWiring = (e: Emit) => {
  emit = e
}

/** A ZDOTDIR whose files load the user's own and then add the two marks. */
function zdotdir(): string {
  const dir = join(app.getPath('userData'), 'terminal-zsh')
  mkdirSync(dir, { recursive: true })
  const home = homedir()
  const load = (f: string) => `[ -f "${home}/${f}" ] && ZDOTDIR="${home}" source "${home}/${f}"\n`
  writeFileSync(join(dir, '.zshenv'), load('.zshenv'))
  writeFileSync(join(dir, '.zprofile'), load('.zprofile'))
  writeFileSync(join(dir, '.zlogin'), load('.zlogin'))
  writeFileSync(
    join(dir, '.zshrc'),
    load('.zshrc') +
      `ZDOTDIR="${home}"\n` +
      "__cm2_preexec() { printf '\\e]6973;start\\a' }\n" +
      "__cm2_precmd() { printf '\\e]6973;done;%s\\a' \"$?\" }\n" +
      'autoload -Uz add-zsh-hook\nadd-zsh-hook preexec __cm2_preexec\nadd-zsh-hook precmd __cm2_precmd\n' +
      '[ -n "$CM2_BRIDGE_URL" ] && export PATH="$HOME/.code-maxxer-2/agent-bin:$PATH"\n'
  )
  return dir
}

/** The command running in this tab is an agent's (the user types in the same tabs) */
export const agentInTab = (wsId: string, tab: string) => sessions.get(keyOf(wsId, tab))?.agent ?? false

/** Extra environment of a branch's shells (the project's secrets), set by the app */
let extraEnv: (wsId: string, tab: string) => Promise<Record<string, string>> = async () => ({})
export const setTerminalEnv = (f: typeof extraEnv) => {
  extraEnv = f
}

function start(wsId: string, tab: string, cwd: string, cols: number, rows: number, extra: Record<string, string> = {}): Session {
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const pty: typeof import('node-pty') = require('node-pty')
  const shell = process.env.SHELL || '/bin/zsh'
  const zsh = /zsh$/.test(shell)
  const env = { ...shellEnv(), ...extra, TERM: 'xterm-256color', COLORTERM: 'truecolor', ...(zsh ? { ZDOTDIR: zdotdir() } : {}) } as Record<string, string>
  const p = pty.spawn(shell, ['-il'], { name: 'xterm-256color', cols, rows, cwd, env })
  const s: Session = { pty: p, out: '', total: 0, busy: !zsh, cwd, waiters: [], wsId, tab }
  const key = keyOf(wsId, tab)
  p.onData((d) => {
    for (const m of d.matchAll(MARK)) {
      if (m[1] === 'start') s.busy = true
      else {
        s.busy = false
        s.agent = false
        s.waiters.splice(0).forEach((w) => w(Number(m[2])))
      }
    }
    s.out = (s.out + d).slice(-KEEP)
    s.total += d.length
    emit?.({ type: 'terminal-data', workspaceId: wsId, tab, data: d })
  })
  p.onExit(() => {
    if (sessions.get(key) !== s) return
    sessions.delete(key)
    s.waiters.splice(0).forEach((w) => w(-1))
    emit?.({ type: 'terminal-exit', workspaceId: wsId, tab })
    tabsChanged(wsId)
  })
  sessions.set(key, s)
  tabsChanged(wsId)
  return s
}

/** The branch's terminal, started if needed: what it printed so far, to draw again, led by the size it was printed for (CSI 8 t). */
export async function openTerminal(wsId: string, tab: string, cwd: string, cols: number, rows: number): Promise<string> {
  const extra = sessions.has(keyOf(wsId, tab)) ? {} : await extraEnv(wsId, tab || MAIN_TAB)
  // Looked up again after the wait: two opens at once start one shell
  const s = sessions.get(keyOf(wsId, tab)) ?? start(wsId, tab || MAIN_TAB, cwd, cols, rows, extra)
  return `\x1b[8;${s.pty.rows};${s.pty.cols}t${s.out}`
}
/** A new tab for the user: the next free number */
export async function newTerminalTab(wsId: string, cwd: string): Promise<string> {
  const next = () => {
    const taken = new Set(terminalTabs(wsId))
    let n = 2
    while (taken.has(String(n))) n++
    return String(n)
  }
  let n = next()
  let extra = await extraEnv(wsId, n)
  // Taken while it waited: the env names its tab
  while (n !== next()) extra = await extraEnv(wsId, (n = next()))
  start(wsId, n, cwd, 120, 30, extra)
  return n
}
export const writeTerminal = (wsId: string, tab: string, data: string) => sessions.get(keyOf(wsId, tab))?.pty.write(data)
export function resizeTerminal(wsId: string, tab: string, cols: number, rows: number) {
  try {
    if (cols > 0 && rows > 0) sessions.get(keyOf(wsId, tab))?.pty.resize(cols, rows)
  } catch { /* exited */ }
}
export function closeTerminal(wsId: string, tab: string) {
  const key = keyOf(wsId, tab)
  const s = sessions.get(key)
  sessions.delete(key)
  try {
    s?.pty.kill()
  } catch { /* gone */ }
  if (s) tabsChanged(wsId)
}
export const closeAllTerminals = () => [...sessions.values()].forEach((s) => closeTerminal(s.wsId, s.tab))

// Escapes, carriage returns and the marks out, for the agent
const plain = (s: string) =>
  s
    .replace(MARK, '')
    .replace(/\x1b\][^\x07]*\x07/g, '')
    .replace(/\x1b\[[0-?]*[ -/]*[@-~]/g, '')
    .replace(/\x1b[()][0-9A-B]/g, '')
    .replace(/\r+\n/g, '\n')
    .replace(/[^\n]*\r(?!\n)/g, '')

/** The last lines of a terminal tab of the branch, as plain text. */
export function readTerminal(wsId: string, tab: string, lines = 80): string | null {
  const s = sessions.get(keyOf(wsId, tab))
  if (!s) return null
  return plain(s.out).split('\n').slice(-Math.max(1, Math.min(500, lines))).join('\n')
}

/**
 * Runs a command in the branch's terminal, where the user sees it, and returns its output and exit code.
 * Only when the shell is idle: a running program (a dev server, an editor) is never typed into.
 */
export async function runInTerminal(wsId: string, tabIn: string, cwd: string, command: string, timeoutMs: number): Promise<{ text: string; error?: boolean }> {
  const around = bypassOf(command)
  if (around) return { text: bypassText(around), error: true }
  // pkill / killall match the whole command line of every process: the agent's own has this branch's folder in it,
  // so "pkill -f <folder>.*vite" stopped the agent itself (and the run showed as stopped)
  if (/(^|[\s;&|(])(pkill|killall)(\s|$)/.test(command))
    return {
      text:
        'Not run: pkill and killall match whole command lines, and yours (the agent\'s) holds this branch\'s folder, so they can stop you mid-run. ' +
        'Stop a server by its port instead: lsof -ti tcp:PORT -sTCP:LISTEN | xargs kill (or kill a PID you checked with ps first).',
      error: true
    }
  // No tab named: the first idle one, else a new one – a server running in "main" never blocks the agent
  let tab = tabIn.trim()
  if (!tab) tab = [MAIN_TAB, ...terminalTabs(wsId)].find((t) => !sessions.get(keyOf(wsId, t))?.busy) ?? ''
  // A tab opened here for this command only: closed again once the command is over (servers keep theirs)
  const opened = !tab || !sessions.has(keyOf(wsId, tab))
  if (!tab) tab = await newTerminalTab(wsId, cwd)
  const extra = sessions.has(keyOf(wsId, tab)) ? {} : await extraEnv(wsId, tab)
  const s = sessions.get(keyOf(wsId, tab)) ?? start(wsId, tab, cwd, 120, 30, extra)
  // A new shell: wait for its first prompt
  if (!s.out.includes('\x1b]6973;done')) await new Promise<void>((res) => {
    const t = setTimeout(res, 8000)
    s.waiters.push(() => (clearTimeout(t), res()))
  })
  if (s.busy) return { text: `Terminal tab "${tab}" is busy: something is running there (a server, an editor, a command of the user). Read it with terminal_read, or run this in another tab (leave tab empty, or name a new one).`, error: true }
  const from = s.total
  const done = new Promise<number>((res) => s.waiters.push(res))
  s.agent = true
  s.pty.write(`${command.replace(/\r?\n/g, ' ')}\r`)
  const code = await Promise.race([done, new Promise<null>((res) => setTimeout(() => res(null), timeoutMs))])
  // What it printed: between the start mark (after the echoed command line) and the done mark (before the prompt)
  const raw = s.total > from ? s.out.slice(-Math.min(s.out.length, s.total - from)) : ''
  const begin = raw.indexOf('\x1b]6973;start\x07')
  const end = raw.lastIndexOf('\x1b]6973;done')
  const body = plain(raw.slice(begin >= 0 ? begin : 0, end > begin ? end : undefined)).trim()
  if (code === null) return { text: `[tab "${tab}"] Still running after ${Math.round(timeoutMs / 1000)}s (it keeps running there; read it later with terminal_read tab "${tab}"):\n${body.slice(-20_000)}` }
  if (opened && tab !== MAIN_TAB) closeTerminal(wsId, tab)
  return { text: `[tab "${tab}"] exit ${code}${opened && tab !== MAIN_TAB ? ' (tab closed)' : ''}\n${body.slice(-30_000) || '(no output)'}`, error: code !== 0 }
}
