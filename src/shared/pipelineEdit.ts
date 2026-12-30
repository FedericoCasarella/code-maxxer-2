import type { Agent, NodeRole, Pipeline, PipelineNode } from './types'

/*
 * Changes to a library pipeline that come from an AI: an agent in a chat (pipeline_edit, saved only after the user's
 * yes) and "AI Support" in the pipeline editor. Nothing here saves: it checks a proposal and says what it changes.
 */

export const ROLES: NodeRole[] = ['plan', 'spec', 'build', 'qa', 'review', 'security', 'ship', 'script', 'gate']
/** Roles without an agent: a command run by code-maxxer, an approval by the user */
const noAgent = (role: NodeRole) => role === 'script' || role === 'gate'

/** One node as proposed: an id of the pipeline keeps that node, and only the fields given change ("" or null clears onFail) */
export type NodeEdit = { id?: unknown; role?: unknown; agent?: unknown; label?: unknown; instructions?: unknown; command?: unknown; onFail?: unknown }
export type PipelineEdit = { name?: unknown; description?: unknown; maxLoops?: unknown; nodes?: unknown }

/** The pipeline after the edit, or why it can't be: nothing is guessed, so the user approves exactly what was asked. */
export function editPipeline(p: Pipeline, agents: Agent[], edit: PipelineEdit): { pipeline: Pipeline } | { error: string } {
  const old = new Map(p.nodes.map((n) => [n.id, n]))
  let nodes = p.nodes
  if (edit.nodes !== undefined) {
    if (!Array.isArray(edit.nodes) || !edit.nodes.length) return { error: 'nodes must be the whole chain, in order, with at least one node.' }
    const seen = new Set<string>()
    nodes = []
    for (const [i, raw] of (edit.nodes as NodeEdit[]).entries()) {
      const id = String(raw?.id ?? '').trim()
      if (!/^[\w-]{1,24}$/.test(id)) return { error: `Node ${i + 1} needs an id (letters, digits, - and _; 24 at most).` }
      if (seen.has(id)) return { error: `Two nodes have the id "${id}".` }
      seen.add(id)
      const prev = old.get(id)
      const wanted = raw.agent === undefined ? undefined : String(raw.agent).replace(/^@/, '')
      const agent = wanted === undefined ? undefined : agents.find((a) => a.id === wanted || a.handle === wanted)
      if (wanted !== undefined && !agent) return { error: `No agent "${wanted}". Agents: ${agents.map((a) => (a.handle ? `@${a.handle}` : a.id)).join(', ')}.` }
      const role = (raw.role ?? prev?.role ?? agent?.role) as NodeRole
      if (!ROLES.includes(role)) return { error: `Node "${id}" needs a role: ${ROLES.join(', ')}.` }
      const label = String(raw.label ?? prev?.label ?? '').trim().slice(0, 60)
      if (!label) return { error: `Node "${id}" needs a label.` }
      const instructions = String(raw.instructions ?? prev?.instructions ?? '').trim()
      const command = String(raw.command ?? prev?.command ?? '').trim()
      if (role === 'script' && !command) return { error: `Script node "${id}" needs a command.` }
      if (!noAgent(role) && !instructions) return { error: `Node "${id}" needs instructions.` }
      const onFail = raw.onFail === undefined ? prev?.onFail : String(raw.onFail ?? '').trim() || undefined
      if (onFail && !nodes.some((n) => n.id === onFail)) return { error: `"${id}" goes back to "${onFail}" when it fails, but that is not an earlier node.` }
      const { agentId: _a, command: _c, onFail: _f, ...rest } = prev ?? ({} as Partial<PipelineNode>)
      const player = agent ?? agents.find((a) => a.id === prev?.agentId && (prev?.role === role || a.custom)) ?? agents.find((a) => a.builtIn && a.role === role)
      nodes.push({
        ...rest, id, role, label, instructions,
        ...(!noAgent(role) && player ? { agentId: player.id } : {}),
        ...(role === 'script' ? { command } : {}),
        ...(onFail ? { onFail } : {})
      })
    }
    // Same chain: positions stay. Nodes added, removed or moved: laid out again in a row
    if (nodes.map((n) => n.id).join() !== p.nodes.map((n) => n.id).join()) nodes = nodes.map((n, i) => ({ ...n, x: 40 + i * 290, y: 80 }))
  }
  const loops = edit.maxLoops === undefined ? p.maxLoops : Number(edit.maxLoops)
  if (!Number.isInteger(loops) || loops < 0 || loops > 20) return { error: 'maxLoops goes from 0 to 20.' }
  return {
    pipeline: {
      ...p,
      name: String(edit.name ?? '').trim().slice(0, 80) || p.name,
      description: edit.description === undefined ? p.description : String(edit.description).trim().slice(0, 300),
      maxLoops: loops,
      nodes
    }
  }
}

/** What an edit changes, read from the two versions (never from the agent's own words): one entry per node touched. */
export type PipelineChange = {
  kind: 'added' | 'removed' | 'changed' | 'moved' | 'pipeline'
  label: string
  role?: NodeRole
  agent?: string
  /** The new text of what changed: the instructions, a script's command, the label of the node it goes back to (null: no more loop) */
  instructions?: string
  command?: string
  onFail?: string | null
  name?: string
  description?: string
  maxLoops?: number
}

export function pipelineChanges(before: Pipeline, after: Pipeline, agents: Agent[]): PipelineChange[] {
  const out: PipelineChange[] = []
  const agentName = (id?: string) => agents.find((a) => a.id === id)?.name
  const old = new Map(before.nodes.map((n) => [n.id, n]))
  const now = new Map(after.nodes.map((n) => [n.id, n]))
  const labelOf = (p: Pipeline, id?: string) => p.nodes.find((n) => n.id === id)?.label
  const own = {
    ...(before.name !== after.name ? { name: after.name } : {}),
    ...(before.description !== after.description ? { description: after.description } : {}),
    ...(before.maxLoops !== after.maxLoops ? { maxLoops: after.maxLoops } : {})
  }
  if (Object.keys(own).length) out.push({ kind: 'pipeline', label: before.name, ...own })
  // Moved: the nodes both versions have, in another order
  const kept = before.nodes.filter((n) => now.has(n.id)).map((n) => n.id)
  const keptNow = after.nodes.filter((n) => old.has(n.id)).map((n) => n.id)
  for (const n of after.nodes) {
    const b = old.get(n.id)
    if (!b) {
      out.push({
        kind: 'added', label: n.label, role: n.role, agent: agentName(n.agentId),
        ...(n.instructions ? { instructions: n.instructions } : {}), ...(n.command ? { command: n.command } : {}), ...(n.onFail ? { onFail: labelOf(after, n.onFail) } : {})
      })
      continue
    }
    const c: Omit<PipelineChange, 'kind' | 'label'> = {
      ...(b.label !== n.label ? { name: n.label } : {}),
      ...(b.role !== n.role ? { role: n.role } : {}),
      ...(b.agentId !== n.agentId ? { agent: agentName(n.agentId) } : {}),
      ...(b.instructions !== n.instructions ? { instructions: n.instructions } : {}),
      ...((b.command ?? '') !== (n.command ?? '') ? { command: n.command ?? '' } : {}),
      ...(b.onFail !== n.onFail ? { onFail: labelOf(after, n.onFail) ?? null } : {})
    }
    if (Object.keys(c).length) out.push({ kind: 'changed', label: b.label, ...c })
    else if (kept.indexOf(n.id) !== keptNow.indexOf(n.id)) out.push({ kind: 'moved', label: n.label })
  }
  for (const n of before.nodes) if (!now.has(n.id)) out.push({ kind: 'removed', label: n.label, role: n.role })
  return out
}

/** A step as the proposal draws it: the chain after the edit, with the removed steps still in their place */
export type PreviewNode = { id: string; label: string; role: NodeRole; agent?: string; text: string; onFail?: string; mark?: 'added' | 'removed' | 'changed' }

export function pipelinePreview(before: Pipeline, after: Pipeline, agents: Agent[]): PreviewNode[] {
  const draw = (n: PipelineNode, mark?: PreviewNode['mark']): PreviewNode => {
    const agent = agents.find((a) => a.id === n.agentId)?.name
    return { id: n.id, label: n.label, role: n.role, ...(agent ? { agent } : {}), text: n.command || n.instructions, ...(n.onFail && mark !== 'removed' ? { onFail: n.onFail } : {}), ...(mark ? { mark } : {}) }
  }
  const old = new Map(before.nodes.map((n) => [n.id, n]))
  const kept = before.nodes.filter((n) => after.nodes.some((x) => x.id === n.id)).map((n) => n.id)
  const keptNow = after.nodes.filter((n) => old.has(n.id)).map((n) => n.id)
  const same = (a: PipelineNode, b: PipelineNode) =>
    a.label === b.label && a.role === b.role && a.agentId === b.agentId && a.instructions === b.instructions && (a.command ?? '') === (b.command ?? '') && a.onFail === b.onFail
  const out = after.nodes.map((n) => {
    const b = old.get(n.id)
    return draw(n, !b ? 'added' : !same(b, n) || kept.indexOf(n.id) !== keptNow.indexOf(n.id) ? 'changed' : undefined)
  })
  // A removed step stays right after the one it used to follow
  before.nodes.forEach((n, i) => {
    if (after.nodes.some((x) => x.id === n.id)) return
    const prev = i ? out.findIndex((x) => x.id === before.nodes[i - 1].id) : -1
    out.splice(prev + 1, 0, draw(n, 'removed'))
  })
  return out
}

/** Whether two versions are the same pipeline (the one saved may have changed while a proposal waited) */
export const samePipeline = (a: Pipeline, b: Pipeline) =>
  a.name === b.name && a.description === b.description && a.maxLoops === b.maxLoops && JSON.stringify(a.nodes) === JSON.stringify(b.nodes)
