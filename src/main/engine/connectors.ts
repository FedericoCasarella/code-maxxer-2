import { createServer, type Server } from 'node:http'
import { randomUUID } from 'node:crypto'
import { shell } from 'electron'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js'
import { SSEClientTransport } from '@modelcontextprotocol/sdk/client/sse.js'
import { auth, type OAuthClientProvider } from '@modelcontextprotocol/sdk/client/auth.js'
import type { OAuthClientInformationMixed, OAuthClientMetadata, OAuthTokens } from '@modelcontextprotocol/sdk/shared/auth.js'
import type { Connector, ConnectorAuth, ConnectorTest, ConnectorTool } from '@shared/connectors'
import { db, pool } from '../db'
import { decrypt, encrypt } from '../recon/secrets'

/*
 * Connectors: remote MCP servers the user adds (Flowspace, Linear, their own) for every agent to use, like Claude's
 * connectors. Each one is a URL with no auth, a token, or an OAuth sign-in (the same client flow as Higgsfield's).
 * Secrets are kept encrypted. A test lists the server's tools; each tool can be switched off. Every run gets the
 * enabled connectors in its MCP config, with a Bearer header when they need one.
 */

export const CONNECTORS_SCHEMA = `
create table if not exists connectors (
  id text primary key, name text not null, slug text not null unique, url text not null,
  auth text not null default 'none', token text, enabled boolean not null default true,
  tools jsonb not null default '[]', disabled_tools text[] not null default '{}',
  tested_at timestamptz, created_at timestamptz not null default now()
);
alter table connectors add column if not exists transport text not null default 'http';
`

/** The name as the agents see it in tool names (mcp__<slug>__<tool>) */
const slugOf = (name: string) =>
  name.normalize('NFKD').replace(/[^\w\s-]/g, '').trim().toLowerCase().replace(/[\s-]+/g, '_').replace(/^_+|_+$/g, '').slice(0, 40) || 'connector'

const oauthKey = (id: string) => `connector:${id}:oauth`
type Stored = { client?: OAuthClientInformationMixed; tokens?: string; verifier?: string; savedAt?: number }
const loadAuth = async (id: string) => (await db.getSetting<Stored>(oauthKey(id))) ?? {}
const storeAuth = async (id: string, patch: Partial<Stored>) => db.setSetting(oauthKey(id), { ...(await loadAuth(id)), ...patch })

const toConnector = async (r: any): Promise<Connector> => ({
  id: r.id,
  name: r.name,
  slug: r.slug,
  url: r.url,
  auth: r.auth,
  enabled: r.enabled,
  hasToken: !!r.token,
  signedIn: r.auth === 'oauth' ? !!(await loadAuth(r.id)).tokens : false,
  tools: r.tools ?? [],
  disabledTools: r.disabled_tools ?? [],
  testedAt: r.tested_at ? new Date(r.tested_at).getTime() : null
})

export async function list(): Promise<Connector[]> {
  const r = await pool.query('select * from connectors order by created_at')
  return Promise.all(r.rows.map(toConnector))
}

async function row(id: string) {
  const r = (await pool.query('select * from connectors where id=$1', [id])).rows[0]
  if (!r) throw new Error('Connector not found')
  return r
}

/** Adds or changes one; a token passed as "" keeps the stored one, null removes it */
export async function save(d: { id?: string; name: string; url: string; auth: ConnectorAuth; token?: string | null }): Promise<Connector> {
  const name = String(d.name ?? '').trim()
  const url = String(d.url ?? '').trim()
  if (!name) throw new Error('Give the connector a name')
  if (!/^https?:\/\/\S+$/i.test(url)) throw new Error('The URL must start with https://')
  const auth: ConnectorAuth = d.auth === 'token' || d.auth === 'oauth' ? d.auth : 'none'
  const token = d.token == null ? null : d.token === '' ? undefined : encrypt(d.token)
  if (d.id) {
    const cur = await row(d.id)
    await pool.query('update connectors set name=$2, url=$3, auth=$4, token=$5 where id=$1', [
      d.id, name, url, auth, auth !== 'token' ? null : token === undefined ? cur.token : token
    ])
    // A new address or another way in: the old sign-in no longer applies
    if (cur.url !== url || auth !== 'oauth') await db.setSetting(oauthKey(d.id), {})
    return toConnector(await row(d.id))
  }
  let slug = slugOf(name)
  const taken = new Set((await pool.query('select slug from connectors')).rows.map((x: any) => x.slug))
  for (let i = 2; taken.has(slug) || slug === 'cm2'; i++) slug = `${slugOf(name)}_${i}`
  const id = 'cn_' + randomUUID().slice(0, 8)
  await pool.query('insert into connectors(id, name, slug, url, auth, token) values($1,$2,$3,$4,$5,$6)', [id, name, slug, url, auth, auth === 'token' ? token ?? null : null])
  return toConnector(await row(id))
}

export async function remove(id: string): Promise<void> {
  await pool.query('delete from connectors where id=$1', [id])
  await db.setSetting(oauthKey(id), {})
}

export async function setEnabled(id: string, enabled: boolean): Promise<void> {
  await pool.query('update connectors set enabled=$2 where id=$1', [id, enabled])
}

export async function setTool(id: string, tool: string, enabled: boolean): Promise<void> {
  await pool.query(
    enabled
      ? 'update connectors set disabled_tools=array_remove(disabled_tools, $2) where id=$1'
      : 'update connectors set disabled_tools=array_append(array_remove(disabled_tools, $2), $2) where id=$1',
    [id, tool]
  )
}

/* ---------- OAuth ---------- */

function provider(id: string, redirect?: string, open?: (u: URL) => void): OAuthClientProvider {
  return {
    get redirectUrl() {
      return redirect
    },
    get clientMetadata(): OAuthClientMetadata {
      return {
        client_name: 'code-maxxer',
        redirect_uris: redirect ? [redirect] : [],
        grant_types: ['authorization_code', 'refresh_token'],
        response_types: ['code'],
        token_endpoint_auth_method: 'none'
      }
    },
    clientInformation: async () => (await loadAuth(id)).client,
    saveClientInformation: async (client) => void (await storeAuth(id, { client })),
    tokens: async () => {
      const t = decrypt((await loadAuth(id)).tokens)
      return t ? (JSON.parse(t) as OAuthTokens) : undefined
    },
    saveTokens: async (tokens) => void (await storeAuth(id, { tokens: encrypt(JSON.stringify(tokens)), savedAt: Date.now() })),
    redirectToAuthorization: (url) => open?.(url),
    saveCodeVerifier: async (verifier) => void (await storeAuth(id, { verifier })),
    codeVerifier: async () => (await loadAuth(id)).verifier ?? '',
    invalidateCredentials: async (scope) => {
      if (scope === 'all') await db.setSetting(oauthKey(id), {})
      else if (scope === 'tokens') await storeAuth(id, { tokens: undefined })
      else if (scope === 'client') await storeAuth(id, { client: undefined })
    }
  }
}

let pending: Server | null = null

/** Signs in to the connector's server in the browser; resolves once the tokens are saved */
export async function signIn(id: string): Promise<void> {
  const c = await row(id)
  pending?.close()
  let done!: (code: string) => void
  let fail!: (e: Error) => void
  const got = new Promise<string>((res, rej) => ((done = res), (fail = rej)))
  const server = createServer((req, res) => {
    const u = new URL(req.url ?? '/', 'http://127.0.0.1')
    if (u.pathname !== '/callback') return void res.writeHead(404).end()
    const code = u.searchParams.get('code')
    res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' })
    res.end(`<!doctype html><meta charset="utf-8"><title>code-maxxer</title><body style="font:15px system-ui;padding:40px">${code ? 'Connected. You can close this tab.' : 'The sign-in did not finish. Try again from code-maxxer.'}</body>`)
    if (code) done(code)
    else fail(new Error(u.searchParams.get('error_description') ?? u.searchParams.get('error') ?? 'Sign-in cancelled'))
  })
  pending = server
  await new Promise<void>((res) => server.listen(0, '127.0.0.1', () => res()))
  const redirect = `http://127.0.0.1:${(server.address() as { port: number }).port}/callback`
  const timer = setTimeout(() => fail(new Error('The sign-in timed out')), 5 * 60_000)
  try {
    await storeAuth(id, { client: undefined, verifier: undefined })
    const p = provider(id, redirect, (url) => void shell.openExternal(url.toString()))
    if ((await auth(p, { serverUrl: c.url })) === 'REDIRECT') await auth(p, { serverUrl: c.url, authorizationCode: await got })
  } finally {
    clearTimeout(timer)
    server.close()
    if (pending === server) pending = null
  }
}

export async function signOut(id: string): Promise<void> {
  await db.setSetting(oauthKey(id), {})
}

/** A valid OAuth access token, refreshed when it expired (null: not signed in, or the refresh was refused) */
async function accessToken(id: string, url: string): Promise<string | null> {
  const s = await loadAuth(id)
  const raw = decrypt(s.tokens)
  if (!raw) return null
  const tokens = JSON.parse(raw) as OAuthTokens
  const expired = tokens.expires_in && s.savedAt ? Date.now() > s.savedAt + (tokens.expires_in - 60) * 1000 : false
  if (!expired) return tokens.access_token
  try {
    if ((await auth(provider(id), { serverUrl: url })) !== 'AUTHORIZED') return null
    const fresh = decrypt((await loadAuth(id)).tokens)
    return fresh ? (JSON.parse(fresh) as OAuthTokens).access_token : null
  } catch {
    return null
  }
}

/** The headers a connector needs (none, its token, or the OAuth access token) */
async function headers(r: any): Promise<Record<string, string>> {
  if (r.auth === 'token') {
    const t = decrypt(r.token)
    return t ? { Authorization: /^bearer\s/i.test(t) ? t : `Bearer ${t}` } : {}
  }
  if (r.auth === 'oauth') {
    const t = await accessToken(r.id, r.url)
    return t ? { Authorization: `Bearer ${t}` } : {}
  }
  return {}
}

/* ---------- Test: connect and list the tools ---------- */

export async function test(id: string): Promise<ConnectorTest> {
  const r = await row(id)
  if (r.auth === 'oauth' && !(await loadAuth(id)).tokens) return { ok: false, error: 'Sign in first', tools: [] }
  const h = await headers(r)
  const url = new URL(r.url)
  const attempt = async (kind: 'http' | 'sse') => {
    const client = new Client({ name: 'code-maxxer', version: '1.0.0' })
    const transport =
      kind === 'http'
        ? new StreamableHTTPClientTransport(url, { requestInit: { headers: h } })
        : new SSEClientTransport(url, { requestInit: { headers: h }, eventSourceInit: { fetch: (u, init) => fetch(u, { ...init, headers: { ...(init?.headers as any), ...h } }) } })
    await client.connect(transport)
    try {
      const out: ConnectorTool[] = []
      let cursor: string | undefined
      do {
        const page = await client.listTools(cursor ? { cursor } : undefined)
        for (const t of page.tools) out.push({ name: t.name, title: t.annotations?.title ?? t.title ?? null, description: t.description ?? '' })
        cursor = page.nextCursor
      } while (cursor)
      return out
    } finally {
      await client.close().catch(() => {})
    }
  }
  try {
    let tools: ConnectorTool[]
    let kind: 'http' | 'sse' = 'http'
    try {
      tools = await attempt('http')
    } catch (e) {
      // Older servers speak SSE only
      try {
        tools = await attempt('sse')
        kind = 'sse'
      } catch {
        throw e
      }
    }
    await pool.query('update connectors set tools=$2, tested_at=now(), transport=$3 where id=$1', [id, JSON.stringify(tools), kind])
    return { ok: true, error: null, tools }
  } catch (e) {
    const msg = String((e as Error)?.message ?? e)
    return { ok: false, error: /401|unauthori[sz]ed/i.test(msg) ? (r.auth === 'none' ? 'The server asks for a sign-in: choose Token or OAuth' : 'The server refused the credentials') : msg.slice(0, 300), tools: [] }
  }
}

/* ---------- For a run ---------- */

/** The enabled connectors as MCP servers for the agent, the tools it may use and the ones switched off */
export async function forRun(): Promise<{ servers: Record<string, { type: 'http' | 'sse'; url: string; headers?: Record<string, string> }>; allowed: string[]; disallowed: string[]; prompt: string }> {
  const rows = (await pool.query('select * from connectors where enabled order by created_at')).rows
  const servers: Record<string, { type: 'http' | 'sse'; url: string; headers?: Record<string, string> }> = {}
  const allowed: string[] = []
  const disallowed: string[] = []
  const names: string[] = []
  for (const r of rows) {
    // An OAuth connector not signed in (or whose refresh failed) is left out rather than failing the run
    if (r.auth === 'oauth' && !(await loadAuth(r.id)).tokens) continue
    const h = await headers(r)
    if (r.auth !== 'none' && !h.Authorization) continue
    servers[r.slug] = { type: r.transport === 'sse' ? 'sse' : 'http', url: r.url, ...(Object.keys(h).length ? { headers: h } : {}) }
    allowed.push(`mcp__${r.slug}`)
    for (const tool of r.disabled_tools ?? []) disallowed.push(`mcp__${r.slug}__${tool}`)
    names.push(`${r.name} (mcp__${r.slug}__*)`)
  }
  const prompt = names.length
    ? `CONNECTORS the user added: ${names.join(', ')}. When the user names one of them (or what it holds: their tasks, projects, invoices…), use its tools to read and act there.`
    : ''
  return { servers, allowed, disallowed, prompt }
}
