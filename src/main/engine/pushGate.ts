import { execFile } from 'node:child_process'
import { chmodSync, mkdirSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { randomUUID } from 'node:crypto'
import { ghIntent } from '@shared/mainGuard'
import type { EngineEvent, PushDecision, PushRequest } from '@shared/types'
import { db } from '../db'
import { registerAppAction } from './browser'
import { bin, shellEnv } from './bins'

/*
 * main moves only with the user's click: a push to it, a merge, a commit or a reset on it, a PR merged into it. Each asks
 * on its own, whatever was allowed before in the chat ("always" and Plan mode's own pushes never cover main).
 * Every other git push an agent makes asks the user first too. A pre-push hook, put in front of every agent's git through
 * GIT_CONFIG_* (core.hooksPath), calls the app over the bridge and waits; the chat shows the request as a
 * Permission Request (once, for an hour, always). The repo's own pre-push hook still runs before it.
 * The known ways around (git push --no-verify, core.hooksPath …) are refused before they run: see shared/mainGuard.
 */

const ROOT = join(homedir(), '.code-maxxer-2')
const HOOKS = join(ROOT, 'git-hooks')
/** First in the agents' PATH: gh goes through the app before a merge */
const BIN = join(ROOT, 'agent-bin')
/** zsh start files for the agents' shells: the user's own, then BIN back in front (their profile puts Homebrew first) */
const ZSH = join(ROOT, 'agent-zsh')

// The repo's own hook with the same name still runs (ours replaced its folder through core.hooksPath)
const HEAD = `#!/bin/sh
name=$(basename "$0")
common=$(git rev-parse --git-common-dir 2>/dev/null)
own=$(git config --file "$common/config" --get core.hooksPath 2>/dev/null || git config --global --get core.hooksPath 2>/dev/null)
[ -z "$own" ] && own="$common/hooks"
case "$own" in "~/"*) own="$HOME/\${own#??}" ;; /*) ;; .git/hooks|*/.git/hooks) ;; *) own="$(git rev-parse --show-toplevel 2>/dev/null)/$own" ;; esac
`
const ASK = `esc() { printf '%s' "$1" | sed 's/\\\\/\\\\\\\\/g; s/"/\\\\"/g' | tr '\\n' ';'; }
ask() {
  out=$(curl -s --max-time 1900 -H "x-cm2-token: $CM2_BRIDGE_TOKEN" -H 'content-type: application/json' -d "{\\"ws\\":\\"$CM2_WORKSPACE_ID\\",\\"action\\":\\"$1\\",\\"args\\":{$2,\\"tab\\":\\"$(esc "$CM2_TAB")\\",\\"cwd\\":\\"$(esc "$(pwd)")\\"}}" "$CM2_BRIDGE_URL/app")
  case "$out" in '{"text":"allow"}') return 0 ;; esac
  return 1
}
`
const PRE_PUSH = `${HEAD}refs=$(cat)
if [ -x "$own/pre-push" ]; then printf '%s\\n' "$refs" | "$own/pre-push" "$@" || exit $?; fi
[ -z "$CM2_BRIDGE_URL" ] && exit 0
${ASK}ask push_request "\\"remote\\":\\"$(esc "$1")\\",\\"url\\":\\"$(esc "$2")\\",\\"refs\\":\\"$(esc "$refs")\\"" && exit 0
echo "code-maxxer: push not allowed by the user. Do not retry and do not use --no-verify; tell the user." >&2
exit 1
`
// Every way a local branch moves ends here (merge, fast-forward, commit, reset, branch -f, update-ref, fetch into it),
// before it does; --no-verify doesn't skip it. Only main (master, the repo's default branch) asks the app, and only for
// something that isn't on the remote's main already: a pull never asks.
const REF_TX = `${HEAD}refs=$(cat)
if [ -x "$own/reference-transaction" ]; then printf '%s\\n' "$refs" | "$own/reference-transaction" "$@" || exit $?; fi
[ "$1" = prepared ] || exit 0
[ -z "$CM2_BRIDGE_URL" ] && exit 0
case "$refs" in *refs/heads/*) ;; *) exit 0 ;; esac
${ASK}def=$(git symbolic-ref --short -q refs/remotes/origin/HEAD); def=\${def#origin/}
while read -r old new ref; do
  case "$ref" in refs/heads/main|refs/heads/master|"refs/heads/$def") ;; *) continue ;; esac
  b=\${ref#refs/heads/}
  cur=$(git rev-parse -q --verify "$ref") || continue
  [ "$cur" = "$new" ] && continue
  git merge-base --is-ancestor "$cur" "$new" 2>/dev/null && git merge-base --is-ancestor "$new" "refs/remotes/origin/$b" 2>/dev/null && continue
  ask main_request "\\"branch\\":\\"$(esc "$b")\\",\\"old\\":\\"$cur\\",\\"new\\":\\"$(esc "$new")\\"" && continue
  echo "code-maxxer: $b was not changed: the user did not allow it. Do not retry and do not look for another way; leave the work on its branch and tell the user. If a merge was refused, its files may still be staged here: put them back with git merge --abort, or git reset --merge if there is no merge to abort." >&2
  exit 1
done <<CM2REFS
$refs
CM2REFS
exit 0
`
const CHAINED = [
  'applypatch-msg', 'pre-applypatch', 'post-applypatch', 'pre-commit', 'pre-merge-commit', 'prepare-commit-msg', 'commit-msg', 'post-commit',
  'pre-rebase', 'post-checkout', 'post-merge', 'post-rewrite', 'pre-auto-gc'
]
const ghShim = (real: string) => `#!/bin/sh
# code-maxxer: a pull request merged into main by an agent waits for the user's click in the chat.
${ASK}if [ -n "$CM2_BRIDGE_URL" ]; then
  case " $* " in *merge*|*" api "*|*" alias "*)
    a=$(for x in "$@"; do printf '%s' "$x" | base64 | tr -d '\\n'; printf ' '; done)
    if ! ask gh_request "\\"args\\":\\"$a\\""; then
      echo "code-maxxer: not allowed by the user (or not a plain gh pr merge). Do not retry and do not look for another way; tell the user." >&2
      exit 1
    fi ;;
  esac
fi
exec '${real.replace(/'/g, `'\\''`)}' "$@"
`

/** Writes the hooks, the gh wrapper and the shell files (on start): agents get them through gitEnv(). */
export function installPushHook() {
  const put = (dir: string, name: string, text: string) => {
    mkdirSync(dir, { recursive: true })
    writeFileSync(join(dir, name), text)
    chmodSync(join(dir, name), 0o755)
  }
  put(HOOKS, 'pre-push', PRE_PUSH)
  put(HOOKS, 'reference-transaction', REF_TX)
  for (const h of CHAINED) put(HOOKS, h, `${HEAD}[ -x "$own/$name" ] && exec "$own/$name" "$@"\nexit 0\n`)
  const gh = bin('gh')
  if (gh.startsWith('/')) put(BIN, 'gh', ghShim(gh))
  const home = homedir()
  for (const f of ['.zshenv', '.zprofile', '.zshrc', '.zlogin'])
    put(ZSH, f, `[ -f "${home}/${f}" ] && ZDOTDIR="${home}" source "${home}/${f}"\nexport PATH="${BIN}:$PATH" ZDOTDIR="${ZSH}"\n`)
}

/** What the hooks need to work and to reach the app, for any process that acts for an agent. */
export function gateEnv(env: NodeJS.ProcessEnv, wsId: string, bridge: { url: string; token: string }): Record<string, string> {
  const n = Number(env.GIT_CONFIG_COUNT) || 0
  return {
    GIT_CONFIG_COUNT: String(n + 1),
    [`GIT_CONFIG_KEY_${n}`]: 'core.hooksPath',
    [`GIT_CONFIG_VALUE_${n}`]: HOOKS,
    CM2_WORKSPACE_ID: wsId,
    CM2_BRIDGE_URL: bridge.url,
    CM2_BRIDGE_TOKEN: bridge.token,
    PATH: `${BIN}:${env.PATH ?? ''}`
  }
}
/** The env an agent's process gets. */
export const gitEnv = (env: NodeJS.ProcessEnv, wsId: string, bridge: { url: string; token: string }): NodeJS.ProcessEnv => ({
  ...env,
  ...gateEnv(env, wsId, bridge),
  ZDOTDIR: ZSH
})

/** Grants per chat: for a while, or always (until revoked or the app quits). */
const grants = new Map<string, { scope: 'timed' | 'always'; until?: number }>()
const pending = new Map<string, { ws: string; key: string; resolve: ((allow: boolean) => void)[]; timer: NodeJS.Timeout }>()
/** Allowed while the command that asked had already given up (the agent's shell has a time limit): good for that exact change, once more, briefly */
const passes = new Map<string, number>()
const requests = new Map<string, PushRequest>()

const git = (cwd: string, args: string[]) =>
  new Promise<string>((ok) => execFile(bin('git'), args, { cwd, env: shellEnv(), maxBuffer: 4 << 20 }, (_e, o) => ok(String(o ?? '').trim())))

const ZERO = /^0+$/

async function describe(ws: string, a: { remote?: string; url?: string; refs?: string; cwd?: string }): Promise<PushRequest> {
  const cwd = a.cwd || process.cwd()
  const lines = String(a.refs ?? '').split(';').map((l) => l.trim()).filter(Boolean)
  const refs = lines.map((l) => {
    const [localRef, localSha, remoteRef, remoteSha] = l.split(/\s+/)
    return { localRef, localSha, remoteRef, remoteSha }
  })
  const commits: PushRequest['commits'] = []
  let stat = ''
  for (const r of refs) {
    if (!r.localSha || ZERO.test(r.localSha)) continue
    // A new branch on the remote: what isn't on any remote branch yet.
    const range = r.remoteSha && !ZERO.test(r.remoteSha) ? [`${r.remoteSha}..${r.localSha}`] : [r.localSha, '--not', '--remotes']
    const log = await git(cwd, ['log', '--format=%h%x1f%s', '-n', '20', ...range])
    for (const l of log.split('\n').filter(Boolean)) {
      const [sha, subject] = l.split('\x1f')
      commits.push({ sha, subject })
    }
    // The diff against the remote's tip, or (a new branch) from just before its oldest new commit.
    const base = r.remoteSha && !ZERO.test(r.remoteSha) ? r.remoteSha : commits.length ? `${commits[commits.length - 1].sha}^` : ''
    if (base) stat = await git(cwd, ['diff', '--shortstat', base, r.localSha])
  }
  const names = refs.map((r) => r.remoteRef?.replace(/^refs\/heads\//, '') ?? '')
  const mains = await Promise.all(names.map((n) => isMain(cwd, n)))
  // Several branches at once: main is the one that matters
  const branch = names[Math.max(0, mains.indexOf(true))] ?? ''
  return {
    id: 'push_' + randomUUID().slice(0, 8),
    workspaceId: ws,
    remote: a.remote ?? '',
    url: String(a.url ?? '').replace(/\/\/[^@/]+@/, '//'),
    branch,
    main: mains.includes(true),
    deletes: refs.some((r) => r.localSha && ZERO.test(r.localSha)),
    commits,
    stat,
    at: Date.now(),
    status: 'pending'
  }
}

/** Branches whose pushes the user allowed up front (the plan's execution: the agent pushes and merges by itself) */
let preAllowed: (ws: string) => Promise<boolean> = async () => false
export const setPreAllowed = (f: (ws: string) => Promise<boolean>) => void (preAllowed = f)

export function registerPushGate(emit: (e: EngineEvent) => void) {
  registerAppAction('push_request', async (ws, a) => {
    if (!byAgent(ws, a)) return { text: 'allow' }
    const targets = String(a.refs ?? '').split(';').map((l) => l.trim().split(/\s+/)[2]?.replace(/^refs\/heads\//, '')).filter(Boolean)
    let main = false
    for (const b of targets) if (await isMain(String(a.cwd), b)) main = true
    if (!main && (await preAllowed(ws).catch(() => false))) return { text: 'allow' }
    const g = main ? undefined : grants.get(ws)
    if (g && (g.scope === 'always' || (g.until ?? 0) > Date.now())) return { text: 'allow' }
    if (g) grants.delete(ws)
    return { text: (await askUser(ws, `push:${a.refs}`, () => describe(ws, a), emit)) ? 'allow' : 'deny' }
  })
  // main is about to move in a local repository
  registerAppAction('main_request', async (ws, a) => {
    if (!byAgent(ws, a) || !(await ours(String(a.cwd)))) return { text: 'allow' }
    const cwd = String(a.cwd)
    const tree = /^[0-9a-f]{40,}$/.test(a.new) && !ZERO.test(a.new) ? await git(cwd, ['rev-parse', `${a.new}^{tree}`]) : a.new
    const key = ['main', await git(cwd, ['rev-parse', '--path-format=absolute', '--git-common-dir']), a.branch, a.old, tree].join(' ')
    return { text: (await askUser(ws, key, () => describeMove(ws, a), emit)) ? 'allow' : 'deny' }
  })
  // gh, about to run: only a merge into main asks
  registerAppAction('gh_request', async (ws, a) => {
    if (!byAgent(ws, a)) return { text: 'allow' }
    const args = String(a.args ?? '').split(' ').filter(Boolean).map((x) => Buffer.from(x, 'base64').toString('utf8'))
    const what = ghIntent(args)
    if (!what) return { text: 'allow' }
    if (what.kind === 'api') return { text: 'deny' }
    const cwd = String(a.cwd)
    const out = await new Promise<string>((ok) =>
      execFile(bin('gh'), ['pr', 'view', ...(what.selector ? [what.selector] : []), ...(what.repo ? ['--repo', what.repo] : []), '--json', 'baseRefName,headRefName,headRefOid,title,url,commits,additions,deletions'],
        { cwd, env: shellEnv(), timeout: 30_000, maxBuffer: 8 << 20 }, (_e, o) => ok(String(o ?? ''))))
    let pr: any = null
    try { pr = JSON.parse(out) } catch { /* asked anyway: which branch it goes into isn't known */ }
    if (pr && !(await isMain(cwd, pr.baseRefName))) return { text: 'allow' }
    const req = (): PushRequest => ({
      id: 'push_' + randomUUID().slice(0, 8), workspaceId: ws, kind: 'merge', main: true, from: pr?.headRefName ?? what.selector ?? '',
      remote: '', url: String(pr?.url ?? what.repo ?? '').replace(/\/pull\/\d+$/, ''), branch: pr?.baseRefName ?? 'main', deletes: false,
      commits: (pr?.commits ?? []).slice(-20).reverse().map((c: any) => ({ sha: String(c.oid).slice(0, 8), subject: String(c.messageHeadline) })),
      stat: pr?.title ?? '', at: Date.now(), status: 'pending'
    })
    return { text: (await askUser(ws, `pr:${pr?.url ?? args.join(' ')}:${pr?.headRefOid ?? ''}`, async () => req(), emit)) ? 'allow' : 'deny' }
  })
}

/** In a terminal tab the user types too: only the agent's own commands ask. */
let agentInTab: (ws: string, tab: string) => boolean = () => true
export const setAgentInTab = (f: typeof agentInTab) => void (agentInTab = f)
const byAgent = (ws: string, a: { tab?: string }) => !a.tab || agentInTab(ws, a.tab)

/** main, master and the repository's default branch */
async function isMain(cwd: string, branch: string): Promise<boolean> {
  if (branch === 'main' || branch === 'master') return true
  return (await git(cwd, ['symbolic-ref', '--short', '-q', 'refs/remotes/origin/HEAD'])).replace(/^origin\//, '') === branch
}
/** A project of the app, or any repository with a remote: a scratch one the agent made for a test isn't worth a question. */
async function ours(cwd: string): Promise<boolean> {
  if (await git(cwd, ['remote'])) return true
  const common = await git(cwd, ['rev-parse', '--path-format=absolute', '--git-common-dir'])
  const projects = await db.projects().catch(() => null)
  if (!projects || !common) return true
  for (const p of projects) if ((await git(p.path, ['rev-parse', '--path-format=absolute', '--git-common-dir'])) === common) return true
  return false
}

async function describeMove(ws: string, a: { branch: string; old: string; new: string; cwd: string }): Promise<PushRequest> {
  const cwd = a.cwd
  const gone = !/^[0-9a-f]{40,}$/.test(a.new) || ZERO.test(a.new)
  const log = gone ? '' : await git(cwd, ['log', '--format=%h%x1f%s', '--no-merges', '-n', '20', `${a.old}..${a.new}`])
  // The branch that comes in: the merged side of a merge commit, else the one main is moved to
  const tip = gone ? '' : (await git(cwd, ['rev-parse', '-q', '--verify', `${a.new}^2`])) || a.new
  const names = tip ? (await git(cwd, ['for-each-ref', '--format=%(refname:short)', '--points-at', tip, 'refs/heads', 'refs/remotes'])).split('\n').filter((n) => n && n !== a.branch) : []
  const url = (await git(cwd, ['remote', 'get-url', 'origin'])) || (await git(cwd, ['rev-parse', '--show-toplevel']))
  return {
    id: 'push_' + randomUUID().slice(0, 8), workspaceId: ws, kind: 'merge', main: true, from: names[0] ?? '',
    remote: '', url: url.replace(/\/\/[^@/]+@/, '//'), branch: a.branch, deletes: gone,
    commits: log.split('\n').filter(Boolean).map((l) => ({ sha: l.split('\x1f')[0], subject: l.split('\x1f')[1] })),
    stat: gone ? '' : await git(cwd, ['diff', '--shortstat', a.old, a.new]), at: Date.now(), status: 'pending'
  }
}

/** The card in the chat, and the wait for its answer. The same change asked again while the card waits joins it. */
async function askUser(ws: string, change: string, make: () => Promise<PushRequest>, emit: (e: EngineEvent) => void): Promise<boolean> {
  const key = `${ws} ${change}`
  if ((passes.get(key) ?? 0) > Date.now()) return passes.delete(key)
  const same = [...pending.values()].find((p) => p.key === key)
  if (same) return new Promise((ok) => same.resolve.push(ok))
  const req = await make()
  requests.set(req.id, req)
  return new Promise<boolean>((resolve) => {
    // Nobody answers in 30 minutes: it doesn't go.
    const timer = setTimeout(() => decide(req.id, { allow: false, scope: 'once' }, emit), 30 * 60_000)
    pending.set(req.id, { ws, key, resolve: [resolve], timer })
    emit({ type: 'push-request', request: req })
  })
}

export function decide(id: string, d: PushDecision, emit: (e: EngineEvent) => void) {
  const p = pending.get(id)
  const req = requests.get(id)
  if (!req) return
  if (p) {
    clearTimeout(p.timer)
    pending.delete(id)
    if (d.allow && d.scope !== 'once' && !req.main) grants.set(p.ws, { scope: d.scope, until: d.until })
    // What was asked is allowed for ten minutes: the command may have timed out while the card waited
    if (d.allow) passes.set(p.key, Date.now() + 10 * 60_000)
    p.resolve.forEach((ok) => ok(d.allow))
  }
  const next: PushRequest = { ...req, status: d.allow ? 'allowed' : 'denied', decision: d }
  requests.set(id, next)
  emit({ type: 'push-request', request: next })
}

/** Revoke: the chat's grant goes, so the next push asks again. */
export function revoke(id: string, emit: (e: EngineEvent) => void) {
  const req = requests.get(id)
  if (!req) return
  grants.delete(req.workspaceId)
  const next: PushRequest = { ...req, status: 'revoked' }
  requests.set(id, next)
  emit({ type: 'push-request', request: next })
}

/** The requests of a chat (this session), to show them again after a reload. */
export const pushRequests = (ws: string) => [...requests.values()].filter((r) => r.workspaceId === ws)
