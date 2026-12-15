/** Connectors: remote MCP servers the user adds for every agent to use (Flowspace, Linear, their own). */

export type ConnectorAuth = 'none' | 'token' | 'oauth'

export type ConnectorTool = { name: string; title: string | null; description: string }

export type Connector = {
  id: string
  name: string
  /** How the agents see it: tools are mcp__<slug>__<tool> */
  slug: string
  url: string
  auth: ConnectorAuth
  enabled: boolean
  /** A token is stored (never sent back) */
  hasToken: boolean
  /** OAuth: signed in */
  signedIn: boolean
  /** The tools found by the last test */
  tools: ConnectorTool[]
  disabledTools: string[]
  testedAt: number | null
}

export type ConnectorTest = { ok: boolean; error: string | null; tools: ConnectorTool[] }

export type ConnectorsApi = {
  list(): Promise<Connector[]>
  /** token: "" keeps the stored one, null removes it */
  save(d: { id?: string; name: string; url: string; auth: ConnectorAuth; token?: string | null }): Promise<Connector>
  remove(id: string): Promise<void>
  setEnabled(id: string, enabled: boolean): Promise<void>
  setTool(id: string, tool: string, enabled: boolean): Promise<void>
  /** Connects and lists the tools */
  test(id: string): Promise<ConnectorTest>
  /** OAuth sign-in in the browser */
  signIn(id: string): Promise<void>
  signOut(id: string): Promise<void>
}
