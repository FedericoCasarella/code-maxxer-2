/** Design mode: features designed with an agent on a board of screenshots, then built in Work mode. */

export type DesignKind = 'feature' | 'fix' | 'implementation' | 'other'
export type DesignStatus = 'dev' | 'beta' | 'testing' | 'shipped'
export type ImageProvider = 'higgsfield' | 'gpt'

export type DesignFeature = {
  id: string
  projectId: string
  name: string
  emoji: string
  kind: DesignKind
  status: DesignStatus
  createdAt: number
  /** The designer agent's chat (a branch of its own, hidden from the sidebar) */
  workspaceId: string | null
  /** The feature's branch as it shows in the sidebar (its own Work chat, not the designer's) */
  branchWorkspaceId: string | null
  /** The branch the feature is built on, once "Develop feature" ran */
  devWorkspaceId: string | null
  provider: ImageProvider
  artifact: DesignArtifact | null
  /** The git branch checked out right now in its folder: the build branch's once developed, else the designer chat's */
  branch: string | null
}

/** What the designer agent hands to Work mode: the feature in words, and the screenshots that show it. */
export type DesignArtifact = {
  summary: string
  sections: { title: string; text: string }[]
  /** Shot ids, in order */
  shots: string[]
  updatedAt: number
}

/** One screenshot on the board: generated, a reference found online, or one the user added. */
export type DesignShot = {
  id: string
  stackId: string
  title: string
  description: string
  /** The image file on disk (~/.code-maxxer-2/design/<feature>/<shot>.png) */
  path: string
  source: 'generated' | 'reference' | 'upload'
  /** Where a reference comes from */
  url: string | null
  at: number
}

/** A pile of screenshots on the board, at its place. */
export type DesignStack = { id: string; title: string; /** One sentence the designer wrote on the pile, shown handwritten */ note: string; x: number; y: number; /** Placed by the user (else the board lays it out) */ moved?: boolean; at: number }

/** A logical step from one pile to another, drawn as an arrow. */
export type DesignLink = { id: string; from: string; to: string; label: string }

export type DesignBoard = { stacks: DesignStack[]; shots: DesignShot[]; links: DesignLink[] }

export type DesignEventKind = 'created' | 'references' | 'generated' | 'artifact' | 'request' | 'work' | 'review'
export type DesignEvent = { id: string; kind: DesignEventKind; title: string; at: number }

/** Image generation providers (Settings → Image generation). Secrets never leave the main process. */
export type ImageGenState = {
  /** Signed in to Higgsfield's MCP server with OAuth */
  higgsfield: { connected: boolean; ready: boolean }
  /** via cli: the Codex CLI with the user's ChatGPT sign-in · api: the OpenAI Images API with a key */
  gpt: { via: 'cli' | 'api'; hasKey: boolean; cli: boolean; model: string; ready: boolean }
}

export type DesignerApi = {
  list(projectId?: string | null): Promise<DesignFeature[]>
  create(d: { projectId: string; name: string; emoji: string; kind: DesignKind; status: DesignStatus }): Promise<DesignFeature>
  update(id: string, patch: Partial<Pick<DesignFeature, 'name' | 'emoji' | 'kind' | 'status' | 'provider'>>): Promise<DesignFeature>
  /** Its branches (the designer's chat, the one it was built on) are deleted only when asked */
  remove(id: string, opts?: { designerBranch?: boolean; devBranch?: boolean }): Promise<void>
  board(id: string): Promise<DesignBoard>
  moveStack(stackId: string, x: number, y: number): Promise<void>
  updateShot(shotId: string, patch: { title?: string; description?: string }): Promise<void>
  timeline(id: string): Promise<DesignEvent[]>
  /** "Develop feature": a branch for it, the prompt built from the artifact, a sentient run. Returns the branch id. */
  develop(id: string): Promise<string>
  imageGen(): Promise<ImageGenState>
  /** Empty string removes a secret, undefined keeps it */
  saveImageGen(p: { gpt?: { via?: 'cli' | 'api'; key?: string; model?: string } }): Promise<ImageGenState>
  /** Opens Higgsfield's OAuth sign-in in the browser; resolves once connected */
  higgsfieldConnect(): Promise<ImageGenState>
  higgsfieldDisconnect(): Promise<ImageGenState>
}
