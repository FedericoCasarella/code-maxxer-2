import { createServer, type Server } from 'node:http'
import { shell } from 'electron'
import { auth, type OAuthClientProvider } from '@modelcontextprotocol/sdk/client/auth.js'
import type { OAuthClientInformationMixed, OAuthClientMetadata, OAuthTokens } from '@modelcontextprotocol/sdk/shared/auth.js'
import { db } from '../db'
import { decrypt, encrypt } from '../recon/secrets'

/*
 * Higgsfield's MCP server, signed in with OAuth like any MCP client: the browser opens Higgsfield's sign-in, the
 * answer comes back to a one-off local page, and the tokens are kept encrypted. Design mode's designer gets the access
 * token as a Bearer header on its MCP config; it is refreshed when it expires.
 */

export const HIGGSFIELD_MCP = 'https://mcp.higgsfield.ai/mcp'
const KEY = 'designer:higgsfield:oauth'
type Stored = { client?: OAuthClientInformationMixed; tokens?: string; verifier?: string; savedAt?: number }

const load = async () => (await db.getSetting<Stored>(KEY)) ?? {}
const store = async (patch: Partial<Stored>) => db.setSetting(KEY, { ...(await load()), ...patch })

/** The OAuth client this app is to Higgsfield; redirectUrl is the local page of the sign-in in progress (none when refreshing). */
function provider(redirect?: string, open?: (u: URL) => void): OAuthClientProvider {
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
    clientInformation: async () => (await load()).client,
    saveClientInformation: async (client) => void (await store({ client })),
    tokens: async () => {
      const t = decrypt((await load()).tokens)
      return t ? (JSON.parse(t) as OAuthTokens) : undefined
    },
    saveTokens: async (tokens) => void (await store({ tokens: encrypt(JSON.stringify(tokens)), savedAt: Date.now() })),
    redirectToAuthorization: (url) => open?.(url),
    saveCodeVerifier: async (verifier) => void (await store({ verifier })),
    codeVerifier: async () => (await load()).verifier ?? '',
    invalidateCredentials: async (scope) => {
      if (scope === 'all') await db.setSetting(KEY, {})
      else if (scope === 'tokens') await store({ tokens: undefined })
      else if (scope === 'client') await store({ client: undefined })
    }
  }
}

let pending: Server | null = null

/** Signs in to Higgsfield in the browser; resolves once the tokens are saved. */
export async function connect(): Promise<void> {
  pending?.close()
  let done!: (code: string) => void
  let fail!: (e: Error) => void
  const got = new Promise<string>((res, rej) => ((done = res), (fail = rej)))
  const server = createServer((req, res) => {
    const u = new URL(req.url ?? '/', 'http://127.0.0.1')
    if (u.pathname !== '/callback') return void res.writeHead(404).end()
    const code = u.searchParams.get('code')
    res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' })
    res.end(`<!doctype html><meta charset="utf-8"><title>code-maxxer</title><body style="font:15px system-ui;padding:40px">${code ? 'Higgsfield is connected. You can close this tab.' : 'The sign-in did not finish. Try again from code-maxxer.'}</body>`)
    if (code) done(code)
    else fail(new Error(u.searchParams.get('error_description') ?? u.searchParams.get('error') ?? 'Sign-in cancelled'))
  })
  pending = server
  await new Promise<void>((res) => server.listen(0, '127.0.0.1', () => res()))
  const port = (server.address() as { port: number }).port
  const redirect = `http://127.0.0.1:${port}/callback`
  const timer = setTimeout(() => fail(new Error('The Higgsfield sign-in timed out')), 5 * 60_000)
  try {
    // A new local page each time: the client registers again with its address
    await store({ client: undefined, verifier: undefined })
    const p = provider(redirect, (url) => void shell.openExternal(url.toString()))
    if ((await auth(p, { serverUrl: HIGGSFIELD_MCP })) === 'REDIRECT') await auth(p, { serverUrl: HIGGSFIELD_MCP, authorizationCode: await got })
  } finally {
    clearTimeout(timer)
    server.close()
    if (pending === server) pending = null
  }
}

export async function disconnect(): Promise<void> {
  await db.setSetting(KEY, {})
}

export async function connected(): Promise<boolean> {
  return !!(await load()).tokens
}

/** A valid access token, refreshed when it expired (null: not signed in, or the refresh was refused). */
export async function accessToken(): Promise<string | null> {
  const s = await load()
  const raw = decrypt(s.tokens)
  if (!raw) return null
  const tokens = JSON.parse(raw) as OAuthTokens
  const expired = tokens.expires_in && s.savedAt ? Date.now() > s.savedAt + (tokens.expires_in - 60) * 1000 : false
  if (!expired) return tokens.access_token
  try {
    // No redirect URL: auth() refreshes with the refresh token, or says a new sign-in is needed
    if ((await auth(provider(), { serverUrl: HIGGSFIELD_MCP })) !== 'AUTHORIZED') return null
    const fresh = decrypt((await load()).tokens)
    return fresh ? (JSON.parse(fresh) as OAuthTokens).access_token : null
  } catch {
    return null
  }
}
