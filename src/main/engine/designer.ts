import { randomUUID } from 'node:crypto'
import { execFile } from 'node:child_process'
import { copyFileSync, existsSync, mkdirSync, readFileSync, readdirSync, statSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { basename, extname, isAbsolute, join } from 'node:path'
import type { EngineEvent, SendOptions, Workspace } from '@shared/types'
import type { DesignArtifact, DesignBoard, DesignEvent, DesignEventKind, DesignFeature, DesignKind, DesignStatus, ImageGenState, ImageProvider } from '@shared/designer'
import { db, pool } from '../db'
import { decrypt, encrypt } from '../recon/secrets'
import { readManifest } from './design'
import { currentBranch } from './git'
import { listModels } from './models'
import { bin, shellEnv } from './bins'
import * as higgsfield from './higgsfieldAuth'

/*
 * Design mode: a feature is designed with an agent on a board of screenshots (references found online, previews from an
 * image generation provider), the agent writes it up as an artifact, then "Develop feature" builds it on a branch of its
 * own in Work mode. The designer's chat is a branch too, kept out of the sidebar.
 */

export const DESIGNER_SCHEMA = `
create table if not exists design_features (
  id text primary key, project_id text not null references projects(id) on delete cascade,
  name text not null, emoji text not null default '', kind text not null default 'feature', status text not null default 'dev',
  workspace_id text, dev_workspace_id text, provider text not null default 'higgsfield', artifact jsonb,
  created_at timestamptz not null default now()
);
create table if not exists design_stacks (
  id text primary key, feature_id text not null references design_features(id) on delete cascade,
  title text not null default '', x double precision not null default 0, y double precision not null default 0,
  created_at timestamptz not null default now()
);
create table if not exists design_shots (
  id text primary key, feature_id text not null references design_features(id) on delete cascade,
  stack_id text not null references design_stacks(id) on delete cascade,
  title text not null default '', description text not null default '', path text not null,
  source text not null default 'generated', url text, created_at timestamptz not null default now()
);
create table if not exists design_links (
  id text primary key, feature_id text not null references design_features(id) on delete cascade,
  from_stack text not null references design_stacks(id) on delete cascade, to_stack text not null references design_stacks(id) on delete cascade,
  label text not null default ''
);
alter table design_features add column if not exists branch_workspace_id text;
alter table design_stacks add column if not exists note text not null default '';
alter table design_stacks add column if not exists moved boolean not null default false;
-- Branches with a Design feature on them are fuchsia (also those made before)
update workspaces set color='#d946ef' where color is null and id in (select branch_workspace_id from design_features where branch_workspace_id is not null);
create table if not exists design_events (
  id text primary key, feature_id text not null references design_features(id) on delete cascade,
  kind text not null, title text not null, created_at timestamptz not null default now()
);
`

type Wiring = {
  emit: (e: EngineEvent) => void
  send: (o: SendOptions) => void
  newWorkspace: (projectId: string, name: string) => Promise<Workspace>
  /** Stops it, removes its worktree and its row */
  removeWorkspace: (wsId: string) => Promise<void>
}
let wiring: Wiring | null = null
export const setDesignerWiring = (w: Wiring) => void (wiring = w)
const changed = (featureId: string) => wiring?.emit({ type: 'designer', featureId })

const IMAGE_KEY = 'designer:imagegen'
type Stored = { gpt?: { via?: 'cli' | 'api'; key?: string; model?: string } }
const FUCHSIA = '#d946ef'
const home = (featureId: string) => join(homedir(), '.code-maxxer-2', 'design', featureId)
const ms = (d: Date | string) => new Date(d).getTime()
/** The feature's name with its emoji in front (an icon of the set or an uploaded image stays out of the text) */
const label = (f: { emoji: string; name: string }) => (f.emoji && !/^(icon|img):/.test(f.emoji) ? `${f.emoji} ${f.name}` : f.name)

const toFeature = (r: any): DesignFeature => ({
  id: r.id, projectId: r.project_id, name: r.name, emoji: r.emoji, kind: r.kind, status: r.status, createdAt: ms(r.created_at),
  workspaceId: r.workspace_id, branchWorkspaceId: r.branch_workspace_id ?? null, devWorkspaceId: r.dev_workspace_id, provider: r.provider, artifact: r.artifact ?? null, branch: null
})

/** The branch really checked out in the feature's folder (git), not the one remembered when it was made */
async function withBranch(f: DesignFeature): Promise<DesignFeature> {
  const ws = (f.devWorkspaceId && (await db.workspace(f.devWorkspaceId))) || (f.branchWorkspaceId && (await db.workspace(f.branchWorkspaceId))) || null
  if (!ws) return f
  return { ...f, branch: (await currentBranch(ws.worktreePath).catch(() => '')) || ws.branch }
}

async function feature(id: string): Promise<DesignFeature> {
  const r = (await pool.query('select * from design_features where id=$1', [id])).rows[0]
  if (!r) throw new Error('Feature not found')
  return toFeature(r)
}
/** The designer's chat on a feature's branch: its own row (its own messages), same branch and folder, out of the sidebar */
async function designerChat(branch: Workspace): Promise<Workspace> {
  const ws = await db.insertWorkspace({
    id: randomUUID(), projectId: branch.projectId, name: `Designer · ${branch.name}`, branch: branch.branch, worktreePath: branch.worktreePath, status: 'idle', sessionId: null
  })
  const hidden = await db.setWorkspaceLook(ws.id, { hidden: true })
  // The app learns of it like of any branch, or its prompt finds no chat to write in
  wiring?.emit({ type: 'workspace', workspace: hidden })
  return hidden
}

/**
 * Features made before the chats were split: their designer talked in the branch's own chat. That chat becomes the
 * designer's (hidden, messages kept) and the branch gets a fresh Work chat.
 */
export async function splitDesignerChats(): Promise<void> {
  for (const r of (await pool.query('select * from design_features where branch_workspace_id is null and workspace_id is not null')).rows) {
    const old = await db.workspace(r.workspace_id)
    if (!old) continue
    const branch = await db.insertWorkspace({
      id: randomUUID(), projectId: old.projectId, name: old.name, branch: old.branch, worktreePath: old.worktreePath, status: 'idle', sessionId: null
    })
    await db.setWorkspaceLook(branch.id, { color: FUCHSIA })
    await db.setWorkspaceLook(old.id, { hidden: true })
    await pool.query('update design_features set branch_workspace_id=$2 where id=$1', [r.id, branch.id])
  }
}

const featureOfWorkspace = async (wsId: string) => {
  const r = (await pool.query('select * from design_features where workspace_id=$1', [wsId])).rows[0]
  return r ? toFeature(r) : null
}

async function event(featureId: string, kind: DesignEventKind, title: string) {
  await pool.query('insert into design_events(id, feature_id, kind, title) values($1,$2,$3,$4)', [randomUUID(), featureId, kind, title])
}

/* ---------- Features ---------- */

export async function list(projectId?: string | null): Promise<DesignFeature[]> {
  const r = await pool.query('select * from design_features where ($1::text is null or project_id=$1) order by created_at desc', [projectId ?? null])
  return Promise.all(r.rows.map((x) => withBranch(toFeature(x))))
}

export async function create(d: { projectId: string; name: string; emoji: string; kind: DesignKind; status: DesignStatus }): Promise<DesignFeature> {
  if (!wiring) throw new Error('Design mode is not ready')
  const id = 'df_' + randomUUID().slice(0, 8)
  const provider: ImageProvider = (await imageGen()).higgsfield.ready || !(await imageGen()).gpt.ready ? 'higgsfield' : 'gpt'
  await pool.query('insert into design_features(id, project_id, name, emoji, kind, status, provider) values($1,$2,$3,$4,$5,$6,$7)', [
    id, d.projectId, d.name.trim(), d.emoji, d.kind, d.status, provider
  ])
  // The feature's branch, in the sidebar like any other (its Work chat), and the designer's own chat on the same branch:
  // a second, hidden chat, so the designer's messages stay in Design mode
  const created = await wiring.newWorkspace(d.projectId, `Design ${d.name.trim()}`)
  // A branch with a Design feature on it is fuchsia in the sidebar
  const branch = await db.setWorkspaceLook(created.id, { color: FUCHSIA })
  wiring.emit({ type: 'workspace', workspace: branch })
  const ws = await designerChat(branch)
  await pool.query('update design_features set branch_workspace_id=$2 where id=$1', [id, branch.id])
  await pool.query('update design_features set workspace_id=$2 where id=$1', [id, ws.id])
  await event(id, 'created', 'Feature created')
  changed(id)
  return feature(id)
}

export async function update(id: string, patch: Partial<Pick<DesignFeature, 'name' | 'emoji' | 'kind' | 'status' | 'provider'>>): Promise<DesignFeature> {
  const f = await feature(id)
  const n = { ...f, ...patch }
  await pool.query('update design_features set name=$2, emoji=$3, kind=$4, status=$5, provider=$6 where id=$1', [id, n.name, n.emoji, n.kind, n.status, n.provider])
  changed(id)
  return feature(id)
}

/** Deletes the feature; its branches go only when the user says so (a kept designer chat shows in the sidebar from then on). */
export async function remove(id: string, opts: { designerBranch?: boolean; devBranch?: boolean } = {}): Promise<void> {
  const f = await feature(id).catch(() => null)
  // The designer's chat always goes; its branch only when asked
  if (f?.workspaceId) await db.deleteWorkspace(f.workspaceId).catch(() => {})
  if (f?.branchWorkspaceId && opts.designerBranch) await wiring?.removeWorkspace(f.branchWorkspaceId).catch(() => {})
  if (f?.devWorkspaceId && opts.devBranch) await wiring?.removeWorkspace(f.devWorkspaceId).catch(() => {})
  await pool.query('delete from design_features where id=$1', [id])
  changed(id)
}

export async function board(id: string): Promise<DesignBoard> {
  const [s, sh, l] = await Promise.all([
    pool.query('select * from design_stacks where feature_id=$1 order by created_at', [id]),
    pool.query('select * from design_shots where feature_id=$1 order by created_at', [id]),
    pool.query('select * from design_links where feature_id=$1', [id])
  ])
  return {
    stacks: s.rows.map((r) => ({ id: r.id, title: r.title, note: r.note ?? '', x: r.x, y: r.y, moved: !!r.moved, at: ms(r.created_at) })),
    shots: sh.rows.map((r) => ({ id: r.id, stackId: r.stack_id, title: r.title, description: r.description, path: r.path, source: r.source, url: r.url, at: ms(r.created_at) })),
    links: l.rows.map((r) => ({ id: r.id, from: r.from_stack, to: r.to_stack, label: r.label }))
  }
}

export async function moveStack(stackId: string, x: number, y: number): Promise<void> {
  await pool.query('update design_stacks set x=$2, y=$3, moved=true where id=$1', [stackId, x, y])
}

export async function updateShot(shotId: string, patch: { title?: string; description?: string }): Promise<void> {
  await pool.query('update design_shots set title=coalesce($2, title), description=coalesce($3, description) where id=$1', [shotId, patch.title ?? null, patch.description ?? null])
}

export async function timeline(id: string): Promise<DesignEvent[]> {
  const r = await pool.query('select * from design_events where feature_id=$1 order by created_at', [id])
  return r.rows.map((x) => ({ id: x.id, kind: x.kind, title: x.title, at: ms(x.created_at) }))
}

/* ---------- Image generation settings ---------- */

export async function imageGen(): Promise<ImageGenState> {
  const s = (await db.getSetting<Stored>(IMAGE_KEY)) ?? {}
  const via = s.gpt?.via ?? 'cli'
  // The Codex CLI, signed in: it generates images with the user's ChatGPT plan
  const cli = existsSync(join(homedir(), '.codex', 'auth.json')) && existsSync(bin('codex'))
  // Connected only with a token that still works: an expired sign-in that can't refresh asks to sign in again
  const hf = !!(await higgsfield.accessToken())
  return {
    higgsfield: { connected: hf, ready: hf },
    gpt: { via, hasKey: !!s.gpt?.key, cli, model: s.gpt?.model || 'gpt-image-1', ready: via === 'cli' ? cli : !!s.gpt?.key }
  }
}

export async function saveImageGen(p: { gpt?: { via?: 'cli' | 'api'; key?: string; model?: string } }): Promise<ImageGenState> {
  const s = (await db.getSetting<Stored>(IMAGE_KEY)) ?? {}
  const keep = (next: string | undefined, prev: string | undefined) => (next === undefined ? prev : next === '' ? undefined : encrypt(next))
  await db.setSetting(IMAGE_KEY, { gpt: { via: p.gpt?.via ?? s.gpt?.via, key: keep(p.gpt?.key, s.gpt?.key), model: p.gpt?.model ?? s.gpt?.model } } satisfies Stored)
  return imageGen()
}

/** Higgsfield: sign in with OAuth in the browser, or sign out */
export async function higgsfieldConnect(): Promise<ImageGenState> {
  await higgsfield.connect()
  return imageGen()
}
export async function higgsfieldDisconnect(): Promise<ImageGenState> {
  await higgsfield.disconnect()
  return imageGen()
}

/** The designer branch's extra MCP server: Higgsfield, when it is the feature's provider and signed in. */
export async function designerMcp(wsId: string): Promise<Record<string, { type: 'http'; url: string; headers?: Record<string, string> }>> {
  const f = await featureOfWorkspace(wsId)
  if (!f || f.provider !== 'higgsfield') return {}
  const token = await higgsfield.accessToken()
  return token ? { higgsfield: { type: 'http', url: higgsfield.HIGGSFIELD_MCP, headers: { Authorization: `Bearer ${token}` } } } : {}
}

/* ---------- The designer agent ---------- */

/** The role of the designer branch's agent: only in that branch's chat. */
export async function designerProtocol(wsId: string, worktree: string): Promise<string> {
  const f = await featureOfWorkspace(wsId)
  if (!f) return ''
  const ds = readManifest(worktree)
  const hfOff = f.provider === 'higgsfield' && !(await higgsfield.accessToken())
  const gen =
    hfOff
      ? 'Previews: the provider is Higgsfield but its sign-in expired, so its tools are not available: do NOT generate previews any other way (never mcp__cm2__design_generate), tell the user to sign in to Higgsfield again in Settings → Image generation.'
      : f.provider === 'higgsfield'
      ? 'Previews: generate them with the Higgsfield MCP tools (mcp__higgsfield__*, image models such as GPT Image 2 or Nano Banana), then put each result on the board with mcp__cm2__design_board_add (url).'
      : 'Previews: generate them with mcp__cm2__design_generate (it calls GPT image generation and puts the images on the board).'
  return (
    `DESIGN MODE — you are the designer agent of the feature "${label(f)}" (${f.kind}). You design it, you do NOT write the app's code here: never edit files of the repo. ` +
    'Work in steps. (1) MOODBOARD: from what the user wants, make sure you know: the goal (what the user must be able to do with it), side effects on the rest of the app, synergies with existing features, ' +
    'visual references (e.g. Apple style, a product they like), and the previews needed (desktop, tablet, mobile, responsive). Read the codebase to learn what exists. Ask what is missing with mcp__cm2__ask_user, a few questions at a time. ' +
    'Also propose expansions and security aspects the user did not mention, from what was described. ' +
    `(2) DESIGN SYSTEM: ${ds ? `this project has one (${ds.library}, manifest .code-maxxer/design-system.json): read it with mcp__cm2__design_read and design within it.` : 'this project has none yet: define one in the artifact (palette, type, radii, components) from what the user asked, so Work mode can create it.'} ` +
    '(3) REFERENCES: look for designers, products and sites to take inspiration from. Search well before saying something is not there: ' +
    'try the name alone in quotes, then with each place they could be (instagram, youtube, dribbble, behance, linkedin, their site), in the user\'s language too; ' +
    'WebSearch alone can miss people (it searches from the US): if it gives nothing relevant, open https://www.google.com/search?q=<query> with the browser tools (mcp__cm2__browser_navigate) and read the results, then open their profiles and work. ' +
    'Only after all that, ask the user for a link. For each reference you keep, take a screenshot (mcp__cm2__browser_screenshot with save_to a .png under /tmp) ' +
    'and put it on the board with mcp__cm2__design_board_add (path, title, a description of what to take from it, stack "References", source "reference", url). ' +
    `(4) PREVIEWS: 2–3 screenshots of the feature. ${gen} Put them in stacks named after the screen or the step (e.g. "Empty state", "Editing"); when a later iteration follows from an earlier pile, connect them with mcp__cm2__design_link. ` +
    'Every pile gets a note, like a designer writing on a real board: one short sentence on what it shows or why it matters, in the user\'s language (mcp__cm2__design_stack_note); update it when the pile changes. ' +
    'IF IMAGE GENERATION FAILS OR IS NOT AVAILABLE: stop there and tell the user, with the error in plain words and what to fix (sign in, connect the provider, pick another one in Settings → Image generation). ' +
    'NEVER replace generated previews with something else: no HTML mockups, no screenshots of pages you build, no drawings. Wait for the user. ' +
    '(5) ARTIFACT: write the feature up with mcp__cm2__design_artifact: a summary and sections (Goal, User flow, Screens, States and edge cases, Security, Design system, Out of scope) and the ids of the shots that define it. ' +
    'Work mode builds the feature from this artifact alone, so make it complete and precise. Update it whenever the user asks for changes. ' +
    'Answer the user in their language, short.'
  )
}

/** Puts an image on the board: from a file the agent saved, or a URL (a generated image, a reference). */
async function addShot(f: DesignFeature, a: { path?: string; url?: string; title?: string; description?: string; stack?: string; source?: string }, worktree: string) {
  const id = 'ds_' + randomUUID().slice(0, 8)
  mkdirSync(home(f.id), { recursive: true })
  let file: string
  if (a.path) {
    const src = isAbsolute(a.path) ? a.path : join(worktree, a.path)
    if (!existsSync(src) || statSync(src).size > 15 * 1024 * 1024) throw new Error(`No image at ${a.path}`)
    file = join(home(f.id), id + (extname(src) || '.png'))
    copyFileSync(src, file)
  } else if (a.url) {
    const res = await fetch(a.url)
    if (!res.ok) throw new Error(`Could not download ${a.url}: HTTP ${res.status}`)
    const type = res.headers.get('content-type') ?? ''
    const ext = type.includes('jpeg') ? '.jpg' : type.includes('webp') ? '.webp' : type.includes('gif') ? '.gif' : extname(new URL(a.url).pathname) || '.png'
    file = join(home(f.id), id + ext)
    writeFileSync(file, Buffer.from(await res.arrayBuffer()))
  } else throw new Error('Pass path or url')
  const stackId = await stackNamed(f.id, a.stack?.trim() || 'Previews')
  const source = a.source === 'reference' ? 'reference' : a.source === 'upload' ? 'upload' : 'generated'
  await pool.query('insert into design_shots(id, feature_id, stack_id, title, description, path, source, url) values($1,$2,$3,$4,$5,$6,$7,$8)', [
    id, f.id, stackId, a.title ?? basename(file), a.description ?? '', file, source, source === 'reference' ? a.url ?? null : null
  ])
  return id
}

/** The pile with this title, made (next to the others) if it isn't there yet. */
async function stackNamed(featureId: string, title: string): Promise<string> {
  const have = (await pool.query('select id from design_stacks where feature_id=$1 and lower(title)=lower($2)', [featureId, title])).rows[0]
  if (have) return have.id
  const n = Number((await pool.query('select count(*) from design_stacks where feature_id=$1', [featureId])).rows[0].count)
  const id = 'dk_' + randomUUID().slice(0, 8)
  await pool.query('insert into design_stacks(id, feature_id, title, x, y) values($1,$2,$3,$4,$5)', [id, featureId, title, 80 + (n % 3) * 380, 80 + Math.floor(n / 3) * 360])
  return id
}

/**
 * A model the signed-in Codex account can use (its own catalog, models_cache.json): the default in the user's config may
 * not be one (e.g. a model only an API key reaches), and then every run fails before it starts.
 */
function codexModel(): string[] {
  try {
    const d = JSON.parse(readFileSync(join(homedir(), '.codex', 'models_cache.json'), 'utf8'))
    const list: any[] = Array.isArray(d) ? d : Array.isArray(d?.models) ? d.models : []
    const pick = list.find((m) => m?.visibility === 'list' && (m.slug || m.id))
    return pick ? ['-m', String(pick.slug || pick.id)] : []
  } catch {
    return []
  }
}

/**
 * GPT image generation through the Codex CLI (the user's ChatGPT sign-in, its image_generation tool): it runs in an
 * empty folder and saves the images there.
 */
async function generateCodex(f: DesignFeature, prompt: string, count: number, stack: string, worktree: string): Promise<string[]> {
  const dir = join(home(f.id), `codex-${Date.now()}`)
  mkdirSync(dir, { recursive: true })
  const n = Math.min(3, Math.max(1, count))
  await new Promise<void>((done, fail) => {
    const child = execFile(
      bin('codex'),
      ['exec', '--skip-git-repo-check', '--sandbox', 'workspace-write', '-C', dir, ...codexModel(),
        `Generate ${n} image${n > 1 ? 's' : ''} with your image generation tool, landscape 16:10, from this brief:\n\n${prompt}\n\nSave each one in the current folder as a PNG (preview-1.png, preview-2.png, …). Reply only with the file names.`],
      { env: shellEnv(), timeout: 5 * 60_000, maxBuffer: 8 * 1024 * 1024 },
      (err, _out, errOut) => (err ? fail(new Error(String(errOut || err.message).trim().split('\n').pop())) : done())
    )
    // codex exec also reads stdin when it is a pipe: without an end it waits for ever
    child.stdin?.end()
  })
  // Only real images: Codex without its image tool may write an SVG or text under a .png name
  const real = (f: string) => {
    const h = readFileSync(join(dir, f)).subarray(0, 12)
    return (h[0] === 0x89 && h[1] === 0x50) || (h[0] === 0xff && h[1] === 0xd8) || h.subarray(8, 12).toString() === 'WEBP'
  }
  const files = readdirSync(dir).filter((x) => /\.(png|jpe?g|webp)$/i.test(x) && real(x)).sort()
  if (!files.length) throw new Error('Codex did not generate any image: its image generation tool is not available with this account. Use an API key or Higgsfield (Settings → Image generation).')
  const ids: string[] = []
  for (const [i, x] of files.entries()) ids.push(await addShot(f, { path: join(dir, x), stack, source: 'generated', title: `${stack} ${i + 1}` }, worktree))
  return ids
}

/** GPT image generation for the designer's previews: the Codex CLI, or the OpenAI Images API with a key. */
async function generateGpt(f: DesignFeature, prompt: string, count: number, stack: string, worktree: string): Promise<string[]> {
  const s = (await db.getSetting<Stored>(IMAGE_KEY)) ?? {}
  if ((s.gpt?.via ?? 'cli') === 'cli') return generateCodex(f, prompt, count, stack, worktree)
  const key = decrypt(s.gpt?.key)
  if (!key) throw new Error('GPT image generation is not set up (Settings → Image generation)')
  const res = await fetch('https://api.openai.com/v1/images/generations', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${key}` },
    body: JSON.stringify({ model: s.gpt?.model || 'gpt-image-1', prompt, n: Math.min(3, Math.max(1, count)), size: '1536x1024' })
  })
  const body: any = await res.json().catch(() => ({}))
  if (!res.ok) throw new Error(body?.error?.message ?? `HTTP ${res.status}`)
  const ids: string[] = []
  for (const [i, img] of (body.data ?? []).entries()) {
    const tmp = join(homedir(), '.code-maxxer-2', 'design', f.id, `gen-${Date.now()}-${i}.png`)
    mkdirSync(home(f.id), { recursive: true })
    if (img.b64_json) writeFileSync(tmp, Buffer.from(img.b64_json, 'base64'))
    ids.push(await addShot(f, img.b64_json ? { path: tmp, stack, source: 'generated', title: `${stack} ${i + 1}` } : { url: img.url, stack, source: 'generated', title: `${stack} ${i + 1}` }, worktree))
  }
  return ids
}

/** The designer's tools on the cm2 MCP server (registered as app actions in index.ts). */
export const designerActions = {
  async design_board_add(wsId: string, a: any, worktree: string) {
    const f = await featureOfWorkspace(wsId)
    if (!f) return { text: 'This chat is not a Design mode feature', error: true }
    const first = a.source === 'reference' && !(await pool.query("select 1 from design_shots where feature_id=$1 and source='reference'", [f.id])).rowCount
    const id = await addShot(f, a, worktree)
    if (first) await event(f.id, 'references', 'References found')
    changed(f.id)
    return { text: `On the board: shot ${id}` }
  },
  async design_generate(wsId: string, a: any, worktree: string) {
    const f = await featureOfWorkspace(wsId)
    if (!f) return { text: 'This chat is not a Design mode feature', error: true }
    if (f.provider !== 'gpt')
      return { text: 'This feature generates with Higgsfield, not GPT: use the mcp__higgsfield__* tools. If they are not available, its sign-in expired: tell the user to sign in to Higgsfield again in Settings → Image generation.', error: true }
    const ids = await generateGpt(f, String(a.prompt ?? ''), Number(a.count ?? 2), String(a.stack ?? 'Previews'), worktree)
    await event(f.id, 'generated', 'Previews generated')
    changed(f.id)
    return { text: `Generated and on the board: ${ids.join(', ')}` }
  },
  async design_stack_note(wsId: string, a: any) {
    const f = await featureOfWorkspace(wsId)
    if (!f) return { text: 'This chat is not a Design mode feature', error: true }
    const stack = await stackNamed(f.id, String(a.stack))
    await pool.query('update design_stacks set note=$2 where id=$1', [stack, String(a.note ?? '').slice(0, 240)])
    changed(f.id)
    return { text: 'Note written on the pile' }
  },
  async design_link(wsId: string, a: any) {
    const f = await featureOfWorkspace(wsId)
    if (!f) return { text: 'This chat is not a Design mode feature', error: true }
    const from = await stackNamed(f.id, String(a.from_stack))
    const to = await stackNamed(f.id, String(a.to_stack))
    await pool.query('insert into design_links(id, feature_id, from_stack, to_stack, label) values($1,$2,$3,$4,$5)', ['dl_' + randomUUID().slice(0, 8), f.id, from, to, String(a.label ?? '')])
    changed(f.id)
    return { text: 'Linked' }
  },
  async design_artifact(wsId: string, a: any) {
    const f = await featureOfWorkspace(wsId)
    if (!f) return { text: 'This chat is not a Design mode feature', error: true }
    const art: DesignArtifact = {
      summary: String(a.summary ?? ''),
      sections: Array.isArray(a.sections) ? a.sections.map((s: any) => ({ title: String(s.title ?? ''), text: String(s.text ?? '') })) : [],
      shots: Array.isArray(a.shots) ? a.shots.map(String) : [],
      updatedAt: Date.now()
    }
    await pool.query('update design_features set artifact=$2 where id=$1', [f.id, art])
    await event(f.id, f.artifact ? 'request' : 'artifact', f.artifact ? 'Artifact updated on request' : 'Artifact written')
    changed(f.id)
    return { text: 'Artifact saved: the user sees it in the Artifact tab and can develop the feature from it' }
  }
}

/* ---------- Develop feature ---------- */

export async function develop(id: string): Promise<string> {
  if (!wiring) throw new Error('Design mode is not ready')
  const f = await feature(id)
  if (!f.artifact) throw new Error('The designer has not written the artifact yet')
  if (f.devWorkspaceId && (await db.workspace(f.devWorkspaceId))) return f.devWorkspaceId
  const ws = await wiring.newWorkspace(f.projectId, f.name)
  wiring.emit({ type: 'workspace', workspace: await db.setWorkspaceLook(ws.id, { color: FUCHSIA }) })
  await pool.query('update design_features set dev_workspace_id=$2 where id=$1', [id, ws.id])
  const b = await board(id)
  const shots = f.artifact.shots.map((sid) => b.shots.find((s) => s.id === sid)).filter((s): s is NonNullable<typeof s> => !!s)
  const text = [
    `Build this feature, designed in Design mode: [${label(f)}](cm2://design/${f.id})`,
    '',
    f.artifact.summary,
    '',
    ...f.artifact.sections.flatMap((s) => [`## ${s.title}`, s.text, '']),
    shots.length ? `The attached screenshots show it (${shots.map((s) => s.title).join(', ')}). Match them.` : ''
  ].join('\n')
  const o = (await db.getSetting<any>('opts:last')) ?? {}
  wiring.send({
    workspaceId: ws.id,
    text,
    model: o.model ?? (await listModels(false))[0]?.id ?? 'claude-opus-5-5',
    effort: o.effort ?? 'medium',
    fullAccess: o.fullAccess ?? true,
    mode: { kind: 'sentient' },
    attachments: shots.map((s) => ({ path: s.path, name: basename(s.path), kind: 'image' as const, size: existsSync(s.path) ? statSync(s.path).size : 0 }))
  })
  await event(id, 'work', 'Moved to Work mode')
  changed(id)
  return ws.id
}
